use flate2::Crc;
use flate2::Compression;
use flate2::read::{DeflateDecoder, GzDecoder};
use flate2::write::{DeflateEncoder, GzEncoder};
use serde::Serialize;
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_ARCHIVE_ENTRIES: usize = 10_000;
const MAX_ARCHIVE_FILE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_EXTRACT_TOTAL_BYTES: u64 = 1024 * 1024 * 1024;
static NEXT_PART_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveEntry {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub uncompressed_size: u64,
    pub compressed_size: u64,
    pub method: String,
    pub modified_ms: Option<u64>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveListing {
    pub archive_path: String,
    pub format: String,
    pub total_entries: usize,
    pub total_uncompressed_bytes: u64,
    pub total_compressed_bytes: u64,
    pub truncated: bool,
    pub entries: Vec<ArchiveEntry>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveExtractOutcome {
    pub entry_path: String,
    pub target_path: String,
    pub status: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveExtractSummary {
    pub destination: String,
    pub extracted_count: usize,
    pub skipped_or_failed_count: usize,
    pub outcomes: Vec<ArchiveExtractOutcome>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ArchiveFormat {
    Zip,
    Tar,
    TarGz,
}

impl ArchiveFormat {
    fn label(self) -> &'static str {
        match self {
            ArchiveFormat::Zip => "ZIP",
            ArchiveFormat::Tar => "TAR",
            ArchiveFormat::TarGz => "TAR.GZ",
        }
    }
}

fn detect_format(path: &Path) -> Result<ArchiveFormat, String> {
    let lower = path.to_string_lossy().to_ascii_lowercase();
    if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        Ok(ArchiveFormat::TarGz)
    } else if lower.ends_with(".tar") {
        Ok(ArchiveFormat::Tar)
    } else if lower.ends_with(".zip") {
        Ok(ArchiveFormat::Zip)
    } else {
        Err("Only .zip, .tar, .tar.gz, and .tgz archives are supported.".to_owned())
    }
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

fn is_windows_reserved_name(component: &str) -> bool {
    let stem = component.split('.').next().unwrap_or(component);
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

pub fn sanitize_archive_rel_path(raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() || raw.contains('\0') {
        return Err("Archive entry path is empty or contains NUL bytes.".to_owned());
    }
    if raw.starts_with('/') || raw.starts_with('\\') || raw.contains(':') {
        return Err("Absolute paths and drive prefixes inside archives are refused.".to_owned());
    }

    let mut clean = PathBuf::new();
    for segment in raw.split(['/', '\\']) {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            return Err("Path traversal (..) inside archives is refused.".to_owned());
        }
        if is_windows_reserved_name(segment) {
            return Err("Reserved device names inside archives are refused.".to_owned());
        }
        clean.push(segment);
    }

    if clean.as_os_str().is_empty() {
        return Err("Archive entry path resolves to empty.".to_owned());
    }
    Ok(clean)
}

fn normalized_display_path(rel: &Path) -> String {
    rel.components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

fn entry_name_from_rel(rel: &Path) -> String {
    rel.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| normalized_display_path(rel))
}

fn dos_datetime_to_ms(dos_date: u16, dos_time: u16) -> Option<u64> {
    if dos_date == 0 {
        return None;
    }
    let year = i64::from((dos_date >> 9) + 1980);
    let month = i64::from((dos_date >> 5) & 0x0f);
    let day = i64::from(dos_date & 0x1f);
    let hour = i64::from((dos_time >> 11) & 0x1f);
    let minute = i64::from((dos_time >> 5) & 0x3f);
    let second = i64::from((dos_time & 0x1f) * 2);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    // Days from civil date (Howard Hinnant algorithm)
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let doy = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days_since_epoch = era * 146_097 + doe - 719_468;
    let secs = days_since_epoch * 86_400 + hour * 3_600 + minute * 60 + second;
    u64::try_from(secs).ok().map(|s| s * 1000)
}

fn read_u16_le(slice: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([slice[offset], slice[offset + 1]])
}

fn read_u32_le(slice: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes([
        slice[offset],
        slice[offset + 1],
        slice[offset + 2],
        slice[offset + 3],
    ])
}

struct ZipRecord {
    display_path: String,
    rel_path: PathBuf,
    is_dir: bool,
    method: u16,
    crc32: u32,
    compressed_size: u64,
    uncompressed_size: u64,
    local_header_offset: u64,
    modified_ms: Option<u64>,
}

fn parse_zip_central_directory(file: &mut File) -> Result<(Vec<ZipRecord>, bool), String> {
    let file_len = file
        .metadata()
        .map_err(|err| format!("Cannot inspect archive metadata: {err}"))?
        .len();
    if file_len < 22 {
        return Err("Archive is too small to be a valid ZIP file.".to_owned());
    }

    let tail_len = file_len.min(65_557) as usize;
    file.seek(SeekFrom::Start(file_len - tail_len as u64))
        .map_err(|err| format!("Failed to seek ZIP end of central directory: {err}"))?;
    let mut tail = vec![0_u8; tail_len];
    file.read_exact(&mut tail)
        .map_err(|err| format!("Failed to read ZIP end of central directory: {err}"))?;

    let mut eocd_pos: Option<usize> = None;
    if tail.len() >= 22 {
        for idx in (0..=tail.len() - 22).rev() {
            if tail[idx..idx + 4] == [0x50, 0x4b, 0x05, 0x06] {
                let comment_len = read_u16_le(&tail, idx + 20) as usize;
                if idx + 22 + comment_len == tail.len() {
                    eocd_pos = Some(idx);
                    break;
                }
            }
        }
    }

    let eocd_idx = eocd_pos.ok_or_else(|| "ZIP central directory header not found.".to_owned())?;
    let cd_entries = read_u16_le(&tail, eocd_idx + 10) as usize;
    let cd_size = read_u32_le(&tail, eocd_idx + 12) as u64;
    let cd_offset = read_u32_le(&tail, eocd_idx + 16) as u64;

    if cd_size == u32::MAX as u64 || cd_offset == u32::MAX as u64 {
        return Err("ZIP64 archives are not supported yet.".to_owned());
    }
    if cd_offset.saturating_add(cd_size) > file_len {
        return Err("ZIP central directory extends past end of file.".to_owned());
    }
    if cd_size > 128 * 1024 * 1024 {
        return Err("ZIP central directory exceeds safe inspection limit.".to_owned());
    }

    file.seek(SeekFrom::Start(cd_offset))
        .map_err(|err| format!("Failed to seek ZIP central directory: {err}"))?;
    let mut cd_buf = vec![0_u8; cd_size as usize];
    file.read_exact(&mut cd_buf)
        .map_err(|err| format!("Failed to read ZIP central directory: {err}"))?;

    let mut pos = 0usize;
    let mut records = Vec::new();
    let mut truncated = false;
    while pos + 46 <= cd_buf.len() {
        if cd_buf[pos..pos + 4] != [0x50, 0x4b, 0x01, 0x02] {
            break;
        }
        let method = read_u16_le(&cd_buf, pos + 10);
        let dos_time = read_u16_le(&cd_buf, pos + 12);
        let dos_date = read_u16_le(&cd_buf, pos + 14);
        let crc32 = read_u32_le(&cd_buf, pos + 16);
        let compressed_size = read_u32_le(&cd_buf, pos + 20) as u64;
        let uncompressed_size = read_u32_le(&cd_buf, pos + 24) as u64;
        let name_len = read_u16_le(&cd_buf, pos + 28) as usize;
        let extra_len = read_u16_le(&cd_buf, pos + 30) as usize;
        let comment_len = read_u16_le(&cd_buf, pos + 32) as usize;
        let external_attr = read_u32_le(&cd_buf, pos + 38);
        let local_header_offset = read_u32_le(&cd_buf, pos + 42) as u64;

        let next = pos + 46 + name_len + extra_len + comment_len;
        if next > cd_buf.len() {
            return Err("Truncated entry inside ZIP central directory.".to_owned());
        }

        let raw_name = String::from_utf8_lossy(&cd_buf[pos + 46..pos + 46 + name_len]).into_owned();
        pos = next;

        let is_symlink = ((external_attr >> 16) & 0o170_000) == 0o120_000;
        if is_symlink {
            continue;
        }

        let is_dir = raw_name.ends_with('/') || raw_name.ends_with('\\');
        if let Ok(rel_path) = sanitize_archive_rel_path(&raw_name) {
            if records.len() >= MAX_ARCHIVE_ENTRIES {
                truncated = true;
                break;
            }
            records.push(ZipRecord {
                display_path: normalized_display_path(&rel_path),
                rel_path,
                is_dir,
                method,
                crc32,
                compressed_size,
                uncompressed_size,
                local_header_offset,
                modified_ms: dos_datetime_to_ms(dos_date, dos_time),
            });
        }
        if records.len() >= cd_entries && cd_entries == 0 {
            break;
        }
    }

    Ok((records, truncated))
}

fn zip_method_label(method: u16) -> String {
    match method {
        0 => "Store".to_owned(),
        8 => "Deflate".to_owned(),
        other => format!("Method {other}"),
    }
}

fn verify_archive_file(path: &Path) -> Result<File, String> {
    let meta = fs::symlink_metadata(path)
        .map_err(|err| format!("Cannot inspect archive {}: {err}", path.display()))?;
    if !meta.is_file() {
        return Err("Selected archive path is not a regular file.".to_owned());
    }
    if is_reparse_or_symlink(&meta) {
        return Err("Refusing to open an archive through a symlink or reparse point.".to_owned());
    }
    File::open(path).map_err(|err| format!("Cannot open archive {}: {err}", path.display()))
}

fn validate_destination_dir(dest: &Path) -> Result<(), String> {
    match fs::symlink_metadata(dest) {
        Ok(meta) => {
            if !meta.is_dir() || is_reparse_or_symlink(&meta) {
                return Err("Extraction destination must be a real directory, not a file or symlink.".to_owned());
            }
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            if let Some(parent) = dest.parent() {
                let p_meta = fs::symlink_metadata(parent).map_err(|e| {
                    format!("Destination parent folder unavailable: {e}")
                })?;
                if !p_meta.is_dir() || is_reparse_or_symlink(&p_meta) {
                    return Err("Destination parent folder is not a valid directory.".to_owned());
                }
            }
            fs::create_dir_all(dest)
                .map_err(|e| format!("Cannot create extraction folder {}: {e}", dest.display()))
        }
        Err(err) => Err(format!("Cannot access destination folder: {err}")),
    }
}

fn unique_part_path(target: &Path) -> PathBuf {
    let seq = NEXT_PART_SEQ.fetch_add(1, Ordering::Relaxed);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "item".to_owned());
    target.with_file_name(format!(".veyra-extract-{}-{seq}-{ts}-{name}.part", std::process::id()))
}

fn write_staged_stream<R: Read>(
    target: &Path,
    mut reader: R,
    max_bytes: u64,
    expected_crc: Option<u32>,
) -> Result<u64, String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Cannot create parent folder {}: {err}", parent.display()))?;
    }
    if target.exists() {
        return Err("conflict".to_owned());
    }

    let part_path = unique_part_path(target);
    let write_result: Result<u64, String> = (|| {
        let mut out = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&part_path)
            .map_err(|err| format!("Failed to create temporary extraction file: {err}"))?;

        let mut buf = [0_u8; 64 * 1024];
        let mut total = 0_u64;
        let mut crc = Crc::new();

        loop {
            let n = reader
                .read(&mut buf)
                .map_err(|err| format!("Failed while reading archive payload: {err}"))?;
            if n == 0 {
                break;
            }
            total = total.saturating_add(n as u64);
            if total > max_bytes {
                return Err("Archive entry exceeds safe extraction size limit.".to_owned());
            }
            if expected_crc.is_some() {
                crc.update(&buf[..n]);
            }
            out.write_all(&buf[..n])
                .map_err(|err| format!("Failed writing extracted file: {err}"))?;
        }

        if let Some(expected) = expected_crc {
            if crc.sum() != expected {
                return Err("Archive CRC32 verification failed; partial file discarded.".to_owned());
            }
        }

        out.sync_all()
            .map_err(|err| format!("Failed flushing extracted file to disk: {err}"))?;
        drop(out);

        if target.exists() {
            return Err("conflict".to_owned());
        }
        fs::rename(&part_path, target)
            .map_err(|err| format!("Failed finalizing extracted file: {err}"))?;
        Ok(total)
    })();

    if write_result.is_err() {
        let _ = fs::remove_file(&part_path);
    }
    write_result
}

fn parse_tar_octal(field: &[u8]) -> u64 {
    let text = String::from_utf8_lossy(field);
    let trimmed = text.trim_matches(|c: char| c == '\0' || c.is_ascii_whitespace());
    if trimmed.is_empty() {
        0
    } else {
        u64::from_str_radix(trimmed, 8).unwrap_or(0)
    }
}

fn parse_pax_path(data: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(data);
    for line in text.lines() {
        if let Some(rest) = line.split_once(' ').map(|(_, kv)| kv) {
            if let Some(path_val) = rest.strip_prefix("path=") {
                return Some(path_val.to_owned());
            }
        }
    }
    None
}

fn verify_tar_header_checksum(header: &[u8; 512]) -> bool {
    let expected = parse_tar_octal(&header[148..156]);
    let mut sum: u64 = 0;
    for (idx, &byte) in header.iter().enumerate() {
        sum += if (148..156).contains(&idx) {
            b' ' as u64
        } else {
            byte as u64
        };
    }
    sum == expected
}

fn read_exact_or_eof<R: Read>(reader: &mut R, buf: &mut [u8]) -> Result<bool, String> {
    let mut read_total = 0;
    while read_total < buf.len() {
        let n = reader
            .read(&mut buf[read_total..])
            .map_err(|err| format!("Failed reading TAR archive: {err}"))?;
        if n == 0 {
            if read_total == 0 {
                return Ok(false);
            }
            return Err("Unexpected end of TAR archive.".to_owned());
        }
        read_total += n;
    }
    Ok(true)
}

fn list_tar_stream<R: Read>(
    archive_path: &Path,
    format: ArchiveFormat,
    mut reader: R,
) -> Result<ArchiveListing, String> {
    let mut entries = Vec::new();
    let mut total_uncompressed = 0_u64;
    let mut truncated = false;
    let mut next_long_name: Option<String> = None;
    let mut header = [0_u8; 512];

    while read_exact_or_eof(&mut reader, &mut header)? {
        if header.iter().all(|&b| b == 0) {
            break;
        }
        if !verify_tar_header_checksum(&header) {
            return Err("Invalid TAR header checksum.".to_owned());
        }

        let typeflag = header[156];
        let size = parse_tar_octal(&header[124..136]);
        let mtime = parse_tar_octal(&header[136..148]);
        let padded_blocks = size.div_ceil(512);
        let skip_padding = padded_blocks * 512 - size;

        if typeflag == b'L' || typeflag == b'x' {
            let capped = usize::try_from(size.min(65_536)).unwrap_or(65_536);
            let mut meta_bytes = vec![0_u8; capped];
            reader
                .read_exact(&mut meta_bytes)
                .map_err(|err| format!("Failed reading TAR extended header: {err}"))?;
            let remaining = (size - capped as u64) + skip_padding;
            if remaining > 0 {
                std::io::copy(&mut reader.by_ref().take(remaining), &mut std::io::sink())
                    .map_err(|err| format!("Failed skipping TAR header padding: {err}"))?;
            }
            if typeflag == b'L' {
                let long = String::from_utf8_lossy(&meta_bytes)
                    .trim_end_matches('\0')
                    .to_owned();
                if !long.is_empty() {
                    next_long_name = Some(long);
                }
            } else if let Some(pax_path) = parse_pax_path(&meta_bytes) {
                next_long_name = Some(pax_path);
            }
            continue;
        }

        let name_field = String::from_utf8_lossy(&header[0..100])
            .trim_end_matches('\0')
            .to_owned();
        let prefix_field = String::from_utf8_lossy(&header[345..500])
            .trim_end_matches('\0')
            .to_owned();
        let raw_name = next_long_name.take().unwrap_or_else(|| {
            if prefix_field.is_empty() {
                name_field
            } else {
                format!("{prefix_field}/{name_field}")
            }
        });

        let payload_and_pad = padded_blocks * 512;
        if payload_and_pad > 0 {
            std::io::copy(&mut reader.by_ref().take(payload_and_pad), &mut std::io::sink())
                .map_err(|err| format!("Failed advancing TAR archive stream: {err}"))?;
        }

        // Ignore symlinks ('2'), hardlinks ('1'), global PAX ('g'), device nodes
        if matches!(typeflag, b'1' | b'2' | b'3' | b'4' | b'6' | b'g') {
            continue;
        }

        let is_dir = typeflag == b'5' || raw_name.ends_with('/');
        if let Ok(rel) = sanitize_archive_rel_path(&raw_name) {
            if entries.len() >= MAX_ARCHIVE_ENTRIES {
                truncated = true;
                break;
            }
            if !is_dir {
                total_uncompressed = total_uncompressed.saturating_add(size);
            }
            entries.push(ArchiveEntry {
                path: normalized_display_path(&rel),
                name: entry_name_from_rel(&rel),
                is_dir,
                uncompressed_size: size,
                compressed_size: size,
                method: format.label().to_owned(),
                modified_ms: (mtime > 0).then_some(mtime.saturating_mul(1000)),
            });
        }
    }

    let archive_meta = fs::metadata(archive_path)
        .map_err(|err| format!("Cannot read archive size: {err}"))?;
    Ok(ArchiveListing {
        archive_path: archive_path.to_string_lossy().into_owned(),
        format: format.label().to_owned(),
        total_entries: entries.len(),
        total_uncompressed_bytes: total_uncompressed,
        total_compressed_bytes: archive_meta.len(),
        truncated,
        entries,
    })
}

pub fn list_archive_at(path: &Path) -> Result<ArchiveListing, String> {
    let format = detect_format(path)?;
    let mut file = verify_archive_file(path)?;

    match format {
        ArchiveFormat::Zip => {
            let (records, truncated) = parse_zip_central_directory(&mut file)?;
            let mut total_uncompressed = 0_u64;
            let mut total_compressed = 0_u64;
            let entries = records
                .into_iter()
                .map(|rec| {
                    total_uncompressed = total_uncompressed.saturating_add(rec.uncompressed_size);
                    total_compressed = total_compressed.saturating_add(rec.compressed_size);
                    ArchiveEntry {
                        path: rec.display_path,
                        name: entry_name_from_rel(&rec.rel_path),
                        is_dir: rec.is_dir,
                        uncompressed_size: rec.uncompressed_size,
                        compressed_size: rec.compressed_size,
                        method: zip_method_label(rec.method),
                        modified_ms: rec.modified_ms,
                    }
                })
                .collect::<Vec<_>>();
            Ok(ArchiveListing {
                archive_path: path.to_string_lossy().into_owned(),
                format: "ZIP".to_owned(),
                total_entries: entries.len(),
                total_uncompressed_bytes: total_uncompressed,
                total_compressed_bytes: total_compressed,
                truncated,
                entries,
            })
        }
        ArchiveFormat::Tar => list_tar_stream(path, format, file),
        ArchiveFormat::TarGz => list_tar_stream(path, format, GzDecoder::new(file)),
    }
}

fn should_extract_entry(display_path: &str, selection: &Option<HashSet<String>>) -> bool {
    match selection {
        None => true,
        Some(set) => {
            if set.contains(display_path) {
                return true;
            }
            // If user selected a directory, also include entries underneath it.
            set.iter().any(|selected| {
                let clean = selected.trim_end_matches('/');
                !clean.is_empty() && display_path.starts_with(&format!("{clean}/"))
            })
        }
    }
}

fn extract_zip_at(
    archive_path: &Path,
    destination_dir: &Path,
    selection: &Option<HashSet<String>>,
) -> Result<ArchiveExtractSummary, String> {
    let mut file = verify_archive_file(archive_path)?;
    let (records, _) = parse_zip_central_directory(&mut file)?;

    let mut outcomes = Vec::new();
    let mut extracted_count = 0usize;
    let mut skipped_or_failed_count = 0usize;
    let mut remaining_budget = MAX_EXTRACT_TOTAL_BYTES;

    for rec in records {
        if !should_extract_entry(&rec.display_path, selection) {
            continue;
        }

        let target = destination_dir.join(&rec.rel_path);
        if rec.is_dir {
            match fs::create_dir_all(&target) {
                Ok(_) => {
                    extracted_count += 1;
                    outcomes.push(ArchiveExtractOutcome {
                        entry_path: rec.display_path,
                        target_path: target.to_string_lossy().into_owned(),
                        status: "completed".to_owned(),
                        message: "Directory created.".to_owned(),
                    });
                }
                Err(err) => {
                    skipped_or_failed_count += 1;
                    outcomes.push(ArchiveExtractOutcome {
                        entry_path: rec.display_path,
                        target_path: target.to_string_lossy().into_owned(),
                        status: "failed".to_owned(),
                        message: format!("Failed to create directory: {err}"),
                    });
                }
            }
            continue;
        }

        if rec.uncompressed_size > MAX_ARCHIVE_FILE_BYTES || rec.uncompressed_size > remaining_budget {
            skipped_or_failed_count += 1;
            outcomes.push(ArchiveExtractOutcome {
                entry_path: rec.display_path,
                target_path: target.to_string_lossy().into_owned(),
                status: "failed".to_owned(),
                message: "Entry exceeds safe extraction size budget.".to_owned(),
            });
            continue;
        }

        if rec.method != 0 && rec.method != 8 {
            skipped_or_failed_count += 1;
            outcomes.push(ArchiveExtractOutcome {
                entry_path: rec.display_path,
                target_path: target.to_string_lossy().into_owned(),
                status: "failed".to_owned(),
                message: format!("Unsupported ZIP compression method ({}).", rec.method),
            });
            continue;
        }

        if target.exists() {
            skipped_or_failed_count += 1;
            outcomes.push(ArchiveExtractOutcome {
                entry_path: rec.display_path,
                target_path: target.to_string_lossy().into_owned(),
                status: "conflict".to_owned(),
                message: "Target already exists; preserved existing file without overwriting.".to_owned(),
            });
            continue;
        }

        if let Err(err) = file.seek(SeekFrom::Start(rec.local_header_offset)) {
            skipped_or_failed_count += 1;
            outcomes.push(ArchiveExtractOutcome {
                entry_path: rec.display_path,
                target_path: target.to_string_lossy().into_owned(),
                status: "failed".to_owned(),
                message: format!("Failed seeking local ZIP header: {err}"),
            });
            continue;
        }

        let mut lfh = [0_u8; 30];
        if file.read_exact(&mut lfh).is_err() || lfh[0..4] != [0x50, 0x4b, 0x03, 0x04] {
            skipped_or_failed_count += 1;
            outcomes.push(ArchiveExtractOutcome {
                entry_path: rec.display_path,
                target_path: target.to_string_lossy().into_owned(),
                status: "failed".to_owned(),
                message: "Invalid ZIP local file header.".to_owned(),
            });
            continue;
        }
        let lfh_name_len = read_u16_le(&lfh, 26) as u64;
        let lfh_extra_len = read_u16_le(&lfh, 28) as u64;
        if file
            .seek(SeekFrom::Current((lfh_name_len + lfh_extra_len) as i64))
            .is_err()
        {
            skipped_or_failed_count += 1;
            outcomes.push(ArchiveExtractOutcome {
                entry_path: rec.display_path,
                target_path: target.to_string_lossy().into_owned(),
                status: "failed".to_owned(),
                message: "Failed seeking ZIP payload.".to_owned(),
            });
            continue;
        }

        let limited_compressed = (&mut file).take(rec.compressed_size);
        let limit = remaining_budget.min(MAX_ARCHIVE_FILE_BYTES);
        let write_outcome = if rec.method == 0 {
            write_staged_stream(&target, limited_compressed, limit, Some(rec.crc32))
        } else {
            let decoder = DeflateDecoder::new(limited_compressed);
            write_staged_stream(&target, decoder, limit, Some(rec.crc32))
        };

        match write_outcome {
            Ok(bytes_written) => {
                remaining_budget = remaining_budget.saturating_sub(bytes_written);
                extracted_count += 1;
                outcomes.push(ArchiveExtractOutcome {
                    entry_path: rec.display_path,
                    target_path: target.to_string_lossy().into_owned(),
                    status: "completed".to_owned(),
                    message: "Extracted and CRC32-verified.".to_owned(),
                });
            }
            Err(err) if err == "conflict" => {
                skipped_or_failed_count += 1;
                outcomes.push(ArchiveExtractOutcome {
                    entry_path: rec.display_path,
                    target_path: target.to_string_lossy().into_owned(),
                    status: "conflict".to_owned(),
                    message: "Target already exists; preserved existing file.".to_owned(),
                });
            }
            Err(err) => {
                skipped_or_failed_count += 1;
                outcomes.push(ArchiveExtractOutcome {
                    entry_path: rec.display_path,
                    target_path: target.to_string_lossy().into_owned(),
                    status: "failed".to_owned(),
                    message: err,
                });
            }
        }
    }

    Ok(ArchiveExtractSummary {
        destination: destination_dir.to_string_lossy().into_owned(),
        extracted_count,
        skipped_or_failed_count,
        outcomes,
    })
}

fn extract_tar_stream<R: Read>(
    mut reader: R,
    destination_dir: &Path,
    selection: &Option<HashSet<String>>,
) -> Result<ArchiveExtractSummary, String> {
    let mut outcomes = Vec::new();
    let mut extracted_count = 0usize;
    let mut skipped_or_failed_count = 0usize;
    let mut remaining_budget = MAX_EXTRACT_TOTAL_BYTES;
    let mut next_long_name: Option<String> = None;
    let mut header = [0_u8; 512];

    while read_exact_or_eof(&mut reader, &mut header)? {
        if header.iter().all(|&b| b == 0) {
            break;
        }
        if !verify_tar_header_checksum(&header) {
            return Err("Invalid TAR header checksum.".to_owned());
        }

        let typeflag = header[156];
        let size = parse_tar_octal(&header[124..136]);
        let padded_blocks = size.div_ceil(512);
        let skip_padding = padded_blocks * 512 - size;

        if typeflag == b'L' || typeflag == b'x' {
            let capped = usize::try_from(size.min(65_536)).unwrap_or(65_536);
            let mut meta_bytes = vec![0_u8; capped];
            reader
                .read_exact(&mut meta_bytes)
                .map_err(|err| format!("Failed reading TAR extended header: {err}"))?;
            let remaining = (size - capped as u64) + skip_padding;
            if remaining > 0 {
                std::io::copy(&mut reader.by_ref().take(remaining), &mut std::io::sink())
                    .map_err(|err| format!("Failed skipping TAR header padding: {err}"))?;
            }
            if typeflag == b'L' {
                let long = String::from_utf8_lossy(&meta_bytes)
                    .trim_end_matches('\0')
                    .to_owned();
                if !long.is_empty() {
                    next_long_name = Some(long);
                }
            } else if let Some(pax_path) = parse_pax_path(&meta_bytes) {
                next_long_name = Some(pax_path);
            }
            continue;
        }

        let name_field = String::from_utf8_lossy(&header[0..100])
            .trim_end_matches('\0')
            .to_owned();
        let prefix_field = String::from_utf8_lossy(&header[345..500])
            .trim_end_matches('\0')
            .to_owned();
        let raw_name = next_long_name.take().unwrap_or_else(|| {
            if prefix_field.is_empty() {
                name_field
            } else {
                format!("{prefix_field}/{name_field}")
            }
        });

        let skip_whole_entry = |r: &mut R| -> Result<(), String> {
            let total = padded_blocks * 512;
            if total > 0 {
                std::io::copy(&mut r.take(total), &mut std::io::sink())
                    .map_err(|err| format!("Failed advancing TAR stream: {err}"))?;
            }
            Ok(())
        };

        if matches!(typeflag, b'1' | b'2' | b'3' | b'4' | b'6' | b'g') {
            skip_whole_entry(&mut reader)?;
            continue;
        }

        let rel_path = match sanitize_archive_rel_path(&raw_name) {
            Ok(rel) => rel,
            Err(_) => {
                skip_whole_entry(&mut reader)?;
                continue;
            }
        };
        let display_path = normalized_display_path(&rel_path);
        if !should_extract_entry(&display_path, selection) {
            skip_whole_entry(&mut reader)?;
            continue;
        }

        let target = destination_dir.join(&rel_path);
        let is_dir = typeflag == b'5' || raw_name.ends_with('/');
        if is_dir {
            skip_whole_entry(&mut reader)?;
            match fs::create_dir_all(&target) {
                Ok(_) => {
                    extracted_count += 1;
                    outcomes.push(ArchiveExtractOutcome {
                        entry_path: display_path,
                        target_path: target.to_string_lossy().into_owned(),
                        status: "completed".to_owned(),
                        message: "Directory created.".to_owned(),
                    });
                }
                Err(err) => {
                    skipped_or_failed_count += 1;
                    outcomes.push(ArchiveExtractOutcome {
                        entry_path: display_path,
                        target_path: target.to_string_lossy().into_owned(),
                        status: "failed".to_owned(),
                        message: format!("Failed creating directory: {err}"),
                    });
                }
            }
            continue;
        }

        if size > MAX_ARCHIVE_FILE_BYTES || size > remaining_budget || target.exists() {
            let (status, message) = if target.exists() {
                ("conflict", "Target already exists; preserved existing file.")
            } else {
                ("failed", "Entry exceeds safe extraction size budget.")
            };
            skip_whole_entry(&mut reader)?;
            skipped_or_failed_count += 1;
            outcomes.push(ArchiveExtractOutcome {
                entry_path: display_path,
                target_path: target.to_string_lossy().into_owned(),
                status: status.to_owned(),
                message: message.to_owned(),
            });
            continue;
        }

        let limit = remaining_budget.min(MAX_ARCHIVE_FILE_BYTES);
        let write_outcome = write_staged_stream(&target, reader.by_ref().take(size), limit, None);
        if skip_padding > 0 {
            std::io::copy(&mut reader.by_ref().take(skip_padding), &mut std::io::sink())
                .map_err(|err| format!("Failed skipping TAR alignment padding: {err}"))?;
        }

        match write_outcome {
            Ok(bytes_written) => {
                remaining_budget = remaining_budget.saturating_sub(bytes_written);
                extracted_count += 1;
                outcomes.push(ArchiveExtractOutcome {
                    entry_path: display_path,
                    target_path: target.to_string_lossy().into_owned(),
                    status: "completed".to_owned(),
                    message: "Extracted safely.".to_owned(),
                });
            }
            Err(err) if err == "conflict" => {
                skipped_or_failed_count += 1;
                outcomes.push(ArchiveExtractOutcome {
                    entry_path: display_path,
                    target_path: target.to_string_lossy().into_owned(),
                    status: "conflict".to_owned(),
                    message: "Target already exists; preserved existing file.".to_owned(),
                });
            }
            Err(err) => {
                skipped_or_failed_count += 1;
                outcomes.push(ArchiveExtractOutcome {
                    entry_path: display_path,
                    target_path: target.to_string_lossy().into_owned(),
                    status: "failed".to_owned(),
                    message: err,
                });
            }
        }
    }

    Ok(ArchiveExtractSummary {
        destination: destination_dir.to_string_lossy().into_owned(),
        extracted_count,
        skipped_or_failed_count,
        outcomes,
    })
}

pub fn extract_archive_at(
    archive_path: &Path,
    destination_dir: &Path,
    selected_paths: Option<&[String]>,
) -> Result<ArchiveExtractSummary, String> {
    let format = detect_format(archive_path)?;
    validate_destination_dir(destination_dir)?;
    let selection = selected_paths
        .filter(|list| !list.is_empty())
        .map(|list| list.iter().cloned().collect::<HashSet<_>>());

    match format {
        ArchiveFormat::Zip => extract_zip_at(archive_path, destination_dir, &selection),
        ArchiveFormat::Tar => {
            let file = verify_archive_file(archive_path)?;
            extract_tar_stream(file, destination_dir, &selection)
        }
        ArchiveFormat::TarGz => {
            let file = verify_archive_file(archive_path)?;
            extract_tar_stream(GzDecoder::new(file), destination_dir, &selection)
        }
    }
}

#[tauri::command]
pub async fn list_archive_entries(path: String) -> Result<ArchiveListing, String> {
    tauri::async_runtime::spawn_blocking(move || list_archive_at(Path::new(&path)))
        .await
        .map_err(|err| format!("Archive inspection task failed: {err}"))?
}

#[tauri::command]
pub async fn extract_archive_entries(
    archive_path: String,
    destination: String,
    selected_paths: Option<Vec<String>>,
) -> Result<ArchiveExtractSummary, String> {
    tauri::async_runtime::spawn_blocking(move || {
        extract_archive_at(
            Path::new(&archive_path),
            Path::new(&destination),
            selected_paths.as_deref(),
        )
    })
    .await
    .map_err(|err| format!("Archive extraction task failed: {err}"))?
}

fn collect_archive_sources(sources: &[PathBuf]) -> Result<Vec<(String, PathBuf, u64)>, String> {
    if sources.is_empty() {
        return Err("No source files were selected for archiving.".to_owned());
    }
    let mut collected = Vec::new();
    let mut total_bytes = 0_u64;

    for source in sources {
        let meta = fs::symlink_metadata(source)
            .map_err(|err| format!("Cannot inspect {}: {err}", source.display()))?;
        if is_reparse_or_symlink(&meta) {
            return Err(format!(
                "Refusing to archive symlink or reparse point {}.",
                source.display()
            ));
        }
        let root_name = source
            .file_name()
            .and_then(|n| n.to_str())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("Invalid source name for {}", source.display()))?
            .to_owned();

        if meta.is_file() {
            if meta.len() > MAX_ARCHIVE_FILE_BYTES {
                return Err(format!("{} exceeds the 512 MB per-file archive limit.", root_name));
            }
            total_bytes = total_bytes.saturating_add(meta.len());
            if total_bytes > MAX_EXTRACT_TOTAL_BYTES || collected.len() >= MAX_ARCHIVE_ENTRIES {
                return Err("Selected files exceed archive size or entry count limits.".to_owned());
            }
            collected.push((root_name, source.clone(), meta.len()));
        } else if meta.is_dir() {
            let mut stack: Vec<(PathBuf, String)> = vec![(source.clone(), root_name)];
            while let Some((dir_path, rel_dir)) = stack.pop() {
                let rd = fs::read_dir(&dir_path)
                    .map_err(|err| format!("Cannot read folder {}: {err}", dir_path.display()))?;
                for child in rd.flatten() {
                    let child_path = child.path();
                    let child_meta = match fs::symlink_metadata(&child_path) {
                        Ok(m) => m,
                        Err(_) => continue,
                    };
                    if is_reparse_or_symlink(&child_meta) {
                        continue;
                    }
                    let child_name = child.file_name().to_string_lossy().into_owned();
                    if child_name.is_empty() {
                        continue;
                    }
                    let rel_child = format!("{rel_dir}/{child_name}");
                    if child_meta.is_dir() {
                        stack.push((child_path, rel_child));
                    } else if child_meta.is_file() {
                        if child_meta.len() > MAX_ARCHIVE_FILE_BYTES {
                            return Err(format!("{child_name} exceeds the 512 MB per-file archive limit."));
                        }
                        total_bytes = total_bytes.saturating_add(child_meta.len());
                        if total_bytes > MAX_EXTRACT_TOTAL_BYTES || collected.len() >= MAX_ARCHIVE_ENTRIES {
                            return Err("Selected folders exceed archive size or entry count limits.".to_owned());
                        }
                        collected.push((rel_child, child_path, child_meta.len()));
                    }
                }
            }
        }
    }

    if collected.is_empty() {
        return Err("No regular files found inside the selected items.".to_owned());
    }
    Ok(collected)
}

pub fn create_zip_archive_at(sources: &[PathBuf], destination_zip: &Path) -> Result<u64, String> {
    if destination_zip.exists() {
        return Err("conflict".to_owned());
    }
    let parent = destination_zip
        .parent()
        .ok_or_else(|| "Destination archive folder is invalid.".to_owned())?;
    validate_destination_dir(parent)?;
    let items = collect_archive_sources(sources)?;
    let part_path = unique_part_path(destination_zip);

    struct CdEntry {
        name: Vec<u8>,
        crc: u32,
        comp_size: u32,
        uncomp_size: u32,
        local_offset: u32,
    }

    let write_res: Result<u64, String> = (|| {
        let mut out = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&part_path)
            .map_err(|err| format!("Failed creating staged ZIP file: {err}"))?;

        let mut cd_entries = Vec::with_capacity(items.len());
        let mut buf = [0_u8; 64 * 1024];

        for (rel_name, src_path, _) in &items {
            let local_pos = out
                .stream_position()
                .map_err(|err| format!("ZIP position error: {err}"))?;
            let local_offset = u32::try_from(local_pos)
                .map_err(|_| "Archive exceeds 4 GB ZIP32 offset limit.".to_owned())?;
            let name_bytes = rel_name.as_bytes();
            let name_len = u16::try_from(name_bytes.len())
                .map_err(|_| "Archive path name is too long.".to_owned())?;

            // Write placeholder Local File Header (method 8 Deflate)
            let mut lfh = [0_u8; 30];
            lfh[0..4].copy_from_slice(&[0x50, 0x4b, 0x03, 0x04]);
            lfh[4..6].copy_from_slice(&20_u16.to_le_bytes());
            lfh[8..10].copy_from_slice(&8_u16.to_le_bytes()); // Deflate
            lfh[12..14].copy_from_slice(&0x5621_u16.to_le_bytes());
            lfh[26..28].copy_from_slice(&name_len.to_le_bytes());
            out.write_all(&lfh)
                .map_err(|err| format!("Failed writing ZIP header: {err}"))?;
            out.write_all(name_bytes)
                .map_err(|err| format!("Failed writing ZIP path: {err}"))?;

            let payload_start = out
                .stream_position()
                .map_err(|err| format!("ZIP position error: {err}"))?;

            let mut src_file = File::open(src_path)
                .map_err(|err| format!("Cannot read source {}: {err}", src_path.display()))?;
            let mut encoder = DeflateEncoder::new(&mut out, Compression::default());
            let mut crc = Crc::new();
            let mut uncomp = 0_u64;

            loop {
                let n = src_file
                    .read(&mut buf)
                    .map_err(|err| format!("Read failed on {}: {err}", src_path.display()))?;
                if n == 0 {
                    break;
                }
                crc.update(&buf[..n]);
                uncomp = uncomp.saturating_add(n as u64);
                encoder
                    .write_all(&buf[..n])
                    .map_err(|err| format!("ZIP deflate write failed: {err}"))?;
            }
            encoder
                .finish()
                .map_err(|err| format!("ZIP deflate finalize failed: {err}"))?;

            let payload_end = out
                .stream_position()
                .map_err(|err| format!("ZIP position error: {err}"))?;
            let comp_size = u32::try_from(payload_end - payload_start)
                .map_err(|_| "Compressed entry exceeds ZIP32 size limit.".to_owned())?;
            let uncomp_size = u32::try_from(uncomp)
                .map_err(|_| "Uncompressed entry exceeds ZIP32 size limit.".to_owned())?;
            let crc_val = crc.sum();

            out.seek(SeekFrom::Start(local_pos + 14))
                .map_err(|err| format!("ZIP header patch seek failed: {err}"))?;
            out.write_all(&crc_val.to_le_bytes())
                .map_err(|err| format!("ZIP CRC patch failed: {err}"))?;
            out.write_all(&comp_size.to_le_bytes())
                .map_err(|err| format!("ZIP compressed size patch failed: {err}"))?;
            out.write_all(&uncomp_size.to_le_bytes())
                .map_err(|err| format!("ZIP uncompressed size patch failed: {err}"))?;
            out.seek(SeekFrom::End(0))
                .map_err(|err| format!("ZIP tail seek failed: {err}"))?;

            cd_entries.push(CdEntry {
                name: name_bytes.to_vec(),
                crc: crc_val,
                comp_size,
                uncomp_size,
                local_offset,
            });
        }

        let cd_offset = u32::try_from(
            out.stream_position()
                .map_err(|err| format!("ZIP position error: {err}"))?,
        )
        .map_err(|_| "Archive exceeds 4 GB ZIP32 limit.".to_owned())?;

        let mut cd_bytes = 0_u32;
        for entry in &cd_entries {
            let mut cdh = [0_u8; 46];
            cdh[0..4].copy_from_slice(&[0x50, 0x4b, 0x01, 0x02]);
            cdh[4..6].copy_from_slice(&20_u16.to_le_bytes());
            cdh[6..8].copy_from_slice(&20_u16.to_le_bytes());
            cdh[10..12].copy_from_slice(&8_u16.to_le_bytes());
            cdh[14..16].copy_from_slice(&0x5621_u16.to_le_bytes());
            cdh[16..20].copy_from_slice(&entry.crc.to_le_bytes());
            cdh[20..24].copy_from_slice(&entry.comp_size.to_le_bytes());
            cdh[24..28].copy_from_slice(&entry.uncomp_size.to_le_bytes());
            cdh[28..30].copy_from_slice(&(entry.name.len() as u16).to_le_bytes());
            cdh[42..46].copy_from_slice(&entry.local_offset.to_le_bytes());
            out.write_all(&cdh)
                .map_err(|err| format!("Failed writing ZIP central directory: {err}"))?;
            out.write_all(&entry.name)
                .map_err(|err| format!("Failed writing ZIP central directory path: {err}"))?;
            cd_bytes = cd_bytes.saturating_add(46 + entry.name.len() as u32);
        }

        let entry_count = u16::try_from(cd_entries.len())
            .map_err(|_| "Too many entries for ZIP32 central directory.".to_owned())?;
        let mut eocd = [0_u8; 22];
        eocd[0..4].copy_from_slice(&[0x50, 0x4b, 0x05, 0x06]);
        eocd[8..10].copy_from_slice(&entry_count.to_le_bytes());
        eocd[10..12].copy_from_slice(&entry_count.to_le_bytes());
        eocd[12..16].copy_from_slice(&cd_bytes.to_le_bytes());
        eocd[16..20].copy_from_slice(&cd_offset.to_le_bytes());
        out.write_all(&eocd)
            .map_err(|err| format!("Failed writing ZIP EOCD: {err}"))?;

        let final_size = out
            .stream_position()
            .map_err(|err| format!("ZIP final size check failed: {err}"))?;
        out.sync_all()
            .map_err(|err| format!("Failed flushing ZIP archive: {err}"))?;
        drop(out);

        if destination_zip.exists() {
            return Err("conflict".to_owned());
        }
        fs::rename(&part_path, destination_zip)
            .map_err(|err| format!("Failed finalizing ZIP archive: {err}"))?;
        Ok(final_size)
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&part_path);
    }
    write_res
}

fn write_tar_header_block<W: Write>(
    writer: &mut W,
    name: &[u8],
    size: u64,
    typeflag: u8,
) -> Result<(), String> {
    let mut hdr = [0_u8; 512];
    let copy_len = name.len().min(100);
    hdr[..copy_len].copy_from_slice(&name[..copy_len]);
    hdr[100..108].copy_from_slice(b"0000644\0");
    hdr[108..116].copy_from_slice(b"0000000\0");
    hdr[116..124].copy_from_slice(b"0000000\0");
    let size_str = format!("{size:011o}\0");
    hdr[124..136].copy_from_slice(size_str.as_bytes());
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mtime_str = format!("{secs:011o}\0");
    hdr[136..148].copy_from_slice(mtime_str.as_bytes());
    hdr[148..156].copy_from_slice(b"        ");
    hdr[156] = typeflag;
    hdr[257..263].copy_from_slice(b"ustar\0");
    hdr[263..265].copy_from_slice(b"00");
    let sum: u32 = hdr.iter().map(|&b| b as u32).sum();
    let chk = format!("{sum:06o}\0 ");
    hdr[148..156].copy_from_slice(chk.as_bytes());
    writer
        .write_all(&hdr)
        .map_err(|err| format!("Failed writing TAR header: {err}"))
}

pub fn create_tar_gz_archive_at(sources: &[PathBuf], destination_tgz: &Path) -> Result<u64, String> {
    if destination_tgz.exists() {
        return Err("conflict".to_owned());
    }
    let parent = destination_tgz
        .parent()
        .ok_or_else(|| "Destination archive folder is invalid.".to_owned())?;
    validate_destination_dir(parent)?;
    let items = collect_archive_sources(sources)?;
    let part_path = unique_part_path(destination_tgz);

    let write_res: Result<u64, String> = (|| {
        let out = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&part_path)
            .map_err(|err| format!("Failed creating staged TAR.GZ file: {err}"))?;
        let mut gz = GzEncoder::new(out, Compression::default());

        for (rel_name, src_path, file_len) in &items {
            let name_bytes = rel_name.as_bytes();
            if name_bytes.len() > 100 {
                let mut long_payload = name_bytes.to_vec();
                long_payload.push(0);
                write_tar_header_block(&mut gz, b"././@LongLink", long_payload.len() as u64, b'L')?;
                gz.write_all(&long_payload)
                    .map_err(|err| format!("Failed writing TAR LongLink name: {err}"))?;
                let pad = (512 - (long_payload.len() % 512)) % 512;
                if pad > 0 {
                    gz.write_all(&vec![0_u8; pad])
                        .map_err(|err| format!("Failed writing TAR padding: {err}"))?;
                }
            }

            write_tar_header_block(&mut gz, name_bytes, *file_len, b'0')?;
            let mut src_file = File::open(src_path)
                .map_err(|err| format!("Cannot read source {}: {err}", src_path.display()))?;
            let copied = std::io::copy(&mut src_file, &mut gz)
                .map_err(|err| format!("Failed copying {} into TAR: {err}", src_path.display()))?;
            if copied != *file_len {
                return Err(format!("Source file changed while archiving: {}", rel_name));
            }
            let pad = (512 - (copied as usize % 512)) % 512;
            if pad > 0 {
                gz.write_all(&vec![0_u8; pad])
                    .map_err(|err| format!("Failed writing TAR padding: {err}"))?;
            }
        }

        gz.write_all(&[0_u8; 1024])
            .map_err(|err| format!("Failed writing TAR footer blocks: {err}"))?;
        let out_file = gz
            .finish()
            .map_err(|err| format!("Failed finalizing GZIP stream: {err}"))?;
        out_file
            .sync_all()
            .map_err(|err| format!("Failed flushing TAR.GZ archive: {err}"))?;
        let size = out_file.metadata().map(|m| m.len()).unwrap_or(0);
        drop(out_file);

        if destination_tgz.exists() {
            return Err("conflict".to_owned());
        }
        fs::rename(&part_path, destination_tgz)
            .map_err(|err| format!("Failed finalizing TAR.GZ archive: {err}"))?;
        Ok(size)
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&part_path);
    }
    write_res
}

#[cfg(test)]
mod tests {
    use super::{extract_archive_at, list_archive_at, sanitize_archive_rel_path};
    use flate2::write::{DeflateEncoder, GzEncoder};
    use flate2::{Compression, Crc};
    use std::fs;
    use std::io::Write;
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
                "veyra-archive-test-{label}-{}-{unique}",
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

    fn build_zip_fixture(entries: &[(&str, &[u8], u16)]) -> Vec<u8> {
        let mut buf = Vec::new();
        let mut cd = Vec::new();

        for &(name, raw_data, method) in entries {
            let local_offset = buf.len() as u32;
            let mut crc = Crc::new();
            crc.update(raw_data);
            let crc_val = crc.sum();

            let payload = if method == 8 {
                let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
                encoder.write_all(raw_data).expect("deflate write");
                encoder.finish().expect("deflate finish")
            } else {
                raw_data.to_vec()
            };

            let name_bytes = name.as_bytes();
            // Local file header
            buf.extend_from_slice(&[0x50, 0x4b, 0x03, 0x04]);
            buf.extend_from_slice(&20_u16.to_le_bytes()); // version needed
            buf.extend_from_slice(&0_u16.to_le_bytes()); // flags
            buf.extend_from_slice(&method.to_le_bytes());
            buf.extend_from_slice(&0_u16.to_le_bytes()); // time
            buf.extend_from_slice(&0x5621_u16.to_le_bytes()); // date
            buf.extend_from_slice(&crc_val.to_le_bytes());
            buf.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            buf.extend_from_slice(&(raw_data.len() as u32).to_le_bytes());
            buf.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
            buf.extend_from_slice(&0_u16.to_le_bytes()); // extra len
            buf.extend_from_slice(name_bytes);
            buf.extend_from_slice(&payload);

            // Central directory header
            cd.extend_from_slice(&[0x50, 0x4b, 0x01, 0x02]);
            cd.extend_from_slice(&20_u16.to_le_bytes());
            cd.extend_from_slice(&20_u16.to_le_bytes());
            cd.extend_from_slice(&0_u16.to_le_bytes());
            cd.extend_from_slice(&method.to_le_bytes());
            cd.extend_from_slice(&0_u16.to_le_bytes());
            cd.extend_from_slice(&0x5621_u16.to_le_bytes());
            cd.extend_from_slice(&crc_val.to_le_bytes());
            cd.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            cd.extend_from_slice(&(raw_data.len() as u32).to_le_bytes());
            cd.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
            cd.extend_from_slice(&0_u16.to_le_bytes());
            cd.extend_from_slice(&0_u16.to_le_bytes());
            cd.extend_from_slice(&0_u16.to_le_bytes());
            cd.extend_from_slice(&0_u16.to_le_bytes());
            cd.extend_from_slice(&0_u32.to_le_bytes());
            cd.extend_from_slice(&local_offset.to_le_bytes());
            cd.extend_from_slice(name_bytes);
        }

        let cd_offset = buf.len() as u32;
        let cd_size = cd.len() as u32;
        buf.extend_from_slice(&cd);

        // End of central directory
        buf.extend_from_slice(&[0x50, 0x4b, 0x05, 0x06]);
        buf.extend_from_slice(&0_u16.to_le_bytes());
        buf.extend_from_slice(&0_u16.to_le_bytes());
        buf.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        buf.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        buf.extend_from_slice(&cd_size.to_le_bytes());
        buf.extend_from_slice(&cd_offset.to_le_bytes());
        buf.extend_from_slice(&0_u16.to_le_bytes());
        buf
    }

    fn build_tar_header(name: &str, size: usize) -> [u8; 512] {
        let mut hdr = [0_u8; 512];
        let name_bytes = name.as_bytes();
        hdr[..name_bytes.len()].copy_from_slice(name_bytes);
        hdr[100..108].copy_from_slice(b"0000644\0");
        hdr[108..116].copy_from_slice(b"0000000\0");
        hdr[116..124].copy_from_slice(b"0000000\0");
        let size_str = format!("{size:011o}\0");
        hdr[124..136].copy_from_slice(size_str.as_bytes());
        hdr[136..148].copy_from_slice(b"14500000000\0");
        hdr[148..156].copy_from_slice(b"        ");
        hdr[156] = b'0';
        hdr[257..263].copy_from_slice(b"ustar\0");
        hdr[263..265].copy_from_slice(b"00");
        let sum: u32 = hdr.iter().map(|&b| b as u32).sum();
        let chk = format!("{sum:06o}\0 ");
        hdr[148..156].copy_from_slice(chk.as_bytes());
        hdr
    }

    #[test]
    fn zip_list_and_selective_extract_verifies_crc_and_blocks_zip_slip() {
        assert!(sanitize_archive_rel_path("../../evil.txt").is_err());
        assert!(sanitize_archive_rel_path("C:\\Windows\\system32\\cmd.exe").is_err());
        assert!(sanitize_archive_rel_path("folder/CON.txt").is_err());

        let work = TempDirGuard::new("zip");
        let archive_path = work.0.join("bundle.zip");
        let extract_dir = work.0.join("out");
        let zip_bytes = build_zip_fixture(&[
            ("docs/readme.txt", b"hello store", 0),
            ("src/lib.rs", b"pub fn verified_deflate() -> u32 { 42 }\n", 8),
            ("../../evil.txt", b"pwned", 0),
        ]);
        fs::write(&archive_path, &zip_bytes).expect("write zip fixture");

        let listing = list_archive_at(&archive_path).expect("list zip");
        assert_eq!(listing.format, "ZIP");
        assert_eq!(listing.total_entries, 2);
        assert!(!listing.entries.iter().any(|e| e.path.contains("evil")));

        let selected = vec!["src/lib.rs".to_owned()];
        let summary = extract_archive_at(&archive_path, &extract_dir, Some(&selected))
            .expect("extract selected zip entry");
        assert_eq!(summary.extracted_count, 1);
        assert_eq!(summary.skipped_or_failed_count, 0);
        assert_eq!(
            fs::read(extract_dir.join("src").join("lib.rs")).expect("read extracted"),
            b"pub fn verified_deflate() -> u32 { 42 }\n"
        );
        assert!(!extract_dir.join("docs").join("readme.txt").exists());
        assert!(!work.0.join("evil.txt").exists());

        // Extracting again must report conflict without overwriting
        let second = extract_archive_at(&archive_path, &extract_dir, Some(&selected))
            .expect("second extract detects conflict");
        assert_eq!(second.extracted_count, 0);
        assert_eq!(second.outcomes[0].status, "conflict");
    }

    #[test]
    fn tar_gz_list_and_extract_works_safely() {
        let work = TempDirGuard::new("targz");
        let archive_path = work.0.join("package.tar.gz");
        let extract_dir = work.0.join("unpacked");

        let mut tar_raw = Vec::new();
        let good_data = b"veyra tar payload";
        tar_raw.extend_from_slice(&build_tar_header("notes/hello.txt", good_data.len()));
        tar_raw.extend_from_slice(good_data);
        tar_raw.resize(tar_raw.len().div_ceil(512) * 512, 0);

        let bad_data = b"escaped";
        tar_raw.extend_from_slice(&build_tar_header("../escape.txt", bad_data.len()));
        tar_raw.extend_from_slice(bad_data);
        tar_raw.resize(tar_raw.len().div_ceil(512) * 512, 0);
        tar_raw.extend_from_slice(&[0_u8; 1024]);

        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(&tar_raw).expect("gzip write");
        fs::write(&archive_path, gz.finish().expect("gzip finish")).expect("write tar.gz");

        let listing = list_archive_at(&archive_path).expect("list tar.gz");
        assert_eq!(listing.format, "TAR.GZ");
        assert_eq!(listing.total_entries, 1);
        assert_eq!(listing.entries[0].path, "notes/hello.txt");

        let summary = extract_archive_at(&archive_path, &extract_dir, None)
            .expect("extract tar.gz safely");
        assert_eq!(summary.extracted_count, 1);
        assert_eq!(
            fs::read(extract_dir.join("notes").join("hello.txt")).expect("read extracted tar file"),
            good_data
        );
        assert!(!work.0.join("escape.txt").exists());
    }
}
