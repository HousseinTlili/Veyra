import { useEffect, useMemo, useState } from "react";

export type BatchRenameEntry = {
  name: string;
  path: string;
  kind: "directory" | "file" | "link" | "other";
};

export type BatchCaseTransform = "none" | "lower" | "upper" | "title" | "snake" | "kebab";
export type BatchNumberPosition = "suffix" | "prefix" | "replace";

export interface BatchRenameRules {
  find: string;
  replace: string;
  useRegex: boolean;
  caseSensitive: boolean;
  prefix: string;
  suffix: string;
  includeExtension: boolean;
  caseTransform: BatchCaseTransform;
  numberingEnabled: boolean;
  startNumber: number;
  padDigits: number;
  numberPosition: BatchNumberPosition;
}

export const DEFAULT_BATCH_RENAME_RULES: BatchRenameRules = {
  find: "",
  replace: "",
  useRegex: false,
  caseSensitive: false,
  prefix: "",
  suffix: "",
  includeExtension: false,
  caseTransform: "none",
  numberingEnabled: false,
  startNumber: 1,
  padDigits: 2,
  numberPosition: "suffix",
};

export type BatchPreviewStatus = "ready" | "unchanged" | "conflict" | "invalid";

export interface BatchRenamePreviewRow {
  sourcePath: string;
  originalName: string;
  newName: string;
  status: BatchPreviewStatus;
  reason?: string;
}

const RESERVED_WINDOWS_NAMES = new Set([
  "CON", "PRN", "AUX", "NUL",
  "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
  "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
]);

function validateWindowsEntryName(name: string): string | null {
  if (!name || name === "." || name === "..") return "Name cannot be empty, '.', or '..'";
  if (/[\\/]/.test(name)) return "Name cannot contain path separators";
  if (/[<>:"|?*]/.test(name)) return "Contains invalid filename characters";
  if (name.endsWith(".") || name.endsWith(" ")) return "Cannot end with a space or dot";
  const stem = name.split(".")[0]?.toUpperCase() ?? "";
  if (RESERVED_WINDOWS_NAMES.has(stem)) return `Reserved Windows device name (${stem})`;
  return null;
}

function splitStemAndExtension(name: string, kind: BatchRenameEntry["kind"], includeExtension: boolean): { stem: string; ext: string } {
  if (includeExtension || kind === "directory") {
    return { stem: name, ext: "" };
  }
  const lastDot = name.lastIndexOf(".");
  if (lastDot <= 0) {
    return { stem: name, ext: "" };
  }
  return {
    stem: name.slice(0, lastDot),
    ext: name.slice(lastDot),
  };
}

function applyCaseTransform(input: string, mode: BatchCaseTransform): string {
  if (mode === "none") return input;
  if (mode === "lower") return input.toLocaleLowerCase();
  if (mode === "upper") return input.toLocaleUpperCase();
  if (mode === "title") {
    return input.replace(/\w\S*/g, (word) => word.charAt(0).toLocaleUpperCase() + word.slice(1).toLocaleLowerCase());
  }
  const normalizedWords = input
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim()
    .split(/[\s._-]+/)
    .filter(Boolean)
    .map((w) => w.toLocaleLowerCase());
  if (mode === "snake") return normalizedWords.join("_");
  return normalizedWords.join("-");
}

export function computeBatchRenamePreview(
  entries: BatchRenameEntry[],
  siblingNames: string[],
  rules: BatchRenameRules
): {
  rows: BatchRenamePreviewRow[];
  regexError: string | null;
  readyCount: number;
  hasErrors: boolean;
} {
  let regex: RegExp | null = null;
  let regexError: string | null = null;

  if (rules.find && rules.useRegex) {
    try {
      regex = new RegExp(rules.find, rules.caseSensitive ? "g" : "gi");
    } catch (reason) {
      regexError = reason instanceof Error ? reason.message : "Invalid regular expression";
    }
  } else if (rules.find && !rules.caseSensitive) {
    const escaped = rules.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    regex = new RegExp(escaped, "gi");
  }

  const draftRows: BatchRenamePreviewRow[] = entries.map((entry, index) => {
    const { stem, ext } = splitStemAndExtension(entry.name, entry.kind, rules.includeExtension);
    let nextStem = stem;

    if (!regexError && rules.find) {
      if (regex) {
        regex.lastIndex = 0;
        nextStem = nextStem.replace(regex, rules.replace);
      } else {
        nextStem = nextStem.split(rules.find).join(rules.replace);
      }
    }

    nextStem = applyCaseTransform(nextStem, rules.caseTransform);

    if (rules.numberingEnabled) {
      const digits = Math.max(1, Math.min(6, Math.round(rules.padDigits)));
      const seq = String(Math.max(0, Math.round(rules.startNumber)) + index).padStart(digits, "0");
      if (rules.numberPosition === "replace") {
        nextStem = seq;
      } else if (rules.numberPosition === "prefix") {
        nextStem = `${seq}${nextStem}`;
      } else {
        nextStem = `${nextStem}${seq}`;
      }
    }

    nextStem = `${rules.prefix}${nextStem}${rules.suffix}`;
    const newName = `${nextStem}${ext}`;

    const invalidReason = validateWindowsEntryName(newName);
    if (invalidReason) {
      return {
        sourcePath: entry.path,
        originalName: entry.name,
        newName,
        status: "invalid",
        reason: invalidReason,
      };
    }

    return {
      sourcePath: entry.path,
      originalName: entry.name,
      newName,
      status: newName === entry.name ? "unchanged" : "ready",
    };
  });

  // Track collisions within the batch itself and against external siblings in the folder.
  const targetCounts = new Map<string, number>();
  for (const row of draftRows) {
    const key = row.newName.toLocaleLowerCase();
    targetCounts.set(key, (targetCounts.get(key) ?? 0) + 1);
  }

  const batchOriginalsLower = new Set(entries.map((item) => item.name.toLocaleLowerCase()));
  const externalSiblingsLower = new Set<string>();
  for (const sibling of siblingNames) {
    const lower = sibling.toLocaleLowerCase();
    if (!batchOriginalsLower.has(lower)) {
      externalSiblingsLower.add(lower);
    }
  }

  const rows = draftRows.map((row) => {
    if (row.status === "invalid") return row;
    const key = row.newName.toLocaleLowerCase();
    if ((targetCounts.get(key) ?? 0) > 1) {
      return { ...row, status: "conflict" as const, reason: "Duplicate target name in batch" };
    }
    if (row.status === "ready" && externalSiblingsLower.has(key)) {
      return { ...row, status: "conflict" as const, reason: "Already exists in folder" };
    }
    return row;
  });

  const readyCount = rows.filter((row) => row.status === "ready").length;
  const hasErrors = Boolean(regexError) || rows.some((row) => row.status === "invalid" || row.status === "conflict");

  return { rows, regexError, readyCount, hasErrors };
}

export function BatchRenameModal({
  entries,
  siblingNames,
  busy,
  onApply,
  onClose,
}: {
  entries: BatchRenameEntry[];
  siblingNames: string[];
  busy: boolean;
  onApply: (renames: Array<{ source: string; newName: string }>) => void;
  onClose: () => void;
}) {
  const [rules, setRules] = useState<BatchRenameRules>(DEFAULT_BATCH_RENAME_RULES);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [onClose]);

  const preview = useMemo(
    () => computeBatchRenamePreview(entries, siblingNames, rules),
    [entries, siblingNames, rules]
  );

  const canApply = !busy && !preview.hasErrors && preview.readyCount > 0;

  return (
    <div
      className="confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="theme-modal batch-rename-modal" role="dialog" aria-modal="true" aria-label="Batch Rename Studio">
        <header className="theme-modal-header">
          <div>
            <span className="eyebrow">SAFE ATOMIC RENAME · NO OVERWRITES</span>
            <h2>Batch Rename Studio ({entries.length} items)</h2>
          </div>
          <button type="button" className="icon-button" aria-label="Close Batch Rename Studio" onClick={onClose}>
            ×
          </button>
        </header>

        <div className="theme-modal-body batch-rename-body">
          <div className="batch-rules-grid">
            <label className="batch-field">
              <span>Find</span>
              <input
                type="text"
                aria-label="Find text or pattern"
                placeholder="Text or regex…"
                value={rules.find}
                onChange={(e) => {
                  const find = e.currentTarget.value;
                  setRules((r) => ({ ...r, find }));
                }}
                spellCheck={false}
              />
            </label>
            <label className="batch-field">
              <span>Replace with</span>
              <input
                type="text"
                aria-label="Replace with"
                placeholder="Replacement…"
                value={rules.replace}
                onChange={(e) => {
                  const replace = e.currentTarget.value;
                  setRules((r) => ({ ...r, replace }));
                }}
                spellCheck={false}
              />
            </label>
            <label className="batch-field">
              <span>Prefix</span>
              <input
                type="text"
                aria-label="Filename prefix"
                placeholder="e.g. 2026_"
                value={rules.prefix}
                onChange={(e) => {
                  const prefix = e.currentTarget.value;
                  setRules((r) => ({ ...r, prefix }));
                }}
                spellCheck={false}
              />
            </label>
            <label className="batch-field">
              <span>Suffix</span>
              <input
                type="text"
                aria-label="Filename suffix"
                placeholder="e.g. _final"
                value={rules.suffix}
                onChange={(e) => {
                  const suffix = e.currentTarget.value;
                  setRules((r) => ({ ...r, suffix }));
                }}
                spellCheck={false}
              />
            </label>
            <label className="batch-field">
              <span>Case transform</span>
              <select
                aria-label="Case transform"
                value={rules.caseTransform}
                onChange={(e) => {
                  const caseTransform = e.currentTarget.value as BatchCaseTransform;
                  setRules((r) => ({ ...r, caseTransform }));
                }}
              >
                <option value="none">Unchanged</option>
                <option value="lower">lowercase</option>
                <option value="upper">UPPERCASE</option>
                <option value="title">Title Case</option>
                <option value="snake">snake_case</option>
                <option value="kebab">kebab-case</option>
              </select>
            </label>
            <div className="batch-checkboxes">
              <label className="batch-check">
                <input
                  type="checkbox"
                  checked={rules.useRegex}
                  onChange={(e) => {
                    const useRegex = e.currentTarget.checked;
                    setRules((r) => ({ ...r, useRegex }));
                  }}
                />
                <span>Use Regex</span>
              </label>
              <label className="batch-check">
                <input
                  type="checkbox"
                  checked={rules.caseSensitive}
                  onChange={(e) => {
                    const caseSensitive = e.currentTarget.checked;
                    setRules((r) => ({ ...r, caseSensitive }));
                  }}
                />
                <span>Match case</span>
              </label>
              <label className="batch-check">
                <input
                  type="checkbox"
                  checked={rules.includeExtension}
                  onChange={(e) => {
                    const includeExtension = e.currentTarget.checked;
                    setRules((r) => ({ ...r, includeExtension }));
                  }}
                />
                <span>Include extension</span>
              </label>
            </div>
          </div>

          <div className="batch-numbering-row">
            <label className="batch-check">
              <input
                type="checkbox"
                aria-label="Enable sequential numbering"
                checked={rules.numberingEnabled}
                onChange={(e) => {
                  const numberingEnabled = e.currentTarget.checked;
                  setRules((r) => ({ ...r, numberingEnabled }));
                }}
              />
              <span>Sequential numbering</span>
            </label>
            {rules.numberingEnabled && (
              <div className="batch-numbering-controls">
                <label className="batch-inline-field">
                  <span>Start</span>
                  <input
                    type="number"
                    min={0}
                    max={99999}
                    aria-label="Start number"
                    value={rules.startNumber}
                    onChange={(e) => {
                      const startNumber = Number(e.currentTarget.value) || 0;
                      setRules((r) => ({ ...r, startNumber }));
                    }}
                  />
                </label>
                <label className="batch-inline-field">
                  <span>Digits</span>
                  <input
                    type="number"
                    min={1}
                    max={6}
                    aria-label="Padding digits"
                    value={rules.padDigits}
                    onChange={(e) => {
                      const padDigits = Number(e.currentTarget.value) || 1;
                      setRules((r) => ({ ...r, padDigits }));
                    }}
                  />
                </label>
                <select
                  aria-label="Numbering position"
                  value={rules.numberPosition}
                  onChange={(e) => {
                    const numberPosition = e.currentTarget.value as BatchNumberPosition;
                    setRules((r) => ({ ...r, numberPosition }));
                  }}
                >
                  <option value="suffix">Append at end</option>
                  <option value="prefix">Prepend at start</option>
                  <option value="replace">Replace stem</option>
                </select>
              </div>
            )}
          </div>

          {preview.regexError && (
            <div className="batch-regex-error" role="alert">
              Regex error: {preview.regexError}
            </div>
          )}

          <div className="batch-preview-wrap">
            <table className="batch-preview-table" aria-label="Rename preview">
              <thead>
                <tr>
                  <th>ORIGINAL</th>
                  <th aria-hidden="true" />
                  <th>NEW NAME</th>
                  <th>STATUS</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={row.sourcePath} className={`batch-row-${row.status}`}>
                    <td className="batch-col-name" title={row.originalName}>{row.originalName}</td>
                    <td className="batch-col-arrow" aria-hidden="true">→</td>
                    <td className="batch-col-name" title={row.newName}>{row.newName}</td>
                    <td className="batch-col-status">
                      <span className={`batch-status-pill ${row.status}`} title={row.reason}>
                        {row.status === "ready" ? "READY" : row.status === "unchanged" ? "UNCHANGED" : row.status === "conflict" ? "CONFLICT" : "INVALID"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <footer className="theme-modal-footer">
          <button
            type="button"
            className="text-button"
            onClick={() => setRules(DEFAULT_BATCH_RENAME_RULES)}
          >
            Reset rules
          </button>
          <div className="batch-footer-right">
            <span className="batch-footer-summary">
              {preview.hasErrors
                ? "Resolve conflicts or invalid names before applying"
                : `${preview.readyCount} of ${entries.length} item${entries.length === 1 ? "" : "s"} will be renamed`}
            </span>
            <button type="button" className="text-button" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="button secondary theme-done-btn"
              disabled={!canApply}
              onClick={() =>
                onApply(
                  preview.rows
                    .filter((row) => row.status === "ready")
                    .map((row) => ({ source: row.sourcePath, newName: row.newName }))
                )
              }
            >
              {busy ? "Renaming…" : `Apply ${preview.readyCount} rename${preview.readyCount === 1 ? "" : "s"}`}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
