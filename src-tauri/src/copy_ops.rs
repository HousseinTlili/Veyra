use blake3::Hasher;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

static NEXT_JOB_ID: AtomicU64 = AtomicU64::new(1);
static COPY_CONTROL: Mutex<CopyControl> = Mutex::new(CopyControl {
    cancellation_requested: false,
    finalization_started: false,
});
const COPY_BUFFER_BYTES: usize = 1024 * 1024;
const MANIFEST_DOMAIN: &[u8] = b"VEYRA-COPY-MANIFEST-v1\0";

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopySource {
    pub path: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyItemOutcome {
    pub source_path: String,
    pub target_path: String,
    pub status: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyBatchSummary {
    pub job_id: String,
    pub outcomes: Vec<CopyItemOutcome>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyRecoveryItem {
    pub job_id: String,
    pub item_id: String,
    pub operation: String,
    pub source_path: String,
    pub target_path: String,
    pub staging_path: String,
    pub last_state: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyError {
    pub code: String,
    pub message: String,
}

impl CopyError {
    fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileIdentity {
    volume_serial: Option<u32>,
    file_id: Option<u64>,
    length: u64,
    modified_ms: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CopyStartEvidence {
    source_path: String,
    target_path: String,
    staging_path: String,
    source_identity: FileIdentity,
    source_kind: String,
    staging_identity: Option<FileIdentity>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CopyVerificationEvidence {
    hash_algorithm: &'static str,
    manifest_digest: String,
    verified_file_count: u64,
    verified_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CopyFinalEvidence {
    source_path: String,
    target_path: String,
    target_identity: FileIdentity,
}

struct CopyControl {
    cancellation_requested: bool,
    finalization_started: bool,
}

#[tauri::command]
pub async fn copy_items(
    app: AppHandle,
    sources: Vec<CopySource>,
    destination: String,
    conflict_policy: Option<String>,
) -> Result<CopyBatchSummary, CopyError> {
    #[cfg(not(windows))]
    return Err(CopyError::new(
        "unsupported_platform",
        "Safe copy finalization is currently supported on Windows only.",
    ));

    #[cfg(windows)]
    {
        reset_copy_control()?;
        if sources.is_empty() {
            return Err(CopyError::new("empty_selection", "Select at least one item to copy."));
        }

        let app_data = app.path().app_data_dir().map_err(|error| {
            CopyError::new(
                "journal_path_unavailable",
                format!("Cannot locate Veyra's data folder: {error}"),
            )
        })?;
        let source_paths = sources
            .into_iter()
            .map(|source| source.path)
            .collect::<Vec<_>>();
        let policy = conflict_policy.unwrap_or_else(|| "refuse".to_owned());
        let result = tauri::async_runtime::spawn_blocking(move || {
            copy_items_blocking(&app_data, source_paths, PathBuf::from(destination), &policy)
        })
        .await
        .map_err(|_| {
            CopyError::new(
                "copy_task_failed",
                "The copy operation could not be completed.",
            )
        })?;
        return result;
    }
}

#[tauri::command]
pub fn cancel_copy() -> bool {
    match COPY_CONTROL.lock() {
        Ok(mut control) if !control.finalization_started => {
            control.cancellation_requested = true;
            true
        }
        _ => false,
    }
}

#[tauri::command]
pub async fn copy_recovery_items(app: AppHandle) -> Result<Vec<CopyRecoveryItem>, CopyError> {
    let app_data = app.path().app_data_dir().map_err(|error| {
        CopyError::new(
            "journal_path_unavailable",
            format!("Cannot locate Veyra's data folder: {error}"),
        )
    })?;
    tauri::async_runtime::spawn_blocking(move || read_recovery_items(&app_data))
        .await
        .map_err(|_| {
            CopyError::new(
                "copy_recovery_failed",
                "Copy recovery status could not be read.",
            )
        })?
}

/// Sends one selected filesystem item to the OS Recycle Bin / Freedesktop Trash.
#[tauri::command]
pub async fn delete_to_recycle_bin(path: String) -> Result<(), CopyError> {
    #[cfg(target_os = "linux")]
    return tauri::async_runtime::spawn_blocking(move || {
        crate::platform::move_to_freedesktop_trash(Path::new(&path))
            .map_err(|msg| CopyError::new("recycle_bin_failed", msg))
    })
    .await
    .map_err(|_| CopyError::new("delete_task_failed", "The delete operation could not be completed."))?;

    #[cfg(all(not(windows), not(target_os = "linux")))]
    return Err(CopyError::new("unsupported_platform", "Recycle Bin deletion is not supported on this platform yet."));

    #[cfg(windows)]
    tauri::async_runtime::spawn_blocking(move || delete_to_recycle_bin_blocking(PathBuf::from(path)))
        .await
        .map_err(|_| CopyError::new("delete_task_failed", "The delete operation could not be completed."))?
}

/// Sends multiple selected filesystem items to the OS Recycle Bin / Freedesktop Trash with explicit per-item outcomes.
#[tauri::command]
pub async fn delete_items_to_recycle_bin(paths: Vec<String>) -> Result<Vec<CopyItemOutcome>, CopyError> {
    #[cfg(target_os = "linux")]
    {
        if paths.is_empty() {
            return Err(CopyError::new("empty_selection", "Select at least one item to delete."));
        }
        return tauri::async_runtime::spawn_blocking(move || {
            let mut outcomes = Vec::with_capacity(paths.len());
            for path_text in paths {
                let outcome = match crate::platform::move_to_freedesktop_trash(Path::new(&path_text)) {
                    Ok(()) => CopyItemOutcome {
                        source_path: path_text,
                        target_path: "Linux Trash".to_owned(),
                        status: "completed".to_owned(),
                        message: "Moved to Trash.".to_owned(),
                    },
                    Err(error) => CopyItemOutcome {
                        source_path: path_text,
                        target_path: "Linux Trash".to_owned(),
                        status: "failed".to_owned(),
                        message: error,
                    },
                };
                outcomes.push(outcome);
            }
            outcomes
        })
        .await
        .map_err(|_| CopyError::new("delete_task_failed", "The delete operation could not be completed."));
    }

    #[cfg(all(not(windows), not(target_os = "linux")))]
    return Err(CopyError::new("unsupported_platform", "Recycle Bin deletion is not supported on this platform yet."));

    #[cfg(windows)]
    {
        if paths.is_empty() {
            return Err(CopyError::new("empty_selection", "Select at least one item to delete."));
        }
        tauri::async_runtime::spawn_blocking(move || {
            let mut outcomes = Vec::with_capacity(paths.len());
            for path_text in paths {
                let outcome = match delete_to_recycle_bin_blocking(PathBuf::from(&path_text)) {
                    Ok(()) => CopyItemOutcome {
                        source_path: path_text,
                        target_path: "Windows Recycle Bin".to_owned(),
                        status: "completed".to_owned(),
                        message: "Moved to Recycle Bin.".to_owned(),
                    },
                    Err(error) => CopyItemOutcome {
                        source_path: path_text,
                        target_path: "Windows Recycle Bin".to_owned(),
                        status: "failed".to_owned(),
                        message: error.message,
                    },
                };
                outcomes.push(outcome);
            }
            outcomes
        })
        .await
        .map_err(|_| CopyError::new("delete_task_failed", "The delete operation could not be completed."))
    }
}

/// Moves a single cut item to `destination`, using an atomic same-volume handle rename
/// when both endpoints share a supported local NTFS/ReFS volume, or the verified
/// two-stage cross-volume protocol for regular files across volumes.
#[tauri::command]
pub async fn move_item(
    app: AppHandle,
    source: String,
    destination: String,
) -> Result<CopyItemOutcome, CopyError> {
    #[cfg(not(windows))]
    return Err(CopyError::new(
        "unsupported_platform",
        "Safe move is currently supported on Windows only.",
    ));

    #[cfg(windows)]
    {
        let app_data = app.path().app_data_dir().map_err(|error| {
            CopyError::new(
                "journal_path_unavailable",
                format!("Cannot locate Veyra's data folder: {error}"),
            )
        })?;
        tauri::async_runtime::spawn_blocking(move || {
            move_item_blocking(&app_data, PathBuf::from(source), PathBuf::from(destination))
        })
        .await
        .map_err(|_| {
            CopyError::new(
                "move_task_failed",
                "The move operation could not be completed.",
            )
        })?
    }
}

/// Legacy command alias kept for callers invoking `move_item_same_volume`.
#[tauri::command]
pub async fn move_item_same_volume(
    app: AppHandle,
    source: String,
    destination: String,
) -> Result<CopyItemOutcome, CopyError> {
    move_item(app, source, destination).await
}

#[cfg(windows)]
fn move_item_blocking(app_data: &Path, source: PathBuf, destination: PathBuf) -> Result<CopyItemOutcome, CopyError> {
    use std::os::windows::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawHandle};
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::{
        DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_READ_DATA,
        FILE_RENAME_INFO, FILE_SHARE_READ, FileRenameInfo, SetFileInformationByHandle,
    };

    validate_directory(&destination, "destination")?;
    ensure_canonical_path_matches(&source)?;
    let name = source.file_name().ok_or_else(|| CopyError::new("invalid_source_name", "The selected item has no usable name."))?;
    let target = destination.join(name);
    if target.exists() { return Err(CopyError::new("destination_conflict", "An item with that name already exists. Nothing was moved.")); }

    let source_meta = fs::symlink_metadata(&source).map_err(|error| io_error("move_source_unavailable", &error))?;
    let directory = source_meta.is_dir();
    if !directory && !source_meta.is_file() { return Err(CopyError::new("unsupported_source_type", "Only regular files and folders can be moved.")); }
    if source_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 { return Err(CopyError::new("reparse_point_refused", "Veyra will not move a reparse point as a folder or file.")); }
    if directory && is_path_inside(&target, &source)? { return Err(CopyError::new("destination_inside_source", "A folder cannot be moved into itself or one of its descendants.")); }

    let mut source_options = OpenOptions::new();
    source_options.access_mode(DELETE | FILE_READ_ATTRIBUTES | if directory { 0 } else { FILE_READ_DATA });
    source_options.share_mode(FILE_SHARE_READ);
    source_options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
    let source_handle = source_options.open(&source).map_err(|error| io_error("move_source_open_failed", &error))?;
    let opened_metadata = source_handle.metadata().map_err(|error| io_error("move_source_metadata_failed", &error))?;
    if opened_metadata.is_dir() != directory || opened_metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(CopyError::new("move_source_changed", "The selected item changed while the move was being prepared."));
    }
    let source_identity = identity(&opened_metadata, &source_handle);
    let destination_handle = open_checked(&destination, Some(true), false)?;
    let destination_identity = identity(&destination_handle.metadata().map_err(|error| io_error("destination_metadata_failed", &error))?, &destination_handle);
    drop(destination_handle);
    if !is_supported_local_atomic_volume(&source) {
        return Err(CopyError::new("unsupported_move_filesystem", "Cut is limited to local NTFS or ReFS source volumes with supported POSIX disposition semantics. The source was not changed."));
    }
    let same_volume = source_identity.volume_serial.is_some()
        && source_identity.volume_serial == destination_identity.volume_serial
        && is_supported_local_atomic_volume(&destination);
    if !same_volume {
        if directory {
            return Err(CopyError::new(
                "cross_volume_directory_move_not_ready",
                "Cross-volume folder moves are not yet enabled. Copy the folder, verify the destination, and delete the original safely. The source was not changed.",
            ));
        }
        return cross_volume_move_file_with_handle(
            app_data,
            &source,
            &target,
            source_handle,
            source_identity,
            opened_metadata.len(),
        );
    }

    let mut journal = open_journal(app_data)?;
    let job_id = new_job_id();
    let item_id = "item-0000";
    write_record(&mut journal, &job_id, item_id, "ITEM_MOVE_RENAME_STARTED", &serde_json::json!({"sourcePath": &source, "targetPath": &target, "sourceIdentity": &source_identity}))?;

    let wide = target.as_os_str().encode_wide().collect::<Vec<_>>();
    let offset = std::mem::offset_of!(FILE_RENAME_INFO, FileName);
    let byte_len = offset + wide.len() * std::mem::size_of::<u16>();
    let mut buffer = vec![0_u64; byte_len.div_ceil(std::mem::size_of::<u64>())];
    let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    unsafe {
        info.write(FILE_RENAME_INFO { Anonymous: std::mem::zeroed(), RootDirectory: std::ptr::null_mut(), FileNameLength: (wide.len() * 2) as u32, FileName: [0] });
        (*info).Anonymous.ReplaceIfExists = false;
        std::ptr::copy_nonoverlapping(wide.as_ptr(), (*info).FileName.as_mut_ptr(), wide.len());
    }
    let renamed = unsafe { SetFileInformationByHandle(source_handle.as_raw_handle() as _, FileRenameInfo, info.cast(), byte_len as u32) };
    if renamed == 0 {
        let error = std::io::Error::last_os_error();
        write_record(&mut journal, &job_id, item_id, "ITEM_MOVE_FAILED_SOURCE_PRESERVED", &serde_json::json!({"sourcePath": &source, "targetPath": &target, "error": error.to_string()}))?;
        return Err(io_error("move_rename_failed", &error));
    }

    let target_handle = open_checked(&target, Some(directory), false).map_err(|error| CopyError::new("move_completed_unverified", format!("The move was issued but its destination could not be verified: {}", error.message)))?;
    let target_metadata = target_handle.metadata().map_err(|error| CopyError::new("move_completed_unverified", format!("The move was issued but destination metadata could not be read: {error}")))?;
    let target_identity = identity(&target_metadata, &target_handle);
    if target_identity.file_id != source_identity.file_id || target_identity.volume_serial != source_identity.volume_serial {
        return Err(CopyError::new("move_completed_unverified", "The destination identity does not match the opened source. Review the destination and source paths."));
    }
    write_record(&mut journal, &job_id, item_id, "ITEM_MOVE_COMPLETED", &serde_json::json!({"sourcePath": &source, "targetPath": &target, "sourceIdentity": &source_identity, "targetIdentity": &target_identity, "completedAtMs": now_ms()}))
        .map_err(|error| CopyError::new("move_completed_unjournaled", format!("The item was moved on disk, but the durable completion record failed: {}", error.message)))?;
    Ok(CopyItemOutcome { source_path: source.to_string_lossy().into_owned(), target_path: target.to_string_lossy().into_owned(), status: "completed".to_owned(), message: "Moved on the same volume and verified.".to_owned() })
}

#[cfg(windows)]
struct AlignedBuffer {
    ptr: *mut u8,
    layout: std::alloc::Layout,
    len: usize,
}

#[cfg(windows)]
impl AlignedBuffer {
    fn new(min_bytes: usize, alignment: usize) -> Result<Self, CopyError> {
        let align = if alignment.is_power_of_two() && alignment >= 512 {
            alignment
        } else {
            4096
        };
        let len = min_bytes.div_ceil(align) * align;
        let layout = std::alloc::Layout::from_size_align(len, align).map_err(|_| {
            CopyError::new(
                "aligned_buffer_layout_failed",
                "Could not prepare a sector-aligned verification buffer.",
            )
        })?;
        let ptr = unsafe { std::alloc::alloc(layout) };
        if ptr.is_null() {
            return Err(CopyError::new(
                "aligned_buffer_alloc_failed",
                "Out of memory allocating sector-aligned verification buffer.",
            ));
        }
        Ok(Self { ptr, layout, len })
    }

    fn as_mut_slice(&mut self) -> &mut [u8] {
        unsafe { std::slice::from_raw_parts_mut(self.ptr, self.len) }
    }
}

#[cfg(windows)]
impl Drop for AlignedBuffer {
    fn drop(&mut self) {
        unsafe {
            std::alloc::dealloc(self.ptr, self.layout);
        }
    }
}

#[cfg(windows)]
fn volume_sector_size(path: &Path) -> usize {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceW, GetVolumePathNameW};
    let path_wide = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let mut root = vec![0_u16; 32_768];
    if unsafe { GetVolumePathNameW(path_wide.as_ptr(), root.as_mut_ptr(), root.len() as u32) } == 0
    {
        return 4096;
    }
    let mut sectors_per_cluster = 0_u32;
    let mut bytes_per_sector = 0_u32;
    let mut free_clusters = 0_u32;
    let mut total_clusters = 0_u32;
    let ok = unsafe {
        GetDiskFreeSpaceW(
            root.as_ptr(),
            &mut sectors_per_cluster,
            &mut bytes_per_sector,
            &mut free_clusters,
            &mut total_clusters,
        )
    };
    if ok != 0 && bytes_per_sector.is_power_of_two() && bytes_per_sector >= 512 {
        (bytes_per_sector as usize).max(4096)
    } else {
        4096
    }
}

#[cfg(windows)]
fn verify_file_no_buffering(
    path: &Path,
    expected_len: u64,
    expected_digest: &str,
) -> Result<u64, CopyError> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_NO_BUFFERING, FILE_FLAG_OPEN_REPARSE_POINT,
        FILE_FLAG_SEQUENTIAL_SCAN, FILE_SHARE_READ,
    };

    let sector_align = volume_sector_size(path);
    let mut buffer = AlignedBuffer::new(COPY_BUFFER_BYTES, sector_align)?;
    let mut options = OpenOptions::new();
    options.read(true);
    options.share_mode(FILE_SHARE_READ);
    options.custom_flags(
        FILE_FLAG_NO_BUFFERING | FILE_FLAG_SEQUENTIAL_SCAN | FILE_FLAG_OPEN_REPARSE_POINT,
    );
    let mut reader = options
        .open(path)
        .map_err(|error| io_error("unbuffered_readback_open_failed", &error))?;
    let metadata = reader
        .metadata()
        .map_err(|error| io_error("unbuffered_readback_metadata_failed", &error))?;
    if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(CopyError::new(
            "reparse_point_refused",
            "Staged destination became a reparse point before verification.",
        ));
    }
    if metadata.len() != expected_len {
        return Err(CopyError::new(
            "verification_length_mismatch",
            "Staged destination byte length did not match the source copy.",
        ));
    }

    let mut hasher = Hasher::new();
    if expected_len == 0 {
        // Explicit zero-byte verification: perform a bounded read and verify 0 bytes.
        let read = reader
            .read(buffer.as_mut_slice())
            .map_err(|error| io_error("unbuffered_readback_failed", &error))?;
        if read != 0 {
            return Err(CopyError::new(
                "verification_length_mismatch",
                "Zero-byte staged destination unexpectedly returned data.",
            ));
        }
        let digest = hasher.finalize().to_hex().to_string();
        if digest != expected_digest {
            return Err(CopyError::new(
                "verification_failed",
                "Zero-byte destination digest mismatch.",
            ));
        }
        return Ok(0);
    }

    let mut verified_bytes = 0_u64;
    loop {
        check_copy_cancellation()?;
        let read = reader
            .read(buffer.as_mut_slice())
            .map_err(|error| io_error("unbuffered_readback_failed", &error))?;
        if read == 0 {
            break;
        }
        let remaining = expected_len.saturating_sub(verified_bytes);
        let valid = usize::try_from(remaining.min(read as u64)).unwrap_or(read);
        hasher.update(&buffer.as_mut_slice()[..valid]);
        verified_bytes = verified_bytes.saturating_add(valid as u64);
        if verified_bytes >= expected_len {
            break;
        }
    }

    let digest = hasher.finalize().to_hex().to_string();
    if verified_bytes != expected_len || digest != expected_digest {
        return Err(CopyError::new(
            "verification_failed",
            "Unbuffered BLAKE3 read-back verification failed. The source file was preserved.",
        ));
    }
    Ok(verified_bytes)
}

#[cfg(windows)]
#[cfg_attr(not(test), allow(dead_code))]
pub fn cross_volume_move_file_at(
    app_data: &Path,
    source: &Path,
    destination: &Path,
) -> Result<CopyItemOutcome, CopyError> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::{
        DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_READ_DATA, FILE_SHARE_READ,
    };

    validate_directory(destination, "destination")?;
    ensure_canonical_path_matches(source)?;
    let name = source.file_name().ok_or_else(|| {
        CopyError::new("invalid_source_name", "The selected item has no usable name.")
    })?;
    let target = destination.join(name);
    if target.exists() {
        return Err(CopyError::new(
            "destination_conflict",
            "An item with that name already exists. Nothing was moved.",
        ));
    }
    let source_meta =
        fs::symlink_metadata(source).map_err(|error| io_error("move_source_unavailable", &error))?;
    if !source_meta.is_file() {
        return Err(CopyError::new(
            "unsupported_source_type",
            "Cross-volume move is limited to regular files.",
        ));
    }
    if source_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(CopyError::new(
            "reparse_point_refused",
            "Veyra will not move a reparse point.",
        ));
    }
    if !is_supported_local_atomic_volume(source) {
        return Err(CopyError::new(
            "unsupported_move_filesystem",
            "Source volume must support NTFS/ReFS POSIX disposition semantics. The source was not changed.",
        ));
    }

    let mut source_options = OpenOptions::new();
    source_options.access_mode(DELETE | FILE_READ_ATTRIBUTES | FILE_READ_DATA);
    source_options.share_mode(FILE_SHARE_READ);
    source_options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
    let source_handle = source_options
        .open(source)
        .map_err(|error| io_error("move_source_open_failed", &error))?;
    let opened_metadata = source_handle
        .metadata()
        .map_err(|error| io_error("move_source_metadata_failed", &error))?;
    if !opened_metadata.is_file()
        || opened_metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    {
        return Err(CopyError::new(
            "move_source_changed",
            "The selected file changed while the move was being prepared.",
        ));
    }
    let source_identity = identity(&opened_metadata, &source_handle);
    cross_volume_move_file_with_handle(
        app_data,
        source,
        &target,
        source_handle,
        source_identity,
        opened_metadata.len(),
    )
}

#[cfg(windows)]
fn cross_volume_move_file_with_handle(
    app_data: &Path,
    source: &Path,
    target: &Path,
    mut source_handle: File,
    source_identity: FileIdentity,
    source_len: u64,
) -> Result<CopyItemOutcome, CopyError> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_DISPOSITION_FLAG_DELETE, FILE_DISPOSITION_FLAG_POSIX_SEMANTICS,
        FILE_DISPOSITION_INFO_EX, FileDispositionInfoEx, SetFileInformationByHandle,
    };

    check_copy_cancellation()?;
    let parent_dir = target.parent().ok_or_else(|| {
        CopyError::new("destination_unavailable", "Destination folder is invalid.")
    })?;
    let mut journal = open_journal(app_data)?;
    let job_id = new_job_id();
    let item_id = "item-0000";
    let staging = parent_dir.join(format!(".veyra-move-{job_id}.part"));
    if staging.exists() {
        return Err(CopyError::new(
            "staging_collision",
            "The reserved staging path already exists; the source was preserved.",
        ));
    }

    write_record(
        &mut journal,
        &job_id,
        item_id,
        "ITEM_MOVE_STAGE_STARTED",
        &serde_json::json!({
            "sourcePath": source,
            "targetPath": target,
            "stagingPath": &staging,
            "sourceIdentity": &source_identity,
        }),
    )?;

    let stage_result: Result<(String, u64), CopyError> = (|| {
        let mut stage_file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staging)
            .map_err(|error| io_error("staging_file_create_failed", &error))?;
        let mut hasher = Hasher::new();
        let mut buffer = vec![0_u8; COPY_BUFFER_BYTES];
        let mut copied_bytes = 0_u64;
        loop {
            check_copy_cancellation()?;
            let read = source_handle
                .read(&mut buffer)
                .map_err(|error| io_error("source_read_failed", &error))?;
            if read == 0 {
                break;
            }
            stage_file
                .write_all(&buffer[..read])
                .map_err(|error| io_error("staging_write_failed", &error))?;
            hasher.update(&buffer[..read]);
            copied_bytes = copied_bytes.saturating_add(read as u64);
        }
        stage_file
            .sync_all()
            .map_err(|error| io_error("staging_flush_failed", &error))?;
        drop(stage_file);

        if copied_bytes != source_len {
            return Err(CopyError::new(
                "source_length_changed",
                "The source file changed during copy; the source was preserved.",
            ));
        }

        let source_digest = hasher.finalize().to_hex().to_string();
        let verified_bytes = verify_file_no_buffering(&staging, copied_bytes, &source_digest)?;
        Ok((source_digest, verified_bytes))
    })();

    let (digest, verified_bytes) = match stage_result {
        Ok(res) => res,
        Err(error) => {
            let _ = fs::remove_file(&staging);
            if error.code == "cancelled" {
                let _ = write_record(
                    &mut journal,
                    &job_id,
                    item_id,
                    "ITEM_MOVE_CANCELLED_SOURCE_PRESERVED",
                    &serde_json::json!({"sourcePath": source, "targetPath": target}),
                );
                return Ok(CopyItemOutcome {
                    source_path: source.to_string_lossy().into_owned(),
                    target_path: target.to_string_lossy().into_owned(),
                    status: "cancelled_source_preserved".to_owned(),
                    message: "Move cancelled before finalization. The source file was preserved."
                        .to_owned(),
                });
            }
            let _ = write_record(
                &mut journal,
                &job_id,
                item_id,
                "ITEM_MOVE_FAILED_SOURCE_PRESERVED",
                &serde_json::json!({"sourcePath": source, "targetPath": target, "error": &error.message}),
            );
            return Err(error);
        }
    };

    if check_copy_cancellation().is_err() {
        let _ = fs::remove_file(&staging);
        let _ = write_record(
            &mut journal,
            &job_id,
            item_id,
            "ITEM_MOVE_CANCELLED_SOURCE_PRESERVED",
            &serde_json::json!({"sourcePath": source, "targetPath": target}),
        );
        return Ok(CopyItemOutcome {
            source_path: source.to_string_lossy().into_owned(),
            target_path: target.to_string_lossy().into_owned(),
            status: "cancelled_source_preserved".to_owned(),
            message: "Move cancelled before finalization. The source file was preserved."
                .to_owned(),
        });
    }

    if let Err(error) = finalize_no_clobber(&staging, target) {
        let _ = fs::remove_file(&staging);
        let _ = write_record(
            &mut journal,
            &job_id,
            item_id,
            "ITEM_MOVE_FAILED_SOURCE_PRESERVED",
            &serde_json::json!({"sourcePath": source, "targetPath": target, "error": error.to_string()}),
        );
        return Err(io_error("destination_finalize_failed", &error));
    }

    let target_handle = open_checked(target, Some(false), false).map_err(|error| {
        CopyError::new(
            "move_destination_unverified",
            format!("Destination could not be opened after finalization; source was preserved: {}", error.message),
        )
    })?;
    let target_meta = target_handle.metadata().map_err(|error| {
        CopyError::new(
            "move_destination_unverified",
            format!("Destination metadata could not be read; source was preserved: {error}"),
        )
    })?;
    let target_identity = identity(&target_meta, &target_handle);
    drop(target_handle);

    // Mandatory pre-removal WAL fence before source disposition is issued.
    if let Err(error) = write_record(
        &mut journal,
        &job_id,
        item_id,
        "DESTINATION_VERIFIED_SOURCE_DELETE_PENDING",
        &serde_json::json!({
            "sourcePath": source,
            "targetPath": target,
            "sourceIdentity": &source_identity,
            "targetIdentity": &target_identity,
            "digest": &digest,
            "verifiedBytes": verified_bytes,
            "verifiedAtMs": now_ms(),
        }),
    ) {
        return Ok(CopyItemOutcome {
            source_path: source.to_string_lossy().into_owned(),
            target_path: target.to_string_lossy().into_owned(),
            status: "copied_source_remains".to_owned(),
            message: format!(
                "Destination verified, but pre-removal journal fence failed ({}). The source file was preserved.",
                error.message
            ),
        });
    }

    if check_copy_cancellation().is_err() {
        let _ = write_record(
            &mut journal,
            &job_id,
            item_id,
            "ITEM_MOVE_COPIED_SOURCE_REMAINS",
            &serde_json::json!({"sourcePath": source, "targetPath": target, "reason": "cancelled_before_source_delete"}),
        );
        return Ok(CopyItemOutcome {
            source_path: source.to_string_lossy().into_owned(),
            target_path: target.to_string_lossy().into_owned(),
            status: "copied_source_remains".to_owned(),
            message: "Move cancelled after destination verification. Both destination copy and original source remain intact.".to_owned(),
        });
    }

    // Handle-based POSIX delete disposition (strictly NO fallback to standard FILE_DISPOSITION_INFO).
    let info_ex = FILE_DISPOSITION_INFO_EX {
        Flags: FILE_DISPOSITION_FLAG_DELETE | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS,
    };
    let disposition_ok = unsafe {
        SetFileInformationByHandle(
            source_handle.as_raw_handle() as _,
            FileDispositionInfoEx,
            (&raw const info_ex).cast(),
            std::mem::size_of::<FILE_DISPOSITION_INFO_EX>() as u32,
        )
    };
    if disposition_ok == 0 {
        let os_err = std::io::Error::last_os_error();
        drop(source_handle);
        let _ = write_record(
            &mut journal,
            &job_id,
            item_id,
            "ITEM_MOVE_COPIED_SOURCE_REMAINS",
            &serde_json::json!({
                "sourcePath": source,
                "targetPath": target,
                "reason": "posix_disposition_failed",
                "error": os_err.to_string(),
            }),
        );
        return Ok(CopyItemOutcome {
            source_path: source.to_string_lossy().into_owned(),
            target_path: target.to_string_lossy().into_owned(),
            status: "copied_source_remains".to_owned(),
            message: format!(
                "Destination was copied and verified, but POSIX source disposition failed ({os_err}). The source was preserved."
            ),
        });
    }

    drop(source_handle);

    // Confirm namespace unlink qualified by (VolumeSerialNumber, FileId).
    let unlink_confirmed = match fs::symlink_metadata(source) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => true,
        Err(_) => false,
        Ok(_) => match open_checked(source, Some(false), false) {
            Err(_) => false,
            Ok(existing_handle) => {
                let remaining_identity = existing_handle
                    .metadata()
                    .ok()
                    .map(|m| identity(&m, &existing_handle));
                match remaining_identity {
                    Some(rem) => {
                        rem.volume_serial != source_identity.volume_serial
                            || rem.file_id != source_identity.file_id
                    }
                    None => false,
                }
            }
        },
    };

    if !unlink_confirmed {
        let _ = write_record(
            &mut journal,
            &job_id,
            item_id,
            "SOURCE_DELETION_PENDING_CONFIRMATION",
            &serde_json::json!({
                "sourcePath": source,
                "targetPath": target,
                "sourceIdentity": &source_identity,
            }),
        );
        return Ok(CopyItemOutcome {
            source_path: source.to_string_lossy().into_owned(),
            target_path: target.to_string_lossy().into_owned(),
            status: "needs_review".to_owned(),
            message: "Destination was verified and POSIX delete was issued, but source unlink still requires confirmation.".to_owned(),
        });
    }

    if let Err(error) = write_record(
        &mut journal,
        &job_id,
        item_id,
        "ITEM_MOVE_COMPLETED",
        &serde_json::json!({
            "sourcePath": source,
            "targetPath": target,
            "sourceIdentity": &source_identity,
            "targetIdentity": &target_identity,
            "digest": &digest,
            "verifiedBytes": verified_bytes,
            "completedAtMs": now_ms(),
        }),
    ) {
        return Ok(CopyItemOutcome {
            source_path: source.to_string_lossy().into_owned(),
            target_path: target.to_string_lossy().into_owned(),
            status: "needs_review".to_owned(),
            message: format!(
                "The cross-volume move succeeded, but the final journal commit failed: {}",
                error.message
            ),
        });
    }

    Ok(CopyItemOutcome {
        source_path: source.to_string_lossy().into_owned(),
        target_path: target.to_string_lossy().into_owned(),
        status: "completed".to_owned(),
        message: "Moved across volumes with unbuffered BLAKE3 verification.".to_owned(),
    })
}

#[cfg(windows)]
fn is_supported_local_atomic_volume(path: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetVolumeInformationW, GetVolumePathNameW};
    let path_wide = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect::<Vec<_>>();
    let mut root = vec![0_u16; 32_768];
    if unsafe { GetVolumePathNameW(path_wide.as_ptr(), root.as_mut_ptr(), root.len() as u32) } == 0 { return false; }
    if root[0] == 0 || root[0] == b'\\' as u16 && root[1] == b'\\' as u16 { return false; }
    if unsafe { GetDriveTypeW(root.as_ptr()) } != 3 { return false; } // DRIVE_FIXED
    let mut fs_name = vec![0_u16; 64];
    if unsafe { GetVolumeInformationW(root.as_ptr(), std::ptr::null_mut(), 0, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), fs_name.as_mut_ptr(), fs_name.len() as u32) } == 0 { return false; }
    let end = fs_name.iter().position(|unit| *unit == 0).unwrap_or(fs_name.len());
    let name = String::from_utf16_lossy(&fs_name[..end]);
    name.eq_ignore_ascii_case("NTFS") || name.eq_ignore_ascii_case("ReFS")
}

#[cfg(windows)]
fn delete_to_recycle_bin_blocking(path: PathBuf) -> Result<(), CopyError> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, SHFILEOPSTRUCTW, SHFileOperationW};

    if !path.is_absolute() || !path.exists() {
        return Err(CopyError::new("delete_source_unavailable", "The selected item no longer exists."));
    }
    let mut from = path.as_os_str().encode_wide().collect::<Vec<_>>();
    from.extend([0, 0]);
    let mut operation = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE,
        pFrom: from.as_ptr(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION) as u16,
        ..Default::default()
    };
    let result = unsafe { SHFileOperationW(&mut operation) };
    if result != 0 || operation.fAnyOperationsAborted != 0 {
        return Err(CopyError::new("recycle_bin_failed", "Windows could not move this item to the Recycle Bin."));
    }
    Ok(())
}

pub fn format_keep_both_candidate(original_name: &str, is_dir: bool, counter: u32) -> String {
    if !is_dir {
        if let Some((stem, ext)) = original_name.rsplit_once('.') {
            if !stem.is_empty() && !ext.is_empty() {
                return format!("{stem} ({counter}).{ext}");
            }
        }
    }
    format!("{original_name} ({counter})")
}

fn resolve_keep_both_target(
    destination: &Path,
    original_name: &std::ffi::OsStr,
    is_dir: bool,
) -> Result<PathBuf, CopyError> {
    let initial = destination.join(original_name);
    if !initial.exists() {
        return Ok(initial);
    }
    let name_str = original_name.to_str().ok_or_else(|| {
        CopyError::new(
            "invalid_source_name",
            "The selected item name cannot be auto-numbered safely.",
        )
    })?;
    for counter in 2..=9_999 {
        let candidate_name = format_keep_both_candidate(name_str, is_dir, counter);
        let candidate_path = destination.join(candidate_name);
        if !candidate_path.exists() {
            return Ok(candidate_path);
        }
    }
    Err(CopyError::new(
        "destination_conflict",
        "Could not find an available auto-numbered destination name.",
    ))
}

fn copy_items_blocking(
    app_data: &Path,
    sources: Vec<String>,
    destination: PathBuf,
    conflict_policy: &str,
) -> Result<CopyBatchSummary, CopyError> {
    validate_directory(&destination, "destination")?;
    let mut journal = open_journal(app_data)?;
    let job_id = new_job_id();
    write_record(
        &mut journal,
        &job_id,
        "",
        "JOB_QUEUED",
        &serde_json::json!({
            "operation": "COPY",
            "source_paths": &sources,
            "destination_path": &destination,
            "conflict_policy": conflict_policy,
            "clipboard_scope": "VEYRA_ONLY"
        }),
    )?;
    write_record(
        &mut journal,
        &job_id,
        "",
        "JOB_STARTED",
        &serde_json::json!({ "started_at_ms": now_ms() }),
    )?;

    let mut outcomes = Vec::with_capacity(sources.len());
    let mut had_warnings = false;
    for (index, source_text) in sources.into_iter().enumerate() {
        let item_id = format!("item-{index:04}");
        let source = PathBuf::from(&source_text);
        let file_name = source.file_name().ok_or_else(|| {
            CopyError::new(
                "invalid_source_name",
                "The selected item has no usable name.",
            )
        })?;
        let initial_target = destination.join(file_name);
        if initial_target.exists() && conflict_policy.eq_ignore_ascii_case("skip") {
            write_record(
                &mut journal,
                &job_id,
                &item_id,
                "ITEM_COPY_SKIPPED_CONFLICT",
                &serde_json::json!({
                    "source_path": &source,
                    "target_path": &initial_target,
                    "timestamp_ms": now_ms()
                }),
            )?;
            had_warnings = true;
            outcomes.push(CopyItemOutcome {
                source_path: source_text,
                target_path: initial_target.to_string_lossy().into_owned(),
                status: "skipped".to_owned(),
                message: "Skipped because an item with that name already exists.".to_owned(),
            });
            continue;
        }
        let is_dir = fs::symlink_metadata(&source)
            .map(|meta| meta.is_dir())
            .unwrap_or(false);
        let target = if initial_target.exists() && conflict_policy.eq_ignore_ascii_case("keep_both")
        {
            resolve_keep_both_target(&destination, file_name, is_dir)?
        } else {
            initial_target
        };
        let staging = destination.join(format!(".veyra-partial-{job_id}-{index:04}"));
        let result = copy_one_item(&mut journal, &job_id, &item_id, &source, &target, &staging);
        let outcome = match result {
            Ok(()) => CopyItemOutcome {
                source_path: source_text,
                target_path: target.to_string_lossy().into_owned(),
                status: "completed".to_owned(),
                message: "Copied and verified.".to_owned(),
            },
            Err(error) => {
                if error.code != "copy_finalized_unjournaled" {
                    if staging.exists() && error.code != "staging_collision" {
                        let staging_identity =
                            fs::symlink_metadata(&staging).ok().and_then(|metadata| {
                                open_checked(&staging, None, false)
                                    .ok()
                                    .map(|handle| identity(&metadata, &handle))
                            });
                        write_record(
                            &mut journal,
                            &job_id,
                            &item_id,
                            "ITEM_ORPHAN_STAGING_PENDING",
                            &serde_json::json!({
                                "staging_path": staging,
                                "staging_identity": staging_identity,
                                "cleanup_error": error.message
                            }),
                        )?;
                    } else {
                        write_record(
                            &mut journal,
                            &job_id,
                            &item_id,
                            "ITEM_COPY_FAILED",
                            &serde_json::json!({
                                "source_path": source,
                                "target_path": target,
                                "reason_code": error.code,
                                "timestamp_ms": now_ms()
                            }),
                        )?;
                    }
                }
                had_warnings = true;
                CopyItemOutcome {
                    source_path: source_text,
                    target_path: target.to_string_lossy().into_owned(),
                    status: if staging.exists() {
                        "needs_review"
                    } else if error.code == "destination_conflict" {
                        "conflict"
                    } else {
                        "failed"
                    }
                    .to_owned(),
                    message: error.message,
                }
            }
        };
        outcomes.push(outcome);
    }

    let job_state = if had_warnings {
        "JOB_COMPLETED_WITH_WARNINGS"
    } else {
        "JOB_COMPLETED"
    };
    write_record(
        &mut journal,
        &job_id,
        "",
        job_state,
        &serde_json::json!({
            "completed_items": outcomes.iter().filter(|item| item.status == "completed").count(),
            "failed_or_skipped_items": outcomes.iter().filter(|item| item.status != "completed").count(),
            "completed_at_ms": now_ms()
        }),
    )?;

    Ok(CopyBatchSummary { job_id, outcomes })
}
fn copy_one_item(
    journal: &mut Connection,
    job_id: &str,
    item_id: &str,
    source: &Path,
    target: &Path,
    staging: &Path,
) -> Result<(), CopyError> {
    check_copy_cancellation()?;
    ensure_canonical_path_matches(source)?;
    let source_handle = open_checked(source, None, true)?;
    let source_metadata = source_handle
        .metadata()
        .map_err(|error| io_error("source_metadata_failed", &error))?;
    let source_is_directory = source_metadata.is_dir();
    if !source_is_directory && !source_metadata.is_file() {
        return Err(CopyError::new(
            "unsupported_source_type",
            "Only regular files and directories can be copied.",
        ));
    }
    if target.exists() {
        return Err(CopyError::new(
            "destination_conflict",
            "An item with that name already exists. Nothing was overwritten.",
        ));
    }
    if source_is_directory && is_path_inside(target, source)? {
        return Err(CopyError::new(
            "destination_inside_source",
            "A folder cannot be copied into itself or one of its descendants.",
        ));
    }

    let source_identity = identity(&source_metadata, &source_handle);
    let start = CopyStartEvidence {
        source_path: source.to_string_lossy().into_owned(),
        target_path: target.to_string_lossy().into_owned(),
        staging_path: staging.to_string_lossy().into_owned(),
        source_identity,
        source_kind: if source_is_directory {
            "directory"
        } else {
            "file"
        }
        .to_owned(),
        staging_identity: None,
    };
    write_record(journal, job_id, item_id, "ITEM_COPY_STAGE_STARTED", &start)?;
    if staging.exists() {
        return Err(CopyError::new(
            "staging_collision",
            "The reserved staging name is already in use; Veyra left it untouched.",
        ));
    }

    let mut manifest = Hasher::new();
    manifest.update(MANIFEST_DOMAIN);
    let mut verified_file_count = 0_u64;
    let mut verified_bytes = 0_u64;
    if source_is_directory {
        fs::create_dir(staging).map_err(|error| io_error("staging_create_failed", &error))?;
        let stage_metadata = fs::symlink_metadata(staging)
            .map_err(|error| io_error("staging_identity_failed", &error))?;
        write_record(
            journal,
            job_id,
            item_id,
            "ITEM_COPY_STAGE_READY",
            &serde_json::json!({
                "staging_path": &staging,
                "staging_identity": identity(&stage_metadata, &open_checked(staging, Some(true), false)?)
            }),
        )?;
        manifest_entry(&mut manifest, b'D', "")?;
        copy_directory_contents(
            journal,
            job_id,
            item_id,
            source,
            staging,
            Path::new(""),
            &mut manifest,
            &mut verified_file_count,
            &mut verified_bytes,
        )?;
    } else {
        let (digest, length) = copy_file_to_stage(&source_handle, &source_metadata, staging)?;
        let stage_metadata = fs::symlink_metadata(staging)
            .map_err(|error| io_error("staging_identity_failed", &error))?;
        write_record(
            journal,
            job_id,
            item_id,
            "ITEM_COPY_STAGE_READY",
            &serde_json::json!({
                "staging_path": &staging,
                "staging_identity": identity(&stage_metadata, &open_checked(staging, Some(false), false)?)
            }),
        )?;
        manifest_file(
            &mut manifest,
            source
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("item"),
            length,
            &digest,
        )?;
        verified_file_count = 1;
        verified_bytes = length;
    }

    let source_manifest_digest = manifest.finalize().to_hex().to_string();
    let (staged_manifest_digest, staged_file_count, staged_bytes) = verify_staged_tree(
        staging,
        source_is_directory,
        source
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("item"),
    )?;
    if source_manifest_digest != staged_manifest_digest
        || verified_file_count != staged_file_count
        || verified_bytes != staged_bytes
    {
        return Err(CopyError::new(
            "verification_failed",
            "The staged tree changed after file verification. The source was left untouched.",
        ));
    }
    let verification = CopyVerificationEvidence {
        hash_algorithm: "BLAKE3",
        manifest_digest: staged_manifest_digest,
        verified_file_count,
        verified_bytes,
    };
    write_record(
        journal,
        job_id,
        item_id,
        "ITEM_COPY_DEST_VERIFIED",
        &verification,
    )?;

    begin_finalization()?;
    if let Err(error) = finalize_no_clobber(staging, target) {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            return Err(CopyError::new(
                "destination_conflict",
                "The destination appeared during copying. Nothing was overwritten; staged data was retained for review.",
            ));
        }
        return Err(CopyError::new(
            "finalization_failed",
            format!(
                "The verified staged copy remains at {}: {error}",
                staging.display()
            ),
        ));
    }

    let target_metadata = fs::symlink_metadata(target).map_err(|error| {
        CopyError::new(
            "copy_finalized_unjournaled",
            format!(
                "The copy is present at {} but its identity could not be recorded: {error}",
                target.display()
            ),
        )
    })?;
    let target_handle = open_checked(target, None, false).map_err(|error| {
        CopyError::new(
            "copy_finalized_unjournaled",
            format!(
                "The copy is present at {} but its identity could not be queried: {}",
                target.display(),
                error.message
            ),
        )
    })?;
    if let Err(error) = write_record(
        journal,
        job_id,
        item_id,
        "ITEM_COPY_FINALIZED",
        &CopyFinalEvidence {
            source_path: source.to_string_lossy().into_owned(),
            target_path: target.to_string_lossy().into_owned(),
            target_identity: identity(&target_metadata, &target_handle),
        },
    ) {
        return Err(CopyError::new(
            "copy_finalized_unjournaled",
            format!(
                "The copy is present at {} but its finalization record failed: {}",
                target.display(),
                error.message
            ),
        ));
    }
    if let Err(error) = write_record(
        journal,
        job_id,
        item_id,
        "ITEM_COPY_COMPLETED",
        &serde_json::json!({
            "target_path": target,
            "manifest_digest": verification.manifest_digest,
            "verified_file_count": verified_file_count,
            "verified_bytes": verified_bytes,
            "completed_at_ms": now_ms()
        }),
    ) {
        return Err(CopyError::new(
            "copy_finalized_unjournaled",
            format!(
                "The copy is present at {} but its durable completion record failed: {}",
                target.display(),
                error.message
            ),
        ));
    }
    Ok(())
}

fn copy_directory_contents(
    journal: &mut Connection,
    job_id: &str,
    item_id: &str,
    source_root: &Path,
    target_root: &Path,
    relative: &Path,
    manifest: &mut Hasher,
    file_count: &mut u64,
    byte_count: &mut u64,
) -> Result<(), CopyError> {
    let source_dir = if relative.as_os_str().is_empty() {
        source_root.to_path_buf()
    } else {
        source_root.join(relative)
    };
    let _directory_handle = open_checked(&source_dir, Some(true), true)?;
    let mut children = Vec::new();
    for entry in
        fs::read_dir(&source_dir).map_err(|error| io_error("source_enumeration_failed", &error))?
    {
        check_copy_cancellation()?;
        children.push(
            entry
                .map_err(|error| io_error("source_enumeration_failed", &error))?
                .path(),
        );
    }
    children.sort_by(|left, right| left.file_name().cmp(&right.file_name()));
    for child in children {
        check_copy_cancellation()?;
        let child_name = child
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| {
                CopyError::new(
                    "unsupported_name_encoding",
                    "A source name cannot be represented safely.",
                )
            })?
            .to_owned();
        let relative_child = relative.join(&child_name);
        let destination_child = target_root.join(&relative_child);
        let child_handle = open_checked(&child, None, true)?;
        let child_metadata = child_handle
            .metadata()
            .map_err(|error| io_error("source_metadata_failed", &error))?;
        if child_metadata.is_dir() {
            fs::create_dir(&destination_child)
                .map_err(|error| io_error("staging_directory_create_failed", &error))?;
            manifest_entry(manifest, b'D', &relative_child.to_string_lossy())?;
            copy_directory_contents(
                journal,
                job_id,
                item_id,
                source_root,
                target_root,
                &relative_child,
                manifest,
                file_count,
                byte_count,
            )?;
        } else if child_metadata.is_file() {
            let (digest, length) =
                copy_file_to_stage(&child_handle, &child_metadata, &destination_child)?;
            manifest_file(manifest, &relative_child.to_string_lossy(), length, &digest)?;
            *file_count = file_count.saturating_add(1);
            *byte_count = byte_count.saturating_add(length);
            write_record(
                journal,
                job_id,
                item_id,
                "ITEM_COPY_FILE_VERIFIED",
                &serde_json::json!({
                    "relative_path": relative_child,
                    "hash_algorithm": "BLAKE3",
                    "digest": digest,
                    "verified_bytes": length
                }),
            )?;
        } else {
            return Err(CopyError::new(
                "unsupported_source_type",
                "A directory contains an item that is not a regular file or directory.",
            ));
        }
    }
    Ok(())
}

fn copy_file_to_stage(
    source: &File,
    source_metadata: &fs::Metadata,
    stage: &Path,
) -> Result<(String, u64), CopyError> {
    let mut source_reader = source
        .try_clone()
        .map_err(|error| io_error("source_handle_clone_failed", &error))?;
    let mut destination = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(stage)
        .map_err(|error| io_error("staging_file_create_failed", &error))?;
    let mut source_hasher = Hasher::new();
    let mut copied_bytes = 0_u64;
    let mut buffer = vec![0_u8; COPY_BUFFER_BYTES];
    loop {
        check_copy_cancellation()?;
        let read = source_reader
            .read(&mut buffer)
            .map_err(|error| io_error("source_read_failed", &error))?;
        if read == 0 {
            break;
        }
        destination
            .write_all(&buffer[..read])
            .map_err(|error| io_error("staging_write_failed", &error))?;
        source_hasher.update(&buffer[..read]);
        copied_bytes = copied_bytes.saturating_add(read as u64);
    }
    destination
        .sync_all()
        .map_err(|error| io_error("staging_flush_failed", &error))?;
    if copied_bytes != source_metadata.len() {
        return Err(CopyError::new(
            "source_length_changed",
            "The source length changed during copying. The source was left untouched.",
        ));
    }
    drop(destination);

    let source_digest = source_hasher.finalize().to_hex().to_string();
    let mut destination_reader =
        File::open(stage).map_err(|error| io_error("staged_readback_open_failed", &error))?;
    let mut destination_hasher = Hasher::new();
    let mut verified_bytes = 0_u64;
    loop {
        check_copy_cancellation()?;
        let read = destination_reader
            .read(&mut buffer)
            .map_err(|error| io_error("staged_readback_failed", &error))?;
        if read == 0 {
            break;
        }
        destination_hasher.update(&buffer[..read]);
        verified_bytes = verified_bytes.saturating_add(read as u64);
    }
    let destination_digest = destination_hasher.finalize().to_hex().to_string();
    if source_digest != destination_digest || copied_bytes != verified_bytes {
        return Err(CopyError::new(
            "verification_failed",
            "The staged copy did not match the source read. The source was left untouched.",
        ));
    }
    Ok((source_digest, copied_bytes))
}

fn verify_staged_tree(
    root: &Path,
    is_directory: bool,
    root_name: &str,
) -> Result<(String, u64, u64), CopyError> {
    let mut manifest = Hasher::new();
    manifest.update(MANIFEST_DOMAIN);
    let mut file_count = 0_u64;
    let mut bytes = 0_u64;
    if is_directory {
        manifest_entry(&mut manifest, b'D', "")?;
        verify_staged_directory(
            root,
            Path::new(""),
            &mut manifest,
            &mut file_count,
            &mut bytes,
        )?;
    } else {
        let handle = open_checked(root, Some(false), false)?;
        let metadata = handle
            .metadata()
            .map_err(|error| io_error("staging_metadata_failed", &error))?;
        let (digest, length) = hash_reader(&handle)?;
        if length != metadata.len() {
            return Err(CopyError::new(
                "staging_changed",
                "A staged file changed during final verification.",
            ));
        }
        manifest_file(&mut manifest, root_name, length, &digest)?;
        file_count = 1;
        bytes = length;
    }
    Ok((manifest.finalize().to_hex().to_string(), file_count, bytes))
}

fn verify_staged_directory(
    directory: &Path,
    relative: &Path,
    manifest: &mut Hasher,
    file_count: &mut u64,
    byte_count: &mut u64,
) -> Result<(), CopyError> {
    let _directory_handle = open_checked(directory, Some(true), false)?;
    let mut children = Vec::new();
    for entry in
        fs::read_dir(directory).map_err(|error| io_error("staging_enumeration_failed", &error))?
    {
        check_copy_cancellation()?;
        children.push(
            entry
                .map_err(|error| io_error("staging_enumeration_failed", &error))?
                .path(),
        );
    }
    children.sort_by(|left, right| left.file_name().cmp(&right.file_name()));
    for child in children {
        check_copy_cancellation()?;
        let child_name = child
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or_else(|| {
                CopyError::new(
                    "unsupported_name_encoding",
                    "A staged name cannot be represented safely.",
                )
            })?
            .to_owned();
        let relative_child = relative.join(&child_name);
        let handle = open_checked(&child, None, false)?;
        let metadata = handle
            .metadata()
            .map_err(|error| io_error("staging_metadata_failed", &error))?;
        if metadata.is_dir() {
            manifest_entry(manifest, b'D', &relative_child.to_string_lossy())?;
            verify_staged_directory(&child, &relative_child, manifest, file_count, byte_count)?;
        } else if metadata.is_file() {
            let (digest, length) = hash_reader(&handle)?;
            if length != metadata.len() {
                return Err(CopyError::new(
                    "staging_changed",
                    "A staged file changed during final verification.",
                ));
            }
            manifest_file(manifest, &relative_child.to_string_lossy(), length, &digest)?;
            *file_count = file_count.saturating_add(1);
            *byte_count = byte_count.saturating_add(length);
        } else {
            return Err(CopyError::new(
                "staging_unsupported_type",
                "The staging tree contains an unsupported item.",
            ));
        }
    }
    Ok(())
}

fn hash_reader(reader: &File) -> Result<(String, u64), CopyError> {
    let mut reader = reader
        .try_clone()
        .map_err(|error| io_error("staging_handle_clone_failed", &error))?;
    let mut hasher = Hasher::new();
    let mut bytes = 0_u64;
    let mut buffer = vec![0_u8; COPY_BUFFER_BYTES];
    loop {
        check_copy_cancellation()?;
        let read = reader
            .read(&mut buffer)
            .map_err(|error| io_error("staging_readback_failed", &error))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        bytes = bytes.saturating_add(read as u64);
    }
    Ok((hasher.finalize().to_hex().to_string(), bytes))
}

fn open_checked(
    path: &Path,
    expected_directory: Option<bool>,
    source_handle: bool,
) -> Result<File, CopyError> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE,
            FILE_SHARE_READ, FILE_SHARE_WRITE,
        };
        options.share_mode(if source_handle {
            FILE_SHARE_READ
        } else {
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE
        });
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
    }
    let handle = options
        .open(path)
        .map_err(|error| io_error("source_open_failed", &error))?;
    let metadata = handle
        .metadata()
        .map_err(|error| io_error("source_metadata_failed", &error))?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(CopyError::new(
                "reparse_point_refused",
                "Veyra does not copy or follow symbolic links, junctions, mount points, or other reparse points.",
            ));
        }
    }
    #[cfg(not(windows))]
    if metadata.file_type().is_symlink() {
        return Err(CopyError::new(
            "reparse_point_refused",
            "Veyra does not copy or follow symbolic links.",
        ));
    }
    if let Some(directory) = expected_directory {
        if metadata.is_dir() != directory {
            return Err(CopyError::new(
                "source_type_changed",
                "The selected item changed type during copying.",
            ));
        }
    }
    if !metadata.is_dir() && !metadata.is_file() {
        return Err(CopyError::new(
            "unsupported_source_type",
            "Only regular files and directories can be copied.",
        ));
    }
    Ok(handle)
}

fn validate_directory(path: &Path, role: &str) -> Result<(), CopyError> {
    ensure_canonical_path_matches(path).map_err(|error| {
        CopyError::new(
            "destination_reparse_path_refused",
            format!(
                "The {role} folder path contains an alias or reparse point: {}",
                error.message
            ),
        )
    })?;
    let handle = open_checked(path, Some(true), false).map_err(|error| {
        CopyError::new(
            "destination_unavailable",
            format!(
                "The {role} folder could not be safely opened: {}",
                error.message
            ),
        )
    })?;
    drop(handle);
    Ok(())
}

fn is_path_inside(candidate: &Path, parent: &Path) -> Result<bool, CopyError> {
    let candidate = fs::canonicalize(candidate.parent().unwrap_or(candidate))
        .map_err(|error| io_error("destination_path_invalid", &error))?;
    let parent =
        fs::canonicalize(parent).map_err(|error| io_error("source_path_invalid", &error))?;
    let candidate_text = candidate.to_string_lossy().to_lowercase();
    let parent_text = parent
        .to_string_lossy()
        .trim_end_matches(['\\', '/'])
        .to_lowercase();
    Ok(candidate_text == parent_text
        || candidate_text.starts_with(&format!("{parent_text}\\"))
        || candidate_text.starts_with(&format!("{parent_text}/")))
}

fn manifest_entry(hasher: &mut Hasher, tag: u8, relative: &str) -> Result<(), CopyError> {
    let relative = relative.as_bytes();
    let length = u64::try_from(relative.len()).map_err(|_| {
        CopyError::new(
            "manifest_path_too_long",
            "A relative path is too long to verify safely.",
        )
    })?;
    hasher.update(&[tag]);
    hasher.update(&length.to_le_bytes());
    hasher.update(relative);
    Ok(())
}

fn manifest_file(
    hasher: &mut Hasher,
    relative: &str,
    length: u64,
    digest: &str,
) -> Result<(), CopyError> {
    manifest_entry(hasher, b'F', relative)?;
    hasher.update(&length.to_le_bytes());
    hasher.update(digest.as_bytes());
    Ok(())
}

fn identity(metadata: &fs::Metadata, file: &File) -> FileIdentity {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
        };
        let modified_ms = metadata
            .last_write_time()
            .checked_sub(116_444_736_000_000_000)
            .map(|ticks| ticks / 10_000);
        let mut info = unsafe { std::mem::zeroed::<BY_HANDLE_FILE_INFORMATION>() };
        let has_identity =
            unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) != 0 };
        return FileIdentity {
            volume_serial: has_identity.then_some(info.dwVolumeSerialNumber),
            file_id: has_identity
                .then_some((u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow)),
            length: metadata.len(),
            modified_ms,
        };
    }
    #[cfg(not(windows))]
    {
        use std::time::UNIX_EPOCH;
        FileIdentity {
            volume_serial: None,
            file_id: None,
            length: metadata.len(),
            modified_ms: metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as u64),
        }
    }
}

fn finalize_no_clobber(staging: &Path, target: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{MOVEFILE_WRITE_THROUGH, MoveFileExW};
        let source = staging
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>();
        let destination = target
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>();
        let succeeded = unsafe {
            MoveFileExW(
                source.as_ptr(),
                destination.as_ptr(),
                MOVEFILE_WRITE_THROUGH,
            )
        };
        if succeeded == 0 {
            return Err(std::io::Error::last_os_error());
        }
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        let _ = (staging, target);
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "no-replace finalization is not implemented on this platform",
        ))
    }
}

fn ensure_canonical_path_matches(path: &Path) -> Result<(), CopyError> {
    let canonical =
        fs::canonicalize(path).map_err(|error| io_error("path_canonicalization_failed", &error))?;
    #[cfg(windows)]
    {
        let requested = normalize_windows_path(&path.to_string_lossy());
        let resolved = normalize_windows_path(&canonical.to_string_lossy());
        if requested != resolved {
            return Err(CopyError::new(
                "path_alias_refused",
                "The path resolves through a reparse point or non-canonical alias.",
            ));
        }
    }
    #[cfg(not(windows))]
    if canonical != path {
        return Err(CopyError::new(
            "path_alias_refused",
            "The path does not resolve to its canonical location.",
        ));
    }
    Ok(())
}

#[cfg(windows)]
fn normalize_windows_path(path: &str) -> String {
    path.strip_prefix("\\\\?\\")
        .unwrap_or(path)
        .trim_end_matches(['\\', '/'])
        .to_lowercase()
}

fn open_journal(app_data: &Path) -> Result<Connection, CopyError> {
    fs::create_dir_all(app_data).map_err(|error| io_error("journal_directory_failed", &error))?;
    let path = app_data.join("operations.sqlite3");
    let connection = Connection::open(path).map_err(|error| {
        CopyError::new(
            "journal_open_failed",
            format!("The operation journal could not be opened: {error}"),
        )
    })?;
    connection.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS operation_records (sequence INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, item_id TEXT NOT NULL, event_type TEXT NOT NULL, payload TEXT NOT NULL, created_ms INTEGER NOT NULL);")
        .map_err(|error| CopyError::new("journal_init_failed", format!("The operation journal could not be initialized: {error}")))?;
    Ok(connection)
}

fn write_record<T: Serialize>(
    connection: &mut Connection,
    job_id: &str,
    item_id: &str,
    event: &str,
    payload: &T,
) -> Result<(), CopyError> {
    let json = serde_json::to_string(payload).map_err(|error| {
        CopyError::new(
            "journal_serialize_failed",
            format!("The journal record could not be encoded: {error}"),
        )
    })?;
    let transaction = connection.transaction().map_err(|error| {
        CopyError::new(
            "journal_transaction_failed",
            format!("The journal transaction could not start: {error}"),
        )
    })?;
    transaction.execute("INSERT INTO operation_records (job_id, item_id, event_type, payload, created_ms) VALUES (?1, ?2, ?3, ?4, ?5)", params![job_id, item_id, event, json, now_ms() as i64])
        .map_err(|error| CopyError::new("journal_write_failed", format!("The journal record could not be written: {error}")))?;
    transaction.commit().map_err(|error| {
        CopyError::new(
            "journal_flush_failed",
            format!("The journal record could not be durably committed: {error}"),
        )
    })
}

fn read_recovery_items(app_data: &Path) -> Result<Vec<CopyRecoveryItem>, CopyError> {
    let journal_path = app_data.join("operations.sqlite3");
    if !journal_path.exists() {
        return Ok(Vec::new());
    }
    let connection = open_journal(app_data)?;
    let mut statement = connection.prepare("SELECT job_id, item_id, event_type, payload FROM operation_records WHERE event_type LIKE 'ITEM_COPY_%' OR event_type LIKE 'ITEM_MOVE_%' OR event_type = 'ITEM_ORPHAN_STAGING_PENDING' OR event_type = 'DESTINATION_VERIFIED_SOURCE_DELETE_PENDING' OR event_type = 'SOURCE_DELETION_PENDING_CONFIRMATION' ORDER BY sequence")
        .map_err(|error| CopyError::new("recovery_query_failed", format!("Copy recovery records could not be queried: {error}")))?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .map_err(|error| {
            CopyError::new(
                "recovery_query_failed",
                format!("Copy recovery records could not be read: {error}"),
            )
        })?;
    let mut states =
        std::collections::BTreeMap::<(String, String), (bool, CopyRecoveryItem)>::new();
    for row in rows {
        let (job_id, item_id, event, payload) = row.map_err(|error| {
            CopyError::new(
                "recovery_row_invalid",
                format!("A copy recovery record is unreadable: {error}"),
            )
        })?;
        let value: serde_json::Value = serde_json::from_str(&payload).unwrap_or_default();
        let entry = states
            .entry((job_id.clone(), item_id.clone()))
            .or_insert_with(|| {
                (
                    false,
                    CopyRecoveryItem {
                        job_id: job_id.clone(),
                        item_id: item_id.clone(),
                        operation: if event.starts_with("ITEM_MOVE_")
                            || event == "DESTINATION_VERIFIED_SOURCE_DELETE_PENDING"
                            || event == "SOURCE_DELETION_PENDING_CONFIRMATION"
                        {
                            "move".to_owned()
                        } else {
                            "copy".to_owned()
                        },
                        source_path: String::new(),
                        target_path: String::new(),
                        staging_path: String::new(),
                        last_state: String::new(),
                    },
                )
            });
        entry.1.last_state = event.clone();
        if event == "ITEM_COPY_STAGE_STARTED"
            || event == "ITEM_MOVE_RENAME_STARTED"
            || event == "ITEM_MOVE_STAGE_STARTED"
            || event == "DESTINATION_VERIFIED_SOURCE_DELETE_PENDING"
        {
            if let Some(s) = value.get("sourcePath").and_then(|part| part.as_str()) {
                entry.1.source_path = s.to_owned();
            }
            if let Some(t) = value.get("targetPath").and_then(|part| part.as_str()) {
                entry.1.target_path = t.to_owned();
            }
            if let Some(st) = value.get("stagingPath").and_then(|part| part.as_str()) {
                entry.1.staging_path = st.to_owned();
            }
        }
        if event == "ITEM_COPY_COMPLETED"
            || event == "ITEM_COPY_FAILED"
            || event == "ITEM_COPY_SKIPPED_CONFLICT"
            || event == "ITEM_MOVE_COMPLETED"
            || event == "ITEM_MOVE_FAILED_SOURCE_PRESERVED"
            || event == "ITEM_MOVE_CANCELLED_SOURCE_PRESERVED"
            || event == "ITEM_MOVE_COPIED_SOURCE_REMAINS"
        {
            entry.0 = true;
        }
        if event == "ITEM_ORPHAN_STAGING_PENDING"
            || event == "DESTINATION_VERIFIED_SOURCE_DELETE_PENDING"
        {
            entry.0 = false;
        }
    }
    Ok(states
        .into_values()
        .filter_map(|(terminal, item)| (!terminal).then_some(item))
        .collect())
}

fn new_job_id() -> String {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    let sequence = NEXT_JOB_ID.fetch_add(1, Ordering::Relaxed);
    format!("{:x}-{:x}-{:x}", std::process::id(), timestamp, sequence)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or_default()
}

fn check_copy_cancellation() -> Result<(), CopyError> {
    let control = COPY_CONTROL.lock().map_err(|_| {
        CopyError::new(
            "copy_control_unavailable",
            "Copy control state is unavailable; the source was preserved.",
        )
    })?;
    if control.cancellation_requested {
        Err(CopyError::new(
            "cancelled",
            "Copy cancelled before finalization. The source was preserved; any staged data is retained for review.",
        ))
    } else {
        Ok(())
    }
}

fn reset_copy_control() -> Result<(), CopyError> {
    let mut control = COPY_CONTROL.lock().map_err(|_| {
        CopyError::new(
            "copy_control_unavailable",
            "Copy control state is unavailable; the operation was not started.",
        )
    })?;
    *control = CopyControl {
        cancellation_requested: false,
        finalization_started: false,
    };
    Ok(())
}

fn begin_finalization() -> Result<(), CopyError> {
    let mut control = COPY_CONTROL.lock().map_err(|_| {
        CopyError::new(
            "copy_control_unavailable",
            "Copy control state is unavailable; staged data was preserved.",
        )
    })?;
    if control.cancellation_requested {
        return Err(CopyError::new(
            "cancelled",
            "Copy cancelled before finalization. The source was preserved; staged data, if any, is retained for review.",
        ));
    }
    control.finalization_started = true;
    Ok(())
}

fn io_error(code: &str, error: &std::io::Error) -> CopyError {
    let (code, message) = if error.kind() == std::io::ErrorKind::PermissionDenied {
        (
            "permission_denied",
            "Windows denied access to a source or destination item.".to_owned(),
        )
    } else if error.kind() == std::io::ErrorKind::NotFound {
        (
            "path_missing",
            "A source or destination item no longer exists.".to_owned(),
        )
    } else if error.kind() == std::io::ErrorKind::AlreadyExists {
        (
            "destination_conflict",
            "An item with that name already exists. Nothing was overwritten.".to_owned(),
        )
    } else {
        (code, error.to_string())
    };
    CopyError::new(code, message)
}
