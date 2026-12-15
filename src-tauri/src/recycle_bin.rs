use serde::Serialize;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_I_FILE_BYTES: u64 = 64 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedRecycleMetadata {
    pub version: u64,
    pub original_size: u64,
    pub deleted_ms: Option<u64>,
    pub original_path: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecycleBinItem {
    pub id: String,
    pub data_path: String,
    pub name: String,
    pub original_path: String,
    pub original_dir: String,
    pub kind: String,
    pub size_bytes: u64,
    pub deleted_ms: Option<u64>,
    pub drive: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecycleBinListing {
    pub item_count: u64,
    pub total_bytes: u64,
    pub items: Vec<RecycleBinItem>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecycleBinActionOutcome {
    pub id: String,
    pub name: String,
    pub target_path: String,
    pub status: String,
    pub message: String,
}

fn is_reparse_or_symlink(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

/// Parses a Windows `$I*` Recycle Bin metadata header (v1: Vista/7/8, v2: Windows 10/11).
pub fn parse_recycle_metadata_bytes(bytes: &[u8]) -> Result<ParsedRecycleMetadata, String> {
    if bytes.len() < 26 {
        return Err("Recycle Bin metadata file is too small.".to_owned());
    }

    let version = u64::from_le_bytes([
        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
    ]);
    let original_size = u64::from_le_bytes([
        bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15],
    ]);
    let deleted_ticks = u64::from_le_bytes([
        bytes[16], bytes[17], bytes[18], bytes[19], bytes[20], bytes[21], bytes[22], bytes[23],
    ]);
    let deleted_ms = deleted_ticks
        .checked_sub(116_444_736_000_000_000)
        .map(|t| t / 10_000);

    let utf16_slice = match version {
        1 => &bytes[24..],
        2 => {
            if bytes.len() < 28 {
                return Err("Truncated v2 Recycle Bin metadata header.".to_owned());
            }
            let char_count =
                u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]) as usize;
            let max_bytes = bytes.len().saturating_sub(28);
            let want_bytes = char_count.saturating_mul(2).min(max_bytes);
            &bytes[28..28 + want_bytes]
        }
        other => {
            return Err(format!("Unsupported Recycle Bin metadata version ({other})."));
        }
    };

    let mut units = Vec::with_capacity(utf16_slice.len() / 2);
    for chunk in utf16_slice.chunks_exact(2) {
        let unit = u16::from_le_bytes([chunk[0], chunk[1]]);
        if unit == 0 {
            break;
        }
        units.push(unit);
    }

    let original_path = String::from_utf16_lossy(&units).trim().to_owned();
    if original_path.is_empty() {
        return Err("Recycle Bin metadata header has an empty original path.".to_owned());
    }

    Ok(ParsedRecycleMetadata {
        version,
        original_size,
        deleted_ms,
        original_path,
    })
}

fn paired_r_path(i_path: &Path) -> Result<PathBuf, String> {
    let fname = i_path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid Recycle Bin entry filename.".to_owned())?;
    let suffix = fname
        .strip_prefix("$I")
        .or_else(|| fname.strip_prefix("$i"))
        .ok_or_else(|| "Not a Recycle Bin $I metadata file.".to_owned())?;
    Ok(i_path.with_file_name(format!("$R{suffix}")))
}

fn read_i_metadata(i_path: &Path) -> Result<ParsedRecycleMetadata, String> {
    let meta = fs::symlink_metadata(i_path)
        .map_err(|err| format!("Cannot inspect Recycle Bin header: {err}"))?;
    if !meta.is_file() || is_reparse_or_symlink(&meta) {
        return Err("Recycle Bin header is not a regular file.".to_owned());
    }
    if meta.len() > MAX_I_FILE_BYTES {
        return Err("Recycle Bin header exceeds safe size limit.".to_owned());
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    File::open(i_path)
        .map_err(|err| format!("Cannot read Recycle Bin header: {err}"))?
        .take(MAX_I_FILE_BYTES)
        .read_to_end(&mut bytes)
        .map_err(|err| format!("Failed reading Recycle Bin header: {err}"))?;
    parse_recycle_metadata_bytes(&bytes)
}

pub fn list_recycle_dir_at(bin_dir: &Path, drive_label: &str) -> Vec<RecycleBinItem> {
    let rd = match fs::read_dir(bin_dir) {
        Ok(rd) => rd,
        Err(_) => return Vec::new(),
    };
    let mut items = Vec::new();
    for entry in rd.flatten() {
        let i_path = entry.path();
        let Some(fname) = i_path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !fname.starts_with("$I") && !fname.starts_with("$i") {
            continue;
        }
        let Ok(r_path) = paired_r_path(&i_path) else {
            continue;
        };
        let Ok(r_meta) = fs::symlink_metadata(&r_path) else {
            continue;
        };
        let Ok(parsed) = read_i_metadata(&i_path) else {
            continue;
        };

        let orig = Path::new(&parsed.original_path);
        let name = orig
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| parsed.original_path.clone());
        let original_dir = orig
            .parent()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        let kind = if r_meta.is_dir() {
            "directory".to_owned()
        } else {
            "file".to_owned()
        };
        let size_bytes = if parsed.original_size > 0 || r_meta.is_dir() {
            parsed.original_size
        } else {
            r_meta.len()
        };

        items.push(RecycleBinItem {
            id: i_path.to_string_lossy().into_owned(),
            data_path: r_path.to_string_lossy().into_owned(),
            name,
            original_path: parsed.original_path,
            original_dir,
            kind,
            size_bytes,
            deleted_ms: parsed.deleted_ms,
            drive: drive_label.to_owned(),
        });
    }
    items
}

fn verify_direct_bin_child(i_path: &Path, allowed_bin_dir: &Path) -> Result<PathBuf, String> {
    let parent = i_path
        .parent()
        .ok_or_else(|| "Invalid Recycle Bin item path.".to_owned())?;
    let canon_allowed = fs::canonicalize(allowed_bin_dir)
        .map_err(|_| "Recycle Bin directory is unavailable.".to_owned())?;
    let canon_parent = fs::canonicalize(parent)
        .map_err(|_| "Recycle Bin item parent is unavailable.".to_owned())?;
    if canon_allowed != canon_parent {
        return Err("Item does not belong to the user's Recycle Bin folder.".to_owned());
    }
    paired_r_path(i_path)
}

fn ensure_safe_restore_parent(parent: &Path) -> Result<(), String> {
    if parent.as_os_str().is_empty() {
        return Err("Original destination has no parent folder.".to_owned());
    }
    match fs::symlink_metadata(parent) {
        Ok(meta) => {
            if !meta.is_dir() || is_reparse_or_symlink(&meta) {
                return Err(
                    "Original parent folder is not a real directory (symlink/reparse refused)."
                        .to_owned(),
                );
            }
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => fs::create_dir_all(parent)
            .map_err(|e| format!("Cannot recreate original folder {}: {e}", parent.display())),
        Err(err) => Err(format!("Cannot inspect original parent folder: {err}")),
    }
}

pub fn restore_recycle_item_at(
    i_path: &Path,
    allowed_bin_dir: &Path,
) -> RecycleBinActionOutcome {
    let id = i_path.to_string_lossy().into_owned();
    let r_path = match verify_direct_bin_child(i_path, allowed_bin_dir) {
        Ok(p) => p,
        Err(msg) => {
            return RecycleBinActionOutcome {
                id,
                name: String::new(),
                target_path: String::new(),
                status: "failed".to_owned(),
                message: msg,
            };
        }
    };

    let parsed = match read_i_metadata(i_path) {
        Ok(p) => p,
        Err(msg) => {
            return RecycleBinActionOutcome {
                id,
                name: String::new(),
                target_path: String::new(),
                status: "failed".to_owned(),
                message: msg,
            };
        }
    };

    let target = PathBuf::from(&parsed.original_path);
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| parsed.original_path.clone());
    let target_str = parsed.original_path.clone();

    if fs::symlink_metadata(&r_path).is_err() {
        return RecycleBinActionOutcome {
            id,
            name,
            target_path: target_str,
            status: "failed".to_owned(),
            message: "Recycled payload ($R*) is missing.".to_owned(),
        };
    }

    if target.exists() || fs::symlink_metadata(&target).is_ok() {
        return RecycleBinActionOutcome {
            id,
            name,
            target_path: target_str,
            status: "conflict".to_owned(),
            message: "An item already exists at the original location; left safely in Recycle Bin."
                .to_owned(),
        };
    }

    if let Some(parent) = target.parent() {
        if let Err(msg) = ensure_safe_restore_parent(parent) {
            return RecycleBinActionOutcome {
                id,
                name,
                target_path: target_str,
                status: "failed".to_owned(),
                message: msg,
            };
        }
    }

    if let Err(err) = fs::rename(&r_path, &target) {
        return RecycleBinActionOutcome {
            id,
            name,
            target_path: target_str,
            status: "failed".to_owned(),
            message: format!("Could not move item back to original path: {err}"),
        };
    }

    let _ = fs::remove_file(i_path);
    RecycleBinActionOutcome {
        id,
        name,
        target_path: target_str,
        status: "completed".to_owned(),
        message: "Restored to original location.".to_owned(),
    }
}

pub fn purge_recycle_item_at(i_path: &Path, allowed_bin_dir: &Path) -> RecycleBinActionOutcome {
    let id = i_path.to_string_lossy().into_owned();
    let r_path = match verify_direct_bin_child(i_path, allowed_bin_dir) {
        Ok(p) => p,
        Err(msg) => {
            return RecycleBinActionOutcome {
                id,
                name: String::new(),
                target_path: "Permanent Delete".to_owned(),
                status: "failed".to_owned(),
                message: msg,
            };
        }
    };

    let (name, target_path) = match read_i_metadata(i_path) {
        Ok(parsed) => {
            let n = Path::new(&parsed.original_path)
                .file_name()
                .map(|v| v.to_string_lossy().into_owned())
                .unwrap_or_else(|| parsed.original_path.clone());
            (n, parsed.original_path)
        }
        Err(_) => (
            i_path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
            "Permanent Delete".to_owned(),
        ),
    };

    if let Ok(meta) = fs::symlink_metadata(&r_path) {
        let del_res = if is_reparse_or_symlink(&meta) {
            if meta.is_dir() {
                fs::remove_dir(&r_path)
            } else {
                fs::remove_file(&r_path)
            }
        } else if meta.is_dir() {
            fs::remove_dir_all(&r_path)
        } else {
            fs::remove_file(&r_path)
        };
        if let Err(err) = del_res {
            return RecycleBinActionOutcome {
                id,
                name,
                target_path,
                status: "failed".to_owned(),
                message: format!("Failed to permanently delete payload: {err}"),
            };
        }
    }

    if let Err(err) = fs::remove_file(i_path) {
        return RecycleBinActionOutcome {
            id,
            name,
            target_path,
            status: "failed".to_owned(),
            message: format!("Deleted data, but failed removing Recycle Bin header: {err}"),
        };
    }

    RecycleBinActionOutcome {
        id,
        name,
        target_path,
        status: "completed".to_owned(),
        message: "Permanently deleted from Recycle Bin.".to_owned(),
    }
}

#[cfg(windows)]
fn current_user_sid_string() -> Result<String, String> {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{GetTokenInformation, SID, TOKEN_QUERY, TOKEN_USER, TokenUser};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    struct TokenGuard(HANDLE);
    impl Drop for TokenGuard {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    let mut token: HANDLE = std::ptr::null_mut();
    let ok = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) };
    if ok == 0 || token.is_null() {
        return Err("Unable to open process token to resolve user SID.".to_owned());
    }
    let _guard = TokenGuard(token);

    let mut needed = 0_u32;
    unsafe {
        GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut needed);
    }
    if needed == 0 {
        return Err("Unable to query process user SID buffer size.".to_owned());
    }

    let mut buf = vec![0_u8; needed as usize];
    let ok = unsafe {
        GetTokenInformation(
            token,
            TokenUser,
            buf.as_mut_ptr().cast(),
            needed,
            &mut needed,
        )
    };
    if ok == 0 {
        return Err("Unable to read current user SID from token.".to_owned());
    }

    let token_user = unsafe { &*(buf.as_ptr() as *const TOKEN_USER) };
    let sid_ptr = token_user.User.Sid as *const SID;
    if sid_ptr.is_null() {
        return Err("Current user SID pointer is null.".to_owned());
    }

    let (rev, sub_count, auth_bytes) = unsafe {
        let sid = &*sid_ptr;
        (sid.Revision, sid.SubAuthorityCount as usize, sid.IdentifierAuthority.Value)
    };
    let auth = u64::from_be_bytes([
        0,
        0,
        auth_bytes[0],
        auth_bytes[1],
        auth_bytes[2],
        auth_bytes[3],
        auth_bytes[4],
        auth_bytes[5],
    ]);

    let sub_ptr = unsafe { std::ptr::addr_of!((*sid_ptr).SubAuthority) as *const u32 };
    let mut sid_str = format!("S-{rev}-{auth}");
    for idx in 0..sub_count {
        let sub = unsafe { std::ptr::read_unaligned(sub_ptr.add(idx)) };
        sid_str.push_str(&format!("-{sub}"));
    }
    Ok(sid_str)
}

#[cfg(windows)]
fn user_recycle_bin_dirs() -> Result<Vec<(String, PathBuf)>, String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};

    let sid = current_user_sid_string()?;
    let mask = unsafe { GetLogicalDrives() };
    let mut dirs = Vec::new();
    for bit in 0..26_u32 {
        if (mask & (1 << bit)) == 0 {
            continue;
        }
        let letter = char::from(b'A' + bit as u8);
        let root_str = format!("{letter}:\\");
        let root_wide: Vec<u16> = Path::new(&root_str)
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        if unsafe { GetDriveTypeW(root_wide.as_ptr()) } != 3 {
            continue;
        }
        let bin_dir = PathBuf::from(format!("{letter}:\\$Recycle.Bin\\{sid}"));
        if bin_dir.is_dir() {
            dirs.push((format!("{letter}:"), bin_dir));
        }
    }
    Ok(dirs)
}

fn allowed_bin_dir_for_item(i_path: &Path, bin_dirs: &[(String, PathBuf)]) -> Option<PathBuf> {
    let parent = i_path.parent()?;
    let canon_parent = fs::canonicalize(parent).ok()?;
    for (_, candidate) in bin_dirs {
        if let Ok(canon_cand) = fs::canonicalize(candidate) {
            if canon_cand == canon_parent {
                return Some(candidate.clone());
            }
        }
    }
    None
}

#[cfg(target_os = "linux")]
fn linux_trash_entry_size(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return 0;
    };
    if !meta.is_dir() || is_reparse_or_symlink(&meta) {
        return meta.len();
    }
    let Ok(rd) = fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0_u64;
    for entry in rd.flatten() {
        total = total.saturating_add(linux_trash_entry_size(&entry.path()));
    }
    total
}

#[cfg(target_os = "linux")]
fn list_linux_trash_items_blocking() -> Result<RecycleBinListing, String> {
    let trash_dir = crate::platform::xdg_trash_dir()?;
    let info_dir = trash_dir.join("info");
    let files_dir = trash_dir.join("files");
    if !info_dir.is_dir() {
        return Ok(RecycleBinListing {
            item_count: 0,
            total_bytes: 0,
            items: Vec::new(),
        });
    }

    let mut items = Vec::new();
    let rd = fs::read_dir(&info_dir)
        .map_err(|err| format!("Could not read Linux Trash/info: {err}"))?;
    for entry in rd.flatten() {
        let info_path = entry.path();
        if info_path.extension().and_then(|e| e.to_str()) != Some("trashinfo") {
            continue;
        }
        let Some(stem) = info_path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let data_path = files_dir.join(stem);
        let Ok(content) = fs::read_to_string(&info_path) else {
            continue;
        };
        let Ok(parsed) = crate::platform::parse_trashinfo(&content) else {
            continue;
        };
        let (kind, size_bytes) = match fs::symlink_metadata(&data_path) {
            Ok(meta) => {
                let kind = if meta.is_dir() { "directory" } else { "file" };
                let bytes = linux_trash_entry_size(&data_path);
                (kind.to_owned(), bytes)
            }
            Err(_) => continue,
        };
        let original = Path::new(&parsed.original_path);
        let name = original
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| stem.to_owned());
        let original_dir = original
            .parent()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default();
        items.push(RecycleBinItem {
            id: info_path.to_string_lossy().into_owned(),
            data_path: data_path.to_string_lossy().into_owned(),
            name,
            original_path: parsed.original_path,
            original_dir,
            kind,
            size_bytes,
            deleted_ms: parsed.deleted_ms,
            drive: "Trash".to_owned(),
        });
    }

    items.sort_by(|a, b| {
        b.deleted_ms
            .unwrap_or(0)
            .cmp(&a.deleted_ms.unwrap_or(0))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    let total_bytes: u64 = items.iter().map(|i| i.size_bytes).sum();
    Ok(RecycleBinListing {
        item_count: items.len() as u64,
        total_bytes,
        items,
    })
}

#[cfg(target_os = "linux")]
pub fn linux_trash_summary() -> Result<crate::RecycleBinSummary, String> {
    let listing = list_linux_trash_items_blocking()?;
    Ok(crate::RecycleBinSummary {
        item_count: listing.item_count,
        total_bytes: listing.total_bytes,
    })
}

#[cfg(target_os = "linux")]
fn verify_linux_trashinfo_child(info_path: &Path) -> Result<(PathBuf, PathBuf), String> {
    let trash_dir = crate::platform::xdg_trash_dir()?;
    let info_dir = trash_dir.join("info");
    let files_dir = trash_dir.join("files");
    let parent = info_path
        .parent()
        .ok_or_else(|| "Invalid Trash item path.".to_owned())?;
    let canon_allowed = fs::canonicalize(&info_dir)
        .map_err(|_| "Linux Trash/info directory is unavailable.".to_owned())?;
    let canon_parent = fs::canonicalize(parent)
        .map_err(|_| "Linux Trash item parent is unavailable.".to_owned())?;
    if canon_allowed != canon_parent {
        return Err("Item does not belong to the user's XDG Trash folder.".to_owned());
    }
    if info_path.extension().and_then(|e| e.to_str()) != Some("trashinfo") {
        return Err("Invalid Trash metadata filename.".to_owned());
    }
    let stem = info_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Missing Trash item stem.".to_owned())?;
    Ok((info_path.to_path_buf(), files_dir.join(stem)))
}

#[cfg(target_os = "linux")]
fn restore_linux_trash_item(raw_id: String) -> RecycleBinActionOutcome {
    let info_path = PathBuf::from(&raw_id);
    let (_, data_path) = match verify_linux_trashinfo_child(&info_path) {
        Ok(pair) => pair,
        Err(msg) => {
            return RecycleBinActionOutcome {
                id: raw_id,
                name: String::new(),
                target_path: String::new(),
                status: "failed".to_owned(),
                message: msg,
            };
        }
    };
    let parsed = match fs::read_to_string(&info_path)
        .map_err(|e| format!("Could not read .trashinfo: {e}"))
        .and_then(|txt| crate::platform::parse_trashinfo(&txt))
    {
        Ok(p) => p,
        Err(msg) => {
            return RecycleBinActionOutcome {
                id: raw_id,
                name: String::new(),
                target_path: String::new(),
                status: "failed".to_owned(),
                message: msg,
            };
        }
    };

    let target = PathBuf::from(&parsed.original_path);
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| parsed.original_path.clone());
    if fs::symlink_metadata(&data_path).is_err() {
        return RecycleBinActionOutcome {
            id: raw_id,
            name,
            target_path: parsed.original_path,
            status: "failed".to_owned(),
            message: "Trashed payload is missing.".to_owned(),
        };
    }
    if target.exists() || fs::symlink_metadata(&target).is_ok() {
        return RecycleBinActionOutcome {
            id: raw_id,
            name,
            target_path: parsed.original_path,
            status: "conflict".to_owned(),
            message: "An item already exists at the original location; left safely in Trash.".to_owned(),
        };
    }
    if let Some(parent) = target.parent() {
        if let Err(msg) = ensure_safe_restore_parent(parent) {
            return RecycleBinActionOutcome {
                id: raw_id,
                name,
                target_path: parsed.original_path,
                status: "failed".to_owned(),
                message: msg,
            };
        }
    }
    if let Err(err) = fs::rename(&data_path, &target) {
        return RecycleBinActionOutcome {
            id: raw_id,
            name,
            target_path: parsed.original_path,
            status: "failed".to_owned(),
            message: format!("Could not move item back to original path: {err}"),
        };
    }
    let _ = fs::remove_file(&info_path);
    RecycleBinActionOutcome {
        id: raw_id,
        name,
        target_path: parsed.original_path,
        status: "completed".to_owned(),
        message: "Restored to original location.".to_owned(),
    }
}

#[cfg(target_os = "linux")]
fn purge_linux_trash_item(raw_id: String) -> RecycleBinActionOutcome {
    let info_path = PathBuf::from(&raw_id);
    let (_, data_path) = match verify_linux_trashinfo_child(&info_path) {
        Ok(pair) => pair,
        Err(msg) => {
            return RecycleBinActionOutcome {
                id: raw_id,
                name: String::new(),
                target_path: "Permanent Delete".to_owned(),
                status: "failed".to_owned(),
                message: msg,
            };
        }
    };
    let (name, target_path) = match fs::read_to_string(&info_path)
        .ok()
        .and_then(|txt| crate::platform::parse_trashinfo(&txt).ok())
    {
        Some(parsed) => {
            let n = Path::new(&parsed.original_path)
                .file_name()
                .map(|v| v.to_string_lossy().into_owned())
                .unwrap_or_else(|| parsed.original_path.clone());
            (n, parsed.original_path)
        }
        None => (
            info_path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default(),
            "Permanent Delete".to_owned(),
        ),
    };
    if let Ok(meta) = fs::symlink_metadata(&data_path) {
        let res = if is_reparse_or_symlink(&meta) {
            if meta.is_dir() {
                fs::remove_dir(&data_path)
            } else {
                fs::remove_file(&data_path)
            }
        } else if meta.is_dir() {
            fs::remove_dir_all(&data_path)
        } else {
            fs::remove_file(&data_path)
        };
        if let Err(err) = res {
            return RecycleBinActionOutcome {
                id: raw_id,
                name,
                target_path,
                status: "failed".to_owned(),
                message: format!("Failed to permanently delete payload: {err}"),
            };
        }
    }
    if let Err(err) = fs::remove_file(&info_path) {
        return RecycleBinActionOutcome {
            id: raw_id,
            name,
            target_path,
            status: "failed".to_owned(),
            message: format!("Deleted data, but failed removing .trashinfo: {err}"),
        };
    }
    RecycleBinActionOutcome {
        id: raw_id,
        name,
        target_path,
        status: "completed".to_owned(),
        message: "Permanently deleted from Trash.".to_owned(),
    }
}

#[tauri::command]
pub async fn list_recycle_bin_items() -> Result<RecycleBinListing, String> {
    #[cfg(target_os = "linux")]
    return tauri::async_runtime::spawn_blocking(list_linux_trash_items_blocking)
        .await
        .map_err(|err| format!("Linux Trash listing task failed: {err}"))?;

    #[cfg(all(not(windows), not(target_os = "linux")))]
    return Err("Recycle Bin listing is not supported on this platform yet.".to_owned());

    #[cfg(windows)]
    tauri::async_runtime::spawn_blocking(|| {
        use windows_sys::Win32::UI::Shell::{SHQUERYRBINFO, SHQueryRecycleBinW};

        let bin_dirs = user_recycle_bin_dirs()?;
        let mut items = Vec::new();
        for (drive, dir) in &bin_dirs {
            items.extend(list_recycle_dir_at(dir, drive));
        }
        items.sort_by(|a, b| {
            b.deleted_ms
                .unwrap_or(0)
                .cmp(&a.deleted_ms.unwrap_or(0))
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        let mut info = SHQUERYRBINFO {
            cbSize: std::mem::size_of::<SHQUERYRBINFO>() as u32,
            ..Default::default()
        };
        let shell_ok = unsafe { SHQueryRecycleBinW(std::ptr::null(), &mut info) } >= 0;
        let computed_bytes: u64 = items.iter().map(|i| i.size_bytes).sum();

        let item_count = if shell_ok {
            u64::try_from(info.i64NumItems)
                .unwrap_or(items.len() as u64)
                .max(items.len() as u64)
        } else {
            items.len() as u64
        };
        let total_bytes = if shell_ok {
            u64::try_from(info.i64Size)
                .unwrap_or(computed_bytes)
                .max(computed_bytes)
        } else {
            computed_bytes
        };

        Ok(RecycleBinListing {
            item_count,
            total_bytes,
            items,
        })
    })
    .await
    .map_err(|err| format!("Recycle Bin listing task failed: {err}"))?
}

#[tauri::command]
pub async fn restore_recycle_bin_items(
    ids: Vec<String>,
) -> Result<Vec<RecycleBinActionOutcome>, String> {
    #[cfg(target_os = "linux")]
    return tauri::async_runtime::spawn_blocking(move || {
        Ok(ids.into_iter().map(restore_linux_trash_item).collect())
    })
    .await
    .map_err(|err| format!("Linux Trash restore task failed: {err}"))?;

    #[cfg(all(not(windows), not(target_os = "linux")))]
    {
        let _ = ids;
        Err("Recycle Bin restore is not supported on this platform yet.".to_owned())
    }

    #[cfg(windows)]
    tauri::async_runtime::spawn_blocking(move || {
        let bin_dirs = user_recycle_bin_dirs()?;
        let mut outcomes = Vec::with_capacity(ids.len());
        for raw_id in ids {
            let i_path = PathBuf::from(&raw_id);
            match allowed_bin_dir_for_item(&i_path, &bin_dirs) {
                Some(bin_dir) => outcomes.push(restore_recycle_item_at(&i_path, &bin_dir)),
                None => outcomes.push(RecycleBinActionOutcome {
                    id: raw_id,
                    name: String::new(),
                    target_path: String::new(),
                    status: "failed".to_owned(),
                    message: "Refused item outside the current user's Recycle Bin.".to_owned(),
                }),
            }
        }
        Ok(outcomes)
    })
    .await
    .map_err(|err| format!("Recycle Bin restore task failed: {err}"))?
}

#[tauri::command]
pub async fn delete_recycle_bin_items_permanently(
    ids: Vec<String>,
) -> Result<Vec<RecycleBinActionOutcome>, String> {
    #[cfg(target_os = "linux")]
    return tauri::async_runtime::spawn_blocking(move || {
        Ok(ids.into_iter().map(purge_linux_trash_item).collect())
    })
    .await
    .map_err(|err| format!("Linux Trash purge task failed: {err}"))?;

    #[cfg(all(not(windows), not(target_os = "linux")))]
    {
        let _ = ids;
        Err("Permanent Recycle Bin deletion is not supported on this platform yet.".to_owned())
    }

    #[cfg(windows)]
    tauri::async_runtime::spawn_blocking(move || {
        let bin_dirs = user_recycle_bin_dirs()?;
        let mut outcomes = Vec::with_capacity(ids.len());
        for raw_id in ids {
            let i_path = PathBuf::from(&raw_id);
            match allowed_bin_dir_for_item(&i_path, &bin_dirs) {
                Some(bin_dir) => outcomes.push(purge_recycle_item_at(&i_path, &bin_dir)),
                None => outcomes.push(RecycleBinActionOutcome {
                    id: raw_id,
                    name: String::new(),
                    target_path: "Permanent Delete".to_owned(),
                    status: "failed".to_owned(),
                    message: "Refused item outside the current user's Recycle Bin.".to_owned(),
                }),
            }
        }
        Ok(outcomes)
    })
    .await
    .map_err(|err| format!("Recycle Bin purge task failed: {err}"))?
}

#[tauri::command]
pub async fn empty_recycle_bin() -> Result<RecycleBinListing, String> {
    #[cfg(target_os = "linux")]
    return tauri::async_runtime::spawn_blocking(|| {
        let listing = list_linux_trash_items_blocking()?;
        for item in listing.items {
            let _ = purge_linux_trash_item(item.id);
        }
        list_linux_trash_items_blocking()
    })
    .await
    .map_err(|err| format!("Empty Linux Trash task failed: {err}"))?;

    #[cfg(all(not(windows), not(target_os = "linux")))]
    return Err("Emptying the Recycle Bin is not supported on this platform yet.".to_owned());

    #[cfg(windows)]
    tauri::async_runtime::spawn_blocking(|| {
        use windows_sys::Win32::UI::Shell::{
            SHEmptyRecycleBinW, SHERB_NOCONFIRMATION, SHERB_NOPROGRESSUI, SHERB_NOSOUND,
        };

        let flags = SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI | SHERB_NOSOUND;
        let hr = unsafe { SHEmptyRecycleBinW(std::ptr::null_mut(), std::ptr::null(), flags) };
        // Windows returns E_UNEXPECTED (0x8000FFFF as i32) when the Recycle Bin is already empty.
        if hr < 0 && hr != -2147418113_i32 {
            return Err(format!("Windows could not empty the Recycle Bin (0x{:08x}).", hr as u32));
        }

        let bin_dirs = user_recycle_bin_dirs().unwrap_or_default();
        let mut remaining = Vec::new();
        for (drive, dir) in &bin_dirs {
            remaining.extend(list_recycle_dir_at(dir, drive));
        }
        let total_bytes = remaining.iter().map(|i| i.size_bytes).sum();
        Ok(RecycleBinListing {
            item_count: remaining.len() as u64,
            total_bytes,
            items: remaining,
        })
    })
    .await
    .map_err(|err| format!("Empty Recycle Bin task failed: {err}"))?
}

#[cfg(test)]
mod tests {
    use super::{
        list_recycle_dir_at, parse_recycle_metadata_bytes, purge_recycle_item_at,
        restore_recycle_item_at,
    };
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let unique = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("clock after epoch")
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "veyra-recycle-test-{label}-{}-{unique}",
                std::process::id()
            ));
            fs::create_dir_all(&path).expect("create temp dir");
            Self(path)
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn build_v1_i_bytes(orig_path: &str, size: u64, ticks: u64) -> Vec<u8> {
        let mut buf = Vec::new();
        buf.extend_from_slice(&1_u64.to_le_bytes());
        buf.extend_from_slice(&size.to_le_bytes());
        buf.extend_from_slice(&ticks.to_le_bytes());
        for unit in orig_path.encode_utf16() {
            buf.extend_from_slice(&unit.to_le_bytes());
        }
        buf.extend_from_slice(&0_u16.to_le_bytes());
        buf
    }

    fn build_v2_i_bytes(orig_path: &str, size: u64, ticks: u64) -> Vec<u8> {
        let mut units: Vec<u16> = orig_path.encode_utf16().collect();
        units.push(0);
        let mut buf = Vec::new();
        buf.extend_from_slice(&2_u64.to_le_bytes());
        buf.extend_from_slice(&size.to_le_bytes());
        buf.extend_from_slice(&ticks.to_le_bytes());
        buf.extend_from_slice(&(units.len() as u32).to_le_bytes());
        for unit in units {
            buf.extend_from_slice(&unit.to_le_bytes());
        }
        buf
    }

    #[test]
    fn parses_v1_and_v2_recycle_metadata_and_lists_pairs() {
        let sample_ticks = 133_500_000_000_000_000_u64;
        let v1_raw = build_v1_i_bytes(r"C:\Old\doc.txt", 42, sample_ticks);
        let v1 = parse_recycle_metadata_bytes(&v1_raw).expect("parse v1");
        assert_eq!(v1.version, 1);
        assert_eq!(v1.original_size, 42);
        assert_eq!(v1.original_path, r"C:\Old\doc.txt");

        let v2_raw = build_v2_i_bytes(r"C:\Work\rapport_été.pdf", 9_001, sample_ticks);
        let v2 = parse_recycle_metadata_bytes(&v2_raw).expect("parse v2");
        assert_eq!(v2.version, 2);
        assert_eq!(v2.original_size, 9_001);
        assert_eq!(v2.original_path, r"C:\Work\rapport_été.pdf");

        let dir = TempDirGuard::new("list");
        let bin = dir.0.join("$RecycleFake");
        fs::create_dir_all(&bin).expect("create fake bin");
        fs::write(bin.join("$IABC123.pdf"), &v2_raw).expect("write $I");
        fs::write(bin.join("$RABC123.pdf"), b"pdf-bytes").expect("write $R");
        fs::write(bin.join("$IORPHAN.txt"), &v1_raw).expect("write orphan $I");

        let listed = list_recycle_dir_at(&bin, "C:");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "rapport_été.pdf");
        assert_eq!(listed[0].original_dir, r"C:\Work");
        assert_eq!(listed[0].size_bytes, 9_001);
    }

    #[test]
    fn restore_refuses_conflicts_and_restores_cleanly_while_purge_removes_pair() {
        let work = TempDirGuard::new("actions");
        let bin = work.0.join("bin");
        let orig_dir = work.0.join("origin");
        fs::create_dir_all(&bin).expect("create bin");
        fs::create_dir_all(&orig_dir).expect("create origin");

        let orig_file = orig_dir.join("restored.txt");
        let i_restore = bin.join("$IREST1.txt");
        let r_restore = bin.join("$RREST1.txt");
        fs::write(
            &i_restore,
            build_v2_i_bytes(&orig_file.to_string_lossy(), 11, 133_500_000_000_000_000),
        )
        .expect("write $I");
        fs::write(&r_restore, b"hello world").expect("write $R");

        // Conflict when target already exists must preserve both files
        fs::write(&orig_file, b"existing newer file").expect("write existing conflict");
        let conflict = restore_recycle_item_at(&i_restore, &bin);
        assert_eq!(conflict.status, "conflict");
        assert!(i_restore.exists() && r_restore.exists());
        assert_eq!(fs::read(&orig_file).expect("read existing"), b"existing newer file");

        // Removing blocking file lets restore succeed atomically and clean up $I
        fs::remove_file(&orig_file).expect("clear conflict");
        let ok = restore_recycle_item_at(&i_restore, &bin);
        assert_eq!(ok.status, "completed");
        assert!(!i_restore.exists() && !r_restore.exists());
        assert_eq!(fs::read(&orig_file).expect("read restored"), b"hello world");

        // Permanent purge removes both $R and $I
        let i_purge = bin.join("$IPURGE1.txt");
        let r_purge = bin.join("$RPURGE1.txt");
        fs::write(
            &i_purge,
            build_v2_i_bytes(&orig_dir.join("gone.txt").to_string_lossy(), 4, 133_500_000_000_000_000),
        )
        .expect("write purge $I");
        fs::write(&r_purge, b"bye!").expect("write purge $R");
        let purged = purge_recycle_item_at(&i_purge, &bin);
        assert_eq!(purged.status, "completed");
        assert!(!i_purge.exists() && !r_purge.exists());
    }
}
