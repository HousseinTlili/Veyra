use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use tauri::Manager;

const MAX_ICON_FILE_BYTES: usize = 4 * 1024 * 1024;
const MAX_CACHED_NATIVE_ICONS: usize = 256;
const MAX_PACK_ENTRIES: usize = 500;
const MAX_PACK_DEPTH: usize = 2;

static NATIVE_ICON_CACHE: LazyLock<Mutex<HashMap<String, Vec<u8>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IconPackEntry {
    pub name: String,
    pub path: String,
    pub category: String,
    pub ext: String,
}

fn cache_key_for_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    #[cfg(windows)]
    {
        raw.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        raw.into_owned()
    }
}

pub(crate) fn invalidate_native_icon_cache(path: &Path) {
    let key = cache_key_for_path(path);
    if let Ok(mut guard) = NATIVE_ICON_CACHE.lock() {
        guard.remove(&key);
    }
}

pub(crate) fn bgra_to_rgba_with_mask(bgra: &[u8], mask_bgra: Option<&[u8]>) -> Vec<u8> {
    let all_zero_alpha = bgra.chunks_exact(4).all(|px| px[3] == 0);
    let mut rgba = Vec::with_capacity(bgra.len());

    if all_zero_alpha {
        if let Some(mask) = mask_bgra.filter(|m| m.len() >= bgra.len()) {
            for (px, m) in bgra.chunks_exact(4).zip(mask.chunks_exact(4)) {
                let alpha = if m[0] == 0 { 255 } else { 0 };
                rgba.extend_from_slice(&[px[2], px[1], px[0], alpha]);
            }
            return rgba;
        }
        for px in bgra.chunks_exact(4) {
            let alpha = if px[0] == 0 && px[1] == 0 && px[2] == 0 {
                0
            } else {
                255
            };
            rgba.extend_from_slice(&[px[2], px[1], px[0], alpha]);
        }
        return rgba;
    }

    for px in bgra.chunks_exact(4) {
        rgba.extend_from_slice(&[px[2], px[1], px[0], px[3]]);
    }
    rgba
}

pub(crate) fn encode_rgba_png(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 {
        return Err("Icon dimensions cannot be zero.".to_owned());
    }
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|v| v.checked_mul(4))
        .ok_or_else(|| "Icon dimensions overflow buffer limits.".to_owned())?;
    if rgba.len() < expected {
        return Err("Icon pixel buffer is smaller than declared dimensions.".to_owned());
    }

    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|err| format!("Failed writing PNG header: {err}"))?;
        writer
            .write_image_data(&rgba[..expected])
            .map_err(|err| format!("Failed writing PNG data: {err}"))?;
    }
    Ok(out)
}

pub(crate) fn decode_ico_to_png(ico_bytes: &[u8]) -> Result<Vec<u8>, String> {
    let icon_dir = ico::IconDir::read(Cursor::new(ico_bytes))
        .map_err(|err| format!("Invalid ICO file: {err}"))?;

    let best = icon_dir
        .entries()
        .iter()
        .filter(|entry| entry.width() <= 256 && entry.height() <= 256)
        .max_by_key(|entry| (entry.width() * entry.height(), entry.bits_per_pixel()))
        .or_else(|| {
            icon_dir
                .entries()
                .iter()
                .max_by_key(|entry| (entry.width() * entry.height(), entry.bits_per_pixel()))
        })
        .ok_or_else(|| "ICO file contains no icon images.".to_owned())?;

    let image = best
        .decode()
        .map_err(|err| format!("Failed decoding ICO image: {err}"))?;
    encode_rgba_png(image.rgba_data(), image.width(), image.height())
}

pub(crate) fn encode_png_to_ico(png_bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut decoder = png::Decoder::new(Cursor::new(png_bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder
        .read_info()
        .map_err(|err| format!("Invalid PNG header: {err}"))?;
    let buf_len = reader
        .output_buffer_size()
        .ok_or_else(|| "PNG buffer size exceeds memory limits.".to_owned())?;
    let mut buf = vec![0_u8; buf_len];
    let info = reader
        .next_frame(&mut buf)
        .map_err(|err| format!("Invalid PNG image frame: {err}"))?;
    let raw = &buf[..info.buffer_size()];
    let pixel_count = (info.width as usize) * (info.height as usize);
    let mut rgba = Vec::with_capacity(pixel_count * 4);

    match info.color_type {
        png::ColorType::Rgba => rgba.extend_from_slice(raw),
        png::ColorType::Rgb => {
            for px in raw.chunks_exact(3) {
                rgba.extend_from_slice(&[px[0], px[1], px[2], 255]);
            }
        }
        png::ColorType::GrayscaleAlpha => {
            for px in raw.chunks_exact(2) {
                rgba.extend_from_slice(&[px[0], px[0], px[0], px[1]]);
            }
        }
        png::ColorType::Grayscale => {
            for &g in raw {
                rgba.extend_from_slice(&[g, g, g, 255]);
            }
        }
        _ => return Err("Unsupported PNG pixel color format.".to_owned()),
    }

    let (target_w, target_h, final_rgba) = if info.width > 256 || info.height > 256 {
        downsample_rgba_nearest(&rgba, info.width, info.height, 256)
    } else {
        (info.width, info.height, rgba)
    };

    let mut icon_dir = ico::IconDir::new(ico::ResourceType::Icon);
    let icon_image = ico::IconImage::from_rgba_data(target_w, target_h, final_rgba);
    let entry = ico::IconDirEntry::encode(&icon_image)
        .map_err(|err| format!("Failed encoding ICO frame: {err}"))?;
    icon_dir.add_entry(entry);

    let mut out = Vec::new();
    icon_dir
        .write(&mut out)
        .map_err(|err| format!("Failed serializing ICO file: {err}"))?;
    Ok(out)
}

fn downsample_rgba_nearest(
    src: &[u8],
    src_w: u32,
    src_h: u32,
    max_side: u32,
) -> (u32, u32, Vec<u8>) {
    let scale = (max_side as f64 / src_w.max(src_h) as f64).min(1.0);
    let dst_w = ((src_w as f64 * scale).round() as u32).max(1);
    let dst_h = ((src_h as f64 * scale).round() as u32).max(1);
    let mut out = vec![0_u8; (dst_w as usize) * (dst_h as usize) * 4];

    for y in 0..dst_h {
        let sy = ((y as u64 * src_h as u64) / dst_h as u64).min(src_h as u64 - 1) as usize;
        for x in 0..dst_w {
            let sx = ((x as u64 * src_w as u64) / dst_w as u64).min(src_w as u64 - 1) as usize;
            let src_idx = (sy * src_w as usize + sx) * 4;
            let dst_idx = (y as usize * dst_w as usize + x as usize) * 4;
            out[dst_idx..dst_idx + 4].copy_from_slice(&src[src_idx..src_idx + 4]);
        }
    }
    (dst_w, dst_h, out)
}

fn is_shell_icon_key(line: &str) -> bool {
    let trimmed = line.trim();
    if let Some((key, _)) = trimmed.split_once('=') {
        let k = key.trim();
        return k.eq_ignore_ascii_case("IconResource")
            || k.eq_ignore_ascii_case("IconFile")
            || k.eq_ignore_ascii_case("IconIndex");
    }
    false
}

pub(crate) fn upsert_desktop_ini_icon(existing: &str, ico_path: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut in_shell_section = false;
    let mut saw_shell_section = false;
    let mut inserted_icon = false;

    for raw_line in existing.lines() {
        let line = raw_line.trim_end_matches('\r');
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            if in_shell_section && !inserted_icon {
                out.push(format!("IconResource={ico_path},0"));
                inserted_icon = true;
            }
            in_shell_section = trimmed.eq_ignore_ascii_case("[.ShellClassInfo]");
            if in_shell_section {
                saw_shell_section = true;
            }
            out.push(line.to_owned());
            continue;
        }
        if in_shell_section && is_shell_icon_key(line) {
            if !inserted_icon {
                out.push(format!("IconResource={ico_path},0"));
                inserted_icon = true;
            }
            continue;
        }
        out.push(line.to_owned());
    }

    if in_shell_section && !inserted_icon {
        out.push(format!("IconResource={ico_path},0"));
    }

    if !saw_shell_section {
        if !out.is_empty() && !out.last().is_some_and(|l| l.is_empty()) {
            out.push(String::new());
        }
        out.push("[.ShellClassInfo]".to_owned());
        out.push(format!("IconResource={ico_path},0"));
    }

    let mut joined = out.join("\r\n");
    if !joined.is_empty() {
        joined.push_str("\r\n");
    }
    joined
}

pub(crate) fn remove_desktop_ini_icon(existing: &str) -> Option<String> {
    let mut sections: Vec<(Option<String>, Vec<String>)> = Vec::new();
    let mut current_header: Option<String> = None;
    let mut current_lines: Vec<String> = Vec::new();

    for raw_line in existing.lines() {
        let line = raw_line.trim_end_matches('\r');
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            sections.push((current_header.take(), std::mem::take(&mut current_lines)));
            current_header = Some(line.to_owned());
            continue;
        }
        let in_shell = current_header
            .as_deref()
            .is_some_and(|h| h.trim().eq_ignore_ascii_case("[.ShellClassInfo]"));
        if in_shell && is_shell_icon_key(line) {
            continue;
        }
        if !trimmed.is_empty() {
            current_lines.push(line.to_owned());
        }
    }
    sections.push((current_header, current_lines));

    let mut out: Vec<String> = Vec::new();
    for (header, lines) in sections {
        let has_content = lines.iter().any(|l| !l.trim().is_empty());
        if !has_content {
            continue;
        }
        if let Some(h) = header {
            out.push(h);
        }
        out.extend(lines);
    }

    if out.is_empty() {
        None
    } else {
        Some(format!("{}\r\n", out.join("\r\n")))
    }
}

pub(crate) fn bgra_dib_to_rgba(bgra: &[u8]) -> Vec<u8> {
    let all_zero_alpha = bgra.chunks_exact(4).all(|px| px[3] == 0);
    let mut rgba = Vec::with_capacity(bgra.len());
    if all_zero_alpha {
        for px in bgra.chunks_exact(4) {
            let alpha = if px[0] == 0 && px[1] == 0 && px[2] == 0 {
                0
            } else {
                255
            };
            rgba.extend_from_slice(&[px[2], px[1], px[0], alpha]);
        }
        return rgba;
    }

    let is_premultiplied = bgra
        .chunks_exact(4)
        .all(|px| px[0] <= px[3] && px[1] <= px[3] && px[2] <= px[3]);

    if is_premultiplied {
        for px in bgra.chunks_exact(4) {
            let a = px[3];
            if a == 0 {
                rgba.extend_from_slice(&[0, 0, 0, 0]);
            } else if a == 255 {
                rgba.extend_from_slice(&[px[2], px[1], px[0], 255]);
            } else {
                let a32 = u32::from(a);
                let unpremul = |c: u8| -> u8 {
                    ((u32::from(c) * 255 + (a32 / 2)) / a32).min(255) as u8
                };
                rgba.extend_from_slice(&[unpremul(px[2]), unpremul(px[1]), unpremul(px[0]), a]);
            }
        }
    } else {
        for px in bgra.chunks_exact(4) {
            rgba.extend_from_slice(&[px[2], px[1], px[0], px[3]]);
        }
    }
    rgba
}

pub(crate) fn trim_corner_padded_icon(rgba: &[u8], width: u32, height: u32) -> (u32, u32, Vec<u8>) {
    if width == 0 || height == 0 || rgba.len() < (width as usize) * (height as usize) * 4 {
        return (width, height, rgba.to_vec());
    }

    let mut min_x = width;
    let mut min_y = height;
    let mut max_x = 0_u32;
    let mut max_y = 0_u32;
    let mut any_opaque = false;

    for y in 0..height {
        for x in 0..width {
            let idx = ((y as usize) * (width as usize) + (x as usize)) * 4;
            if rgba[idx + 3] > 8 {
                any_opaque = true;
                if x < min_x {
                    min_x = x;
                }
                if y < min_y {
                    min_y = y;
                }
                if x > max_x {
                    max_x = x;
                }
                if y > max_y {
                    max_y = y;
                }
            }
        }
    }

    if any_opaque && max_x < (width * 3) / 5 && max_y < (height * 3) / 5 {
        let box_w = max_x - min_x + 1;
        let box_h = max_y - min_y + 1;
        let side = box_w.max(box_h);
        let pad = (side / 12).max(2);
        let out_side = (side + pad * 2).min(width.min(height));
        let dst_x0 = out_side.saturating_sub(box_w) / 2;
        let dst_y0 = out_side.saturating_sub(box_h) / 2;
        let mut out = vec![0_u8; (out_side as usize) * (out_side as usize) * 4];

        for row in 0..box_h {
            let src_y = min_y + row;
            let dst_y = dst_y0 + row;
            if dst_y >= out_side {
                break;
            }
            for col in 0..box_w {
                let src_x = min_x + col;
                let dst_x = dst_x0 + col;
                if dst_x >= out_side {
                    break;
                }
                let src_idx = ((src_y as usize) * (width as usize) + (src_x as usize)) * 4;
                let dst_idx = ((dst_y as usize) * (out_side as usize) + (dst_x as usize)) * 4;
                out[dst_idx..dst_idx + 4].copy_from_slice(&rgba[src_idx..src_idx + 4]);
            }
        }
        return (out_side, out_side, out);
    }

    (width, height, rgba.to_vec())
}

#[cfg(windows)]
fn extract_shell_item_image_256(path: &Path) -> Result<Vec<u8>, String> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::SIZE;
    use windows_sys::Win32::Graphics::Gdi::{
        BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, DeleteObject, GetDC,
        GetDIBits, GetObjectW, HBITMAP, HDC, HGDIOBJ, ReleaseDC,
    };
    use windows_sys::Win32::UI::Shell::{
        SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK, SIIGBF_ICONONLY,
    };
    use windows_sys::core::{GUID, HRESULT};

    const IID_ISHELL_ITEM_IMAGE_FACTORY: GUID = GUID {
        data1: 0xBCC1_8B79,
        data2: 0xBA16,
        data3: 0x442F,
        data4: [0x80, 0xC4, 0x8A, 0x59, 0xC3, 0x0C, 0x46, 0x3B],
    };

    struct ComObjectGuard(*mut c_void);
    impl Drop for ComObjectGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let vtable = *(self.0 as *const *const *const c_void);
                    let release: extern "system" fn(*mut c_void) -> u32 =
                        std::mem::transmute(*vtable.add(2));
                    release(self.0);
                }
            }
        }
    }
    struct BitmapGuard(HBITMAP);
    impl Drop for BitmapGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let _ = DeleteObject(self.0 as HGDIOBJ);
                }
            }
        }
    }
    struct DcGuard(HDC);
    impl Drop for DcGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let _ = ReleaseDC(std::ptr::null_mut(), self.0);
                }
            }
        }
    }

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut factory_ptr: *mut c_void = std::ptr::null_mut();
    let hr = unsafe {
        SHCreateItemFromParsingName(
            wide.as_ptr(),
            std::ptr::null_mut(),
            &IID_ISHELL_ITEM_IMAGE_FACTORY,
            &mut factory_ptr,
        )
    };
    if hr < 0 || factory_ptr.is_null() {
        return Err("Could not open shell item image factory.".to_owned());
    }
    let factory = ComObjectGuard(factory_ptr);

    let mut hbitmap: HBITMAP = std::ptr::null_mut();
    let get_image_hr = unsafe {
        let vtable = *(factory.0 as *const *const *const c_void);
        let get_image: extern "system" fn(*mut c_void, SIZE, i32, *mut HBITMAP) -> HRESULT =
            std::mem::transmute(*vtable.add(3));
        get_image(
            factory.0,
            SIZE { cx: 256, cy: 256 },
            SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK,
            &mut hbitmap,
        )
    };
    if get_image_hr < 0 || hbitmap.is_null() {
        return Err("Shell item image factory did not return an HBITMAP.".to_owned());
    }
    let bitmap_guard = BitmapGuard(hbitmap);

    let mut bmp: BITMAP = unsafe { std::mem::zeroed() };
    if unsafe {
        GetObjectW(
            bitmap_guard.0 as HGDIOBJ,
            std::mem::size_of::<BITMAP>() as i32,
            &mut bmp as *mut BITMAP as *mut c_void,
        )
    } == 0
    {
        return Err("Failed reading 256px bitmap dimensions.".to_owned());
    }

    let width = bmp.bmWidth.max(1);
    let height = bmp.bmHeight.abs().max(1);
    let dc = DcGuard(unsafe { GetDC(std::ptr::null_mut()) });
    if dc.0.is_null() {
        return Err("Could not acquire screen DC for 256px icon readout.".to_owned());
    }

    let mut bmi: BITMAPINFO = unsafe { std::mem::zeroed() };
    bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
    bmi.bmiHeader.biWidth = width;
    bmi.bmiHeader.biHeight = -height;
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;

    let pixel_bytes = (width as usize)
        .checked_mul(height as usize)
        .and_then(|v| v.checked_mul(4))
        .ok_or_else(|| "Icon dimensions exceed safe limits.".to_owned())?;
    let mut bgra = vec![0_u8; pixel_bytes];

    let lines = unsafe {
        GetDIBits(
            dc.0,
            bitmap_guard.0,
            0,
            height as u32,
            bgra.as_mut_ptr() as *mut c_void,
            &mut bmi,
            DIB_RGB_COLORS,
        )
    };
    if lines == 0 {
        return Err("Failed extracting 256px icon bits.".to_owned());
    }

    let rgba = bgra_dib_to_rgba(&bgra);
    if rgba.chunks_exact(4).all(|px| px[3] == 0) {
        return Err("256px icon bitmap was completely transparent.".to_owned());
    }
    let (final_w, final_h, final_rgba) =
        trim_corner_padded_icon(&rgba, width as u32, height as u32);
    encode_rgba_png(&final_rgba, final_w, final_h)
}

#[cfg(windows)]
fn extract_windows_shell_icon_png(path: &Path) -> Result<Vec<u8>, String> {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{RPC_E_CHANGED_MODE, S_FALSE, S_OK};
    use windows_sys::Win32::Graphics::Gdi::{
        BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, DeleteObject, GetDC,
        GetDIBits, GetObjectW, HBITMAP, HDC, HGDIOBJ, ReleaseDC,
    };
    use windows_sys::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
    };
    use windows_sys::Win32::UI::Shell::{SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SHGetFileInfoW};
    use windows_sys::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO};

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }
    struct IconGuard(HICON);
    impl Drop for IconGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let _ = DestroyIcon(self.0);
                }
            }
        }
    }
    struct BitmapGuard(HBITMAP);
    impl Drop for BitmapGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let _ = DeleteObject(self.0 as HGDIOBJ);
                }
            }
        }
    }
    struct DcGuard(HDC);
    impl Drop for DcGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let _ = ReleaseDC(std::ptr::null_mut(), self.0);
                }
            }
        }
    }

    let hr = unsafe {
        CoInitializeEx(
            std::ptr::null(),
            (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
        )
    };
    let needs_uninit = hr == S_OK || hr == S_FALSE;
    if !needs_uninit && hr != RPC_E_CHANGED_MODE {
        return Err("Failed initializing COM for Windows shell icon lookup.".to_owned());
    }
    let _com_guard = ComGuard(needs_uninit);

    if let Ok(high_res_png) = extract_shell_item_image_256(path) {
        return Ok(high_res_png);
    }

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut shfi: SHFILEINFOW = unsafe { std::mem::zeroed() };
    let res = unsafe {
        SHGetFileInfoW(
            wide.as_ptr(),
            0,
            &mut shfi,
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON | SHGFI_LARGEICON,
        )
    };
    if res == 0 || shfi.hIcon.is_null() {
        return Err("Windows did not return a shell icon for this item.".to_owned());
    }
    let icon_guard = IconGuard(shfi.hIcon);

    let mut icon_info: ICONINFO = unsafe { std::mem::zeroed() };
    if unsafe { GetIconInfo(icon_guard.0, &mut icon_info) } == 0 {
        return Err("Could not inspect Windows HICON bitmap info.".to_owned());
    }
    let color_guard = BitmapGuard(icon_info.hbmColor);
    let mask_guard = BitmapGuard(icon_info.hbmMask);

    let target_bm = if !color_guard.0.is_null() {
        color_guard.0
    } else if !mask_guard.0.is_null() {
        mask_guard.0
    } else {
        return Err("Shell icon has no color or mask bitmap.".to_owned());
    };

    let mut bmp: BITMAP = unsafe { std::mem::zeroed() };
    if unsafe {
        GetObjectW(
            target_bm as HGDIOBJ,
            std::mem::size_of::<BITMAP>() as i32,
            &mut bmp as *mut BITMAP as *mut c_void,
        )
    } == 0
    {
        return Err("Failed reading Windows icon bitmap dimensions.".to_owned());
    }

    let width = bmp.bmWidth.max(1);
    let raw_height = bmp.bmHeight.abs().max(1);
    let height = if color_guard.0.is_null() && raw_height >= 2 {
        raw_height / 2
    } else {
        raw_height
    };

    let dc = DcGuard(unsafe { GetDC(std::ptr::null_mut()) });
    if dc.0.is_null() {
        return Err("Could not acquire screen DC for icon readout.".to_owned());
    }

    let mut bmi: BITMAPINFO = unsafe { std::mem::zeroed() };
    bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
    bmi.bmiHeader.biWidth = width;
    bmi.bmiHeader.biHeight = -height;
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;

    let pixel_bytes = (width as usize)
        .checked_mul(height as usize)
        .and_then(|v| v.checked_mul(4))
        .ok_or_else(|| "Icon dimensions exceed safe limits.".to_owned())?;
    let mut color_bgra = vec![0_u8; pixel_bytes];

    if !color_guard.0.is_null() {
        let lines = unsafe {
            GetDIBits(
                dc.0,
                color_guard.0,
                0,
                height as u32,
                color_bgra.as_mut_ptr() as *mut c_void,
                &mut bmi,
                DIB_RGB_COLORS,
            )
        };
        if lines == 0 {
            return Err("Failed extracting icon pixel bits.".to_owned());
        }
    }

    let mut mask_bgra: Option<Vec<u8>> = None;
    let need_mask =
        color_guard.0.is_null() || color_bgra.chunks_exact(4).all(|px| px[3] == 0);
    if need_mask && !mask_guard.0.is_null() {
        let mut mask_buf = vec![0_u8; pixel_bytes];
        let mut mask_bmi = bmi;
        mask_bmi.bmiHeader.biHeight = -height;
        let lines = unsafe {
            GetDIBits(
                dc.0,
                mask_guard.0,
                0,
                height as u32,
                mask_buf.as_mut_ptr() as *mut c_void,
                &mut mask_bmi,
                DIB_RGB_COLORS,
            )
        };
        if lines > 0 {
            if color_guard.0.is_null() {
                // Monochrome icon: invert mask into foreground pixels.
                for (dst, m) in color_bgra.chunks_exact_mut(4).zip(mask_buf.chunks_exact(4)) {
                    let fg = if m[0] == 0 { 255 } else { 0 };
                    dst.copy_from_slice(&[fg, fg, fg, if m[0] == 0 { 255 } else { 0 }]);
                }
            }
            mask_bgra = Some(mask_buf);
        }
    }

    let rgba = bgra_to_rgba_with_mask(&color_bgra, mask_bgra.as_deref());
    encode_rgba_png(&rgba, width as u32, height as u32)
}

#[cfg(not(windows))]
fn extract_windows_shell_icon_png(_path: &Path) -> Result<Vec<u8>, String> {
    Err("Native shell icon extraction is currently supported on Windows only.".to_owned())
}

fn validate_icon_extension(ext: &str) -> Result<(), String> {
    if matches!(
        ext,
        "ico" | "png" | "svg" | "webp" | "jpg" | "jpeg" | "bmp" | "gif"
    ) {
        Ok(())
    } else {
        Err("Unsupported icon format. Use .ico, .png, .svg, .webp, .jpg, .bmp, or .gif.".to_owned())
    }
}

fn write_deduplicated_icon_file(
    app: &tauri::AppHandle,
    ext: &str,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    if bytes.is_empty() {
        return Err("Icon file is empty.".to_owned());
    }
    if bytes.len() > MAX_ICON_FILE_BYTES {
        return Err("Icon file exceeds the 4 MB limit.".to_owned());
    }
    validate_icon_extension(ext)?;

    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("Could not resolve Veyra app data directory: {err}"))?;
    let icons_dir = app_data.join("custom_icons");
    fs::create_dir_all(&icons_dir)
        .map_err(|err| format!("Could not prepare custom_icons folder: {err}"))?;

    let digest = blake3::hash(bytes).to_hex();
    let short_hash = &digest[..16];
    let target = icons_dir.join(format!("{short_hash}.{ext}"));
    if !target.exists() {
        fs::write(&target, bytes)
            .map_err(|err| format!("Could not write custom icon file: {err}"))?;
    }
    Ok(target)
}

fn read_icon_bytes_for_ui(path: &Path) -> Result<Vec<u8>, String> {
    let meta = fs::symlink_metadata(path)
        .map_err(|err| format!("Cannot inspect icon file {}: {err}", path.display()))?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("Icon source must be a regular local file.".to_owned());
    }
    if meta.len() > MAX_ICON_FILE_BYTES as u64 {
        return Err("Icon file exceeds the 4 MB limit.".to_owned());
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    validate_icon_extension(&ext)?;

    let raw = fs::read(path).map_err(|err| format!("Cannot read icon file: {err}"))?;
    if ext == "ico" {
        decode_ico_to_png(&raw)
    } else {
        Ok(raw)
    }
}

#[tauri::command]
pub async fn read_native_icon(path: String) -> Result<tauri::ipc::Response, String> {
    let trimmed = path.trim().to_owned();
    if trimmed.is_empty() {
        return Err("Icon lookup path cannot be empty.".to_owned());
    }
    let key = cache_key_for_path(Path::new(&trimmed));
    if let Ok(guard) = NATIVE_ICON_CACHE.lock() {
        if let Some(cached) = guard.get(&key) {
            return Ok(tauri::ipc::Response::new(cached.clone()));
        }
    }

    let png_bytes = tauri::async_runtime::spawn_blocking(move || {
        let p = PathBuf::from(&trimmed);
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if ext == "ico" {
            let meta = fs::symlink_metadata(&p)
                .map_err(|err| format!("Cannot read .ico file: {err}"))?;
            if meta.is_file() && meta.len() <= MAX_ICON_FILE_BYTES as u64 {
                if let Ok(raw) = fs::read(&p) {
                    if let Ok(png) = decode_ico_to_png(&raw) {
                        return Ok(png);
                    }
                }
            }
        }
        extract_windows_shell_icon_png(&p)
    })
    .await
    .map_err(|err| format!("Native icon task failed: {err}"))??;

    if let Ok(mut guard) = NATIVE_ICON_CACHE.lock() {
        if guard.len() >= MAX_CACHED_NATIVE_ICONS {
            guard.clear();
        }
        guard.insert(key, png_bytes.clone());
    }

    Ok(tauri::ipc::Response::new(png_bytes))
}

#[tauri::command]
pub async fn read_custom_icon_file(path: String) -> Result<tauri::ipc::Response, String> {
    let trimmed = path.trim().to_owned();
    if trimmed.is_empty() {
        return Err("Custom icon path cannot be empty.".to_owned());
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || read_icon_bytes_for_ui(Path::new(&trimmed)))
        .await
        .map_err(|err| format!("Custom icon read failed: {err}"))??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn save_custom_icon_bytes(
    app: tauri::AppHandle,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let ext = Path::new(&file_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let stored = write_deduplicated_icon_file(&app, &ext, &bytes)?;
    Ok(stored.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn import_custom_icon(
    app: tauri::AppHandle,
    source_path: String,
) -> Result<String, String> {
    let p = PathBuf::from(source_path.trim());
    let meta = fs::symlink_metadata(&p)
        .map_err(|err| format!("Cannot inspect icon file {}: {err}", p.display()))?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("Icon source must be a regular local file (symlinks refused).".to_owned());
    }
    if meta.len() > MAX_ICON_FILE_BYTES as u64 {
        return Err("Icon file exceeds the 4 MB limit.".to_owned());
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    validate_icon_extension(&ext)?;

    let bytes = fs::read(&p).map_err(|err| format!("Cannot read icon file: {err}"))?;
    let stored = write_deduplicated_icon_file(&app, &ext, &bytes)?;
    Ok(stored.to_string_lossy().into_owned())
}

pub(crate) fn list_icon_pack_folder_at(folder_path: &Path) -> Result<Vec<IconPackEntry>, String> {
    let meta = fs::symlink_metadata(folder_path)
        .map_err(|err| format!("Cannot inspect icon pack folder {}: {err}", folder_path.display()))?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err("Icon pack path must be a real local directory.".to_owned());
    }

    let mut stack: Vec<(PathBuf, usize, String)> =
        vec![(folder_path.to_path_buf(), 0, "General".to_owned())];
    let mut results = Vec::new();

    while let Some((dir, depth, category)) = stack.pop() {
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        for entry_res in rd {
            if results.len() >= MAX_PACK_ENTRIES {
                break;
            }
            let Ok(entry) = entry_res else {
                continue;
            };
            let child_path = entry.path();
            let Ok(child_meta) = fs::symlink_metadata(&child_path) else {
                continue;
            };
            if child_meta.file_type().is_symlink() {
                continue;
            }
            if child_meta.is_dir() {
                if depth < MAX_PACK_DEPTH {
                    let next_cat = if depth == 0 {
                        child_path
                            .file_name()
                            .map(|n| n.to_string_lossy().into_owned())
                            .unwrap_or_else(|| category.clone())
                    } else {
                        category.clone()
                    };
                    stack.push((child_path, depth + 1, next_cat));
                }
            } else if child_meta.is_file() && child_meta.len() <= MAX_ICON_FILE_BYTES as u64 {
                let ext = child_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                if matches!(ext.as_str(), "ico" | "png" | "svg" | "webp") {
                    let name = child_path
                        .file_stem()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_else(|| child_path.to_string_lossy().into_owned());
                    results.push(IconPackEntry {
                        name,
                        path: child_path.to_string_lossy().into_owned(),
                        category: category.clone(),
                        ext,
                    });
                }
            }
        }
    }

    results.sort_by(|a, b| {
        a.category
            .to_ascii_lowercase()
            .cmp(&b.category.to_ascii_lowercase())
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });
    Ok(results)
}

#[tauri::command]
pub async fn list_icon_pack_folder(folder_path: String) -> Result<Vec<IconPackEntry>, String> {
    let trimmed = folder_path.trim().to_owned();
    if trimmed.is_empty() {
        return Err("Enter an icon pack folder path.".to_owned());
    }
    tauri::async_runtime::spawn_blocking(move || list_icon_pack_folder_at(Path::new(&trimmed)))
        .await
        .map_err(|err| format!("Icon pack scan failed: {err}"))?
}

#[cfg(windows)]
fn set_windows_attrs(path: &Path, attrs: u32) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::SetFileAttributesW;

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    if unsafe { SetFileAttributesW(wide.as_ptr(), attrs) } == 0 {
        return Err(format!("Could not update attributes for {}", path.display()));
    }
    Ok(())
}

#[cfg(windows)]
fn get_windows_attrs(path: &Path) -> Option<u32> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{GetFileAttributesW, INVALID_FILE_ATTRIBUTES};

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let attrs = unsafe { GetFileAttributesW(wide.as_ptr()) };
    if attrs == INVALID_FILE_ATTRIBUTES {
        None
    } else {
        Some(attrs)
    }
}

#[cfg(windows)]
fn notify_shell_item_updated(path: &Path) {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{SHCNE_UPDATEITEM, SHCNF_PATHW, SHChangeNotify};

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        SHChangeNotify(
            SHCNE_UPDATEITEM as i32,
            SHCNF_PATHW,
            wide.as_ptr() as *const c_void,
            std::ptr::null(),
        );
    }
}

#[tauri::command]
pub async fn apply_windows_folder_icon(
    app: tauri::AppHandle,
    folder_path: String,
    icon_path: Option<String>,
    png_bytes: Option<Vec<u8>>,
) -> Result<String, String> {
    #[cfg(not(windows))]
    {
        let _ = (app, folder_path, icon_path, png_bytes);
        Err("Windows Explorer folder icons (desktop.ini) are supported on Windows only.".to_owned())
    }

    #[cfg(windows)]
    {
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_READONLY,
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SYSTEM,
        };
        use std::os::windows::fs::MetadataExt;

        let folder = PathBuf::from(folder_path.trim());
        let folder_meta = fs::symlink_metadata(&folder)
            .map_err(|err| format!("Cannot inspect target folder {}: {err}", folder.display()))?;
        if !folder_meta.is_dir()
            || folder_meta.file_type().is_symlink()
            || (folder_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
        {
            return Err("Folder icon sync requires a real local folder (not a symlink or junction).".to_owned());
        }

        let ico_path = if let Some(raw_png) = png_bytes {
            let ico_bytes = encode_png_to_ico(&raw_png)?;
            write_deduplicated_icon_file(&app, "ico", &ico_bytes)?
        } else if let Some(ref src) = icon_path {
            let p = PathBuf::from(src.trim());
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or_default()
                .to_ascii_lowercase();
            let raw = fs::read(&p).map_err(|err| format!("Cannot read icon file: {err}"))?;
            if ext == "ico" {
                write_deduplicated_icon_file(&app, "ico", &raw)?
            } else if ext == "png" {
                let ico_bytes = encode_png_to_ico(&raw)?;
                write_deduplicated_icon_file(&app, "ico", &ico_bytes)?
            } else {
                return Err("Windows Explorer desktop.ini requires an .ico or .png icon source.".to_owned());
            }
        } else {
            return Err("Provide an .ico/.png file or rendered preset PNG to apply in Windows Explorer.".to_owned());
        };

        let ico_str = ico_path.to_string_lossy().into_owned();
        let ini_path = folder.join("desktop.ini");
        if ini_path.exists() {
            let _ = set_windows_attrs(&ini_path, FILE_ATTRIBUTE_NORMAL);
        }
        let existing = fs::read_to_string(&ini_path).unwrap_or_default();
        let updated = upsert_desktop_ini_icon(&existing, &ico_str);
        fs::write(&ini_path, updated.as_bytes())
            .map_err(|err| format!("Could not write desktop.ini: {err}"))?;
        set_windows_attrs(&ini_path, FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM)?;

        let current_folder_attrs = get_windows_attrs(&folder).unwrap_or(0);
        set_windows_attrs(&folder, current_folder_attrs | FILE_ATTRIBUTE_READONLY)?;
        invalidate_native_icon_cache(&folder);
        notify_shell_item_updated(&folder);

        Ok(ico_str)
    }
}

#[tauri::command]
pub async fn clear_windows_folder_icon(folder_path: String) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = folder_path;
        Err("Windows Explorer folder icons (desktop.ini) are supported on Windows only.".to_owned())
    }

    #[cfg(windows)]
    {
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_READONLY,
            FILE_ATTRIBUTE_SYSTEM,
        };

        let folder = PathBuf::from(folder_path.trim());
        let ini_path = folder.join("desktop.ini");
        if ini_path.is_file() {
            let _ = set_windows_attrs(&ini_path, FILE_ATTRIBUTE_NORMAL);
            let existing = fs::read_to_string(&ini_path).unwrap_or_default();
            match remove_desktop_ini_icon(&existing) {
                Some(remaining) => {
                    fs::write(&ini_path, remaining.as_bytes())
                        .map_err(|err| format!("Could not update desktop.ini: {err}"))?;
                    let _ = set_windows_attrs(
                        &ini_path,
                        FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM,
                    );
                }
                None => {
                    let _ = fs::remove_file(&ini_path);
                    if let Some(attrs) = get_windows_attrs(&folder) {
                        let _ = set_windows_attrs(&folder, attrs & !FILE_ATTRIBUTE_READONLY);
                    }
                }
            }
        }
        invalidate_native_icon_cache(&folder);
        notify_shell_item_updated(&folder);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let unique = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("clock")
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "veyra-icons-test-{label}-{}-{unique}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn bgra_to_rgba_preserves_alpha_and_applies_mask_when_zero() {
        let with_alpha = [10, 20, 30, 200, 40, 50, 60, 0];
        assert_eq!(
            bgra_to_rgba_with_mask(&with_alpha, None),
            vec![30, 20, 10, 200, 60, 50, 40, 0]
        );

        let no_alpha = [10, 20, 30, 0, 40, 50, 60, 0];
        let mask = [0, 0, 0, 0, 255, 255, 255, 0];
        assert_eq!(
            bgra_to_rgba_with_mask(&no_alpha, Some(&mask)),
            vec![30, 20, 10, 255, 60, 50, 40, 0]
        );
    }

    #[test]
    fn png_to_ico_and_ico_to_png_roundtrip_succeeds() {
        let rgba = vec![139_u8, 92, 246, 255].repeat(16 * 16);
        let png_bytes = encode_rgba_png(&rgba, 16, 16).expect("encode png");
        let ico_bytes = encode_png_to_ico(&png_bytes).expect("encode ico");
        let decoded_png = decode_ico_to_png(&ico_bytes).expect("decode ico");
        assert!(decoded_png.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]));
    }

    #[test]
    fn desktop_ini_upsert_and_remove_preserves_unrelated_sections() {
        let existing = "[ViewState]\r\nMode=4\r\n[.ShellClassInfo]\r\nLocalizedResourceName=MyStuff\r\nIconResource=C:\\old.ico,0\r\n";
        let updated = upsert_desktop_ini_icon(existing, "C:\\icons\\new.ico");
        assert!(updated.contains("[ViewState]\r\nMode=4"));
        assert!(updated.contains("LocalizedResourceName=MyStuff"));
        assert!(updated.contains("IconResource=C:\\icons\\new.ico,0"));
        assert!(!updated.contains("old.ico"));

        let stripped = remove_desktop_ini_icon(&updated).expect("unrelated sections preserved");
        assert!(stripped.contains("[ViewState]"));
        assert!(stripped.contains("LocalizedResourceName=MyStuff"));
        assert!(!stripped.contains("IconResource="));

        let icon_only = upsert_desktop_ini_icon("", "C:\\icons\\only.ico");
        assert_eq!(remove_desktop_ini_icon(&icon_only), None);
    }

    #[test]
    fn list_icon_pack_folder_discovers_nested_icons_safely() {
        let root = TempDirGuard::new("pack");
        let dev_dir = root.0.join("Dev");
        fs::create_dir_all(&dev_dir).expect("create Dev dir");
        fs::write(root.0.join("folder.svg"), b"<svg/>").expect("write svg");
        fs::write(dev_dir.join("rust.png"), b"png").expect("write png");
        fs::write(dev_dir.join("notes.txt"), b"ignore").expect("write txt");

        let entries = list_icon_pack_folder_at(&root.0).expect("list pack");
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].category, "Dev");
        assert_eq!(entries[0].name, "rust");
        assert_eq!(entries[1].category, "General");
        assert_eq!(entries[1].name, "folder");
    }

    #[test]
    fn bgra_dib_to_rgba_unpremultiplies_and_preserves_straight_alpha() {
        // Premultiplied 50%-transparent red: B=0, G=0, R=64, A=128 -> R≈128
        let premul = [0_u8, 0, 64, 128, 0, 0, 0, 0];
        let decoded = bgra_dib_to_rgba(&premul);
        assert_eq!(decoded[0], 128);
        assert_eq!(decoded[1], 0);
        assert_eq!(decoded[2], 0);
        assert_eq!(decoded[3], 128);
        assert_eq!(&decoded[4..8], &[0, 0, 0, 0]);

        // Straight alpha when RGB > A: B=200, G=100, R=50, A=40 -> preserved directly
        let straight = [200_u8, 100, 50, 40];
        assert_eq!(bgra_dib_to_rgba(&straight), vec![50, 100, 200, 40]);
    }

    #[test]
    fn trim_corner_padded_icon_crops_small_top_left_legacy_icons() {
        // 100x100 canvas with a 20x20 opaque icon at (0..20, 0..20)
        let width = 100_u32;
        let height = 100_u32;
        let mut rgba = vec![0_u8; (width * height * 4) as usize];
        for y in 2..22 {
            for x in 2..22 {
                let idx = ((y * width + x) * 4) as usize;
                rgba[idx..idx + 4].copy_from_slice(&[139, 92, 246, 255]);
            }
        }
        let (out_w, out_h, cropped) = trim_corner_padded_icon(&rgba, width, height);
        assert_eq!(out_w, out_h);
        assert!(out_w < 30 && out_w >= 20);
        assert_eq!(cropped.len(), (out_w * out_h * 4) as usize);
    }

    #[cfg(windows)]
    #[test]
    fn extracts_high_res_icon_for_windows_explorer_exe() {
        let png_bytes =
            extract_windows_shell_icon_png(Path::new(r"C:\Windows\explorer.exe"))
                .expect("extract explorer.exe icon");
        let decoder = png::Decoder::new(Cursor::new(png_bytes));
        let reader = decoder.read_info().expect("read png header");
        let info = reader.info();
        assert!(info.width >= 128 && info.height >= 128);
    }
}
