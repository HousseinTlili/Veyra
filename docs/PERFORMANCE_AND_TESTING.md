# Veyra — Performance and Testing Strategy

## 1. Performance principles

Performance claims must come from repeatable measurements on documented hardware and test data. Do not claim Veyra is faster than File Explorer or another tool without evidence.

- Benchmark before optimizing.
- Keep filesystem work off the UI thread.
- Use bounded concurrency and backpressure.
- Avoid loading whole large directories into memory when incremental rendering is possible.
- Virtualize large lists.
- Keep indexing controllable.
- Track regressions over time.

## 2. Benchmark workloads

- Small directory with a few dozen entries.
- Large directory with tens of thousands of entries.
- Representative tree containing at least 100,000 files.
- Deeply nested directory tree.
- Many small files.
- A smaller number of very large files.
- Local SSD and slower/removable storage.
- Cold-start and warm-start runs.
- Large search scope and repeated queries.
- Concurrent browsing and indexing.

Use reproducible generated datasets. Do not benchmark against personal folders or disclose personal paths in reports.

## 3. Metrics

- Application startup time.
- Time to first visible entries.
- Time to complete enumeration.
- Search latency for first and repeated queries.
- Scroll and selection responsiveness.
- Memory at idle and under load.
- CPU and disk activity during indexing.
- Cancellation latency.
- Recovery time after interruption.
- Installer/package size.

For every result, record:
- Hardware and OS version.
- Filesystem and storage type.
- Dataset shape and count.
- Warm/cold condition.
- Build mode and version.
- Measurement procedure and repeated-run statistics.

## 4. Testing layers

### Unit tests
Path handling, filters, conflict policies, state transitions, query parsing, and serialization.

### Integration tests
Real filesystem behavior in disposable temporary directories.

### Fault-injection tests
Simulated I/O failures, process interruption, cancellation, full volumes, and permissions.

### UI tests
Navigation, selection, dialogs, keyboard workflows, focus order, and accessibility.

### Platform tests
Windows first. Add Linux tests when Linux support is actively implemented.

### Security tests
Malformed files, archive traversal, parser limits, permission boundaries, link handling, and sensitive-data handling.

### Performance tests
Repeatable workloads and saved baselines.

## 5. Definition of done

A task is complete only when:
- It meets the requirement and acceptance criteria.
- Relevant tests pass.
- Failure states and edge cases are considered.
- Existing behavior has not regressed.
- Security/data-safety impact is reviewed.
- Performance impact is measured when relevant.
- Documentation is updated.
- The Git diff contains only intended changes.
- Known limitations are reported.

## 6. Release gates

Before any release:
- Clean reproducible build.
- Automated tests pass.
- Manual smoke test on supported Windows version.
- Operation recovery checks pass.
- Security and dependency changes reviewed.
- No known data-loss issue remains unresolved.
- Known limitations and unsupported formats/platforms are documented.
