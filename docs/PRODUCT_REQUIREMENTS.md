# Veyra — Product Requirements

## 1. How to read this document

Requirement IDs are stable references for implementation tasks and tests.

- **P0:** required for the first usable release.
- **P1:** valuable soon after the initial release.
- **P2:** later capability.
- **Candidate:** needs technical validation before commitment.
- **Open:** product owner decision required.

A requirement is not complete until its acceptance criteria are satisfied and relevant tests pass.

## 2. MVP functional requirements

### Navigation and browsing

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| NAV-001 | P0 | Navigate local drives and directories | User can enter a location, navigate into a folder, and return to the parent |
| NAV-002 | P0 | Display folder contents | Entries appear with a clear loading/empty/error state |
| NAV-003 | P0 | Support list view | User can inspect names and relevant metadata in a list |
| NAV-004 | P0 | Sort folder contents | User can sort by at least name, type, size, and modified time where available |
| NAV-005 | P0 | Support multi-selection | Mouse and keyboard selection work predictably |
| NAV-006 | P0 | Support tabs | User can open and switch between multiple locations without losing each tab's navigation context |
| NAV-007 | P0 | Support split-pane workflow | User can inspect two locations simultaneously and understand the active pane |
| NAV-008 | P0 | Display path/breadcrumb context | User can identify current location and navigate to parent segments |
| NAV-009 | P0 | Support gallery and zoom | User can switch between details and gallery layouts, resize gallery tiles, and see bounded lazy-loaded image thumbnails |

### File operations

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| OPS-001 | P0 | Create folders | New folder is created at the selected location; errors are reported |
| OPS-002 | P0 | Rename files and folders | Rename reports conflicts and permission errors; no silent replacement |
| OPS-003 | P0 | Copy files and folders | Progress and failures are visible; existing destinations require explicit conflict handling |
| OPS-004 | P0 | Move files and folders | Source removal occurs only after the destination stage satisfies the approved policy |
| OPS-005 | P0 | Delete to Recycle Bin where supported | User can distinguish recoverable deletion from permanent deletion |
| OPS-006 | P0 | Report operation progress | UI shows operation state and progress without freezing |
| OPS-007 | P0 | Resolve conflicts | User can choose among supported actions such as skip, rename, or replace |
| OPS-008 | P0 | Cancel operations safely | Cancellation stops at documented safe boundaries and reports completed/remaining work |
| OPS-009 | P0 | Report partial failures | Batch results distinguish successful, skipped, failed, and unresolved items |
| OPS-010 | P0 | Recover interrupted long operations | Startup recovery inspects durable operation state and offers safe choices; it does not blindly repeat destructive steps |

### Search and metadata

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| SEA-001 | P0 | Search names in current folder | Search returns matching entries and remains responsive on the agreed test folder |
| SEA-002 | P0 | Search selected locations | User can explicitly choose locations to index and search; exact defaults and exclusions remain open |
| SEA-003 | P0 | Filter by metadata | Supported filters include type, size, and modified date |
| SEA-004 | P1 | Exclude locations from indexing | Exclusions persist and are honored by indexing and search |
| SEA-005 | P1 | Pause/resume indexing | User can control background indexing |
| SEA-006 | P2 | Optional content search | Only supported content types and explicitly selected locations are scanned |
| SEA-007 | P2 | Semantic/local-AI search | Must be optional and governed by SECURITY_AND_PRIVACY requirements |

### Preview and settings

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| PRE-001 | P0 | Preview plain text, PNG, and JPG files | Preview is read-only; malformed input cannot crash the app or alter the original |
| PRE-002 | P0 | Show basic file properties | Properties include available metadata and meaningful error states |
| SET-001 | P0 | Remember user preferences | Safe preferences persist across restart |
| SET-002 | P0 | Configure indexing exclusions | User can review and change excluded locations |

## 3. Non-functional requirements

| ID | Priority | Requirement | Acceptance criteria |
|---|---|---|---|
| NFR-001 | P0 | UI responsiveness | Filesystem operations do not block the UI thread |
| NFR-002 | P0 | Safe operation semantics | OPS requirements and their failure-path tests pass |
| NFR-003 | P0 | Local-first behavior | No file-content upload occurs by default |
| NFR-004 | P0 | Error transparency | Errors are visible and do not become silent success |
| NFR-005 | P0 | Testability | Core filesystem logic can be tested using disposable fixtures |
| NFR-006 | P0 | Maintainable boundaries | UI, operation engine, indexing, and platform adapters remain separated |
| NFR-007 | P0 | Accessibility baseline | Keyboard use, visible focus, contrast, and text scaling are supported; screen-reader support is deferred |
| NFR-011 | P0 | Localized UI | MVP UI supports English, French, and Arabic, including right-to-left layout for Arabic |
| NFR-008 | P1 | Large-directory behavior | Performance is measured on agreed representative datasets |
| NFR-009 | P1 | Privacy-conscious diagnostics | Logs avoid file contents and minimize sensitive path data |
| NFR-010 | Later | Linux support | Platform-specific test suite passes before Linux is declared supported |

## 4. Explicitly out of scope for MVP

- Replacing the Windows shell or disabling File Explorer.
- Redirecting every OS folder-open request.
- Full cloud-storage provider functionality.
- Broad batch conversion across all file formats.
- Production encrypted vaults.
- AI-driven destructive actions.
- Automatic content uploads to external AI services.
- Arbitrary script execution from the file manager.

## 5. Open product decisions

- [ ] Default indexing scope and exclusions.
- [ ] Exact Recycle Bin integration and unsupported-platform behavior.
- [ ] Operation conflict policy details.
- [ ] First-release performance budgets after baseline measurements.
