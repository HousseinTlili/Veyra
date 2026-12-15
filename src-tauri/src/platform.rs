use std::collections::HashSet;
use std::path::Path;
#[cfg(target_os = "linux")]
use std::path::PathBuf;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VolumeInfo {
    pub label: String,
    pub path: String,
    pub total_bytes: Option<u64>,
    pub free_bytes: Option<u64>,
    pub volume_name: Option<String>,
    pub file_system: Option<String>,
    pub drive_type: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FreedesktopTrashInfo {
    pub original_path: String,
    pub deletion_date: String,
    pub deleted_ms: Option<u64>,
}

pub fn enumerate_volumes() -> Vec<VolumeInfo> {
    #[cfg(windows)]
    {
        enumerate_windows_volumes()
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(content) = std::fs::read_to_string("/proc/mounts") {
            let parsed = parse_proc_mounts(&content);
            if !parsed.is_empty() {
                return parsed;
            }
        }
        vec![VolumeInfo {
            label: "/".to_owned(),
            path: "/".to_owned(),
            total_bytes: None,
            free_bytes: None,
            volume_name: None,
            file_system: None,
            drive_type: Some("fixed".to_owned()),
        }]
    }
    #[cfg(all(not(windows), not(target_os = "linux")))]
    {
        vec![VolumeInfo {
            label: "/".to_owned(),
            path: "/".to_owned(),
            total_bytes: None,
            free_bytes: None,
            volume_name: None,
            file_system: None,
            drive_type: Some("fixed".to_owned()),
        }]
    }
}

#[cfg(windows)]
fn enumerate_windows_volumes() -> Vec<VolumeInfo> {
    use windows_sys::Win32::Storage::FileSystem::GetLogicalDrives;

    let mut volumes = Vec::new();
    let drive_mask = unsafe { GetLogicalDrives() };
    for index in 0..26 {
        if drive_mask & (1 << index) == 0 {
            continue;
        }
        let letter = char::from(b'A' + index as u8);
        let path = format!("{letter}:\\");
        let (total_bytes, free_bytes) = query_windows_drive_space(&path);
        let (volume_name, file_system, drive_type) = query_windows_drive_details(&path);
        volumes.push(VolumeInfo {
            label: format!("{letter}:"),
            path,
            total_bytes,
            free_bytes,
            volume_name,
            file_system,
            drive_type: Some(drive_type),
        });
    }
    volumes
}

#[cfg(windows)]
fn query_windows_drive_space(path: &str) -> (Option<u64>, Option<u64>) {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let wide = std::ffi::OsStr::new(path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let mut free_available = 0_u64;
    let mut total_bytes = 0_u64;
    let mut total_free = 0_u64;
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free_available,
            &mut total_bytes,
            &mut total_free,
        )
    };
    if ok != 0 && total_bytes > 0 {
        (Some(total_bytes), Some(free_available))
    } else {
        (None, None)
    }
}

#[cfg(windows)]
fn query_windows_drive_details(path: &str) -> (Option<String>, Option<String>, String) {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetVolumeInformationW};

    let wide: Vec<u16> = std::ffi::OsStr::new(path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let raw_type = unsafe { GetDriveTypeW(wide.as_ptr()) };
    let drive_type = match raw_type {
        2 => "removable",
        3 => "fixed",
        4 => "network",
        5 => "cdrom",
        6 => "ramdisk",
        _ => "unknown",
    }
    .to_owned();

    let mut vol_buf = [0_u16; 260];
    let mut fs_buf = [0_u16; 64];
    let ok = unsafe {
        GetVolumeInformationW(
            wide.as_ptr(),
            vol_buf.as_mut_ptr(),
            vol_buf.len() as u32,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            fs_buf.as_mut_ptr(),
            fs_buf.len() as u32,
        )
    };
    if ok == 0 {
        return (None, None, drive_type);
    }

    let vol_len = vol_buf.iter().position(|&c| c == 0).unwrap_or(vol_buf.len());
    let fs_len = fs_buf.iter().position(|&c| c == 0).unwrap_or(fs_buf.len());
    let volume_name = String::from_utf16_lossy(&vol_buf[..vol_len])
        .trim()
        .to_owned();
    let file_system = String::from_utf16_lossy(&fs_buf[..fs_len])
        .trim()
        .to_owned();

    (
        if volume_name.is_empty() {
            None
        } else {
            Some(volume_name)
        },
        if file_system.is_empty() {
            None
        } else {
            Some(file_system)
        },
        drive_type,
    )
}

fn unescape_proc_mount_field(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 3 < bytes.len() {
            let d0 = bytes[i + 1];
            let d1 = bytes[i + 2];
            let d2 = bytes[i + 3];
            if (b'0'..=b'3').contains(&d0)
                && (b'0'..=b'7').contains(&d1)
                && (b'0'..=b'7').contains(&d2)
            {
                let val = ((d0 - b'0') << 6) | ((d1 - b'0') << 3) | (d2 - b'0');
                out.push(val);
                i += 4;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn parse_proc_mounts(content: &str) -> Vec<VolumeInfo> {
    const IGNORED_FS: &[&str] = &[
        "proc",
        "sysfs",
        "devtmpfs",
        "devpts",
        "tmpfs",
        "cgroup",
        "cgroup2",
        "pstore",
        "securityfs",
        "debugfs",
        "tracefs",
        "configfs",
        "fusectl",
        "hugetlbfs",
        "mqueue",
        "autofs",
        "overlay",
        "squashfs",
        "efivarfs",
        "bpf",
        "ramfs",
        "rpc_pipefs",
        "nsfs",
        "binfmt_misc",
        "fuse.portal",
        "fuse.gvfsd-fuse",
    ];
    const IGNORED_PREFIXES: &[&str] = &[
        "/proc",
        "/sys",
        "/dev",
        "/run/user",
        "/snap",
        "/boot/efi",
    ];
    const NETWORK_FS: &[&str] = &["nfs", "nfs4", "cifs", "smb3", "fuse.sshfs", "9p"];

    let mut seen = HashSet::new();
    let mut volumes = Vec::new();

    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut fields = trimmed.split_whitespace();
        let Some(_device) = fields.next() else {
            continue;
        };
        let Some(raw_mount) = fields.next() else {
            continue;
        };
        let Some(raw_fs) = fields.next() else {
            continue;
        };

        let mount_path = unescape_proc_mount_field(raw_mount);
        let fs_lower = raw_fs.to_ascii_lowercase();
        if IGNORED_FS.contains(&fs_lower.as_str()) {
            continue;
        }
        if IGNORED_PREFIXES.iter().any(|prefix| {
            mount_path == *prefix
                || mount_path
                    .strip_prefix(prefix)
                    .is_some_and(|rest| rest.starts_with('/'))
        }) {
            continue;
        }
        if !seen.insert(mount_path.clone()) {
            continue;
        }

        let drive_type = if mount_path.starts_with("/media/")
            || mount_path.starts_with("/run/media/")
            || mount_path.starts_with("/mnt/")
            || mount_path == "/media"
            || mount_path == "/mnt"
        {
            "removable"
        } else if NETWORK_FS.contains(&fs_lower.as_str()) {
            "network"
        } else {
            "fixed"
        };

        let label = if mount_path == "/" {
            "/".to_owned()
        } else {
            mount_path
                .rsplit('/')
                .find(|segment| !segment.is_empty())
                .unwrap_or(&mount_path)
                .to_owned()
        };

        let file_system = if raw_fs.is_empty() {
            None
        } else {
            Some(raw_fs.to_ascii_uppercase())
        };

        volumes.push(VolumeInfo {
            label,
            path: mount_path,
            total_bytes: None,
            free_bytes: None,
            volume_name: None,
            file_system,
            drive_type: Some(drive_type.to_owned()),
        });
    }

    volumes
}

fn percent_encode_with_slash_and_colon(input: &str, allow_colon: bool) -> String {
    let mut out = String::with_capacity(input.len());
    for &byte in input.as_bytes() {
        let keep = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'_' | b'.' | b'~' | b'/')
            || (allow_colon && byte == b':');
        if keep {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub fn encode_file_uri(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let encoded = percent_encode_with_slash_and_colon(&normalized, true);
    format!("file://{encoded}")
}

pub fn percent_encode_trash_path(path: &str) -> String {
    percent_encode_with_slash_and_colon(path, false)
}

pub fn percent_decode_trash_path(encoded: &str) -> Result<String, String> {
    let bytes = encoded.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err("Malformed percent-encoding in trash path.".to_owned());
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3])
                .map_err(|_| "Invalid UTF-8 in trash path escape.".to_owned())?;
            let val = u8::from_str_radix(hex, 16)
                .map_err(|_| format!("Invalid hex escape %{hex} in trash path."))?;
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "Decoded trash path is not valid UTF-8.".to_owned())
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

fn civil_from_days(days_since_epoch: i64) -> (i64, i64, i64) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if month <= 2 { y + 1 } else { y };
    (year, month, day)
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

pub fn format_utc_iso8601(unix_secs: u64) -> String {
    let days = (unix_secs / 86_400) as i64;
    let secs_of_day = unix_secs % 86_400;
    let hour = secs_of_day / 3600;
    let min = (secs_of_day % 3600) / 60;
    let sec = secs_of_day % 60;
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{min:02}:{sec:02}")
}

pub fn parse_utc_iso8601_ms(text: &str) -> Option<u64> {
    let clean = text.trim().strip_suffix('Z').unwrap_or(text.trim());
    let (date_part, time_part) = clean.split_once('T')?;
    let mut date_nums = date_part.split('-');
    let year: i64 = date_nums.next()?.parse().ok()?;
    let month: i64 = date_nums.next()?.parse().ok()?;
    let day: i64 = date_nums.next()?.parse().ok()?;
    if date_nums.next().is_some() {
        return None;
    }

    let mut time_nums = time_part.split(':');
    let hour: u64 = time_nums.next()?.parse().ok()?;
    let min: u64 = time_nums.next()?.parse().ok()?;
    let sec_raw = time_nums.next()?;
    let sec: u64 = sec_raw.split('.').next()?.parse().ok()?;
    if time_nums.next().is_some() {
        return None;
    }

    if year < 1970
        || !(1..=12).contains(&month)
        || day < 1
        || day > days_in_month(year, month)
        || hour >= 24
        || min >= 60
        || sec >= 60
    {
        return None;
    }

    let days = days_from_civil(year, month, day);
    if days < 0 {
        return None;
    }
    let total_secs = (days as u64)
        .checked_mul(86_400)?
        .checked_add(hour * 3600 + min * 60 + sec)?;
    total_secs.checked_mul(1000)
}

pub fn format_trashinfo(original_path: &str, deletion_date_iso: &str) -> String {
    format!(
        "[Trash Info]\nPath={}\nDeletionDate={deletion_date_iso}\n",
        percent_encode_trash_path(original_path)
    )
}

pub fn parse_trashinfo(content: &str) -> Result<FreedesktopTrashInfo, String> {
    let mut in_trash_info = false;
    let mut saw_header = false;
    let mut raw_path: Option<String> = None;
    let mut deletion_date = String::new();

    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            in_trash_info = trimmed == "[Trash Info]";
            if in_trash_info {
                saw_header = true;
            }
            continue;
        }
        if !in_trash_info {
            continue;
        }
        if let Some(value) = trimmed.strip_prefix("Path=") {
            raw_path = Some(value.to_owned());
        } else if let Some(value) = trimmed.strip_prefix("DeletionDate=") {
            deletion_date = value.to_owned();
        }
    }

    if !saw_header {
        return Err("Missing [Trash Info] header.".to_owned());
    }
    let encoded_path = raw_path.ok_or_else(|| "Missing Path entry in [Trash Info].".to_owned())?;
    let original_path = percent_decode_trash_path(&encoded_path)?;
    if original_path.trim().is_empty() || original_path.contains('\0') {
        return Err("Invalid empty or NUL path in [Trash Info].".to_owned());
    }
    if original_path
        .split(['/', '\\'])
        .any(|component| component == "..")
    {
        return Err("Refusing path traversal component in [Trash Info].".to_owned());
    }

    let deleted_ms = if deletion_date.is_empty() {
        None
    } else {
        parse_utc_iso8601_ms(&deletion_date)
    };

    Ok(FreedesktopTrashInfo {
        original_path,
        deletion_date,
        deleted_ms,
    })
}

pub fn reveal_in_file_manager(target: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", target.display()))
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("Could not open Windows Explorer: {error}"))
    }
    #[cfg(target_os = "linux")]
    {
        let uri = encode_file_uri(&target.to_string_lossy());
        let dbus_ok = std::process::Command::new("dbus-send")
            .arg("--session")
            .arg("--dest=org.freedesktop.FileManager1")
            .arg("--type=method_call")
            .arg("/org/freedesktop/FileManager1")
            .arg("org.freedesktop.FileManager1.ShowItems")
            .arg(format!("array:string:{uri}"))
            .arg("string:")
            .status()
            .is_ok_and(|status| status.success());
        if dbus_ok {
            return Ok(());
        }
        let parent = target.parent().unwrap_or(target);
        std::process::Command::new("xdg-open")
            .arg(parent)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("Could not reveal item in file manager: {error}"))
    }
    #[cfg(all(not(windows), not(target_os = "linux")))]
    {
        let _ = target;
        Err("Reveal in file manager is not supported on this platform yet.".to_owned())
    }
}

pub fn open_terminal_in_dir(dir: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        let mut wt_result = std::process::Command::new("wt.exe")
            .arg("-d")
            .arg(dir)
            .spawn();
        if let Err(ref err) = wt_result {
            if err.kind() == std::io::ErrorKind::NotFound {
                if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
                    let candidate = std::path::PathBuf::from(local_app_data)
                        .join("Microsoft")
                        .join("WindowsApps")
                        .join("wt.exe");
                    if candidate.is_file() {
                        wt_result = std::process::Command::new(&candidate)
                            .arg("-d")
                            .arg(dir)
                            .spawn();
                    }
                }
            }
        }

        if wt_result.is_ok() {
            return Ok(());
        }

        std::process::Command::new("powershell.exe")
            .arg("-NoExit")
            .current_dir(dir)
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("Could not launch a terminal in this folder: {error}"))
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(env_term) = std::env::var("TERMINAL") {
            let trimmed = env_term.trim();
            let is_safe = !trimmed.is_empty()
                && !trimmed.chars().any(|ch| {
                    ch.is_whitespace() || matches!(ch, '&' | '|' | ';' | '$' | '>' | '<' | '`' | '!' | '(' | ')')
                });
            if is_safe
                && std::process::Command::new(trimmed)
                    .current_dir(dir)
                    .spawn()
                    .is_ok()
            {
                return Ok(());
            }
        }

        let candidates = [
            "x-terminal-emulator",
            "gnome-terminal",
            "konsole",
            "alacritty",
            "kitty",
            "wezterm",
            "xfce4-terminal",
            "xterm",
        ];
        for candidate in candidates {
            if std::process::Command::new(candidate)
                .current_dir(dir)
                .spawn()
                .is_ok()
            {
                return Ok(());
            }
        }

        Err("No supported Linux terminal emulator could be launched.".to_owned())
    }
    #[cfg(all(not(windows), not(target_os = "linux")))]
    {
        let _ = dir;
        Err("Open in Terminal is not supported on this platform yet.".to_owned())
    }
}

#[cfg(target_os = "linux")]
pub fn xdg_trash_dir() -> Result<PathBuf, String> {
    if let Ok(data_home) = std::env::var("XDG_DATA_HOME") {
        let trimmed = data_home.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed).join("Trash"));
        }
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .or_else(dirs::home_dir)
        .ok_or_else(|| "Could not determine user home directory for Trash.".to_owned())?;
    Ok(home.join(".local").join("share").join("Trash"))
}

#[cfg(target_os = "linux")]
pub fn move_to_freedesktop_trash(source: &Path) -> Result<(), String> {
    use std::fs::{self, OpenOptions};
    use std::io::Write;
    use std::time::{SystemTime, UNIX_EPOCH};

    let meta = fs::symlink_metadata(source)
        .map_err(|err| format!("Could not inspect {}: {err}", source.display()))?;
    if meta.file_type().is_symlink() {
        return Err("Refusing to trash symlink directly without explicit policy.".to_owned());
    }

    let trash_root = xdg_trash_dir()?;
    let files_dir = trash_root.join("files");
    let info_dir = trash_root.join("info");
    fs::create_dir_all(&files_dir)
        .map_err(|err| format!("Could not prepare Trash/files directory: {err}"))?;
    fs::create_dir_all(&info_dir)
        .map_err(|err| format!("Could not prepare Trash/info directory: {err}"))?;

    let base_name = source
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .ok_or_else(|| "Source item has no valid filename.".to_owned())?;

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let timestamp = format_utc_iso8601(now_secs);
    let abs_source = if source.is_absolute() {
        source.to_path_buf()
    } else {
        fs::canonicalize(source).unwrap_or_else(|_| source.to_path_buf())
    };
    let info_body = format_trashinfo(&abs_source.to_string_lossy(), &timestamp);

    let mut suffix = 0_u32;
    loop {
        let candidate_name = if suffix == 0 {
            base_name.to_owned()
        } else {
            format!("{base_name}_{suffix}")
        };
        let target_file = files_dir.join(&candidate_name);
        let info_file = info_dir.join(format!("{candidate_name}.trashinfo"));
        if target_file.exists() {
            suffix = suffix.checked_add(1).ok_or_else(|| "Too many Trash collisions.".to_owned())?;
            continue;
        }
        match OpenOptions::new().write(true).create_new(true).open(&info_file) {
            Ok(mut handle) => {
                if let Err(err) = handle.write_all(info_body.as_bytes()) {
                    let _ = fs::remove_file(&info_file);
                    return Err(format!("Failed to write .trashinfo metadata: {err}"));
                }
                if let Err(err) = fs::rename(source, &target_file) {
                    let _ = fs::remove_file(&info_file);
                    return Err(format!("Could not move item to Trash: {err}"));
                }
                return Ok(());
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                suffix = suffix.checked_add(1).ok_or_else(|| "Too many Trash collisions.".to_owned())?;
                continue;
            }
            Err(err) => {
                return Err(format!("Could not reserve Trash metadata file: {err}"));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_proc_mounts_filters_pseudo_filesystems_and_unescapes_spaces() {
        let sample = "\
sysfs /sys sysfs rw,nosuid,nodev,noexec,relatime 0 0
proc /proc proc rw,nosuid,nodev,noexec,relatime 0 0
udev /dev devtmpfs rw,nosuid,relatime 0 0
tmpfs /run tmpfs rw,nosuid,nodev 0 0
/dev/nvme0n1p2 / ext4 rw,relatime,errors=remount-ro 0 0
/dev/nvme0n1p1 /boot/efi vfat rw,relatime 0 0
/dev/sda1 /media/user/My\\040Backup\\040Drive exfat rw,nosuid,nodev 0 0
//nas/share /mnt/WorkShare cifs rw,relatime 0 0
//nas/share /mnt/WorkShare cifs rw,relatime 0 0
overlay /var/lib/docker/overlay2 overlay rw 0 0
";
        let volumes = parse_proc_mounts(sample);
        assert_eq!(volumes.len(), 3);

        assert_eq!(volumes[0].label, "/");
        assert_eq!(volumes[0].path, "/");
        assert_eq!(volumes[0].file_system.as_deref(), Some("EXT4"));
        assert_eq!(volumes[0].drive_type.as_deref(), Some("fixed"));

        assert_eq!(volumes[1].label, "My Backup Drive");
        assert_eq!(volumes[1].path, "/media/user/My Backup Drive");
        assert_eq!(volumes[1].file_system.as_deref(), Some("EXFAT"));
        assert_eq!(volumes[1].drive_type.as_deref(), Some("removable"));

        assert_eq!(volumes[2].label, "WorkShare");
        assert_eq!(volumes[2].path, "/mnt/WorkShare");
        assert_eq!(volumes[2].file_system.as_deref(), Some("CIFS"));
        assert_eq!(volumes[2].drive_type.as_deref(), Some("removable"));
    }

    #[test]
    fn encode_file_uri_percent_encodes_spaces_and_unicode() {
        assert_eq!(
            encode_file_uri("/home/user/My Notes #1?.txt"),
            "file:///home/user/My%20Notes%20%231%3F.txt"
        );
        assert_eq!(
            encode_file_uri("/home/user/café.txt"),
            "file:///home/user/caf%C3%A9.txt"
        );
    }

    #[test]
    fn trashinfo_roundtrip_parses_paths_and_iso8601_timestamps() {
        let original = "/home/houssein/Projects/My Draft 100%.md";
        let ts = format_utc_iso8601(1_765_720_000);
        let serialized = format_trashinfo(original, &ts);
        let parsed = parse_trashinfo(&serialized).expect("valid trashinfo");
        assert_eq!(parsed.original_path, original);
        assert_eq!(parsed.deletion_date, ts);
        assert_eq!(parsed.deleted_ms, Some(1_765_720_000 * 1000));
    }

    #[test]
    fn trashinfo_rejects_malformed_or_traversal_paths() {
        assert!(parse_trashinfo("Path=/home/a\nDeletionDate=2026-01-01T00:00:00\n").is_err());
        assert!(parse_trashinfo("[Trash Info]\nDeletionDate=2026-01-01T00:00:00\n").is_err());
        assert!(parse_trashinfo("[Trash Info]\nPath=/home/user/../etc/passwd\n").is_err());
        assert!(parse_trashinfo("[Trash Info]\nPath=/home/bad%ZZescape\n").is_err());
    }

    #[test]
    fn utc_iso8601_epoch_roundtrip_handles_leap_years() {
        assert_eq!(format_utc_iso8601(0), "1970-01-01T00:00:00");
        assert_eq!(parse_utc_iso8601_ms("1970-01-01T00:00:00"), Some(0));

        // 2024-02-29T12:34:56Z (leap day)
        let leap_ms = parse_utc_iso8601_ms("2024-02-29T12:34:56").expect("valid leap day");
        assert_eq!(format_utc_iso8601(leap_ms / 1000), "2024-02-29T12:34:56");
        assert!(parse_utc_iso8601_ms("2023-02-29T00:00:00").is_none());
    }
}
