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

## 3. Initial layout concepts

1. **Navigation sidebar:** drives, pinned locations, recent places, and user-selected shortcuts.
2. **Workspace header:** tabs, breadcrumbs, location entry, and view controls.
3. **File surface:** list/grid modes, sorting, selection, columns, and contextual actions.
4. **Details/preview panel:** optional preview and metadata.
5. **Operation center:** background copy/move/delete and later conversion queue.
6. **Search:** prominent search entry with scope and filter controls.

These are design hypotheses, not locked wireframes.

## 4. Interaction expectations

- The current location and active pane must always be apparent.
- Destructive actions must be visually distinct from routine actions.
- Drag-and-drop must communicate whether the result is copy or move.
- Long-running operations must show meaningful progress and remain manageable.
- Error messages must explain what happened and what safe next step is available.
- Keyboard shortcuts must be consistent and documented.
- Users must be able to identify the selected items and the target location before confirming a consequential operation.

## 5. Validation checklist

- [ ] Prototype navigation, tabs, split panes, and file selection.
- [ ] Test keyboard-only workflows.
- [ ] Test very large folders.
- [ ] Test light and dark themes.
- [ ] Review narrow-window behavior and text scaling.
- [ ] Review accessibility and focus order.
- [ ] Prototype operation queue and conflict-resolution dialogs.
- [ ] Test common tasks with minimal pointer movement and minimal clicks.
