# ADR-0001 — Desktop Technology Selection

- **Status:** Accepted by project owner
- **Date decided:** 2026-11-13
- **Decision owner:** Project owner
- **Scope:** Desktop shell, frontend, core implementation language, and UI/backend boundary

## Context

Veyra needs a responsive Windows-first desktop UI and a dependable filesystem engine. The MVP requires dual split panes, large-directory navigation, search, safe long-running operations, previews, and English/French/Arabic UI including Arabic right-to-left layout.

The original comparative Issue #10 artifacts did **not** provide valid evidence for Tauri 2 + React/TypeScript versus GPUI: the harnesses were not equivalent, and several measures were simulated or mischaracterized. The project owner selected Tauri based on product fit and the desired web UI/backend boundary, not on those claims. A subsequent selected-stack prototype and audit exercised the actual Tauri 2 + React/TypeScript + Rust stack and supports its viability for the tested Windows 11 workloads; it is not comparative evidence against GPUI.

## Decision

Select **Tauri 2 + React + TypeScript + Rust** for Veyra's desktop implementation:

- Tauri 2 provides the desktop shell and a constrained command/event boundary.
- React and TypeScript provide the UI layer, including browser-native RTL layout and access to the web UI component ecosystem.
- Rust owns filesystem access, operation state and journaling, validation, search/indexing services, and platform-specific adapters.
- The frontend must not access the filesystem directly.

## Alternatives considered

### GPUI-based application

GPUI remains unselected. Its native Rust UI could reduce dependence on a web renderer, but the prototype evidence does not establish comparable performance or MVP interaction coverage. The project would also need to validate the available Windows UI components, accessibility, and RTL behavior. Reconsider GPUI only if the selected-stack prototype reveals a material or fatal capability gap.

## Evidence and validation boundary

The previous comparative measurements and framework recommendation are not accepted as evidence. Preserve those artifacts for provenance; do not use them to claim a performance advantage. The follow-up selected-stack results are documented in `.scratch/spike/TAURI_REACT_CHUNKED_AUDIT_REPORT.md` and support Tauri's viability for the tested cases, with measurement limits recorded there.

Issue #10's focused prototype is complete and owner-approved. It exercised the selected stack with the agreed 50,000-file main workload and 75,000-file stress workload, including dual-pane navigation and chunked first-batch delivery. The result supports continuing with Tauri; measurements are exploratory and do not establish approved performance budgets. Reconsider this ADR only if implementation evidence shows a material capability gap or requirements change and the owner approves a revision.

## Consequences

- Keep UI state and filesystem truth separate; Rust remains authoritative for filesystem state.
- Use incremental/chunked data flow and virtualization for large listings; measure actual end-to-end behavior during implementation.
- Review Tauri permissions, plugin boundaries, preview isolation, and packaging before production implementation.
- The operation journal storage engine remains undecided; compare the custom framed WAL and SQLite WAL under Issue #15.
- Do not claim the chosen stack outperforms GPUI or another file manager based on the rejected measurements.
- Revisit this ADR only if prototype evidence shows a material capability gap or owner-approved requirements change.
