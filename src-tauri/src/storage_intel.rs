use blake3::Hasher;
use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime};

const MAX_SPACE_LENS_ENTRIES: u64 = 10_000_000;
const MAX_SCAN_ENTRIES: u64 = 2_000_000;
const PARTIAL_HASH_CHUNK: usize = 64 * 1024;
const FULL_HASH_BUFFER: usize = 256 * 1024;
const INSTALLER_MIN_BYTES: u64 = 10 * 1024 * 1024;
const INSTALLER_MAX_AGE_SECS: u64 = 30 * 24 * 60 * 60;

static STORAGE_CANCEL: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpaceLensItem {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub size_bytes: u64,
    pub file_count: u64,
    pub share_percent: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceLensReport {
    pub root_path: String,
    pub total_bytes: u64,
    pub total_files: u64,
    pub total_dirs: u64,
    pub skipped_entries: u64,
    pub truncated: bool,
    pub elapsed_ms: u64,
    pub top_children: Vec<SpaceLensItem>,
    pub largest_files: Vec<SpaceLensItem>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CleanupCandidate {
    pub path: String,
    pub name: String,
    pub category: String,
    pub reason: String,
    pub size_bytes: u64,
    pub file_count: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupScanReport {
    pub root_path: String,
    pub total_reclaimable_bytes: u64,
    pub skipped_entries: u64,
    pub elapsed_ms: u64,
    pub candidates: Vec<CleanupCandidate>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub digest: String,
    pub file_size: u64,
    pub reclaimable_bytes: u64,
    pub confirmed_exact: bool,
    pub paths: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateScanReport {
    pub root_path: String,
    pub scanned_files: u64,
    pub size_candidate_groups: usize,
    pub partial_hash_groups: usize,
    pub confirmed_groups: Vec<DuplicateGroup>,
    pub total_reclaimable_bytes: u64,
    pub skipped_entries: u64,
    pub elapsed_ms: u64,
}

pub(crate) fn to_extended_length_string(raw: &str) -> String {
    if raw.starts_with(r"\\?\") || raw.starts_with(r"\\.\") {
        return raw.to_owned();
    }
    if let Some(unc_rest) = raw.strip_prefix(r"\\") {
        return format!(r"\\?\UNC\{}", unc_rest.replace('/', r"\"));
    }
    let bytes = raw.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return format!(r"\\?\{}", raw.replace('/', r"\"));
    }
    raw.to_owned()
}

pub(crate) fn strip_extended_length_string(raw: &str) -> String {
    if let Some(unc_rest) = raw.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc_rest}");
    }
    if let Some(local_rest) = raw.strip_prefix(r"\\?\") {
        return local_rest.to_owned();
    }
    raw.to_owned()
}

pub(crate) fn to_extended_length_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(to_extended_length_string(&path.to_string_lossy()))
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

pub(crate) fn strip_extended_length_prefix(path: &Path) -> String {
    strip_extended_length_string(&path.to_string_lossy())
}

pub(crate) fn is_safe_data_reparse_tag(tag: u32) -> bool {
    const IO_REPARSE_TAG_DEDUP: u32 = 0x8000_0013;
    const IO_REPARSE_TAG_WOF: u32 = 0x8000_0017;
    const IO_REPARSE_TAG_PROJFS: u32 = 0x9000_001C;
    const IO_REPARSE_TAG_CLOUD_MASK: u32 = 0xFFFF_0FFF;
    const IO_REPARSE_TAG_CLOUD_BASE: u32 = 0x9000_001A;

    tag == IO_REPARSE_TAG_WOF
        || tag == IO_REPARSE_TAG_DEDUP
        || tag == IO_REPARSE_TAG_PROJFS
        || (tag & IO_REPARSE_TAG_CLOUD_MASK) == IO_REPARSE_TAG_CLOUD_BASE
}

fn is_blocked_reparse_or_symlink(path: &Path, metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::{ffi::OsStrExt, fs::MetadataExt};
        use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_REPARSE_POINT, FindClose, FindFirstFileW, WIN32_FIND_DATAW,
        };

        if (metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) == 0 {
            return false;
        }
        if metadata.file_type().is_symlink() {
            return true;
        }
        let ext_path = to_extended_length_path(path);
        let wide: Vec<u16> = ext_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut find_data: WIN32_FIND_DATAW = unsafe { std::mem::zeroed() };
        let handle = unsafe { FindFirstFileW(wide.as_ptr(), &mut find_data) };
        if handle == INVALID_HANDLE_VALUE {
            return true;
        }
        let tag = find_data.dwReserved0;
        unsafe {
            FindClose(handle);
        }
        !is_safe_data_reparse_tag(tag)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        metadata.file_type().is_symlink()
    }
}

fn validate_scan_root(root: &Path) -> Result<PathBuf, String> {
    let scan_root = to_extended_length_path(root);
    let meta = fs::symlink_metadata(&scan_root)
        .map_err(|err| format!("Cannot inspect folder {}: {err}", root.display()))?;
    if !meta.is_dir() || is_blocked_reparse_or_symlink(&scan_root, &meta) {
        return Err("Storage scans require a real local folder (not a file or symlink).".to_owned());
    }
    Ok(scan_root)
}

fn name_of(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

fn compute_dir_totals(
    start: &Path,
    max_entries: u64,
    cancel: &AtomicBool,
    skipped: &mut u64,
    entries_seen: &mut u64,
    largest_files: Option<&mut Vec<(u64, PathBuf)>>,
) -> Result<(u64, u64, u64, bool), String> {
    let mut stack = vec![start.to_path_buf()];
    let mut total_bytes = 0_u64;
    let mut file_count = 0_u64;
    let mut dir_count = 0_u64;
    let mut truncated = false;
    let mut largest_files = largest_files;

    while let Some(dir) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            return Err("Storage scan cancelled.".to_owned());
        }
        let rd = match fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(_) => {
                *skipped = skipped.saturating_add(1);
                continue;
            }
        };

        for entry_res in rd {
            if cancel.load(Ordering::Relaxed) {
                return Err("Storage scan cancelled.".to_owned());
            }
            if *entries_seen >= max_entries {
                truncated = true;
                return Ok((total_bytes, file_count, dir_count, truncated));
            }
            let entry = match entry_res {
                Ok(e) => e,
                Err(_) => {
                    *skipped = skipped.saturating_add(1);
                    continue;
                }
            };
            let child_path = entry.path();
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => {
                    *skipped = skipped.saturating_add(1);
                    continue;
                }
            };
            if is_blocked_reparse_or_symlink(&child_path, &meta) {
                *skipped = skipped.saturating_add(1);
                continue;
            }
            *entries_seen = entries_seen.saturating_add(1);

            if meta.is_dir() {
                dir_count = dir_count.saturating_add(1);
                stack.push(child_path);
            } else if meta.is_file() {
                let len = meta.len();
                file_count = file_count.saturating_add(1);
                total_bytes = total_bytes.saturating_add(len);
                if let Some(ref mut top_vec) = largest_files {
                    top_vec.push((len, child_path));
                    if top_vec.len() > 80 {
                        top_vec.sort_by(|a, b| b.0.cmp(&a.0));
                        top_vec.truncate(25);
                    }
                }
            }
        }
    }

    Ok((total_bytes, file_count, dir_count, truncated))
}

pub fn analyze_folder_space_at(root: &Path, cancel: &AtomicBool) -> Result<SpaceLensReport, String> {
    let started = Instant::now();
    let scan_root = validate_scan_root(root)?;

    let rd = fs::read_dir(&scan_root)
        .map_err(|err| format!("Cannot read folder {}: {err}", root.display()))?;

    let mut children_raw: Vec<SpaceLensItem> = Vec::new();
    let mut largest_heap: Vec<(u64, PathBuf)> = Vec::new();
    let mut total_bytes = 0_u64;
    let mut total_files = 0_u64;
    let mut total_dirs = 0_u64;
    let mut skipped_entries = 0_u64;
    let mut entries_seen = 0_u64;
    let mut truncated = false;

    for entry_res in rd {
        if cancel.load(Ordering::Relaxed) {
            return Err("Space Lens scan cancelled.".to_owned());
        }
        if entries_seen >= MAX_SPACE_LENS_ENTRIES {
            truncated = true;
            break;
        }
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => {
                skipped_entries = skipped_entries.saturating_add(1);
                continue;
            }
        };
        let child_path = entry.path();
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => {
                skipped_entries = skipped_entries.saturating_add(1);
                continue;
            }
        };
        if is_blocked_reparse_or_symlink(&child_path, &meta) {
            skipped_entries = skipped_entries.saturating_add(1);
            continue;
        }
        entries_seen = entries_seen.saturating_add(1);

        if meta.is_dir() {
            total_dirs = total_dirs.saturating_add(1);
            let (dir_bytes, dir_files, sub_dirs, sub_trunc) = compute_dir_totals(
                &child_path,
                MAX_SPACE_LENS_ENTRIES,
                cancel,
                &mut skipped_entries,
                &mut entries_seen,
                Some(&mut largest_heap),
            )?;
            total_bytes = total_bytes.saturating_add(dir_bytes);
            total_files = total_files.saturating_add(dir_files);
            total_dirs = total_dirs.saturating_add(sub_dirs);
            truncated |= sub_trunc;
            children_raw.push(SpaceLensItem {
                path: strip_extended_length_prefix(&child_path),
                name: name_of(&child_path),
                kind: "directory".to_owned(),
                size_bytes: dir_bytes,
                file_count: dir_files,
                share_percent: 0.0,
            });
        } else if meta.is_file() {
            let len = meta.len();
            total_files = total_files.saturating_add(1);
            total_bytes = total_bytes.saturating_add(len);
            largest_heap.push((len, child_path.clone()));
            children_raw.push(SpaceLensItem {
                path: strip_extended_length_prefix(&child_path),
                name: name_of(&child_path),
                kind: "file".to_owned(),
                size_bytes: len,
                file_count: 1,
                share_percent: 0.0,
            });
        }
        if truncated {
            break;
        }
    }

    for item in &mut children_raw {
        item.share_percent = if total_bytes > 0 {
            ((item.size_bytes as f64 / total_bytes as f64) * 1000.0).round() / 10.0
        } else {
            0.0
        };
    }
    children_raw.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes).then_with(|| a.name.cmp(&b.name)));
    children_raw.truncate(100);

    largest_heap.sort_by(|a, b| b.0.cmp(&a.0));
    largest_heap.truncate(25);
    let largest_files = largest_heap
        .into_iter()
        .map(|(size_bytes, path)| SpaceLensItem {
            path: strip_extended_length_prefix(&path),
            name: name_of(&path),
            kind: "file".to_owned(),
            size_bytes,
            file_count: 1,
            share_percent: if total_bytes > 0 {
                ((size_bytes as f64 / total_bytes as f64) * 1000.0).round() / 10.0
            } else {
                0.0
            },
        })
        .collect();

    Ok(SpaceLensReport {
        root_path: strip_extended_length_prefix(&scan_root),
        total_bytes,
        total_files,
        total_dirs,
        skipped_entries,
        truncated,
        elapsed_ms: started.elapsed().as_millis() as u64,
        top_children: children_raw,
        largest_files,
    })
}

fn classify_dev_artifact_dir(dir_path: &Path, name: &str) -> Option<(&'static str, &'static str)> {
    let lower = name.to_ascii_lowercase();
    if lower == "node_modules" {
        return Some(("Dev Dependencies", "JavaScript package cache (node_modules)"));
    }
    if lower == "target" {
        if let Some(parent) = dir_path.parent() {
            if parent.join("Cargo.toml").is_file() {
                return Some(("Build Artifacts", "Rust Cargo build output (target/ next to Cargo.toml)"));
            }
        }
        return None;
    }
    if (lower == ".venv" || lower == "venv") && dir_path.join("pyvenv.cfg").is_file() {
        return Some(("Dev Dependencies", "Python virtual environment (pyvenv.cfg detected)"));
    }
    if matches!(
        lower.as_str(),
        "__pycache__" | ".pytest_cache" | ".mypy_cache" | ".next" | ".nuxt" | ".turbo" | ".parcel-cache"
    ) {
        return Some(("Build Cache", "Regenerable build or compiler cache"));
    }
    None
}

fn is_stale_installer(name: &str, meta: &fs::Metadata) -> bool {
    if meta.len() < INSTALLER_MIN_BYTES {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    let is_installer_ext = lower.ends_with(".msi") || lower.ends_with(".msp");
    let is_installer_exe = lower.ends_with(".exe")
        && (lower.contains("setup") || lower.contains("installer") || lower.contains("install"));
    if !is_installer_ext && !is_installer_exe {
        return false;
    }
    meta.modified()
        .ok()
        .and_then(|mtime| SystemTime::now().duration_since(mtime).ok())
        .map(|age| age >= Duration::from_secs(INSTALLER_MAX_AGE_SECS))
        .unwrap_or(false)
}

pub fn scan_cleanup_candidates_at(root: &Path, cancel: &AtomicBool) -> Result<CleanupScanReport, String> {
    let started = Instant::now();
    let scan_root = validate_scan_root(root)?;

    let mut stack = vec![scan_root.clone()];
    let mut candidates = Vec::new();
    let mut skipped_entries = 0_u64;
    let mut entries_seen = 0_u64;
    let mut total_reclaimable_bytes = 0_u64;

    while let Some(dir) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            return Err("Cleanup scan cancelled.".to_owned());
        }
        let rd = match fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(_) => {
                skipped_entries = skipped_entries.saturating_add(1);
                continue;
            }
        };

        let mut child_count = 0usize;
        for entry_res in rd {
            if cancel.load(Ordering::Relaxed) {
                return Err("Cleanup scan cancelled.".to_owned());
            }
            if entries_seen >= MAX_SCAN_ENTRIES {
                break;
            }
            let entry = match entry_res {
                Ok(e) => e,
                Err(_) => {
                    skipped_entries = skipped_entries.saturating_add(1);
                    continue;
                }
            };
            child_count += 1;
            let child_path = entry.path();
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => {
                    skipped_entries = skipped_entries.saturating_add(1);
                    continue;
                }
            };
            if is_blocked_reparse_or_symlink(&child_path, &meta) {
                skipped_entries = skipped_entries.saturating_add(1);
                continue;
            }
            entries_seen = entries_seen.saturating_add(1);
            let child_name = name_of(&child_path);

            if meta.is_dir() {
                if child_name.eq_ignore_ascii_case(".git") {
                    continue;
                }
                if let Some((category, reason)) = classify_dev_artifact_dir(&child_path, &child_name) {
                    let (bytes, files, _, _) = compute_dir_totals(
                        &child_path,
                        MAX_SCAN_ENTRIES,
                        cancel,
                        &mut skipped_entries,
                        &mut entries_seen,
                        None,
                    )?;
                    total_reclaimable_bytes = total_reclaimable_bytes.saturating_add(bytes);
                    candidates.push(CleanupCandidate {
                        path: strip_extended_length_prefix(&child_path),
                        name: child_name,
                        category: category.to_owned(),
                        reason: reason.to_owned(),
                        size_bytes: bytes,
                        file_count: files,
                    });
                    // Do not descend into matched artifact directories to avoid double-counting.
                    continue;
                }
                stack.push(child_path);
            } else if meta.is_file() && is_stale_installer(&child_name, &meta) {
                let bytes = meta.len();
                total_reclaimable_bytes = total_reclaimable_bytes.saturating_add(bytes);
                candidates.push(CleanupCandidate {
                    path: strip_extended_length_prefix(&child_path),
                    name: child_name,
                    category: "Old Installer".to_owned(),
                    reason: "Installer package > 10 MB untouched for over 30 days".to_owned(),
                    size_bytes: bytes,
                    file_count: 1,
                });
            }
        }

        if child_count == 0 && dir != scan_root {
            candidates.push(CleanupCandidate {
                path: strip_extended_length_prefix(&dir),
                name: name_of(&dir),
                category: "Empty Folder".to_owned(),
                reason: "Contains no files or subfolders".to_owned(),
                size_bytes: 0,
                file_count: 0,
            });
        }
    }

    candidates.sort_by(|a, b| b.size_bytes.cmp(&a.size_bytes).then_with(|| a.name.cmp(&b.name)));
    Ok(CleanupScanReport {
        root_path: strip_extended_length_prefix(&scan_root),
        total_reclaimable_bytes,
        skipped_entries,
        elapsed_ms: started.elapsed().as_millis() as u64,
        candidates,
    })
}

fn partial_blake3_hash(path: &Path, len: u64) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("Cannot open {}: {e}", path.display()))?;
    let mut hasher = Hasher::new();
    let mut buf = vec![0_u8; PARTIAL_HASH_CHUNK];

    let head_target = usize::try_from(len.min(PARTIAL_HASH_CHUNK as u64)).unwrap_or(PARTIAL_HASH_CHUNK);
    file.read_exact(&mut buf[..head_target])
        .map_err(|e| format!("Failed reading head of {}: {e}", path.display()))?;
    hasher.update(&buf[..head_target]);

    if len > (PARTIAL_HASH_CHUNK as u64) * 2 {
        file.seek(SeekFrom::End(-(PARTIAL_HASH_CHUNK as i64)))
            .map_err(|e| format!("Failed seeking tail of {}: {e}", path.display()))?;
        file.read_exact(&mut buf)
            .map_err(|e| format!("Failed reading tail of {}: {e}", path.display()))?;
        hasher.update(&buf);
    }

    Ok(hasher.finalize().to_hex().to_string())
}

fn full_blake3_hash(path: &Path, cancel: &AtomicBool) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("Cannot open {}: {e}", path.display()))?;
    let mut hasher = Hasher::new();
    let mut buf = vec![0_u8; FULL_HASH_BUFFER];
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err("Duplicate scan cancelled.".to_owned());
        }
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Failed hashing {}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

pub fn find_exact_duplicates_at(
    root: &Path,
    min_size_bytes: u64,
    cancel: &AtomicBool,
) -> Result<DuplicateScanReport, String> {
    let started = Instant::now();
    let scan_root = validate_scan_root(root)?;
    let threshold = min_size_bytes.max(1);

    let mut stack = vec![scan_root.clone()];
    let mut size_buckets: HashMap<u64, Vec<PathBuf>> = HashMap::new();
    let mut scanned_files = 0_u64;
    let mut skipped_entries = 0_u64;
    let mut entries_seen = 0_u64;

    while let Some(dir) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            return Err("Duplicate scan cancelled.".to_owned());
        }
        let rd = match fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(_) => {
                skipped_entries = skipped_entries.saturating_add(1);
                continue;
            }
        };
        for entry_res in rd {
            if cancel.load(Ordering::Relaxed) {
                return Err("Duplicate scan cancelled.".to_owned());
            }
            if entries_seen >= MAX_SCAN_ENTRIES {
                break;
            }
            let entry = match entry_res {
                Ok(e) => e,
                Err(_) => {
                    skipped_entries = skipped_entries.saturating_add(1);
                    continue;
                }
            };
            let path = entry.path();
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => {
                    skipped_entries = skipped_entries.saturating_add(1);
                    continue;
                }
            };
            if is_blocked_reparse_or_symlink(&path, &meta) {
                skipped_entries = skipped_entries.saturating_add(1);
                continue;
            }
            entries_seen = entries_seen.saturating_add(1);
            if meta.is_dir() {
                if !name_of(&path).eq_ignore_ascii_case(".git") {
                    stack.push(path);
                }
            } else if meta.is_file() {
                scanned_files = scanned_files.saturating_add(1);
                let len = meta.len();
                if len >= threshold {
                    size_buckets.entry(len).or_default().push(path);
                }
            }
        }
    }

    let stage1_groups: Vec<(u64, Vec<PathBuf>)> = size_buckets
        .into_iter()
        .filter(|(_, paths)| paths.len() >= 2)
        .collect();
    let size_candidate_groups = stage1_groups.len();

    let mut partial_buckets: HashMap<(u64, String), Vec<PathBuf>> = HashMap::new();
    for (size, paths) in stage1_groups {
        for path in paths {
            if cancel.load(Ordering::Relaxed) {
                return Err("Duplicate scan cancelled.".to_owned());
            }
            match partial_blake3_hash(&path, size) {
                Ok(partial) => {
                    partial_buckets.entry((size, partial)).or_default().push(path);
                }
                Err(_) => {
                    skipped_entries = skipped_entries.saturating_add(1);
                }
            }
        }
    }

    let stage2_groups: Vec<(u64, Vec<PathBuf>)> = partial_buckets
        .into_iter()
        .filter(|(_, paths)| paths.len() >= 2)
        .map(|((size, _), paths)| (size, paths))
        .collect();
    let partial_hash_groups = stage2_groups.len();

    let mut confirmed_groups = Vec::new();
    let mut total_reclaimable_bytes = 0_u64;

    for (size, paths) in stage2_groups {
        let mut full_buckets: HashMap<String, Vec<PathBuf>> = HashMap::new();
        for path in paths {
            if cancel.load(Ordering::Relaxed) {
                return Err("Duplicate scan cancelled.".to_owned());
            }
            match full_blake3_hash(&path, cancel) {
                Ok(digest) => full_buckets.entry(digest).or_default().push(path),
                Err(err) if err.contains("cancelled") => return Err(err),
                Err(_) => {
                    skipped_entries = skipped_entries.saturating_add(1);
                }
            }
        }
        for (digest, mut dup_paths) in full_buckets {
            if dup_paths.len() >= 2 {
                dup_paths.sort();
                let reclaimable = size.saturating_mul((dup_paths.len() - 1) as u64);
                total_reclaimable_bytes = total_reclaimable_bytes.saturating_add(reclaimable);
                confirmed_groups.push(DuplicateGroup {
                    digest,
                    file_size: size,
                    reclaimable_bytes: reclaimable,
                    confirmed_exact: true,
                    paths: dup_paths
                        .into_iter()
                        .map(|p| strip_extended_length_prefix(&p))
                        .collect(),
                });
            }
        }
    }

    confirmed_groups.sort_by(|a, b| b.reclaimable_bytes.cmp(&a.reclaimable_bytes));

    Ok(DuplicateScanReport {
        root_path: strip_extended_length_prefix(&scan_root),
        scanned_files,
        size_candidate_groups,
        partial_hash_groups,
        confirmed_groups,
        total_reclaimable_bytes,
        skipped_entries,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

#[tauri::command]
pub async fn analyze_folder_space(path: String) -> Result<SpaceLensReport, String> {
    STORAGE_CANCEL.store(false, Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || {
        analyze_folder_space_at(Path::new(&path), &STORAGE_CANCEL)
    })
    .await
    .map_err(|err| format!("Space Lens task failed: {err}"))?
}

#[tauri::command]
pub async fn scan_cleanup_candidates(path: String) -> Result<CleanupScanReport, String> {
    STORAGE_CANCEL.store(false, Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || {
        scan_cleanup_candidates_at(Path::new(&path), &STORAGE_CANCEL)
    })
    .await
    .map_err(|err| format!("Cleanup scan task failed: {err}"))?
}

#[tauri::command]
pub async fn find_exact_duplicates(
    path: String,
    min_size_bytes: Option<u64>,
) -> Result<DuplicateScanReport, String> {
    STORAGE_CANCEL.store(false, Ordering::Relaxed);
    let min_bytes = min_size_bytes.unwrap_or(1024);
    tauri::async_runtime::spawn_blocking(move || {
        find_exact_duplicates_at(Path::new(&path), min_bytes, &STORAGE_CANCEL)
    })
    .await
    .map_err(|err| format!("Duplicate scan task failed: {err}"))?
}

#[tauri::command]
pub fn cancel_storage_scan() -> bool {
    STORAGE_CANCEL.store(true, Ordering::Relaxed);
    true
}

#[cfg(test)]
mod tests {
    use super::{
        analyze_folder_space_at, find_exact_duplicates_at, scan_cleanup_candidates_at,
    };
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::AtomicBool;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let unique = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("clock after epoch")
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "veyra-storage-test-{label}-{}-{unique}",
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

    #[test]
    fn space_lens_and_dev_artifact_scanner_compute_sizes_and_detect_targets() {
        let root = TempDirGuard::new("space");
        let rust_proj = root.0.join("my_crate");
        let rust_target = rust_proj.join("target").join("debug");
        let node_mod = root.0.join("webapp").join("node_modules").join("dep");
        let non_cargo_target = root.0.join("assets").join("target");
        let empty_dir = root.0.join("stale_empty");

        fs::create_dir_all(&rust_target).expect("create rust target");
        fs::create_dir_all(&node_mod).expect("create node_modules");
        fs::create_dir_all(&non_cargo_target).expect("create non-cargo target");
        fs::create_dir_all(&empty_dir).expect("create empty dir");

        fs::write(rust_proj.join("Cargo.toml"), b"[package]\nname = \"x\"").expect("write Cargo.toml");
        fs::write(rust_target.join("app.exe"), vec![1_u8; 4000]).expect("write target exe");
        fs::write(node_mod.join("index.js"), vec![2_u8; 2000]).expect("write node mod");
        fs::write(non_cargo_target.join("keep.bin"), vec![3_u8; 1000]).expect("write user target");

        let cancel = AtomicBool::new(false);
        let lens = analyze_folder_space_at(&root.0, &cancel).expect("space lens succeeds");
        assert_eq!(lens.total_files, 4);
        assert!(lens.total_bytes >= 7000);
        assert_eq!(lens.top_children[0].name, "my_crate");
        assert!(lens.top_children[0].share_percent > 50.0);

        let cleanup = scan_cleanup_candidates_at(&root.0, &cancel).expect("cleanup scan succeeds");
        let candidate_paths: Vec<String> = cleanup.candidates.iter().map(|c| c.name.clone()).collect();
        assert!(candidate_paths.contains(&"target".to_owned()));
        assert!(candidate_paths.contains(&"node_modules".to_owned()));
        assert!(candidate_paths.contains(&"stale_empty".to_owned()));
        // Non-Cargo target directory must NOT be flagged
        assert!(!cleanup.candidates.iter().any(|c| c.path == non_cargo_target.to_string_lossy()));
        assert_eq!(
            cleanup
                .candidates
                .iter()
                .filter(|c| c.name == "target")
                .count(),
            1
        );
    }

    #[test]
    fn three_stage_blake3_duplicate_finder_distinguishes_same_size_from_exact_duplicates() {
        let root = TempDirGuard::new("dups");
        // >150 KB so head (64 KB) and tail (64 KB) leave a distinct middle section!
        let mut a = vec![0xAA_u8; 160_000];
        a[80_000] = 0x11;
        let mut b = a.clone();
        b[80_000] = 0x22; // Same size, identical first 64 KB & last 64 KB, DIFFERENT middle!

        fs::write(root.0.join("copy_1.bin"), &a).expect("write copy_1");
        fs::write(root.0.join("copy_2.bin"), &a).expect("write copy_2");
        fs::write(root.0.join("same_head_tail_diff_mid.bin"), &b).expect("write decoy");

        let cancel = AtomicBool::new(false);
        let report = find_exact_duplicates_at(&root.0, 1024, &cancel).expect("dup scan succeeds");

        assert_eq!(report.scanned_files, 3);
        assert_eq!(report.size_candidate_groups, 1);
        assert_eq!(report.partial_hash_groups, 1);
        assert_eq!(report.confirmed_groups.len(), 1);
        assert!(report.confirmed_groups[0].confirmed_exact);
        assert_eq!(report.confirmed_groups[0].paths.len(), 2);
        assert_eq!(report.confirmed_groups[0].reclaimable_bytes, 160_000);
        assert!(
            !report.confirmed_groups[0]
                .paths
                .iter()
                .any(|p| p.contains("diff_mid"))
        );
    }

    #[test]
    fn reparse_tag_allowlist_permits_wof_and_cloud_but_blocks_symlinks_and_junctions() {
        use super::is_safe_data_reparse_tag;

        assert!(is_safe_data_reparse_tag(0x8000_0017)); // IO_REPARSE_TAG_WOF
        assert!(is_safe_data_reparse_tag(0x8000_0013)); // IO_REPARSE_TAG_DEDUP
        assert!(is_safe_data_reparse_tag(0x9000_001C)); // IO_REPARSE_TAG_PROJFS
        assert!(is_safe_data_reparse_tag(0x9000_001A)); // IO_REPARSE_TAG_CLOUD
        assert!(is_safe_data_reparse_tag(0x9000_F01A)); // IO_REPARSE_TAG_CLOUD_F

        assert!(!is_safe_data_reparse_tag(0xA000_000C)); // IO_REPARSE_TAG_SYMLINK
        assert!(!is_safe_data_reparse_tag(0xA000_0003)); // IO_REPARSE_TAG_MOUNT_POINT / junction
        assert!(!is_safe_data_reparse_tag(0xA000_001D)); // IO_REPARSE_TAG_LX_SYMLINK
        assert!(!is_safe_data_reparse_tag(0x8000_001B)); // IO_REPARSE_TAG_APPEXECLINK
        assert!(!is_safe_data_reparse_tag(0));
    }

    #[test]
    fn extended_length_path_roundtrip_handles_drive_and_unc_paths() {
        use super::{strip_extended_length_string, to_extended_length_string};

        let drive = r"C:\Users\Houssein\Desktop\Very Long Folder";
        let drive_ext = to_extended_length_string(drive);
        assert_eq!(drive_ext, r"\\?\C:\Users\Houssein\Desktop\Very Long Folder");
        assert_eq!(strip_extended_length_string(&drive_ext), drive);

        let unc = r"\\NAS\Share\Backups";
        let unc_ext = to_extended_length_string(unc);
        assert_eq!(unc_ext, r"\\?\UNC\NAS\Share\Backups");
        assert_eq!(strip_extended_length_string(&unc_ext), unc);

        assert_eq!(to_extended_length_string(&drive_ext), drive_ext);
    }

    #[test]
    fn space_lens_parent_total_matches_sum_of_children_and_never_underreports() {
        let root = TempDirGuard::new("monotone");
        let sub_a = root.0.join("alpha").join("nested");
        let sub_b = root.0.join("beta");
        fs::create_dir_all(&sub_a).expect("create sub_a");
        fs::create_dir_all(&sub_b).expect("create sub_b");

        fs::write(sub_a.join("big.bin"), vec![7_u8; 65_536]).expect("write big");
        fs::write(sub_b.join("mid.bin"), vec![8_u8; 16_384]).expect("write mid");
        fs::write(root.0.join("top.bin"), vec![9_u8; 4_096]).expect("write top");

        let cancel = AtomicBool::new(false);
        let parent_report = analyze_folder_space_at(&root.0, &cancel).expect("scan parent");
        let child_a_report =
            analyze_folder_space_at(&root.0.join("alpha"), &cancel).expect("scan alpha");

        assert_eq!(parent_report.total_bytes, 65_536 + 16_384 + 4_096);
        assert_eq!(child_a_report.total_bytes, 65_536);
        assert!(parent_report.total_bytes >= child_a_report.total_bytes);
        assert!(!parent_report.truncated);
    }
}
