# Approved Policy: Veyra Safe Copy and Move Semantics

**Document Version:** 7.1 (Post-Disposition Cancellation & Unjournaled Completion Reconciliation)  
**Ticket:** [GitHub Issue #4: Define safe copy and move semantics](https://github.com/HousseinTlili/Veyra/issues/4)  
**Status:** Approved by project owner on 2026-11-13 — Policy Specification Only (ADR-0001 was approved on 2026-11-13; Issue #10 selected-stack prototype validation completed; Issue #4 resolved).

---

## Document Changelog
- **Version 7.1:**
  - Reconciled post-disposition cancellation with journal commit failures consistently across lifecycle, cancellation, and recovery sections:
    - If unlink verification succeeds and `ITEM_MOVE_COMPLETED` flushes durably, report completed.
    - If unlink verification succeeds but the post-removal journal flush fails, report `MoveCompletedUnjournaled` and do not claim durable completion.
    - If unlink verification is indeterminate, report `SourceDeletionPendingConfirmation`.
  - Updated batch cancellation summary to explicitly categorize completed (durable), completed (unjournaled), safely aborted, uncertain pending, and unprocessed items.
- **Version 7.0:**
  - Defined durable terminal journal outcome (`ITEM_MOVE_CANCELLED_SOURCE_PRESERVED`) when cancellation occurs after the pre-removal record is flushed but before source disposition is marked, with conservative crash recovery.
  - Qualified source namespace verification by `FileId` in accordance with Microsoft documentation; scoped conclusive link removal to filesystems with stable identity guarantees; defined handling for inaccessible/unmounted volumes and reparse points.
  - Defined explicit reporting and recovery when disposition and namespace unlink succeed but post-removal journal commit fails (`MoveCompletedUnjournaled`).
- **Version 6.0:**
  - Defined safe cancellation boundary before POSIX disposition; established point-of-no-return semantics post-disposition.
  - Required source `FileId` verification to prevent recreated files from masquerading as preserved sources.
  - Prohibited false "No data was lost" claims on batch cancellation whenever uncertain items exist.
- **Version 5.0:**
  - Mandated handle-based POSIX disposition; prohibited standard disposition fallback.
  - Mandated pre-disposition safe refusal (`CopiedSourceRemains`) if the source filesystem does not support POSIX disposition.
  - Added distinct uncertain outcome `SourceDeletionPendingConfirmation`.
  - Scoped same-volume atomic rename strictly to supported filesystems/APIs with safe refusal fallback.

---

## 1. Core Invariants & Architectural Principles

1. **Absolute Source Preservation:** A cross-volume move is an independent staged copy followed by a verified source deletion. Under no circumstances is the source file modified, truncated, or removed until:
   - The destination copy has been fully written and flushed.
   - The destination copy has passed a full read-back hash check against the source hash.
   - The destination has been finalized via a verified no-clobber rename.
   - The verified source object has been kept continuously stable on the same handle and deleted through verified handle-based POSIX disposition.
2. **Default Full Destination Read-Back Hash Check:** Calling `FlushFileBuffers` plus file-size or spot checks does not prove byte-level integrity, nor does it guarantee physical-media persistence. A full destination read-back and cryptographic hash check against the source hash is the mandatory default verification policy required before any source item may be removed.
3. **Truth in Reporting & Refusal Before Disposition:**
   - A partial batch must never be reported as successful.
   - If destination verification and finalization succeed but safe source namespace removal cannot be confirmed for that filesystem, Veyra must **refuse source removal before marking disposition** and explicitly report that the verified destination exists while the source remains (`CopiedSourceRemains`).
   - If disposition was marked but namespace removal cannot be confirmed, Veyra must record a distinct uncertain state (`SourceDeletionPendingConfirmation`); it must **never promise that the source will remain or silently mark the move complete**.
   - If disposition and unlinking succeed on disk but the post-removal journal commit fails, Veyra must **never claim the operation is durably complete**; it must report `MoveCompletedUnjournaled`.
4. **Deterministic Cancellation Boundaries Around Disposition:**
   - Before disposition is marked, cancellation reliably aborts source removal, preserves the source, and flushes a durable terminal record (`ITEM_MOVE_CANCELLED_SOURCE_PRESERVED`).
   - Once disposition is marked on the handle, Veyra **must not promise that cancellation will preserve the source**, nor report the item as simply cancelled. The handle must be closed and outcome verified by FileId:
     - If unlink succeeds and `ITEM_MOVE_COMPLETED` flushes: report completed.
     - If unlink succeeds but journal flush fails: report `MoveCompletedUnjournaled` (do not claim durable completion).
     - If unlink is indeterminate: report `SourceDeletionPendingConfirmation`.
   - Batch cancellation summaries must separate completed (durable), completed (unjournaled), safely aborted, uncertain pending, and unprocessed items; claiming "No data was lost" is strictly forbidden whenever any item's outcome is uncertain or unjournaled.
5. **Qualified FileId Namespace Verification:** In accordance with Microsoft documentation, file IDs are not permanent or universally conclusive across all filesystems and can be recycled. Scoping of verified link removal is strictly restricted to filesystems providing stable identity guarantees; otherwise, an uncertain outcome must be reported.
6. **No Silent Overwrites & No Race-Prone Fallbacks:** Destination collisions must be detected and resolved through explicit user or policy choice (*Skip*, *Rename destination*, or *Replace after explicit confirmation*). If a filesystem cannot provide a guaranteed safe, no-clobber finalization method, Veyra must retain both the staged destination and untouched source and report the limitation.
7. **Durable Journal Fencing:** Destructive operations (source deletion) must be fenced by durable, flushed journal writes both immediately *before* attempting source removal (recording verified source and destination identities and hash results) and *after* handle closure and verified namespace link removal.
8. **Scoped Same-Volume Atomicity:** Same-volume atomic rename is scoped strictly to filesystems and APIs where atomic rename semantics are explicitly supported; otherwise, operations use the documented safe refusal path.
9. **Advisory Preflight Space:** Dynamic disk activity, compression, sparse files, and thin provisioning mean free-space checks are strictly advisory preflight warnings, not transactional guarantees.

---

## 2. Detailed Cross-Volume Move Lifecycle

For each file item in a cross-volume move, the backend must execute the following sequence:

```
[1. Advisory Preflight]
      │   - Advisory destination free-space check (target size + staging margin)
      │   - Check destination directory write access
      ▼
[2. Source Handle Acquisition & Staged Stream Copy]
      │   - Open source with:
      │       DesiredAccess: GENERIC_READ | DELETE
      │       ShareMode:     FILE_SHARE_READ (NO FILE_SHARE_WRITE, NO FILE_SHARE_DELETE)
      │   - If pre-existing writer or deleter holds a handle: fail early with sharing violation
      │   - Capture source identity on open handle: VolumeSerialNumber, FileId (64/128-bit),
      │     LastWriteTime, FileSize
      │   - Create unique operation-private staging file:
      │     <target_dir>/.veyra-partial-<job_id>-<item_id>.tmp
      │   - Stream source data; compute streaming BLAKE3 digest on the fly
      │   - KEEP THIS EXACT SOURCE HANDLE OPEN AND UNCHANGED
      ▼
[3. Storage Flush]
      │   - Call Win32 FlushFileBuffers on destination staging file handle
      ▼
[4. Full Destination Read-Back Hash Check (DEFAULT)]
      │   - Open staging file with FILE_FLAG_NO_BUFFERING (aligned buffer & sector reads)
      │   - Read back entire destination file; compute destination BLAKE3 digest
      │   - Compare source_hash == destination_hash AND lengths match
      │
      ├── [Hash Mismatch / Read Error] ──► Abort item, clean up staging file,
      │                                   LEAVE SOURCE INTACT, report VerificationFailed
      ▼ [Exact Match]
[5. Finalization (Guaranteed No-Clobber Rename)]
      │   - Rename staging file to target name with ReplaceIfExists = FALSE
      │   - If no-clobber rename unsupported: retain staged + source, report limitation
      │   - Apply preserved metadata (LastWriteTime, CreationTime, attributes)
      │   - If metadata application fails: apply safe metadata failure policy (Section 8)
      ▼
[6. Pre-Removal Journal Commit]
      │   - Durably write & flush journal record:
      │     DESTINATION_VERIFIED_SOURCE_DELETE_PENDING with full source/dest identities & hash
      ▼
[7. Filesystem Capability Check & Pre-Disposition Cancellation Boundary]
      │   - Verify source filesystem supports handle-based POSIX disposition
      │   - If POSIX disposition unsupported: REFUSE removal before marking disposition;
      │     retain source intact, report CopiedSourceRemains
      │
      │ ─── [SAFE CANCELLATION BOUNDARY] ───
      │     If cancellation arrives before Step 8:
      │     - Do NOT mark disposition; close source handle cleanly
      │     - Verify source file remains intact and accessible
      │     - Durably flush terminal record: ITEM_MOVE_CANCELLED_SOURCE_PRESERVED
      │     - Report CancelledSourcePreserved
      ▼ [POSIX Disposition Supported & Not Cancelled]
[8. Source POSIX Disposition Marking (POINT OF NO RETURN FOR HANDLE)]
      │   - Mark disposition on open handle via FILE_DISPOSITION_INFO_EX
      │     with FILE_DISPOSITION_FLAG_DELETE | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS
      │   - Once marked, do NOT promise cancellation will preserve source
      ▼
[9. Handle Close & Qualified Namespace Removal Verification via FileId]
      │   - Close source handle (CloseHandle); POSIX unlink triggers on handle close
      │   - Query source path and verify original source FileId is no longer linked
      │   - Verify volume accessibility and non-reparsed path resolution
      │
      ├── [Namespace Link Remains / Identity Unsupported / Inaccessible]
      │   └──► Report SourceDeletionPendingConfirmation
      │        (Do NOT promise source remains; do NOT mark complete)
      ▼ [Original FileId Verified Unlinked on Supported Filesystem]
[10. Post-Removal Journal Commit]
      │   - Durably write & flush journal record: ITEM_MOVE_COMPLETED
      │
      ├── [Journal Write Fails] ──► Report MoveCompletedUnjournaled
      │                             (Do NOT claim durable completion; retain recovery data)
      ▼ [Journal Write Succeeded] ──► Report ITEM_MOVE_COMPLETED (Durable Complete)
[11. Directory Pruning (Parent Folders)]
          - If moving directory trees, prune source directory ONLY when all children
            have completed steps 1–10 and directory is verified completely empty
```

---

## 3. Destination Verification Policy & I/O Cost

### 3.1 Default Policy: Full Destination Read-Back Hash Check
- **Pass 1 (Source Read):** As source data is streamed from the stable source handle into the copy buffer, a streaming BLAKE3 cryptographic digest is computed incrementally.
- **Pass 2 (Destination Write):** Data is written to the operation-private staging file on the target volume. Win32 `FlushFileBuffers` is called on the handle to request write flushing.
- **Pass 3 (Destination Read-Back):** The staging file is closed and re-opened using `FILE_FLAG_NO_BUFFERING` to bypass the OS file system cache. The entire destination file is read back from the storage subsystem into memory, and its BLAKE3 digest is computed.
- **I/O Cost Accounting:**
  - A standard unverified copy consists of two data passes: 1 source read + 1 destination write.
  - The default verification policy consists of **three full data passes**: 1 source read + 1 destination write + 1 destination read-back.
  - Verification therefore **adds exactly one full destination read pass** over an unverified copy.
- **Explicit Limits of Guarantee:**
  - This check guarantees that data read back from the storage subsystem matches the source digest byte-for-byte without reading stale or optimistic OS cache pages.
  - It does **not** claim absolute proof of physical-media persistence, as device controller firmware caches, write-back buffers on non-volatile drives, RAID controller memory, and storage virtualization layers operate beneath the OS file system driver stack.

### 3.2 `FILE_FLAG_NO_BUFFERING` Alignment Requirements
Unbuffered file I/O on Windows imposes strict alignment constraints:
1. **Offset Alignment:** File read access must begin at byte offsets that are integer multiples of the volume's physical sector size (typically 512 bytes or 4,096 bytes).
2. **Length Alignment:** The byte count requested in `ReadFile` must be an integer multiple of the sector size.
3. **Memory Address Alignment:** The destination memory buffer passed to `ReadFile` must be aligned to an address that is an integer multiple of the sector size (allocated via page-aligned allocators or `VirtualAlloc`).
4. **Handling Unaligned Final Segments:**
   - Most files have a length that is not an integer multiple of the sector size.
   - For the final read containing the End-of-File (EOF), Veyra issues a sector-aligned read rounded up to the next sector multiple (`ceil(remaining_bytes / sector_size) * sector_size`).
   - Only the exact remaining valid bytes (`FileSize - current_offset`) are fed into the BLAKE3 hasher; the unaligned trailing sector padding is strictly discarded.

### 3.3 Zero-Byte Files
- Zero-byte files have an empty BLAKE3 hash by definition. Verification checks:
  1. Successful handle creation and clean flush.
  2. Post-close filesystem query confirming `FileSize == 0`.
  3. Valid destination directory entry existence.

### 3.4 Scoped Same-Volume Namespace Moves
- When source and destination paths reside on the same filesystem volume (verified via volume serial number), and the underlying filesystem and API support atomic rename semantics (e.g. local NTFS/ReFS via `SetFileInformationByHandle` with `FILE_RENAME_INFO`), the cross-volume pipeline is bypassed in favor of a same-volume atomic rename.
- On filesystems or mounts where atomic rename is not supported (such as certain network shares, non-POSIX virtual mounts, or FAT/exFAT variants), Veyra does **not** assume atomicity; it routes through the documented safe refusal path or verified staged copy pipeline with safe limitations reported.

---

## 4. Staging, Finalization, and Filesystem Atomicity

1. **Unique Operation-Private Staging File:**
   - The destination temporary file is created in the target directory using the pattern:  
     `<target_dir>/.veyra-partial-<job_id>-<item_id>.tmp`
   - Staging in the target directory ensures that the subsequent finalization step does not cross filesystem or volume boundaries.
2. **Guaranteed No-Clobber Finalization:**
   - Finalization renames the temporary staging file to the final destination name using an explicit no-replace/no-clobber directive (e.g. `SetFileInformationByHandle` with `FILE_RENAME_INFO` where `ReplaceIfExists = FALSE`).
   - If the target name already exists (or was created concurrently during transfer), the rename fails safely without clobbering. The operation enters the collision resolution workflow.
3. **Strict Prohibition of Check-Then-Rename Fallback:**
   - A check-then-rename pattern (`if !exists(dest) { rename() }`) introduces an unsafe Time-of-Check to Time-of-Use (TOCTOU) race where another process or thread can create the destination file between the check and the rename.
   - **Policy:** If the underlying filesystem adapter cannot provide a guaranteed safe, no-clobber rename mechanism, Veyra **must not attempt an unsafe check-then-rename fallback**. Instead, it must retain both the staged destination file and the untouched source file, abort finalization, and report the limitation (`FinalizationNoClobberUnsupported`) to the user.

---

## 5. Source Handle Sharing Policy & Object Stability

To eliminate the Time-of-Check to Time-of-Use (TOCTOU) vulnerability where a source file could be altered, renamed, or replaced during transfer:

1. **Strict Compatible Share Mode:**
   - The source file is opened in Phase 2 with:
     - `dwDesiredAccess`: `GENERIC_READ | DELETE` (or `SYNCHRONIZE | FILE_READ_DATA | FILE_READ_ATTRIBUTES | DELETE`)
     - `dwShareMode`: `FILE_SHARE_READ` strictly.
   - **Explicit Exclusion of `FILE_SHARE_DELETE`:** Veyra **must NOT include `FILE_SHARE_DELETE`** while relying on the handle to keep the source object stable. Granting `FILE_SHARE_DELETE` would allow external processes to open the file with delete or rename access and modify the namespace while Veyra is copying.
   - **Exclusion of `FILE_SHARE_WRITE`:** Prohibits external writers from modifying source data during read and verification passes.
2. **Safe Early Refusal on Pre-Existing Writers or Deleters:**
   - If another process already holds an open handle with write access (or without sharing read), or with delete/rename access (or without sharing delete), Windows will reject Veyra's `CreateFileW` with `ERROR_SHARING_VIOLATION`.
   - Veyra treats this as a **safe, early refusal**: because the object cannot be guaranteed stable against external modification or deletion, Veyra refuses to begin the move, leaves the source file untouched, and logs the sharing violation.
3. **Continuous Handle Lifetime Through Disposition:**
   - Veyra **keeps the exact same verified source handle open continuously** from Phase 2 (fingerprinting and read stream) through Phase 4 (read-back verification), Phase 5 (destination finalization), and into Phase 8 (marking disposition).

---

## 6. Resolution of Pending-Deletion, POSIX Semantics & Qualified Namespace Verification

1. **Preference for POSIX Handle-Based Disposition:**
   - Veyra requires handle-based POSIX disposition (`FILE_DISPOSITION_INFO_EX` with `FILE_DISPOSITION_FLAG_DELETE | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS`).
   - Under POSIX semantics, the link is removed from the directory namespace immediately when the disposition handle is closed, even if other background readers hold open handles.
2. **Strict Prohibition of Standard `FILE_DISPOSITION_INFO` Fallback:**
   - Standard Windows disposition (`FILE_DISPOSITION_INFO` with `DeleteFile = TRUE`) does not remove the namespace link immediately; it marks the file object for deletion only after *all* open handles are closed.
   - If Veyra were to fall back to standard disposition while an external reader held a handle, closing Veyra's handle would leave the file marked for future background deletion. Telling the user "copied, source remains" or offering to retain it would be a false promise, as the OS would silently delete the source file as soon as the external reader closed its handle.
   - **Policy:** Veyra **must NOT fall back to standard `FILE_DISPOSITION_INFO`** if it can leave the source marked for delayed background deletion.
3. **Pre-Disposition Safe Refusal:**
   - If safe, immediate namespace removal cannot be confirmed for that filesystem (e.g. filesystem does not support `FILE_DISPOSITION_FLAG_POSIX_SEMANTICS`), Veyra **refuses source removal before marking disposition**.
   - It leaves the source file completely unmodified, unlinked from nothing, and unmarked for deletion.
   - It reports that the verified destination exists while the source remains (`CopiedSourceRemains`).
4. **Qualified Namespace Verification by FileId & Reparse Boundaries:**
   - **Microsoft Documentation Limitations:** Win32 documentation explicitly notes that file IDs (`FILE_ID_128` or 64-bit `FileId`) are not globally immutable or permanent across all filesystems:
     - On NTFS, file IDs can be recycled and reused after a file is deleted and new MFT records are allocated.
     - On ReFS, file IDs can change across file rewrites or volume operations.
     - On network filesystems (SMB/NFS), FAT32, exFAT, or mounted cloud drives, file IDs may be synthetic, transient, or completely unsupported.
   - **Scoped Identity Guarantee:** Veyra **must not claim a FileId comparison is universally conclusive across arbitrary filesystems**.
     - Veyra scopes conclusive "original source link removed" verification strictly to local NTFS/ReFS filesystems where `FileId` queries are supported and executed within the immediate post-close inspection window.
     - If the underlying filesystem does not provide stable identity guarantees: Veyra must report an **uncertain outcome** (`SourceRemovalUncertainFilesystemIdentityUnsupported`).
   - **Inaccessible or Unmounted Source Volumes:**
     - If the source volume is disconnected, unmounted, or returns an error (`ERROR_DEVICE_NOT_CONNECTED`, `ERROR_NOT_READY`, or access denied) during post-close verification, Veyra cannot inspect the namespace.
     - Veyra **must NOT assume deletion succeeded or that the source remains**. It reports an uncertain outcome (`SourceVolumeInaccessibleRemovalUncertain`).
   - **Reparse Points and Path Resolution:**
     - If the source path traverses directory junctions, symbolic links, or volume mount points, path resolution must resolve to the exact same volume serial and file identity as the original open handle.
     - Veyra must verify that the target path has not been redirected to a different volume or link target during transfer. If reparse link tampering or redirection is detected, Veyra aborts verification and flags `ReparsePathResolutionMismatch`.
   - **Recreated File Handling:**
     - If a file entry exists at the source path, Veyra queries its identity:
     - If the path exists but points to a *different* `FileId` (and the filesystem guarantees stable IDs), the original source file was unlinked, and a new file was created in its place by an external process (reported as `SourceRemovedNewFileAtName`).
     - If the path exists and matches the *original* `FileId`, the link was not unlinked (reported as `SourceDeletionPendingConfirmation`).
     - If the path does not exist, namespace link removal is verified.
5. **Distinct Uncertain Outcome (`SourceDeletionPendingConfirmation`):**
   - If disposition was marked on the handle, but subsequent handle closure or namespace verification cannot confirm link removal:
   - Veyra transitions the item to: **`SourceDeletionPendingConfirmation`**.
   - **Crucial Rule:** In this state, Veyra **must NOT promise that the source will remain** (because the filesystem driver may delete the file as pending handles close), **nor silently mark the move complete** (because the namespace link may still exist).
   - It records the uncertain pending outcome in the journal and presents the exact situation to the user:  
     *"Destination verified. Deletion disposition was issued to the source, but namespace removal could not be confirmed immediately. The source may be removed by the operating system when remaining handles close. Check source status before re-attempting."*
6. **Post-Removal Journal Commit Failures (`MoveCompletedUnjournaled`):**
   - If disposition and namespace unlink verification succeed, but the subsequent post-removal journal commit (`ITEM_MOVE_COMPLETED`) fails to flush (e.g. disk full on journal drive or transient journal I/O error):
   - **Inviolable Rule:** Veyra **must NOT claim the operation is durably complete** when its completion record was not committed to disk.
   - The UI must report: **`MoveCompletedUnjournaled`** (“Move completed on disk, but journal write failed”).
   - The in-memory operation state retains the full verification evidence, and the pre-removal record `DESTINATION_VERIFIED_SOURCE_DELETE_PENDING` remains on disk. The user is informed that the filesystem transfer succeeded, but durable crash recovery records could not be finalized.

---

## 7. Crash Recovery: Non-Destructive Resolution

### 7.1 Journal Record Schema
Destructive source removal is fenced by durable, flushed journal entries:
1. **Pre-Removal Entry (`DESTINATION_VERIFIED_SOURCE_DELETE_PENDING`):**
   - Operation ID & Item ID.
   - **Source Identity:** Path, `VolumeSerialNumber`, `FileId` (64/128-bit), `LastWriteTime`, `FileSize`.
   - **Destination Identity:** Path, `VolumeSerialNumber`, `FileId` (64/128-bit), `LastWriteTime`, `FileSize`.
   - **Verification Evidence:** Hash algorithm (`BLAKE3`), digest hex string, verification timestamp, verification status (`PASSED`).
2. **Terminal Cancellation Entry (`ITEM_MOVE_CANCELLED_SOURCE_PRESERVED`):**
   - Operation ID & Item ID.
   - Timestamp of cancellation.
   - Confirmation that disposition was never issued and source identity was revalidated intact.
3. **Post-Removal Entry (`ITEM_MOVE_COMPLETED`):**
   - Operation ID & Item ID.
   - Completion timestamp.

### 7.2 Crash Recovery Logic (No Blind Deletion or False Inferences)
On startup, if an unclosed `DESTINATION_VERIFIED_SOURCE_DELETE_PENDING` record is encountered:
1. **Inspect Destination First:**
   - Query the destination path. Verify that the destination file exists, is accessible, and that its `VolumeSerialNumber`, `FileId`, `LastWriteTime`, and `FileSize` match the journal record exactly.
   - **Inviolable Rule:** If the destination file is missing, altered, or replaced, **RECOVERY MUST NEVER DELETE THE SOURCE.** Recovery aborts with `RecoveryAbortedDestinationInvalid`, preserves the source, and alerts the user.
2. **Inspect Source Next (No Inferred Success on Missing Source):**
   - If destination verification holds, query the source path.
   - **Case A: Source Path Does Not Exist:**
     - A missing source path with only a pre-removal journal record is an **uncertain outcome**.
     - Veyra **must NOT infer that deletion succeeded** solely because the source path is missing. The source file could have been moved, renamed, or deleted by an external process, or the volume may be unmounted.
     - Recovery marks the item as `RecoveryUncertainSourceMissing` and presents the state to the user in the recovery interface:  
       *"The destination file was verified, but the move was interrupted before source deletion was confirmed in the journal. The original source path is currently missing. Please verify whether the source was removed before marking completed."*
     - It does **not** silently mark the operation completed.
   - **Case B: Source Path Exists / Uncertain Pending State:**
     - Query its `VolumeSerialNumber`, `FileId`, `LastWriteTime`, and `FileSize`.
     - If disposition was already marked prior to crash (or cannot be determined), recovery **must not promise that the source will remain, nor silently mark the move complete**.
     - It marks `RecoveryUncertainDeletionPending`, presenting the user with an explicit prompt to inspect the source volume and confirm resolution.
     - If source identity has changed: recovery leaves the source untouched and marks `SourceModifiedDuringInterruption`.
   - **Case C: Interruption After Cancellation Before Disposition Was Marked:**
     - If a crash occurred after the pre-removal record was flushed but during the safe cancellation window (before disposition was issued):
     - The on-disk journal still contains `DESTINATION_VERIFIED_SOURCE_DELETE_PENDING` without a terminal record.
     - Recovery inspects the destination (verified) and source (still exists with matching identity).
     - **Conservative Rule:** Recovery **must NEVER blindly delete the source** or assume cancellation succeeded. It routes into `RecoveryInterruptedSourceRemains` and prompts the user, presenting the verified destination and intact source, requiring explicit user resolution before any source action.
   - **Case D: Interruption After Unlink Succeeded But Before Post-Removal Journal Flushed (`MoveCompletedUnjournaled`):**
     - If the system crashed after unlink verification succeeded on disk, but before `ITEM_MOVE_COMPLETED` was durably flushed (or after a journal commit failure):
     - Startup recovery detects `DESTINATION_VERIFIED_SOURCE_DELETE_PENDING` without a post-removal record.
     - Destination is intact, matching hash, size, and identity.
     - Source path does not exist (or resolves to a different FileId).
     - **Conservative Rule:** Recovery does **not** silently mark the move complete. It flags `RecoveryUnjournaledSourceRemoved` (or `RecoveryUncertainSourceMissing`), preserves all recovery data, and presents the unjournaled outcome to the user for explicit confirmation.

---

## 8. Metadata Application & Staging Cleanup Failure Policies

### 8.1 Metadata Application Failures (Phase 5)
- If metadata application fails during finalization (e.g. `SetFileTime` or attribute setting fails due to filesystem permission limitations or driver constraints):
  - **Inviolable Rule:** The source file must **never be deleted prematurely** when metadata application fails.
  - **Policy by Metadata Criticality:**
    - If policy specifies strict metadata fidelity (e.g. archive mode): finalization is aborted, the staged destination is quarantined or removed, the source is preserved intact, and the item is reported as `MetadataApplicationFailed`.
    - If policy permits non-critical metadata degradation (e.g. moving from NTFS to FAT32 where nanosecond timestamps or ACLs cannot be stored): Veyra completes destination finalization, records a `CompletedWithWarnings` state detailing the unapplied attributes in the journal and UI report, and proceeds to source removal only if the data payload was fully verified.

### 8.2 Staging Cleanup Failures
- If cleaning up an aborted, cancelled, or failed temporary staging file (`.veyra-partial-...tmp`) fails (e.g. anti-virus lock or transient sharing violation):
  - **Inviolable Rule:** A staging cleanup failure on the destination volume must **never trigger source deletion or be treated as fatal to the source**. The source file remains 100% untouched.
  - The orphan staging file path is recorded in the journal as `OrphanStagingCleanupPending` for deferred background cleanup or explicit user notification.

---

## 9. Cancellation Semantics & Safe Disposition Boundaries

### 9.1 Cancellation Boundaries Around Disposition
1. **Before Disposition is Marked (Phases 1 through 7 — Safe Cancellation Boundary):**
   - This is the **Safe Cancellation Boundary**.
   - If a cancellation signal arrives while streaming, flushing, verifying, or finalizing the destination, or after the pre-removal journal record has already been flushed:
   - Veyra aborts source removal immediately.
   - Veyra **does NOT mark disposition on the source handle**.
   - The source handle is simply closed without disposition flags.
   - Veyra immediately re-verifies that the source file remains intact and accessible.
   - **Durable Terminal Journal Commit:** Veyra writes and flushes the terminal cancellation record:  
     `ITEM_MOVE_CANCELLED_SOURCE_PRESERVED`  
     recording that disposition was never issued, the source handle was closed cleanly, and source preservation was verified.
   - **Conservative Recovery on Journal Failure:** If writing `ITEM_MOVE_CANCELLED_SOURCE_PRESERVED` fails (e.g. journal disk error) or the process crashes before it is flushed, startup recovery detects the unclosed pre-removal record, re-checks the source (which remains intact with matching identity), and routes into `RecoveryInterruptedSourceRemains` without ever deleting the source.
   - In-flight temporary staging files on the destination are closed and unlinked.
   - The item is reported as `CancelledSourcePreserved`.
2. **After Disposition is Marked (Phase 8 Onward — Point of No Return):**
   - **Point of No Return for the Source Handle:** Once `FILE_DISPOSITION_INFO_EX` with `FILE_DISPOSITION_FLAG_POSIX_SEMANTICS` has been marked on the open source handle, closing the handle will unlink the file from the directory namespace.
   - If cancellation arrives after disposition is marked:
     - Veyra **must NOT promise that cancellation will preserve the source!**
     - Veyra **must NOT report the item as simply cancelled.**
     - It proceeds to close the handle (`CloseHandle`) and inspects the directory namespace via qualified FileId verification:
       - **If unlink verification succeeds AND the `ITEM_MOVE_COMPLETED` journal record flushes durably:** report the item as completed (`ITEM_MOVE_COMPLETED`).
       - **If unlink verification succeeds BUT the `ITEM_MOVE_COMPLETED` journal record flush fails:** report the item as **`MoveCompletedUnjournaled`** (completed on disk, but journal write failed; do NOT claim durable completion).
       - **If unlink verification is indeterminate or namespace link remains:** report the item as **`SourceDeletionPendingConfirmation`** (do NOT promise source remains; do NOT mark complete).
     - Any *subsequent* items in the batch are cancelled before starting, but this in-flight item is strictly reported under its actual post-disposition outcome.

### 9.2 Batch Cancellation Summary & Reporting Invariants
When a batch operation is cancelled:
1. **Categorized Summary:** The cancellation summary must explicitly separate items into five distinct categories:
   - **Completed (Durable):** Destination verified, finalized, source cleanly unlinked, and `ITEM_MOVE_COMPLETED` journal record durably flushed.
   - **Completed (Unjournaled):** Destination verified, finalized, source cleanly unlinked on disk, but post-removal journal flush failed (`MoveCompletedUnjournaled`).
   - **Safely Aborted:** Cancelled before disposition; source 100% preserved; staging cleaned up.
   - **Uncertain Pending:** Cancelled after disposition marked; namespace link confirmation pending (`SourceDeletionPendingConfirmation`).
   - **Unprocessed:** Cancelled before starting; source and destination untouched.
2. **Strict Prohibition on False Claims:**
   - Veyra **must strictly avoid claiming durable completion for any unjournaled item (`MoveCompletedUnjournaled`)**.
   - Veyra **must strictly avoid claiming "No data was lost" whenever any item in the batch has an uncertain deletion outcome (`SourceDeletionPendingConfirmation` or indeterminate link state)**.
   - Only if *all* non-completed items were safely aborted prior to disposition marking (with verified source retention) may the summary state: *"All remaining items safely preserved at source."*
   - If any item is in an uncertain state, the summary must state:  
     *"Operation cancelled with N uncertain items. Source deletion could not be verified for all items; verify source paths before re-attempting."*

---

## 10. Security & Access Control Policy

1. **Default ACL Inheritance:**
   - Files moved cross-volume inherit the Access Control List (ACL) of the target destination directory by default.
2. **Explicit Source ACL Preservation:**
   - Preserving source security descriptors (DACLs) is an advanced, explicit opt-in policy restricted strictly to supported NTFS-to-NTFS operations, and requires a separate security review before implementation (to prevent unintended permission lockouts or orphaned SIDs).
3. **Alternate Data Streams (ADS):**
   - Preserved on NTFS-to-NTFS. Warns user before transfer if non-zone ADS streams exist and destination filesystem does not support ADS.

