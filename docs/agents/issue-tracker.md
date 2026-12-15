# Issue tracker: GitHub

Issues and specs live in GitHub Issues for `HousseinTlili/Veyra`. Use the `gh` CLI in the local repository. When working in Codex, use the connected GitHub integration for operations it supports; use `gh` for labels, sub-issues, and issue dependencies when needed. Before the first issue write, verify the target repository is `HousseinTlili/Veyra`.

## Conventions

- Create issues with `gh issue create --title ... --body ...`.
- Read issues with `gh issue view <number> --json number,title,body,labels,comments`.
- List issues with `gh issue list`, scoped by state and labels.
- Link decision tickets as sub-issues when supported; otherwise include `Part of #<map>` and task-list links in the map.
- Use native GitHub issue dependencies for blockers when available; otherwise record `Blocked by: #<n>` in each ticket body.
- Comment with `gh issue comment`; apply/remove labels with `gh issue edit --add-label/--remove-label`; close after recording the resolution.

## Pull requests as a triage surface

No. Pull requests are not treated as feature requests.

## Wayfinding operations

- Map: one issue labelled `wayfinder:map`, with Destination, Notes, Decisions so far, Not yet specified, and Out of scope.
- Child ticket: one issue per decision, linked to the map and labelled `wayfinder:research`, `wayfinder:prototype`, `wayfinder:grilling`, or `wayfinder:task`.
- Claim: assign the issue to the driving developer before work.
- Resolve: comment with the answer, close the issue, and add a context pointer to Decisions so far.
