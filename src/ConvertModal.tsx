import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type EngineInfo = {
  id: string;
  name: string;
  available: boolean;
  resolvedPath: string | null;
  note: string;
};

export type ConvertTargetOption = {
  format: string;
  label: string;
  category: string;
  engineId: string;
  engineName: string;
  available: boolean;
  route: string[];
  supportsQuality: boolean;
  supportsResize: boolean;
};

export type ConvertPlanResponse = {
  sources: string[];
  targets: ConvertTargetOption[];
  engines: EngineInfo[];
};

export type ConvertItemOutcome = {
  sourcePath: string;
  targetPath: string;
  status: string;
  engine: string;
  message: string;
};

export type ConvertBatchSummary = {
  targetFormat: string;
  completedCount: number;
  failedOrSkippedCount: number;
  outcomes: ConvertItemOutcome[];
};

export function ConvertModal(props: {
  entries: Array<{ name: string; path: string; kind: string }>;
  destinationDir: string;
  onConverted: (destinationDir: string, summary: ConvertBatchSummary) => void;
  onNotify: (message: string) => void;
  onClose: () => void;
}) {
  const [plan, setPlan] = useState<ConvertPlanResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedFormat, setSelectedFormat] = useState("");
  const [maxWidth, setMaxWidth] = useState("");
  const [maxHeight, setMaxHeight] = useState("");
  const [quality, setQuality] = useState("85");
  const [audioBitrate, setAudioBitrate] = useState("192k");
  const [videoResolution, setVideoResolution] = useState("");
  const [busy, setBusy] = useState(false);

  const sourcePaths = useMemo(() => props.entries.map((e) => e.path), [props.entries]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void invoke<ConvertPlanResponse>("plan_file_conversions", { sources: sourcePaths })
      .then((res) => {
        if (cancelled) return;
        setPlan(res);
        const firstAvailable = res.targets.find((t) => t.available) ?? res.targets[0];
        if (firstAvailable) {
          setSelectedFormat(firstAvailable.format);
        }
      })
      .catch((reason) => {
        if (!cancelled) setError(String(reason));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sourcePaths]);

  const activeTarget = useMemo(
    () => plan?.targets.find((t) => t.format === selectedFormat) ?? null,
    [plan, selectedFormat]
  );

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!activeTarget || !activeTarget.available || busy) return;
    setBusy(true);
    setError(null);
    try {
      const parsedW = maxWidth.trim() ? Number(maxWidth) : undefined;
      const parsedH = maxHeight.trim() ? Number(maxHeight) : undefined;
      const parsedQ = activeTarget.supportsQuality && quality.trim() ? Number(quality) : undefined;
      const summary = await invoke<ConvertBatchSummary>("convert_files", {
        request: {
          sources: sourcePaths,
          targetFormat: activeTarget.format,
          destinationDir: props.destinationDir,
          options: {
            quality: typeof parsedQ === "number" && Number.isFinite(parsedQ) ? parsedQ : undefined,
            maxWidth: typeof parsedW === "number" && Number.isFinite(parsedW) && parsedW > 0 ? parsedW : undefined,
            maxHeight: typeof parsedH === "number" && Number.isFinite(parsedH) && parsedH > 0 ? parsedH : undefined,
            audioBitrate: activeTarget.category === "audio" && audioBitrate ? audioBitrate : undefined,
            videoResolution: activeTarget.category === "video" && videoResolution ? videoResolution : undefined,
          },
        },
      });
      props.onConverted(props.destinationDir, summary);
    } catch (reason) {
      const msg =
        typeof reason === "object" && reason !== null && "message" in reason
          ? String((reason as { message: unknown }).message)
          : String(reason);
      setError(msg);
      props.onNotify(msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <section className="theme-modal convert-modal" role="dialog" aria-modal="true" aria-label="Convert Files">
        <header className="theme-modal-header">
          <div>
            <span className="eyebrow">STAGED LOCAL CONVERTER · ORIGINALS PRESERVED</span>
            <h2>
              Convert {props.entries.length === 1 ? props.entries[0].name : `${props.entries.length} items`}
            </h2>
          </div>
          <button type="button" className="icon-button" aria-label="Close converter" onClick={props.onClose}>
            ×
          </button>
        </header>

        <form className="theme-modal-body convert-body" onSubmit={(event) => void handleSubmit(event)}>
          {loading ? (
            <div className="command-palette-empty" role="status">Detecting compatible formats and local engines…</div>
          ) : error && !plan ? (
            <div className="app-error" role="alert">{error}</div>
          ) : plan ? (
            <>
              <div className="convert-engine-bar" aria-label="Detected conversion engines">
                {plan.engines.map((eng) => (
                  <span key={eng.id} className={`convert-engine-pill ${eng.available ? "ready" : "missing"}`} title={eng.resolvedPath ?? eng.note}>
                    {eng.name}: {eng.available ? "Ready" : "Not on PATH"}
                  </span>
                ))}
              </div>

              <div className="convert-target-grid" role="radiogroup" aria-label="Target format">
                {plan.targets.map((target) => {
                  const selected = target.format === selectedFormat;
                  return (
                    <button
                      key={target.format}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={`convert-target-card ${selected ? "selected" : ""} ${!target.available ? "unavailable" : ""}`}
                      onClick={() => setSelectedFormat(target.format)}
                    >
                      <div className="convert-target-top">
                        <strong>.{target.format.toUpperCase()}</strong>
                        <span className="convert-cat-badge">{target.category}</span>
                      </div>
                      <span className="convert-target-label">{target.label}</span>
                      <div className="convert-target-meta">
                        <span>{target.engineName}</span>
                        {target.route.length > 1 && (
                          <span className="convert-route">{target.route.join(" → ")}</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {activeTarget && (activeTarget.supportsResize || activeTarget.supportsQuality) && (
                <div className="convert-options-panel">
                  {activeTarget.supportsResize && (
                    <div className="convert-option-row">
                      <label>
                        <span>Max width (px)</span>
                        <input
                          type="number"
                          min={1}
                          max={8192}
                          placeholder="Auto"
                          aria-label="Max width"
                          value={maxWidth}
                          onChange={(event) => setMaxWidth(event.currentTarget.value)}
                        />
                      </label>
                      <label>
                        <span>Max height (px)</span>
                        <input
                          type="number"
                          min={1}
                          max={8192}
                          placeholder="Auto"
                          aria-label="Max height"
                          value={maxHeight}
                          onChange={(event) => setMaxHeight(event.currentTarget.value)}
                        />
                      </label>
                    </div>
                  )}

                  {activeTarget.supportsQuality && activeTarget.category === "image" && (
                    <div className="convert-option-row">
                      <label>
                        <span>Quality (1-100)</span>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          aria-label="Quality"
                          value={quality}
                          onChange={(event) => setQuality(event.currentTarget.value)}
                        />
                      </label>
                    </div>
                  )}

                  {activeTarget.category === "audio" && activeTarget.supportsQuality && (
                    <div className="convert-option-row">
                      <label>
                        <span>Audio bitrate</span>
                        <select aria-label="Audio bitrate" value={audioBitrate} onChange={(e) => setAudioBitrate(e.currentTarget.value)}>
                          <option value="128k">128 kbps</option>
                          <option value="192k">192 kbps</option>
                          <option value="320k">320 kbps</option>
                        </select>
                      </label>
                    </div>
                  )}

                  {activeTarget.category === "video" && activeTarget.supportsResize && (
                    <div className="convert-option-row">
                      <label>
                        <span>Video resolution</span>
                        <select aria-label="Video resolution" value={videoResolution} onChange={(e) => setVideoResolution(e.currentTarget.value)}>
                          <option value="">Original resolution</option>
                          <option value="1080p">1080p</option>
                          <option value="720p">720p</option>
                          <option value="480p">480p</option>
                        </select>
                      </label>
                    </div>
                  )}
                </div>
              )}

              {error && <div className="app-error" role="alert">{error}</div>}
              {activeTarget && !activeTarget.available && (
                <div className="convert-missing-note">
                  Install <strong>{activeTarget.engineName}</strong> and add it to PATH to run .{activeTarget.format.toUpperCase()} conversions.
                </div>
              )}
            </>
          ) : null}

          <footer className="confirm-actions">
            <span className="convert-dest-note" title={props.destinationDir}>
              Originals stay intact · Staged output to current folder
            </span>
            <button type="button" className="button secondary" onClick={props.onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="button primary"
              disabled={busy || loading || !activeTarget || !activeTarget.available}
            >
              {busy ? "Converting…" : activeTarget ? `Convert to .${activeTarget.format.toUpperCase()}` : "Convert"}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}
