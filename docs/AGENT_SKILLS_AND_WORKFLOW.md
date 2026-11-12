# Veyra — Agent Skills and Engineering Workflow

## Purpose

Veyra adopts selected engineering workflows from [Matt Pocock's skills repository](https://github.com/mattpocock/skills). The goal is to make planning, decision-making, specification, implementation, testing, review, and handoffs repeatable.

These skills are composable workflows, not a rigid development framework. Veyra's own `AGENTS.md`, approved requirements, security constraints, and approved ADRs remain authoritative.

## Compatibility and installation

Google Antigravity supports the Agent Skills format. Workspace skills are discovered from:

```text
<workspace-root>/.agents/skills/<skill-name>/SKILL.md
```

For Veyra, install skills at workspace scope so they apply only to this repository.

**Installer caution:** Matt Pocock's current README lists supported named integrations for the `npx skills` installer but does not explicitly list Antigravity among its named CLI targets. Do not assume `npx skills@latest add mattpocock/skills -a antigravity` is supported. The reliable route is to obtain the selected skill directories from the official repository and copy them to `.agents/skills/`, then verify that Antigravity discovers them.

Preserve the upstream MIT license notice when copying the original skill files. Do not silently overwrite existing local skill folders when updating; compare changes first.

Official references:
- Matt Pocock skills repository: https://github.com/mattpocock/skills
- Engineering skills catalog: https://github.com/mattpocock/skills/tree/main/skills/engineering
- Productivity skills catalog: https://github.com/mattpocock/skills/tree/main/skills/productivity
- Antigravity Agent Skills docs: https://antigravity.google/docs/skills

## Selected skills

Matt's repository distinguishes user-invoked orchestration skills from model-invoked reusable disciplines. Preserve that distinction. An explicitly user-invoked workflow should be deliberately requested by the project owner, rather than assumed to run automatically.

### User-invoked engineering workflows

| Skill | Veyra use |
|---|---|
| `setup-matt-pocock-skills` | One-time repository setup: issue tracker, triage vocabulary if triage is installed, domain-doc layout |
| `ask-matt` | Route to the right skill/workflow when unsure |
| `wayfinder` | Map a large greenfield effort as decision tickets; resolve unknowns before implementation |
| `grill-with-docs` | Focused alignment interview for a design/change that can be settled in one session; updates domain language and ADRs through its dependencies |
| `to-spec` | Synthesize an agreed conversation and codebase context into an implementation spec |
| `to-tickets` | Turn an approved spec into small vertical-slice tickets with explicit blockers |
| `implement` | Implement approved work using TDD at agreed seams and a separate review |
| `retro` | Improve the agent environment after a meaningful session or milestone |

### Model-invoked engineering disciplines

| Skill | Veyra use |
|---|---|
| `grilling` | Ask detailed questions that expose assumptions and resolve decisions with the owner |
| `domain-modeling` | Sharpen terminology, challenge ambiguous terms, and update `GLOSSARY.md` and ADRs |
| `research` | Investigate blocking facts using primary sources and save cited findings in the repository |
| `prototype` | Build a clearly marked throwaway prototype to answer a UI or behavior question |
| `codebase-design` | Design module depth, boundaries, interfaces, adapters, and test seams |
| `tdd` | Red-green-refactor, one behavior slice at a time |
| `code-review` | Review a fixed Git diff along two separate axes: standards and spec compliance |
| `diagnosing-bugs` | Reproduce, minimize, hypothesize, instrument, fix, and regression-test difficult bugs |
| `writing-for-agents` | Write clear agent instructions and repository steering files |

### Productivity support

- `handoff`: create a concise handoff when work moves between sessions or agents.
- `wait-what`: re-explain a concept when the shared terminology or plan is not landing.
- `grill-me`: use when there is no working repository to write to; inside the repository, prefer `grill-with-docs`.
- `teach`: use when the project owner explicitly wants a concept taught over multiple sessions.

### Later or optional

- `triage`: useful when an incoming issue queue exists and the skill is installed/configured.
- `implement-spec`: supports parallel work across a ticket graph. Do not use during the early filesystem core until module boundaries, isolated worktrees/branches, and integration practices are mature.
- `pr`: use after Veyra adopts pull requests on a remote repository.
- `wizard`: use for guided human-only setup such as credentials, provisioning, or migrations.

## Veyra workflow

### 0. Set up the repository once

Run `setup-matt-pocock-skills` once per repository. It is a user-invoked setup workflow; the agent must present findings and ask the owner to choose the tracker and other repository conventions.

For Veyra, the initial recommendation is **local Markdown tickets** because the repository and remote issue tracker have not yet been established. Matt's setup skill supports local Markdown under `.scratch/`. Revisit GitHub Issues after a remote repository exists and the owner chooses it.

Use one project context initially:
- Root `GLOSSARY.md`.
- `docs/adr/` for consequential architectural decisions.
- Tracker configuration under `docs/agents/`.
- Local tickets under `.scratch/<feature-slug>/issues/` if local Markdown is chosen.

Do not invent a GitHub remote or credentials. Do not configure triage labels unless the `triage` skill is installed.

### 1. Map Veyra with Wayfinder

Veyra is a multi-session greenfield effort with significant unknowns. Start with `wayfinder`.

Wayfinder is a **decision map, not an implementation plan**:
- Destination: an approved MVP specification, evidence-backed technology choice, and a clear route to the first safe vertical slice.
- Each map ticket should be a question or decision, not "build feature X".
- The map indexes decisions and links to their detail; it should not duplicate the detail.
- Resolve one decision ticket per session, with the owner involved for human decisions.
- Research tickets can be handled against primary sources, potentially in the background.
- Prototype tickets answer questions that discussion alone cannot settle.
- Keep implementation tasks out of the decision map.
- When the route is clear, hand off to specification.

### 2. Resolve ambiguity and build the domain model

Use `grill-with-docs` for focused changes that can be aligned in one session. The upstream skill delegates to `grilling` and `domain-modeling`; both dependencies must be present.

When a term becomes precise, update root `GLOSSARY.md`. The glossary contains definitions only, not implementation details or scratch notes.

Create ADRs sparingly: only when the decision is meaningfully hard to reverse, surprising without context, and the result of a genuine trade-off. Store ADRs in `docs/adr/`.

### 3. Research and prototype

Use `research` when a decision depends on external facts. Prefer primary sources such as official Windows documentation, Rust crate documentation, platform specifications, standards, and upstream source code. Save findings in a cited Markdown note.

Use `prototype` when an interaction or state-model question is difficult to answer in prose. Prototype code must be throwaway, clearly marked, easy to run, and separate from production code. Capture the decision it settles and keep the prototype outside the production path.

Use `codebase-design` when shaping deep modules, public interfaces, test seams, and platform adapters.

### 4. Produce a feature specification

Use `to-spec` only after relevant unknowns are resolved. It synthesizes agreed decisions; it is not the interview stage.

Each spec should include:
- Problem statement and solution.
- User stories.
- Approved implementation decisions and interfaces.
- Agreed test seams and testing decisions.
- Out-of-scope items.
- Further notes and constraints.

For filesystem features, test seams must be agreed before tests or implementation are written.

### 5. Break the spec into tickets

Use `to-tickets` to create tracer-bullet vertical slices. Each ticket should deliver a narrow but complete behavior through the relevant layers and be independently verifiable in a fresh context.

For local Markdown tracking:
- One ticket per file.
- Location: `.scratch/<feature-slug>/issues/<NN>-<slug>.md`.
- Number tickets in dependency order.
- State what the ticket builds, its blockers, status, and observable acceptance criteria.
- Only genuine dependencies should be blockers.

Review the proposed granularity and dependency edges with the project owner before publishing tickets.

### 6. Implement with TDD

Use `implement` for approved tickets or small specs. It should use `tdd` at pre-agreed seams:
1. Confirm public behavior and test seam.
2. Write one meaningful failing test.
3. Implement the smallest behavior that makes it pass.
4. Refactor while keeping tests green.
5. Repeat in vertical slices.

Tests should verify behavior through public interfaces, not private implementation details. Filesystem tests must use disposable temporary fixtures, never personal folders.

Run focused checks regularly and the relevant full suite before completion.

### 7. Review independently

Use `code-review` against a fixed Git reference and a non-empty diff.

Keep its two axes distinct:
- **Standards:** Does the change follow project standards and avoid relevant code smells?
- **Spec:** Does the change faithfully implement the originating requirements and acceptance criteria?

For Veyra, prioritize data safety, failure semantics, cancellation, recovery, path handling, and privacy.

**Project-specific override:** Some generic skill flows suggest committing after implementation. Veyra agents must stop before committing and ask the owner for approval. No automatic commit, destructive operation, architecture change, dependency addition, or system-wide modification without approval.

### 8. Debug, hand off, and improve the process

- Use `diagnosing-bugs` for difficult bugs and performance regressions, and add regression tests.
- Use `handoff` to preserve current state, decisions, files, tests, and next action between sessions.
- Use `retro` after milestones to improve tools, tests, and project instructions.
- Use `ask-matt` when choosing a workflow is unclear.

## Veyra guardrails

- The project owner retains product and architecture decisions.
- Never auto-approve destructive filesystem behavior.
- Never run tests against personal folders.
- Never delete move sources before destination verification.
- Never grant unrestricted administrator access.
- Never let AI bypass the operation manager or confirmation flows.
- Never silently change dependencies, scope, or platform commitments.
- Use isolated branches/worktrees for parallel tasks; avoid parallel edits to shared or tightly coupled filesystem code.
- A successful build is not proof of correctness.

## Initial Veyra run

**Current stage:** before application code exists.

Recommended sequence:
1. Install and verify selected skill folders in Antigravity.
2. Run `setup-matt-pocock-skills` once and choose the initial issue tracker.
3. Start `wayfinder` with the destination: "An approved MVP specification, a validated desktop technology choice, and an actionable plan for the first safe vertical slice."
4. Resolve decision tickets in order.
5. Once the map is clear, use `to-spec`, then `to-tickets`.
6. Start implementation only after approval, using `implement` + `tdd` + `code-review`.

Do not ask Antigravity to build the entire file manager immediately.
