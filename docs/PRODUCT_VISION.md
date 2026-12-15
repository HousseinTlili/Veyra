# Veyra — Product Vision

## 1. Product statement

Veyra is a fast, reliable, local-first desktop environment for understanding and managing the files on a computer. It should make everyday file work feel immediate and predictable, while creating a foundation for advanced search, previews, conversion, secure storage, and optional on-device intelligence.

**Product promise:** Find it. Understand it. Manage it. Safely.

## 2. Product identity

- Name: Veyra (working name; perform trademark, domain, package, and software-name checks before public launch).
- Category: desktop file manager / local-first file workspace.
- First platform: Windows 11.
- Later platform: Linux, through platform-specific adapters.
- Stage: concept and technical planning.
- Intended role: eventually become the user's primary file manager while remaining an ordinary desktop application.

Veyra should develop its own interaction model and visual identity. It is not intended to be a visual clone of Windows File Explorer, Finder, or another existing file manager.

## 3. Product principles

1. **Speed is a product feature.** Navigation, search, selection, and first visible results should remain responsive in large folders.
2. **Correctness before cleverness.** File operations must be understandable, recoverable where possible, and honest about partial failure.
3. **Local-first by default.** Core workflows should remain on the device. Network activity must be purposeful and visible.
4. **Progressive complexity.** Simple tasks should remain simple while advanced tools remain discoverable.
5. **Platform respect.** Use operating-system behavior when it improves reliability and accessibility.
6. **Modular engineering.** Search, previews, conversion, security, and AI should have clear boundaries.
7. **Honest status.** Never represent a running, partial, or failed operation as complete.
8. **Evidence-led performance.** Performance claims must be backed by repeatable measurements.

## 4. Initial target user

A Windows 11 desktop user who works with many kinds of files, values speed and a clean interface, and wants dependable control over local data. The product should be useful for everyday work and more technical workflows.

## 5. Main user scenarios

- Navigate drives, folders, and recent locations quickly.
- Work across tabs and two locations.
- Search the current folder and user-selected indexed locations; narrow results by type, size, and modified date.
- Browse large directories without freezing the interface.
- Search by name and path, then narrow by filters.
- Preview plain text, PNG, and JPG files without launching separate applications.
- Copy, move, rename, and delete with clear progress and conflict handling.
- Inspect file metadata and storage usage.
- Later: convert formats locally, use encrypted vaults, and find or understand files with optional on-device AI.

## 6. Platform strategy

### Windows first

Veyra starts as a normal Windows 11 desktop application alongside File Explorer. It must not replace or disable the Windows shell, taskbar, Start menu, or File Explorer during development.

Potential later integrations include supported folder associations, shortcuts, context-menu entries, drag-and-drop, and Recycle Bin integration. Windows does not provide one universal, supported switch that redirects every operating-system request to open a folder.

### Linux later

Keep platform-specific filesystem and shell behavior behind adapters. Linux support is a later release goal, not a reason to compromise the reliability of the first Windows release.

## 7. Scope discipline

The first release prioritizes reliable everyday file management. Broad format conversion, encrypted vaults, storage analysis, cloud integration, and AI are later capabilities.

MVP includes tabs and split panes, user-selected location indexing, metadata filters, and read-only plain text/PNG/JPG previews. The UI supports English, French, and Arabic. Keyboard operation, visible focus, contrast, and text scaling are required; screen-reader support is deferred.

Veyra must remain useful without AI. AI must be optional and must never bypass normal permission, operation, or confirmation rules.
