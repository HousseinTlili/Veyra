# Veyra — Architecture Proposal

## 1. Status

The project owner selected Tauri 2 + React/TypeScript + Rust in ADR-0001. The high-level stack is approved; detailed module boundaries and performance budgets remain subject to the focused prototypes and subsequent owner review.

## 2. Selected technology direction

| Layer | Selected direction | Status |
|---|---|---|
| Desktop shell | Tauri 2 | Owner selected; Issue #10 prototype validation completed |
| Frontend | React + TypeScript | Owner selected; Issue #10 prototype validation completed |
| Core services | Rust | Owner selected |
| UI/backend boundary | Tauri commands and events | Selected direction; exact contracts remain open |
| Local metadata/index | SQLite | Candidate |
| Alternative | GPUI | Not selected; reconsider only if selected-stack prototype reveals a material capability gap |

## 3. Required system boundaries

### Frontend

Owns presentation and interaction state:
- Navigation display and view state.
- Tabs and active-pane state.
- Selection and user input.
- Operation queue visualization.
- Progress, errors, and confirmations.

The frontend must not independently manipulate the filesystem.

Opening a selected file with its OS-assigned application is an explicit user action through Tauri's Opener plugin. The Opener capability is scoped to filesystem paths because Veyra can browse user-selected locations on any mounted volume; UI code must call it only from an explicit Open action, never for file content, previews, or navigation.

### Backend/core

Owns:
- Filesystem access and path semantics.
- File and directory enumeration.
- Operation validation and execution.
- Operation lifecycle and journaling.
- Search and index maintenance.
- Preview/conversion provider boundaries.
- Platform-specific behavior through adapters.

### Platform adapters

Keep OS-specific behavior behind interfaces. Windows is the first target. Linux adapters are a later milestone. Do not assume that semantics such as trash, links, permissions, file identity, notifications, or rename atomicity are identical across filesystems.

## 4. Proposed logical modules

- `app-shell`: startup, windows, menus, settings, lifecycle.
- `navigation`: drives, locations, breadcrumbs, tabs, recent/pinned paths.
- `filesystem-core`: metadata, enumeration, path handling, platform-neutral types.
- `operation-manager`: create, rename, copy, move, delete, conflict handling, cancellation.
- `operation-journal`: durable operation records and restart recovery.
- `search-engine`: queries, indexing, incremental updates, filters, ranking.
- `preview-engine`: safe preview providers.
- `conversion-engine`: local tool/library adapters.
- `security-engine`: vault integration and key lifecycle boundaries.
- `platform-windows`: Windows-specific APIs and behavior.
- `observability`: structured diagnostics and performance measurements.

Do not create a separate crate/package for every conceptual module automatically. Extract modules when they have a meaningful dependency, testing, or ownership boundary.

## 5. Possible repository structure

~~~~text
veyra/
├── AGENTS.md
├── README.md
├── docs/
│   ├── PRODUCT_VISION.md
│   ├── PRODUCT_REQUIREMENTS.md
│   ├── UX_DIRECTION.md
│   ├── ARCHITECTURE.md
│   ├── FILE_OPERATIONS_SAFETY.md
│   ├── SEARCH_AND_INDEXING.md
│   ├── SECURITY_AND_PRIVACY.md
│   ├── PERFORMANCE_AND_TESTING.md
│   ├── ROADMAP.md
│   ├── IMPLEMENTATION_TASK_TEMPLATE.md
│   └── decisions/
├── apps/
│   └── desktop/
├── crates/
│   └── (add only justified modules)
└── tests/
    ├── integration/
    ├── performance/
    └── fault-injection/
~~~~

## 6. Data and persistence principles

- Keep the filesystem as the source of truth.
- Treat indexes and caches as derived, rebuildable data.
- Persist the minimum metadata needed for selected product features.
- Define schema versions and migrations before relying on a local database.
- Avoid storing sensitive paths or file contents unnecessarily.
- Do not hold unbounded directory listings or search results in memory.
- Make background work bounded, cancellable, and observable.

## 7. Focused prototype validation after stack selection

Issue #10's selected-stack prototype is complete. It exercised dual-pane interaction, large synthetic directories, virtualization, filtering, keyboard navigation, RTL layout, error reporting, and chunked Tauri Channel delivery. The follow-up evidence supports Tauri as viable for the tested Windows 11 workloads; it is not a comparative framework benchmark and does not set performance budgets. See `.scratch/spike/TAURI_REACT_CHUNKED_AUDIT_REPORT.md`.

The prototype measured first-batch render ticks at 33.8 ms median for 50,000 entries per pane and 43.5 ms median for 75,000 entries per pane with 200-item initial batches. These are exploratory measurements from three runs per condition on one Windows 11 Insider workstation. They do not guarantee physical presentation timing or performance on other hardware. Use incremental/chunked delivery and virtualization for large listings; measure the actual end-to-end behavior in production implementation.

Do not implement vaults, broad conversion, cloud integrations, or AI during this spike.
