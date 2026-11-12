# ADR-0001 — Desktop Technology Selection

- **Status:** Proposed / not approved
- **Date opened:** 2026-11-12
- **Decision owner:** Project owner
- **Scope:** Desktop shell, frontend, core implementation language, and boundary

## Context

Veyra needs a responsive desktop UI and a dependable filesystem engine. The initial target is Windows 11, with Linux planned later. The application must support large directories, safe long-running operations, search, previews, and clear platform-specific behavior.

## Candidates

### Candidate A — Tauri 2 + React + TypeScript + Rust

Potential advantages:
- Clear native/backend and frontend separation.
- Rust is suitable for explicit filesystem services and concurrency.
- React/TypeScript has a mature UI ecosystem.
- Tauri provides desktop application packaging and command/event integration.

Questions/risks:
- WebView rendering and memory behavior must be measured.
- Large lists require careful virtualization and state management.
- Tauri plugin and permission boundaries must be reviewed.
- Cross-platform behavior still requires platform-specific implementation and testing.

### Candidate B — GPUI-based application

Potential advantages:
- Native-oriented UI approach and Rust ecosystem alignment.
- Worth evaluating if rendering performance or platform integration proves materially better for Veyra.

Questions/risks:
- Ecosystem maturity, accessibility, component availability, maintenance, and platform support must be verified for the needs of this project.
- Do not assume it is faster without benchmark evidence.

Other candidates may be added if there is a clear reason.

## Proposed evaluation

Create a small, equivalent prototype for each serious candidate:
- Startup and idle memory.
- Directory enumeration.
- Time to first visible entry.
- Incremental rendering.
- Scroll and selection behavior in large directories.
- Basic navigation.
- Packaging and development complexity.
- Keyboard and accessibility support.
- Windows behavior and Linux feasibility.

Record build versions, hardware, OS, datasets, and repeated measurements.

## Decision

**Not yet made.** Do not build the full application until the project owner reviews the technical spike and approves an option.

## Consequences

The initial codebase must avoid deep framework coupling before this decision is approved. Keep product requirements and filesystem behavior independent of the selected UI framework.
