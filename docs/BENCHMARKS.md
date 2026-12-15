# Veyra Performance Baseline Benchmarks

Measured release-mode baseline numbers collected directly from Veyra's synthetic benchmark harness ([bench_100k.rs](file:///c:/Users/Houssein/Desktop/Projects/Veyra/src-tauri/examples/bench_100k.rs)) per `AGENTS.md` §7.

> [!NOTE]
> These figures measure Veyra's own Rust backend modules on synthetic disposable fixtures under `std::env::temp_dir()`. No claims are made comparing Veyra to Windows File Explorer or other file managers.

## Environment & Test Conditions

- **OS:** Microsoft Windows NT `10.0.26300.0` (Windows 11)
- **Logical Processors:** 20
- **Filesystem / Volume:** `C:\` (`Fixed NTFS`)
- **Build Profile:** Cargo `release` (`opt-level = 3`, `lto = true`, `codegen-units = 1`, `panic = "abort"`)
- **Measurement Date:** 2026-12-13 / 2026-12-14
- **Conditions:** Fixtures created dynamically in `%LOCALAPPDATA%\Temp\veyra-bench-suite-*` immediately before measurement (OS filesystem cache warm for recently written directory blocks, cold SQLite database connection on first open, with Windows real-time AV active on local temp directory).

## Dataset Shapes

1. **`flat_10k`:** 10,000 small regular files in a single flat folder.
2. **`tree_100k`:**
   - 100 sub-folders (`dept_000`–`dept_099`) × 1,000 files each (`.txt`, `.md`, `.rs`, `.json`, `.log`)
   - 2 exact duplicate 4 KB binary files (`archive_a.bin`, `archive_b.bin`)
   - 1 synthetic excluded dependency tree (`app/node_modules/pkg/index.js`, 8 KB)
   - Total on disk: **100,003 files** across **103 directories** (`100,103` searchable non-excluded entries when excluding `node_modules`).

## Post-Optimization Measured Results (Before vs After)

After inspecting the initial baseline, Veyra eliminated redundant per-entry `fs::symlink_metadata` calls inside directory iteration loops in favor of zero-syscall `DirEntry::metadata()` (preserving `FILE_ATTRIBUTE_REPARSE_POINT` and `FILE_ATTRIBUTE_HIDDEN` checks without following symlinks/junctions), increased FTS5 insert transaction batching from `500` to `5,000` rows, and set `PRAGMA cache_size = -32000` (32 MB cache).

| Benchmark | Condition | Metric | Before | After |
| :--- | :--- | :--- | :--- | :--- |
| **Directory Enumeration (`flat_10k`)** | Cold pass | Time to first 200 entries | `10.04 ms` | **1.33 ms** |
| **Directory Enumeration (`flat_10k`)** | Cold pass | Full 10,000-entry listing | `420.16 ms` | **14.44 ms** |
| **Directory Enumeration (`flat_10k`)** | Warm pass | Time to first 200 entries | `9.26 ms` | **1.37 ms** |
| **Directory Enumeration (`flat_10k`)** | Warm pass | Full 10,000-entry listing | `443.47 ms` | **11.31 ms** |
| **SQLite FTS5 Trigram Index (`tree_100k`)** | Cold DB build | Full index of 100,103 entries | `37.08 s` (`2,700/s`) | **8.49 s** (`11,784/s`) |
| **FTS5 Trigram Query (`tree_100k`)** | Cold query (`doc_042_0777`) | Exact hit latency | `25.79 ms` | **6.32 ms** |
| **FTS5 Trigram Query (`tree_100k`)** | Warm (20 queries w/ filters) | `p50` / `p95` / `max` latency | `22.72 / 45.22 / 47.55 ms` | **4.13 / 8.59 / 9.00 ms** |
| **Space Lens (`tree_100k`)** | Iterative DFS | 100,003 files / 103 dirs | `8,772 ms` | **52 ms** |
| **Dev-Artifact Cleanup Scan (`tree_100k`)** | Iterative DFS | 100,003 files, 1 candidate | `6,425 ms` | **57 ms** |
| **3-Stage BLAKE3 Duplicate Finder (`tree_100k`)** | `min_size_bytes = 1024` | 100,003 files, 1 confirmed group | `2,164 ms` | **50 ms** |

## Observations

1. **Zero-Syscall Directory Iteration (`DirEntry::metadata`):** On Windows NTFS, `FindNextFileW` already populates `WIN32_FIND_DATAW` attributes and file sizes during directory enumeration; eliminating per-entry `symlink_metadata` syscalls reduced 100k-file scans (`Space Lens`, `Cleanup`, `Duplicates`) from multi-second runs (`2.16–8.77 s`) to `50–57 ms`.
2. **FTS5 Batching & Query Latency:** Batching `5,000` rows per SQLite transaction raised FTS5 trigram indexing throughput to `11,784 entries/s` and held filtered queries under `9 ms` (`p95 = 8.59 ms`) at 100,103 entries.

## Reproducing Locally

```powershell
cargo run --release --example bench_100k --manifest-path src-tauri/Cargo.toml
```

The binary automatically removes its temporary directory on exit.
