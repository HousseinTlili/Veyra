# Veyra Release Checklist

This checklist covers pre-release verification, packaging setup, and manual desktop validation for **Windows 11** (primary v1 target) and **Linux** (Phase 7 adapter foundation).

---

## 1. Automated Verification Gates

Run all four checks cleanly from the repository root before cutting a release build:

```powershell
npx tsc --noEmit
npx vitest run
npx vite build
cargo test --manifest-path src-tauri/Cargo.toml
```

Expected baselines:
- `npx tsc --noEmit` exits `0` with strict TypeScript enabled.
- `npx vitest run` passes all unit, scroll-performance, and RTL/i18n tests (`30/30`).
- `npx vite build` succeeds cleanly with updated bundle icons and assets.
- `cargo test --manifest-path src-tauri/Cargo.toml` compiles with zero warnings and passes all `veyra_desktop_lib` tests (`36/36`, including `platform::tests`).

---

## 2. Windows 11 Build & Packaging

1. Confirm app identity, version, CSP, and icon assets in [tauri.conf.json](file:///c:/Users/Houssein/Desktop/Projects/Veyra/src-tauri/tauri.conf.json) and [Cargo.toml](file:///c:/Users/Houssein/Desktop/Projects/Veyra/src-tauri/Cargo.toml):
   - Version matches across `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json`.
   - NSIS installer defaults to `"installMode": "currentUser"` (no elevated privileges required for standard installation).
   - `icons/icon.ico`, `32x32.png`, `128x128.png`, and `128x128@2x.png` match the current Veyra branding.
2. Build release installers:
   ```powershell
   pnpm tauri build
   ```
   Verify generated outputs under `src-tauri/target/release/bundle/`:
   - `nsis/Veyra_<version>_x64-setup.exe`
   - `msi/Veyra_<version>_x64_en-US.msi`
3. Code signing (production distribution):
   - Configure Authenticode signing certificate or trusted CI signing step before public release outside local testing.
   - Verify no debug devtools, local credentials, or test fixture directories are included in the bundle.

---

## 3. Linux Build & Compatibility Foundation

1. System prerequisites (Debian/Ubuntu example for Tauri 2 WebKitGTK):
   ```bash
   sudo apt-get update
   sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
   ```
2. Verify platform adapter coverage in [platform.rs](file:///c:/Users/Houssein/Desktop/Projects/Veyra/src-tauri/src/platform.rs):
   - Volume enumeration reads `/proc/mounts` and filters virtual filesystems (`proc`, `sysfs`, `tmpfs`, `overlay`, `squashfs`, etc.).
   - File reveal dispatches via `org.freedesktop.FileManager1.ShowItems` (`dbus-send`) with `xdg-open` fallback.
   - Terminal launch respects sanitized `$TERMINAL` and probes common desktop terminal emulators (`x-terminal-emulator`, `gnome-terminal`, `konsole`, `alacritty`, `kitty`, `wezterm`, `xfce4-terminal`, `xterm`).
   - Trash operations in [recycle_bin.rs](file:///c:/Users/Houssein/Desktop/Projects/Veyra/src-tauri/src/recycle_bin.rs) and [copy_ops.rs](file:///c:/Users/Houssein/Desktop/Projects/Veyra/src-tauri/src/copy_ops.rs) follow the Freedesktop.org Trash specification (`$XDG_DATA_HOME/Trash` / `~/.local/share/Trash`) without silent overwrites.
   - `windows-sys` is isolated under `[target.'cfg(windows)'.dependencies]` so non-Windows Cargo builds never resolve Win32 APIs.
3. Linux package build:
   ```bash
   pnpm tauri build --bundles deb,appimage
   ```
   Remaining post-adapter Linux parity items: live `inotify` watcher backend, X11/Wayland multi-file URI clipboard integration, and interactive testing on GNOME/KDE desktop sessions.

---

## 4. Manual Interactive Smoke Test (`pnpm tauri dev`)

Use a dedicated disposable test workspace (never personal user folders):

- [ ] **This PC & USB Hot-Plug:** Open `This PC`, verify drive volume names/filesystems/free space meters, attach/detach a disposable USB drive, and confirm notification + live refresh.
- [ ] **Safe Copy & Cross-Volume Move:** Copy and move files cleanly with conflict detection (`Keep Both` / `Skip` / `Replace`) and verify operation journal state.
- [ ] **Recycle Bin End-to-End:** Delete a disposable fixture file, inspect it in Recycle Bin, restore cleanly, and verify overwrite refusal if target already exists.
- [ ] **Live Pane Watcher & Undo:** Create/modify a file externally in an open folder and verify automatic pane refresh; trigger a safe rename/move and verify `Ctrl+Z` undo.
- [ ] **Previews, Conversion & Storage Intel:** Test Spacebar Quick Look (image, text/code, Markdown, `.zip`), `"Convert to…"`, and Storage Intelligence Space Lens / duplicate detection.
- [ ] **Localization, RTL & Scaling:** Switch between `English`, `Français`, and `العربية` (`Theme -> Language & Access`), verify RTL rail/inspector mirroring, LTR path preservation, and `110%` / `125%` scaling legibility.
