# Veyra — UX Direction

## 1. Desired character

Premium, minimal, modern, purposeful, and fast. The UI should feel calm and precise rather than decorative or crowded.

## 2. Principles

- Immediate visual feedback.
- Strong typography and information hierarchy.
- Context-aware actions that do not overwhelm the user.
- Keyboard-first workflows with full mouse/touchpad support.
- Consistent light and dark themes.
- Clear empty, loading, error, and permission-denied states.
- Distinct states for selection, focus, hover, and active tab.
- Accessible contrast, visible focus indicators, and scalable text.
- Animation only when it explains state or spatial relationships; never at the expense of responsiveness.

### Visual reference direction

- Use a quiet graphite palette inspired by the supplied Veyra reference: deep background `#0B0C0E`, primary surface `#111317`, raised surface `#16181D`, hover surface `#1C1F26`, and thin borders `#262A34`.
- Use alabaster text `#E2E8F0` with slate secondary text `#94A3B8`. Reserve the muted warm accent `#D4A373` for small state indicators and selected details; avoid broad saturated color coding.
- Prefer compact rounded controls and restrained hover/selection treatments while preserving Veyra's readable typography, file-type icons, and clear focus indicators.
- Veyra's in-app copy/paste actions are available in the workspace toolbar, item context menu, and `Ctrl+C`/`Ctrl+V`. The first version copies one selected item at a time and does not exchange file selections with Windows Explorer.

## 3. Initial layout concepts

1. **Navigation sidebar:** collapsible access to Home, the Windows Recycle Bin, drives, pinned locations, recent places, and user-selected shortcuts. The Recycle Bin entry opens an in-app, read-only summary backed by the Windows shell API; it is not treated as an ordinary filesystem folder. Restore and permanent deletion require separately approved flows.
2. **Workspace header:** tabs, breadcrumbs, location entry, and view controls.
3. **File surface:** list/grid modes, sorting, selection, columns, and contextual actions.
4. **Details/preview panel:** optional preview and metadata.
5. **Operation center:** background copy/move/delete and later conversion queue.
6. **Search:** prominent search entry with scope and filter controls.

These are design hypotheses, not locked wireframes.

## 3.1 MVP commitments

- Tabs and side-by-side split panes are required in the first usable release.
- Open a new tab in single-pane mode by default. Split view is an explicit per-tab toggle; each pane retains its own location.
- Support details, list, tiles, and gallery layouts, lazy image thumbnails in gallery view, and a content zoom from 60% to 200% that scales file rows, tiles, icons, and labels. Use distinct file icons for common file types; keep normal UI text readable at default zoom. Filter by name and type; sort by name, type, size, and modified date.
- Default folder listings to Type order: directories stay at the top, followed by file types alphabetically, with names alphabetically ordered within each type.
- Show file sizes when filesystem metadata provides them. Show folder size as "Not calculated" until an explicit, bounded recursive-size workflow is designed; ordinary browsing must not silently walk folder trees.
- A combined inspector presents file properties and read-only previews for plain text, PNG, and JPG together; opening a selected folder from the inspector navigates within Veyra.
- Use glass effects only for shell chrome and inspector surfaces. Keep file rows and large directory views solid for legibility and virtualization performance.
- The interface supports English, French, and Arabic; Arabic requires right-to-left layout.
- MVP accessibility includes keyboard operation, visible focus, sufficient contrast, and scalable text. Screen-reader support is deferred.

## 4. Interaction expectations

- The current location and active pane must always be apparent.
- Destructive actions must be visually distinct from routine actions.
- Drag-and-drop must communicate whether the result is copy or move.
- Long-running operations must show meaningful progress and remain manageable.
- Error messages must explain what happened and what safe next step is available.
- Keyboard shortcuts must be consistent and documented.
- Users must be able to identify the selected items and the target location before confirming a consequential operation.

## 5. Validation checklist

- [ ] Prototype navigation, tabs, required split panes, and file selection.
- [ ] Test keyboard-only workflows.
- [ ] Test very large folders.
- [ ] Test light and dark themes.
- [ ] Review narrow-window behavior and text scaling.
- [ ] Review accessibility and focus order.
- [ ] Prototype operation queue and conflict-resolution dialogs.
- [ ] Test common tasks with minimal pointer movement and minimal clicks.
