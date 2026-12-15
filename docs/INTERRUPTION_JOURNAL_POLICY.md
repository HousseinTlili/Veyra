# Approved Policy: Interruption Journal and Recovery Behavior

**Document Version:** 2.3 (Revised per Owner Safety Review)  
**Ticket:** [GitHub Issue #11: Define interruption journal and recovery behavior](https://github.com/HousseinTlili/Veyra/issues/11)  
**Parent Map:** [GitHub Issue #1: Wayfinder Map](https://github.com/HousseinTlili/Veyra/issues/1)  
**Status:** Approved by project owner on 2026-11-13 — Version 2.3 policy baseline. SQLite in WAL mode with `synchronous=FULL` selected for the production journal in ADR-0002 on 2026-11-13. Issue #15 resolved; Issue #10 selected-stack prototype validation completed; Issue #11 resolved.

---

## Document Changelog
- **Version 2.3:**
  - Specified source handle access mask and revalidation for Category 2 recovery: requires opening source handle requesting `GENERIC_READ | DELETE` (or equivalent `FILE_READ_DATA | FILE_READ_ATTRIBUTES | DELETE` rights) alongside `FILE_SHARE_READ` only; recovery must revalidate source identity directly on that open handle before writing the fresh durable recovery fence.
  - Removed unjournaled "Keep Destination & Archive Journal Entry" in Category 3: prohibited bypassing the durable-terminal-record requirement or silently clearing indefinite retention; resolving the missing source condition strictly requires durably flushing `JOURNAL_RECOVERY_RESOLVED_SOURCE_ABSENT_UNCONFIRMED_DELETION`, while deferral preserves indefinite retention.
  - Reconciled schema, core invariants, and retention rules to guarantee that no recovery action can clear an interrupted job from indefinite retention without a flushed terminal record.
- **Version 2.2:**
  - Specified handle share mode and fresh recovery fence for Category 2 recovery moves: requires reopening source with approved Version 7.1 share mode (`FILE_SHARE_READ` only, strictly excluding `FILE_SHARE_WRITE` and `FILE_SHARE_DELETE`); mandates durably writing and flushing a fresh recovery-attempt pre-disposition fence with current identities and re-verified hash evidence before issuing disposition, prohibiting reliance on stale pre-crash fences.
  - Established "Keep Both Copies" as a durable terminal recovery outcome: reconciled `ITEM_COPIED_SOURCE_REMAINS` schema to require durable flushing (`FlushFileBuffers`) whenever written as a terminal resolution in recovery or following a pre-removal fence; prohibited reporting an interrupted job as resolved until the terminal record is flushed.
  - Added staging file volume and identity tracking: recorded `staging_id` (`VolumeSerialNumber`, `FileId`) when obtainable; mandated that crash cleanup must verify the exact journaled staging object occupies the path before unlinking, preserving the file and prompting for user review if identity is indeterminate or mismatched.
  - Qualified SQLite durability: described `PRAGMA synchronous = FULL` as a per-commit sync request through SQLite's OS/VFS layer (`FlushFileBuffers` on Windows); noted OS and device write-cache flush limitations without claiming physical-media persistence; kept empirical prototype evaluation open.
  - Reconciled schema definitions, recovery categories, retention rules, and open review questions with these invariants.
- **Version 2.1:**
  - Removed post-restart action writing `ITEM_MOVE_COMPLETED` for Category 5 unjournaled moves: volatile in-memory evidence is lost during a crash, leaving the durable journal at `DESTINATION_VERIFIED_SOURCE_DELETE_PENDING`; defined distinct `JOURNAL_RECOVERY_RESOLVED_UNJOURNALED_COMPLETION` record to document user resolution without falsely claiming a verified move completion.
  - Aligned Category 4 with approved Version 7.1 POSIX disposition semantics: removed inaccurate descriptions of deletion waiting for background reader locks to release; restricted recovery to non-destructive inspection, link re-checking, and acknowledgment of uncertainty.
  - Mandated destination hash re-verification: before any recovery action that relies on the destination (completing a move, resolving an unjournaled move, or resolving missing source uncertainty), Veyra must re-read and verify the destination file contents against the journaled BLAKE3 hash evidence. If verification fails, recovery must abort without deleting source or completing the move.
  - Corrected SQLite comparison: clarified that `PRAGMA integrity_check` inspects B-Tree structure and database consistency rather than page checksums; distinguished `synchronous = FULL` (durable per-commit `FlushFileBuffers`) from `synchronous = NORMAL` (checkpoint-only flushing); kept storage engine selection open pending empirical prototype measurements.
  - Reconciled all recovery categories, schema records, retention rules, and review questions with these corrections.
- **Version 2.0:**
  - Resolved missing-source recovery uncertainty: prohibited writing `ITEM_MOVE_COMPLETED` solely on user acknowledgment; defined `JOURNAL_RECOVERY_RESOLVED_SOURCE_ABSENT_UNCONFIRMED_DELETION` to permanently record historical uncertainty.
  - Removed "Force Re-attempt Deletion" for uncertain disposition; restricted recovery to non-destructive inspection, link re-checking, and user-confirmed resolution.
  - Deferred "Revert Move" (destination deletion) pending Issue #5's deletion policy.
  - Replaced assumptions of "100% intact" source with strict requirement that recovery decisions depend on current, revalidated filesystem queries.
  - Corrected journal integrity wording: framing and checksums *detect* torn/invalid records rather than preventing them; mandated verifying the backup copy before truncating corrupt originals; defined bounded frame parsing.
  - Defined staging cleanup narrowly to exact journal-tracked staging files; prohibited broad glob/age sweeps or unreviewed bulk deletion.
  - Replaced custom WAL preference with a neutral, balanced comparison between a custom framed WAL and embedded SQLite WAL across durability, recovery, locking, and dependency costs; left storage selection open for owner review.
  - Clarified that `MoveCompletedUnjournaled` is an in-memory volatile runtime state that cannot be durably written to a failed journal; specified conservative startup recovery behavior.
  - Clarified journal ACL wording: noted that "Current User and Administrators" is not literally user-only; left principal boundaries to Issue #12 security review.
- **Version 1.0:**
  - Initial proposal reconciling interruption journal records with approved Version 7.1 move policy.

---

## 1. Architectural Mission & Core Invariants

In accordance with [AGENTS.md](file:///c:/Users/Houssein/Desktop/Projects/Veyra/AGENTS.md), [docs/FILE_OPERATIONS_SAFETY.md](file:///c:/Users/Houssein/Desktop/Projects/Veyra/docs/FILE_OPERATIONS_SAFETY.md), and the approved [docs/FILE_OPERATIONS_SAFETY_POLICY.md](file:///c:/Users/Houssein/Desktop/Projects/Veyra/docs/FILE_OPERATIONS_SAFETY_POLICY.md) (Version 7.1):

1. **Non-Destructive Recovery Invariant:** Crash recovery must **never blindly repeat destructive actions**. An interrupted operation must never assume that an unverified source deletion can be completed automatically without re-validating physical destination and source states on disk.
2. **Current Filesystem Truth & Destination Hash Invariant:** Recovery choices must depend strictly on verified current filesystem state and the approved Version 7.1 move policy. Recovery must never describe a source file as intact after a crash without re-querying `FileId`, `VolumeSerialNumber`, `LastWriteTime`, `FileSize`, and read accessibility. Crucially, before executing any recovery action that relies on the destination (e.g. completing source deletion, resolving unjournaled moves, or acknowledging missing source), Veyra must re-read and verify destination file contents against the journaled BLAKE3 hash evidence. If the destination cannot be verified against the recorded hash, Veyra must refuse to delete the source or complete the move.
3. **Durable Fencing & Terminal Resolution Invariant:** Destructive source removal must be fenced by durable, flushed journal writes immediately *before* issuing handle disposition and immediately *after* handle closure and verified namespace link removal. In recovery, completing an interrupted move requires reopening the source with the approved access mask (`GENERIC_READ | DELETE` or equivalent `FILE_READ_DATA | FILE_READ_ATTRIBUTES | DELETE`) and `FILE_SHARE_READ` only (strictly excluding write and delete sharing), revalidating identity directly on that open handle, and writing a **fresh recovery-attempt pre-disposition fence** before issuing disposition. Furthermore, any recovery resolution (such as "Keep Both Copies" or user-confirmed missing source) must be committed via a durable, flushed terminal journal record; recovery actions must **never bypass the durable-terminal-record requirement or silently clear indefinite retention**.
4. **Truth in Journaling Invariant:** A journal must never claim an operation is durably complete if its completion record was not flushed to persistent storage. If destination verification and unlinking succeed on disk but the post-removal journal flush fails, this volatile condition is surfaced as `MoveCompletedUnjournaled` in memory during the active session. If the process crashes or restarts, that volatile in-memory evidence is lost and the on-disk journal remains at `DESTINATION_VERIFIED_SOURCE_DELETE_PENDING`. Recovery must not invent completion or write `ITEM_MOVE_COMPLETED` post-restart; it must treat the outcome as uncertain and record any user resolution as a distinct recovery-resolution state.
5. **Conservative Handling of Uncertainty & Staging Identity:** When a journal entry cannot be conclusively verified against filesystem reality (e.g. missing source path without a post-removal commit, corrupted journal records, unmounted storage volumes, or staging path identity mismatches), recovery must **never promise that data is preserved, silently mark the move complete, or unlink unverified objects**. User acknowledgment of a missing source must record a distinct uncertain recovery resolution (`JOURNAL_RECOVERY_RESOLVED_SOURCE_ABSENT_UNCONFIRMED_DELETION`), permanently preserving the historical uncertainty. Staging files must be verified by volume and object identity before cleanup; if identity is indeterminate or mismatched, the object is preserved.
6. **Local-First Privacy:** Journal records contain path and file identity metadata. The journal must reside locally in the user's application data directory, must never be uploaded or shared with remote services, and must be protected by restricted NTFS access permissions.

---

## 2. Storage Technology Evaluation & Storage Model

### 2.1 Storage Location & Security Boundaries
- **Default Path:** `%LOCALAPPDATA%\Veyra\journal\` (Windows 11).
- **Access Control:** The journal directory is created with restricted NTFS security descriptors restricting access to the operating user account and elevated administrators. Because administrative accounts can access local user data, this configuration is not literally "user-only." The exact security principals, token isolation, and least-privilege boundaries remain subject to the project's formal security and threat-model review (Issue #12).
- **Storage Isolation:** Operations journals are segregated from search indexes, thumbnail caches, and temporary files. Indexes are rebuildable; journals are durable safety records.

### 2.2 Storage Technology Comparison: Custom Framed WAL vs. Embedded SQLite
The options below were evaluated in the isolated Issue #15 prototype. The project owner selected SQLite WAL with `synchronous=FULL` in ADR-0002; the comparison remains as decision context, not an open selection.

| Dimension | Option A: Custom Framed Append-Only WAL Stream | Option B: Embedded SQLite (WAL Mode) |
| :--- | :--- | :--- |
| **Durability Settings** | Explicit Win32 `FlushFileBuffers` on critical record boundaries (`DESTINATION_VERIFIED_SOURCE_DELETE_PENDING`, `ITEM_MOVE_COMPLETED`, terminal `ITEM_COPIED_SOURCE_REMAINS`). Requests OS and filesystem buffer flush; physical-media persistence remains subject to disk controller and write-cache behavior. | Controlled via `PRAGMA synchronous = FULL` (issues a per-commit sync request through SQLite's OS/VFS layer, invoking `FlushFileBuffers` on each commit) or `EXTRA`. Note: `PRAGMA synchronous = NORMAL` flushes WAL only at checkpoints, leaving recent commits vulnerable to loss on sudden power failure. Neither mode promises absolute physical-media persistence, which depends on drive write-cache policy and controller guarantees. |
| **Recovery Behavior** | Sequential replay from log start to last verified frame. Trailing partial/torn writes detected via frame length and CRC32/BLAKE3 checksums. | Automatic WAL crash recovery on connection open. Detects B-Tree structural corruption via `PRAGMA integrity_check` (validates database structure, index-to-table consistency, and cell formatting; does not provide native page checksums). |
| **Locking & Concurrency** | Single-writer process model. Simple file locking (`LockFileEx`). Zero database connection concurrency issues. | Multi-reader, single-writer. Potential database file locking issues on non-NTFS volumes, network shares, or if multiple processes connect. |
| **Implementation & Dependencies** | **Zero external dependencies.** Compact code footprint. Requires authoring and rigorously testing custom framing, bounded parsing, and log compaction logic. | Requires bundling SQLite C library or Rust crate (`rusqlite`). Increases binary size and adds external C/unsafe code to the supply chain. |
| **Torn-Write Protection** | Length prefixes and frame checksums **detect** torn writes; they do not prevent them. Corrupt file backed up before truncating uncommitted tail. | SQLite WAL architecture writes page frames with commit markers; torn frames at WAL tail are rolled back automatically on recovery. |
| **Prototyping Needs** | Fuzzing parser resilience against malformed length headers; power-cut simulation during flush; compaction under active operations; measuring flush latency on Windows 11 NVMe. | Measuring per-commit VFS sync latency on Windows 11 NVMe with `PRAGMA synchronous = FULL` for single-item fences; testing WAL behavior across removable drives and unexpected sleep/wake; evaluating drive write-cache flush behavior; comparing throughput against Option A. |

---

## 3. Journal Record Types & Schema

The journal records both job-level metadata and granular per-item state transitions, reconciled with `docs/FILE_OPERATIONS_SAFETY_POLICY.md` (Version 7.1).

### 3.1 Job-Level Record Types
1. **`JOB_QUEUED`:** Records user request intent, source/destination roots, collision policies, and unique `job_id`.
2. **`JOB_STARTED`:** Marks active execution start.
3. **`JOB_PAUSED`:** Explicit user pause or error-induced queue suspension.
4. **`JOB_CANCELLED`:** User-initiated cancellation, recording categorized item summary.
5. **`JOB_COMPLETED`:** Unqualified success (all items durably completed).
6. **`JOB_COMPLETED_WITH_WARNINGS` / `JOB_PARTIAL_COMPLETION`:** Batch finished with skipped items, non-critical metadata loss, `CopiedSourceRemains` items, or recovery-resolved items.

### 3.2 Item-Level Record Types (Reconciled with Policy V7.1)

| Record Type | Trigger Point | Required Record Payload Fields | Flushing Requirement |
| :--- | :--- | :--- | :--- |
| **`ITEM_STAGE_COPY_STARTED`** | Phase 2: Start of stream copy | `job_id`, `item_id`, `source_path`, `source_id` (`VolumeSerialNumber`, `FileId`, `LastWriteTime`, `FileSize`), `target_path`, `staging_path`, `staging_id` (`VolumeSerialNumber`, `FileId` when obtainable on creation) | Buffered |
| **`ITEM_COPY_STAGE_STARTED`** | Start of a user-requested copy item, before creating staging data | `job_id`, `item_id`, `source_path`, `source_identity`, `target_path`, `staging_path`, `source_kind` | **DURABLY FLUSHED** (`synchronous=FULL`) |
| **`ITEM_COPY_STAGE_READY`** | Operation-owned staging root/file has been created | `job_id`, `item_id`, `staging_path`, `staging_identity` (`VolumeSerialNumber`, `FileId` when obtainable) | **DURABLY FLUSHED** (`synchronous=FULL`) |
| **`ITEM_COPY_FILE_VERIFIED`** | One regular file in a copy tree passed full BLAKE3 read-back verification | `job_id`, `item_id`, `relative_path`, `hash_algorithm`, `digest`, `verified_bytes` | Buffered |
| **`ITEM_COPY_DEST_VERIFIED`** | Complete file or directory manifest passed BLAKE3 verification | `job_id`, `item_id`, `manifest_digest`, `verified_file_count`, `verified_bytes` | **DURABLY FLUSHED** (`synchronous=FULL`) |
| **`ITEM_COPY_FINALIZED`** | Staged root was renamed to final target with no-replace semantics | `job_id`, `item_id`, `source_path`, `target_path`, `target_identity` | Buffered |
| **`ITEM_COPY_COMPLETED`** | Pure copy terminal outcome after finalization | `job_id`, `item_id`, `target_path`, `manifest_digest`, `verified_file_count`, `verified_bytes`, `completed_at_ms` | **DURABLY FLUSHED** (`synchronous=FULL`) |
| **`ITEM_COPY_FAILED`** | Copy item failed before creating staging data or after owned staging was safely resolved | `job_id`, `item_id`, `source_path`, `target_path`, `reason_code`, `timestamp_ms` | **DURABLY FLUSHED** (`synchronous=FULL`) |
| **`ITEM_DEST_VERIFIED`** | Phase 4: Full read-back hash check passed | `job_id`, `item_id`, `hash_algorithm` (`BLAKE3`), `source_digest`, `destination_digest`, `verified_bytes` | Buffered |
| **`ITEM_DEST_FINALIZED`** | Phase 5: No-clobber rename succeeded | `job_id`, `item_id`, `final_target_path`, `target_id` (`VolumeSerialNumber`, `FileId`, `LastWriteTime`, `FileSize`) | Buffered |
| **`DESTINATION_VERIFIED_SOURCE_DELETE_PENDING`** | Phase 6 (Initial fence) or Recovery (Fresh fence before re-disposition) | Full `source_id`, full `target_id`, `hash_evidence`, `disposition_type` (`POSIX_SEMANTICS`), `recovery_attempt` (`true`/`false`), `attempt_timestamp` | **DURABLY FLUSHED** (`FlushFileBuffers`) |
| **`ITEM_MOVE_CANCELLED_SOURCE_PRESERVED`** | Phase 7: Cancellation arrives before disposition | `job_id`, `item_id`, `cancellation_timestamp`, `source_revalidated_intact` (`true`), `staging_cleaned` (`true`/`false`) | **DURABLY FLUSHED** (`FlushFileBuffers`) |
| **`ITEM_MOVE_COMPLETED`** | Phase 10: After handle close & verified link removal | `job_id`, `item_id`, `completion_timestamp`, `verified_unlinked` (`true`) | **DURABLY FLUSHED** (`FlushFileBuffers`) |
| **`JOURNAL_RECOVERY_RESOLVED_SOURCE_ABSENT_UNCONFIRMED_DELETION`** | Recovery: User confirms missing source after crash | `job_id`, `item_id`, `resolution_timestamp`, `destination_reverified_hash` (`true`), `source_absence_acknowledged` (`true`) | **DURABLY FLUSHED** (`FlushFileBuffers`) |
| **`JOURNAL_RECOVERY_RESOLVED_UNJOURNALED_COMPLETION`** | Recovery: User resolves unjournaled move after restart | `job_id`, `item_id`, `resolution_timestamp`, `destination_reverified_hash` (`true`), `historical_unjournaled_state_acknowledged` (`true`) | **DURABLY FLUSHED** (`FlushFileBuffers`) |
| **`ITEM_SOURCE_DELETION_PENDING_CONFIRMATION`** | Phase 9: Disposition issued, link removal indeterminate | `job_id`, `item_id`, `source_path`, `handle_closed` (`true`), `namespace_check_result` | **DURABLY FLUSHED** (`FlushFileBuffers`) |
| **`ITEM_COPIED_SOURCE_REMAINS`** | Phase 7/8 (Refusal/failure) or Recovery ("Keep Both Copies") | `job_id`, `item_id`, `reason_code` (`USER_CONVERTED_TO_COPY`, `POSIX_UNSUPPORTED`, `LOCK_VIOLATION`), `source_revalidated_intact` (`true`), `destination_reverified_hash` (`true`), `is_recovery_terminal` (`true`/`false`) | **DURABLY FLUSHED** (`FlushFileBuffers`) when written as a terminal resolution in recovery or resolving an item with an active pre-removal fence; buffered only in clean forward batch execution prior to any pre-removal fence. |
| **`ITEM_ORPHAN_STAGING_PENDING`** | Phase 8 or Recovery: Staging cleanup failed or identity indeterminate | `job_id`, `item_id`, `staging_path`, `staging_id` (`VolumeSerialNumber`, `FileId`), `cleanup_error` | Buffered |

*Note on `MoveCompletedUnjournaled` & Post-Restart Recovery:* If writing or flushing `ITEM_MOVE_COMPLETED` fails, Veyra **cannot durably write an unjournaled record to that same failed journal**. `MoveCompletedUnjournaled` is an in-memory volatile runtime state surfaced in the UI during that active session. If the application crashes or restarts, volatile in-memory knowledge of the unlinking is lost. On-disk, the journal remains halted at `DESTINATION_VERIFIED_SOURCE_DELETE_PENDING`. Post-restart recovery must never write `ITEM_MOVE_COMPLETED` based on lost volatile evidence; any user resolution is recorded via `JOURNAL_RECOVERY_RESOLVED_UNJOURNALED_COMPLETION`.

---

## 4. Retention, Compaction, and Narrow Staging Cleanup

### 4.1 Bounded Retention for Completed Jobs
- **Cleanly Completed Jobs (`JOB_COMPLETED`):**
  - Fully resolved, durably completed operations are proposed to be retained for **7 days by default** (Configurable: *Session only*, *7 days*, *30 days*).
  - This provides users with an audit trail of past moves, copy hashes, and timestamps, after which completed job logs are pruned during startup compaction.
- **Jobs Completed with Warnings / Partial Completion / Resolved Uncertainty:**
  - Retained for **30 days by default** to preserve diagnostic records of skipped files, degraded metadata, unjournaled completions resolved via recovery, "Keep Both Copies" resolutions, or uncertain source absences.

### 4.2 Indefinite Retention for Incomplete & Uncertain Jobs
- **Strict Rule:** Any job containing unresolved records (`DESTINATION_VERIFIED_SOURCE_DELETE_PENDING` without a subsequent durable terminal record, `ITEM_SOURCE_DELETION_PENDING_CONFIRMATION`, `ITEM_ORPHAN_STAGING_PENDING`, or `ITEM_COPY_STAGE_STARTED` without `ITEM_COPY_COMPLETED`/`ITEM_COPY_FAILED`) is **retained indefinitely**.
- Veyra must **never silently purge, auto-truncate, or discard** an interrupted or uncertain journal record. These records remain locked until explicitly resolved through the Recovery UI.
- **Durable Terminal Completion Requirement:** An interrupted job is considered resolved **only when a durable terminal record is successfully flushed to persistent storage** (`ITEM_MOVE_COMPLETED`, `ITEM_COPY_COMPLETED`, `ITEM_COPY_FAILED` when no staging object remains, `ITEM_COPIED_SOURCE_REMAINS` with `is_recovery_terminal = true`, `JOURNAL_RECOVERY_RESOLVED_SOURCE_ABSENT_UNCONFIRMED_DELETION`, or `JOURNAL_RECOVERY_RESOLVED_UNJOURNALED_COMPLETION`). `ITEM_COPY_FINALIZED` without a subsequent durable `ITEM_COPY_COMPLETED` remains unresolved; recovery verifies the target against journaled evidence and never infers durable completion.
- **No Unjournaled Bypass:** No recovery action (including user dismissal, deferral, or archiving) may clear an interrupted job from indefinite retention without successfully flushing one of the defined durable terminal records.

### 4.3 Log Compaction
- Completed operations exceeding the retention threshold are pruned during log compaction. Surviving active/unresolved records are written into a fresh compacted journal file that atomically replaces the old log.

### 4.4 Narrow Staging Cleanup Policy & Object Identity Verification
- **Narrow Tracking:** Staging cleanup must strictly target **exact, journal-tracked, operation-owned staging files** identified by `job_id`, `item_id`, full path (`<target_dir>/.veyra-partial-<job_id>-<item_id>.tmp`), and recorded staging identity (`staging_id`: `VolumeSerialNumber`, `FileId`).
- **Pre-Cleanup Object Identity Verification:** Before removing a staging file after an interruption or crash:
  1. Veyra opens the staging path and queries its current filesystem identity (`VolumeSerialNumber`, `FileId`, and creation/write timestamps).
  2. It verifies that the exact journaled staging object still occupies that path.
  3. If identity cannot be established (e.g. filesystem does not support queryable FileIds, handle open fails with access denied), or if the path now resolves to a different object (`FileId` mismatch, indicating the staging file was replaced or recreated by another process or external application), Veyra **must NOT unlink the file**. It must preserve the file intact on disk, flag `RecoveryStagingIdentityMismatch` or `RecoveryStagingIdentityIndeterminate`, and prompt the user for manual review.
- **No Loose Sweeps:** Veyra **must NOT perform broad directory sweeps by glob pattern alone** (e.g. `rm *.tmp`) or age-based heuristics. Loose sweeps risk deleting temporary files belonging to concurrently running operations or external applications.
- **No Unreviewed Bulk Deletion:** Tracked orphan staging files must be reviewed and confirmed for removal in the Recovery UI.

---

## 5. Handling Malformed, Stale, and Inconsistent Records

### 5.1 Malformed or Corrupted Records & Bounded Parsing
1. **Detection, Not Prevention:**
   - Framing headers, length prefixes, and payload checksums (CRC32/BLAKE3) **detect** partial sector writes, torn frames, and bit corruption; they do **not** prevent torn writes during power loss.
2. **Bounded Frame Parsing:**
   - The journal parser enforces an explicit **maximum frame size limit (e.g. 2 MB)**. If a corrupt length prefix exceeds this limit, parsing halts immediately, preventing runaway memory allocation or out-of-memory crashes.
3. **Backup Verification Prior to Truncation:**
   - When an invalid frame or checksum failure is encountered, Veyra **must preserve the corrupt original journal file intact until a verified, byte-exact backup copy (`journal.corrupt.<timestamp>.bak`) has been successfully written and flushed to disk**.
   - Only after confirming that the backup copy exists and is readable does Veyra truncate the active log file to the last valid frame boundary.
   - The corruption event is logged and surfaced as `JournalCorruptionDetected`.

### 5.2 Stale Records & Inaccessible Volumes
1. **Stale Records:**
   - Journal records with timestamps exceeding 7 days are labeled **Stale Interruption** in the Recovery UI, warning the user that external disk changes may have occurred.
2. **Inaccessible / Offline Volumes:**
   - If the recorded source or destination volume is offline (unmounted drive, disconnected USB, or unreachable network share), Veyra **must NOT attempt recovery actions or mark records failed**.
   - It marks the state as `VolumeOfflineRecoveryDeferred` and informs the user that recovery is deferred until the volume is reattached.

### 5.3 Inconsistent Records (Filesystem Reality Contradicts Journal)
When physical filesystem queries contradict journal records:
- **Contradiction A: Destination Missing, Altered, or Hash Mismatch:**  
  Journal indicates destination was finalized, but destination file is missing, altered, FileId changed, or full read-back BLAKE3 hash check fails to match the journaled digest.  
  *Action:* Inviolable rule: **Never delete source.** Flag `RecoveryAbortedDestinationInvalid`. Require manual inspection; never mark move completed or resolved.
- **Contradiction B: Source Path Missing Without Post-Removal Commit:**  
  Journal has `DESTINATION_VERIFIED_SOURCE_DELETE_PENDING`, destination is intact and verified against hash evidence, but source path is missing.  
  *Action:* **Do not infer deletion succeeded.** Flag `RecoveryUncertainSourceMissing`.
- **Contradiction C: Destination and Source Both Intact with Matching Fingerprints:**  
  Journal has `DESTINATION_VERIFIED_SOURCE_DELETE_PENDING`, destination is intact and verified against hash evidence, and source is intact on disk.  
  *Action:* Flag `RecoveryInterruptedSourceRemains`. Do not blindly delete source; require user choice.
- **Contradiction D: Staging Object Identity Mismatch or Indeterminate:**  
  Journal indicates staging file was created at `<staging_path>`, but filesystem query reveals a different `FileId` or identity cannot be established.  
  *Action:* **Never unlink the file.** Flag `RecoveryStagingIdentityMismatch` or `RecoveryStagingIdentityIndeterminate`. Preserve the file and require user review.

---

## 6. Recovery Interface & User Choices After Interruption

On application startup, if unclosed, interrupted, or uncertain journal records exist, Veyra displays a **persistent, non-blocking Interruption Recovery Banner** in the main window.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│ ⚠️ Interrupted Operations Detected                                          │
│ 1 move operation was interrupted during system shutdown.                    │
│ [ Review & Recover ]                                            [ Defer ]   │
└─────────────────────────────────────────────────────────────────────────────┘
```

- **Non-Blocking & Deferrable:** Users can click **Defer** to dismiss the banner from immediate view without losing the warning. The banner remains accessible in the Operation Manager toolbar until safety-critical interrupted moves are explicitly resolved.

The Recovery Manager presents an itemized audit of all interrupted items, grouped by safe recovery choices:

```
┌─────────────────────────────────────────────────────────────────────────────┐
│ Operation Recovery Manager — Job #1042 (Cross-Volume Move)                  │
├─────────────────────────────────────────────────────────────────────────────┤
│ Destination: D:\Archive\project_data.zip (Re-verified against BLAKE3 hash) │
│ Source:      C:\Users\...\project_data.zip                                 │
│ Interruption State: DESTINATION_VERIFIED_SOURCE_DELETE_PENDING              │
│ Physical Check:     Destination hash verified; Source revalidated intact.   │
├─────────────────────────────────────────────────────────────────────────────┤
│ Available Actions:                                                          │
│                                                                             │
│  ○ [Recommended] Complete Move (Safely delete verified source file)         │
│    Reopens source with GENERIC_READ | DELETE and FILE_SHARE_READ only,      │
│    revalidates handle identity, flushes fresh recovery pre-disposition fence,│
│    and unlinks source via POSIX disposition.                                │
│                                                                             │
│  ○ Keep Both Copies (Convert to Verified Copy — Durable Terminal Action)   │
│    Leaves both C: and D: files intact. Durably flushes terminal record.     │
│                                                                             │
│  Note: Reverting/discarding the destination file is deferred pending        │
│  Issue #5's deletion policy.                                                │
├─────────────────────────────────────────────────────────────────────────────┤
│ [ Apply Selected Action ]                              [ Defer Resolution ] │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 6.1 Mandatory Destination Re-Verification Pre-Condition

Before executing ANY recovery workflow that relies on the destination file (specifically completing a move by deleting the source in Category 2, resolving an uncertain missing source in Category 3, or resolving an unjournaled move in Category 5), Veyra **must re-read the destination file and verify its BLAKE3 hash against the journaled `hash_evidence`**:
1. **Verification Failure:** If the destination file is missing, truncated, unreadable, has an altered `FileId`, or produces a hash mismatch, recovery must **immediately abort** and flag `RecoveryAbortedDestinationInvalid`.
2. **Absolute Safety Guard:** Veyra must **never delete the source file**, must **never complete the move**, and must **never mark the record resolved as successful** if destination contents cannot be conclusively re-verified against the original journal digest.

---

### 6.2 State-Specific Recovery Workflows

#### Category 1: Interrupted During Copy / Staging (`ITEM_STAGE_COPY_STARTED`)
- **Condition:** Crash occurred while data was being copied to the `.veyra-partial-*.tmp` staging file. Destination was never finalized; source was never marked for deletion.
- **Physical Reality:** Destination is incomplete. Source presence and identity must be revalidated by querying current `FileId`, `VolumeSerialNumber`, `LastWriteTime`, and `FileSize`.
- **Pre-Cleanup Verification:** Before unlinking any staging file, Veyra queries the staging path's current `VolumeSerialNumber` and `FileId`. If identity matches the journaled `staging_id`, cleanup may proceed. If identity cannot be established or points to a different object, Veyra preserves the file, flags `RecoveryStagingIdentityMismatch`, and prompts for manual user review.
- **Offered Choices:**
  1. **Clean Up Verified Staging & Resume (Recommended):** Unlinks the verified journal-tracked staging object and restarts the copy/move.
  2. **Discard Verified Staging & Cancel:** Unlinks the verified journal-tracked staging object and cancels the operation. Source remains untouched.
  3. **Preserve for Inspection (If Identity Mismatch / Indeterminate):** Leaves file intact for user review if object identity cannot be verified.

#### Category 2: Destination Verified, Source Intact (`RecoveryInterruptedSourceRemains`)
- **Condition:** Crash occurred after pre-removal journal commit, but before disposition was issued on the source handle (or handle was closed without disposition).
- **Physical Reality & Pre-Condition:** Destination contents are fully re-read and verified against the journaled BLAKE3 hash. Source presence and identity are revalidated intact against the journal fingerprint (`FileId`, `VolumeSerialNumber`, `LastWriteTime`, `FileSize`).
- **Offered Choices:**
  1. **Complete Move (Recommended):**
     - **Handle Reopening Policy:** Re-opens the source handle requesting the approved Version 7.1 access mask: `GENERIC_READ | DELETE` (or the equivalent documented Win32 rights: `FILE_READ_DATA | FILE_READ_ATTRIBUTES | DELETE`) with `dwShareMode = FILE_SHARE_READ` strictly, with **no write sharing (`FILE_SHARE_WRITE`) and no delete sharing (`FILE_SHARE_DELETE`)**. If another process holds an open writer or deleter handle, Veyra safely refuses and reports `CopiedSourceRemains`.
     - **Handle Revalidation Pre-Condition:** Recovery **must query and revalidate source object identity (`FileId`, `VolumeSerialNumber`, `LastWriteTime`, `FileSize`) directly on that open handle** (via `GetFileInformationByHandleEx`) and re-verify destination contents against the journaled BLAKE3 hash **before writing its fresh durable fence**.
     - **Durable Recovery Pre-Disposition Fence:** Only after identity revalidation on the open handle and destination hash re-verification succeed, Veyra **must durably write and flush a fresh recovery-attempt pre-disposition fence record** (`DESTINATION_VERIFIED_SOURCE_DELETE_PENDING` with current verified identities, re-verified hash evidence, `recovery_attempt = true`, and updated `attempt_timestamp`) via Win32 `FlushFileBuffers`. Veyra **must never rely on the stale pre-crash fence alone**, because that pre-crash fence recorded a previous handle session and pre-crash timestamps.
     - **Disposition & Verification:** Only after the fresh fence is durably flushed to persistent storage does Veyra issue POSIX disposition (`FILE_DISPOSITION_FLAG_POSIX_SEMANTICS`) on the verified open handle, close the handle, verify namespace link unlinking via `FileId`, and durably flush `ITEM_MOVE_COMPLETED`.
  2. **Keep Both Copies (Durable Terminal Outcome):**
     - Retains both files intact.
     - Durably writes and flushes `ITEM_COPIED_SOURCE_REMAINS` to persistent storage via `FlushFileBuffers` (recording `reason_code = USER_CONVERTED_TO_COPY`, `source_revalidated_intact: true`, `destination_reverified_hash: true`, `is_recovery_terminal: true`).
     - **Terminal Resolution Guard:** Veyra **must NOT report the interrupted job as resolved or dismiss the recovery state until this terminal record is successfully flushed to disk**. If writing or flushing fails, the job remains in the recovery banner.
  3. *Deferred Action:* Deleting the destination file ("Revert Move") is **deferred pending the approved deletion policy in Issue #5**.

#### Category 3: Destination Verified, Source Path Missing (`RecoveryUncertainSourceMissing`)
- **Condition:** Journal has `DESTINATION_VERIFIED_SOURCE_DELETE_PENDING`, destination contents are fully re-read and verified against the journaled BLAKE3 hash, but source path does not exist on disk.
- **Physical Reality:** Source file is missing, but post-removal journal commit was never flushed. Source may have been unlinked just before crash, or moved/deleted externally.
- **Durable Terminal Requirement:** Recovery must strictly adhere to the durable-terminal-record requirement. An interrupted job cannot be cleared from indefinite retention by unjournaled archiving, dismissal, or assumption of completion.
- **Offered Choices:**
  1. **Acknowledge Missing Source & Resolve Job (Record Uncertainty — Recommended):** User confirms the source path is missing and destination hash is verified. Veyra does **NOT** write `ITEM_MOVE_COMPLETED`. It durably flushes:  
     `JOURNAL_RECOVERY_RESOLVED_SOURCE_ABSENT_UNCONFIRMED_DELETION`  
     permanently documenting that the destination is verified while source deletion could not be confirmed by Veyra. Only after this terminal record is successfully flushed is the job considered resolved and moved to the 30-day retention compaction window.
  2. **Defer Resolution (Maintain Indefinite Retention):** Leaves the interrupted operation unresolved in the Recovery Manager. In accordance with Section 4.2, the job remains in indefinite retention and is never silently archived, auto-truncated, or cleared without an explicit durable terminal record.

#### Category 4: Uncertain Pending Deletion (`RecoveryUncertainDeletionPending`)
- **Condition:** Source disposition (`FILE_DISPOSITION_FLAG_POSIX_SEMANTICS`) was issued and the handle closed, but namespace link removal could not be conclusively verified (e.g. filesystem query error, volume offline, file ID query ambiguity, or process interrupted before namespace check).
- **Physical Reality & Semantics:** Under Version 7.1 POSIX disposition semantics, the namespace link is unlinked immediately when the disposition handle closes; external reader handles do not keep the namespace link alive. If namespace verification was indeterminate, it is due to query failure or filesystem limitations, not background reader locks.
- **Policy Rule:** Veyra must **never assume deletion succeeded**, nor describe deletion as waiting for reader locks to release. Recovery permits non-destructive inspection only and preserves uncertainty where supported verification cannot establish the result.
- **Offered Choices:**
  1. **Inspect Source Location:** Opens source path in Veyra or File Explorer to inspect current namespace state without modifying files.
  2. **Re-check Namespace Link Status:** Issues a non-destructive query to re-verify whether the original `FileId` link remains at the source path. If verification remains indeterminate, the status remains uncertain.
  3. **Acknowledge Uncertainty & Defer:** Acknowledges disposition was requested; Veyra does **not** repeat destructive actions while disposition outcome remains uncertain.

#### Category 5: Interrupted Unjournaled Completion (Post-Restart Recovery)
- **Condition:** Unlink verification succeeded on disk during the prior session, but post-removal journal flush failed before the process crashed or restarted (surfaced in memory as `MoveCompletedUnjournaled`).
- **Post-Restart Reality:** The volatile in-memory evidence of successful unlinking is **completely lost upon crash/restart**. On-disk, the persistent journal remains halted at `DESTINATION_VERIFIED_SOURCE_DELETE_PENDING`. Post-restart recovery sees a verified destination and an absent source path, but cannot determine from disk alone whether Veyra unlinked the file or if an external actor removed it.
- **Policy Rule:** Veyra **must NOT write `ITEM_MOVE_COMPLETED` post-restart** based on evidence held only in memory before the crash. Recovery must keep the outcome uncertain.
- **Offered Choices:**
  1. **Acknowledge Historical Completion & Resolve Record:**
     First, destination contents are re-read and verified against the journaled BLAKE3 hash. If verified, the user can review the unjournaled operation history and confirm resolution. Veyra durably flushes:  
     `JOURNAL_RECOVERY_RESOLVED_UNJOURNALED_COMPLETION`  
     permanently recording that the user resolved the item with a verified destination, while preserving the historical fact that completion was never durably journaled prior to the crash. Veyra does **NOT** write `ITEM_MOVE_COMPLETED`. The job is not reported resolved until this record flushes.
  2. **Review Operation Diagnostics & Defer:** Displays full journal history and timestamps for manual inspection without resolving the record.

#### Category 6: Orphan Staging Cleanup Pending (`ITEM_ORPHAN_STAGING_PENDING`)
- **Condition:** Exact journal-tracked staging file cleanup failed during cancellation or abort.
- **Pre-Cleanup Verification:** Before retrying cleanup, Veyra queries the staging path's `VolumeSerialNumber` and `FileId`. If identity does not match the journaled `staging_id` or cannot be established, the file is preserved on disk and surfaced for manual review.
- **Offered Choices:**
  1. **Retry Staging Cleanup (Verified Object Only):** Re-attempts unlinking the verified journal-tracked staging object.
  2. **Dismiss & Keep Staging File:** Leaves staging file in place for manual inspection.

---

## 7. Owner Decisions and Follow-Up

The project owner approved this policy baseline and the following recommendations on 2026-11-13:

- **Journal storage engine:** Use embedded SQLite in WAL mode with `PRAGMA synchronous=FULL` for durable journal commits, as recorded in [ADR-0002](adr/0002-journal-storage.md). This owner decision follows the Issue #15 prototype and audit; it does not claim immunity to OS or device failures that violate flush guarantees.
- **Retention:** Retain cleanly completed jobs for 7 days by default, configurable to session-only, 7 days, or 30 days. Retain warning and recovery-resolved jobs for 30 days by default. Keep unresolved jobs indefinitely until a durable terminal record is flushed.
- **Recovery UI:** Use a persistent, non-blocking banner with deferral. Deferral must not dismiss or clear unresolved records.
- **Staging cleanup:** Restrict cleanup to exact journal-tracked staging files with verified object identity. Require review/confirmation; no broad glob or age-based sweeps. Preserve files when identity is unavailable or mismatched.

The completed Issue #15 prototype and audit remain isolated under `.scratch/journal-spike/`; they are evidence only and are not production code. Implementation must follow the selected SQLite durability mode and the invariants in this policy.
