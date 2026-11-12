# Veyra — Search and Indexing

## 1. Goals

Search should become a core Veyra strength without making the machine feel slower or indexing locations the user excluded.

## 2. Search levels

1. **Direct search:** name and path matching within current folder or selected scope.
2. **Indexed search:** search across user-selected locations.
3. **Metadata search:** type, extension, size, and modified time.
4. **Optional content search:** text extraction from supported formats, explicitly enabled and scoped.
5. **Future semantic search:** optional on-device AI methods.

## 3. Indexing requirements

- The user chooses indexed drives/folders.
- Exclusions are visible, persistent, and honored.
- Indexing can be paused and resumed.
- Sensitive/system folders are not included by default without user choice.
- Removable and network volumes have separate policies.
- Background resource use is bounded.
- The index is rebuildable and never authoritative for file existence.
- Permission boundaries are respected.
- Periodic reconciliation handles missed filesystem notifications.

## 4. Windows considerations

Evaluate standard enumeration and NTFS change-notification mechanisms such as the USN Change Journal for incremental updates. Do not assume the USN Journal is available or applicable to every volume. A scan-based fallback is required.

## 5. Linux considerations

Define a platform-neutral interface first. Later evaluate filesystem watchers and scan-based reconciliation for supported filesystems. Do not promise parity before implementation and testing.

## 6. Search correctness

- Deleted or moved files must not remain indefinitely as valid results.
- Permission changes must not cause inaccessible content to be exposed.
- Index corruption must be recoverable through rebuild.
- Exclusion changes must take effect predictably.
- Duplicate or stale notifications must not corrupt the index.
- Search results should reveal their location and distinguish indexed metadata from content-derived matches.

## 7. Open decisions

- [ ] Default indexing scope.
- [ ] Whether indexing is opt-in per drive or folder.
- [ ] Metadata fields for MVP.
- [ ] Index database choice and schema.
- [ ] Reconciliation frequency and resource policy.
- [ ] Content-search format allowlist.
