import { useEffect, useMemo, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";

export type ArchiveEntry = {
  path: string;
  name: string;
  isDir: boolean;
  uncompressedSize: number;
  compressedSize: number;
  method: string;
  modifiedMs: number | null;
};

export type ArchiveListing = {
  archivePath: string;
  format: string;
  totalEntries: number;
  totalUncompressedBytes: number;
  totalCompressedBytes: number;
  truncated: boolean;
  entries: ArchiveEntry[];
};

export type ArchiveExtractOutcome = {
  entryPath: string;
  targetPath: string;
  status: string;
  message: string;
};

export type ArchiveExtractSummary = {
  destination: string;
  extractedCount: number;
  skippedOrFailedCount: number;
  outcomes: ArchiveExtractOutcome[];
};

export type PreviewKind = "text" | "image" | "pdf" | "audio" | "video" | "archive" | "unsupported";

export type QuickLookEntry = {
  name: string;
  path: string;
  kind: string;
  size: string | null;
  modified_ms: number | null;
};

export const TEXT_PREVIEW_EXTENSIONS = new Set([
  "txt", "md", "markdown", "json", "toml", "yaml", "yml", "rs", "ts", "tsx", "js", "jsx",
  "css", "html", "xml", "csv", "log", "ini", "cfg", "conf", "sh", "ps1", "bat", "cmd", "py",
  "c", "cpp", "h", "hpp", "java", "go", "sql", "gitignore", "env",
]);

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "svg"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "ogg", "flac", "m4a"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov"]);

export function getRichPreviewKind(name: string): PreviewKind {
  const lower = name.toLowerCase();
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz") || lower.endsWith(".tar") || lower.endsWith(".zip")) {
    return "archive";
  }
  const ext = lower.split(".").pop() ?? "";
  if (TEXT_PREVIEW_EXTENSIONS.has(ext)) return "text";
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  return "unsupported";
}

export function getMimeType(name: string): string {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  switch (ext) {
    case "png": return "image/png";
    case "jpg":
    case "jpeg": return "image/jpeg";
    case "webp": return "image/webp";
    case "gif": return "image/gif";
    case "bmp": return "image/bmp";
    case "ico": return "image/x-icon";
    case "svg": return "image/svg+xml";
    case "pdf": return "application/pdf";
    case "mp3": return "audio/mpeg";
    case "wav": return "audio/wav";
    case "ogg": return "audio/ogg";
    case "flac": return "audio/flac";
    case "m4a": return "audio/mp4";
    case "mp4": return "video/mp4";
    case "webm": return "video/webm";
    case "mov": return "video/quicktime";
    default: return "application/octet-stream";
  }
}

function formatQuickBytes(bytes: number): string {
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

function defaultExtractFolder(archivePath: string): string {
  const lastSlash = Math.max(archivePath.lastIndexOf("\\"), archivePath.lastIndexOf("/"));
  const parent = lastSlash >= 0 ? archivePath.slice(0, lastSlash) : "";
  const filename = lastSlash >= 0 ? archivePath.slice(lastSlash + 1) : archivePath;
  const stem = filename.replace(/\.(tar\.gz|tgz|tar|zip)$/i, "") || `${filename}_extracted`;
  const sep = archivePath.includes("/") && !archivePath.includes("\\") ? "/" : "\\";
  return parent ? `${parent}${sep}${stem}` : stem;
}

const CODE_KEYWORDS = new Set([
  "fn", "let", "mut", "const", "pub", "use", "mod", "struct", "enum", "impl", "trait", "for",
  "in", "if", "else", "match", "return", "async", "await", "function", "export", "import", "from",
  "type", "interface", "class", "def", "while", "true", "false", "null", "None", "Some", "Ok", "Err",
]);

function renderTokenizedLine(line: string): ReactNode {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("--")) {
    return <span className="code-tok-comment">{line}</span>;
  }
  const parts = line.split(/(\s+|[(){}[\].,:;=<>/+\-*&|!]+|"[^"]*"|'[^']*'|`[^`]*`)/g);
  return parts.map((part, idx) => {
    if (!part) return null;
    if ((part.startsWith('"') && part.endsWith('"')) || (part.startsWith("'") && part.endsWith("'")) || (part.startsWith("`") && part.endsWith("`"))) {
      return <span className="code-tok-string" key={idx}>{part}</span>;
    }
    if (/^\d+(\.\d+)?$/.test(part)) {
      return <span className="code-tok-number" key={idx}>{part}</span>;
    }
    if (CODE_KEYWORDS.has(part)) {
      return <span className="code-tok-keyword" key={idx}>{part}</span>;
    }
    return part;
  });
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
      return <code key={idx}>{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length >= 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return part;
  });
}

function SafeMarkdownView({ content }: { content: string }) {
  const blocks: ReactNode[] = [];
  const lines = content.split(/\r?\n/);
  let inFence = false;
  let fenceLines: string[] = [];
  let listItems: string[] = [];

  const flushList = (keyBase: number) => {
    if (listItems.length === 0) return;
    blocks.push(
      <ul className="md-list" key={`list-${keyBase}`}>
        {listItems.map((item, idx) => (
          <li key={idx}>{renderInlineMarkdown(item)}</li>
        ))}
      </ul>
    );
    listItems = [];
  };

  lines.forEach((line, idx) => {
    if (line.trim().startsWith("```")) {
      flushList(idx);
      if (inFence) {
        blocks.push(
          <pre className="md-code-block" key={`fence-${idx}`}>
            <code>{fenceLines.join("\n")}</code>
          </pre>
        );
        fenceLines = [];
        inFence = false;
      } else {
        inFence = true;
      }
      return;
    }
    if (inFence) {
      fenceLines.push(line);
      return;
    }
    const bulletMatch = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bulletMatch) {
      listItems.push(bulletMatch[1]);
      return;
    }
    flushList(idx);
    const headingMatch = line.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const body = renderInlineMarkdown(headingMatch[2]);
      if (level === 1) blocks.push(<h1 key={idx}>{body}</h1>);
      else if (level === 2) blocks.push(<h2 key={idx}>{body}</h2>);
      else if (level === 3) blocks.push(<h3 key={idx}>{body}</h3>);
      else blocks.push(<h4 key={idx}>{body}</h4>);
      return;
    }
    if (line.startsWith("> ")) {
      blocks.push(<blockquote key={idx}>{renderInlineMarkdown(line.slice(2))}</blockquote>);
      return;
    }
    if (line.trim() === "") {
      return;
    }
    blocks.push(<p key={idx}>{renderInlineMarkdown(line)}</p>);
  });

  flushList(lines.length);
  if (inFence && fenceLines.length > 0) {
    blocks.push(
      <pre className="md-code-block" key="fence-tail">
        <code>{fenceLines.join("\n")}</code>
      </pre>
    );
  }

  return <div className="quicklook-markdown">{blocks}</div>;
}

type QuickLookPayload =
  | { kind: "loading" }
  | { kind: "text"; content: string; truncated: boolean }
  | { kind: "image"; url: string }
  | { kind: "pdf"; url: string }
  | { kind: "audio"; url: string }
  | { kind: "video"; url: string }
  | { kind: "archive"; listing: ArchiveListing }
  | { kind: "error"; message: string }
  | { kind: "unsupported" };

export function QuickLookModal(props: {
  entry: QuickLookEntry;
  siblings: QuickLookEntry[];
  onSelectSibling: (entry: QuickLookEntry) => void;
  onOpenExternal: (entry: QuickLookEntry) => Promise<void>;
  onArchiveExtracted: (destination: string, summary: ArchiveExtractSummary) => void;
  onNotify: (message: string) => void;
  onClose: () => void;
}) {
  const { entry, siblings } = props;
  const previewKind = getRichPreviewKind(entry.name);
  const isMarkdown = /\.(md|markdown)$/i.test(entry.name);
  const currentIdx = siblings.findIndex((item) => item.path === entry.path);
  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx >= 0 && currentIdx < siblings.length - 1;

  const [payload, setPayload] = useState<QuickLookPayload>({ kind: "loading" });
  const [markdownRendered, setMarkdownRendered] = useState(true);
  const [imageZoom, setImageZoom] = useState<number>(1);
  const [imageDims, setImageDims] = useState<{ w: number; h: number } | null>(null);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [dragOrigin, setDragOrigin] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const [archiveFilter, setArchiveFilter] = useState("");
  const [selectedArchivePaths, setSelectedArchivePaths] = useState<Set<string>>(new Set());
  const [extractBusy, setExtractBusy] = useState(false);

  useEffect(() => {
    setImageZoom(1);
    setImageDims(null);
    setPan({ x: 0, y: 0 });
    setArchiveFilter("");
    setSelectedArchivePaths(new Set());
    setMarkdownRendered(true);
  }, [entry.path]);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    if (previewKind === "unsupported") {
      setPayload({ kind: "unsupported" });
      return () => {};
    }

    setPayload({ kind: "loading" });

    const load = async () => {
      try {
        if (previewKind === "text") {
          const result = await invoke<{ content: string; truncated: boolean }>("read_text_preview", { path: entry.path });
          if (!cancelled) setPayload({ kind: "text", ...result });
        } else if (previewKind === "image") {
          const bytes = await invoke<ArrayBuffer>("read_image_preview", { path: entry.path });
          if (cancelled) return;
          objectUrl = URL.createObjectURL(new Blob([bytes], { type: getMimeType(entry.name) }));
          setPayload({ kind: "image", url: objectUrl });
        } else if (previewKind === "pdf" || previewKind === "audio" || previewKind === "video") {
          const bytes = await invoke<ArrayBuffer>("read_media_preview", { path: entry.path });
          if (cancelled) return;
          objectUrl = URL.createObjectURL(new Blob([bytes], { type: getMimeType(entry.name) }));
          setPayload({ kind: previewKind, url: objectUrl });
        } else if (previewKind === "archive") {
          const listing = await invoke<ArchiveListing>("list_archive_entries", { path: entry.path });
          if (!cancelled) setPayload({ kind: "archive", listing });
        }
      } catch (reason) {
        if (!cancelled) {
          const message =
            typeof reason === "object" && reason !== null && "message" in reason
              ? String((reason as { message: unknown }).message)
              : String(reason);
          setPayload({ kind: "error", message });
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [entry.path, entry.name, previewKind]);

  const filteredArchiveEntries = useMemo(() => {
    if (payload.kind !== "archive") return [];
    const q = archiveFilter.trim().toLowerCase();
    if (!q) return payload.listing.entries;
    return payload.listing.entries.filter((item) => item.path.toLowerCase().includes(q));
  }, [payload, archiveFilter]);

  async function handleExtract(all: boolean) {
    if (payload.kind !== "archive" || extractBusy) return;
    const selected = all ? undefined : Array.from(selectedArchivePaths);
    if (!all && (!selected || selected.length === 0)) return;
    const destination = defaultExtractFolder(entry.path);
    setExtractBusy(true);
    try {
      const summary = await invoke<ArchiveExtractSummary>("extract_archive_entries", {
        archivePath: entry.path,
        destination,
        selectedPaths: selected ?? null,
      });
      props.onArchiveExtracted(destination, summary);
    } catch (reason) {
      const message =
        typeof reason === "object" && reason !== null && "message" in reason
          ? String((reason as { message: unknown }).message)
          : String(reason);
      props.onNotify(message);
    } finally {
      setExtractBusy(false);
    }
  }

  function handleModalKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    const target = event.target as HTMLElement;
    const isEditable = target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
    if (event.key === "Escape") {
      event.preventDefault();
      props.onClose();
      return;
    }
    if (event.key === " " && !isEditable && target.tagName !== "BUTTON") {
      event.preventDefault();
      props.onClose();
      return;
    }
    if (event.key === "ArrowLeft" && !isEditable && hasPrev) {
      event.preventDefault();
      props.onSelectSibling(siblings[currentIdx - 1]);
    } else if (event.key === "ArrowRight" && !isEditable && hasNext) {
      event.preventDefault();
      props.onSelectSibling(siblings[currentIdx + 1]);
    }
  }

  return (
    <div
      className="confirm-backdrop quicklook-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <section
        className="quicklook-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Quick Look"
        tabIndex={-1}
        onKeyDown={handleModalKeyDown}
      >
        <header className="quicklook-header">
          <div className="quicklook-title-group">
            <span className="quicklook-badge">{previewKind.toUpperCase()}</span>
            <strong title={entry.path}>{entry.name}</strong>
            {siblings.length > 0 && currentIdx >= 0 && (
              <span className="quicklook-counter">{currentIdx + 1} / {siblings.length}</span>
            )}
          </div>
          <div className="quicklook-header-actions">
            <button
              type="button"
              className="action-btn"
              disabled={!hasPrev}
              aria-label="Previous file"
              onClick={() => hasPrev && props.onSelectSibling(siblings[currentIdx - 1])}
            >
              Prev
            </button>
            <button
              type="button"
              className="action-btn"
              disabled={!hasNext}
              aria-label="Next file"
              onClick={() => hasNext && props.onSelectSibling(siblings[currentIdx + 1])}
            >
              Next
            </button>
            <button type="button" className="action-btn" onClick={() => void props.onOpenExternal(entry)}>
              Open externally
            </button>
            <button type="button" className="icon-button" aria-label="Close Quick Look" onClick={props.onClose}>
              ×
            </button>
          </div>
        </header>

        <div className="quicklook-body">
          {payload.kind === "loading" && (
            <div className="preview-placeholder" role="status">
              <span className="scanline" />
              <strong>Loading Quick Look</strong>
              <span>Inspecting file safely…</span>
            </div>
          )}

          {payload.kind === "error" && (
            <div className="preview-placeholder error-state" role="alert">
              <strong>Quick Look unavailable</strong>
              <span>{payload.message}</span>
            </div>
          )}

          {payload.kind === "unsupported" && (
            <div className="preview-placeholder">
              <strong>No inline preview available</strong>
              <span>Use &ldquo;Open externally&rdquo; to launch this file in its default Windows app.</span>
            </div>
          )}

          {payload.kind === "image" && (
            <div className="quicklook-image-wrap">
              <div className="quicklook-toolbar">
                <span>{imageDims ? `${imageDims.w} × ${imageDims.h} px` : "Image"}</span>
                <div className="quicklook-zoom-controls">
                  <button type="button" className="text-button" onClick={() => setImageZoom((z) => Math.max(0.25, +(z - 0.25).toFixed(2)))}>-</button>
                  <span>{Math.round(imageZoom * 100)}%</span>
                  <button type="button" className="text-button" onClick={() => setImageZoom((z) => Math.min(4, +(z + 0.25).toFixed(2)))}>+</button>
                  <button type="button" className="text-button" onClick={() => { setImageZoom(1); setPan({ x: 0, y: 0 }); }}>Fit</button>
                </div>
              </div>
              <div
                className={`quicklook-image-stage ${dragging ? "dragging" : ""}`}
                onWheel={(event) => {
                  event.preventDefault();
                  const delta = event.deltaY < 0 ? 0.15 : -0.15;
                  setImageZoom((z) => Math.min(4, Math.max(0.25, +(z + delta).toFixed(2))));
                }}
                onMouseDown={(event) => {
                  setDragging(true);
                  setDragOrigin({ x: event.clientX - pan.x, y: event.clientY - pan.y });
                }}
                onMouseMove={(event) => {
                  if (!dragging) return;
                  setPan({ x: event.clientX - dragOrigin.x, y: event.clientY - dragOrigin.y });
                }}
                onMouseUp={() => setDragging(false)}
                onMouseLeave={() => setDragging(false)}
              >
                <img
                  src={payload.url}
                  alt={entry.name}
                  draggable={false}
                  style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${imageZoom})` }}
                  onLoad={(event) => {
                    const img = event.currentTarget;
                    setImageDims({ w: img.naturalWidth, h: img.naturalHeight });
                  }}
                />
              </div>
            </div>
          )}

          {payload.kind === "text" && (
            <div className="quicklook-text-wrap">
              <div className="quicklook-toolbar">
                <span>
                  {payload.content.split(/\r?\n/).length} lines{payload.truncated ? " · Truncated to 512 KB" : ""}
                </span>
                <div className="quicklook-zoom-controls">
                  {isMarkdown && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => setMarkdownRendered((r) => !r)}
                    >
                      {markdownRendered ? "Raw source" : "Rendered"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(payload.content).then(() => props.onNotify("Copied text to clipboard")).catch(() => {});
                    }}
                  >
                    Copy text
                  </button>
                </div>
              </div>
              {isMarkdown && markdownRendered ? (
                <SafeMarkdownView content={payload.content} />
              ) : (
                <div className="quicklook-code">
                  {payload.content.split(/\r?\n/).map((line, idx) => (
                    <div className="quicklook-code-row" key={idx}>
                      <span className="quicklook-line-no">{idx + 1}</span>
                      <span className="quicklook-line-code">{renderTokenizedLine(line)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {payload.kind === "pdf" && (
            <iframe className="quicklook-pdf" src={payload.url} title={entry.name} />
          )}

          {payload.kind === "audio" && (
            <div className="quicklook-media">
              <strong>{entry.name}</strong>
              <audio controls src={payload.url} />
            </div>
          )}

          {payload.kind === "video" && (
            <div className="quicklook-media">
              <video controls src={payload.url} />
            </div>
          )}

          {payload.kind === "archive" && (
            <div className="quicklook-archive">
              <div className="quicklook-toolbar">
                <span>
                  {payload.listing.format} · {payload.listing.totalEntries} items · {formatQuickBytes(payload.listing.totalUncompressedBytes)} uncompressed
                  {payload.listing.truncated ? " (showing first 10,000)" : ""}
                </span>
                <div className="quicklook-zoom-controls">
                  <button
                    type="button"
                    className="button secondary"
                    disabled={extractBusy || selectedArchivePaths.size === 0}
                    onClick={() => void handleExtract(false)}
                  >
                    {extractBusy ? "Extracting…" : `Extract Selected (${selectedArchivePaths.size})`}
                  </button>
                  <button
                    type="button"
                    className="button primary"
                    disabled={extractBusy || payload.listing.entries.length === 0}
                    onClick={() => void handleExtract(true)}
                  >
                    Extract All
                  </button>
                </div>
              </div>
              <div className="archive-filter-bar">
                <input
                  type="search"
                  aria-label="Filter archive entries"
                  placeholder="Filter files inside archive…"
                  value={archiveFilter}
                  onChange={(event) => setArchiveFilter(event.currentTarget.value)}
                />
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    if (selectedArchivePaths.size === filteredArchiveEntries.length) {
                      setSelectedArchivePaths(new Set());
                    } else {
                      setSelectedArchivePaths(new Set(filteredArchiveEntries.map((item) => item.path)));
                    }
                  }}
                >
                  {selectedArchivePaths.size === filteredArchiveEntries.length && filteredArchiveEntries.length > 0
                    ? "Clear selection"
                    : "Select all"}
                </button>
              </div>
              <div className="archive-table-scroll">
                <table className="archive-table">
                  <thead>
                    <tr>
                      <th style={{ width: 32 }} />
                      <th>Path</th>
                      <th>Method</th>
                      <th style={{ textAlign: "right" }}>Size</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredArchiveEntries.map((item) => {
                      const checked = selectedArchivePaths.has(item.path);
                      return (
                        <tr key={item.path} className={checked ? "selected" : ""}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`Select ${item.path}`}
                              checked={checked}
                              onChange={() => {
                                setSelectedArchivePaths((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(item.path)) next.delete(item.path);
                                  else next.add(item.path);
                                  return next;
                                });
                              }}
                            />
                          </td>
                          <td className="archive-entry-path">{item.isDir ? `${item.path}/` : item.path}</td>
                          <td>{item.isDir ? "DIR" : item.method}</td>
                          <td style={{ textAlign: "right" }}>
                            {item.isDir ? "—" : formatQuickBytes(item.uncompressedSize)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
