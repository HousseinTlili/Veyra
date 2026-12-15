use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::Emitter;

const WATCH_DEBOUNCE: Duration = Duration::from_millis(250);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DirChangedPayload {
    pane_id: String,
    path: String,
}

pub struct PaneWatcherStopHandle(Arc<AtomicBool>);

impl Drop for PaneWatcherStopHandle {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

static PANE_WATCHERS: LazyLock<Mutex<HashMap<String, (PathBuf, PaneWatcherStopHandle)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[cfg(windows)]
fn is_reparse_or_symlink(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_reparse_or_symlink(metadata: &fs::Metadata) -> bool {
    metadata.file_type().is_symlink()
}

/// Starts a single-level (non-recursive) live directory watcher for an open explorer pane.
/// Coalesces rapid bursts with a short debounce window before invoking `on_change`.
#[cfg(windows)]
pub fn start_single_dir_watcher<F>(dir: PathBuf, on_change: F) -> Option<PaneWatcherStopHandle>
where
    F: Fn() + Send + 'static,
{
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_IO_PENDING, GetLastError, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OVERLAPPED, FILE_LIST_DIRECTORY,
        FILE_NOTIFY_CHANGE_ATTRIBUTES, FILE_NOTIFY_CHANGE_DIR_NAME, FILE_NOTIFY_CHANGE_FILE_NAME,
        FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE, FILE_SHARE_DELETE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, ReadDirectoryChangesW,
    };
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Threading::{CreateEventW, ResetEvent, WaitForSingleObject};

    let meta = fs::symlink_metadata(&dir).ok()?;
    if !meta.is_dir() || is_reparse_or_symlink(&meta) {
        return None;
    }

    let wide_path: Vec<u16> = dir
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let dir_raw = unsafe {
        CreateFileW(
            wide_path.as_ptr(),
            FILE_LIST_DIRECTORY,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED,
            std::ptr::null_mut(),
        )
    };
    if dir_raw == INVALID_HANDLE_VALUE || dir_raw.is_null() {
        return None;
    }

    let event_raw = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
    if event_raw.is_null() {
        unsafe {
            CloseHandle(dir_raw);
        }
        return None;
    }

    let stop_flag = Arc::new(AtomicBool::new(false));
    let thread_stop = Arc::clone(&stop_flag);
    let dir_addr = dir_raw as usize;
    let event_addr = event_raw as usize;

    std::thread::spawn(move || {
        let dir_handle = dir_addr as windows_sys::Win32::Foundation::HANDLE;
        let event_handle = event_addr as windows_sys::Win32::Foundation::HANDLE;
        let mut aligned_buf = vec![0_u32; 8 * 1024]; // 32 KB DWORD-aligned
        let buf_byte_len = (aligned_buf.len() * std::mem::size_of::<u32>()) as u32;
        let notify_mask = FILE_NOTIFY_CHANGE_FILE_NAME
            | FILE_NOTIFY_CHANGE_DIR_NAME
            | FILE_NOTIFY_CHANGE_ATTRIBUTES
            | FILE_NOTIFY_CHANGE_SIZE
            | FILE_NOTIFY_CHANGE_LAST_WRITE;

        let mut pending_notify = false;
        let mut last_event_at = Instant::now();

        while !thread_stop.load(Ordering::Relaxed) {
            unsafe {
                ResetEvent(event_handle);
            }
            let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
            overlapped.hEvent = event_handle;

            let issued = unsafe {
                ReadDirectoryChangesW(
                    dir_handle,
                    aligned_buf.as_mut_ptr().cast(),
                    buf_byte_len,
                    0, // Top-level folder only (not recursive)
                    notify_mask,
                    std::ptr::null_mut(),
                    &mut overlapped,
                    None,
                )
            };

            if issued == 0 && unsafe { GetLastError() } != ERROR_IO_PENDING {
                break;
            }

            let mut ready = false;
            while !thread_stop.load(Ordering::Relaxed) {
                let wait_ms = if pending_notify { 50 } else { 200 };
                let wait = unsafe { WaitForSingleObject(event_handle, wait_ms) };
                if wait == 0 {
                    ready = true;
                    break;
                }
                if pending_notify && last_event_at.elapsed() >= WATCH_DEBOUNCE {
                    pending_notify = false;
                    on_change();
                }
            }

            if !ready || thread_stop.load(Ordering::Relaxed) {
                unsafe {
                    CancelIoEx(dir_handle, &overlapped);
                    let mut ignored = 0_u32;
                    let _ = GetOverlappedResult(dir_handle, &overlapped, &mut ignored, 1);
                }
                break;
            }

            let mut bytes_transferred = 0_u32;
            let ok =
                unsafe { GetOverlappedResult(dir_handle, &overlapped, &mut bytes_transferred, 0) };
            if ok == 0 {
                break;
            }
            if bytes_transferred > 0 {
                pending_notify = true;
                last_event_at = Instant::now();
            } else {
                // Buffer overflow: trigger refresh after short settle window.
                pending_notify = true;
                last_event_at = Instant::now();
            }
        }

        unsafe {
            CloseHandle(event_handle);
            CloseHandle(dir_handle);
        }
    });

    Some(PaneWatcherStopHandle(stop_flag))
}

#[cfg(not(windows))]
pub fn start_single_dir_watcher<F>(_dir: PathBuf, _on_change: F) -> Option<PaneWatcherStopHandle>
where
    F: Fn() + Send + 'static,
{
    None
}

#[tauri::command]
pub fn watch_directory(
    app: tauri::AppHandle,
    pane_id: String,
    path: String,
) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return unwatch_directory(pane_id);
    }
    let target = Path::new(trimmed).to_path_buf();

    if let Ok(guard) = PANE_WATCHERS.lock() {
        if let Some((existing_path, _)) = guard.get(&pane_id) {
            if existing_path == &target {
                return Ok(());
            }
        }
    }

    // Stop previous watcher for this pane outside handle creation.
    if let Ok(mut guard) = PANE_WATCHERS.lock() {
        guard.remove(&pane_id);
    }

    let pane_for_emit = pane_id.clone();
    let path_for_emit = trimmed.to_owned();
    let app_handle = app.clone();
    if let Some(handle) = start_single_dir_watcher(target.clone(), move || {
        let _ = app_handle.emit(
            "veyra://dir-changed",
            DirChangedPayload {
                pane_id: pane_for_emit.clone(),
                path: path_for_emit.clone(),
            },
        );
    }) {
        if let Ok(mut guard) = PANE_WATCHERS.lock() {
            guard.insert(pane_id, (target, handle));
        }
    }

    Ok(())
}

#[tauri::command]
pub fn unwatch_directory(pane_id: String) -> Result<(), String> {
    if let Ok(mut guard) = PANE_WATCHERS.lock() {
        guard.remove(&pane_id);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new() -> Self {
            let unique = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("system clock after epoch")
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "veyra-pane-watcher-test-{}-{unique}",
                std::process::id()
            ));
            fs::create_dir(&path).expect("create temp watch dir");
            Self(path)
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(windows)]
    #[test]
    fn single_dir_watcher_detects_file_creation_and_stops_cleanly() {
        let dir = TempDirGuard::new();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&hits);

        let handle = start_single_dir_watcher(dir.0.clone(), move || {
            hits_clone.fetch_add(1, Ordering::Relaxed);
        })
        .expect("pane watcher handle should start");

        // Let the overlapped ReadDirectoryChangesW call settle.
        std::thread::sleep(Duration::from_millis(80));
        fs::write(dir.0.join("created.txt"), b"hello").expect("write test file");

        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline && hits.load(Ordering::Relaxed) == 0 {
            std::thread::sleep(Duration::from_millis(40));
        }

        assert!(
            hits.load(Ordering::Relaxed) >= 1,
            "pane watcher must observe file creation"
        );
        drop(handle);
        std::thread::sleep(Duration::from_millis(60));
    }
}
