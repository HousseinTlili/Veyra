# Veyra — Filesystem Operations and Data Safety

## 1. Safety objective

Veyra must earn trust through predictable behavior, recoverability where possible, and honest reporting. Absolute zero-data-loss guarantees are not possible across every hardware, filesystem, power-loss, and operating-system failure. The product must reduce risk and explain limitations clearly.

## 2. Invariants

1. Never silently overwrite an existing destination.
2. Never delete a move source before the destination stage has completed and passed the approved verification policy.
3. Keep originals unchanged during conversion by default.
4. A partial batch must never be reported as fully successful.
5. Cancellation must have defined safe boundaries.
6. The UI must never block while large filesystem work runs.
7. Tests must use disposable fixtures, never arbitrary user folders.
8. Symlinks, junctions, and reparse points require an explicit traversal policy.

## 3. Copy/move lifecycle

A cross-volume move consists of a destination copy followed by a separate source-removal stage. It is not one atomic action.

Approved high-level sequence (detailed rules are in [FILE_OPERATIONS_SAFETY_POLICY.md](FILE_OPERATIONS_SAFETY_POLICY.md)):
1. Validate source, destination, permissions, free space, path conflicts, and policy.
2. Create a durable operation record.
3. Copy to an operation-specific temporary destination where supported.
4. Flush/close data where appropriate.
5. Verify the destination using an explicit policy.
6. Finalize the destination using rename where supported.
7. For a move only, remove the source after destination verification and finalization.
8. Record completion and clean up temporary state.
9. On interruption, inspect the journal and present conservative recovery options.

This sequence is a design direction, not a universal transactional guarantee. Same-volume rename, cross-volume copy, network filesystems, removable devices, and different filesystems have different guarantees. The implementation must document and test the actual behavior.

## 4. Operation states

Recommended state model:
- `Queued`
- `Validating`
- `Running`
- `Cancelling`
- `Verifying`
- `Finalizing`
- `Completed`
- `CompletedWithWarnings`
- `Failed`
- `InterruptedRecoveryRequired`

State transitions must be explicit and tested. Invalid transitions must be rejected.

## 5. Conflicts

The product must define and test supported actions:
- Skip.
- Rename destination.
- Replace, only after explicit confirmation.
- Compare or inspect details where practical.

Never default to a destructive replacement without a clear policy. For batch operations, make it clear whether a user's choice applies once or to remaining conflicts.

## 6. Deletion

- Distinguish moving to the OS Recycle Bin/Trash from permanent deletion.
- Make the selected behavior clear before the operation.
- Handle locations where trash behavior is unsupported or unavailable.
- Do not promise recovery after permanent deletion.

## 7. Journal and recovery

A journal should record enough information to determine:
- Requested operation and policy.
- Source/destination identifiers or paths, handled with privacy care.
- Current stage.
- Per-item outcomes for batch operations.
- Verification status.
- Safe recovery options.

Recovery must not blindly repeat destructive actions. Stale, malformed, or inconsistent journal records must be handled conservatively.

## 8. Required fault-injection tests

- Process termination during validation, copy, verification, finalization, and source removal.
- Cancellation during large operations.
- Full destination, insufficient space, permission denial, locked file, disconnected drive.
- Conflicting names and destination changes during an operation.
- Same-volume and cross-volume operations.
- Large files, many small files, Unicode names, long paths, deeply nested folders.
- Symlinks, junctions, and reparse points.
- Verify source preservation when destination verification fails.

## 9. Open decisions

- [x] Approve the cross-volume copy/move verification, cancellation, and recovery policy ([detailed policy](FILE_OPERATIONS_SAFETY_POLICY.md), Version 7.1; owner-approved 2026-11-13).
- [ ] Define conflict-resolution behavior and batch scope.
- [x] Windows 11 deletion moves items to the Windows Recycle Bin after an in-app confirmation (owner-approved 2026-11-15); other platform behavior remains open.
- [x] Approve journal schema, retention, and recovery policy ([detailed policy](INTERRUPTION_JOURNAL_POLICY.md), Version 2.3; owner-approved 2026-11-13).
- [ ] Define filesystem metadata preservation policy.
- [ ] Define how network and removable volumes are handled.

## 10. Approved cross-volume move policy

The project owner approved Version 7.1 of [FILE_OPERATIONS_SAFETY_POLICY.md](FILE_OPERATIONS_SAFETY_POLICY.md) on 2026-11-13. It is the detailed policy for cross-volume copy/move verification, no-clobber finalization, handle-based source disposition, cancellation outcomes, journal fencing, and conservative recovery.

This approval settles Issue #4's cross-volume move policy. The owner later authorized Cut for files and folders; Veyra's current Cut implementation permits same-volume handle-based no-replace rename only on local NTFS/ReFS and refuses other filesystems before changing the source. Incomplete journal outcomes surface for review and are never repeated automatically. The separately approved in-app copy/paste policy in Section 12 continues to define copy behavior. Windows Recycle Bin behavior was approved on 2026-11-15; other platform behavior remains open. Conflict-resolution behavior for cross-volume moves, metadata limits, and network/removable volume support remain open in their Wayfinder tickets. The journal/recovery baseline is separately approved under Issue #11, and ADR-0002 records the selected SQLite storage engine.

## 11. Approved interruption journal policy

The project owner approved Version 2.3 of [INTERRUPTION_JOURNAL_POLICY.md](INTERRUPTION_JOURNAL_POLICY.md) on 2026-11-13. The policy defines journal records, retention, conservative recovery, durable terminal outcomes, and identity-verified staging cleanup. ADR-0002 selects SQLite WAL with `synchronous=FULL` as the production journal engine.

## 12. Approved in-app copy/paste policy

The project owner approved [FILE_COPY_PASTE_POLICY.md](FILE_COPY_PASTE_POLICY.md) Version 1.0 on 2026-11-15 and authorized a same-volume Cut amendment on 2026-11-15. The document defines Veyra-only copy/paste and same-volume handle-based Cut, no-overwrite behavior, BLAKE3 verification for copy, durable completion records, and conservative recovery. Cross-volume Cut, metadata fidelity, multi-selection, and Windows Explorer clipboard interoperability remain out of scope.

## 13. Owner-approved Windows Delete behavior

On Windows 11, Delete requires an in-app confirmation and sends the selected item to the Windows Recycle Bin. Veyra does not offer permanent deletion in this flow. Other operating systems require a separate platform decision.
