# Veyra — Specification Pack v0.1

**Status:** Initial planning baseline  
**Version:** 0.1  
**Scope:** Product definition and engineering guidance before implementation  
**Platform target:** Windows 11 first; Linux later

Welcome to the Veyra specification pack. These documents describe the product direction, first-release scope, engineering constraints, quality expectations, and the rules that an AI coding agent must follow.

This pack is intentionally a **planning baseline**, not a claim that every architecture choice has been proven. Items marked *proposed*, *candidate*, or *open* must not be treated as finalized decisions.

## Start here

1. Read the root-level `AGENTS.md`.
2. Read `docs/PRODUCT_VISION.md` and `docs/PRODUCT_REQUIREMENTS.md`.
3. Read `docs/ARCHITECTURE.md` and the relevant specialist specification before proposing implementation.
4. Review `docs/adr/0001-technology-selection.md` before creating the application shell.
5. Use `docs/IMPLEMENTATION_TASK_TEMPLATE.md` to define one bounded task at a time.

## Document map

| File | Purpose |
|---|---|
| `AGENTS.md` | Mandatory working rules for Antigravity and other coding agents |
| `GLOSSARY.md` | Shared product/domain vocabulary; definitions only |
| `docs/AGENT_SKILLS_AND_WORKFLOW.md` | How Veyra adopts Matt Pocock's composable agent workflows |
| `docs/PRODUCT_VISION.md` | Product identity, principles, users, and scope boundaries |
| `docs/PRODUCT_REQUIREMENTS.md` | Functional and non-functional requirements with IDs and priorities |
| `docs/UX_DIRECTION.md` | Experience principles and initial interaction model |
| `docs/ARCHITECTURE.md` | Proposed system boundaries and candidate technology direction |
| `docs/FILE_OPERATIONS_SAFETY.md` | Copy/move/delete semantics, operation states, and recovery expectations |
| `docs/FILE_COPY_PASTE_POLICY.md` | Owner-approved Veyra-only file and directory copy/paste policy |
| `docs/FILE_OPERATIONS_SAFETY_POLICY.md` | Owner-approved detailed cross-volume copy/move policy (Version 7.1) |
| `docs/INTERRUPTION_JOURNAL_POLICY.md` | Owner-approved journal and interruption-recovery policy (Version 2.3); storage-engine choice pending prototype |
| `docs/SEARCH_AND_INDEXING.md` | Search levels, indexing policy, and platform considerations |
| `docs/SECURITY_AND_PRIVACY.md` | Threat areas, privacy defaults, vault and AI guardrails |
| `docs/PERFORMANCE_AND_TESTING.md` | Benchmark workloads, metrics, test strategy, and release gates |
| `docs/BENCHMARKS.md` | Measured release-mode 10k/100k synthetic benchmark baseline & hot-path improvements |
| `docs/ROADMAP.md` | Phases, exit criteria, and current status |
| `docs/IMPLEMENTATION_TASK_TEMPLATE.md` | Template for giving Antigravity a reviewable task |
| `docs/adr/0001-technology-selection.md` | Records the current stack decision as provisional and unresolved |

## Authority and synchronization

- The **Git repository** is the version-controlled source of truth for implementation specifications and code.
- The **Notion Veyra Project Hub** is the human-facing project dashboard, planning overview, and decision-navigation page.
- When a project-level decision changes, update the relevant repository document and the corresponding Notion page.
- A coding agent must not silently resolve an open product or architecture decision. It must explain the options and ask for approval or record a clearly isolated experiment.

## Current decisions

- Project name: **Veyra** (availability checks are still required before public launch).
- Windows 11 first; Linux later.
- Veyra initially runs alongside Windows File Explorer. It does not replace the Windows shell.
- ChatGPT is used for planning, architecture reasoning, and review.
- Google Antigravity is the primary implementation agent.
- Git is used for source control and review.
- Tauri 2 + React/TypeScript + Rust was selected by the project owner in ADR-0001 on 2026-11-13. Issue #10's focused prototype validated the stack for large-directory interaction; exploratory measurements are recorded in `.scratch/spike/` and are not acceptance budgets.

## Before writing application code

The first engineering milestone is a technical spike that evaluates the candidate desktop stack, validates the frontend/backend boundary, and measures a small set of representative workloads. Do not attempt to implement the entire product from this document in one pass.
