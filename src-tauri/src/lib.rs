use blake3::Hasher;
use serde::{Deserialize, Serialize};
use std::fs::{self, DirEntry, File, ReadDir};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::ipc::Channel;

pub mod archive;
pub mod clipboard;
pub mod converter;
pub mod copy_ops;
pub mod icons;
pub mod pane_watcher;
pub mod platform;
pub mod recycle_bin;
pub mod search_index;
pub mod storage_intel;
#[cfg(windows)]
use std::os::windows::fs::MetadataExt;
#[cfg(windows)]
use tauri::Emitter;
#[cfg(windows)]
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_READONLY, FILE_ATTRIBUTE_REPARSE_POINT,
    FILE_ATTRIBUTE_SYSTEM, GetLogicalDrives,
};
#[cfg(windows)]
use windows_sys::Win32::UI::Shell::{SHQueryRecycleBinW, SHQUERYRBINFO};

const FIRST_BATCH_SIZE: usize = 200;
const NEXT_BATCH_SIZE: usize = 2_500;
const MAX_TEXT_PREVIEW_BYTES: usize = 512 * 1024;
const MAX_IMAGE_PREVIEW_BYTES: usize = 16 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES: usize = 8 * 1024 * 1024;
const MAX_MEDIA_PREVIEW_BYTES: usize = 48 * 1024 * 1024;
const CHECKSUM_BUFFER_BYTES: usize = 256 * 1024;

const TEXT_PREVIEW_EXTENSIONS: &[&str] = &[
    "txt", "md", "markdown", "json", "toml", "yaml", "yml", "rs", "ts", "tsx", "js", "jsx",
    "css", "html", "xml", "csv", "log", "ini", "cfg", "conf", "sh", "ps1", "bat", "cmd", "py",
    "c", "cpp", "h", "hpp", "java", "go", "sql", "gitignore", "env",
];

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    Directory,
    File,
    Link,
    Other,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct DirectoryEntry {
    pub name: String,
    pub path: String,
    pub kind: EntryKind,
    pub size: Option<String>,
    pub modified_ms: Option<u64>,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub custom_shell_icon: bool,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DirectoryErrorCode {
    EmptyPath,
    NotFound,
    PermissionDenied,
    NotDirectory,
    AlreadyExists,
    InvalidEntryName,
    UnsupportedNameEncoding,
    UnsupportedPreview,
    PreviewTooLarge,
    InvalidPreviewFile,
    ReadFailed,
    TaskFailed,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct DirectoryError {
    pub code: DirectoryErrorCode,
    pub message: String,
}

impl DirectoryError {
    fn new(code: DirectoryErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    fn from_io(error: &std::io::Error) -> Self {
        let code = match error.kind() {
            std::io::ErrorKind::NotFound => DirectoryErrorCode::NotFound,
            std::io::ErrorKind::PermissionDenied => DirectoryErrorCode::PermissionDenied,
            std::io::ErrorKind::NotADirectory => DirectoryErrorCode::NotDirectory,
            std::io::ErrorKind::AlreadyExists => DirectoryErrorCode::AlreadyExists,
            _ => DirectoryErrorCode::ReadFailed,
        };

        let message = match code {
            DirectoryErrorCode::NotFound => "This location no longer exists.",
            DirectoryErrorCode::PermissionDenied => "Windows denied access to this location.",
            DirectoryErrorCode::NotDirectory => "The selected path is not a directory.",
            DirectoryErrorCode::AlreadyExists => {
                "An item with that name already exists. Nothing was overwritten."
            }
            _ => "The directory operation could not be completed.",
        };

        Self::new(code, message)
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct BreadcrumbSegment {
    pub name: String,
    pub path: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct StartLocation {
    pub label: String,
    pub path: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub free_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volume_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_system: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drive_type: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct RecycleBinSummary {
    pub item_count: u64,
    pub total_bytes: u64,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct TextPreview {
    pub content: String,
    pub truncated: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenameRequest {
    pub source: String,
    pub new_name: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BatchRenameOutcome {
    pub source_path: String,
    pub target_path: String,
    pub status: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileChecksum {
    pub algorithm: String,
    pub digest: String,
    pub bytes_hashed: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum DirectoryStreamEvent {
    Batch {
        entries: Vec<DirectoryEntry>,
        is_first_batch: bool,
        total_so_far: usize,
    },
    Complete {
        total_entries: usize,
    },
}

/// A one-level, lazy directory listing. Entries are never recursively traversed.
#[derive(Debug)]
pub struct DirectoryListing {
    entries: ReadDir,
}

impl DirectoryListing {
    pub fn open(path: &Path) -> Result<Self, DirectoryError> {
        if path.as_os_str().is_empty() {
            return Err(DirectoryError::new(
                DirectoryErrorCode::EmptyPath,
                "Enter a folder path or choose a folder.",
            ));
        }

        let entries = fs::read_dir(path).map_err(|error| DirectoryError::from_io(&error))?;
        Ok(Self { entries })
    }
}

impl Iterator for DirectoryListing {
    type Item = Result<DirectoryEntry, DirectoryError>;

    fn next(&mut self) -> Option<Self::Item> {
        let entry = match self.entries.next()? {
            Ok(entry) => entry,
            Err(error) => return Some(Err(DirectoryError::from_io(&error))),
        };

        Some(directory_entry(entry))
    }
}

fn is_hidden_entry(name: &str, metadata: Option<&fs::Metadata>) -> bool {
    if name.starts_with('.') {
        return true;
    }
    #[cfg(windows)]
    if let Some(meta) = metadata {
        if (meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN) != 0 {
            return true;
        }
    }
    false
}

fn has_custom_shell_icon(kind: &EntryKind, metadata: Option<&fs::Metadata>, path: &Path) -> bool {
    if *kind != EntryKind::Directory {
        return false;
    }
    #[cfg(windows)]
    {
        metadata.is_some_and(|meta| {
            (meta.file_attributes() & (FILE_ATTRIBUTE_READONLY | FILE_ATTRIBUTE_SYSTEM)) != 0
                && path.join("desktop.ini").is_file()
        })
    }
    #[cfg(not(windows))]
    {
        let _ = (metadata, path);
        false
    }
}

fn directory_entry(entry: DirEntry) -> Result<DirectoryEntry, DirectoryError> {
    let file_type = entry
        .file_type()
        .map_err(|error| DirectoryError::from_io(&error))?;
    let metadata = entry.metadata().ok();

    #[cfg(windows)]
    let is_reparse = metadata
        .as_ref()
        .is_some_and(|meta| (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0);
    #[cfg(not(windows))]
    let is_reparse = false;

    let kind = if file_type.is_symlink() || is_reparse {
        EntryKind::Link
    } else if file_type.is_dir() {
        EntryKind::Directory
    } else if file_type.is_file() {
        EntryKind::File
    } else {
        EntryKind::Other
    };

    let name = entry.file_name().into_string().map_err(|_| {
        DirectoryError::new(
            DirectoryErrorCode::UnsupportedNameEncoding,
            "A file name in this location cannot be represented safely.",
        )
    })?;
    let path = entry.path().into_os_string().into_string().map_err(|_| {
        DirectoryError::new(
            DirectoryErrorCode::UnsupportedNameEncoding,
            "An entry path in this location cannot be represented safely.",
        )
    })?;

    let size = if kind == EntryKind::File {
        metadata.as_ref().map(|meta| meta.len().to_string())
    } else {
        None
    };
    let modified_ms = metadata.as_ref().and_then(modified_time_ms);
    let hidden = is_hidden_entry(&name, metadata.as_ref());
    let entry_path = entry.path();
    let custom_shell_icon = has_custom_shell_icon(&kind, metadata.as_ref(), &entry_path);

    Ok(DirectoryEntry {
        name,
        path,
        kind,
        size,
        modified_ms,
        hidden,
        custom_shell_icon,
    })
}

fn directory_entry_from_path(path: &Path) -> Result<DirectoryEntry, DirectoryError> {
    let metadata = fs::symlink_metadata(path).map_err(|error| DirectoryError::from_io(&error))?;
    let file_type = metadata.file_type();
    #[cfg(windows)]
    let is_reparse = (metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
    #[cfg(not(windows))]
    let is_reparse = false;

    let kind = if file_type.is_symlink() || is_reparse {
        EntryKind::Link
    } else if file_type.is_dir() {
        EntryKind::Directory
    } else if file_type.is_file() {
        EntryKind::File
    } else {
        EntryKind::Other
    };

    let name = path
        .file_name()
        .ok_or_else(|| {
            DirectoryError::new(
                DirectoryErrorCode::InvalidEntryName,
                "The item does not have a valid file or folder name.",
            )
        })?
        .to_os_string()
        .into_string()
        .map_err(|_| {
            DirectoryError::new(
                DirectoryErrorCode::UnsupportedNameEncoding,
                "A file name in this location cannot be represented safely.",
            )
        })?;
    let path_string = path
        .as_os_str()
        .to_os_string()
        .into_string()
        .map_err(|_| {
            DirectoryError::new(
                DirectoryErrorCode::UnsupportedNameEncoding,
                "An entry path in this location cannot be represented safely.",
            )
        })?;

    let size = if kind == EntryKind::File {
        Some(metadata.len().to_string())
    } else {
        None
    };
    let modified_ms = modified_time_ms(&metadata);
    let hidden = is_hidden_entry(&name, Some(&metadata));
    let custom_shell_icon = has_custom_shell_icon(&kind, Some(&metadata), path);

    Ok(DirectoryEntry {
        name,
        path: path_string,
        kind,
        size,
        modified_ms,
        hidden,
        custom_shell_icon,
    })
}

fn validate_entry_name(name: &str) -> Result<(), DirectoryError> {
    if name.trim().is_empty() {
        return Err(DirectoryError::new(
            DirectoryErrorCode::InvalidEntryName,
            "Enter a non-empty name.",
        ));
    }
    if name == "." || name == ".." {
        return Err(DirectoryError::new(
            DirectoryErrorCode::InvalidEntryName,
            "Relative path segments '.' and '..' cannot be used as an item name.",
        ));
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return Err(DirectoryError::new(
            DirectoryErrorCode::InvalidEntryName,
            "Windows file and folder names cannot end with a space or period.",
        ));
    }
    if name.chars().any(|ch| {
        matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || ch.is_control()
    }) {
        return Err(DirectoryError::new(
            DirectoryErrorCode::InvalidEntryName,
            "Names cannot contain path separators or reserved characters (< > : \" / \\ | ? *).",
        ));
    }
    let stem = name.split('.').next().unwrap_or(name).trim();
    let reserved = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
        "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    if reserved
        .iter()
        .any(|candidate| stem.eq_ignore_ascii_case(candidate))
    {
        return Err(DirectoryError::new(
            DirectoryErrorCode::InvalidEntryName,
            "That name is reserved by Windows and cannot be used.",
        ));
    }
    Ok(())
}

pub fn create_folder_at(parent: &Path, name: &str) -> Result<DirectoryEntry, DirectoryError> {
    if parent.as_os_str().is_empty() {
        return Err(DirectoryError::new(
            DirectoryErrorCode::EmptyPath,
            "Open a folder before creating a new folder.",
        ));
    }
    validate_entry_name(name)?;
    let parent_meta =
        fs::symlink_metadata(parent).map_err(|error| DirectoryError::from_io(&error))?;
    if !parent_meta.is_dir() {
        return Err(DirectoryError::new(
            DirectoryErrorCode::NotDirectory,
            "The destination is not a folder.",
        ));
    }
    #[cfg(windows)]
    if (parent_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
        return Err(DirectoryError::new(
            DirectoryErrorCode::ReadFailed,
            "Veyra refuses to create folders through an unverified reparse point.",
        ));
    }

    let target = parent.join(name);
    if fs::symlink_metadata(&target).is_ok() {
        return Err(DirectoryError::new(
            DirectoryErrorCode::AlreadyExists,
            "An item with that name already exists. Nothing was overwritten.",
        ));
    }
    fs::create_dir(&target).map_err(|error| DirectoryError::from_io(&error))?;
    directory_entry_from_path(&target)
}

pub fn rename_entry_at(source: &Path, new_name: &str) -> Result<DirectoryEntry, DirectoryError> {
    if source.as_os_str().is_empty() {
        return Err(DirectoryError::new(
            DirectoryErrorCode::EmptyPath,
            "Select an item to rename.",
        ));
    }
    validate_entry_name(new_name)?;
    let source_meta =
        fs::symlink_metadata(source).map_err(|error| DirectoryError::from_io(&error))?;
    #[cfg(windows)]
    if (source_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
        return Err(DirectoryError::new(
            DirectoryErrorCode::ReadFailed,
            "Veyra will not rename a symlink, junction, or reparse point.",
        ));
    }
    if source_meta.file_type().is_symlink() {
        return Err(DirectoryError::new(
            DirectoryErrorCode::ReadFailed,
            "Veyra will not rename a symbolic link.",
        ));
    }

    let parent = source.parent().ok_or_else(|| {
        DirectoryError::new(
            DirectoryErrorCode::InvalidEntryName,
            "Root locations and drives cannot be renamed.",
        )
    })?;
    let target = parent.join(new_name);
    if target == source {
        return directory_entry_from_path(source);
    }
    let is_case_only_rename = source
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|orig| orig.eq_ignore_ascii_case(new_name) && orig != new_name);
    if !is_case_only_rename && fs::symlink_metadata(&target).is_ok() {
        return Err(DirectoryError::new(
            DirectoryErrorCode::AlreadyExists,
            "An item with that name already exists. Nothing was overwritten.",
        ));
    }

    #[cfg(windows)]
    {
        use std::os::windows::{
            ffi::OsStrExt,
            fs::{OpenOptionsExt, MetadataExt},
            io::AsRawHandle,
        };
        use windows_sys::Win32::Storage::FileSystem::{
            DELETE, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_READ_ATTRIBUTES, FILE_RENAME_INFO, FILE_SHARE_READ, FileRenameInfo,
            SetFileInformationByHandle,
        };

        let mut options = fs::OpenOptions::new();
        options.access_mode(DELETE | FILE_READ_ATTRIBUTES);
        options.share_mode(FILE_SHARE_READ);
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
        let handle = options
            .open(source)
            .map_err(|error| DirectoryError::from_io(&error))?;
        let opened_meta = handle
            .metadata()
            .map_err(|error| DirectoryError::from_io(&error))?;
        if (opened_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return Err(DirectoryError::new(
                DirectoryErrorCode::ReadFailed,
                "The item changed into a reparse point and was not renamed.",
            ));
        }

        let wide = target.as_os_str().encode_wide().collect::<Vec<_>>();
        let offset = std::mem::offset_of!(FILE_RENAME_INFO, FileName);
        let byte_len = offset + wide.len() * std::mem::size_of::<u16>();
        let mut buffer = vec![0_u64; byte_len.div_ceil(std::mem::size_of::<u64>())];
        let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
        unsafe {
            info.write(FILE_RENAME_INFO {
                Anonymous: std::mem::zeroed(),
                RootDirectory: std::ptr::null_mut(),
                FileNameLength: (wide.len() * 2) as u32,
                FileName: [0],
            });
            (*info).Anonymous.ReplaceIfExists = false;
            std::ptr::copy_nonoverlapping(wide.as_ptr(), (*info).FileName.as_mut_ptr(), wide.len());
        }
        let ok = unsafe {
            SetFileInformationByHandle(
                handle.as_raw_handle() as _,
                FileRenameInfo,
                info.cast(),
                byte_len as u32,
            )
        };
        if ok == 0 {
            let error = std::io::Error::last_os_error();
            return Err(DirectoryError::from_io(&error));
        }
    }

    #[cfg(not(windows))]
    {
        fs::rename(source, &target).map_err(|error| DirectoryError::from_io(&error))?;
    }

    directory_entry_from_path(&target)
}

pub fn compute_file_checksum_at(path: &Path) -> Result<FileChecksum, DirectoryError> {
    let metadata = fs::symlink_metadata(path).map_err(|error| DirectoryError::from_io(&error))?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err(DirectoryError::new(
            DirectoryErrorCode::InvalidPreviewFile,
            "Checksums can only be calculated for regular files.",
        ));
    }
    #[cfg(windows)]
    if (metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
        return Err(DirectoryError::new(
            DirectoryErrorCode::InvalidPreviewFile,
            "Veyra refuses to hash a reparse point.",
        ));
    }

    let mut file = File::open(path).map_err(|error| DirectoryError::from_io(&error))?;
    let mut hasher = Hasher::new();
    let mut buffer = vec![0_u8; CHECKSUM_BUFFER_BYTES];
    let mut bytes_hashed = 0_u64;

    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|error| DirectoryError::from_io(&error))?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
        bytes_hashed += count as u64;
    }

    Ok(FileChecksum {
        algorithm: "BLAKE3".to_owned(),
        digest: hasher.finalize().to_hex().to_string(),
        bytes_hashed,
    })
}

fn modified_time_ms(metadata: &fs::Metadata) -> Option<u64> {
    let elapsed = metadata.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    u64::try_from(elapsed.as_millis()).ok()
}

fn breadcrumbs(path: &Path) -> Vec<BreadcrumbSegment> {
    let mut ancestors = path
        .ancestors()
        .filter(|ancestor| !ancestor.as_os_str().is_empty())
        .collect::<Vec<_>>();
    ancestors.reverse();

    ancestors
        .into_iter()
        .filter_map(|ancestor| {
            let path = ancestor.to_str()?.to_owned();
            let name = ancestor
                .file_name()
                .and_then(|name| name.to_str())
                .map(str::to_owned)
                .unwrap_or_else(|| path.clone());
            Some(BreadcrumbSegment { name, path })
        })
        .collect()
}

#[tauri::command]
async fn list_directory(
    path: String,
    on_event: Channel<DirectoryStreamEvent>,
) -> Result<(), DirectoryError> {
    let path = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || stream_directory(path, on_event))
        .await
        .map_err(|_| {
            DirectoryError::new(
                DirectoryErrorCode::TaskFailed,
                "The directory read could not be completed.",
            )
        })?
}

fn stream_directory(
    path: PathBuf,
    on_event: Channel<DirectoryStreamEvent>,
) -> Result<(), DirectoryError> {
    let mut listing = DirectoryListing::open(&path)?;
    let mut first_batch = true;
    let mut batch_limit = FIRST_BATCH_SIZE;
    let mut batch = Vec::with_capacity(FIRST_BATCH_SIZE);
    let mut total_entries = 0usize;

    for entry in &mut listing {
        batch.push(entry?);
        total_entries += 1;

        if batch.len() == batch_limit {
            if on_event
                .send(DirectoryStreamEvent::Batch {
                    entries: std::mem::take(&mut batch),
                    is_first_batch: first_batch,
                    total_so_far: total_entries,
                })
                .is_err()
            {
                return Ok(());
            }

            first_batch = false;
            batch_limit = NEXT_BATCH_SIZE;
            batch = Vec::with_capacity(NEXT_BATCH_SIZE);
        }
    }

    if !batch.is_empty()
        && on_event
            .send(DirectoryStreamEvent::Batch {
                entries: batch,
                is_first_batch: first_batch,
                total_so_far: total_entries,
            })
            .is_err()
    {
        return Ok(());
    }

    let _ = on_event.send(DirectoryStreamEvent::Complete { total_entries });
    Ok(())
}

#[tauri::command]
fn path_ancestors(path: String) -> Result<Vec<BreadcrumbSegment>, DirectoryError> {
    let path = PathBuf::from(path);
    if path.as_os_str().is_empty() {
        return Err(DirectoryError::new(
            DirectoryErrorCode::EmptyPath,
            "Enter a folder path or choose a folder.",
        ));
    }

    Ok(breadcrumbs(&path))
}

pub fn format_drive_display_name(
    letter: char,
    volume_name: Option<&str>,
    drive_type: &str,
) -> String {
    if let Some(name) = volume_name {
        let trimmed = name.trim();
        if !trimmed.is_empty() {
            return format!("{trimmed} ({letter}:)");
        }
    }
    match drive_type {
        "removable" => format!("Removable Drive ({letter}:)"),
        "network" => format!("Network Drive ({letter}:)"),
        "cdrom" => format!("Optical Drive ({letter}:)"),
        "ramdisk" => format!("RAM Disk ({letter}:)"),
        _ => format!("Local Disk ({letter}:)"),
    }
}

#[cfg(windows)]
fn start_drive_monitor(app_handle: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut last_mask = unsafe { GetLogicalDrives() };
        loop {
            std::thread::sleep(std::time::Duration::from_millis(1500));
            let next_mask = unsafe { GetLogicalDrives() };
            if next_mask != last_mask {
                last_mask = next_mask;
                let _ = app_handle.emit("veyra://drives-changed", next_mask);
            }
        }
    });
}

#[tauri::command]
fn start_locations() -> Result<Vec<StartLocation>, DirectoryError> {
    let mut locations = vec![StartLocation {
        label: "Home".to_owned(),
        path: String::new(),
        kind: "home".to_owned(),
        total_bytes: None,
        free_bytes: None,
        volume_name: None,
        file_system: None,
        drive_type: None,
    }];

    // Ask Windows for the user's redirected known-folder paths, without enumerating Home.
    let shortcuts = [
        ("Desktop", dirs::desktop_dir()),
        ("Documents", dirs::document_dir()),
        ("Downloads", dirs::download_dir()),
        ("Pictures", dirs::picture_dir()),
        ("Music", dirs::audio_dir()),
        ("Videos", dirs::video_dir()),
    ];
    for (label, path) in shortcuts {
        if let Some(path) = path.filter(|path| path.is_dir()) {
            locations.push(StartLocation {
                label: label.to_owned(),
                path: path.into_os_string().into_string().map_err(|_| {
                    DirectoryError::new(
                        DirectoryErrorCode::UnsupportedNameEncoding,
                        "A known folder path cannot be represented safely.",
                    )
                })?,
                kind: "shortcut".to_owned(),
                total_bytes: None,
                free_bytes: None,
                volume_name: None,
                file_system: None,
                drive_type: None,
            });
        }
    }

    for volume in platform::enumerate_volumes() {
        locations.push(StartLocation {
            label: volume.label,
            path: volume.path,
            kind: "drive".to_owned(),
            total_bytes: volume.total_bytes,
            free_bytes: volume.free_bytes,
            volume_name: volume.volume_name,
            file_system: volume.file_system,
            drive_type: volume.drive_type,
        });
    }

    Ok(locations)
}

#[tauri::command]
async fn create_folder(parent: String, name: String) -> Result<DirectoryEntry, DirectoryError> {
    tauri::async_runtime::spawn_blocking(move || create_folder_at(Path::new(&parent), &name))
        .await
        .map_err(|_| {
            DirectoryError::new(
                DirectoryErrorCode::TaskFailed,
                "The folder could not be created.",
            )
        })?
}

#[tauri::command]
async fn rename_item(source: String, new_name: String) -> Result<DirectoryEntry, DirectoryError> {
    tauri::async_runtime::spawn_blocking(move || rename_entry_at(Path::new(&source), &new_name))
        .await
        .map_err(|_| {
            DirectoryError::new(
                DirectoryErrorCode::TaskFailed,
                "The item could not be renamed.",
            )
        })?
}

pub fn batch_rename_entries_at(
    items: &[BatchRenameRequest],
) -> Result<Vec<BatchRenameOutcome>, DirectoryError> {
    if items.is_empty() {
        return Err(DirectoryError::new(
            DirectoryErrorCode::InvalidEntryName,
            "Select at least one item to rename.",
        ));
    }

    let mut seen_targets = std::collections::HashSet::with_capacity(items.len());
    let mut batch_sources = std::collections::HashSet::with_capacity(items.len());
    for item in items {
        let source = Path::new(&item.source);
        if cfg!(windows) {
            batch_sources.insert(source.to_string_lossy().to_ascii_lowercase());
        } else {
            batch_sources.insert(source.to_string_lossy().into_owned());
        }
    }

    for item in items {
        validate_entry_name(&item.new_name)?;
        let source = Path::new(&item.source);
        let parent = source.parent().ok_or_else(|| {
            DirectoryError::new(
                DirectoryErrorCode::InvalidEntryName,
                "Root locations and drives cannot be renamed.",
            )
        })?;
        let target = parent.join(&item.new_name);
        let target_key = if cfg!(windows) {
            target.to_string_lossy().to_ascii_lowercase()
        } else {
            target.to_string_lossy().into_owned()
        };
        if !seen_targets.insert(target_key.clone()) {
            return Err(DirectoryError::new(
                DirectoryErrorCode::AlreadyExists,
                "Two or more items resolve to the same target name. Nothing was renamed.",
            ));
        }

        if target != source {
            let is_case_only = source
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|orig| {
                    orig.eq_ignore_ascii_case(&item.new_name) && orig != item.new_name
                });
            // Targets colliding with an existing sibling outside this rename batch are rejected before modifying disk.
            if !is_case_only && !batch_sources.contains(&target_key) && fs::symlink_metadata(&target).is_ok() {
                return Err(DirectoryError::new(
                    DirectoryErrorCode::AlreadyExists,
                    format!(
                        "Target already exists: {}. Nothing was renamed.",
                        item.new_name
                    ),
                ));
            }
        }
    }

    let mut outcomes = Vec::with_capacity(items.len());
    for item in items {
        let source = Path::new(&item.source);
        let parent = match source.parent() {
            Some(parent) => parent,
            None => continue,
        };
        let target = parent.join(&item.new_name);
        if target == source {
            outcomes.push(BatchRenameOutcome {
                source_path: item.source.clone(),
                target_path: item.source.clone(),
                status: "skipped".to_owned(),
                message: "Name unchanged.".to_owned(),
            });
            continue;
        }
        match rename_entry_at(source, &item.new_name) {
            Ok(entry) => outcomes.push(BatchRenameOutcome {
                source_path: item.source.clone(),
                target_path: entry.path,
                status: "completed".to_owned(),
                message: format!("Renamed to {}.", entry.name),
            }),
            Err(error) => outcomes.push(BatchRenameOutcome {
                source_path: item.source.clone(),
                target_path: target.to_string_lossy().into_owned(),
                status: "failed".to_owned(),
                message: error.message,
            }),
        }
    }

    Ok(outcomes)
}

#[tauri::command]
async fn batch_rename_items(
    items: Vec<BatchRenameRequest>,
) -> Result<Vec<BatchRenameOutcome>, DirectoryError> {
    tauri::async_runtime::spawn_blocking(move || batch_rename_entries_at(&items))
        .await
        .map_err(|_| {
            DirectoryError::new(
                DirectoryErrorCode::TaskFailed,
                "The batch rename could not be completed.",
            )
        })?
}

#[tauri::command]
async fn compute_file_checksum(path: String) -> Result<FileChecksum, DirectoryError> {
    tauri::async_runtime::spawn_blocking(move || compute_file_checksum_at(Path::new(&path)))
        .await
        .map_err(|_| {
            DirectoryError::new(
                DirectoryErrorCode::TaskFailed,
                "The file checksum could not be computed.",
            )
        })?
}

#[tauri::command]
fn recycle_bin_summary() -> Result<RecycleBinSummary, String> {
    #[cfg(windows)]
    {
        let mut info = SHQUERYRBINFO {
            cbSize: std::mem::size_of::<SHQUERYRBINFO>() as u32,
            ..Default::default()
        };
        // A null root asks Windows for the aggregate Recycle Bin state across drives.
        let result = unsafe { SHQueryRecycleBinW(std::ptr::null(), &mut info) };
        if result < 0 {
            return Err("Windows could not read the Recycle Bin status.".to_owned());
        }

        Ok(RecycleBinSummary {
            item_count: u64::try_from(info.i64NumItems).unwrap_or(0),
            total_bytes: u64::try_from(info.i64Size).unwrap_or(0),
        })
    }

    #[cfg(target_os = "linux")]
    {
        recycle_bin::linux_trash_summary()
    }

    #[cfg(all(not(windows), not(target_os = "linux")))]
    {
        Err("Recycle Bin status is not supported on this platform yet.".to_owned())
    }
}

fn read_text_preview_at(path: PathBuf) -> Result<TextPreview, DirectoryError> {
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let is_text = TEXT_PREVIEW_EXTENSIONS.contains(&extension.as_str());
    if !is_text {
        return Err(DirectoryError::new(
            DirectoryErrorCode::UnsupportedPreview,
            "Text preview is available for plain-text, Markdown, and source-code files.",
        ));
    }

    let metadata = fs::metadata(&path).map_err(|error| DirectoryError::from_io(&error))?;
    if !metadata.is_file() {
        return Err(DirectoryError::new(
            DirectoryErrorCode::InvalidPreviewFile,
            "This item is not a file.",
        ));
    }

    let mut bytes = Vec::with_capacity(MAX_TEXT_PREVIEW_BYTES + 1);
    File::open(&path)
        .map_err(|error| DirectoryError::from_io(&error))?
        .take((MAX_TEXT_PREVIEW_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| DirectoryError::from_io(&error))?;
    let truncated = bytes.len() > MAX_TEXT_PREVIEW_BYTES;
    if truncated {
        bytes.truncate(MAX_TEXT_PREVIEW_BYTES);
    }
    if bytes.contains(&0) {
        return Err(DirectoryError::new(
            DirectoryErrorCode::InvalidPreviewFile,
            "This file contains binary data and cannot be previewed as plain text.",
        ));
    }

    Ok(TextPreview {
        content: String::from_utf8_lossy(&bytes).into_owned(),
        truncated,
    })
}

#[tauri::command]
async fn read_text_preview(path: String) -> Result<TextPreview, DirectoryError> {
    tauri::async_runtime::spawn_blocking(move || read_text_preview_at(PathBuf::from(path)))
        .await
        .map_err(|_| {
            DirectoryError::new(
                DirectoryErrorCode::TaskFailed,
                "The text preview could not be read.",
            )
        })?
}

#[tauri::command]
async fn read_image_preview(path: String) -> Result<tauri::ipc::Response, DirectoryError> {
    tauri::async_runtime::spawn_blocking(move || {
        read_image_bytes(PathBuf::from(path), MAX_IMAGE_PREVIEW_BYTES)
    })
    .await
    .map_err(|_| {
        DirectoryError::new(
            DirectoryErrorCode::TaskFailed,
            "The image preview could not be read.",
        )
    })?
}

#[tauri::command]
async fn read_image_thumbnail(path: String) -> Result<tauri::ipc::Response, DirectoryError> {
    tauri::async_runtime::spawn_blocking(move || {
        read_image_bytes(PathBuf::from(path), MAX_THUMBNAIL_BYTES)
    })
    .await
    .map_err(|_| {
        DirectoryError::new(
            DirectoryErrorCode::TaskFailed,
            "The image thumbnail could not be read.",
        )
    })?
}

fn is_reparse_or_symlink(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

fn read_image_bytes(
    path: PathBuf,
    maximum_bytes: usize,
) -> Result<tauri::ipc::Response, DirectoryError> {
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(
        extension.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "ico" | "svg"
    ) {
        return Err(DirectoryError::new(
            DirectoryErrorCode::UnsupportedPreview,
            "Image preview is available for PNG, JPG, WebP, GIF, BMP, ICO, and SVG files.",
        ));
    }

    let metadata = fs::symlink_metadata(&path).map_err(|error| DirectoryError::from_io(&error))?;
    if !metadata.is_file() || is_reparse_or_symlink(&metadata) {
        return Err(DirectoryError::new(
            DirectoryErrorCode::InvalidPreviewFile,
            "This item is not a regular file.",
        ));
    }
    if metadata.len() > maximum_bytes as u64 {
        let limit_megabytes = maximum_bytes / (1024 * 1024);
        return Err(DirectoryError::new(
            DirectoryErrorCode::PreviewTooLarge,
            format!(
                "Image previews are limited to {limit_megabytes} MB. Open the file in its default app instead."
            ),
        ));
    }

    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    File::open(&path)
        .map_err(|error| DirectoryError::from_io(&error))?
        .take((maximum_bytes + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| DirectoryError::from_io(&error))?;
    if bytes.len() > maximum_bytes {
        let limit_megabytes = maximum_bytes / (1024 * 1024);
        return Err(DirectoryError::new(
            DirectoryErrorCode::PreviewTooLarge,
            format!(
                "Image previews are limited to {limit_megabytes} MB. Open the file in its default app instead."
            ),
        ));
    }

    let signature_is_valid = match extension.as_str() {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" | "jpeg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "webp" => bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        "bmp" => bytes.starts_with(b"BM"),
        "ico" => bytes.starts_with(&[0, 0, 1, 0]) || bytes.starts_with(&[0, 0, 2, 0]),
        "svg" => {
            !bytes.contains(&0)
                && std::str::from_utf8(&bytes)
                    .map(|text| text.to_ascii_lowercase().contains("<svg"))
                    .unwrap_or(false)
        }
        _ => false,
    };
    if !signature_is_valid {
        return Err(DirectoryError::new(
            DirectoryErrorCode::InvalidPreviewFile,
            "The file contents do not match its image extension.",
        ));
    }

    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn read_media_preview(path: String) -> Result<tauri::ipc::Response, DirectoryError> {
    let path = PathBuf::from(path);
    let extension = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !matches!(
        extension.as_str(),
        "pdf" | "mp3" | "wav" | "ogg" | "flac" | "m4a" | "mp4" | "webm" | "mov"
    ) {
        return Err(DirectoryError::new(
            DirectoryErrorCode::UnsupportedPreview,
            "Quick Look media preview supports PDF, MP3, WAV, OGG, FLAC, M4A, MP4, WebM, and MOV.",
        ));
    }

    let metadata = fs::symlink_metadata(&path).map_err(|error| DirectoryError::from_io(&error))?;
    if !metadata.is_file() || is_reparse_or_symlink(&metadata) {
        return Err(DirectoryError::new(
            DirectoryErrorCode::InvalidPreviewFile,
            "This item is not a regular file.",
        ));
    }
    if metadata.len() > MAX_MEDIA_PREVIEW_BYTES as u64 {
        let limit_megabytes = MAX_MEDIA_PREVIEW_BYTES / (1024 * 1024);
        return Err(DirectoryError::new(
            DirectoryErrorCode::PreviewTooLarge,
            format!(
                "Inline media previews are limited to {limit_megabytes} MB. Open the file in its default app instead."
            ),
        ));
    }

    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    File::open(&path)
        .map_err(|error| DirectoryError::from_io(&error))?
        .take((MAX_MEDIA_PREVIEW_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| DirectoryError::from_io(&error))?;
    if bytes.len() > MAX_MEDIA_PREVIEW_BYTES {
        let limit_megabytes = MAX_MEDIA_PREVIEW_BYTES / (1024 * 1024);
        return Err(DirectoryError::new(
            DirectoryErrorCode::PreviewTooLarge,
            format!(
                "Inline media previews are limited to {limit_megabytes} MB. Open the file in its default app instead."
            ),
        ));
    }

    let magic_ok = match extension.as_str() {
        "pdf" => bytes.starts_with(b"%PDF-"),
        "wav" => bytes.starts_with(b"RIFF"),
        "ogg" => bytes.starts_with(b"OggS"),
        "flac" => bytes.starts_with(b"fLaC"),
        _ => !bytes.is_empty(),
    };
    if !magic_ok {
        return Err(DirectoryError::new(
            DirectoryErrorCode::InvalidPreviewFile,
            "The file contents do not match its declared media format.",
        ));
    }

    Ok(tauri::ipc::Response::new(bytes))
}

fn resolve_reveal_target_at(path: &Path) -> Result<PathBuf, DirectoryError> {
    if path.to_string_lossy().trim().is_empty() {
        return Err(DirectoryError::new(
            DirectoryErrorCode::EmptyPath,
            "Select a file or folder first.",
        ));
    }
    fs::symlink_metadata(path).map_err(|error| DirectoryError::from_io(&error))?;
    Ok(path.to_path_buf())
}

fn resolve_terminal_directory_at(path: &Path) -> Result<PathBuf, DirectoryError> {
    if path.to_string_lossy().trim().is_empty() {
        return Err(DirectoryError::new(
            DirectoryErrorCode::EmptyPath,
            "Open a folder before launching a terminal.",
        ));
    }
    let metadata = fs::symlink_metadata(path).map_err(|error| DirectoryError::from_io(&error))?;
    if metadata.is_dir() {
        return Ok(path.to_path_buf());
    }
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            if let Ok(parent_meta) = fs::symlink_metadata(parent) {
                if parent_meta.is_dir() {
                    return Ok(parent.to_path_buf());
                }
            }
        }
    }
    Err(DirectoryError::new(
        DirectoryErrorCode::NotDirectory,
        "Could not resolve a folder for the terminal.",
    ))
}

#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), DirectoryError> {
    let target = resolve_reveal_target_at(Path::new(path.trim()))?;
    platform::reveal_in_file_manager(&target)
        .map_err(|msg| DirectoryError::new(DirectoryErrorCode::TaskFailed, msg))
}

#[tauri::command]
fn open_in_terminal(path: String) -> Result<(), DirectoryError> {
    let dir = resolve_terminal_directory_at(Path::new(path.trim()))?;
    platform::open_terminal_in_dir(&dir)
        .map_err(|msg| DirectoryError::new(DirectoryErrorCode::TaskFailed, msg))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            #[cfg(windows)]
            start_drive_monitor(app.handle().clone());
            #[cfg(not(windows))]
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_directory,
            path_ancestors,
            start_locations,
            create_folder,
            rename_item,
            batch_rename_items,
            compute_file_checksum,
            recycle_bin_summary,
            read_text_preview,
            read_image_preview,
            read_image_thumbnail,
            read_media_preview,
            archive::list_archive_entries,
            archive::extract_archive_entries,
            copy_ops::copy_items,
            copy_ops::cancel_copy,
            copy_ops::copy_recovery_items,
            copy_ops::delete_to_recycle_bin,
            copy_ops::delete_items_to_recycle_bin,
            copy_ops::move_item_same_volume,
            copy_ops::move_item,
            clipboard::write_os_clipboard_files,
            clipboard::read_os_clipboard_files,
            search_index::search_index_status,
            search_index::start_index_scope,
            search_index::remove_index_scope,
            search_index::pause_index_walk,
            search_index::resume_index_walk,
            search_index::cancel_index_walk,
            search_index::rebuild_search_index,
            search_index::search_indexed_files,
            converter::detect_converter_engines,
            converter::plan_file_conversions,
            converter::convert_files,
            storage_intel::analyze_folder_space,
            storage_intel::scan_cleanup_candidates,
            storage_intel::find_exact_duplicates,
            storage_intel::cancel_storage_scan,
            recycle_bin::list_recycle_bin_items,
            recycle_bin::restore_recycle_bin_items,
            recycle_bin::delete_recycle_bin_items_permanently,
            recycle_bin::empty_recycle_bin,
            pane_watcher::watch_directory,
            pane_watcher::unwatch_directory,
            reveal_in_explorer,
            open_in_terminal,
            icons::read_native_icon,
            icons::read_custom_icon_file,
            icons::save_custom_icon_bytes,
            icons::import_custom_icon,
            icons::list_icon_pack_folder,
            icons::apply_windows_folder_icon,
            icons::clear_windows_folder_icon
        ])
        .run(tauri::generate_context!())
        .expect("error while running Veyra");
}

#[cfg(test)]
mod tests {
    use super::{
        BatchRenameRequest, DirectoryErrorCode, DirectoryListing, EntryKind,
        batch_rename_entries_at, breadcrumbs, compute_file_checksum_at, create_folder_at,
        rename_entry_at,
    };
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::time::{SystemTime, UNIX_EPOCH};

    struct DisposableDirectory(PathBuf);

    impl DisposableDirectory {
        fn new() -> Self {
            let unique = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock should be after the Unix epoch")
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "veyra-directory-test-{}-{unique}",
                std::process::id()
            ));
            fs::create_dir(&path).expect("create disposable directory fixture");
            Self(path)
        }
    }

    impl Drop for DisposableDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn listing_reports_files_and_directories_without_following_children() {
        let fixture = DisposableDirectory::new();
        fs::write(fixture.0.join("notes.txt"), b"fixture text").expect("write fixture file");
        fs::create_dir(fixture.0.join("folder")).expect("create fixture child directory");

        let entries = DirectoryListing::open(&fixture.0)
            .expect("open fixture directory")
            .collect::<Result<Vec<_>, _>>()
            .expect("read fixture entries");

        assert_eq!(entries.len(), 2);
        assert!(entries.iter().any(|entry| {
            entry.name == "notes.txt"
                && entry.kind == EntryKind::File
                && entry.size.as_deref() == Some("12")
        }));
        assert!(
            entries
                .iter()
                .any(|entry| entry.name == "folder" && entry.kind == EntryKind::Directory)
        );
    }

    #[test]
    fn empty_directory_produces_no_entries() {
        let fixture = DisposableDirectory::new();
        let entries = DirectoryListing::open(&fixture.0)
            .expect("open fixture directory")
            .collect::<Result<Vec<_>, _>>()
            .expect("read fixture entries");

        assert!(entries.is_empty());
    }

    #[test]
    fn missing_directory_is_an_error_not_an_empty_listing() {
        let missing = std::env::temp_dir().join(format!(
            "veyra-missing-directory-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock should be after the Unix epoch")
                .as_nanos()
        ));

        let error = DirectoryListing::open(&missing).expect_err("missing path must fail");
        assert_eq!(error.code, DirectoryErrorCode::NotFound);
    }

    #[test]
    fn breadcrumb_segments_are_ancestor_first() {
        let segments = breadcrumbs(Path::new("C:\\Projects\\Veyra"));

        assert!(segments.len() >= 3);
        assert!(segments[0].path.starts_with("C:"));
        assert_eq!(
            segments.last().map(|segment| segment.name.as_str()),
            Some("Veyra")
        );
    }

    #[test]
    fn create_folder_creates_directory_and_refuses_collisions_or_invalid_names() {
        let fixture = DisposableDirectory::new();
        let created = create_folder_at(&fixture.0, "Design Specs").expect("create new folder");
        assert_eq!(created.name, "Design Specs");
        assert_eq!(created.kind, EntryKind::Directory);
        assert!(fixture.0.join("Design Specs").is_dir());

        let collision = create_folder_at(&fixture.0, "Design Specs")
            .expect_err("duplicate folder name must fail without clobbering");
        assert_eq!(collision.code, DirectoryErrorCode::AlreadyExists);

        let traversal = create_folder_at(&fixture.0, "../escape")
            .expect_err("path separators must be refused");
        assert_eq!(traversal.code, DirectoryErrorCode::InvalidEntryName);

        let reserved = create_folder_at(&fixture.0, "CON")
            .expect_err("Windows reserved device names must be refused");
        assert_eq!(reserved.code, DirectoryErrorCode::InvalidEntryName);
    }

    #[test]
    fn rename_entry_renames_safely_and_never_overwrites_existing_targets() {
        let fixture = DisposableDirectory::new();
        let first_path = fixture.0.join("draft.txt");
        let second_path = fixture.0.join("final.txt");
        fs::write(&first_path, b"draft content").expect("write first fixture");
        fs::write(&second_path, b"existing final content").expect("write second fixture");

        let conflict = rename_entry_at(&first_path, "final.txt")
            .expect_err("rename onto existing file must fail");
        assert_eq!(conflict.code, DirectoryErrorCode::AlreadyExists);
        assert_eq!(
            fs::read(&second_path).expect("read existing target"),
            b"existing final content"
        );

        let renamed = rename_entry_at(&first_path, "approved.txt").expect("rename to fresh name");
        assert_eq!(renamed.name, "approved.txt");
        assert!(!first_path.exists());
        assert_eq!(
            fs::read(fixture.0.join("approved.txt")).expect("read renamed file"),
            b"draft content"
        );
    }

    #[test]
    fn compute_file_checksum_returns_deterministic_blake3_digest() {
        let fixture = DisposableDirectory::new();
        let file_path = fixture.0.join("payload.txt");
        fs::write(&file_path, b"veyra integrity test").expect("write payload");

        let checksum = compute_file_checksum_at(&file_path).expect("compute checksum");
        assert_eq!(checksum.algorithm, "BLAKE3");
        assert_eq!(checksum.bytes_hashed, 20);
        assert_eq!(
            checksum.digest,
            blake3::hash(b"veyra integrity test").to_hex().as_str()
        );
    }

    #[test]
    fn keep_both_naming_preserves_file_extensions_and_numbers_folders() {
        assert_eq!(
            super::copy_ops::format_keep_both_candidate("report.txt", false, 2),
            "report (2).txt"
        );
        assert_eq!(
            super::copy_ops::format_keep_both_candidate("archive.tar.gz", false, 3),
            "archive.tar (3).gz"
        );
        assert_eq!(
            super::copy_ops::format_keep_both_candidate("Projects", true, 2),
            "Projects (2)"
        );
    }

    #[test]
    fn rename_entry_supports_case_only_rename() {
        let fixture = DisposableDirectory::new();
        let draft = fixture.0.join("draft.txt");
        fs::write(&draft, b"case check").expect("write draft file");

        let renamed = rename_entry_at(&draft, "Draft.txt").expect("case-only rename must succeed");
        assert_eq!(renamed.name, "Draft.txt");
        assert_eq!(
            fs::read(fixture.0.join("Draft.txt")).expect("read renamed file"),
            b"case check"
        );
    }

    #[test]
    fn batch_rename_renames_multiple_files_safely() {
        let fixture = DisposableDirectory::new();
        let a = fixture.0.join("a.txt");
        let b = fixture.0.join("b.txt");
        let c = fixture.0.join("c.txt");
        fs::write(&a, b"1").expect("write a");
        fs::write(&b, b"2").expect("write b");
        fs::write(&c, b"3").expect("write c");

        let outcomes = batch_rename_entries_at(&[
            BatchRenameRequest { source: a.to_string_lossy().into_owned(), new_name: "01_a.txt".to_owned() },
            BatchRenameRequest { source: b.to_string_lossy().into_owned(), new_name: "02_b.txt".to_owned() },
            BatchRenameRequest { source: c.to_string_lossy().into_owned(), new_name: "03_c.txt".to_owned() },
        ])
        .expect("batch rename should succeed");

        assert_eq!(outcomes.len(), 3);
        assert!(outcomes.iter().all(|o| o.status == "completed"));
        assert!(!a.exists() && !b.exists() && !c.exists());
        assert!(fixture.0.join("01_a.txt").exists());
        assert!(fixture.0.join("02_b.txt").exists());
        assert!(fixture.0.join("03_c.txt").exists());
    }

    #[test]
    fn batch_rename_rejects_intra_batch_collision_without_touching_disk() {
        let fixture = DisposableDirectory::new();
        let a = fixture.0.join("a.txt");
        let b = fixture.0.join("b.txt");
        fs::write(&a, b"1").expect("write a");
        fs::write(&b, b"2").expect("write b");

        let err = batch_rename_entries_at(&[
            BatchRenameRequest { source: a.to_string_lossy().into_owned(), new_name: "same.txt".to_owned() },
            BatchRenameRequest { source: b.to_string_lossy().into_owned(), new_name: "SAME.txt".to_owned() },
        ])
        .expect_err("colliding batch targets must fail preflight");

        assert_eq!(err.code, DirectoryErrorCode::AlreadyExists);
        assert!(a.exists() && b.exists());
        assert!(!fixture.0.join("same.txt").exists());
    }

    #[test]
    fn batch_rename_rejects_existing_target_without_touching_disk() {
        let fixture = DisposableDirectory::new();
        let a = fixture.0.join("a.txt");
        let b = fixture.0.join("b.txt");
        let existing = fixture.0.join("taken.txt");
        fs::write(&a, b"1").expect("write a");
        fs::write(&b, b"2").expect("write b");
        fs::write(&existing, b"keep").expect("write existing");

        let err = batch_rename_entries_at(&[
            BatchRenameRequest { source: a.to_string_lossy().into_owned(), new_name: "fresh.txt".to_owned() },
            BatchRenameRequest { source: b.to_string_lossy().into_owned(), new_name: "taken.txt".to_owned() },
        ])
        .expect_err("conflict with existing sibling must fail before any rename");

        assert_eq!(err.code, DirectoryErrorCode::AlreadyExists);
        assert!(a.exists() && b.exists());
        assert!(!fixture.0.join("fresh.txt").exists());
        assert_eq!(fs::read(&existing).expect("read existing"), b"keep");
    }

    #[cfg(windows)]
    #[test]
    fn cross_volume_move_file_verifies_unbuffered_blake3_and_unlinks_source() {
        let source_dir = DisposableDirectory::new();
        let dest_dir = DisposableDirectory::new();
        let journal_dir = DisposableDirectory::new();

        // Non-sector-aligned payload size spanning multiple sectors.
        let payload: Vec<u8> = (0_u32..70_123)
            .map(|idx| (idx % 251) as u8)
            .collect();
        let source_file = source_dir.0.join("artifact.bin");
        fs::write(&source_file, &payload).expect("write source fixture");

        let outcome = super::copy_ops::cross_volume_move_file_at(
            &journal_dir.0,
            &source_file,
            &dest_dir.0,
        )
        .expect("cross-volume move should succeed");

        assert_eq!(outcome.status, "completed");
        assert!(!source_file.exists(), "source file must be unlinked after verification");
        let moved_file = dest_dir.0.join("artifact.bin");
        assert!(moved_file.exists(), "destination file must exist");
        assert_eq!(fs::read(&moved_file).expect("read destination"), payload);
    }

    #[cfg(windows)]
    #[test]
    fn cross_volume_move_file_handles_zero_byte_file_and_refuses_conflicts() {
        let source_dir = DisposableDirectory::new();
        let dest_dir = DisposableDirectory::new();
        let journal_dir = DisposableDirectory::new();

        let empty_src = source_dir.0.join("empty.txt");
        fs::write(&empty_src, b"").expect("write zero-byte fixture");

        let outcome = super::copy_ops::cross_volume_move_file_at(
            &journal_dir.0,
            &empty_src,
            &dest_dir.0,
        )
        .expect("zero-byte cross-volume move should succeed");
        assert_eq!(outcome.status, "completed");
        assert!(!empty_src.exists());
        let moved_empty = dest_dir.0.join("empty.txt");
        assert_eq!(fs::read(&moved_empty).expect("read moved empty"), b"");

        let conflict_src = source_dir.0.join("empty.txt");
        fs::write(&conflict_src, b"replacement candidate").expect("write conflict source");
        let err = super::copy_ops::cross_volume_move_file_at(
            &journal_dir.0,
            &conflict_src,
            &dest_dir.0,
        )
        .expect_err("destination conflict must be refused without overwriting");
        assert_eq!(err.code, "destination_conflict");
        assert_eq!(fs::read(&conflict_src).expect("source preserved"), b"replacement candidate");
        assert_eq!(fs::read(&moved_empty).expect("destination preserved"), b"");
    }

    #[test]
    fn resolve_reveal_target_validates_existence_and_empty_path() {
        let dir = DisposableDirectory::new();
        let file = dir.0.join("sample.txt");
        fs::write(&file, b"hello").expect("write fixture file");

        let resolved = super::resolve_reveal_target_at(&file).expect("existing file should resolve");
        assert_eq!(resolved, file);

        let empty_err = super::resolve_reveal_target_at(Path::new(""))
            .expect_err("empty path must fail");
        assert_eq!(empty_err.code, DirectoryErrorCode::EmptyPath);

        let missing_err = super::resolve_reveal_target_at(&dir.0.join("missing.txt"))
            .expect_err("missing target must fail");
        assert_eq!(missing_err.code, DirectoryErrorCode::NotFound);
    }

    #[test]
    fn resolve_terminal_directory_resolves_folder_and_file_parent() {
        let dir = DisposableDirectory::new();
        let nested = dir.0.join("nested");
        fs::create_dir(&nested).expect("create nested dir");
        let file = nested.join("notes.md");
        fs::write(&file, b"# test").expect("write fixture file");

        let from_dir = super::resolve_terminal_directory_at(&nested)
            .expect("directory path should resolve to itself");
        assert_eq!(from_dir, nested);

        let from_file = super::resolve_terminal_directory_at(&file)
            .expect("file path should resolve to its parent directory");
        assert_eq!(from_file, nested);

        let empty_err = super::resolve_terminal_directory_at(Path::new("   "))
            .expect_err("whitespace-only path must fail");
        assert_eq!(empty_err.code, DirectoryErrorCode::EmptyPath);
    }

    #[test]
    fn format_drive_display_name_formats_named_and_fallback_drives() {
        assert_eq!(
            super::format_drive_display_name('C', Some("Windows"), "fixed"),
            "Windows (C:)"
        );
        assert_eq!(
            super::format_drive_display_name('D', Some("  "), "fixed"),
            "Local Disk (D:)"
        );
        assert_eq!(
            super::format_drive_display_name('E', None, "removable"),
            "Removable Drive (E:)"
        );
        assert_eq!(
            super::format_drive_display_name('Z', None, "network"),
            "Network Drive (Z:)"
        );
    }
}
