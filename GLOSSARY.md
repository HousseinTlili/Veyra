# Veyra — Domain Glossary

This glossary defines the shared language used in product discussions, specifications, tests, and code. It contains concepts and meanings only; implementation decisions belong in ADRs and technical specifications.

| Term | Definition |
|---|---|
| **File item** | A file-system entry presented by Veyra, such as a file, directory, or supported link-like entry. |
| **Location** | A path or addressable place in which file items can be browsed. |
| **Current location** | The location currently displayed in a workspace pane or tab. |
| **Workspace** | The active browsing area in which a user works with one or more locations. |
| **Tab** | A named browsing context that preserves its own current location and view state. |
| **Pane** | One browsing surface within the workspace; a split-pane layout contains more than one pane. |
| **Selection** | The set of file items the user has currently selected. |
| **File operation** | An action that changes or inspects file-system state, such as copy, move, rename, or delete. |
| **Operation job** | A requested file operation together with its progress, state, and outcome. |
| **Operation queue** | The visible collection of pending and active operation jobs. |
| **Operation journal** | The durable record used to understand and recover eligible interrupted operations. |
| **Conflict** | A condition in which an operation cannot proceed as requested without a user or policy decision, such as a destination name already existing. |
| **Partial completion** | An operation or batch in which some requested work succeeded while other work was skipped, failed, or remains unresolved. |
| **Search scope** | The set of locations the user intends a search to cover. |
| **Index** | A derived collection of searchable information about selected file items; it is not the source of truth. |
| **Indexing** | The process of collecting and updating information for the search index. |
| **Index exclusion** | A location or category intentionally omitted from indexing. |
| **Preview** | A read-only representation of a supported file item shown without opening its normal editing application. |
| **Preview provider** | A capability that knows how to safely produce a preview for one or more file types. |
| **Conversion** | Producing a new file in a different format or representation from an input file. |
| **Vault** | A protected storage area intended to keep its contents encrypted at rest. A password prompt alone does not make something a vault. |
| **Local-first** | A product approach in which core data and workflows remain on the user's device by default, with external services used only when explicitly needed and explained. |
| **Platform adapter** | The boundary through which Veyra handles operating-system-specific behavior. |
| **Recovery** | The process of inspecting an interrupted or failed operation and offering safe next steps without assuming that it can always be rolled back. |
