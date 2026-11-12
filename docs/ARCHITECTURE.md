# Veyra — Architecture Proposal

## 1. Status

This is a **proposed architecture**. Do not treat the framework or module structure as final until the technical spike is complete and ADR-0001 is approved.

## 2. Candidate technology direction

| Layer | Candidate | Status |
|---|---|---|
| Desktop shell | Tauri 2 | Candidate |
| Frontend | React + TypeScript | Candidate |
| Core services | Rust | Candidate |
| UI/backend boundary | Tauri commands and events | Candidate |
| Local metadata/index | SQLite | Candidate |
| Alternative worth evaluating | GPUI | Evaluate only if useful evidence justifies it |

## 3. Required system boundaries

### Frontend

Owns presentation and interaction state:
- Navigation display and view state.
- Tabs and active-pane state.
- Selection and user input.
- Operation queue visualization.
- Progress, errors, and confirmations.

The frontend must not independently manipulate the filesystem.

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

## 7. Technical spike before architecture lock

The spike must:
1. Build a minimal desktop window using each candidate worth comparing.
2. Enumerate a representative directory asynchronously.
3. Render the first entries incrementally.
4. Support basic navigation and selection.
5. Measure startup, first-visible time, enumeration, scroll responsiveness, and memory.
6. Record development, packaging, accessibility, and platform integration trade-offs.
7. Produce a written recommendation and update ADR-0001.

Do not implement vaults, broad conversion, cloud integrations, or AI during this spike.
