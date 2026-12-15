import { ChangeEvent, useRef, useState } from "react";
import {
  LOCALE_OPTIONS,
  TEXT_SCALE_OPTIONS,
  type Locale,
  type TextScale,
} from "./i18n";
import {
  ACCENT_SWATCHES,
  BACKGROUND_PRESETS,
  BASE_THEMES,
  BackgroundPresetKey,
  BaseThemeKey,
  ThemeSettings,
} from "./theme";

interface ThemeModalProps {
  settings: ThemeSettings;
  locale: Locale;
  textScale: TextScale;
  onUpdate: (newSettings: ThemeSettings) => void;
  onChangeLocale: (locale: Locale) => void;
  onChangeTextScale: (scale: TextScale) => void;
  onReset: () => void;
  onClose: () => void;
}

export function ThemeModal({
  settings,
  locale,
  textScale,
  onUpdate,
  onChangeLocale,
  onChangeTextScale,
  onReset,
  onClose,
}: ThemeModalProps) {
  const [activeTab, setActiveTab] = useState<"palette" | "glass" | "background" | "language">("palette");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleBaseThemeSelect = (themeKey: BaseThemeKey) => {
    onUpdate({
      ...settings,
      colorMode: "dark",
      baseTheme: themeKey,
      accentColor: settings.accentColor === BASE_THEMES[settings.baseTheme].defaultAccent
        ? BASE_THEMES[themeKey].defaultAccent
        : settings.accentColor,
    });
  };

  const handleAccentSelect = (color: string) => {
    onUpdate({ ...settings, accentColor: color });
  };

  const handleFileUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      const result = e.target?.result;
      if (typeof result === "string") {
        onUpdate({
          ...settings,
          backgroundPreset: "custom",
          customBackgroundUrl: result,
        });
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <div
      className="confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      role="presentation"
    >
      <section
        className="theme-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="theme-modal-title"
      >
        <header className="theme-modal-header">
          <div>
            <span className="eyebrow">CUSTOMIZE VEYRA</span>
            <h2 id="theme-modal-title">Theme & Glassmorphism</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close theme customizer"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <nav className="theme-modal-tabs" aria-label="Theme customization sections">
          <button
            type="button"
            className={`theme-tab-btn ${activeTab === "palette" ? "active" : ""}`}
            onClick={() => setActiveTab("palette")}
          >
            Palette & Accent
          </button>
          <button
            type="button"
            className={`theme-tab-btn ${activeTab === "glass" ? "active" : ""}`}
            onClick={() => setActiveTab("glass")}
          >
            Glass & Acrylic
          </button>
          <button
            type="button"
            className={`theme-tab-btn ${activeTab === "background" ? "active" : ""}`}
            onClick={() => setActiveTab("background")}
          >
            Background Wallpaper
          </button>
          <button
            type="button"
            className={`theme-tab-btn ${activeTab === "language" ? "active" : ""}`}
            onClick={() => setActiveTab("language")}
          >
            Language & Access
          </button>
        </nav>

        <div className="theme-modal-body">
          {activeTab === "palette" && (
            <div className="theme-section">
              <label className="theme-group-label">APPEARANCE MODE</label>
              <div className="mode-switch-row" role="group" aria-label="Appearance mode">
                <button
                  type="button"
                  className={`mode-choice-btn ${settings.colorMode === "dark" ? "selected" : ""}`}
                  onClick={() => onUpdate({ ...settings, colorMode: "dark" })}
                >
                  <span aria-hidden="true">☾</span> Dark Mode
                </button>
                <button
                  type="button"
                  className={`mode-choice-btn ${settings.colorMode === "light" ? "selected" : ""}`}
                  onClick={() => onUpdate({ ...settings, colorMode: "light" })}
                >
                  <span aria-hidden="true">☀</span> Light Mode
                </button>
              </div>

              <div className="theme-divider" />

              <label className="theme-group-label">DARK BASE ENVIRONMENTS</label>
              <div className="theme-presets-grid">
                {(Object.keys(BASE_THEMES) as BaseThemeKey[]).map((key) => {
                  const item = BASE_THEMES[key];
                  const isSelected = settings.colorMode === "dark" && settings.baseTheme === key;
                  return (
                    <button
                      type="button"
                      key={key}
                      className={`theme-preset-card ${isSelected ? "selected" : ""}`}
                      onClick={() => handleBaseThemeSelect(key)}
                    >
                      <div className="preset-preview" style={{ background: item.chromeBg }}>
                        <span className="preset-surface" style={{ background: item.surface }}>
                          <span className="preset-accent-dot" style={{ background: item.defaultAccent }} />
                        </span>
                      </div>
                      <div className="preset-meta">
                        <strong>{item.label}</strong>
                        <span>{item.desc}</span>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="theme-divider" />

              <label className="theme-group-label">ACCENT COLOR</label>
              <div className="accent-swatches-row">
                {ACCENT_SWATCHES.map((swatch) => {
                  const isSelected = settings.accentColor.toLowerCase() === swatch.color.toLowerCase();
                  return (
                    <button
                      type="button"
                      key={swatch.color}
                      className={`accent-swatch-btn ${isSelected ? "selected" : ""}`}
                      style={{ background: swatch.color }}
                      title={swatch.label}
                      aria-label={swatch.label}
                      onClick={() => handleAccentSelect(swatch.color)}
                    >
                      {isSelected && <span className="swatch-check">✓</span>}
                    </button>
                  );
                })}
                <div className="custom-color-picker-wrapper" title="Pick custom accent color">
                  <input
                    type="color"
                    id="accent-custom-color"
                    aria-label="Pick custom accent color"
                    value={settings.accentColor}
                    onChange={(e) => handleAccentSelect(e.target.value)}
                  />
                  <span className="custom-picker-label">Custom</span>
                </div>
              </div>
              <div className="current-accent-readout">
                <span>Selected Accent: <code>{settings.accentColor.toUpperCase()}</code></span>
              </div>
            </div>
          )}

          {activeTab === "glass" && (
            <div className="theme-section">
              <div className="slider-control-group">
                <div className="slider-header">
                  <label htmlFor="glass-blur-slider">Acrylic Glass Blur</label>
                  <span>{settings.glassBlur}px</span>
                </div>
                <input
                  id="glass-blur-slider"
                  type="range"
                  min="4"
                  max="48"
                  step="2"
                  value={settings.glassBlur}
                  onChange={(e) => onUpdate({ ...settings, glassBlur: Number(e.target.value) })}
                />
                <p className="slider-hint">Controls the depth of frosted background blur through chrome bars when a wallpaper is active.</p>
              </div>

              <div className="slider-control-group">
                <div className="slider-header">
                  <label htmlFor="glass-opacity-slider">Shell Glass Translucency</label>
                  <span>{Math.round(settings.glassOpacity * 100)}%</span>
                </div>
                <input
                  id="glass-opacity-slider"
                  type="range"
                  min="0.40"
                  max="0.95"
                  step="0.02"
                  value={settings.glassOpacity}
                  onChange={(e) => onUpdate({ ...settings, glassOpacity: Number(e.target.value) })}
                />
                <p className="slider-hint">Adjusts how transparent the merged chrome and inspector appear over custom backgrounds.</p>
              </div>

              <div className="slider-control-group">
                <div className="slider-header">
                  <label htmlFor="pane-opacity-slider">File List Surface Opacity</label>
                  <span>{Math.round(settings.paneOpacity * 100)}%</span>
                </div>
                <input
                  id="pane-opacity-slider"
                  type="range"
                  min="0.60"
                  max="1.00"
                  step="0.02"
                  value={settings.paneOpacity}
                  onChange={(e) => onUpdate({ ...settings, paneOpacity: Number(e.target.value) })}
                />
                <p className="slider-hint">Higher values guarantee ultra-crisp reading contrast; lower values reveal more wallpaper.</p>
              </div>
            </div>
          )}

          {activeTab === "background" && (
            <div className="theme-section">
              <label className="theme-group-label">CURATED CANVAS PRESETS</label>
              <div className="bg-presets-grid">
                {(Object.keys(BACKGROUND_PRESETS) as BackgroundPresetKey[]).map((key) => {
                  if (key === "custom") return null;
                  const item = BACKGROUND_PRESETS[key];
                  const isSelected = settings.backgroundPreset === key;
                  return (
                    <button
                      type="button"
                      key={key}
                      className={`bg-preset-card ${isSelected ? "selected" : ""}`}
                      onClick={() => onUpdate({ ...settings, backgroundPreset: key })}
                    >
                      <div
                        className="bg-preset-thumb"
                        style={{
                          backgroundImage: item.css === "none" ? undefined : item.css,
                          backgroundSize: item.size || "cover",
                          backgroundRepeat: item.size ? "repeat" : "no-repeat",
                        }}
                      />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="theme-divider" />

              <label className="theme-group-label">CUSTOM WALLPAPER / IMAGE</label>
              <div className="custom-wallpaper-panel">
                <div className="custom-wallpaper-actions">
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    📁 Upload image file…
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    style={{ display: "none" }}
                    onChange={handleFileUpload}
                  />
                  {settings.customBackgroundUrl && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => onUpdate({ ...settings, customBackgroundUrl: "", backgroundPreset: "none" })}
                    >
                      Remove wallpaper
                    </button>
                  )}
                </div>
                <div className="custom-wallpaper-url-row">
                  <input
                    type="url"
                    aria-label="Image URL"
                    placeholder="Or paste image URL (e.g. https://... or local data URL)"
                    value={settings.customBackgroundUrl}
                    onChange={(e) =>
                      onUpdate({
                        ...settings,
                        backgroundPreset: "custom",
                        customBackgroundUrl: e.target.value,
                      })
                    }
                  />
                </div>
                {settings.backgroundPreset === "custom" && settings.customBackgroundUrl && (
                  <div
                    className="custom-wallpaper-preview"
                    style={{ backgroundImage: `url("${settings.customBackgroundUrl}")` }}
                  />
                )}
              </div>

              <div className="slider-control-group" style={{ marginTop: "18px" }}>
                <div className="slider-header">
                  <label htmlFor="bg-dim-slider">Wallpaper Scrim / Dimming</label>
                  <span>{Math.round(settings.backgroundDim * 100)}%</span>
                </div>
                <input
                  id="bg-dim-slider"
                  type="range"
                  min="0.0"
                  max="0.85"
                  step="0.05"
                  value={settings.backgroundDim}
                  onChange={(e) => onUpdate({ ...settings, backgroundDim: Number(e.target.value) })}
                />
                <p className="slider-hint">Dims brighter wallpapers behind the glass to maintain readability.</p>
              </div>
            </div>
          )}

          {activeTab === "language" && (
            <div className="theme-section">
              <label className="theme-group-label">INTERFACE LANGUAGE</label>
              <div className="language-choice-grid" role="group" aria-label="Interface language">
                {LOCALE_OPTIONS.map((opt) => (
                  <button
                    key={opt.code}
                    type="button"
                    aria-pressed={locale === opt.code}
                    className={`language-choice-btn ${locale === opt.code ? "selected" : ""}`}
                    onClick={() => onChangeLocale(opt.code)}
                  >
                    <span className="language-choice-name">{opt.nativeLabel}</span>
                    <span className="language-choice-dir">{opt.dir.toUpperCase()}</span>
                  </button>
                ))}
              </div>

              <div className="theme-divider" />

              <label className="theme-group-label">UI TEXT SCALING</label>
              <div className="scale-choice-row" role="group" aria-label="Text scaling">
                {TEXT_SCALE_OPTIONS.map((scale) => (
                  <button
                    key={scale}
                    type="button"
                    aria-pressed={textScale === scale}
                    className={`mode-choice-btn ${textScale === scale ? "selected" : ""}`}
                    onClick={() => onChangeTextScale(scale)}
                  >
                    {scale}%
                  </button>
                ))}
              </div>
              <p className="slider-hint">
                Adjusts UI typography scale and switches layout direction automatically for RTL languages such as Arabic.
              </p>
            </div>
          )}
        </div>

        <footer className="theme-modal-footer">
          <button
            type="button"
            className="text-button"
            onClick={onReset}
            title="Reset to default Aura Studio Obsidian"
          >
            Reset Defaults
          </button>
          <button
            type="button"
            className="button secondary theme-done-btn"
            onClick={onClose}
          >
            Done
          </button>
        </footer>
      </section>
    </div>
  );
}
