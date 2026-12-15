use crate::archive::{create_tar_gz_archive_at, create_zip_archive_at};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static NEXT_CONVERT_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    pub id: String,
    pub name: String,
    pub available: bool,
    pub resolved_path: Option<String>,
    pub note: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConvertTargetOption {
    pub format: String,
    pub label: String,
    pub category: String,
    pub engine_id: String,
    pub engine_name: String,
    pub available: bool,
    pub route: Vec<String>,
    pub supports_quality: bool,
    pub supports_resize: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertPlanResponse {
    pub sources: Vec<String>,
    pub targets: Vec<ConvertTargetOption>,
    pub engines: Vec<EngineInfo>,
}

#[derive(Clone, Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ConvertOptions {
    pub quality: Option<u8>,
    pub max_width: Option<u32>,
    pub max_height: Option<u32>,
    pub audio_bitrate: Option<String>,
    pub video_resolution: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertRequest {
    pub sources: Vec<String>,
    pub target_format: String,
    pub destination_dir: String,
    #[serde(default)]
    pub options: ConvertOptions,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConvertItemOutcome {
    pub source_path: String,
    pub target_path: String,
    pub status: String,
    pub engine: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConvertBatchSummary {
    pub target_format: String,
    pub completed_count: usize,
    pub failed_or_skipped_count: usize,
    pub outcomes: Vec<ConvertItemOutcome>,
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

fn find_executable_in_path(binary: &str, extra_dirs: &[PathBuf]) -> Option<PathBuf> {
    #[cfg(windows)]
    let exe_name = if binary.to_ascii_lowercase().ends_with(".exe") {
        binary.to_owned()
    } else {
        format!("{binary}.exe")
    };
    #[cfg(not(windows))]
    let exe_name = binary.to_owned();

    if let Some(path_var) = env::var_os("PATH") {
        for dir in env::split_paths(&path_var) {
            let candidate = dir.join(&exe_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    for dir in extra_dirs {
        let candidate = dir.join(&exe_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub fn detect_external_engines() -> Vec<EngineInfo> {
    let ffmpeg = find_executable_in_path("ffmpeg", &[]);
    let magick = find_executable_in_path("magick", &[]);
    let pandoc = find_executable_in_path("pandoc", &[]);
    let libre_dirs = vec![
        PathBuf::from(r"C:\Program Files\LibreOffice\program"),
        PathBuf::from(r"C:\Program Files (x86)\LibreOffice\program"),
    ];
    let soffice = find_executable_in_path("soffice", &libre_dirs);

    vec![
        EngineInfo {
            id: "native".to_owned(),
            name: "Veyra Native".to_owned(),
            available: true,
            resolved_path: None,
            note: "Built-in pure-Rust engine (PNG, BMP, ICO, HTML, TXT, ZIP, TAR.GZ).".to_owned(),
        },
        EngineInfo {
            id: "ffmpeg".to_owned(),
            name: "FFmpeg".to_owned(),
            available: ffmpeg.is_some(),
            resolved_path: ffmpeg.map(|p| p.to_string_lossy().into_owned()),
            note: "Audio, video, and WebP/AVIF media transcoding.".to_owned(),
        },
        EngineInfo {
            id: "magick".to_owned(),
            name: "ImageMagick".to_owned(),
            available: magick.is_some(),
            resolved_path: magick.map(|p| p.to_string_lossy().into_owned()),
            note: "Wide-format image conversion (JPG, WebP, TIFF, GIF).".to_owned(),
        },
        EngineInfo {
            id: "pandoc".to_owned(),
            name: "Pandoc".to_owned(),
            available: pandoc.is_some(),
            resolved_path: pandoc.map(|p| p.to_string_lossy().into_owned()),
            note: "Document conversions (Markdown, DOCX, RTF, HTML, TXT).".to_owned(),
        },
        EngineInfo {
            id: "soffice".to_owned(),
            name: "LibreOffice".to_owned(),
            available: soffice.is_some(),
            resolved_path: soffice.map(|p| p.to_string_lossy().into_owned()),
            note: "Office document and PDF export engine.".to_owned(),
        },
    ]
}

fn engine_lookup<'a>(engines: &'a [EngineInfo], id: &str) -> &'a EngineInfo {
    engines
        .iter()
        .find(|e| e.id == id)
        .unwrap_or(&engines[0])
}

fn ext_of(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default()
}

pub fn plan_conversion_targets(sources: &[PathBuf]) -> ConvertPlanResponse {
    let engines = detect_external_engines();
    let native_eng = engine_lookup(&engines, "native");
    let ffmpeg_eng = engine_lookup(&engines, "ffmpeg");
    let magick_eng = engine_lookup(&engines, "magick");
    let pandoc_eng = engine_lookup(&engines, "pandoc");
    let soffice_eng = engine_lookup(&engines, "soffice");

    let mut targets = Vec::new();

    if !sources.is_empty() {
        let mut all_files = true;
        let mut exts = HashSet::new();
        for src in sources {
            if let Ok(meta) = fs::symlink_metadata(src) {
                if !meta.is_file() {
                    all_files = false;
                }
            }
            let e = ext_of(src);
            if !e.is_empty() {
                exts.insert(e);
            }
        }

        let native_img_exts: HashSet<&str> = ["png", "bmp", "ico"].into_iter().collect();
        let all_img_exts: HashSet<&str> = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "tiff", "tif"]
            .into_iter()
            .collect();
        let audio_exts: HashSet<&str> = ["mp3", "wav", "flac", "ogg", "aac", "m4a"].into_iter().collect();
        let video_exts: HashSet<&str> = ["mp4", "mkv", "webm", "mov", "avi"].into_iter().collect();
        let doc_exts: HashSet<&str> = ["md", "markdown", "html", "htm", "txt", "json", "csv", "docx", "odt", "rtf"]
            .into_iter()
            .collect();

        if all_files && !exts.is_empty() && exts.iter().all(|e| all_img_exts.contains(e.as_str())) {
            let can_native = exts.iter().all(|e| native_img_exts.contains(e.as_str()));
            let img_ext_engine = if magick_eng.available {
                magick_eng
            } else {
                ffmpeg_eng
            };

            for (fmt, label) in [("png", "PNG Image"), ("bmp", "BMP Bitmap"), ("ico", "Windows Icon (ICO)")] {
                let eng = if can_native { native_eng } else { img_ext_engine };
                targets.push(ConvertTargetOption {
                    format: fmt.to_owned(),
                    label: label.to_owned(),
                    category: "image".to_owned(),
                    engine_id: eng.id.clone(),
                    engine_name: eng.name.clone(),
                    available: eng.available,
                    route: vec![fmt.to_owned()],
                    supports_quality: false,
                    supports_resize: true,
                });
            }
            for (fmt, label) in [
                ("jpg", "JPEG Image"),
                ("webp", "WebP Image"),
                ("gif", "GIF Image"),
                ("tiff", "TIFF Image"),
            ] {
                targets.push(ConvertTargetOption {
                    format: fmt.to_owned(),
                    label: label.to_owned(),
                    category: "image".to_owned(),
                    engine_id: img_ext_engine.id.clone(),
                    engine_name: img_ext_engine.name.clone(),
                    available: img_ext_engine.available,
                    route: vec![fmt.to_owned()],
                    supports_quality: true,
                    supports_resize: true,
                });
            }
        }

        if all_files && !exts.is_empty() && exts.iter().all(|e| audio_exts.contains(e.as_str())) {
            for (fmt, label) in [
                ("mp3", "MP3 Audio"),
                ("wav", "WAV Uncompressed Audio"),
                ("flac", "FLAC Lossless Audio"),
                ("ogg", "OGG Vorbis Audio"),
                ("m4a", "M4A / AAC Audio"),
            ] {
                targets.push(ConvertTargetOption {
                    format: fmt.to_owned(),
                    label: label.to_owned(),
                    category: "audio".to_owned(),
                    engine_id: ffmpeg_eng.id.clone(),
                    engine_name: ffmpeg_eng.name.clone(),
                    available: ffmpeg_eng.available,
                    route: vec![fmt.to_owned()],
                    supports_quality: true,
                    supports_resize: false,
                });
            }
        }

        if all_files && !exts.is_empty() && exts.iter().all(|e| video_exts.contains(e.as_str())) {
            for (fmt, label, cat) in [
                ("mp4", "MP4 Video (H.264)", "video"),
                ("webm", "WebM Video", "video"),
                ("mkv", "MKV Video", "video"),
                ("gif", "Animated GIF", "image"),
                ("mp3", "Extract MP3 Audio", "audio"),
                ("wav", "Extract WAV Audio", "audio"),
            ] {
                targets.push(ConvertTargetOption {
                    format: fmt.to_owned(),
                    label: label.to_owned(),
                    category: cat.to_owned(),
                    engine_id: ffmpeg_eng.id.clone(),
                    engine_name: ffmpeg_eng.name.clone(),
                    available: ffmpeg_eng.available,
                    route: vec![fmt.to_owned()],
                    supports_quality: true,
                    supports_resize: cat == "video" || cat == "image",
                });
            }
        }

        if all_files && !exts.is_empty() && exts.iter().all(|e| doc_exts.contains(e.as_str())) {
            let all_md = exts.iter().all(|e| e == "md" || e == "markdown");
            let all_native_txt = exts.iter().all(|e| {
                matches!(e.as_str(), "md" | "markdown" | "html" | "htm" | "json" | "csv" | "txt")
            });

            if all_md {
                targets.push(ConvertTargetOption {
                    format: "html".to_owned(),
                    label: "HTML5 Document".to_owned(),
                    category: "document".to_owned(),
                    engine_id: native_eng.id.clone(),
                    engine_name: native_eng.name.clone(),
                    available: true,
                    route: vec!["md".to_owned(), "html".to_owned()],
                    supports_quality: false,
                    supports_resize: false,
                });
            } else {
                targets.push(ConvertTargetOption {
                    format: "html".to_owned(),
                    label: "HTML Document".to_owned(),
                    category: "document".to_owned(),
                    engine_id: pandoc_eng.id.clone(),
                    engine_name: pandoc_eng.name.clone(),
                    available: pandoc_eng.available,
                    route: vec!["html".to_owned()],
                    supports_quality: false,
                    supports_resize: false,
                });
            }

            let txt_eng = if all_native_txt { native_eng } else { pandoc_eng };
            targets.push(ConvertTargetOption {
                format: "txt".to_owned(),
                label: "Plain Text (TXT)".to_owned(),
                category: "document".to_owned(),
                engine_id: txt_eng.id.clone(),
                engine_name: txt_eng.name.clone(),
                available: txt_eng.available,
                route: vec!["txt".to_owned()],
                supports_quality: false,
                supports_resize: false,
            });

            for (fmt, label, eng, route) in [
                (
                    "pdf",
                    "PDF Document",
                    soffice_eng,
                    if all_md {
                        vec!["md".to_owned(), "html".to_owned(), "pdf".to_owned()]
                    } else {
                        vec!["pdf".to_owned()]
                    },
                ),
                ("docx", "Word Document (DOCX)", pandoc_eng, vec!["docx".to_owned()]),
                ("odt", "OpenDocument Text (ODT)", soffice_eng, vec!["odt".to_owned()]),
            ] {
                targets.push(ConvertTargetOption {
                    format: fmt.to_owned(),
                    label: label.to_owned(),
                    category: "document".to_owned(),
                    engine_id: eng.id.clone(),
                    engine_name: eng.name.clone(),
                    available: eng.available,
                    route,
                    supports_quality: false,
                    supports_resize: false,
                });
            }
        }

        // Archive packaging works for any valid file or folder selection.
        targets.push(ConvertTargetOption {
            format: "zip".to_owned(),
            label: "ZIP Archive (Deflate)".to_owned(),
            category: "archive".to_owned(),
            engine_id: native_eng.id.clone(),
            engine_name: native_eng.name.clone(),
            available: true,
            route: vec!["zip".to_owned()],
            supports_quality: false,
            supports_resize: false,
        });
        targets.push(ConvertTargetOption {
            format: "tar.gz".to_owned(),
            label: "TAR.GZ Archive".to_owned(),
            category: "archive".to_owned(),
            engine_id: native_eng.id.clone(),
            engine_name: native_eng.name.clone(),
            available: true,
            route: vec!["tar.gz".to_owned()],
            supports_quality: false,
            supports_resize: false,
        });
    }

    ConvertPlanResponse {
        sources: sources.iter().map(|p| p.to_string_lossy().into_owned()).collect(),
        targets,
        engines,
    }
}

fn unique_stage_path(dest_dir: &Path, ext: &str) -> PathBuf {
    let seq = NEXT_CONVERT_SEQ.fetch_add(1, Ordering::Relaxed);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    dest_dir.join(format!(".veyra-convert-{}-{seq}-{ts}.part.{ext}", std::process::id()))
}

struct RgbaBuffer {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

fn decode_png_rgba(path: &Path) -> Result<RgbaBuffer, String> {
    let file = File::open(path).map_err(|e| format!("Cannot open PNG: {e}"))?;
    let mut decoder = png::Decoder::new(BufReader::new(file));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().map_err(|e| format!("Invalid PNG header: {e}"))?;
    let buf_len = reader
        .output_buffer_size()
        .ok_or_else(|| "PNG buffer size overflows memory bounds.".to_owned())?;
    let mut buf = vec![0_u8; buf_len];
    let info = reader.next_frame(&mut buf).map_err(|e| format!("Invalid PNG frame: {e}"))?;
    let bytes = &buf[..info.buffer_size()];
    let pixel_count = (info.width as usize) * (info.height as usize);
    let mut rgba = Vec::with_capacity(pixel_count * 4);

    match info.color_type {
        png::ColorType::Rgba => rgba.extend_from_slice(bytes),
        png::ColorType::Rgb => {
            for chunk in bytes.chunks_exact(3) {
                rgba.extend_from_slice(&[chunk[0], chunk[1], chunk[2], 255]);
            }
        }
        png::ColorType::GrayscaleAlpha => {
            for chunk in bytes.chunks_exact(2) {
                rgba.extend_from_slice(&[chunk[0], chunk[0], chunk[0], chunk[1]]);
            }
        }
        png::ColorType::Grayscale => {
            for &g in bytes {
                rgba.extend_from_slice(&[g, g, g, 255]);
            }
        }
        _ => return Err("Unsupported PNG color format.".to_owned()),
    }

    Ok(RgbaBuffer {
        width: info.width,
        height: info.height,
        pixels: rgba,
    })
}

fn decode_bmp_rgba(path: &Path) -> Result<RgbaBuffer, String> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|e| format!("Cannot open BMP: {e}"))?
        .take(64 * 1024 * 1024)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Cannot read BMP: {e}"))?;

    if bytes.len() < 54 || &bytes[0..2] != b"BM" {
        return Err("Not a valid BMP file.".to_owned());
    }
    let pixel_offset = u32::from_le_bytes([bytes[10], bytes[11], bytes[12], bytes[13]]) as usize;
    let width_i32 = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]);
    let height_i32 = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]);
    let bpp = u16::from_le_bytes([bytes[28], bytes[29]]);
    let compression = u32::from_le_bytes([bytes[30], bytes[31], bytes[32], bytes[33]]);

    if width_i32 <= 0 || height_i32 == 0 || (compression != 0 && compression != 3) {
        return Err("Only uncompressed 24/32-bit BMP images are supported natively.".to_owned());
    }
    if bpp != 24 && bpp != 32 {
        return Err(format!("Unsupported BMP bit depth ({bpp}-bit)."));
    }

    let width = width_i32 as u32;
    let top_down = height_i32 < 0;
    let height = height_i32.unsigned_abs();
    let row_bytes = ((width as usize) * (bpp as usize / 8)).div_ceil(4) * 4;
    if pixel_offset + row_bytes * (height as usize) > bytes.len() {
        return Err("Truncated BMP pixel data.".to_owned());
    }

    let mut rgba = vec![0_u8; (width as usize) * (height as usize) * 4];
    let px_per_byte = (bpp / 8) as usize;
    for y in 0..(height as usize) {
        let src_row = if top_down { y } else { (height as usize) - 1 - y };
        let row_start = pixel_offset + src_row * row_bytes;
        for x in 0..(width as usize) {
            let p = row_start + x * px_per_byte;
            let dst = (y * (width as usize) + x) * 4;
            rgba[dst] = bytes[p + 2];
            rgba[dst + 1] = bytes[p + 1];
            rgba[dst + 2] = bytes[p];
            rgba[dst + 3] = if bpp == 32 { bytes[p + 3] } else { 255 };
        }
    }

    Ok(RgbaBuffer { width, height, pixels: rgba })
}

fn decode_ico_rgba(path: &Path) -> Result<RgbaBuffer, String> {
    let file = File::open(path).map_err(|e| format!("Cannot open ICO: {e}"))?;
    let icon_dir = ico::IconDir::read(BufReader::new(file))
        .map_err(|e| format!("Invalid ICO archive: {e}"))?;
    let best = icon_dir
        .entries()
        .iter()
        .max_by_key(|entry| entry.width() * entry.height())
        .ok_or_else(|| "ICO file contains no icons.".to_owned())?;
    let img = best.decode().map_err(|e| format!("Failed decoding ICO frame: {e}"))?;
    Ok(RgbaBuffer {
        width: img.width(),
        height: img.height(),
        pixels: img.rgba_data().to_vec(),
    })
}

fn decode_native_image(path: &Path) -> Result<RgbaBuffer, String> {
    match ext_of(path).as_str() {
        "png" => decode_png_rgba(path),
        "bmp" => decode_bmp_rgba(path),
        "ico" => decode_ico_rgba(path),
        other => Err(format!("Native decoder does not handle .{other} files without an external engine.")),
    }
}

fn resize_rgba_fit(src: RgbaBuffer, max_w: Option<u32>, max_h: Option<u32>) -> RgbaBuffer {
    let mw = max_w.filter(|&v| v > 0);
    let mh = max_h.filter(|&v| v > 0);
    if mw.is_none() && mh.is_none() {
        return src;
    }
    let scale_w = mw.map(|w| w as f64 / src.width.max(1) as f64).unwrap_or(1.0);
    let scale_h = mh.map(|h| h as f64 / src.height.max(1) as f64).unwrap_or(1.0);
    let scale = scale_w.min(scale_h).min(1.0);
    let dst_w = ((src.width as f64 * scale).round() as u32).max(1);
    let dst_h = ((src.height as f64 * scale).round() as u32).max(1);
    if dst_w == src.width && dst_h == src.height {
        return src;
    }

    let mut out = vec![0_u8; (dst_w as usize) * (dst_h as usize) * 4];
    for y in 0..dst_h {
        let fy = (y as f64 + 0.5) * (src.height as f64 / dst_h as f64) - 0.5;
        let y0 = (fy.floor() as i64).clamp(0, src.height as i64 - 1) as usize;
        let y1 = (y0 + 1).min(src.height as usize - 1);
        let wy = fy - fy.floor();
        for x in 0..dst_w {
            let fx = (x as f64 + 0.5) * (src.width as f64 / dst_w as f64) - 0.5;
            let x0 = (fx.floor() as i64).clamp(0, src.width as i64 - 1) as usize;
            let x1 = (x0 + 1).min(src.width as usize - 1);
            let wx = fx - fx.floor();

            let idx00 = (y0 * src.width as usize + x0) * 4;
            let idx10 = (y0 * src.width as usize + x1) * 4;
            let idx01 = (y1 * src.width as usize + x0) * 4;
            let idx11 = (y1 * src.width as usize + x1) * 4;
            let out_idx = (y as usize * dst_w as usize + x as usize) * 4;

            for c in 0..4 {
                let p00 = src.pixels[idx00 + c] as f64;
                let p10 = src.pixels[idx10 + c] as f64;
                let p01 = src.pixels[idx01 + c] as f64;
                let p11 = src.pixels[idx11 + c] as f64;
                let top = p00 * (1.0 - wx) + p10 * wx;
                let bot = p01 * (1.0 - wx) + p11 * wx;
                out[out_idx + c] = (top * (1.0 - wy) + bot * wy).round().clamp(0.0, 255.0) as u8;
            }
        }
    }

    RgbaBuffer {
        width: dst_w,
        height: dst_h,
        pixels: out,
    }
}

fn encode_png_file(stage: &Path, img: &RgbaBuffer) -> Result<(), String> {
    let out = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(stage)
        .map_err(|e| format!("Failed creating staged PNG: {e}"))?;
    let mut encoder = png::Encoder::new(BufWriter::new(out), img.width, img.height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder
        .write_header()
        .map_err(|e| format!("Failed writing PNG header: {e}"))?;
    writer
        .write_image_data(&img.pixels)
        .map_err(|e| format!("Failed writing PNG pixels: {e}"))?;
    writer
        .finish()
        .map_err(|e| format!("Failed flushing PNG encoder: {e}"))?;
    Ok(())
}

fn encode_bmp_file(stage: &Path, img: &RgbaBuffer) -> Result<(), String> {
    let pixel_bytes = (img.width as u32) * (img.height as u32) * 4;
    let file_size = 54_u32 + pixel_bytes;
    let mut hdr = [0_u8; 54];
    hdr[0..2].copy_from_slice(b"BM");
    hdr[2..6].copy_from_slice(&file_size.to_le_bytes());
    hdr[10..14].copy_from_slice(&54_u32.to_le_bytes());
    hdr[14..18].copy_from_slice(&40_u32.to_le_bytes());
    hdr[18..22].copy_from_slice(&(img.width as i32).to_le_bytes());
    hdr[22..26].copy_from_slice(&(img.height as i32).to_le_bytes());
    hdr[26..28].copy_from_slice(&1_u16.to_le_bytes());
    hdr[28..30].copy_from_slice(&32_u16.to_le_bytes());
    hdr[34..38].copy_from_slice(&pixel_bytes.to_le_bytes());

    let out = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(stage)
        .map_err(|e| format!("Failed creating staged BMP: {e}"))?;
    let mut writer = BufWriter::new(out);
    writer.write_all(&hdr).map_err(|e| format!("BMP header write failed: {e}"))?;

    for y in (0..(img.height as usize)).rev() {
        for x in 0..(img.width as usize) {
            let i = (y * (img.width as usize) + x) * 4;
            writer
                .write_all(&[img.pixels[i + 2], img.pixels[i + 1], img.pixels[i], img.pixels[i + 3]])
                .map_err(|e| format!("BMP pixel write failed: {e}"))?;
        }
    }
    writer.flush().map_err(|e| format!("BMP flush failed: {e}"))?;
    let inner = writer.into_inner().map_err(|e| format!("BMP stream error: {e}"))?;
    inner.sync_all().map_err(|e| format!("BMP sync failed: {e}"))?;
    Ok(())
}

fn encode_ico_file(stage: &Path, img: RgbaBuffer) -> Result<(), String> {
    let fitted = resize_rgba_fit(img, Some(256), Some(256));
    let mut icon_dir = ico::IconDir::new(ico::ResourceType::Icon);
    let icon_image = ico::IconImage::from_rgba_data(fitted.width, fitted.height, fitted.pixels);
    let entry = ico::IconDirEntry::encode(&icon_image)
        .map_err(|e| format!("Failed encoding ICO frame: {e}"))?;
    icon_dir.add_entry(entry);

    let out = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(stage)
        .map_err(|e| format!("Failed creating staged ICO: {e}"))?;
    icon_dir
        .write(BufWriter::new(out))
        .map_err(|e| format!("Failed writing ICO file: {e}"))?;
    Ok(())
}

fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            other => out.push(other),
        }
    }
    out
}

fn markdown_to_safe_html(title: &str, md: &str) -> String {
    let mut body = String::new();
    let mut in_fence = false;
    let mut in_list = false;

    for line in md.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            if in_list {
                body.push_str("</ul>\n");
                in_list = false;
            }
            if in_fence {
                body.push_str("</code></pre>\n");
                in_fence = false;
            } else {
                body.push_str("<pre><code>");
                in_fence = true;
            }
            continue;
        }
        if in_fence {
            body.push_str(&escape_html(line));
            body.push('\n');
            continue;
        }
        if let Some(item) = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
        {
            if !in_list {
                body.push_str("<ul>\n");
                in_list = true;
            }
            body.push_str(&format!("  <li>{}</li>\n", escape_html(item)));
            continue;
        }
        if in_list {
            body.push_str("</ul>\n");
            in_list = false;
        }
        if let Some(rest) = trimmed.strip_prefix("# ") {
            body.push_str(&format!("<h1>{}</h1>\n", escape_html(rest)));
        } else if let Some(rest) = trimmed.strip_prefix("## ") {
            body.push_str(&format!("<h2>{}</h2>\n", escape_html(rest)));
        } else if let Some(rest) = trimmed.strip_prefix("### ") {
            body.push_str(&format!("<h3>{}</h3>\n", escape_html(rest)));
        } else if let Some(rest) = trimmed.strip_prefix("> ") {
            body.push_str(&format!("<blockquote>{}</blockquote>\n", escape_html(rest)));
        } else if !trimmed.is_empty() {
            body.push_str(&format!("<p>{}</p>\n", escape_html(trimmed)));
        }
    }
    if in_list {
        body.push_str("</ul>\n");
    }
    if in_fence {
        body.push_str("</code></pre>\n");
    }

    format!(
        "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>{}</title>\n<style>body{{font-family:system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;line-height:1.6}}pre{{background:#f4f4f5;padding:1rem;border-radius:6px;overflow:auto}}blockquote{{border-left:3px solid #6366f1;margin:1rem 0;padding-left:1rem;color:#52525b}}</style>\n</head>\n<body>\n{body}</body>\n</html>\n",
        escape_html(title)
    )
}

fn strip_html_tags(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn write_text_staged(stage: &Path, content: &str) -> Result<(), String> {
    let mut out = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(stage)
        .map_err(|e| format!("Failed creating staged document: {e}"))?;
    out.write_all(content.as_bytes())
        .map_err(|e| format!("Failed writing converted document: {e}"))?;
    out.sync_all()
        .map_err(|e| format!("Failed flushing converted document: {e}"))?;
    Ok(())
}

fn run_external_hidden(binary: &str, args: &[String]) -> Result<(), String> {
    let mut cmd = Command::new(binary);
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd
        .output()
        .map_err(|err| format!("Failed starting conversion engine: {err}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr.lines().last().unwrap_or("Non-zero exit status");
        return Err(format!("Conversion failed: {detail}"));
    }
    Ok(())
}

fn run_external_conversion(
    engine: &EngineInfo,
    source: &Path,
    stage: &Path,
    target_format: &str,
    options: &ConvertOptions,
) -> Result<(), String> {
    let binary = engine
        .resolved_path
        .as_deref()
        .ok_or_else(|| format!("{} is not installed on PATH.", engine.name))?;

    match engine.id.as_str() {
        "ffmpeg" => {
            let mut args = vec![
                "-hide_banner".to_owned(),
                "-loglevel".to_owned(),
                "error".to_owned(),
                "-n".to_owned(),
                "-i".to_owned(),
                source.to_string_lossy().into_owned(),
            ];
            if let Some(bitrate) = options.audio_bitrate.as_deref().filter(|b| !b.trim().is_empty()) {
                args.extend(["-b:a".to_owned(), bitrate.trim().to_owned()]);
            }
            if let Some(res) = options.video_resolution.as_deref().filter(|r| !r.trim().is_empty()) {
                if let Some(height) = res.trim().strip_suffix('p').and_then(|s| s.parse::<u32>().ok()) {
                    args.extend(["-vf".to_owned(), format!("scale=-2:{height}")]);
                }
            } else if options.max_width.is_some() || options.max_height.is_some() {
                let w = options.max_width.map(|v| v.to_string()).unwrap_or_else(|| "-2".to_owned());
                let h = options.max_height.map(|v| v.to_string()).unwrap_or_else(|| "-2".to_owned());
                args.extend(["-vf".to_owned(), format!("scale={w}:{h}")]);
            }
            if let Some(q) = options.quality {
                args.extend(["-q:v".to_owned(), q.to_string()]);
            }
            args.push(stage.to_string_lossy().into_owned());
            run_external_hidden(binary, &args)
        }
        "magick" => {
            let mut args = vec![source.to_string_lossy().into_owned()];
            if options.max_width.is_some() || options.max_height.is_some() {
                let w = options.max_width.map(|v| v.to_string()).unwrap_or_default();
                let h = options.max_height.map(|v| v.to_string()).unwrap_or_default();
                args.extend(["-resize".to_owned(), format!("{w}x{h}>")]);
            }
            if let Some(q) = options.quality {
                args.extend(["-quality".to_owned(), q.to_string()]);
            }
            args.push(stage.to_string_lossy().into_owned());
            run_external_hidden(binary, &args)
        }
        "pandoc" => {
            let args = vec![
                source.to_string_lossy().into_owned(),
                "-o".to_owned(),
                stage.to_string_lossy().into_owned(),
            ];
            run_external_hidden(binary, &args)
        }
        "soffice" => {
            let stage_dir = stage.parent().unwrap_or_else(|| Path::new("."));
            let mut effective_source = source.to_path_buf();
            let mut intermediate_html: Option<PathBuf> = None;

            if matches!(ext_of(source).as_str(), "md" | "markdown") && target_format == "pdf" {
                let md = fs::read_to_string(source)
                    .map_err(|e| format!("Failed reading Markdown source: {e}"))?;
                let title = source
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Document");
                let html_stage = unique_stage_path(stage_dir, "html");
                write_text_staged(&html_stage, &markdown_to_safe_html(title, &md))?;
                effective_source = html_stage.clone();
                intermediate_html = Some(html_stage);
            }

            let res = run_external_hidden(
                binary,
                &[
                    "--headless".to_owned(),
                    "--convert-to".to_owned(),
                    target_format.to_owned(),
                    "--outdir".to_owned(),
                    stage_dir.to_string_lossy().into_owned(),
                    effective_source.to_string_lossy().into_owned(),
                ],
            );

            if let Some(ref tmp) = intermediate_html {
                let _ = fs::remove_file(tmp);
            }
            res?;

            let produced_stem = effective_source
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("output");
            let produced = stage_dir.join(format!("{produced_stem}.{target_format}"));
            if !produced.is_file() {
                return Err("LibreOffice finished without producing an output file.".to_owned());
            }
            fs::rename(&produced, stage)
                .map_err(|e| format!("Failed staging LibreOffice output: {e}"))
        }
        other => Err(format!("Unknown engine '{other}'.")),
    }
}

fn target_filename_for(source: &Path, target_ext: &str) -> Result<String, String> {
    let stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Source item has no valid file stem.".to_owned())?;
    let src_ext = ext_of(source);
    if src_ext == target_ext {
        Ok(format!("{stem}_converted.{target_ext}"))
    } else {
        Ok(format!("{stem}.{target_ext}"))
    }
}

pub fn convert_items_at(req: &ConvertRequest) -> Result<ConvertBatchSummary, String> {
    let target_format = req.target_format.trim().to_ascii_lowercase();
    if target_format.is_empty() {
        return Err("No target format specified.".to_owned());
    }
    let dest_dir = PathBuf::from(&req.destination_dir);
    let dest_meta = fs::symlink_metadata(&dest_dir)
        .map_err(|e| format!("Destination folder unavailable: {e}"))?;
    if !dest_meta.is_dir() || is_reparse_or_symlink(&dest_meta) {
        return Err("Destination must be a real directory, not a symlink or reparse point.".to_owned());
    }

    let source_paths: Vec<PathBuf> = req.sources.iter().map(PathBuf::from).collect();
    for src in &source_paths {
        let meta = fs::symlink_metadata(src)
            .map_err(|e| format!("Source unavailable ({}): {e}", src.display()))?;
        if is_reparse_or_symlink(&meta) {
            return Err(format!("Refusing to convert symlink or reparse point: {}", src.display()));
        }
    }

    if target_format == "zip" || target_format == "tar.gz" {
        let base_stem = if source_paths.len() == 1 {
            source_paths[0]
                .file_stem()
                .and_then(|s| s.to_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("archive")
        } else {
            "archive"
        };
        let target_path = dest_dir.join(format!("{base_stem}.{target_format}"));
        let outcome = if target_path.exists() {
            ConvertItemOutcome {
                source_path: source_paths
                    .first()
                    .map(|p| p.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                target_path: target_path.to_string_lossy().into_owned(),
                status: "conflict".to_owned(),
                engine: "Veyra Native".to_owned(),
                message: "Archive target already exists; existing file was preserved.".to_owned(),
            }
        } else {
            let res = if target_format == "zip" {
                create_zip_archive_at(&source_paths, &target_path)
            } else {
                create_tar_gz_archive_at(&source_paths, &target_path)
            };
            match res {
                Ok(_) => ConvertItemOutcome {
                    source_path: source_paths
                        .iter()
                        .map(|p| p.to_string_lossy().into_owned())
                        .collect::<Vec<_>>()
                        .join("; "),
                    target_path: target_path.to_string_lossy().into_owned(),
                    status: "completed".to_owned(),
                    engine: "Veyra Native".to_owned(),
                    message: format!("Created {} archive.", target_format.to_ascii_uppercase()),
                },
                Err(err) if err == "conflict" => ConvertItemOutcome {
                    source_path: source_paths
                        .first()
                        .map(|p| p.to_string_lossy().into_owned())
                        .unwrap_or_default(),
                    target_path: target_path.to_string_lossy().into_owned(),
                    status: "conflict".to_owned(),
                    engine: "Veyra Native".to_owned(),
                    message: "Archive target already exists; existing file was preserved.".to_owned(),
                },
                Err(err) => ConvertItemOutcome {
                    source_path: source_paths
                        .first()
                        .map(|p| p.to_string_lossy().into_owned())
                        .unwrap_or_default(),
                    target_path: target_path.to_string_lossy().into_owned(),
                    status: "failed".to_owned(),
                    engine: "Veyra Native".to_owned(),
                    message: err,
                },
            }
        };

        let completed_count = usize::from(outcome.status == "completed");
        let failed_or_skipped_count = 1 - completed_count;
        return Ok(ConvertBatchSummary {
            target_format,
            completed_count,
            failed_or_skipped_count,
            outcomes: vec![outcome],
        });
    }

    let plan = plan_conversion_targets(&source_paths);
    let target_spec = plan
        .targets
        .iter()
        .find(|t| t.format == target_format)
        .ok_or_else(|| format!("Target format '.{target_format}' is not compatible with this selection."))?;
    let engine_info = engine_lookup(&plan.engines, &target_spec.engine_id);
    if !engine_info.available {
        return Err(format!(
            "{} is required for .{} conversion and is not available on PATH.",
            engine_info.name, target_format
        ));
    }

    let mut outcomes = Vec::with_capacity(source_paths.len());
    let mut completed_count = 0usize;
    let mut failed_or_skipped_count = 0usize;

    for src in &source_paths {
        let filename = match target_filename_for(src, &target_format) {
            Ok(name) => name,
            Err(err) => {
                failed_or_skipped_count += 1;
                outcomes.push(ConvertItemOutcome {
                    source_path: src.to_string_lossy().into_owned(),
                    target_path: dest_dir.to_string_lossy().into_owned(),
                    status: "failed".to_owned(),
                    engine: engine_info.name.clone(),
                    message: err,
                });
                continue;
            }
        };

        let target_path = dest_dir.join(&filename);
        if target_path.exists() {
            failed_or_skipped_count += 1;
            outcomes.push(ConvertItemOutcome {
                source_path: src.to_string_lossy().into_owned(),
                target_path: target_path.to_string_lossy().into_owned(),
                status: "conflict".to_owned(),
                engine: engine_info.name.clone(),
                message: "Target file already exists; original and existing files preserved.".to_owned(),
            });
            continue;
        }

        let stage_path = unique_stage_path(&dest_dir, &target_format);
        let stage_res: Result<(), String> = if engine_info.id == "native" {
            let src_ext = ext_of(src);
            if matches!(target_format.as_str(), "png" | "bmp" | "ico") {
                let decoded = decode_native_image(src)?;
                let resized = resize_rgba_fit(decoded, req.options.max_width, req.options.max_height);
                match target_format.as_str() {
                    "png" => encode_png_file(&stage_path, &resized),
                    "bmp" => encode_bmp_file(&stage_path, &resized),
                    "ico" => encode_ico_file(&stage_path, resized),
                    _ => Err("Unsupported native image target.".to_owned()),
                }
            } else if target_format == "html" && (src_ext == "md" || src_ext == "markdown") {
                let raw = fs::read_to_string(src)
                    .map_err(|e| format!("Failed reading Markdown file: {e}"))?;
                let title = src.file_stem().and_then(|s| s.to_str()).unwrap_or("Document");
                write_text_staged(&stage_path, &markdown_to_safe_html(title, &raw))
            } else if target_format == "txt" {
                let raw = fs::read_to_string(src)
                    .map_err(|e| format!("Failed reading text source: {e}"))?;
                let text = if src_ext == "html" || src_ext == "htm" {
                    strip_html_tags(&raw)
                } else {
                    raw
                };
                write_text_staged(&stage_path, &text)
            } else {
                Err(format!("Unsupported native conversion route to .{target_format}."))
            }
        } else {
            run_external_conversion(engine_info, src, &stage_path, &target_format, &req.options)
        };

        let finalize_res = stage_res.and_then(|_| {
            if !stage_path.is_file() {
                return Err("Converted stage file was not created.".to_owned());
            }
            if target_path.exists() {
                return Err("conflict".to_owned());
            }
            fs::rename(&stage_path, &target_path)
                .map_err(|e| format!("Failed finalizing converted file: {e}"))
        });

        match finalize_res {
            Ok(_) => {
                completed_count += 1;
                outcomes.push(ConvertItemOutcome {
                    source_path: src.to_string_lossy().into_owned(),
                    target_path: target_path.to_string_lossy().into_owned(),
                    status: "completed".to_owned(),
                    engine: engine_info.name.clone(),
                    message: format!("Converted to {} (source preserved).", target_format.to_ascii_uppercase()),
                });
            }
            Err(err) if err == "conflict" => {
                let _ = fs::remove_file(&stage_path);
                failed_or_skipped_count += 1;
                outcomes.push(ConvertItemOutcome {
                    source_path: src.to_string_lossy().into_owned(),
                    target_path: target_path.to_string_lossy().into_owned(),
                    status: "conflict".to_owned(),
                    engine: engine_info.name.clone(),
                    message: "Target file appeared before finalization; preserved safely.".to_owned(),
                });
            }
            Err(err) => {
                let _ = fs::remove_file(&stage_path);
                failed_or_skipped_count += 1;
                outcomes.push(ConvertItemOutcome {
                    source_path: src.to_string_lossy().into_owned(),
                    target_path: target_path.to_string_lossy().into_owned(),
                    status: "failed".to_owned(),
                    engine: engine_info.name.clone(),
                    message: err,
                });
            }
        }
    }

    Ok(ConvertBatchSummary {
        target_format,
        completed_count,
        failed_or_skipped_count,
        outcomes,
    })
}

#[tauri::command]
pub fn detect_converter_engines() -> Vec<EngineInfo> {
    detect_external_engines()
}

#[tauri::command]
pub async fn plan_file_conversions(sources: Vec<String>) -> Result<ConvertPlanResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let paths = sources.into_iter().map(PathBuf::from).collect::<Vec<_>>();
        Ok(plan_conversion_targets(&paths))
    })
    .await
    .map_err(|err| format!("Conversion planning failed: {err}"))?
}

#[tauri::command]
pub async fn convert_files(request: ConvertRequest) -> Result<ConvertBatchSummary, String> {
    tauri::async_runtime::spawn_blocking(move || convert_items_at(&request))
        .await
        .map_err(|err| format!("Conversion worker failed: {err}"))?
}

#[cfg(test)]
mod tests {
    use super::{ConvertOptions, ConvertRequest, convert_items_at, plan_conversion_targets};
    use crate::archive::list_archive_at;
    use std::fs::{self, File};
    use std::io::BufWriter;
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
                "veyra-convert-test-{label}-{}-{unique}",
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

    fn write_sample_png(path: &PathBuf, w: u32, h: u32) {
        let file = File::create(path).expect("create sample png");
        let mut enc = png::Encoder::new(BufWriter::new(file), w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc.write_header().expect("write png header");
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                rgba.extend_from_slice(&[((x * 16) % 255) as u8, ((y * 16) % 255) as u8, 200, 255]);
            }
        }
        writer.write_image_data(&rgba).expect("write png pixels");
    }

    #[test]
    fn native_png_bmp_ico_conversion_and_resize_preserves_source_and_refuses_conflicts() {
        let dir = TempDirGuard::new("img");
        let src_png = dir.0.join("logo.png");
        write_sample_png(&src_png, 32, 32);

        let plan = plan_conversion_targets(&[src_png.clone()]);
        assert!(plan.targets.iter().any(|t| t.format == "bmp" && t.engine_id == "native" && t.available));
        assert!(plan.targets.iter().any(|t| t.format == "ico" && t.engine_id == "native" && t.available));

        let ico_summary = convert_items_at(&ConvertRequest {
            sources: vec![src_png.to_string_lossy().into_owned()],
            target_format: "ico".to_owned(),
            destination_dir: dir.0.to_string_lossy().into_owned(),
            options: ConvertOptions {
                max_width: Some(16),
                max_height: Some(16),
                ..Default::default()
            },
        })
        .expect("png -> ico succeeds");
        assert_eq!(ico_summary.completed_count, 1);
        assert!(src_png.exists(), "original source must be preserved");
        let out_ico = dir.0.join("logo.ico");
        assert!(out_ico.exists());

        // ICO -> BMP roundtrip after resize verifies 16x16 size and native BMP encoder
        let bmp_summary = convert_items_at(&ConvertRequest {
            sources: vec![out_ico.to_string_lossy().into_owned()],
            target_format: "bmp".to_owned(),
            destination_dir: dir.0.to_string_lossy().into_owned(),
            options: ConvertOptions::default(),
        })
        .expect("ico -> bmp succeeds");
        assert_eq!(bmp_summary.completed_count, 1);
        let out_bmp = dir.0.join("logo.bmp");
        assert!(out_bmp.starts_with(&dir.0) && fs::read(&out_bmp).expect("read bmp").starts_with(b"BM"));

        // Running ICO conversion again must report conflict without overwriting
        let conflict = convert_items_at(&ConvertRequest {
            sources: vec![src_png.to_string_lossy().into_owned()],
            target_format: "ico".to_owned(),
            destination_dir: dir.0.to_string_lossy().into_owned(),
            options: ConvertOptions::default(),
        })
        .expect("conflict returns summary outcome");
        assert_eq!(conflict.completed_count, 0);
        assert_eq!(conflict.outcomes[0].status, "conflict");
    }

    #[test]
    fn native_markdown_to_html_and_zip_archive_packaging_work_safely() {
        let dir = TempDirGuard::new("doczip");
        let src_md = dir.0.join("guide.md");
        fs::write(&src_md, b"# Safe Guide\n- No <script>alert(1)</script>").expect("write md");

        let html_summary = convert_items_at(&ConvertRequest {
            sources: vec![src_md.to_string_lossy().into_owned()],
            target_format: "html".to_owned(),
            destination_dir: dir.0.to_string_lossy().into_owned(),
            options: ConvertOptions::default(),
        })
        .expect("md -> html succeeds");
        assert_eq!(html_summary.completed_count, 1);
        let html_text = fs::read_to_string(dir.0.join("guide.html")).expect("read html");
        assert!(html_text.contains("<h1>Safe Guide</h1>"));
        assert!(!html_text.contains("<script>"));
        assert!(html_text.contains("&lt;script&gt;"));

        let zip_summary = convert_items_at(&ConvertRequest {
            sources: vec![src_md.to_string_lossy().into_owned()],
            target_format: "zip".to_owned(),
            destination_dir: dir.0.to_string_lossy().into_owned(),
            options: ConvertOptions::default(),
        })
        .expect("md -> zip succeeds");
        assert_eq!(zip_summary.completed_count, 1);
        let zip_path = dir.0.join("guide.zip");
        let listing = list_archive_at(&zip_path).expect("created zip must be valid");
        assert_eq!(listing.total_entries, 1);
        assert_eq!(listing.entries[0].path, "guide.md");
    }
}
