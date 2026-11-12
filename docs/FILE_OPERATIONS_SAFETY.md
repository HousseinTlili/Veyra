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

Proposed sequence:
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

- [ ] Define copy verification policy.
- [ ] Define conflict-resolution behavior and batch scope.
- [ ] Define exact Recycle Bin/Trash behavior per platform.
- [ ] Define journal format, retention, and recovery UI.
- [ ] Define filesystem metadata preservation policy.
- [ ] Define how network and removable volumes are handled.
