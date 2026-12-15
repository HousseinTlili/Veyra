# ADR-0002 — Interruption Journal Storage

- **Status:** Accepted by project owner
- **Date decided:** 2026-11-13
- **Decision owner:** Project owner
- **Scope:** Durable storage engine for operation journal records

## Context

The interruption journal is a safety record used to recover file operations after interruption. Its required behavior includes durable pre-disposition fences, durable terminal outcomes, bounded recovery, and conservative handling of incomplete or corrupt records.

Issue #15 compared an isolated custom framed append-only WAL prototype with embedded SQLite in WAL mode using `synchronous=FULL`. The audit reproduced the reported calculations and clarified that the sustained throughput advantage for the custom WAL narrowed from about 51% at 1,000 items to about 6% at 3,000 items. It also identified custom-WAL production gaps, including process locking, concurrent append handling, streaming compaction, and the handling of corruption before the tail.

The prototype and audit are evidence about those implementations on the recorded Windows 11 Insider/NVMe setup. They do not establish universal performance, prove physical power-loss durability, or measure a production Rust implementation.

## Decision

Use **embedded SQLite in WAL mode with `PRAGMA synchronous=FULL`** for Veyra's operation journal.

Every policy-required durable fence or terminal record must be committed in a transaction with `synchronous=FULL` active. Buffered records may be grouped in transactions only where the journal policy permits. Database initialization, transaction boundaries, recovery, checkpointing, and any schema evolution must preserve the policy's durable-record invariants.

## Rationale

- The journal's correctness and recoverability outweigh the custom prototype's limited measured throughput and storage advantages.
- SQLite supplies a mature transactional storage and WAL recovery implementation, reducing the amount of custom persistence and repair logic Veyra must own.
- `synchronous=FULL` is required for durable WAL commits; `NORMAL` is not an acceptable substitute for policy-required fences.
- The selected mode requests synchronization through SQLite's VFS/operating-system layer. It does not promise survival if the OS, driver, controller, or device fails to honor flush requests.

## Consequences

- Add and review the SQLite binding/dependency as a separate implementation change under the project's dependency policy; this ADR does not itself add a dependency or production code.
- Keep the custom WAL prototype under `.scratch/journal-spike/` for provenance only; do not carry it into production.
- Benchmark actual Rust integration and validate transaction/fence semantics before setting performance budgets.
- Test process-crash recovery and policy-required terminal outcomes using disposable fixtures. Do not claim physical power-loss guarantees from process-termination tests.
- Revisit this ADR only if implementation evidence reveals a material correctness, maintenance, or performance problem and the owner approves a change.

## Evidence

- `.scratch/journal-spike/JOURNAL_SPIKE_REPORT.md`
- `.scratch/journal-spike/JOURNAL_AUDIT_REPORT.md`
- `.scratch/journal-spike/raw_benchmark_results.json`
- [GitHub Issue #15](https://github.com/HousseinTlili/Veyra/issues/15)
