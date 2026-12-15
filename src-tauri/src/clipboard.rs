use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OsClipboardItem {
    pub path: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OsClipboardFiles {
    pub action: String,
    pub items: Vec<OsClipboardItem>,
}

const CF_HDROP_FORMAT: u32 = 15;
const DROPEFFECT_COPY_VAL: u32 = 1;
const DROPEFFECT_MOVE_VAL: u32 = 2;

/// Encodes a list of filesystem paths into a Win32 `DROPFILES` UTF-16 buffer
/// (header followed by double-NUL-terminated UTF-16LE paths).
pub fn encode_dropfiles_utf16(paths: &[String]) -> Vec<u8> {
    #[cfg(windows)]
    let header_size = std::mem::size_of::<windows_sys::Win32::UI::Shell::DROPFILES>();
    #[cfg(not(windows))]
    let header_size = 20usize;

    let mut wide_chars: Vec<u16> = Vec::new();
    for path in paths {
        if path.is_empty() {
            continue;
        }
        wide_chars.extend(path.encode_utf16());
        wide_chars.push(0);
    }
    wide_chars.push(0);

    let total_bytes = header_size + wide_chars.len() * 2;
    let mut buffer = vec![0u8; total_bytes];

    // Write DROPFILES fields (pFiles at 0..4, fWide at 16..20, packed 20 bytes on Windows)
    let p_files = (header_size as u32).to_le_bytes();
    buffer[0..4].copy_from_slice(&p_files);
    if header_size >= 20 {
        let f_wide = 1i32.to_le_bytes();
        buffer[16..20].copy_from_slice(&f_wide);
    }

    let payload_offset = header_size;
    for (idx, code_unit) in wide_chars.iter().enumerate() {
        let bytes = code_unit.to_le_bytes();
        buffer[payload_offset + idx * 2] = bytes[0];
        buffer[payload_offset + idx * 2 + 1] = bytes[1];
    }

    buffer
}

/// Decodes a Win32 `DROPFILES` buffer (supporting both Unicode UTF-16LE and ANSI fallback)
/// into normalized non-empty file path strings.
pub fn decode_dropfiles_utf16(bytes: &[u8]) -> Result<Vec<String>, String> {
    if bytes.len() < 20 {
        return Err("Clipboard DROPFILES buffer is too small.".to_string());
    }

    let p_files = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    let f_wide = i32::from_le_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]) != 0;

    if p_files < 20 || p_files >= bytes.len() {
        return Err("Clipboard DROPFILES offset is out of range.".to_string());
    }

    let data = &bytes[p_files..];
    let mut paths = Vec::new();

    if f_wide {
        let mut units = Vec::with_capacity(data.len() / 2);
        for chunk in data.chunks_exact(2) {
            units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        let mut start = 0usize;
        while start < units.len() {
            let rel_end = units[start..].iter().position(|&c| c == 0);
            let end = match rel_end {
                Some(0) => break,
                Some(offset) => start + offset,
                None => units.len(),
            };
            let decoded = String::from_utf16_lossy(&units[start..end]);
            if !decoded.is_empty() {
                paths.push(decoded);
            }
            start = end + 1;
        }
    } else {
        let mut start = 0usize;
        while start < data.len() {
            let rel_end = data[start..].iter().position(|&b| b == 0);
            let end = match rel_end {
                Some(0) => break,
                Some(offset) => start + offset,
                None => data.len(),
            };
            let decoded = String::from_utf8_lossy(&data[start..end]).into_owned();
            if !decoded.is_empty() {
                paths.push(decoded);
            }
            start = end + 1;
        }
    }

    Ok(paths)
}

fn item_from_path(path: String) -> OsClipboardItem {
    let name = std::path::Path::new(&path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| path.clone());
    OsClipboardItem { path, name }
}

#[cfg(windows)]
struct ClipboardGuard;

#[cfg(windows)]
impl ClipboardGuard {
    fn open() -> Result<Self, String> {
        use windows_sys::Win32::System::DataExchange::OpenClipboard;
        for attempt in 0..4 {
            let opened = unsafe { OpenClipboard(std::ptr::null_mut()) };
            if opened != 0 {
                return Ok(Self);
            }
            if attempt < 3 {
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
        }
        Err("Unable to open the Windows clipboard.".to_string())
    }
}

#[cfg(windows)]
impl Drop for ClipboardGuard {
    fn drop(&mut self) {
        use windows_sys::Win32::System::DataExchange::CloseClipboard;
        unsafe {
            CloseClipboard();
        }
    }
}

#[cfg(windows)]
unsafe fn alloc_global_bytes(data: &[u8]) -> Result<windows_sys::Win32::Foundation::HGLOBAL, String> {
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT};

    let hglobal = unsafe { GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, data.len()) };
    if hglobal.is_null() {
        return Err("Failed to allocate global clipboard memory.".to_string());
    }
    let ptr = unsafe { GlobalLock(hglobal) };
    if ptr.is_null() {
        unsafe {
            let _ = windows_sys::Win32::Foundation::GlobalFree(hglobal);
        }
        return Err("Failed to lock global clipboard memory.".to_string());
    }
    unsafe {
        std::ptr::copy_nonoverlapping(data.as_ptr(), ptr as *mut u8, data.len());
        GlobalUnlock(hglobal);
    }
    Ok(hglobal)
}

#[cfg(windows)]
fn preferred_drop_effect_format() -> Result<u32, String> {
    use windows_sys::Win32::System::DataExchange::RegisterClipboardFormatW;
    let wide: Vec<u16> = "Preferred DropEffect\0".encode_utf16().collect();
    let format = unsafe { RegisterClipboardFormatW(wide.as_ptr()) };
    if format == 0 {
        Err("Failed to register Preferred DropEffect clipboard format.".to_string())
    } else {
        Ok(format)
    }
}

#[tauri::command]
pub fn write_os_clipboard_files(paths: Vec<String>, action: String) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = (paths, action);
        Err("OS file clipboard is currently supported on Windows only.".to_string())
    }

    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::GlobalFree;
        use windows_sys::Win32::System::DataExchange::{EmptyClipboard, SetClipboardData};

        let cleaned: Vec<String> = paths.into_iter().filter(|p| !p.trim().is_empty()).collect();
        if cleaned.is_empty() {
            return Err("No paths were provided for clipboard write.".to_string());
        }

        let drop_effect: u32 = match action.as_str() {
            "move" | "cut" => DROPEFFECT_MOVE_VAL,
            _ => DROPEFFECT_COPY_VAL,
        };
        let drop_format = preferred_drop_effect_format()?;
        let dropfiles_bytes = encode_dropfiles_utf16(&cleaned);
        let effect_bytes = drop_effect.to_le_bytes();

        let _guard = ClipboardGuard::open()?;
        if unsafe { EmptyClipboard() } == 0 {
            return Err("Failed to clear the Windows clipboard.".to_string());
        }

        let hdrop = unsafe { alloc_global_bytes(&dropfiles_bytes)? };
        if unsafe { SetClipboardData(CF_HDROP_FORMAT, hdrop) }.is_null() {
            unsafe {
                let _ = GlobalFree(hdrop);
            }
            return Err("Failed to place file list on the Windows clipboard.".to_string());
        }

        let heffect = unsafe { alloc_global_bytes(&effect_bytes)? };
        if unsafe { SetClipboardData(drop_format, heffect) }.is_null() {
            unsafe {
                let _ = GlobalFree(heffect);
            }
            return Err("Failed to place Preferred DropEffect on the Windows clipboard.".to_string());
        }

        Ok(())
    }
}

#[tauri::command]
pub fn read_os_clipboard_files() -> Result<Option<OsClipboardFiles>, String> {
    #[cfg(not(windows))]
    {
        Ok(None)
    }

    #[cfg(windows)]
    {
        use windows_sys::Win32::System::DataExchange::{GetClipboardData, IsClipboardFormatAvailable};
        use windows_sys::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

        if unsafe { IsClipboardFormatAvailable(CF_HDROP_FORMAT) } == 0 {
            return Ok(None);
        }

        let _guard = ClipboardGuard::open()?;
        let hdrop = unsafe { GetClipboardData(CF_HDROP_FORMAT) };
        if hdrop.is_null() {
            return Ok(None);
        }

        let size = unsafe { GlobalSize(hdrop) };
        if size < 20 {
            return Ok(None);
        }
        let ptr = unsafe { GlobalLock(hdrop) };
        if ptr.is_null() {
            return Err("Failed to lock clipboard CF_HDROP buffer.".to_string());
        }
        let raw_bytes = unsafe { std::slice::from_raw_parts(ptr as *const u8, size).to_vec() };
        unsafe {
            GlobalUnlock(hdrop);
        }

        let paths = decode_dropfiles_utf16(&raw_bytes)?;
        if paths.is_empty() {
            return Ok(None);
        }

        let mut action = "copy".to_string();
        if let Ok(drop_format) = preferred_drop_effect_format() {
            if unsafe { IsClipboardFormatAvailable(drop_format) } != 0 {
                let heffect = unsafe { GetClipboardData(drop_format) };
                if !heffect.is_null() && unsafe { GlobalSize(heffect) } >= 4 {
                    let eptr = unsafe { GlobalLock(heffect) };
                    if !eptr.is_null() {
                        let effect = unsafe {
                            u32::from_le_bytes(*(eptr as *const [u8; 4]))
                        };
                        unsafe {
                            GlobalUnlock(heffect);
                        }
                        if (effect & DROPEFFECT_MOVE_VAL) != 0 && (effect & DROPEFFECT_COPY_VAL) == 0 {
                            action = "move".to_string();
                        }
                    }
                }
            }
        }

        let items = paths.into_iter().map(item_from_path).collect();
        Ok(Some(OsClipboardFiles { action, items }))
    }
}

#[cfg(test)]
mod tests {
    use super::{decode_dropfiles_utf16, encode_dropfiles_utf16};

    #[test]
    fn dropfiles_utf16_roundtrip_multiple_unicode_paths() {
        let input = vec![
            r"C:\Users\Houssein\Documents\rapport_été.pdf".to_string(),
            r"D:\Media\日本語\video 01.mp4".to_string(),
        ];
        let encoded = encode_dropfiles_utf16(&input);
        let decoded = decode_dropfiles_utf16(&encoded).expect("decode utf16 dropfiles");
        assert_eq!(decoded, input);
    }

    #[test]
    fn dropfiles_rejects_truncated_buffer_safely() {
        let err = decode_dropfiles_utf16(&[0u8; 10]).expect_err("truncated buffer should fail");
        assert!(err.contains("too small"));
    }
}
