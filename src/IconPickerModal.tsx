import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  findPresetIcon,
  ICON_COLOR_SWATCHES,
  loadSavedIconPacks,
  PRESET_CATEGORIES,
  PRESET_ICONS,
  renderPresetSvgToPngBytes,
  saveSavedIconPacks,
  type CustomIconSpec,
  type NativeIconsMode,
  type PresetIconCategory,
  type PresetIconDef,
} from "./customIcons";

type IconPackEntry = {
  name: string;
  path: string;
  category: string;
  ext: string;
};

type IconPickerModalProps = {
  target: { name: string; path: string; kind: string };
  currentCustomIcon?: CustomIconSpec;
  nativeIconsMode: NativeIconsMode;
  onChangeNativeIconsMode: (mode: NativeIconsMode) => void;
  onApply: (spec: CustomIconSpec, syncWindowsExplorer: boolean, explorerPngBytes: number[] | null) => Promise<void>;
  onReset: (clearWindowsExplorer: boolean) => Promise<void>;
  onClose: () => void;
};

function PresetGlyph({ preset, color }: { preset: PresetIconDef; color: string }) {
  return (
    <svg
      className="icon-preset-svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: preset.svgPaths }}
    />
  );
}

function PackEntryThumb({ path, name }: { path: string; name: string }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let objUrl: string | null = null;
    void invoke<ArrayBuffer>("read_custom_icon_file", { path })
      .then((buf) => {
        if (cancelled) return;
        const mime = path.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "image/png";
        objUrl = URL.createObjectURL(new Blob([buf], { type: mime }));
        setUrl(objUrl);
      })
      .catch(() => {
        // Ignore broken or unsupported pack item thumbnails
      });
    return () => {
      cancelled = true;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [path]);

  return url ? (
    <img className="icon-pack-thumb" src={url} alt={name} />
  ) : (
    <span className="icon-pack-placeholder">{name.slice(0, 2).toUpperCase()}</span>
  );
}

export function IconPickerModal({
  target,
  currentCustomIcon,
  nativeIconsMode,
  onChangeNativeIconsMode,
  onApply,
  onReset,
  onClose,
}: IconPickerModalProps) {
  const initialTab = currentCustomIcon?.kind === "file" ? "import" : "library";
  const [tab, setTab] = useState<"library" | "import" | "packs">(initialTab);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<PresetIconCategory | "All">("All");
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    currentCustomIcon?.kind === "preset" ? currentCustomIcon.presetId : "folder-star"
  );
  const [selectedColor, setSelectedColor] = useState<string>(
    currentCustomIcon?.kind === "preset" ? currentCustomIcon.color : "#8b5cf6"
  );
  const [importedFilePath, setImportedFilePath] = useState<string>(
    currentCustomIcon?.kind === "file" ? currentCustomIcon.filePath : ""
  );
  const [importDraftPath, setImportDraftPath] = useState("");
  const [previewFileUrl, setPreviewFileUrl] = useState<string | null>(null);

  const [savedPacks, setSavedPacks] = useState<string[]>(() => loadSavedIconPacks());
  const [packFolderDraft, setPackFolderDraft] = useState<string>(() => loadSavedIconPacks()[0] ?? "");
  const [packEntries, setPackEntries] = useState<IconPackEntry[]>([]);
  const [packLoading, setPackLoading] = useState(false);

  const [syncWindowsExplorer, setSyncWindowsExplorer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isDirectory = target.kind === "directory";
  const activePreset = findPresetIcon(selectedPresetId) ?? PRESET_ICONS[0];
  const isFileSelection = (tab === "import" || tab === "packs") && importedFilePath.trim().length > 0;

  useEffect(() => {
    if (!importedFilePath.trim()) {
      setPreviewFileUrl(null);
      return;
    }
    let cancelled = false;
    let objUrl: string | null = null;
    void invoke<ArrayBuffer>("read_custom_icon_file", { path: importedFilePath })
      .then((buf) => {
        if (cancelled) return;
        const mime = importedFilePath.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "image/png";
        objUrl = URL.createObjectURL(new Blob([buf], { type: mime }));
        setPreviewFileUrl(objUrl);
      })
      .catch(() => {
        if (!cancelled) setPreviewFileUrl(null);
      });
    return () => {
      cancelled = true;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [importedFilePath]);

  const filteredPresets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return PRESET_ICONS.filter((item) => {
      if (category !== "All" && item.category !== category) return false;
      if (!q) return true;
      return item.label.toLowerCase().includes(q) || item.category.toLowerCase().includes(q);
    });
  }, [category, search]);

  async function handleFileUpload(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setStatusError(null);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const storedPath = await invoke<string>("save_custom_icon_bytes", {
        fileName: file.name,
        bytes: Array.from(buf),
      });
      setImportedFilePath(storedPath);
      setTab("import");
    } catch (reason) {
      setStatusError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handleImportByPath() {
    const trimmed = importDraftPath.trim();
    if (!trimmed) return;
    setBusy(true);
    setStatusError(null);
    try {
      const storedPath = await invoke<string>("import_custom_icon", { sourcePath: trimmed });
      setImportedFilePath(storedPath);
    } catch (reason) {
      setStatusError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handleScanPackFolder(folderPath: string) {
    const trimmed = folderPath.trim();
    if (!trimmed) return;
    setPackLoading(true);
    setStatusError(null);
    try {
      const entries = await invoke<IconPackEntry[]>("list_icon_pack_folder", { folderPath: trimmed });
      setPackEntries(entries);
      const updated = [trimmed, ...savedPacks.filter((p) => p.toLowerCase() !== trimmed.toLowerCase())].slice(0, 8);
      setSavedPacks(updated);
      saveSavedIconPacks(updated);
    } catch (reason) {
      setStatusError(String(reason));
      setPackEntries([]);
    } finally {
      setPackLoading(false);
    }
  }

  async function handleSubmitApply() {
    setBusy(true);
    setStatusError(null);
    try {
      if (isFileSelection) {
        await onApply({ kind: "file", filePath: importedFilePath }, isDirectory && syncWindowsExplorer, null);
      } else {
        const pngBytes =
          isDirectory && syncWindowsExplorer
            ? await renderPresetSvgToPngBytes(activePreset, selectedColor)
            : null;
        await onApply(
          { kind: "preset", presetId: activePreset.id, color: selectedColor },
          isDirectory && syncWindowsExplorer,
          pngBytes
        );
      }
      onClose();
    } catch (reason) {
      setStatusError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handleResetClick() {
    setBusy(true);
    setStatusError(null);
    try {
      await onReset(isDirectory);
      onClose();
    } catch (reason) {
      setStatusError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="theme-modal icon-picker-modal" role="dialog" aria-modal="true" aria-label="Customize Icon">
        <header className="theme-modal-header">
          <div className="icon-picker-header-main">
            <div className="icon-picker-preview" aria-hidden="true">
              {isFileSelection && previewFileUrl ? (
                <img className="native-file-icon" src={previewFileUrl} alt="" />
              ) : (
                <PresetGlyph preset={activePreset} color={selectedColor} />
              )}
            </div>
            <div>
              <span className="eyebrow">CUSTOMIZE ICON · {target.kind.toUpperCase()}</span>
              <h2 title={target.path}>{target.name}</h2>
            </div>
          </div>
          <button type="button" className="icon-button" aria-label="Close Customize Icon" onClick={onClose}>
            ×
          </button>
        </header>

        <div className="theme-modal-tabs">
          <button
            type="button"
            className={`theme-tab-btn ${tab === "library" ? "active" : ""}`}
            onClick={() => setTab("library")}
          >
            Icon Library
          </button>
          <button
            type="button"
            className={`theme-tab-btn ${tab === "import" ? "active" : ""}`}
            onClick={() => setTab("import")}
          >
            Import Image / .ICO
          </button>
          <button
            type="button"
            className={`theme-tab-btn ${tab === "packs" ? "active" : ""}`}
            onClick={() => setTab("packs")}
          >
            Icon Packs
          </button>
        </div>

        <div className="theme-modal-body icon-picker-body">
          {statusError && <div className="app-error" role="alert">{statusError}</div>}

          <div className="icon-mode-bar">
            <span className="theme-group-label">NATIVE WINDOWS ICONS</span>
            <div className="icon-mode-row" role="group" aria-label="Native Windows icons mode">
              <button
                type="button"
                className={`mode-choice-btn ${nativeIconsMode === "apps-and-custom" ? "selected" : ""}`}
                onClick={() => onChangeNativeIconsMode("apps-and-custom")}
              >
                Apps & Custom Folders
              </button>
              <button
                type="button"
                className={`mode-choice-btn ${nativeIconsMode === "all-files" ? "selected" : ""}`}
                onClick={() => onChangeNativeIconsMode("all-files")}
              >
                All File Types
              </button>
              <button
                type="button"
                className={`mode-choice-btn ${nativeIconsMode === "off" ? "selected" : ""}`}
                onClick={() => onChangeNativeIconsMode("off")}
              >
                Veyra Vectors Only
              </button>
            </div>
          </div>

          {tab === "library" && (
            <div className="theme-section">
              <div className="icon-library-controls">
                <input
                  type="search"
                  className="icon-library-search"
                  aria-label="Search icons"
                  placeholder="Search 48 built-in icons…"
                  value={search}
                  onChange={(e) => setSearch(e.currentTarget.value)}
                />
                <div className="icon-category-pills">
                  {(["All", ...PRESET_CATEGORIES] as const).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      className={`action-btn ${category === cat ? "active" : ""}`}
                      onClick={() => setCategory(cat)}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              </div>

              <div className="icon-color-row" role="group" aria-label="Icon color">
                {ICON_COLOR_SWATCHES.map((swatch) => (
                  <button
                    key={swatch.color}
                    type="button"
                    className={`accent-swatch-btn ${selectedColor.toLowerCase() === swatch.color.toLowerCase() ? "selected" : ""}`}
                    style={{ background: swatch.color }}
                    title={swatch.label}
                    aria-label={swatch.label}
                    onClick={() => setSelectedColor(swatch.color)}
                  >
                    {selectedColor.toLowerCase() === swatch.color.toLowerCase() && (
                      <span className="swatch-check">✓</span>
                    )}
                  </button>
                ))}
                <div className="custom-color-picker-wrapper" title="Custom icon color">
                  <input
                    type="color"
                    aria-label="Custom icon color"
                    value={selectedColor}
                    onChange={(e) => setSelectedColor(e.currentTarget.value)}
                  />
                  <span className="custom-picker-label">Custom</span>
                </div>
              </div>

              <div className="icon-preset-grid" role="listbox" aria-label="Built-in icon presets">
                {filteredPresets.map((preset) => {
                  const isSelected = !isFileSelection && selectedPresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={`icon-preset-card ${isSelected ? "selected" : ""}`}
                      onClick={() => {
                        setImportedFilePath("");
                        setSelectedPresetId(preset.id);
                      }}
                    >
                      <PresetGlyph preset={preset} color={selectedColor} />
                      <span>{preset.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {tab === "import" && (
            <div className="theme-section">
              <label className="theme-group-label">IMPORT .ICO, .PNG, OR .SVG FILE</label>
              <div className="backdrop-upload-row">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".ico,.png,.svg,.webp,.jpg,.jpeg,.bmp,.gif"
                  hidden
                  onChange={(e) => void handleFileUpload(e.currentTarget.files?.[0])}
                />
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Choose Icon Image…
                </button>
                {importedFilePath && (
                  <code className="icon-imported-path" title={importedFilePath}>
                    {importedFilePath}
                  </code>
                )}
              </div>

              <div className="theme-divider" />

              <label className="theme-group-label" htmlFor="import-icon-path">
                OR IMPORT FROM LOCAL PATH
              </label>
              <div className="icon-path-import-row">
                <input
                  id="import-icon-path"
                  type="text"
                  placeholder="C:\Icons\my-folder.ico"
                  value={importDraftPath}
                  onChange={(e) => setImportDraftPath(e.currentTarget.value)}
                />
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy || !importDraftPath.trim()}
                  onClick={() => void handleImportByPath()}
                >
                  Import
                </button>
              </div>
              <p className="slider-hint">
                Imported icons are stored safely inside Veyra&apos;s app data folder so moving the original image won&apos;t break your folder icons.
              </p>
            </div>
          )}

          {tab === "packs" && (
            <div className="theme-section">
              <label className="theme-group-label" htmlFor="icon-pack-folder-input">
                SCAN LOCAL ICON PACK FOLDER (.ICO / .PNG / .SVG)
              </label>
              <div className="icon-path-import-row">
                <input
                  id="icon-pack-folder-input"
                  type="text"
                  placeholder="C:\Users\You\Downloads\Folder11-ico"
                  value={packFolderDraft}
                  onChange={(e) => setPackFolderDraft(e.currentTarget.value)}
                />
                <button
                  type="button"
                  className="button secondary"
                  disabled={packLoading || !packFolderDraft.trim()}
                  onClick={() => void handleScanPackFolder(packFolderDraft)}
                >
                  {packLoading ? "Scanning…" : "Load Pack"}
                </button>
              </div>

              {savedPacks.length > 0 && (
                <div className="icon-saved-packs">
                  {savedPacks.map((pack) => (
                    <button
                      key={pack}
                      type="button"
                      className="action-btn"
                      title={pack}
                      onClick={() => {
                        setPackFolderDraft(pack);
                        void handleScanPackFolder(pack);
                      }}
                    >
                      {pack.split(/[\\/]/).filter(Boolean).pop() ?? pack}
                    </button>
                  ))}
                </div>
              )}

              {packEntries.length > 0 && (
                <div className="icon-pack-grid">
                  {packEntries.map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      className={`icon-preset-card ${importedFilePath === item.path ? "selected" : ""}`}
                      title={`${item.category} · ${item.name}.${item.ext}`}
                      onClick={() => setImportedFilePath(item.path)}
                    >
                      <PackEntryThumb path={item.path} name={item.name} />
                      <span>{item.name}</span>
                    </button>
                  ))}
                </div>
              )}

              <div className="icon-pack-sources-box">
                <strong>Recommended Free Open-Source Packs to Download</strong>
                <ul>
                  <li><strong>Folder11-ico</strong> (GitHub: <code>icon11-community/Folder11</code>) — 1,800+ Windows 11 native-style folder <code>.ico</code> icons.</li>
                  <li><strong>Microsoft Fluent UI System Icons</strong> (GitHub: <code>microsoft/fluentui-system-icons</code>) — Official MIT-licensed SVGs &amp; PNGs.</li>
                  <li><strong>Papirus Icon Theme (Windows)</strong> (GitHub: <code>PapirusDevelopmentTeam/papirus-icon-theme</code>) — Vibrant flat dev &amp; app folders.</li>
                  <li><strong>Lucide Icons</strong> (GitHub: <code>lucide-icons/lucide</code>) — Minimalist geometric SVG line icons.</li>
                  <li><strong>WindowsIcons</strong> (GitHub: <code>HaydenReeve/WindowsIcons</code>) — Organized Windows 11 system &amp; PowerToys <code>.ico</code> pack.</li>
                </ul>
              </div>
            </div>
          )}

          {isDirectory && (
            <label className="icon-explorer-sync-toggle">
              <input
                type="checkbox"
                checked={syncWindowsExplorer}
                onChange={(e) => setSyncWindowsExplorer(e.currentTarget.checked)}
              />
              <span>Also apply in Windows File Explorer (<code>desktop.ini</code>)</span>
            </label>
          )}
        </div>

        <footer className="theme-modal-footer">
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => void handleResetClick()}
          >
            Reset to default
          </button>
          <div className="icon-picker-footer-actions">
            <button type="button" className="text-button" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="button secondary theme-done-btn"
              disabled={busy}
              onClick={() => void handleSubmitApply()}
            >
              {busy ? "Applying…" : "Apply Icon"}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
