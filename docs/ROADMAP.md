# Veyra — Roadmap

This roadmap is sequence-oriented, not a committed delivery schedule. Estimate scope only after the technical spike.

The first usable MVP spans the required deliverables in Phases 3 and 4; numbering is for sequencing, not a release boundary.

## Phase 0 — Product definition

**Focus**
- Validate product vision and MVP boundary.
- Confirm measurable requirements.
- Define key UX journeys.
- Identify safety, privacy, and platform risks.

**Exit criteria**
- Product owner approves the MVP requirement set.
- Open decisions are visible and assigned.
- Initial UX flows are documented.

## Phase 1 — Technical spike

**Focus**
- Compare candidate desktop stacks.
- Prototype directory enumeration and incremental rendering.
- Test UI/backend boundary.
- Measure first-visible time, enumeration, scrolling, and memory.

**Exit criteria**
- Repeatable benchmark results exist.
- Framework choice is documented in ADR-0001.
- Main architecture trade-offs are understood.

## Phase 2 — Engineering foundation

**Focus**
- Create repository and project skeleton.
- Set up build, formatting, linting, and tests.
- Define typed errors and logging.
- Create safe temporary-directory test fixtures.
- Establish CI where appropriate.

**Exit criteria**
- A clean checkout builds and tests reproducibly.
- Agent instructions and docs are integrated.
- No broad filesystem permission is needed for normal development.

## Phase 3 — Core explorer

**Focus**
- Navigation, continuous viewport virtualization, list/details/tiles/gallery views, sorting, multi-selection, marquee drag-selection, unified breadcrumb/address bar, resizable panels/split view, and tabs.
- Basic metadata, drive capacity telemetry, hidden-file visibility controls, and read-only plain text, Markdown, code, PNG, and JPG previews with on-demand BLAKE3 integrity verification.
- Command Palette (`Ctrl+K`) for keyboard-first navigation and workspace actions.
- Core create/rename/copy/move/delete operations, Operation Center, conflict handling, Windows native drag-and-drop & clipboard (`CF_HDROP`), cross-volume move, and Batch Rename Studio.
- MVP interface foundations for English, French, and Arabic, with keyboard use, visible focus, contrast, and text scaling.

**Exit criteria**
- Common daily-driver browsing, selection, and OS drag/clipboard workflows work reliably on Windows 11.
- Core operations pass tests including failure paths and meet 100k-file benchmark baselines.

## Phase 4 — Instant search, indexing, and workspaces

**Focus**
- Journal and interruption recovery with interactive Operation Center drawer.
- Instant drive/folder search (`Ctrl+K`) backed by SQLite FTS5 + unprivileged `ReadDirectoryChangesW` watchers + parallel directory fallback (plus optional elevated USN/MFT evaluation); filters by type, size, and modified date.
- Indexing controls and default exclusions (`.git`, `node_modules`, `AppData`).
- Persistent named Workspaces, Dual-pane Folder Compare & Sync ("Diff Mode"), and Large-directory performance work.

**Exit criteria**
- Core operation tests pass under fault injection.
- Search/indexing behavior is measurable and controllable.

## Phase 5 — Quick Look previews, inline archives, and polish

**Focus**
- Spacebar Quick Look overlay and additional safe preview providers (PDF, syntax-highlighted code, rendered Markdown, audio/video metadata and playback).
- Read-only inline Archive browsing and Zip-Slip-safe selective extraction (`.zip`, `.7z`, `.tar`).
- Drop Shelf consolidation, screen-reader support, localization, and UX/performance polish.

**Exit criteria**
- Supported previews and archive readers are documented and tested against malformed inputs.
- Core workflows meet UX and performance budgets.

## Phase 6 — Integrated conversion, storage cleanup, and advanced local tools

**Focus**
- Context-aware `"Convert to…"` local converter (built-in pure-Rust image/archive crates + on-demand optional external adapters for FFmpeg/Pandoc/LibreOffice with multi-hop routing, staged temp outputs, and preserved originals).
- Storage Intelligence ("Space Lens" on-demand recursive size bars, treemap), Safe Dev-Artifact Cleanup (`node_modules`, `target/`, `.venv`, installer caches with preview-before-Recycle-Bin safety), and 3-stage BLAKE3 duplicate detector.
- Post-v1 evaluation: Encrypted vault design/security review and strictly optional on-device AI exploration.

**Exit criteria**
- Each feature has its own security, dependency, and acceptance review.

## Phase 7 — Linux and release readiness

**Focus**
- Linux platform adapters.
- Packaging and compatibility.
- Documentation, migration, and release process.

**Exit criteria**
- Supported platform test suites pass.
- Release checklist is complete.

## Current status & active execution sequence

- **Phases 0–2 (Completed):** Tauri 2 + Rust + React/TS architecture ([ADR-0001](file:///c:/Users/Houssein/Desktop/Projects/Veyra/docs/adr/0001-technology-selection.md)), SQLite WAL journal ([ADR-0002](file:///c:/Users/Houssein/Desktop/Projects/Veyra/docs/adr/0002-journal-storage.md)), typed errors, disposable test fixtures, and baseline specs.
- **Completed Master Plan Phases A–E (Windows 11):**
  - **Phase A:** Merged Dark/Light shell, unified 2-row pane chrome, `UiIcon` SVG icons, marquee drag-selection, resizable panels, Smart Batch Rename Studio (`F2`), multi-item Recycle Bin delete, OS drag-and-drop in, Windows `CF_HDROP` clipboard interop, and v7.1 two-stage cross-volume move (`FILE_FLAG_NO_BUFFERING` BLAKE3 + POSIX disposition + WAL fence).
  - **Phase B:** Rebuildable SQLite FTS5 trigram search index (`Ctrl+Shift+F`), overlapped `ReadDirectoryChangesW` incremental live watcher, category/size/recency/scope filters, and persistent named Workspaces.
  - **Phase C:** Spacebar Quick Look overlay (zoom/pan images, safe React Markdown, syntax-highlighted code, PDF, audio/video) and read-only `.zip`/`.tar`/`.tar.gz` inline browsing with Zip-Slip-safe selective extraction.
  - **Phase D:** Context-aware `"Convert to…"` local converter (built-in pure-Rust PNG/BMP/ICO resize & convert, escaped Markdown→HTML, `.zip`/`.tar.gz` creation, plus optional PATH detection for FFmpeg/ImageMagick/Pandoc/LibreOffice).
  - **Phase E:** Storage Intelligence (`Space Lens`, Dev-Artifact & stale installer Cleanup scanner, and 3-stage BLAKE3 exact Duplicate Finder with strict two-step confirmation via Recycle Bin).
  - **Benchmarks:** 10k flat & 100k tree release performance baseline recorded in [docs/BENCHMARKS.md](file:///c:/Users/Houssein/Desktop/Projects/Veyra/docs/BENCHMARKS.md).
  - **Daily-Driver Polish & Live Sync:** Full Recycle Bin browser, unified virtualized Details/Tiles/Gallery scrolling, Explorer-style `This PC` dashboard with volume/FS metadata & USB hot-plug notifications, single-dir `ReadDirectoryChangesW` pane live auto-refresh, keyboard/type-ahead navigation, `Ctrl+Z` safe rename/move Undo, on-demand Inspector folder size calculation, synchronized split-pane navigation, and `EN`/`FR`/`AR` localization with RTL layout mirroring, text scaling, and keyboard focus rings.
  - **Phase 7 Platform Adapter Isolation & Packaging Readiness:** Extracted Win32 volume/shell adapters behind [platform.rs](file:///c:/Users/Houssein/Desktop/Projects/Veyra/src-tauri/src/platform.rs), target-gated `windows-sys` under `[target.'cfg(windows)'.dependencies]`, added Linux `/proc/mounts` volume enumeration, Freedesktop Trash (`info`/`files`) listing/restore/purge/trash adapters, D-Bus/terminal launchers, bundle metadata in [tauri.conf.json](file:///c:/Users/Houssein/Desktop/Projects/Veyra/src-tauri/tauri.conf.json), and documented release gates in [docs/RELEASE_CHECKLIST.md](file:///c:/Users/Houssein/Desktop/Projects/Veyra/docs/RELEASE_CHECKLIST.md).
- **Remaining:** Interactive desktop validation (`pnpm tauri dev`) across external drives & shell workflows, Windows release installer packaging & code signing, and live Linux desktop build/parity verification (`inotify` watcher + XDG clipboard).
