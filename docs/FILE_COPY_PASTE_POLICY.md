# Veyra In-App Copy and Paste Policy

**Version:** 1.1  
**Status:** Approved by project owner on 2026-11-15  
**Scope:** In-app copy and same-volume cut of one selected file or directory on Windows 11

## Owner-approved amendment (2026-11-15)

- Cut is available for one regular file or directory. It is Veyra-only and uses an open source handle with `DELETE` access and `FILE_SHARE_READ`, followed by a handle-based `FileRenameInfo` operation with `ReplaceIfExists = FALSE`.
- Cut is currently limited to local NTFS/ReFS on the same volume. Cross-volume, network, removable, and other filesystem Cut attempts are refused without changing the source until the complete Version 7.1 staged-copy, durable-fence, and POSIX-disposition workflow is implemented.
- Destination collisions are refused. Reparse-point roots are refused. A directory is moved as one filesystem object; its contents are not traversed.
- A durable `ITEM_MOVE_RENAME_STARTED` record precedes rename; Veyra records `ITEM_MOVE_COMPLETED` only after the destination identity matches the opened source. If that final journal write fails, the UI reports that the move happened but was not journaled.

## 1. Scope and clipboard

- Copy/paste operates inside Veyra only. Veyra stores the selected source path in in-memory application state; it does not read or write the Windows Shell file clipboard.
- `Ctrl+C` copies the current selection into Veyra's clipboard. `Ctrl+X` marks it for same-volume move. `Ctrl+V` executes the selected action in the active pane's current directory. Toolbar and item context-menu commands provide the same actions.
- The initial implementation supports one selected item because selection is currently single-item. Multi-selection, drag-and-drop, cross-volume Cut, and Windows Explorer interoperability are out of scope.
- Copy never removes or changes source data.

## 2. Recursive directory traversal

- Ordinary files and directories are copied recursively, preserving relative names and empty directories.
- Symbolic links, junctions, mounted folders, and any other reparse point are refused at the selected root and at every descendant. Veyra does not follow the point, copy its target, or silently omit it. The affected top-level item fails explicitly.
- On Windows, source objects are opened with reparse-point processing disabled and their attributes and identity are checked on the open handle. Directory handles remain open during enumeration. File handles remain open while contents are read; the requested share mode allows readers and excludes writers and deleters.
- If Veyra cannot establish ordinary-file/directory type and identity from the opened object, the item fails before finalization. Identity or volume changes during traversal fail the item. Mount points and reparse points are never traversed.
- Hard-linked files are copied as independent file contents; hard-link relationships are not preserved.

## 3. Destination, conflicts, and verification

- The destination is the active pane's current directory. Home is not a destination; paste there is refused until a directory is open.
- Destination collisions are refused and reported per item. No replace or automatic rename is performed. Users may choose another destination and retry. The finalization API must itself fail if the target exists; a check-then-rename fallback is prohibited.
- Each top-level item is written under a unique operation-specific staging name in the destination directory. File contents are streamed and hashed with BLAKE3, flushed, then fully read back and hashed before finalization. A directory tree remains under one staged root until all regular files verify; its relative-path/type/length manifest is also verified before the root is finalized.
- Finalization uses same-volume no-replace rename. If the filesystem/API cannot provide that behavior, finalization is refused. The source remains untouched.
- The initial copy preserves file contents, names, and directory structure. It does not claim preservation of ACLs, owners, alternate streams, sparse/compressed attributes, timestamps, or other metadata. Metadata fidelity remains a separate decision.

## 4. Journal and recovery

- The production journal uses SQLite WAL with `synchronous=FULL` as selected in ADR-0002. If journal initialization or a required journal commit fails, Veyra does not begin the next destructive-to-destination stage and does not claim durable completion.
- Copy-only records are `ITEM_COPY_STAGE_STARTED`, `ITEM_COPY_DEST_VERIFIED`, `ITEM_COPY_FINALIZED`, and `ITEM_COPY_COMPLETED`. A pure copy must not be recorded as `ITEM_MOVE_COMPLETED` or `ITEM_COPIED_SOURCE_REMAINS`.
- `ITEM_COPY_COMPLETED` is the durable terminal item record, committed after finalization. Its payload records source/destination paths and identities, BLAKE3 evidence and verified lengths, relative paths for directory trees, and completion time.
- Each job has an operation ID and item IDs. Staging paths and staging identities are recorded when available. Source paths and names stay local; no telemetry is added.
- On restart, unclosed copy records are shown for review. Recovery never deletes sources, never silently marks an item complete, and never removes a staged object unless its current identity matches the exact journaled staging identity. If destination verification against journal evidence fails or cannot run, recovery aborts and preserves the source and staged data.
- A batch reports each item as completed, conflicted, failed, or unprocessed. Any incomplete item makes the batch partial or warning-bearing, never wholly successful.

## 5. Cancellation and staging cleanup

- Cancellation stops before finalization for the current item and prevents subsequent items from starting. The source is untouched.
- A staging object is eligible for cleanup only when its identity matches the operation's journaled identity. If identity cannot be established, or cleanup fails, Veyra preserves the object, writes/retains an orphan-staging outcome, and presents it for review.
- After final rename, the copy is reported complete only after `ITEM_COPY_COMPLETED` is durably committed. If the rename succeeds but that commit fails, Veyra reports `CopyFinalizedUnjournaled` and does not claim durable completion.

## 6. Validation requirements

All filesystem tests must use disposable fixtures. Before release, validate normal files, nested/empty directories, Unicode/long names, collisions, permission errors, destination-full errors, journal failures, cancellation at each stage, process interruption, reparse-point roots and descendants, source mutation/identity changes, and recovery with missing/altered/replaced staging or destination objects. Never exercise copy or cleanup against the user's real folders.

