export type CustomIconSpec =
  | { kind: "preset"; presetId: string; color: string }
  | { kind: "file"; filePath: string };

export type CustomIconMap = Record<string, CustomIconSpec>;

export type NativeIconsMode = "apps-and-custom" | "all-files" | "off";

export type PresetIconCategory = "Folders" | "Development" | "Media" | "Work" | "System";

export type PresetIconDef = {
  id: string;
  label: string;
  category: PresetIconCategory;
  svgPaths: string;
};

const CUSTOM_ICONS_KEY = "veyra_custom_icons_v1";
const NATIVE_ICONS_MODE_KEY = "veyra_native_icons_mode_v1";
const SAVED_ICON_PACKS_KEY = "veyra_icon_packs_v1";

export const ALWAYS_NATIVE_ICON_EXTS = new Set([
  "exe",
  "lnk",
  "msi",
  "msix",
  "ico",
  "url",
  "appref-ms",
  "scr",
  "cpl",
]);

export function normalizeIconPath(path: string): string {
  const normalized = path.trim().replace(/\//g, "\\");
  if (/^[a-zA-Z]:\\$/.test(normalized) || normalized === "\\") {
    return normalized.toLowerCase();
  }
  return normalized.replace(/\\+$/, "").toLowerCase();
}

export function loadCustomIcons(): CustomIconMap {
  try {
    const raw = localStorage.getItem(CUSTOM_ICONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: CustomIconMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const item = v as Record<string, unknown>;
      if (item.kind === "preset" && typeof item.presetId === "string" && typeof item.color === "string") {
        out[normalizeIconPath(k)] = { kind: "preset", presetId: item.presetId, color: item.color };
      } else if (item.kind === "file" && typeof item.filePath === "string") {
        out[normalizeIconPath(k)] = { kind: "file", filePath: item.filePath };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveCustomIcons(map: CustomIconMap) {
  try {
    localStorage.setItem(CUSTOM_ICONS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadNativeIconsMode(): NativeIconsMode {
  try {
    const raw = localStorage.getItem(NATIVE_ICONS_MODE_KEY);
    if (raw === "apps-and-custom" || raw === "all-files" || raw === "off") return raw;
    return "apps-and-custom";
  } catch {
    return "apps-and-custom";
  }
}

export function saveNativeIconsMode(mode: NativeIconsMode) {
  try {
    localStorage.setItem(NATIVE_ICONS_MODE_KEY, mode);
  } catch {
    // Ignore storage quota errors
  }
}

export function loadSavedIconPacks(): string[] {
  try {
    const raw = localStorage.getItem(SAVED_ICON_PACKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : [];
  } catch {
    return [];
  }
}

export function saveSavedIconPacks(paths: string[]) {
  try {
    localStorage.setItem(SAVED_ICON_PACKS_KEY, JSON.stringify(paths.slice(0, 12)));
  } catch {
    // Ignore storage quota errors
  }
}

export function shouldFetchNativeIcon(
  entry: { name: string; kind: string; custom_shell_icon?: boolean },
  mode: NativeIconsMode
): boolean {
  if (mode === "off") return false;
  if (entry.kind === "directory") return Boolean(entry.custom_shell_icon);
  if (entry.kind === "link") return true;
  if (entry.kind !== "file") return false;
  if (mode === "all-files") return true;
  const ext = entry.name.split(".").pop()?.toLowerCase() ?? "";
  return ALWAYS_NATIVE_ICON_EXTS.has(ext);
}

export const ICON_COLOR_SWATCHES: ReadonlyArray<{ label: string; color: string }> = [
  { label: "Violet", color: "#8b5cf6" },
  { label: "Blue", color: "#3b82f6" },
  { label: "Cyan", color: "#06b6d4" },
  { label: "Emerald", color: "#10b981" },
  { label: "Amber", color: "#f59e0b" },
  { label: "Orange", color: "#f97316" },
  { label: "Rose", color: "#f43f5e" },
  { label: "Pink", color: "#ec4899" },
  { label: "Slate", color: "#94a3b8" },
  { label: "Bright", color: "#f8fafc" },
];

export const PRESET_CATEGORIES: readonly PresetIconCategory[] = [
  "Folders",
  "Development",
  "Media",
  "Work",
  "System",
];

export const PRESET_ICONS: readonly PresetIconDef[] = [
  // Folders (10)
  { id: "folder-classic", label: "Folder", category: "Folders", svgPaths: '<path d="M2.75 6.75h7l2 2h9.5v9.5a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2zM2.75 8.75h18.5" />' },
  { id: "folder-star", label: "Favorite", category: "Folders", svgPaths: '<path d="M2.75 6.75h7l2 2h9.5v9.5a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2z" /><path d="m12 11 1.1 2.2 2.4.3-1.75 1.7.4 2.4-2.15-1.15-2.15 1.15.4-2.4-1.75-1.7 2.4-.3z" />' },
  { id: "folder-heart", label: "Personal", category: "Folders", svgPaths: '<path d="M2.75 6.75h7l2 2h9.5v9.5a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2z" /><path d="M12 17.2s-3.5-2.1-3.5-4.3a1.9 1.9 0 0 1 3.5-1 1.9 1.9 0 0 1 3.5 1c0 2.2-3.5 4.3-3.5 4.3z" />' },
  { id: "folder-lock", label: "Private", category: "Folders", svgPaths: '<path d="M2.75 6.75h7l2 2h9.5v9.5a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2z" /><rect x="9.5" y="13.25" width="5" height="4" rx="1" /><path d="M10.5 13.25V12a1.5 1.5 0 0 1 3 0v1.25" />' },
  { id: "folder-download", label: "Downloads", category: "Folders", svgPaths: '<path d="M2.75 6.75h7l2 2h9.5v9.5a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2z" /><path d="M12 11.25v5.5m-2.25-2.25L12 16.75l2.25-2.25" />' },
  { id: "folder-cloud", label: "Cloud", category: "Folders", svgPaths: '<path d="M2.75 6.75h7l2 2h9.5v9.5a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2z" /><path d="M9.5 16.5h5a2 2 0 0 0 .3-3.95 2.7 2.7 0 0 0-5.15-.6A1.8 1.8 0 0 0 9.5 16.5z" />' },
  { id: "folder-archive", label: "Archive", category: "Folders", svgPaths: '<path d="M2.75 6.75h7l2 2h9.5v9.5a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2z" /><path d="M12 10.5v7.5m-1.5-5.5h3m-3 2.5h3" />' },
  { id: "folder-sync", label: "Synced", category: "Folders", svgPaths: '<path d="M2.75 6.75h7l2 2h9.5v9.5a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2z" /><path d="M9.5 13.5a2.8 2.8 0 0 1 4.6-1m.4 3a2.8 2.8 0 0 1-4.6 1" />' },
  { id: "folder-bookmark", label: "Pinned", category: "Folders", svgPaths: '<path d="M2.75 6.75h7l2 2h9.5v9.5a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2z" /><path d="M9.75 11v6.25L12 15.75l2.25 1.5V11z" />' },
  { id: "folder-plus", label: "Collection", category: "Folders", svgPaths: '<path d="M2.75 6.75h7l2 2h9.5v9.5a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2z" /><path d="M12 11.5v5m-2.5-2.5h5" />' },

  // Development (10)
  { id: "dev-code", label: "Code", category: "Development", svgPaths: '<path d="m8.5 7.5-5 4.5 5 4.5m7-9 5 4.5-5 4.5M13.5 5.5l-3 13" />' },
  { id: "dev-terminal", label: "Terminal", category: "Development", svgPaths: '<rect x="3" y="4.5" width="18" height="15" rx="2" /><path d="m7.5 9.5 3 2.5-3 2.5M12.5 14.5h4" />' },
  { id: "dev-git", label: "Git Branch", category: "Development", svgPaths: '<circle cx="6.5" cy="6" r="2.25" /><circle cx="6.5" cy="18" r="2.25" /><circle cx="17.5" cy="8.5" r="2.25" /><path d="M6.5 8.25v7.5M17.5 10.75a5 5 0 0 1-5 5h-6" />' },
  { id: "dev-database", label: "Database", category: "Development", svgPaths: '<ellipse cx="12" cy="6" rx="7.5" ry="2.75" /><path d="M4.5 6v12c0 1.5 3.35 2.75 7.5 2.75s7.5-1.25 7.5-2.75V6M4.5 12c0 1.5 3.35 2.75 7.5 2.75s7.5-1.25 7.5-2.75" />' },
  { id: "dev-bug", label: "Debug", category: "Development", svgPaths: '<rect x="7.5" y="7.5" width="9" height="10.5" rx="4.5" /><path d="M9.5 7.5V5.75a2.5 2.5 0 0 1 5 0V7.5M4 11.5h3.5m9 0H20M4.5 16l3-1m9 0 3 1M4.5 7.5l3 1.5m9 0 3-1.5" />' },
  { id: "dev-cpu", label: "Engine", category: "Development", svgPaths: '<rect x="6.5" y="6.5" width="11" height="11" rx="1.75" /><rect x="9.5" y="9.5" width="5" height="5" /><path d="M9 3v3.5M15 3v3.5M9 17.5V21M15 17.5V21M3 9h3.5M3 15h3.5M17.5 9H21M17.5 15H21" />' },
  { id: "dev-package", label: "Package", category: "Development", svgPaths: '<path d="m12 2.75 8.25 4.5v9.5L12 21.25l-8.25-4.5v-9.5z" /><path d="M3.75 7.25 12 11.75l8.25-4.5M12 11.75v9.5M7.75 5l8.5 4.5" />' },
  { id: "dev-server", label: "Server", category: "Development", svgPaths: '<rect x="3.5" y="4" width="17" height="6.5" rx="1.5" /><rect x="3.5" y="13.5" width="17" height="6.5" rx="1.5" /><circle cx="7" cy="7.25" r="0.8" /><circle cx="7" cy="16.75" r="0.8" />' },
  { id: "dev-braces", label: "Config", category: "Development", svgPaths: '<path d="M8.5 4.5c-1.5 0-2.25.75-2.25 2.25v3c0 1-.75 1.75-1.75 2.25 1 .5 1.75 1.25 1.75 2.25v3c0 1.5.75 2.25 2.25 2.25M15.5 4.5c1.5 0 2.25.75 2.25 2.25v3c0 1 .75 1.75 1.75 2.25-1 .5-1.75 1.25-1.75 2.25v3c0 1.5-.75 2.25-2.25 2.25" />' },
  { id: "dev-rocket", label: "Builds", category: "Development", svgPaths: '<path d="M12 3.5c3.5 1.5 5 5.25 5 9l-5 4-5-4c0-3.75 1.5-7.5 5-9z" /><circle cx="12" cy="10" r="1.5" /><path d="M7 13.5 4.5 16v3l2.5-1.5m10-4 2.5 2.5v3L17 17.5M10 18.5l2 2.5 2-2.5" />' },

  // Media (10)
  { id: "media-image", label: "Photos", category: "Media", svgPaths: '<rect x="3.5" y="4.5" width="17" height="15" rx="2" /><circle cx="8.5" cy="9.25" r="1.5" /><path d="m4.5 17 4.75-4.75 3.25 3 3.25-3.25 4.75 5" />' },
  { id: "media-music", label: "Music", category: "Media", svgPaths: '<path d="M9.5 17.5V5.5l10-2v12" /><circle cx="7" cy="17.5" r="2.75" /><circle cx="17" cy="15.5" r="2.75" />' },
  { id: "media-video", label: "Videos", category: "Media", svgPaths: '<rect x="3" y="5.5" width="13.5" height="13" rx="2" /><path d="m16.5 10 4.5-2.75v9.5L16.5 14z" />' },
  { id: "media-camera", label: "Camera", category: "Media", svgPaths: '<path d="M4 8.5h3.5l1.5-2.5h6l1.5 2.5H20a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 18v-8A1.5 1.5 0 0 1 4 8.5z" /><circle cx="12" cy="13.5" r="3.25" />' },
  { id: "media-gamepad", label: "Games", category: "Media", svgPaths: '<rect x="2.75" y="7" width="18.5" height="10.5" rx="5.25" /><path d="M7.5 10.5v4m-2-2h4m5.25-1.25h.01m2 2.25h.01" />' },
  { id: "media-palette", label: "Design", category: "Media", svgPaths: '<path d="M12 3.25a8.75 8.75 0 1 0 0 17.5c1.1 0 1.75-.75 1.75-1.65 0-.55-.2-1-.5-1.4-.35-.4-.5-.85-.5-1.35 0-1 .85-1.75 1.9-1.75h1.85a4.25 4.25 0 0 0 4.25-4.25C20.75 6.4 16.85 3.25 12 3.25z" />' },
  { id: "media-headphones", label: "Audio", category: "Media", svgPaths: '<path d="M4 13a8 8 0 0 1 16 0" /><rect x="3.5" y="13" width="3.5" height="6" rx="1.25" /><rect x="17" y="13" width="3.5" height="6" rx="1.25" />' },
  { id: "media-film", label: "Cinema", category: "Media", svgPaths: '<rect x="3.5" y="4.5" width="17" height="15" rx="1.5" /><path d="M7.5 4.5v15m9-15v15M3.5 9.5h4m-4 5h4m9-5h4m-4 5h4" />' },
  { id: "media-sparkles", label: "Creative", category: "Media", svgPaths: '<path d="m12 3 1.75 5.25L19 10l-5.25 1.75L12 17l-1.75-5.25L5 10l5.25-1.75zM18.5 3.5l.75 2 2 .75-2 .75-.75 2-.75-2-2-.75 2-.75z" />' },
  { id: "media-mic", label: "Podcast", category: "Media", svgPaths: '<rect x="9" y="3.5" width="6" height="10" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3m-3.5 0h7" />' },

  // Work (9)
  { id: "work-briefcase", label: "Work", category: "Work", svgPaths: '<rect x="3" y="7" width="18" height="12.5" rx="2" /><path d="M8.5 7V5a1.5 1.5 0 0 1 1.5-1.5h4A1.5 1.5 0 0 1 15.5 5v2M3 12h18" />' },
  { id: "work-book", label: "Library", category: "Work", svgPaths: '<path d="M4.5 4.5h13a2 2 0 0 1 2 2v13h-13a2 2 0 0 1-2-2z" /><path d="M4.5 17a2 2 0 0 1 2-2h13M9 8.5h6.5" />' },
  { id: "work-doc", label: "Documents", category: "Work", svgPaths: '<path d="M5.5 3.25h8.5l4.5 4.5v13H5.5zM14 3.25v4.5h4.5" /><path d="M8.5 12h7m-7 3h7m-7 3h4.5" />' },
  { id: "work-calendar", label: "Schedule", category: "Work", svgPaths: '<rect x="3.5" y="5" width="17" height="15.5" rx="2" /><path d="M8 3v3.5M16 3v3.5M3.5 10h17M8.5 14h2.5m2.5 0H16" />' },
  { id: "work-graduation", label: "Study", category: "Work", svgPaths: '<path d="m12 4.5 9.5 4.5L12 13.5 2.5 9z" /><path d="M6.5 11v5.5c0 1.5 2.5 2.75 5.5 2.75s5.5-1.25 5.5-2.75V11M20.5 9.5v5.5" />' },
  { id: "work-wallet", label: "Finance", category: "Work", svgPaths: '<rect x="3.5" y="5.5" width="17" height="13" rx="2" /><path d="M15.5 10.5h5v4h-5a2 2 0 0 1 0-4zM6.5 9h5" />' },
  { id: "work-chart", label: "Analytics", category: "Work", svgPaths: '<path d="M4 19.5h16M7 16v-5m5 5V7m5 9v-8" />' },
  { id: "work-mail", label: "Inbox", category: "Work", svgPaths: '<rect x="3" y="5.5" width="18" height="13" rx="2" /><path d="m3.75 6.5 8.25 6.25L20.25 6.5" />' },
  { id: "work-layers", label: "Projects", category: "Work", svgPaths: '<path d="m12 3.5 9 4.5-9 4.5-9-4.5zM3 12l9 4.5 9-4.5M3 16l9 4.5 9-4.5" />' },

  // System (9)
  { id: "sys-shield", label: "Security", category: "System", svgPaths: '<path d="M12 3.25 4.5 6.5v5.25c0 4.75 3.2 8.25 7.5 9.25 4.3-1 7.5-4.5 7.5-9.25V6.5z" /><path d="m9 12 2 2 4-4" />' },
  { id: "sys-key", label: "Keys", category: "System", svgPaths: '<circle cx="8" cy="14" r="3.75" /><path d="m10.75 11.25 7.5-7.5M15.5 6.5l2.5 2.5m-4.5-.5 2 2" />' },
  { id: "sys-gear", label: "Settings", category: "System", svgPaths: '<circle cx="12" cy="12" r="3" /><path d="M12 3.5v2m0 13v2M5.6 5.6l1.4 1.4m10 10 1.4 1.4M3.5 12h2m13 0h2M5.6 18.4l1.4-1.4m10-10 1.4-1.4" />' },
  { id: "sys-drive", label: "Storage", category: "System", svgPaths: '<rect x="3" y="5.5" width="18" height="13" rx="2" /><path d="M3 14.5h18M15 16.5h.01m2.5 0h.01" />' },
  { id: "sys-globe", label: "Network", category: "System", svgPaths: '<circle cx="12" cy="12" r="8.5" /><ellipse cx="12" cy="12" rx="3.75" ry="8.5" /><path d="M3.5 12h17" />' },
  { id: "sys-zap", label: "Fast", category: "System", svgPaths: '<path d="M13.25 3 5.5 13h6l-.75 8 7.75-10h-6z" />' },
  { id: "sys-desktop", label: "System", category: "System", svgPaths: '<rect x="3" y="4" width="18" height="12.5" rx="1.75" /><path d="M8.5 20h7M12 16.5V20" />' },
  { id: "sys-wrench", label: "Tools", category: "System", svgPaths: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L4.5 16.5a1.4 1.4 0 0 0 2 2l4.8-4.8a4 4 0 0 0 5.4-5.4l-2.2 2.2-2-2z" />' },
  { id: "sys-compass", label: "Explore", category: "System", svgPaths: '<circle cx="12" cy="12" r="8.5" /><path d="m14.8 9.2-1.4 4.2-4.2 1.4 1.4-4.2z" />' },
];

export function findPresetIcon(presetId: string): PresetIconDef | undefined {
  return PRESET_ICONS.find((item) => item.id === presetId);
}

export async function renderPresetSvgToPngBytes(
  preset: PresetIconDef,
  color: string
): Promise<number[] | null> {
  if (typeof document === "undefined" || typeof Image === "undefined") {
    return null;
  }
  try {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${preset.svgPaths}</svg>`;
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("SVG render error"));
        el.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = 128;
      canvas.height = 128;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.clearRect(0, 0, 128, 128);
      ctx.drawImage(img, 0, 0, 128, 128);
      const pngBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), "image/png")
      );
      if (!pngBlob) return null;
      const buf = await pngBlob.arrayBuffer();
      return Array.from(new Uint8Array(buf));
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}
