import { CSSProperties } from "react";

export type ColorMode = "dark" | "light";
export type BaseThemeKey = "obsidian" | "midnight" | "graphite" | "aurora" | "oled";
export type BackgroundPresetKey = "none" | "aurora" | "nebula" | "cyber" | "sunset" | "custom";

export interface ThemeSettings {
  colorMode: ColorMode;
  baseTheme: BaseThemeKey;
  accentColor: string;
  glassOpacity: number;
  glassBlur: number;
  paneOpacity: number;
  backgroundPreset: BackgroundPresetKey;
  customBackgroundUrl: string;
  backgroundDim: number;
}

export const BASE_THEMES: Record<BaseThemeKey, {
  label: string;
  desc: string;
  chromeBg: string;
  bg: string;
  bgDeep: string;
  surface: string;
  surfaceRaised: string;
  surfaceHover: string;
  defaultAccent: string;
}> = {
  obsidian: {
    label: "Aura Obsidian",
    desc: "Seamless obsidian frame with deep canvas",
    chromeBg: "#13141b",
    bg: "#13141b",
    bgDeep: "#07080c",
    surface: "#0a0b0f",
    surfaceRaised: "#141620",
    surfaceHover: "#1c1f2e",
    defaultAccent: "#8b5cf6",
  },
  midnight: {
    label: "Vivaldi Midnight",
    desc: "Deep maritime navy with icy reflections",
    chromeBg: "#101624",
    bg: "#101624",
    bgDeep: "#060910",
    surface: "#090d16",
    surfaceRaised: "#151e30",
    surfaceHover: "#1d2942",
    defaultAccent: "#38bdf8",
  },
  graphite: {
    label: "Smoked Graphite",
    desc: "Neutral carbon studio aesthetic",
    chromeBg: "#16171c",
    bg: "#16171c",
    bgDeep: "#090a0c",
    surface: "#0e0f13",
    surfaceRaised: "#1b1d24",
    surfaceHover: "#252730",
    defaultAccent: "#a78bfa",
  },
  aurora: {
    label: "Frost Aurora",
    desc: "Mystic twilight indigo with violet hue",
    chromeBg: "#151126",
    bg: "#151126",
    bgDeep: "#07050f",
    surface: "#0b0916",
    surfaceRaised: "#1b1731",
    surfaceHover: "#251f42",
    defaultAccent: "#c084fc",
  },
  oled: {
    label: "Pure OLED Black",
    desc: "Zero-light ultra-black contrast",
    chromeBg: "#0b0b0d",
    bg: "#0b0b0d",
    bgDeep: "#000000",
    surface: "#000000",
    surfaceRaised: "#101012",
    surfaceHover: "#19191d",
    defaultAccent: "#a855f7",
  },
};

export const LIGHT_PALETTE = {
  chromeBg: "#eceef4",
  bg: "#eceef4",
  bgDeep: "#f3f5f9",
  surface: "#ffffff",
  surfaceRaised: "#f5f7fb",
  surfaceHover: "#e7ebf3",
  text: "#1e293b",
  textBright: "#0f172a",
  muted: "#475569",
  quiet: "#64748b",
  line: "rgba(15, 23, 42, 0.11)",
  lineSoft: "rgba(15, 23, 42, 0.06)",
  hoverBg: "rgba(15, 23, 42, 0.05)",
  hoverBgStrong: "rgba(15, 23, 42, 0.09)",
  controlBg: "rgba(255, 255, 255, 0.78)",
  rowBorder: "rgba(15, 23, 42, 0.05)",
  modalHeaderBg: "rgba(241, 244, 249, 0.85)",
  modalCardBg: "rgba(248, 250, 252, 0.85)",
  glassBorder: "1px solid rgba(15, 23, 42, 0.11)",
  glassBorderSubtle: "1px solid rgba(15, 23, 42, 0.07)",
  glassSpecular: "inset 0 1px 0 rgba(255, 255, 255, 0.75)",
  glassShadow: "0 16px 40px rgba(15, 23, 42, 0.16)",
  scrimBg: "rgba(15, 23, 42, 0.35)",
  scrollbarThumb: "rgba(15, 23, 42, 0.2)",
  scrollbarThumbHover: "rgba(15, 23, 42, 0.35)",
};

export const DARK_PALETTE = {
  text: "#e2e1ec",
  textBright: "#ffffff",
  muted: "#9493a8",
  quiet: "#66647a",
  line: "rgba(255, 255, 255, 0.08)",
  lineSoft: "rgba(255, 255, 255, 0.04)",
  hoverBg: "rgba(255, 255, 255, 0.05)",
  hoverBgStrong: "rgba(255, 255, 255, 0.1)",
  controlBg: "rgba(255, 255, 255, 0.04)",
  rowBorder: "rgba(255, 255, 255, 0.035)",
  modalHeaderBg: "rgba(18, 21, 32, 0.72)",
  modalCardBg: "rgba(20, 23, 34, 0.65)",
  glassBorder: "1px solid rgba(255, 255, 255, 0.08)",
  glassBorderSubtle: "1px solid rgba(255, 255, 255, 0.05)",
  glassSpecular: "inset 0 1px 0 rgba(255, 255, 255, 0.07)",
  glassShadow: "0 16px 40px rgba(0, 0, 0, 0.48)",
  scrimBg: "rgba(4, 5, 8, 0.7)",
  scrollbarThumb: "rgba(255, 255, 255, 0.16)",
  scrollbarThumbHover: "rgba(255, 255, 255, 0.28)",
};

export const ACCENT_SWATCHES = [
  { label: "Electric Violet", color: "#8b5cf6" },
  { label: "Neon Cyan", color: "#06b6d4" },
  { label: "Emerald Green", color: "#10b981" },
  { label: "Sunset Amber", color: "#f59e0b" },
  { label: "Crimson Rose", color: "#f43f5e" },
  { label: "Fuchsia Neon", color: "#d946ef" },
  { label: "Sky Blue", color: "#38bdf8" },
  { label: "Solar Gold", color: "#eab308" },
];

export const BACKGROUND_PRESETS: Record<BackgroundPresetKey, {
  label: string;
  css: string;
  size?: string;
}> = {
  none: {
    label: "Clean Seamless (Default)",
    css: "none",
  },
  aurora: {
    label: "Aurora Mesh",
    css: "radial-gradient(ellipse at 15% 15%, rgba(139, 92, 246, 0.32), transparent 48%), radial-gradient(ellipse at 85% 80%, rgba(6, 182, 212, 0.24), transparent 52%), radial-gradient(ellipse at 50% 50%, rgba(236, 72, 153, 0.14), transparent 60%)",
  },
  nebula: {
    label: "Deep Nebula",
    css: "radial-gradient(circle at 80% 20%, rgba(99, 102, 241, 0.28), transparent 45%), radial-gradient(circle at 20% 80%, rgba(168, 85, 247, 0.24), transparent 50%), radial-gradient(circle at 50% 10%, rgba(14, 165, 233, 0.18), transparent 42%)",
  },
  cyber: {
    label: "Cyber Grid",
    css: "linear-gradient(rgba(139, 92, 246, 0.06) 1px, transparent 1px), linear-gradient(90deg, rgba(139, 92, 246, 0.06) 1px, transparent 1px), radial-gradient(circle at 50% 30%, rgba(139, 92, 246, 0.18), transparent 70%)",
    size: "36px 36px, 36px 36px, auto",
  },
  sunset: {
    label: "Cosmic Sunset",
    css: "radial-gradient(ellipse at 20% 85%, rgba(244, 63, 94, 0.24), transparent 45%), radial-gradient(ellipse at 80% 15%, rgba(245, 158, 11, 0.18), transparent 45%), radial-gradient(ellipse at 50% 50%, rgba(139, 92, 246, 0.16), transparent 60%)",
  },
  custom: {
    label: "Custom Wallpaper",
    css: "",
  },
};

export const DEFAULT_THEME_SETTINGS: ThemeSettings = {
  colorMode: "dark",
  baseTheme: "obsidian",
  accentColor: "#8b5cf6",
  glassOpacity: 0.82,
  glassBlur: 24,
  paneOpacity: 0.96,
  backgroundPreset: "none",
  customBackgroundUrl: "",
  backgroundDim: 0.25,
};

const STORAGE_KEY = "veyra_theme_settings";

export function loadThemeSettings(): ThemeSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_THEME_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<ThemeSettings>;
    return {
      ...DEFAULT_THEME_SETTINGS,
      ...parsed,
      colorMode: parsed.colorMode === "light" ? "light" : "dark",
      baseTheme: parsed.baseTheme && parsed.baseTheme in BASE_THEMES ? parsed.baseTheme : DEFAULT_THEME_SETTINGS.baseTheme,
      backgroundPreset: parsed.backgroundPreset && parsed.backgroundPreset in BACKGROUND_PRESETS ? parsed.backgroundPreset : DEFAULT_THEME_SETTINGS.backgroundPreset,
    };
  } catch {
    return DEFAULT_THEME_SETTINGS;
  }
}

export function saveThemeSettings(settings: ThemeSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Graceful fallback if localStorage is disabled
  }
}

export function hasActiveBackdrop(settings: ThemeSettings): boolean {
  if (settings.backgroundPreset === "none") return false;
  if (settings.backgroundPreset === "custom") return Boolean(settings.customBackgroundUrl.trim());
  return true;
}

export function applyThemeToDom(settings: ThemeSettings): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const isLight = settings.colorMode === "light";
  const darkTheme = BASE_THEMES[settings.baseTheme] || BASE_THEMES.obsidian;
  const tokens = isLight ? LIGHT_PALETTE : DARK_PALETTE;

  root.dataset.colorMode = settings.colorMode;
  root.style.colorScheme = settings.colorMode;

  root.style.setProperty("--chrome-bg", isLight ? LIGHT_PALETTE.chromeBg : darkTheme.chromeBg);
  root.style.setProperty("--bg", isLight ? LIGHT_PALETTE.bg : darkTheme.bg);
  root.style.setProperty("--bg-deep", isLight ? LIGHT_PALETTE.bgDeep : darkTheme.bgDeep);
  root.style.setProperty("--surface", isLight ? LIGHT_PALETTE.surface : darkTheme.surface);
  root.style.setProperty("--surface-raised", isLight ? LIGHT_PALETTE.surfaceRaised : darkTheme.surfaceRaised);
  root.style.setProperty("--surface-hover", isLight ? LIGHT_PALETTE.surfaceHover : darkTheme.surfaceHover);

  root.style.setProperty("--text", tokens.text);
  root.style.setProperty("--text-bright", tokens.textBright);
  root.style.setProperty("--muted", tokens.muted);
  root.style.setProperty("--quiet", tokens.quiet);
  root.style.setProperty("--line", tokens.line);
  root.style.setProperty("--line-soft", tokens.lineSoft);
  root.style.setProperty("--hover-bg", tokens.hoverBg);
  root.style.setProperty("--hover-bg-strong", tokens.hoverBgStrong);
  root.style.setProperty("--control-bg", tokens.controlBg);
  root.style.setProperty("--row-border", tokens.rowBorder);
  root.style.setProperty("--modal-header-bg", tokens.modalHeaderBg);
  root.style.setProperty("--modal-card-bg", tokens.modalCardBg);
  root.style.setProperty("--glass-border", tokens.glassBorder);
  root.style.setProperty("--glass-border-subtle", tokens.glassBorderSubtle);
  root.style.setProperty("--glass-specular", tokens.glassSpecular);
  root.style.setProperty("--glass-shadow", tokens.glassShadow);
  root.style.setProperty("--scrim-bg", tokens.scrimBg);
  root.style.setProperty("--scrollbar-thumb", tokens.scrollbarThumb);
  root.style.setProperty("--scrollbar-thumb-hover", tokens.scrollbarThumbHover);

  root.style.setProperty("--accent", settings.accentColor);
  root.style.setProperty("--glass-blur-px", `${settings.glassBlur}px`);
  root.style.setProperty("--glass-opacity-val", String(settings.glassOpacity));
  root.style.setProperty("--pane-opacity-val", String(hasActiveBackdrop(settings) ? settings.paneOpacity : 1));
}

export function getBackdropStyle(settings: ThemeSettings): CSSProperties {
  if (!hasActiveBackdrop(settings)) {
    return {};
  }
  if (settings.backgroundPreset === "custom") {
    return {
      backgroundImage: `url("${settings.customBackgroundUrl}")`,
      backgroundSize: "cover",
      backgroundPosition: "center",
      backgroundRepeat: "no-repeat",
    };
  }

  const preset = BACKGROUND_PRESETS[settings.backgroundPreset];
  return {
    backgroundImage: preset.css,
    backgroundSize: preset.size || "cover",
    backgroundPosition: "center",
    backgroundRepeat: preset.size ? "repeat" : "no-repeat",
  };
}
