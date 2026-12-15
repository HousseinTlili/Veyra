import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type SpaceLensItem = {
  path: string;
  name: string;
  kind: string;
  sizeBytes: number;
  fileCount: number;
  sharePercent: number;
};

export type SpaceLensReport = {
  rootPath: string;
  totalBytes: number;
  totalFiles: number;
  totalDirs: number;
  skippedEntries: number;
  truncated: boolean;
  elapsedMs: number;
  topChildren: SpaceLensItem[];
  largestFiles: SpaceLensItem[];
};

export type CleanupCandidate = {
  path: string;
  name: string;
  category: string;
  reason: string;
  sizeBytes: number;
  fileCount: number;
};

export type CleanupScanReport = {
  rootPath: string;
  totalReclaimableBytes: number;
  skippedEntries: number;
  elapsedMs: number;
  candidates: CleanupCandidate[];
};

export type DuplicateGroup = {
  digest: string;
  fileSize: number;
  reclaimableBytes: number;
  confirmedExact: boolean;
  paths: string[];
};

export type DuplicateScanReport = {
  rootPath: string;
  scannedFiles: number;
  sizeCandidateGroups: number;
  partialHashGroups: number;
  confirmedGroups: DuplicateGroup[];
  totalReclaimableBytes: number;
  skippedEntries: number;
  elapsedMs: number;
};

const BAR_COLORS = ["#8b5cf6", "#3b82f6", "#10b981", "#f59e0b", "#ec4899", "#06b6d4"];

function formatIntelBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes;
  let idx = -1;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`;
}

export function StorageIntelModal(props: {
  rootPath: string;
  onNavigateFolder: (path: string) => void;
  onMoveToRecycleBin: (paths: string[]) => Promise<void>;
  onNotify: (message: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"space" | "cleanup" | "duplicates">("space");
  const [scanBusy, setScanBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [spaceReport, setSpaceReport] = useState<SpaceLensReport | null>(null);
  const [cleanupReport, setCleanupReport] = useState<CleanupScanReport | null>(null);
  const [dupReport, setDupReport] = useState<DuplicateScanReport | null>(null);

  const [selectedCleanupPaths, setSelectedCleanupPaths] = useState<Set<string>>(new Set());
  const [selectedDupPaths, setSelectedDupPaths] = useState<Set<string>>(new Set());
  const [confirmCleanupStep, setConfirmCleanupStep] = useState(false);
  const [confirmDupStep, setConfirmDupStep] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  async function runSpaceLens() {
    setScanBusy(true);
    setError(null);
    try {
      const report = await invoke<SpaceLensReport>("analyze_folder_space", { path: props.rootPath });
      setSpaceReport(report);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setScanBusy(false);
    }
  }

  async function runCleanupScan() {
    setScanBusy(true);
    setError(null);
    setConfirmCleanupStep(false);
    setSelectedCleanupPaths(new Set());
    try {
      const report = await invoke<CleanupScanReport>("scan_cleanup_candidates", { path: props.rootPath });
      setCleanupReport(report);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setScanBusy(false);
    }
  }

  async function runDupScan() {
    setScanBusy(true);
    setError(null);
    setConfirmDupStep(false);
    setSelectedDupPaths(new Set());
    try {
      const report = await invoke<DuplicateScanReport>("find_exact_duplicates", {
        path: props.rootPath,
        minSizeBytes: 1024,
      });
      setDupReport(report);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setScanBusy(false);
    }
  }

  useEffect(() => {
    void runSpaceLens();
    return () => {
      void invoke("cancel_storage_scan").catch(() => {});
    };
  }, [props.rootPath]);

  useEffect(() => {
    if (tab === "cleanup" && !cleanupReport && !scanBusy) {
      void runCleanupScan();
    } else if (tab === "duplicates" && !dupReport && !scanBusy) {
      void runDupScan();
    }
  }, [tab]);

  const cleanupSelectedBytes = useMemo(() => {
    if (!cleanupReport) return 0;
    return cleanupReport.candidates
      .filter((c) => selectedCleanupPaths.has(c.path))
      .reduce((acc, c) => acc + c.sizeBytes, 0);
  }, [cleanupReport, selectedCleanupPaths]);

  const dupSelectedBytes = useMemo(() => {
    if (!dupReport) return 0;
    let total = 0;
    for (const grp of dupReport.confirmedGroups) {
      for (const p of grp.paths) {
        if (selectedDupPaths.has(p)) total += grp.fileSize;
      }
    }
    return total;
  }, [dupReport, selectedDupPaths]);

  async function executeCleanupDelete() {
    if (selectedCleanupPaths.size === 0 || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await props.onMoveToRecycleBin(Array.from(selectedCleanupPaths));
      setConfirmCleanupStep(false);
      await runCleanupScan();
    } catch (reason) {
      props.onNotify(String(reason));
    } finally {
      setDeleteBusy(false);
    }
  }

  async function executeDupDelete() {
    if (selectedDupPaths.size === 0 || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await props.onMoveToRecycleBin(Array.from(selectedDupPaths));
      setConfirmDupStep(false);
      await runDupScan();
    } catch (reason) {
      props.onNotify(String(reason));
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div
      className="confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <section className="theme-modal storage-modal" role="dialog" aria-modal="true" aria-label="Storage Intelligence">
        <header className="theme-modal-header">
          <div>
            <span className="eyebrow">STORAGE INTELLIGENCE · SYMLINK-SAFE · RECYCLE BIN ONLY</span>
            <h2 title={props.rootPath}>{props.rootPath}</h2>
          </div>
          <div className="quicklook-header-actions">
            {scanBusy && (
              <button
                type="button"
                className="action-btn"
                onClick={() => void invoke("cancel_storage_scan").catch(() => {})}
              >
                Cancel scan
              </button>
            )}
            <button type="button" className="icon-button" aria-label="Close Storage Intelligence" onClick={props.onClose}>
              ×
            </button>
          </div>
        </header>

        <div className="storage-tabs" role="tablist" aria-label="Storage analysis views">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "space"}
            className={`palette-mode-tab ${tab === "space" ? "active" : ""}`}
            onClick={() => setTab("space")}
          >
            Space Lens
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "cleanup"}
            className={`palette-mode-tab ${tab === "cleanup" ? "active" : ""}`}
            onClick={() => setTab("cleanup")}
          >
            Cleanup {cleanupReport ? `(${cleanupReport.candidates.length})` : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "duplicates"}
            className={`palette-mode-tab ${tab === "duplicates" ? "active" : ""}`}
            onClick={() => setTab("duplicates")}
          >
            Duplicates {dupReport ? `(${dupReport.confirmedGroups.length})` : ""}
          </button>
        </div>

        <div className="theme-modal-body storage-body">
          {error && <div className="app-error" role="alert">{error}</div>}

          {tab === "space" && (
            scanBusy && !spaceReport ? (
              <div className="command-palette-empty" role="status">Analyzing folder sizes safely…</div>
            ) : spaceReport ? (
              <div className="storage-panel">
                <div className="storage-summary-grid">
                  <div className="storage-metric">
                    <span className="eyebrow">TOTAL SIZE</span>
                    <strong>{formatIntelBytes(spaceReport.totalBytes)}</strong>
                  </div>
                  <div className="storage-metric">
                    <span className="eyebrow">FILES</span>
                    <strong>{spaceReport.totalFiles.toLocaleString()}</strong>
                  </div>
                  <div className="storage-metric">
                    <span className="eyebrow">FOLDERS</span>
                    <strong>{spaceReport.totalDirs.toLocaleString()}</strong>
                  </div>
                  <div className="storage-metric">
                    <span className="eyebrow">SCAN TIME</span>
                    <strong>{spaceReport.elapsedMs} ms</strong>
                  </div>
                </div>

                {(spaceReport.truncated || spaceReport.skippedEntries > 0) && (
                  <div className="storage-warning-banner" role="status">
                    {spaceReport.truncated && (
                      <span>Partial scan: entry limit reached before finishing every subfolder. </span>
                    )}
                    {spaceReport.skippedEntries > 0 && (
                      <span>
                        {spaceReport.skippedEntries.toLocaleString()} item(s) skipped (access denied, symlinks, or junctions) and excluded from totals.
                      </span>
                    )}
                  </div>
                )}

                {spaceReport.topChildren.length > 0 && (
                  <div className="space-treemap-bar" aria-label="Proportional space usage">
                    {spaceReport.topChildren.slice(0, 6).map((item, idx) => (
                      <div
                        key={item.path}
                        className="space-treemap-segment"
                        style={{
                          width: `${Math.max(2, item.sharePercent)}%`,
                          backgroundColor: BAR_COLORS[idx % BAR_COLORS.length],
                        }}
                        title={`${item.name}: ${formatIntelBytes(item.sizeBytes)} (${item.sharePercent}%)`}
                      />
                    ))}
                  </div>
                )}

                <div className="storage-section-head">
                  <span className="eyebrow">TOP FOLDERS & ITEMS</span>
                  <button type="button" className="text-button" disabled={scanBusy} onClick={() => void runSpaceLens()}>
                    Rescan
                  </button>
                </div>
                <div className="space-lens-list">
                  {spaceReport.topChildren.map((item, idx) => (
                    <div className="space-lens-row" key={item.path}>
                      <div className="space-lens-row-top">
                        <span className="space-lens-name" title={item.path}>
                          {item.kind === "directory" ? "DIR" : "FILE"} · {item.name}
                        </span>
                        <span className="space-lens-stats">
                          {formatIntelBytes(item.sizeBytes)} ({item.sharePercent}%)
                        </span>
                        {item.kind === "directory" && (
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => {
                              props.onNavigateFolder(item.path);
                              props.onClose();
                            }}
                          >
                            Open
                          </button>
                        )}
                      </div>
                      <div className="space-bar-track">
                        <div
                          className="space-bar-fill"
                          style={{
                            width: `${Math.min(100, Math.max(1, item.sharePercent))}%`,
                            backgroundColor: BAR_COLORS[idx % BAR_COLORS.length],
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {spaceReport.largestFiles.length > 0 && (
                  <>
                    <div className="storage-section-head">
                      <span className="eyebrow">LARGEST FILES</span>
                    </div>
                    <div className="largest-files-list">
                      {spaceReport.largestFiles.slice(0, 10).map((file) => (
                        <div className="largest-file-row" key={file.path}>
                          <code title={file.path}>{file.name}</code>
                          <span>{formatIntelBytes(file.sizeBytes)}</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            ) : null
          )}

          {tab === "cleanup" && (
            scanBusy && !cleanupReport ? (
              <div className="command-palette-empty" role="status">Scanning for dev artifacts, caches, and empty folders…</div>
            ) : cleanupReport ? (
              <div className="storage-panel">
                <div className="cleanup-banner">
                  <span>
                    Found <strong>{cleanupReport.candidates.length}</strong> cleanup candidate{cleanupReport.candidates.length === 1 ? "" : "s"} ({formatIntelBytes(cleanupReport.totalReclaimableBytes)} reclaimable). Nothing is ever removed without explicit confirmation and Recycle Bin protection.
                  </span>
                  <button type="button" className="text-button" disabled={scanBusy} onClick={() => void runCleanupScan()}>
                    Rescan
                  </button>
                </div>

                {cleanupReport.candidates.length === 0 ? (
                  <div className="command-palette-empty">No dev artifacts, stale installers, or empty folders detected here.</div>
                ) : (
                  <div className="archive-table-scroll">
                    <table className="archive-table">
                      <thead>
                        <tr>
                          <th style={{ width: 32 }} />
                          <th>Candidate</th>
                          <th>Category</th>
                          <th style={{ textAlign: "right" }}>Size</th>
                        </tr>
                      </thead>
                      <tbody>
                        {cleanupReport.candidates.map((cand) => {
                          const checked = selectedCleanupPaths.has(cand.path);
                          return (
                            <tr key={cand.path} className={checked ? "selected" : ""}>
                              <td>
                                <input
                                  type="checkbox"
                                  aria-label={`Select cleanup candidate ${cand.name}`}
                                  checked={checked}
                                  onChange={() => {
                                    setConfirmCleanupStep(false);
                                    setSelectedCleanupPaths((prev) => {
                                      const next = new Set(prev);
                                      if (next.has(cand.path)) next.delete(cand.path);
                                      else next.add(cand.path);
                                      return next;
                                    });
                                  }}
                                />
                              </td>
                              <td>
                                <div className="archive-entry-path" title={cand.path}>{cand.name}</div>
                                <div className="cleanup-reason">{cand.reason}</div>
                              </td>
                              <td><span className="convert-cat-badge">{cand.category}</span></td>
                              <td style={{ textAlign: "right" }}>{formatIntelBytes(cand.sizeBytes)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {selectedCleanupPaths.size > 0 && (
                  <div className="cleanup-confirm-box">
                    {!confirmCleanupStep ? (
                      <div className="cleanup-confirm-row">
                        <span>
                          {selectedCleanupPaths.size} item{selectedCleanupPaths.size === 1 ? "" : "s"} selected ({formatIntelBytes(cleanupSelectedBytes)})
                        </span>
                        <button
                          type="button"
                          className="button secondary"
                          onClick={() => setConfirmCleanupStep(true)}
                        >
                          Review Cleanup
                        </button>
                      </div>
                    ) : (
                      <div className="cleanup-confirm-row">
                        <strong>
                          Confirm moving {selectedCleanupPaths.size} item{selectedCleanupPaths.size === 1 ? "" : "s"} ({formatIntelBytes(cleanupSelectedBytes)}) to Recycle Bin?
                        </strong>
                        <div className="quicklook-header-actions">
                          <button type="button" className="button secondary" onClick={() => setConfirmCleanupStep(false)}>
                            Back
                          </button>
                          <button
                            type="button"
                            className="button primary"
                            disabled={deleteBusy}
                            onClick={() => void executeCleanupDelete()}
                          >
                            {deleteBusy ? "Moving…" : "Confirm Move to Recycle Bin"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : null
          )}

          {tab === "duplicates" && (
            scanBusy && !dupReport ? (
              <div className="command-palette-empty" role="status">Running 3-stage BLAKE3 exact duplicate verification…</div>
            ) : dupReport ? (
              <div className="storage-panel">
                <div className="cleanup-banner">
                  <span>
                    Scanned {dupReport.scannedFiles.toLocaleString()} files → {dupReport.sizeCandidateGroups} size groups → {dupReport.partialHashGroups} partial hash → <strong>{dupReport.confirmedGroups.length}</strong> confirmed exact BLAKE3 group{dupReport.confirmedGroups.length === 1 ? "" : "s"} ({formatIntelBytes(dupReport.totalReclaimableBytes)} reclaimable).
                  </span>
                  <div className="quicklook-header-actions">
                    {dupReport.confirmedGroups.length > 0 && (
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => {
                          const suggested = new Set<string>();
                          for (const grp of dupReport.confirmedGroups) {
                            for (const extraPath of grp.paths.slice(1)) {
                              suggested.add(extraPath);
                            }
                          }
                          setSelectedDupPaths(suggested);
                          setConfirmDupStep(false);
                        }}
                      >
                        Select duplicates (keep first)
                      </button>
                    )}
                    <button type="button" className="text-button" disabled={scanBusy} onClick={() => void runDupScan()}>
                      Rescan
                    </button>
                  </div>
                </div>

                {dupReport.confirmedGroups.length === 0 ? (
                  <div className="command-palette-empty">No byte-for-byte duplicate files found (&ge; 1 KB).</div>
                ) : (
                  <div className="dup-groups-list">
                    {dupReport.confirmedGroups.map((grp) => (
                      <div className="duplicate-group-card" key={grp.digest}>
                        <div className="op-job-header">
                          <strong>
                            {grp.paths.length} exact copies · {formatIntelBytes(grp.fileSize)} each
                          </strong>
                          <span className="convert-cat-badge">BLAKE3 {grp.digest.slice(0, 12)}…</span>
                        </div>
                        <ul className="dup-path-list">
                          {grp.paths.map((filePath) => {
                            const checked = selectedDupPaths.has(filePath);
                            return (
                              <li key={filePath}>
                                <label className="dup-path-label">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => {
                                      setConfirmDupStep(false);
                                      setSelectedDupPaths((prev) => {
                                        const next = new Set(prev);
                                        if (next.has(filePath)) next.delete(filePath);
                                        else next.add(filePath);
                                        return next;
                                      });
                                    }}
                                  />
                                  <code>{filePath}</code>
                                </label>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ))}
                  </div>
                )}

                {selectedDupPaths.size > 0 && (
                  <div className="cleanup-confirm-box">
                    {!confirmDupStep ? (
                      <div className="cleanup-confirm-row">
                        <span>
                          {selectedDupPaths.size} duplicate{selectedDupPaths.size === 1 ? "" : "s"} selected ({formatIntelBytes(dupSelectedBytes)})
                        </span>
                        <button
                          type="button"
                          className="button secondary"
                          onClick={() => setConfirmDupStep(true)}
                        >
                          Review Duplicates Removal
                        </button>
                      </div>
                    ) : (
                      <div className="cleanup-confirm-row">
                        <strong>
                          Confirm moving {selectedDupPaths.size} duplicate{selectedDupPaths.size === 1 ? "" : "s"} ({formatIntelBytes(dupSelectedBytes)}) to Recycle Bin?
                        </strong>
                        <div className="quicklook-header-actions">
                          <button type="button" className="button secondary" onClick={() => setConfirmDupStep(false)}>
                            Back
                          </button>
                          <button
                            type="button"
                            className="button primary"
                            disabled={deleteBusy}
                            onClick={() => void executeDupDelete()}
                          >
                            {deleteBusy ? "Moving…" : "Confirm Move to Recycle Bin"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : null
          )}
        </div>
      </section>
    </div>
  );
}
