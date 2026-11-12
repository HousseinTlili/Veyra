# Veyra — Roadmap

This roadmap is sequence-oriented, not a committed delivery schedule. Estimate scope only after the technical spike.

## Phase 0 — Product definition

**Focus**
- Validate product vision and MVP boundary.
- Confirm measurable requirements.
- Define key UX journeys.
- Identify safety, privacy, and platform risks.

**Exit criteria**
- Product owner approves the MVP requirement set.
- Open decisions are visible and assigned.
- Initial UX flows are documented.

## Phase 1 — Technical spike

**Focus**
- Compare candidate desktop stacks.
- Prototype directory enumeration and incremental rendering.
- Test UI/backend boundary.
- Measure first-visible time, enumeration, scrolling, and memory.

**Exit criteria**
- Repeatable benchmark results exist.
- Framework choice is documented in ADR-0001.
- Main architecture trade-offs are understood.

## Phase 2 — Engineering foundation

**Focus**
- Create repository and project skeleton.
- Set up build, formatting, linting, and tests.
- Define typed errors and logging.
- Create safe temporary-directory test fixtures.
- Establish CI where appropriate.

**Exit criteria**
- A clean checkout builds and tests reproducibly.
- Agent instructions and docs are integrated.
- No broad filesystem permission is needed for normal development.

## Phase 3 — Core explorer

**Focus**
- Navigation, list view, sorting, selection, tabs.
- Basic metadata and properties.
- Core create/rename/copy/move/delete operations.
- Operation queue and conflict handling.

**Exit criteria**
- Common browsing tasks work reliably on Windows 11.
- Core operations pass tests including failure paths.

## Phase 4 — Reliability and search

**Focus**
- Journal and interruption recovery.
- Search within folder and selected scopes.
- Indexing controls and exclusions.
- Large-directory and performance work.

**Exit criteria**
- Core operation tests pass under fault injection.
- Search/indexing behavior is measurable and controllable.

## Phase 5 — Preview and polish

**Focus**
- Limited safe preview providers.
- Accessibility and keyboard refinement.
- UX and performance polish.

**Exit criteria**
- Supported previews are documented and tested against malformed inputs.
- Core workflows meet UX and performance budgets.

## Phase 6 — Advanced local tools

**Focus**
- Conversion adapters.
- Storage insights.
- Encrypted vault design and security review.
- Optional AI exploration.

**Exit criteria**
- Each feature has its own security, dependency, and acceptance review.

## Phase 7 — Linux and release readiness

**Focus**
- Linux platform adapters.
- Packaging and compatibility.
- Documentation, migration, and release process.

**Exit criteria**
- Supported platform test suites pass.
- Release checklist is complete.

## Immediate next actions

1. Create a Git repository and place this specification pack at its root.
2. Review and approve the MVP requirements.
3. Run a read-only repository/planning review with Antigravity.
4. Design the technical spike and benchmark harness.
5. Approve the architecture decision only after evidence is available.
