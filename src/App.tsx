import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openPath } from "@tauri-apps/plugin-opener";
import {
  applyLocaleToDom,
  applyTextScaleToDom,
  getMessages,
  loadLocale,
  loadTextScale,
  LOCALE_OPTIONS,
  saveLocale,
  saveTextScale,
  type Locale,
  type TextScale,
  type UiMessages,
} from "./i18n";
import {
  applyThemeToDom,
  DEFAULT_THEME_SETTINGS,
  getBackdropStyle,
  hasActiveBackdrop,
  loadThemeSettings,
  saveThemeSettings,
  ThemeSettings,
} from "./theme";
import { ThemeModal } from "./ThemeModal";
import { BatchRenameModal } from "./BatchRenameModal";
import { ConvertModal, type ConvertBatchSummary } from "./ConvertModal";
import { StorageIntelModal } from "./StorageIntelModal";
import {
  QuickLookModal,
  getMimeType,
  getRichPreviewKind,
  type ArchiveExtractSummary,
} from "./QuickLookModal";
import {
  createWorkspaceEntry,
  loadWorkspaceStore,
  saveWorkspaceStore,
  type VeyraWorkspace,
} from "./workspaces";
import {
  findPresetIcon,
  loadCustomIcons,
  loadNativeIconsMode,
  normalizeIconPath,
  saveCustomIcons,
  saveNativeIconsMode,
  shouldFetchNativeIcon,
  type CustomIconMap,
  type CustomIconSpec,
  type NativeIconsMode,
} from "./customIcons";
import { IconPickerModal } from "./IconPickerModal";
import veyraLogo from "./assets/veyra-logo.png";
import "./App.css";

type PaneId = "left" | "right";
type EntryKind = "directory" | "file" | "link" | "other";
type ViewMode = "details" | "list" | "tiles" | "gallery";
type SortKey = "name" | "type" | "size" | "modified";
type TypeFilter = "all" | "folders" | "images" | "documents" | "audio" | "video" | "archives" | "applications" | "other";
type ConflictPolicy = "refuse" | "skip" | "keep_both";
type DiffStatus = "unique" | "modified" | "identical";
type Entry = {
  name: string;
  path: string;
  kind: EntryKind;
  size: string | null;
  modified_ms: number | null;
  hidden?: boolean;
  custom_shell_icon?: boolean;
};
type Breadcrumb = { name: string; path: string };
type StartLocation = {
  label: string;
  path: string;
  kind: "home" | "shortcut" | "drive";
  total_bytes?: number | null;
  free_bytes?: number | null;
  volume_name?: string | null;
  file_system?: string | null;
  drive_type?: string | null;
};
type UndoAction =
  | { kind: "rename"; sourcePath: string; newPath: string; oldName: string; newName: string }
  | { kind: "move"; items: Array<{ fromPath: string; toPath: string; originalParent: string; name: string }> };
type PinnedLocation = { label: string; path: string };
type InternalDragState = {
  items: Array<{ path: string; name: string }>;
  sourcePaneId: PaneId;
  sourceFolder: string | null;
};
type StreamEvent =
  | { type: "batch"; entries: Entry[]; is_first_batch: boolean; total_so_far: number }
  | { type: "complete"; total_entries: number };
type TabState = { id: number; label: string; leftPath: string | null; rightPath: string | null; splitView: boolean };
type NavigationRequest = { id: number; tabId: number; paneId: PaneId; path: string | null };
type Selection = { entry: Entry; paneId: PaneId; entries: Entry[] };
type MenuState = { x: number; y: number; selection: Selection };
type BackgroundMenuState = { x: number; y: number; paneId: PaneId; path: string | null };
type PreviewState =
  | { kind: "loading" }
  | { kind: "text"; content: string; truncated: boolean; label: string }
  | { kind: "image"; url: string }
  | { kind: "rich"; formatLabel: string }
  | { kind: "error"; message: string }
  | { kind: "unsupported" }
  | { kind: "folder" }
  | { kind: "idle" };
type FileChecksum = { algorithm: string; digest: string; bytesHashed: number };
type ReadError = { code?: string; message?: string };
type CopyClipboard = { items: Array<{ path: string; name: string }> };
type ClipboardAction = "copy" | "move";
type OsClipboardFiles = { action: string; items: Array<{ path: string; name: string }> };
type CopyRecoveryItem = { jobId: string; itemId: string; operation: string; sourcePath: string; targetPath: string; stagingPath: string; lastState: string };
type CopyItemOutcome = { sourcePath: string; targetPath: string; status: string; message: string };
type CopyBatchSummary = { jobId: string; outcomes: CopyItemOutcome[] };
type OperationJobRecord = {
  id: string;
  operation: "COPY" | "MOVE" | "DELETE" | "RESTORE" | "CREATE_FOLDER" | "RENAME" | "EXTRACT" | "CONVERT";
  timestampMs: number;
  destination?: string;
  status: "completed" | "warning" | "failed";
  outcomes: CopyItemOutcome[];
};
type PendingConflictState = {
  conflictedSources: Array<{ path: string; name: string }>;
  destination: string;
};
type RecycleBinSummary = { item_count: number; total_bytes: number };
type RecycleBinItem = {
  id: string;
  dataPath: string;
  name: string;
  originalPath: string;
  originalDir: string;
  kind: string;
  sizeBytes: number;
  deletedMs: number | null;
  drive: string;
};
type RecycleBinListing = {
  itemCount: number;
  totalBytes: number;
  items: RecycleBinItem[];
};
type RecycleBinActionOutcome = {
  id: string;
  name: string;
  targetPath: string;
  status: string;
  message: string;
};
type IndexedScope = { path: string; entryCount: number; lastIndexedMs: number };
type SearchIndexStatus = {
  indexing: boolean;
  paused: boolean;
  activeScope: string | null;
  indexedCount: number;
  scopes: IndexedScope[];
  lastIndexedMs: number | null;
  lastError: string | null;
  watcherCount?: number;
  liveUpdatesCount?: number;
};
type SearchResultItem = {
  path: string;
  name: string;
  parentPath: string;
  kind: string;
  extension: string;
  size: number | null;
  modifiedMs: number | null;
};
type SearchQueryResponse = {
  items: SearchResultItem[];
  totalIndexed: number;
  elapsedMs: number;
};

const PINNED_STORAGE_KEY = "veyra_pinned_locations";
const THIS_PC_PATH = "veyra://this-pc";
const RECENT_LOCATIONS_KEY = "veyra_recent_locations_v1";
const MAX_RECENT_LOCATIONS = 6;
const LAYOUT_STORAGE_KEY = "veyra_layout_sizes";
const DEFAULT_LAYOUT_SIZES = { railWidth: 210, inspectorWidth: 300, splitRatio: 50 };
const VIEW_ZOOMS = [60, 75, 90, 100, 125, 150, 175, 200] as const;
const ZOOM_ROW_HEIGHTS = [28, 32, 36, 38, 44, 50, 58, 66] as const;
const ZOOM_TILE_METRICS = [
  { minWidth: 190, cardHeight: 52 },
  { minWidth: 215, cardHeight: 58 },
  { minWidth: 235, cardHeight: 62 },
  { minWidth: 255, cardHeight: 68 },
  { minWidth: 290, cardHeight: 76 },
  { minWidth: 325, cardHeight: 84 },
  { minWidth: 365, cardHeight: 94 },
  { minWidth: 410, cardHeight: 106 },
] as const;
const ZOOM_GALLERY_METRICS = [
  { minWidth: 120, cardHeight: 135 },
  { minWidth: 140, cardHeight: 155 },
  { minWidth: 155, cardHeight: 172 },
  { minWidth: 170, cardHeight: 188 },
  { minWidth: 195, cardHeight: 215 },
  { minWidth: 225, cardHeight: 248 },
  { minWidth: 260, cardHeight: 285 },
  { minWidth: 300, cardHeight: 330 },
] as const;
const VIRTUAL_OVERSCAN_ROWS = 14;
const VIRTUAL_OVERSCAN_GRID_ROWS = 4;

type VirtualLayoutMetrics = {
  columns: number;
  stride: number;
  overscan: number;
  totalRows: number;
  visibleRows: number;
};

function computeVirtualLayoutMetrics(
  viewMode: ViewMode,
  zoomLevel: number,
  viewportWidth: number,
  viewportHeight: number,
  totalEntries: number
): VirtualLayoutMetrics {
  const safeHeight = viewportHeight > 0 ? viewportHeight : 640;
  const safeWidth = viewportWidth > 0 ? viewportWidth : 880;
  if (viewMode === "details" || viewMode === "list") {
    const stride = ZOOM_ROW_HEIGHTS[zoomLevel] ?? 38;
    const overscan = VIRTUAL_OVERSCAN_ROWS;
    return {
      columns: 1,
      stride,
      overscan,
      totalRows: totalEntries,
      visibleRows: Math.max(1, Math.ceil(safeHeight / stride)),
    };
  }
  const metric =
    viewMode === "tiles"
      ? (ZOOM_TILE_METRICS[zoomLevel] ?? ZOOM_TILE_METRICS[3])
      : (ZOOM_GALLERY_METRICS[zoomLevel] ?? ZOOM_GALLERY_METRICS[3]);
  const gap = viewMode === "tiles" ? 10 : 12;
  const pad = viewMode === "tiles" ? 12 : 14;
  const availableWidth = Math.max(metric.minWidth, safeWidth - pad * 2);
  const columns = Math.max(1, Math.floor((availableWidth + gap) / (metric.minWidth + gap)));
  const stride = metric.cardHeight + gap;
  return {
    columns,
    stride,
    overscan: VIRTUAL_OVERSCAN_GRID_ROWS,
    totalRows: Math.ceil(totalEntries / columns),
    visibleRows: Math.max(1, Math.ceil(safeHeight / stride)),
  };
}

function computeTargetRowWindow(
  scrollTop: number,
  metrics: VirtualLayoutMetrics
): { startRow: number; endRow: number } {
  const viewportStartRow = Math.max(0, Math.floor(scrollTop / metrics.stride));
  const viewportEndRow = Math.min(metrics.totalRows, viewportStartRow + metrics.visibleRows + 1);
  return {
    startRow: Math.max(0, viewportStartRow - metrics.overscan),
    endRow: Math.min(metrics.totalRows, viewportEndRow + metrics.overscan),
  };
}

const TYPE_SORT_ORDER: Record<TypeFilter, number> = {
  folders: 0,
  applications: 1,
  archives: 2,
  audio: 3,
  documents: 4,
  images: 5,
  other: 6,
  video: 7,
  all: 8,
};

function loadPinnedLocations(): PinnedLocation[] {
  try {
    const raw = localStorage.getItem(PINNED_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is PinnedLocation =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as PinnedLocation).label === "string" &&
        typeof (item as PinnedLocation).path === "string"
    );
  } catch {
    return [];
  }
}

function savePinnedLocations(locations: PinnedLocation[]) {
  try {
    localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(locations));
  } catch {
    // Graceful fallback when localStorage is unavailable
  }
}

function loadRecentLocations(): PinnedLocation[] {
  try {
    const raw = localStorage.getItem(RECENT_LOCATIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is PinnedLocation =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as PinnedLocation).label === "string" &&
          typeof (item as PinnedLocation).path === "string"
      )
      .slice(0, MAX_RECENT_LOCATIONS);
  } catch {
    return [];
  }
}

function saveRecentLocations(locations: PinnedLocation[]) {
  try {
    localStorage.setItem(
      RECENT_LOCATIONS_KEY,
      JSON.stringify(locations.slice(0, MAX_RECENT_LOCATIONS))
    );
  } catch {
    // Graceful fallback when localStorage is unavailable
  }
}

function normalizeFsPath(raw: string): string {
  const normalized = raw.replace(/\//g, "\\").trim();
  if (/^[A-Za-z]:\\?$/.test(normalized)) {
    return `${normalized[0].toUpperCase()}:\\`;
  }
  return normalized.replace(/\\+$/, "").toLowerCase();
}

function parentDirPath(filePath: string): string {
  const cleaned = filePath.replace(/[\\/]+$/, "");
  const lastSep = Math.max(cleaned.lastIndexOf("\\"), cleaned.lastIndexOf("/"));
  if (lastSep <= 0) return "";
  const dir = cleaned.slice(0, lastSep);
  return /^[A-Za-z]:$/.test(dir) ? `${dir}\\` : dir;
}

function driveDisplayTitle(loc: StartLocation): string {
  const letter = loc.label.replace(/:$/, "");
  const vol = loc.volume_name?.trim();
  if (vol) return `${vol} (${letter}:)`;
  switch (loc.drive_type) {
    case "removable":
      return `Removable Drive (${letter}:)`;
    case "network":
      return `Network Drive (${letter}:)`;
    case "cdrom":
      return `Optical Drive (${letter}:)`;
    case "ramdisk":
      return `RAM Disk (${letter}:)`;
    default:
      return `Local Disk (${letter}:)`;
  }
}

function driveTypeLabel(driveType?: string | null): string {
  switch (driveType) {
    case "removable":
      return "USB / Removable";
    case "network":
      return "Network";
    case "cdrom":
      return "Optical";
    case "ramdisk":
      return "RAM Disk";
    default:
      return "Local Disk";
  }
}

function canAcceptInternalDrop(drag: InternalDragState, destination: string): boolean {
  const destNorm = normalizeFsPath(destination);
  if (!destNorm) return false;
  if (drag.sourceFolder && normalizeFsPath(drag.sourceFolder) === destNorm) {
    return false;
  }
  for (const item of drag.items) {
    const itemNorm = normalizeFsPath(item.path);
    if (!itemNorm || destNorm === itemNorm) return false;
    const itemPrefix = itemNorm.endsWith("\\") ? itemNorm : `${itemNorm}\\`;
    if (destNorm.startsWith(itemPrefix)) return false;
  }
  return true;
}

type LayoutSizes = { railWidth: number; inspectorWidth: number; splitRatio: number };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function loadLayoutSizes(): LayoutSizes {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return DEFAULT_LAYOUT_SIZES;
    const parsed = JSON.parse(raw) as Partial<LayoutSizes>;
    return {
      railWidth: typeof parsed.railWidth === "number" ? clamp(parsed.railWidth, 160, 340) : DEFAULT_LAYOUT_SIZES.railWidth,
      inspectorWidth: typeof parsed.inspectorWidth === "number" ? clamp(parsed.inspectorWidth, 220, 480) : DEFAULT_LAYOUT_SIZES.inspectorWidth,
      splitRatio: typeof parsed.splitRatio === "number" ? clamp(parsed.splitRatio, 25, 75) : DEFAULT_LAYOUT_SIZES.splitRatio,
    };
  } catch {
    return DEFAULT_LAYOUT_SIZES;
  }
}

function saveLayoutSizes(sizes: LayoutSizes) {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(sizes));
  } catch {
    // Graceful fallback when localStorage is unavailable
  }
}

function App() {
  const [themeSettings, setThemeSettings] = useState<ThemeSettings>(() => {
    const loaded = loadThemeSettings();
    applyThemeToDom(loaded);
    return loaded;
  });
  const [locale, setLocale] = useState<Locale>(() => {
    const loaded = loadLocale();
    applyLocaleToDom(loaded);
    return loaded;
  });
  const [textScale, setTextScale] = useState<TextScale>(() => {
    const loaded = loadTextScale();
    applyTextScaleToDom(loaded);
    return loaded;
  });
  const t = useMemo(() => getMessages(locale), [locale]);
  const [themeModalOpen, setThemeModalOpen] = useState(false);
  const [customIcons, setCustomIcons] = useState<CustomIconMap>(() => loadCustomIcons());
  const [nativeIconsMode, setNativeIconsMode] = useState<NativeIconsMode>(() => loadNativeIconsMode());
  const [iconPickerTarget, setIconPickerTarget] = useState<Entry | null>(null);
  const [iconRevision, setIconRevision] = useState(0);
  const [quickLookEntry, setQuickLookEntry] = useState<Entry | null>(null);
  const [pendingConvert, setPendingConvert] = useState<Entry[] | null>(null);
  const [storageIntelOpen, setStorageIntelOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandPaletteMode, setCommandPaletteMode] = useState<"commands" | "files">("commands");
  const [operationCenterOpen, setOperationCenterOpen] = useState(false);
  const [dropShelfOpen, setDropShelfOpen] = useState(false);
  const [dropShelf, setDropShelf] = useState<Entry[]>([]);
  const [diffMode, setDiffMode] = useState(false);
  const [syncNav, setSyncNav] = useState(false);
  const [undoStack, setUndoStack] = useState<UndoAction[]>([]);
  const [paneSnapshots, setPaneSnapshots] = useState<{ left: Entry[]; right: Entry[] }>({ left: [], right: [] });
  const [initialWorkspaceStore] = useState(() =>
    loadWorkspaceStore(
      [{ id: 1, label: "Home", leftPath: null, rightPath: null, splitView: false }],
      loadPinnedLocations()
    )
  );
  const [workspaces, setWorkspaces] = useState<VeyraWorkspace[]>(() => initialWorkspaceStore.workspaces);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(() => initialWorkspaceStore.activeId);
  const initialActiveWorkspace =
    initialWorkspaceStore.workspaces.find((w) => w.id === initialWorkspaceStore.activeId) ??
    initialWorkspaceStore.workspaces[0];
  const [workspaceDraftOpen, setWorkspaceDraftOpen] = useState(false);
  const [workspaceDraftName, setWorkspaceDraftName] = useState("");
  const [pinnedLocations, setPinnedLocations] = useState<PinnedLocation[]>(
    () => initialActiveWorkspace?.pinnedLocations ?? loadPinnedLocations()
  );
  const [recentLocations, setRecentLocations] = useState<PinnedLocation[]>(() => loadRecentLocations());
  const [operationJobs, setOperationJobs] = useState<OperationJobRecord[]>([]);
  const [pendingConflict, setPendingConflict] = useState<PendingConflictState | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [startLocations, setStartLocations] = useState<StartLocation[]>([]);
  const [appError, setAppError] = useState<string | null>(null);
  const [tabs, setTabs] = useState<TabState[]>(
    () => initialActiveWorkspace?.tabs ?? [{ id: 1, label: "Home", leftPath: null, rightPath: null, splitView: false }]
  );
  const [activeTabId, setActiveTabId] = useState<number>(() => initialActiveWorkspace?.activeTabId ?? 1);
  const [activePaneId, setActivePaneId] = useState<PaneId>("left");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [layoutSizes, setLayoutSizes] = useState<LayoutSizes>(() => loadLayoutSizes());
  const [resizingTarget, setResizingTarget] = useState<"rail" | "inspector" | "split" | null>(null);
  const layoutSizesRef = useRef(layoutSizes);
  layoutSizesRef.current = layoutSizes;
  const mainRef = useRef<HTMLElement>(null);
  const splitWorkspaceRef = useRef<HTMLDivElement>(null);
  const [recycleBinOpen, setRecycleBinOpen] = useState(false);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [bgMenu, setBgMenu] = useState<BackgroundMenuState | null>(null);
  const [toast, setToast] = useState("");
  const [copyClipboard, setCopyClipboard] = useState<CopyClipboard | null>(null);
  const [clipboardAction, setClipboardAction] = useState<ClipboardAction>("copy");
  const [pendingDelete, setPendingDelete] = useState<Entry[] | null>(null);
  const [pendingNewFolder, setPendingNewFolder] = useState<{ paneId: PaneId; parentPath: string } | null>(null);
  const [pendingRename, setPendingRename] = useState<{ paneId: PaneId; entry: Entry } | null>(null);
  const [pendingBatchRename, setPendingBatchRename] = useState<{ paneId: PaneId; entries: Entry[] } | null>(null);
  const [batchRenameBusy, setBatchRenameBusy] = useState(false);
  const [externalDrag, setExternalDrag] = useState<{ active: boolean; paths: string[] }>({ active: false, paths: [] });
  const [internalDrag, setInternalDrag] = useState<InternalDragState | null>(null);
  const internalDragRef = useRef<InternalDragState | null>(null);
  const [copyBusy, setCopyBusy] = useState(false);
  const [copyCancelling, setCopyCancelling] = useState(false);
  const [copyRecovery, setCopyRecovery] = useState<CopyRecoveryItem[]>([]);
  const [navigationRequests, setNavigationRequests] = useState<{ left: NavigationRequest | null; right: NavigationRequest | null }>({
    left: null,
    right: null,
  });
  const nextTabId = useRef(
    Math.max(1, ...(initialActiveWorkspace?.tabs.map((t) => t.id) ?? [1])) + 1
  );
  const nextNavigationId = useRef(0);
  const nextJobCounter = useRef(1);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0];
  const activePanePath = activePaneId === "left" ? activeTab.leftPath : activeTab.rightPath;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;

  async function refreshStartLocations(announceDiff = false) {
    try {
      const locations = await invoke<StartLocation[]>("start_locations");
      if (!Array.isArray(locations)) return;
      setStartLocations((prev) => {
        if (announceDiff && prev.length > 0) {
          const prevDrives = new Set(prev.filter((l) => l.kind === "drive").map((l) => l.label));
          const nextDrives = new Set(locations.filter((l) => l.kind === "drive").map((l) => l.label));
          const added = [...nextDrives].filter((d) => !prevDrives.has(d));
          const removed = [...prevDrives].filter((d) => !nextDrives.has(d));
          if (added.length > 0) {
            showMessage(`Drive ${added.join(", ")} connected`);
          } else if (removed.length > 0) {
            showMessage(`Drive ${removed.join(", ")} disconnected`);
          }
          if (removed.length > 0) {
            const removedPrefixes = removed.map((d) => `${d.toLowerCase()}\\`);
            const currentTab = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
            if (currentTab) {
              if (currentTab.leftPath && removedPrefixes.some((p) => normalizeFsPath(currentTab.leftPath!).startsWith(p))) {
                requestNavigation("left", THIS_PC_PATH, currentTab.id);
              }
              if (currentTab.rightPath && removedPrefixes.some((p) => normalizeFsPath(currentTab.rightPath!).startsWith(p))) {
                requestNavigation("right", THIS_PC_PATH, currentTab.id);
              }
            }
          }
        }
        return locations;
      });
    } catch (reason) {
      if (!announceDiff) setAppError(readableError(reason));
    }
  }

  useEffect(() => {
    void refreshStartLocations(false);
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void (async () => {
      try {
        const fn = await listen<number>("veyra://drives-changed", () => {
          void refreshStartLocations(true);
        });
        if (disposed) fn();
        else unlisten = fn;
      } catch {
        // Event bridge unavailable in headless test environments
      }
    })();
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    void invoke<CopyRecoveryItem[]>("copy_recovery_items").then((items) => {
      if (!cancelled) setCopyRecovery(items);
    }).catch((reason) => {
      if (!cancelled) showMessage(`Copy recovery status unavailable: ${readableError(reason)}`);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!resizingTarget) return;
    const handleMouseMove = (event: globalThis.MouseEvent) => {
      const isRtl = document.documentElement.dir === "rtl";
      if (resizingTarget === "rail") {
        const nextWidth = isRtl ? window.innerWidth - event.clientX : event.clientX;
        setLayoutSizes((prev) => ({ ...prev, railWidth: clamp(Math.round(nextWidth), 160, 340) }));
      } else if (resizingTarget === "inspector") {
        const nextWidth = isRtl ? event.clientX : window.innerWidth - event.clientX;
        setLayoutSizes((prev) => ({ ...prev, inspectorWidth: clamp(Math.round(nextWidth), 220, 480) }));
      } else if (resizingTarget === "split" && splitWorkspaceRef.current) {
        const rect = splitWorkspaceRef.current.getBoundingClientRect();
        if (rect.width > 0) {
          const offset = isRtl ? rect.right - event.clientX : event.clientX - rect.left;
          const pct = clamp(Math.round((offset / rect.width) * 1000) / 10, 25, 75);
          setLayoutSizes((prev) => ({ ...prev, splitRatio: pct }));
        }
      }
    };
    const handleMouseUp = () => {
      saveLayoutSizes(layoutSizesRef.current);
      setResizingTarget(null);
    };
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [resizingTarget]);

  const activePanePathRef = useRef(activePanePath);
  activePanePathRef.current = activePanePath;
  const activePaneIdRef = useRef(activePaneId);
  activePaneIdRef.current = activePaneId;
  const recycleBinOpenRef = useRef(recycleBinOpen);
  recycleBinOpenRef.current = recycleBinOpen;
  const copyBusyRef = useRef(copyBusy);
  copyBusyRef.current = copyBusy;
  const executeCopyBatchRef = useRef(executeCopyBatch);
  executeCopyBatchRef.current = executeCopyBatch;

  useEffect(() => {
    const currentWindow = getCurrentWindow();
    if (typeof currentWindow.onDragDropEvent !== "function") return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void currentWindow
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter") {
          setExternalDrag({ active: true, paths: payload.paths });
        } else if (payload.type === "over") {
          setExternalDrag((prev) => (prev.active ? prev : { active: true, paths: [] }));
        } else if (payload.type === "leave") {
          setExternalDrag({ active: false, paths: [] });
        } else if (payload.type === "drop") {
          setExternalDrag({ active: false, paths: [] });
          const droppedPaths = payload.paths.filter(Boolean);
          if (droppedPaths.length === 0) return;
          if (recycleBinOpenRef.current) {
            showMessage("Switch to a folder before dropping files into Veyra.");
            return;
          }
          if (copyBusyRef.current) {
            showMessage("Wait for the current file operation to finish before dropping more files.");
            return;
          }
          const destination = activePanePathRef.current;
          if (!destination) {
            showMessage("Open a folder before dropping files into Veyra.");
            return;
          }
          const items = droppedPaths.map((p) => ({ path: p, name: basename(p) }));
          void executeCopyBatchRef.current(items, destination, "refuse", activePaneIdRef.current);
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        // Ignore if native window drag-drop listener is unavailable in browser preview
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  async function syncOsClipboard(): Promise<{ action: ClipboardAction; items: Array<{ path: string; name: string }> } | null> {
    try {
      const osClipboard = await invoke<OsClipboardFiles | null | undefined>("read_os_clipboard_files");
      if (osClipboard && Array.isArray(osClipboard.items) && osClipboard.items.length > 0) {
        const nextAction: ClipboardAction = osClipboard.action === "move" ? "move" : "copy";
        setCopyClipboard({ items: osClipboard.items });
        setClipboardAction(nextAction);
        return { action: nextAction, items: osClipboard.items };
      }
      return null;
    } catch {
      return null;
    }
  }

  useEffect(() => {
    const handleFocus = () => {
      void syncOsClipboard();
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, []);

  const shortcuts = startLocations.filter((location) => location.kind === "shortcut");
  const drives = startLocations.filter((location) => location.kind === "drive");

  const diffAnalysis = useMemo(() => {
    if (!diffMode || !activeTab.splitView || !activeTab.leftPath || !activeTab.rightPath) {
      return null;
    }
    const leftMap = new Map<string, Entry>();
    const rightMap = new Map<string, Entry>();
    for (const item of paneSnapshots.left) leftMap.set(item.name.toLocaleLowerCase(), item);
    for (const item of paneSnapshots.right) rightMap.set(item.name.toLocaleLowerCase(), item);

    const leftStatuses = new Map<string, DiffStatus>();
    const rightStatuses = new Map<string, DiffStatus>();
    const onlyLeft: Entry[] = [];
    const onlyRight: Entry[] = [];
    let modifiedCount = 0;
    let identicalCount = 0;

    for (const item of paneSnapshots.left) {
      const key = item.name.toLocaleLowerCase();
      const other = rightMap.get(key);
      if (!other) {
        leftStatuses.set(item.path, "unique");
        onlyLeft.push(item);
      } else if (item.kind !== other.kind || item.size !== other.size) {
        leftStatuses.set(item.path, "modified");
        modifiedCount += 1;
      } else {
        leftStatuses.set(item.path, "identical");
        identicalCount += 1;
      }
    }
    for (const item of paneSnapshots.right) {
      const key = item.name.toLocaleLowerCase();
      const other = leftMap.get(key);
      if (!other) {
        rightStatuses.set(item.path, "unique");
        onlyRight.push(item);
      } else if (item.kind !== other.kind || item.size !== other.size) {
        rightStatuses.set(item.path, "modified");
      } else {
        rightStatuses.set(item.path, "identical");
      }
    }

    return {
      leftStatuses,
      rightStatuses,
      onlyLeft,
      onlyRight,
      modifiedCount,
      identicalCount,
    };
  }, [activeTab.leftPath, activeTab.rightPath, activeTab.splitView, diffMode, paneSnapshots.left, paneSnapshots.right]);

  function recordOperationJob(
    operation: OperationJobRecord["operation"],
    outcomes: CopyItemOutcome[],
    destination?: string,
    explicitJobId?: string
  ) {
    const hasFailed = outcomes.some((o) => o.status === "failed" || o.status === "needs_review");
    const hasWarning = outcomes.some((o) => o.status === "conflict" || o.status === "skipped");
    const status: OperationJobRecord["status"] = hasFailed
      ? "failed"
      : hasWarning
        ? "warning"
        : "completed";
    const job: OperationJobRecord = {
      id: explicitJobId || `op-${nextJobCounter.current++}`,
      operation,
      timestampMs: Date.now(),
      destination,
      status,
      outcomes,
    };
    setOperationJobs((current) => [job, ...current].slice(0, 40));
  }

  useEffect(() => {
    setWorkspaces((prev) => {
      const updated = prev.map((ws) =>
        ws.id === activeWorkspaceId
          ? { ...ws, tabs, activeTabId, pinnedLocations }
          : ws
      );
      saveWorkspaceStore({ activeId: activeWorkspaceId, workspaces: updated });
      return updated;
    });
  }, [activeWorkspaceId, tabs, activeTabId, pinnedLocations]);

  function switchWorkspace(targetId: string) {
    if (targetId === activeWorkspaceId) return;
    const target = workspaces.find((w) => w.id === targetId);
    if (!target) return;
    const snapshotted = workspaces.map((ws) =>
      ws.id === activeWorkspaceId
        ? { ...ws, tabs, activeTabId, pinnedLocations }
        : ws
    );
    const maxTabId = Math.max(1, ...target.tabs.map((t) => t.id));
    nextTabId.current = Math.max(nextTabId.current, maxTabId + 1);
    setWorkspaces(snapshotted);
    setActiveWorkspaceId(target.id);
    setTabs(target.tabs);
    setActiveTabId(target.activeTabId);
    setActivePaneId("left");
    setPinnedLocations(target.pinnedLocations);
    savePinnedLocations(target.pinnedLocations);
    saveWorkspaceStore({ activeId: target.id, workspaces: snapshotted });
    setRecycleBinOpen(false);
    setSelection(null);
    setMenu(null);
    setBgMenu(null);
    const activeTargetTab = target.tabs.find((t) => t.id === target.activeTabId) ?? target.tabs[0];
    if (activeTargetTab) {
      setNavigationRequests({
        left: {
          id: ++nextNavigationId.current,
          tabId: activeTargetTab.id,
          paneId: "left",
          path: activeTargetTab.leftPath,
        },
        right: activeTargetTab.splitView
          ? {
              id: ++nextNavigationId.current,
              tabId: activeTargetTab.id,
              paneId: "right",
              path: activeTargetTab.rightPath,
            }
          : null,
      });
    }
    showMessage(`Switched to workspace: ${target.name}`);
  }

  function createWorkspace(rawName: string) {
    const trimmed = rawName.trim();
    if (!trimmed) return;
    const snapshotted = workspaces.map((ws) =>
      ws.id === activeWorkspaceId
        ? { ...ws, tabs, activeTabId, pinnedLocations }
        : ws
    );
    const created = createWorkspaceEntry(trimmed, tabs, pinnedLocations, snapshotted.length);
    const nextList = [...snapshotted, created];
    setWorkspaces(nextList);
    setActiveWorkspaceId(created.id);
    saveWorkspaceStore({ activeId: created.id, workspaces: nextList });
    setWorkspaceDraftOpen(false);
    setWorkspaceDraftName("");
    showMessage(`Saved workspace: ${created.name}`);
  }

  function deleteWorkspace(workspaceId: string) {
    if (workspaces.length <= 1) return;
    const remaining = workspaces.filter((w) => w.id !== workspaceId);
    if (workspaceId === activeWorkspaceId) {
      const fallback = remaining[0];
      setWorkspaces(remaining);
      setActiveWorkspaceId(fallback.id);
      setTabs(fallback.tabs);
      setActiveTabId(fallback.activeTabId);
      setActivePaneId("left");
      setPinnedLocations(fallback.pinnedLocations);
      savePinnedLocations(fallback.pinnedLocations);
      saveWorkspaceStore({ activeId: fallback.id, workspaces: remaining });
      setRecycleBinOpen(false);
      setSelection(null);
    } else {
      setWorkspaces(remaining);
      saveWorkspaceStore({ activeId: activeWorkspaceId, workspaces: remaining });
    }
    showMessage("Workspace removed");
  }

  function togglePinLocation(path: string, label = basename(path)) {
    setPinnedLocations((current) => {
      const exists = current.some((item) => item.path === path);
      const next = exists
        ? current.filter((item) => item.path !== path)
        : [...current, { label, path }];
      savePinnedLocations(next);
      showMessage(exists ? `Unpinned ${label}` : `Pinned ${label} to sidebar`);
      return next;
    });
  }

  function addToDropShelf(entriesToAdd: Entry[]) {
    const valid = entriesToAdd.filter((item) => item.kind === "file" || item.kind === "directory");
    if (valid.length === 0) return;
    setDropShelf((current) => {
      const existingPaths = new Set(current.map((item) => item.path));
      const additions = valid.filter((item) => !existingPaths.has(item.path));
      return [...current, ...additions];
    });
    setDropShelfOpen(true);
    showMessage(
      valid.length === 1
        ? `Staged in Drop Shelf: ${valid[0].name}`
        : `Staged ${valid.length} items in Drop Shelf`
    );
  }

  function requestNavigation(paneId: PaneId, path: string | null, tabId = activeTabId) {
    setRecycleBinOpen(false);
    setMenu(null);
    setBgMenu(null);
    setActivePaneId(paneId);
    setNavigationRequests((prev) => ({
      ...prev,
      [paneId]: { id: ++nextNavigationId.current, tabId, paneId, path },
    }));
  }

  function refreshPane(paneId: PaneId, path: string | null, tabId = activeTabId) {
    setNavigationRequests((prev) => ({
      ...prev,
      [paneId]: { id: ++nextNavigationId.current, tabId, paneId, path },
    }));
  }

  function recordPath(tabId: number, paneId: PaneId, path: string | null) {
    setTabs((current) => current.map((tab) => {
      if (tab.id !== tabId) return tab;
      const updated = paneId === "left" ? { ...tab, leftPath: path } : { ...tab, rightPath: path };
      const displayPath = updated.leftPath ?? updated.rightPath;
      const label = displayPath === THIS_PC_PATH ? "This PC" : displayPath ? basename(displayPath) : "Home";
      return { ...updated, label };
    }));
    if (path && path.trim() && path !== THIS_PC_PATH) {
      const normalizedTarget = normalizeFsPath(path);
      setRecentLocations((current) => {
        const entry: PinnedLocation = { label: basename(path), path };
        const filtered = current.filter((item) => normalizeFsPath(item.path) !== normalizedTarget);
        const next = [entry, ...filtered].slice(0, MAX_RECENT_LOCATIONS);
        saveRecentLocations(next);
        return next;
      });
    }
  }

  function addTab(path: string | null = null) {
    const id = nextTabId.current++;
    setTabs((current) => [...current, { id, label: path ? basename(path) : "Home", leftPath: path, rightPath: null, splitView: false }]);
    setActiveTabId(id);
    setActivePaneId("left");
    setSelection(null);
    setMenu(null);
  }

  function toggleSplitView() {
    setTabs((current) => current.map((tab) => tab.id === activeTabId
      ? { ...tab, splitView: !tab.splitView, rightPath: tab.rightPath ?? tab.leftPath }
      : tab));
  }

  function closeTab(id: number) {
    if (tabs.length <= 1) return;
    const index = tabs.findIndex((tab) => tab.id === id);
    const remaining = tabs.filter((tab) => tab.id !== id);
    setTabs(remaining);
    if (activeTabId === id) setActiveTabId(remaining[Math.max(0, index - 1)].id);
    setSelection(null);
    setMenu(null);
  }

  function selectEntries(primary: Entry, paneId: PaneId, entries: Entry[] = [primary]) {
    setActivePaneId(paneId);
    setSelection({ entry: primary, paneId, entries });
    setBgMenu(null);
  }

  function clearSelection(paneId?: PaneId) {
    if (paneId) setActivePaneId(paneId);
    setSelection(null);
    setMenu(null);
    setBgMenu(null);
  }

  function openBackgroundContextMenu(event: MouseEvent, paneId: PaneId, path: string | null) {
    event.preventDefault();
    event.stopPropagation();
    setActivePaneId(paneId);
    setMenu(null);
    setBgMenu({
      x: event.clientX,
      y: event.clientY,
      paneId,
      path,
    });
  }

  async function handleBackgroundMenuAction(action: string) {
    if (!bgMenu) return;
    const { paneId, path } = bgMenu;
    setBgMenu(null);
    setActivePaneId(paneId);
    if (action === "new-folder" && path) {
      setPendingNewFolder({ paneId, parentPath: path });
    } else if (action === "paste" && path) {
      await pasteClipboard(path);
    } else if (action === "refresh") {
      requestNavigation(paneId, path);
    } else if (action === "select-all") {
      const snapshot = paneId === "left" ? paneSnapshots.left : paneSnapshots.right;
      const visible = showHidden ? snapshot : snapshot.filter((item) => !item.hidden);
      if (visible.length > 0) selectEntries(visible[0], paneId, visible);
    } else if (action === "toggle-hidden") {
      setShowHidden((hidden) => !hidden);
    } else if (action === "pin-folder" && path) {
      togglePinLocation(path, basename(path));
    } else if (action === "reveal" && path) {
      await revealInExplorer(path);
    } else if (action === "terminal" && path) {
      await openInTerminal(path);
    } else if (action === "copy-path" && path) {
      try {
        await navigator.clipboard.writeText(path);
        showMessage("Folder path copied");
      } catch {
        showMessage("Could not copy this path");
      }
    }
  }

  function showMessage(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 5000);
  }

  async function openRecycleBin() {
    setSelection(null);
    setMenu(null);
    setRecycleBinOpen(true);
    try {
      await invoke<RecycleBinSummary>("recycle_bin_summary");
    } catch (reason) {
      showMessage(readableError(reason));
    }
  }

  function copySelection(overrideEntry?: Entry) {
    const targetEntries = overrideEntry
      ? [overrideEntry]
      : selection?.entries.length
        ? selection.entries
        : selection?.entry
          ? [selection.entry]
          : [];
    if (targetEntries.length === 0) return;
    const valid = targetEntries.filter((item) => item.kind === "file" || item.kind === "directory");
    if (valid.length === 0) {
      showMessage("Only regular files and folders can be copied.");
      return;
    }
    const items = valid.map((item) => ({ path: item.path, name: item.name }));
    setCopyClipboard({ items });
    setClipboardAction("copy");
    void invoke("write_os_clipboard_files", {
      paths: items.map((item) => item.path),
      action: "copy",
    }).catch(() => {});
    showMessage(
      valid.length === 1
        ? `Ready to copy: ${valid[0].name}`
        : `Ready to copy ${valid.length} items`
    );
  }

  function cutSelection(overrideEntry?: Entry) {
    const targetEntries = overrideEntry
      ? [overrideEntry]
      : selection?.entries.length
        ? selection.entries
        : selection?.entry
          ? [selection.entry]
          : [];
    if (targetEntries.length === 0) return;
    const valid = targetEntries.filter((item) => item.kind === "file" || item.kind === "directory");
    if (valid.length === 0) {
      showMessage("Only regular files and folders can be cut.");
      return;
    }
    const items = valid.map((item) => ({ path: item.path, name: item.name }));
    setCopyClipboard({ items });
    setClipboardAction("move");
    void invoke("write_os_clipboard_files", {
      paths: items.map((item) => item.path),
      action: "move",
    }).catch(() => {});
    showMessage(
      valid.length === 1
        ? `Ready to move: ${valid[0].name}`
        : `Ready to move ${valid.length} items`
    );
  }

  function openNewFolderModal() {
    if (!activeRealPath) {
      showMessage("Open a folder before creating a new folder.");
      return;
    }
    setPendingNewFolder({ paneId: activePaneId, parentPath: activeRealPath });
  }

  function openRenameModal(entry?: Entry, paneId = selection?.paneId ?? activePaneId, entriesOverride?: Entry[]) {
    const targetEntries = entriesOverride ?? (!entry && selection ? selection.entries : entry ? [entry] : []);
    if (targetEntries.length === 0) return;
    const targetPanePath = paneId === "left" ? activeTab.leftPath : activeTab.rightPath;
    if (!targetPanePath || targetPanePath === THIS_PC_PATH) {
      showMessage("Open a folder before renaming items.");
      return;
    }
    if (targetEntries.length > 1) {
      setPendingBatchRename({ paneId, entries: targetEntries });
      return;
    }
    setPendingRename({ paneId, entry: targetEntries[0] });
  }

  async function handleCreateFolder(name: string) {
    if (!pendingNewFolder) return;
    const { paneId, parentPath } = pendingNewFolder;
    try {
      const created = await invoke<Entry>("create_folder", { parent: parentPath, name });
      setPendingNewFolder(null);
      showMessage(`Created folder: ${created.name}`);
      recordOperationJob("CREATE_FOLDER", [
        { sourcePath: parentPath, targetPath: created.path, status: "completed", message: "Folder created." },
      ], parentPath);
      requestNavigation(paneId, parentPath);
      selectEntries(created, paneId, [created]);
    } catch (reason) {
      showMessage(readableError(reason));
    }
  }

  async function handleRenameItem(newName: string) {
    if (!pendingRename) return;
    const { paneId, entry } = pendingRename;
    try {
      const renamed = await invoke<Entry>("rename_item", { source: entry.path, newName });
      setPendingRename(null);
      if (renamed) {
        setUndoStack((stack) =>
          [
            {
              kind: "rename" as const,
              sourcePath: entry.path,
              newPath: renamed.path,
              oldName: entry.name,
              newName: renamed.name,
            },
            ...stack,
          ].slice(0, 20)
        );
      }
      showMessage(`Renamed to: ${renamed.name}`);
      recordOperationJob("RENAME", [
        { sourcePath: entry.path, targetPath: renamed.path, status: "completed", message: `Renamed to ${renamed.name}.` },
      ]);
      const currentPath = paneId === "left" ? activeTab.leftPath : activeTab.rightPath;
      if (currentPath) requestNavigation(paneId, currentPath);
      selectEntries(renamed, paneId, [renamed]);
    } catch (reason) {
      showMessage(readableError(reason));
    }
  }

  async function handleBatchRename(renames: Array<{ source: string; newName: string }>) {
    if (!pendingBatchRename || renames.length === 0 || batchRenameBusy) return;
    const { paneId } = pendingBatchRename;
    const currentPath = paneId === "left" ? activeTab.leftPath : activeTab.rightPath;
    setBatchRenameBusy(true);
    try {
      const outcomes = await invoke<CopyItemOutcome[]>("batch_rename_items", { items: renames });
      setPendingBatchRename(null);
      recordOperationJob("RENAME", outcomes, currentPath ?? undefined);
      const completedCount = outcomes.filter((o) => o.status === "completed").length;
      const failedCount = outcomes.filter((o) => o.status === "failed").length;
      showMessage(
        failedCount > 0
          ? `Renamed ${completedCount} of ${outcomes.length} items (${failedCount} failed)`
          : `Renamed ${completedCount} item${completedCount === 1 ? "" : "s"}`
      );
      if (currentPath && completedCount > 0) {
        requestNavigation(paneId, currentPath);
      }
      setSelection(null);
    } catch (reason) {
      showMessage(readableError(reason));
    } finally {
      setBatchRenameBusy(false);
    }
  }

  function requestDeleteSelection(entries: Entry[]) {
    const valid = entries.filter((item) => item.kind === "file" || item.kind === "directory");
    if (valid.length === 0) {
      showMessage("Only regular files and folders can be moved to the Recycle Bin.");
      return;
    }
    setPendingDelete(valid);
  }

  async function deleteToRecycleBin(entries: Entry[]) {
    setPendingDelete(null);
    if (entries.length === 0) return;
    try {
      if (entries.length === 1) {
        const entry = entries[0];
        await invoke("delete_to_recycle_bin", { path: entry.path });
        showMessage(`Moved to Recycle Bin: ${entry.name}`);
        recordOperationJob("DELETE", [
          { sourcePath: entry.path, targetPath: "Windows Recycle Bin", status: "completed", message: "Moved to Recycle Bin." },
        ]);
      } else {
        const outcomes = await invoke<CopyItemOutcome[]>("delete_items_to_recycle_bin", {
          paths: entries.map((item) => item.path),
        });
        recordOperationJob("DELETE", outcomes, "Windows Recycle Bin");
        const completedCount = outcomes.filter((o) => o.status === "completed").length;
        showMessage(
          completedCount === outcomes.length
            ? `Moved ${completedCount} items to Recycle Bin`
            : `Moved ${completedCount} of ${outcomes.length} items to Recycle Bin`
        );
      }
      const currentPath = activePaneId === "left" ? activeTab.leftPath : activeTab.rightPath;
      if (currentPath) requestNavigation(activePaneId, currentPath);
      setSelection(null);
    } catch (reason) {
      showMessage(readableError(reason));
    }
  }

  async function executeCopyBatch(
    items: Array<{ path: string; name: string }>,
    destination: string,
    conflictPolicy: ConflictPolicy = "refuse",
    targetPaneId: PaneId = activePaneId,
    navigateTarget = true
  ) {
    if (items.length === 0 || copyBusy) return;
    setCopyBusy(true);
    setCopyCancelling(false);
    try {
      const invokeArgs: Record<string, unknown> = {
        sources: items.map((item) => ({ path: item.path })),
        destination,
      };
      if (conflictPolicy !== "refuse") {
        invokeArgs.conflictPolicy = conflictPolicy;
      }
      const summary = await invoke<CopyBatchSummary>("copy_items", invokeArgs);
      recordOperationJob("COPY", summary.outcomes, destination, summary.jobId);

      const conflicts = summary.outcomes.filter((o) => o.status === "conflict");
      const completedCount = summary.outcomes.filter((o) => o.status === "completed").length;
      const totalCount = summary.outcomes.length;

      if (conflicts.length > 0 && conflictPolicy === "refuse") {
        const conflictedPaths = new Set(conflicts.map((c) => c.sourcePath));
        const conflictedSources = items.filter((item) => conflictedPaths.has(item.path));
        setPendingConflict({
          conflictedSources: conflictedSources.length > 0
            ? conflictedSources
            : conflicts.map((c) => ({ path: c.sourcePath, name: basename(c.sourcePath) })),
          destination,
        });
      }

      if (totalCount === 1) {
        const outcome = summary.outcomes[0];
        showMessage(
          outcome?.status === "completed"
            ? `Copied ${items[0].name}`
            : outcome?.message.includes("cancelled")
              ? "Copy cancelled. The source is unchanged; staged data, if any, is preserved for review."
              : `${outcome?.status ?? "Copy failed"}: ${outcome?.message ?? "No result was returned."}`
        );
      } else if (completedCount === totalCount) {
        showMessage(`Copied ${completedCount} items`);
      } else {
        const firstNonCompleted = summary.outcomes.find((o) => o.status !== "completed");
        showMessage(
          `Copied ${completedCount} of ${totalCount} items (${firstNonCompleted?.message ?? "Some items need attention"})`
        );
      }

      if (completedCount > 0 && navigateTarget) {
        requestNavigation(targetPaneId, destination);
      }
      const pending = await invoke<CopyRecoveryItem[]>("copy_recovery_items");
      setCopyRecovery(pending);
    } catch (reason) {
      showMessage(readableError(reason));
      try { setCopyRecovery(await invoke<CopyRecoveryItem[]>("copy_recovery_items")); } catch { /* Keep last known recovery state. */ }
    } finally {
      setCopyBusy(false);
      setCopyCancelling(false);
    }
  }

  async function executeMoveBatch(
    items: Array<{ path: string; name: string }>,
    destination: string,
    targetPaneId: PaneId = activePaneId,
    sourcePaneId?: PaneId,
    sourceFolder?: string | null
  ): Promise<CopyItemOutcome[]> {
    if (items.length === 0 || copyBusy) return [];
    setCopyBusy(true);
    setCopyCancelling(false);
    const outcomes: CopyItemOutcome[] = [];
    try {
      for (const item of items) {
        try {
          const outcome = await invoke<CopyItemOutcome>("move_item", {
            source: item.path,
            destination,
          });
          if (outcome) {
            outcomes.push(outcome);
          } else {
            outcomes.push({
              sourcePath: item.path,
              targetPath: destination,
              status: "completed",
              message: "Moved item.",
            });
          }
        } catch (reason) {
          outcomes.push({
            sourcePath: item.path,
            targetPath: destination,
            status: "failed",
            message: readableError(reason),
          });
        }
      }
      recordOperationJob("MOVE", outcomes, destination);
      const completedMoves = outcomes
        .filter((o) => o.status === "completed")
        .map((o) => {
          const matchedItem = items.find((i) => i.path === o.sourcePath);
          return {
            fromPath: o.sourcePath,
            toPath: o.targetPath,
            originalParent: parentDirPath(o.sourcePath),
            name: matchedItem?.name ?? basename(o.sourcePath),
          };
        })
        .filter((m) => m.originalParent && m.toPath && m.toPath !== destination);
      if (completedMoves.length > 0) {
        setUndoStack((stack) => [{ kind: "move" as const, items: completedMoves }, ...stack].slice(0, 20));
      }
      const completedCount = outcomes.filter((o) => o.status === "completed").length;
      const copiedRemainsCount = outcomes.filter((o) => o.status === "copied_source_remains").length;
      const needsReviewCount = outcomes.filter((o) => o.status === "needs_review").length;
      if (outcomes.length === 1) {
        const outcome = outcomes[0];
        if (outcome?.status === "completed") {
          showMessage(`Moved ${items[0].name}`);
        } else if (outcome?.status === "copied_source_remains") {
          showMessage(`Copied ${items[0].name} (source preserved: ${outcome.message})`);
        } else if (outcome?.status === "cancelled_source_preserved") {
          showMessage("Move cancelled. The source item was preserved.");
        } else if (outcome?.status === "needs_review") {
          showMessage(`Needs review: ${outcome.message}`);
        } else {
          showMessage(`${outcome?.status ?? "Move failed"}: ${outcome?.message ?? "No result was returned."}`);
        }
      } else {
        const firstAttention = outcomes.find((o) => o.status !== "completed");
        showMessage(
          completedCount === outcomes.length
            ? `Moved ${completedCount} items`
            : `Moved ${completedCount} of ${outcomes.length} items (${firstAttention?.message ?? "Review Operation Center"})`
        );
      }
      if (completedCount > 0 || copiedRemainsCount > 0 || needsReviewCount > 0) {
        const targetCurrentPath = targetPaneId === "left" ? activeTab.leftPath : activeTab.rightPath;
        if (!sourcePaneId || (targetCurrentPath && normalizeFsPath(targetCurrentPath) === normalizeFsPath(destination))) {
          requestNavigation(targetPaneId, destination);
        }
        if (
          sourceFolder &&
          sourcePaneId &&
          (sourcePaneId !== targetPaneId || normalizeFsPath(sourceFolder) !== normalizeFsPath(destination))
        ) {
          refreshPane(sourcePaneId, sourceFolder);
        }
        setSelection(null);
      }
      const pending = await invoke<CopyRecoveryItem[]>("copy_recovery_items");
      if (Array.isArray(pending)) setCopyRecovery(pending);
    } catch (reason) {
      showMessage(readableError(reason));
    } finally {
      setCopyBusy(false);
      setCopyCancelling(false);
    }
    return outcomes;
  }

  async function handleInternalDrop(destination: string, targetPaneId: PaneId, copyMode: boolean) {
    const drag = internalDragRef.current ?? internalDrag;
    internalDragRef.current = null;
    setInternalDrag(null);
    if (!drag || !canAcceptInternalDrop(drag, destination) || copyBusy) return;
    if (copyMode) {
      const targetCurrentPath = targetPaneId === "left" ? activeTab.leftPath : activeTab.rightPath;
      const shouldNavigateTarget = Boolean(
        targetCurrentPath && normalizeFsPath(targetCurrentPath) === normalizeFsPath(destination)
      );
      await executeCopyBatch(drag.items, destination, "refuse", targetPaneId, shouldNavigateTarget);
    } else {
      await executeMoveBatch(drag.items, destination, targetPaneId, drag.sourcePaneId, drag.sourceFolder);
    }
  }

  async function revealInExplorer(targetPath: string) {
    try {
      await invoke("reveal_in_explorer", { path: targetPath });
      showMessage("Revealed in Windows Explorer");
    } catch (reason) {
      showMessage(readableError(reason));
    }
  }

  async function openInTerminal(targetPath: string) {
    try {
      await invoke("open_in_terminal", { path: targetPath });
      showMessage("Opened in terminal");
    } catch (reason) {
      showMessage(readableError(reason));
    }
  }

  async function undoLastAction() {
    if (copyBusy || undoStack.length === 0) return;
    const [top, ...rest] = undoStack;
    if (top.kind === "rename") {
      try {
        const reverted = await invoke<Entry>("rename_item", {
          source: top.newPath,
          newName: top.oldName,
        });
        setUndoStack(rest);
        recordOperationJob("RENAME", [
          {
            sourcePath: top.newPath,
            targetPath: reverted?.path ?? top.sourcePath,
            status: "completed",
            message: `Undid rename back to ${top.oldName}.`,
          },
        ]);
        showMessage(`Undid rename: ${top.oldName}`);
        if (activeRealPath) refreshPane(activePaneId, activeRealPath);
      } catch (reason) {
        showMessage(readableError(reason));
      }
      return;
    }

    setUndoStack(rest);
    setCopyBusy(true);
    try {
      const outcomes: CopyItemOutcome[] = [];
      for (const moved of top.items) {
        try {
          const outcome = await invoke<CopyItemOutcome>("move_item", {
            source: moved.toPath,
            destination: moved.originalParent,
          });
          outcomes.push(
            outcome ?? {
              sourcePath: moved.toPath,
              targetPath: moved.fromPath,
              status: "completed",
              message: "Moved back.",
            }
          );
        } catch (reason) {
          outcomes.push({
            sourcePath: moved.toPath,
            targetPath: moved.originalParent,
            status: "failed",
            message: readableError(reason),
          });
        }
      }
      recordOperationJob("MOVE", outcomes, "Original locations");
      const okCount = outcomes.filter((o) => o.status === "completed").length;
      showMessage(
        okCount === top.items.length
          ? `Undid move (${okCount} item${okCount === 1 ? "" : "s"})`
          : `Restored ${okCount} of ${top.items.length} moved items`
      );
      if (activeTab.leftPath && activeTab.leftPath !== THIS_PC_PATH) {
        refreshPane("left", activeTab.leftPath);
      }
      if (activeTab.splitView && activeTab.rightPath && activeTab.rightPath !== THIS_PC_PATH) {
        refreshPane("right", activeTab.rightPath);
      }
    } finally {
      setCopyBusy(false);
    }
  }

  function handleSyncedDirectoryEnter(sourcePane: PaneId, folderName: string) {
    if (!syncNav || !activeTab.splitView) return;
    const otherPane: PaneId = sourcePane === "left" ? "right" : "left";
    const otherEntries = paneSnapshots[otherPane];
    const normalized = folderName.toLocaleLowerCase();
    const match = otherEntries.find(
      (item) => item.kind === "directory" && item.name.toLocaleLowerCase() === normalized
    );
    if (match) {
      refreshPane(otherPane, match.path);
    }
  }

  async function handleSyncedParentNav(sourcePane: PaneId) {
    if (!syncNav || !activeTab.splitView) return;
    const otherPane: PaneId = sourcePane === "left" ? "right" : "left";
    const otherPath = otherPane === "left" ? activeTab.leftPath : activeTab.rightPath;
    if (!otherPath || otherPath === THIS_PC_PATH) return;
    try {
      const segments = await invoke<Breadcrumb[]>("path_ancestors", { path: otherPath });
      if (Array.isArray(segments) && segments.length >= 2) {
        refreshPane(otherPane, segments[segments.length - 2].path);
      }
    } catch {
      // Ignore sync parent error when opposite pane is at root
    }
  }

  async function pasteClipboard(destination = activeRealPath) {
    if (copyBusy) return;
    if (!destination) {
      showMessage("Open a folder before pasting.");
      return;
    }
    const osClipboard = await syncOsClipboard();
    const effectiveItems = osClipboard?.items ?? copyClipboard?.items ?? [];
    const effectiveAction = osClipboard?.action ?? clipboardAction;
    if (effectiveItems.length === 0) return;

    if (effectiveAction === "move") {
      const outcomes = await executeMoveBatch(effectiveItems, destination, activePaneId);
      const completedCount = outcomes.filter((o) => o.status === "completed").length;
      if (completedCount === outcomes.length && outcomes.length > 0) {
        setCopyClipboard(null);
      } else if (completedCount > 0) {
        const completedSources = new Set(outcomes.filter((o) => o.status === "completed").map((o) => o.sourcePath));
        setCopyClipboard({ items: effectiveItems.filter((i) => !completedSources.has(i.path)) });
      }
      return;
    }

    await executeCopyBatch(effectiveItems, destination, "refuse", activePaneId);
  }

  async function requestCopyCancellation() {
    if (!copyBusy || copyCancelling) return;
    try {
      const accepted = await invoke<boolean>("cancel_copy");
      if (accepted) {
        setCopyCancelling(true);
        showMessage("Cancellation requested. Veyra will stop at a safe checkpoint.");
      } else {
        showMessage("Finalization has started; this copy will finish without replacing existing data.");
      }
    } catch (reason) {
      showMessage(readableError(reason));
    }
  }

  async function openEntry(entry: Entry) {
    if (entry.kind === "directory") {
      requestNavigation(selection?.entry.path === entry.path ? selection.paneId : activePaneId, entry.path);
      return;
    }
    try {
      await openPath(entry.path);
    } catch (reason) {
      showMessage(readableError(reason));
    }
  }

  function openContextMenu(event: MouseEvent, entry: Entry, paneId: PaneId) {
    event.preventDefault();
    event.stopPropagation();
    openContextMenuAt(event.clientX, event.clientY, entry, paneId);
  }

  function openContextMenuAt(x: number, y: number, entry: Entry, paneId: PaneId) {
    const currentEntries =
      selection?.paneId === paneId && selection.entries.some((item) => item.path === entry.path)
        ? selection.entries
        : [entry];
    selectEntries(entry, paneId, currentEntries);
    setMenu({
      x,
      y,
      selection: { entry, paneId, entries: currentEntries },
    });
  }

  async function handleMenuAction(action: string) {
    if (!menu) return;
    const { entry, paneId, entries } = menu.selection;
    setMenu(null);
    if (action === "copy") {
      selectEntries(entry, paneId, entries);
      copySelection(entries.length === 1 ? entry : undefined);
    } else if (action === "stage-shelf") {
      addToDropShelf(entries);
    } else if (action === "pin-folder" && entry.kind === "directory") {
      togglePinLocation(entry.path, entry.name);
    } else if (action === "rename") {
      openRenameModal(entries.length === 1 ? entry : undefined, paneId, entries);
    } else if (action === "delete") {
      requestDeleteSelection(entries);
    } else if (action === "paste") {
      await pasteClipboard(entry.kind === "directory" ? entry.path : undefined);
    } else if (action === "open") {
      if (entry.kind === "directory") requestNavigation(paneId, entry.path);
      else await openEntry(entry);
    } else if (action === "quicklook") {
      selectEntries(entry, paneId, entries);
      setQuickLookEntry(entry);
    } else if (action === "convert") {
      setPendingConvert(entries);
    } else if (action === "change-icon") {
      selectEntries(entry, paneId, entries);
      setIconPickerTarget(entry);
    } else if (action === "preview" || action === "properties") {
      selectEntries(entry, paneId, entries);
      setInspectorOpen(true);
    } else if (action === "new-tab" && entry.kind === "directory") {
      addTab(entry.path);
    } else if (action === "other-pane" && entry.kind === "directory") {
      setTabs((current) => current.map((tab) => tab.id === activeTabId ? { ...tab, splitView: true } : tab));
      requestNavigation(paneId === "left" ? "right" : "left", entry.path);
    } else if (action === "parent") {
      try {
        const ancestors = await invoke<Breadcrumb[]>("path_ancestors", { path: entry.path });
        if (ancestors.length > 1) requestNavigation(paneId, ancestors[ancestors.length - 2].path);
      } catch (reason) {
        showMessage(readableError(reason));
      }
    } else if (action === "reveal") {
      await revealInExplorer(entry.path);
    } else if (action === "terminal") {
      await openInTerminal(entry.path);
    } else if (action === "copy-path") {
      try {
        await navigator.clipboard.writeText(entry.path);
        showMessage("Path copied");
      } catch {
        showMessage("Could not copy this path");
      }
    }
  }

  const handleUpdateTheme = (newSettings: ThemeSettings) => {
    setThemeSettings(newSettings);
    applyThemeToDom(newSettings);
    saveThemeSettings(newSettings);
  };

  const toggleColorMode = () => {
    const nextMode = themeSettings.colorMode === "dark" ? "light" : "dark";
    handleUpdateTheme({ ...themeSettings, colorMode: nextMode });
  };

  const handleResetTheme = () => {
    setThemeSettings(DEFAULT_THEME_SETTINGS);
    applyThemeToDom(DEFAULT_THEME_SETTINGS);
    saveThemeSettings(DEFAULT_THEME_SETTINGS);
  };

  const handleChangeLocale = (nextLocale: Locale) => {
    setLocale(nextLocale);
    applyLocaleToDom(nextLocale);
    saveLocale(nextLocale);
  };

  const handleChangeTextScale = (nextScale: TextScale) => {
    setTextScale(nextScale);
    applyTextScaleToDom(nextScale);
    saveTextScale(nextScale);
  };

  function handleConvertedBatch(destinationDir: string, summary: ConvertBatchSummary) {
    setPendingConvert(null);
    recordOperationJob(
      "CONVERT",
      summary.outcomes.map((o) => ({
        sourcePath: o.sourcePath,
        targetPath: o.targetPath,
        status: o.status,
        message: o.message,
      })),
      destinationDir
    );
    if (summary.failedOrSkippedCount === 0) {
      showMessage(`Converted ${summary.completedCount} item${summary.completedCount === 1 ? "" : "s"} to .${summary.targetFormat.toUpperCase()}`);
    } else {
      showMessage(`Converted ${summary.completedCount} item${summary.completedCount === 1 ? "" : "s"} (${summary.failedOrSkippedCount} skipped or conflicted)`);
    }
    if (activePanePath) {
      requestNavigation(activePaneId, activePanePath);
    }
  }

  async function handleStorageRecycleDelete(paths: string[]) {
    if (paths.length === 0) return;
    const outcomes = await invoke<CopyItemOutcome[]>("delete_items_to_recycle_bin", { paths });
    recordOperationJob("DELETE", outcomes, "Windows Recycle Bin");
    const completedCount = outcomes.filter((o) => o.status === "completed").length;
    showMessage(
      completedCount === outcomes.length
        ? `Moved ${completedCount} item${completedCount === 1 ? "" : "s"} to Recycle Bin`
        : `Moved ${completedCount} of ${outcomes.length} items to Recycle Bin`
    );
    if (activePanePath) {
      requestNavigation(activePaneId, activePanePath);
    }
  }

  function handleArchiveExtracted(destination: string, summary: ArchiveExtractSummary) {
    recordOperationJob(
      "EXTRACT",
      summary.outcomes.map((o) => ({
        sourcePath: o.entryPath,
        targetPath: o.targetPath,
        status: o.status,
        message: o.message,
      })),
      destination
    );
    if (summary.skippedOrFailedCount === 0) {
      showMessage(`Extracted ${summary.extractedCount} item${summary.extractedCount === 1 ? "" : "s"} to ${basename(destination)}`);
    } else {
      showMessage(`Extracted ${summary.extractedCount} item${summary.extractedCount === 1 ? "" : "s"} (${summary.skippedOrFailedCount} skipped or conflicted)`);
    }
    if (activePanePath) {
      requestNavigation(activePaneId, activePanePath);
    }
  }

  function handleRootKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      if (storageIntelOpen) {
        event.preventDefault();
        setStorageIntelOpen(false);
        return;
      }
      if (pendingConvert) {
        event.preventDefault();
        setPendingConvert(null);
        return;
      }
      if (quickLookEntry) {
        event.preventDefault();
        setQuickLookEntry(null);
        return;
      }
      if (commandPaletteOpen) {
        event.preventDefault();
        setCommandPaletteOpen(false);
        return;
      }
      if (pendingConflict) {
        event.preventDefault();
        setPendingConflict(null);
        return;
      }
      if (operationCenterOpen) {
        event.preventDefault();
        setOperationCenterOpen(false);
        return;
      }
      if (dropShelfOpen) {
        event.preventDefault();
        setDropShelfOpen(false);
        return;
      }
      if (pendingNewFolder) {
        event.preventDefault();
        setPendingNewFolder(null);
        return;
      }
      if (pendingBatchRename) {
        event.preventDefault();
        setPendingBatchRename(null);
        return;
      }
      if (pendingRename) {
        event.preventDefault();
        setPendingRename(null);
        return;
      }
      if (themeModalOpen) {
        event.preventDefault();
        setThemeModalOpen(false);
        return;
      }
      setMenu(null);
      setBgMenu(null);
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      setCommandPaletteMode("files");
      setCommandPaletteOpen(true);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && (event.key.toLowerCase() === "k" || event.key.toLowerCase() === "p")) {
      event.preventDefault();
      setCommandPaletteMode("commands");
      setCommandPaletteOpen((open) => !open);
      return;
    }
    const target = event.target as HTMLElement;
    const isEditable = target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
    if (!isEditable && event.key === "F2" && selection) {
      event.preventDefault();
      openRenameModal(undefined, selection.paneId, selection.entries);
      return;
    }
    if (
      !isEditable &&
      event.key === " " &&
      !commandPaletteOpen &&
      !operationCenterOpen &&
      !dropShelfOpen &&
      !pendingConflict &&
      !pendingNewFolder &&
      !pendingBatchRename &&
      !pendingRename &&
      !pendingConvert &&
      !storageIntelOpen &&
      !themeModalOpen
    ) {
      if (quickLookEntry) {
        event.preventDefault();
        setQuickLookEntry(null);
        return;
      }
      if (selection?.entry && isPreviewable(selection.entry)) {
        event.preventDefault();
        setQuickLookEntry(selection.entry);
        return;
      }
    }
    if (!isEditable && (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "n") {
      event.preventDefault();
      openNewFolderModal();
      return;
    }
    if (!isEditable && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "h") {
      event.preventDefault();
      setShowHidden((hidden) => !hidden);
      return;
    }
    if (!isEditable && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c" && !event.shiftKey) {
      event.preventDefault();
      copySelection();
    }
    if (!isEditable && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "x" && !event.shiftKey) {
      event.preventDefault();
      cutSelection();
    }
    if (!isEditable && event.key === "Delete" && selection) {
      event.preventDefault();
      requestDeleteSelection(selection.entries);
    }
    if (!isEditable && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v" && !event.shiftKey) {
      event.preventDefault();
      void pasteClipboard();
    }
    if (
      !isEditable &&
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === "z" &&
      !commandPaletteOpen &&
      !pendingRename &&
      !pendingBatchRename &&
      !pendingNewFolder &&
      !pendingConvert &&
      !pendingDelete
    ) {
      event.preventDefault();
      void undoLastAction();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "t") {
      event.preventDefault();
      addTab();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "w") {
      event.preventDefault();
      closeTab(activeTabId);
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      toggleSplitView();
    }
  }

  const clipboardSummary = copyClipboard
    ? copyClipboard.items.length === 1
      ? copyClipboard.items[0].name
      : `${copyClipboard.items.length} items`
    : "";

  const totalOperationAlerts = operationJobs.length + copyRecovery.length;
  const backdropActive = hasActiveBackdrop(themeSettings);
  const isLightMode = themeSettings.colorMode === "light";
  const selectedCount = selection?.entries.length ?? 0;
  const activeRealPath = activePanePath && activePanePath !== THIS_PC_PATH ? activePanePath : null;
  const inspectorVisible = inspectorOpen && !recycleBinOpen && !appError && startLocations.length > 0;

  const anyModalOpen = Boolean(
    commandPaletteOpen ||
      pendingRename ||
      pendingBatchRename ||
      pendingNewFolder ||
      pendingConvert ||
      storageIntelOpen ||
      quickLookEntry ||
      themeModalOpen ||
      operationCenterOpen ||
      dropShelfOpen ||
      pendingDelete ||
      pendingConflict
  );

  useEffect(() => {
    if (!anyModalOpen && (!document.activeElement || document.activeElement === document.body)) {
      mainRef.current?.focus({ preventScroll: true });
    }
  }, [anyModalOpen]);

  return (
    <main ref={mainRef} tabIndex={-1} className={`app-shell ${backdropActive ? "has-backdrop" : ""} ${resizingTarget ? "is-resizing" : ""}`} onContextMenu={(event) => event.preventDefault()} onKeyDown={handleRootKeyDown}>
      {backdropActive && (
        <>
          <div className="app-backdrop" style={getBackdropStyle(themeSettings)} aria-hidden="true" />
          <div className="app-backdrop-scrim" style={{ opacity: themeSettings.backgroundDim }} aria-hidden="true" />
        </>
      )}
      <header className="topbar" data-tauri-drag-region="deep" onDoubleClick={(event) => {
        if (!(event.target as HTMLElement).closest("button, [data-tauri-drag-region='false']")) void getCurrentWindow().toggleMaximize();
      }}>
        <div className="brand" data-tauri-drag-region="deep">
          <img className="brand-logo" src={veyraLogo} alt="" aria-hidden="true" draggable={false} data-tauri-drag-region="deep" />
          <span data-tauri-drag-region="deep">Veyra</span>
        </div>

        <button
          type="button"
          className={`topbar-command-trigger ${commandPaletteOpen ? "active" : ""}`}
          data-tauri-drag-region="false"
          aria-pressed={commandPaletteOpen}
          title="Command Palette (Ctrl+K) · Global Search (Ctrl+Shift+F)"
          onClick={() => {
            setCommandPaletteMode("commands");
            setCommandPaletteOpen((open) => !open);
          }}
        >
          <span className="topbar-command-icon" aria-hidden="true"><UiIcon name="command" /></span>
          <span className="topbar-command-text">{t.searchCommandsPlaceholder}</span>
          <kbd>Ctrl+K</kbd>
        </button>

        <div className="topbar-right" data-tauri-drag-region="false">
          <div className="topbar-utilities">
            <button
              type="button"
              className="theme-mode-toggle"
              aria-label={isLightMode ? "Switch to dark mode" : "Switch to light mode"}
              title={isLightMode ? "Switch to dark mode" : "Switch to light mode"}
              onClick={toggleColorMode}
            >
              <span className="theme-mode-icon" aria-hidden="true"><UiIcon name={isLightMode ? "moon" : "sun"} /></span>
              <span>{isLightMode ? t.darkMode : t.lightMode}</span>
            </button>
            <button
              type="button"
              className={`chrome-icon-btn ${themeModalOpen ? "active" : ""}`}
              disabled={recycleBinOpen}
              aria-label="Theme"
              aria-pressed={themeModalOpen}
              title="Theme & Glassmorphism settings"
              onClick={() => setThemeModalOpen((open) => !open)}
            >
              <UiIcon name="palette" />
            </button>
            <button
              type="button"
              className={`chrome-icon-btn ${operationCenterOpen || totalOperationAlerts > 0 ? "active" : ""}`}
              aria-label={totalOperationAlerts > 0 ? `Operations (${totalOperationAlerts})` : "Operations"}
              aria-pressed={operationCenterOpen}
              title="Operation Center & Recovery Queue"
              onClick={() => setOperationCenterOpen((open) => !open)}
            >
              <UiIcon name="operations" />
              {totalOperationAlerts > 0 && <span className="chrome-badge">{totalOperationAlerts}</span>}
            </button>
            <button
              type="button"
              className={`chrome-icon-btn ${dropShelfOpen || dropShelf.length > 0 ? "active" : ""}`}
              aria-label={dropShelf.length > 0 ? `Drop Shelf (${dropShelf.length})` : "Drop Shelf"}
              aria-pressed={dropShelfOpen}
              title="Drop Shelf staging basket"
              onClick={() => setDropShelfOpen((open) => !open)}
            >
              <UiIcon name="shelf" />
              {dropShelf.length > 0 && <span className="chrome-badge">{dropShelf.length}</span>}
            </button>
          </div>
          <div className="window-controls" aria-label="Window controls">
            <button type="button" className="window-control" aria-label="Minimize window" title="Minimize" onClick={() => void getCurrentWindow().minimize()}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" /></svg></button>
            <button type="button" className="window-control" aria-label="Maximize or restore window" title="Maximize or restore" onClick={() => void getCurrentWindow().toggleMaximize()}><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" /></svg></button>
            <button type="button" className="window-control close" aria-label="Close window" title="Close" onClick={() => void getCurrentWindow().close()}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" /></svg></button>
          </div>
        </div>
      </header>

      <div
        className={`workspace ${railCollapsed ? "rail-collapsed" : ""} ${inspectorVisible ? "has-inspector" : "no-inspector"} ${resizingTarget ? "is-resizing" : ""}`}
        style={{
          "--rail-width": `${layoutSizes.railWidth}px`,
          "--inspector-width": `${layoutSizes.inspectorWidth}px`,
        } as CSSProperties}
      >
        <aside className="rail" aria-label="Locations">
          <div className="rail-heading"><div className="rail-label">{t.places}</div><button className="rail-collapse" type="button" aria-label={railCollapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!railCollapsed} title={railCollapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => setRailCollapsed((collapsed) => !collapsed)}><svg className={`collapse-chevron ${railCollapsed ? "collapsed" : ""}`} viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5-7 7 7 7" /></svg></button></div>
          <button className={`place ${!recycleBinOpen && activePanePath === null ? "active" : ""}`} type="button" aria-label={t.home} title={t.home} onClick={() => requestNavigation(activePaneId, null)}><span className="place-icon"><LocationIcon type="home" /></span><span>{t.home}</span></button>
          <button className={`place ${!recycleBinOpen && activePanePath === THIS_PC_PATH ? "active" : ""}`} type="button" aria-label={t.thisPc} title={t.thisPc} onClick={() => requestNavigation(activePaneId, THIS_PC_PATH)}><span className="place-icon"><LocationIcon type="this-pc" /></span><span>{t.thisPc}</span></button>
          <button className={`place recycle-bin-place ${recycleBinOpen ? "active" : ""}`} type="button" aria-label={t.recycleBin} title={t.recycleBin} onClick={() => void openRecycleBin()}><span className="place-icon"><LocationIcon type="recycle-bin" /></span><span>{t.recycleBin}</span></button>
          <div className="workspace-rail-header">
            <div className="rail-section-label">{t.workspaces}</div>
            <button
              type="button"
              className="workspace-add-btn"
              aria-label="New workspace"
              title="Save current tabs & pins as workspace"
              onClick={() => {
                setWorkspaceDraftOpen((open) => !open);
                setWorkspaceDraftName("");
              }}
            >
              +
            </button>
          </div>
          {workspaceDraftOpen && (
            <form
              className="workspace-draft-form"
              onSubmit={(event) => {
                event.preventDefault();
                createWorkspace(workspaceDraftName);
              }}
            >
              <input
                type="text"
                aria-label="Workspace name"
                placeholder="Workspace name…"
                value={workspaceDraftName}
                autoFocus
                onChange={(event) => setWorkspaceDraftName(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setWorkspaceDraftOpen(false);
                    setWorkspaceDraftName("");
                  }
                }}
              />
              <button type="submit" disabled={!workspaceDraftName.trim()}>Save</button>
            </form>
          )}
          {workspaces.map((ws) => (
            <div className="pinned-place-wrap workspace-item-wrap" key={ws.id}>
              <button
                type="button"
                className={`place workspace-place ${ws.id === activeWorkspaceId ? "active" : ""}`}
                aria-label={`Workspace ${ws.name}`}
                aria-current={ws.id === activeWorkspaceId ? "true" : undefined}
                title={`${ws.name} (${ws.tabs.length} tab${ws.tabs.length === 1 ? "" : "s"})`}
                onClick={() => switchWorkspace(ws.id)}
              >
                <span className="place-icon workspace-dot-wrap" aria-hidden="true">
                  <span className="workspace-dot" style={{ backgroundColor: ws.color }} />
                </span>
                <span>{ws.name}</span>
              </button>
              {workspaces.length > 1 && (
                <button
                  className="unpin-btn"
                  type="button"
                  aria-label={`Delete workspace ${ws.name}`}
                  title="Delete workspace"
                  onClick={() => deleteWorkspace(ws.id)}
                >
                  ×
                </button>
              )}
            </div>
          ))}
          {pinnedLocations.length > 0 && (
            <>
              <div className="rail-section-label">{t.pinned}</div>
              {pinnedLocations.map((pinned) => (
                <div className="pinned-place-wrap" key={pinned.path}>
                  <button className={`place pinned-place ${!recycleBinOpen && activePanePath === pinned.path ? "active" : ""}`} type="button" aria-label={`Pinned ${pinned.label}`} title={pinned.path} onClick={() => requestNavigation(activePaneId, pinned.path)}>
                    <span className="place-icon"><LocationIcon type="folder" /></span>
                    <span>{pinned.label}</span>
                  </button>
                  <button className="unpin-btn" type="button" aria-label={`Unpin ${pinned.label}`} title="Unpin from sidebar" onClick={() => togglePinLocation(pinned.path, pinned.label)}>×</button>
                </div>
              ))}
            </>
          )}
          {recentLocations.length > 0 && (
            <>
              <div className="workspace-rail-header">
                <div className="rail-section-label">{t.recent}</div>
                <button
                  type="button"
                  className="rail-clear-btn"
                  aria-label="Clear recent locations"
                  title="Clear recent history"
                  onClick={() => {
                    setRecentLocations([]);
                    saveRecentLocations([]);
                  }}
                >
                  {t.clear}
                </button>
              </div>
              {recentLocations.map((recent) => (
                <button
                  className={`place recent-place ${!recycleBinOpen && activePanePath === recent.path ? "active" : ""}`}
                  type="button"
                  key={recent.path}
                  aria-label={`Recent ${recent.label}`}
                  title={recent.path}
                  onClick={() => requestNavigation(activePaneId, recent.path)}
                >
                  <span className="place-icon"><LocationIcon type="folder" /></span>
                  <span>{recent.label}</span>
                </button>
              ))}
            </>
          )}
          <div className="rail-section-label">{t.foldersSection}</div>
          {shortcuts.map((location) => <button className={`place ${!recycleBinOpen && activePanePath === location.path ? "active" : ""}`} type="button" key={location.path} aria-label={location.label} title={location.path} onClick={() => requestNavigation(activePaneId, location.path)}><span className="place-icon"><LocationIcon type={locationVisualType(location.label)} /></span><span>{location.label}</span></button>)}
          <div className="rail-section-label drive-label">{t.drivesSection}</div>
          {drives.map((location) => {
            const hasSpace = typeof location.total_bytes === "number" && location.total_bytes > 0 && typeof location.free_bytes === "number";
            const usedPercent = hasSpace ? Math.min(100, Math.max(0, Math.round(((location.total_bytes! - location.free_bytes!) / location.total_bytes!) * 100))) : null;
            const spaceTitle = hasSpace ? `${location.path} (${formatBytes(location.free_bytes!)} free of ${formatBytes(location.total_bytes!)})` : location.path;
            return (
              <button className={`place drive-place ${!recycleBinOpen && activePanePath === location.path ? "active" : ""}`} type="button" key={location.path} aria-label={location.label} title={spaceTitle} onClick={() => requestNavigation(activePaneId, location.path)}>
                <span className="place-icon"><LocationIcon type="drive" /></span>
                <span className="drive-place-copy">
                  <span className="drive-place-header">
                    <span>{location.label}</span>
                    {hasSpace && <small className="drive-free-label">{formatBytes(location.free_bytes!)} free</small>}
                  </span>
                  {usedPercent !== null && (
                    <span className="drive-meter" aria-hidden="true">
                      <span className="drive-meter-fill" style={{ width: `${usedPercent}%` }} />
                    </span>
                  )}
                </span>
              </button>
            );
          })}
          <div className="rail-rule" />
          <div className="rail-foot">{t.localOnlyHtml[0]}<br />{t.localOnlyHtml[1]}</div>
          {!railCollapsed && (
            <div
              className="resize-handle resize-handle-rail"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize sidebar"
              title="Drag to resize · Double-click to reset"
              onMouseDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                setResizingTarget("rail");
              }}
              onDoubleClick={() => {
                const next = { ...layoutSizesRef.current, railWidth: DEFAULT_LAYOUT_SIZES.railWidth };
                setLayoutSizes(next);
                saveLayoutSizes(next);
              }}
            />
          )}
        </aside>

        <div className="workspace-main">
          <nav className="tabbar" aria-label="Workspace tabs">
            <div className="tabs">
              {tabs.map((tab, index) => <div className={`tab ${tab.id === activeTabId ? "active" : ""}`} key={tab.id}>
                <button className="tab-select" type="button" aria-current={tab.id === activeTabId ? "page" : undefined} onClick={() => { setActiveTabId(tab.id); setSelection(null); setActivePaneId("left"); setMenu(null); setBgMenu(null); }}><span className="tab-index">{String(index + 1).padStart(2, "0")}</span><span className="tab-label">{tab.label}</span></button>
                {tabs.length > 1 && <button className="tab-close" type="button" aria-label={`Close ${tab.label} tab`} onClick={() => closeTab(tab.id)}><UiIcon name="close" /></button>}
              </div>)}
              <button className="new-tab" type="button" aria-label="New tab" title="New tab (Ctrl+T)" onClick={() => addTab()}><UiIcon name="plus" /></button>
            </div>
            <div className="tabbar-actions">
              <button className={`inspector-toggle ${activeTab.splitView ? "active" : ""}`} type="button" disabled={recycleBinOpen} onClick={toggleSplitView} aria-pressed={activeTab.splitView} title="Toggle split pane (Ctrl+Shift+S)"><UiIcon name="split" /> <span>{t.split}</span></button>
              {activeTab.splitView && (
                <>
                  <button className={`inspector-toggle ${syncNav ? "active" : ""}`} type="button" disabled={recycleBinOpen} onClick={() => setSyncNav((enabled) => !enabled)} aria-pressed={syncNav} title="Synchronized dual-pane navigation">
                    <UiIcon name="sync" /> <span>{t.sync}</span>
                  </button>
                  <button className={`inspector-toggle ${diffMode ? "active" : ""}`} type="button" disabled={recycleBinOpen} onClick={() => setDiffMode((enabled) => !enabled)} aria-pressed={diffMode} title="Compare Left and Right panes">
                    <UiIcon name="diff" /> <span>{t.diff}</span>
                  </button>
                </>
              )}
              <button className={`inspector-toggle ${inspectorOpen ? "active" : ""}`} type="button" disabled={recycleBinOpen} onClick={() => setInspectorOpen((open) => !open)} aria-pressed={inspectorOpen} title="Toggle preview inspector"><UiIcon name="preview" /> <span>{t.preview}</span></button>
            </div>
          </nav>

          <section className={`content-shell ${inspectorOpen ? "with-inspector" : "without-inspector"}`} aria-label="Workspace">
            <div className="workspace-sheet">
              {externalDrag.active && (
                <div className="external-drop-overlay" role="status" aria-live="polite">
                  <div className="external-drop-card">
                    <span className="eyebrow">OS DRAG & DROP · SAFE COPY</span>
                    <strong>
                      {activePanePath && !recycleBinOpen
                        ? `Drop ${externalDrag.paths.length > 0 ? `${externalDrag.paths.length} item${externalDrag.paths.length === 1 ? "" : "s"} ` : ""}to copy into ${basename(activePanePath)}`
                        : "Open a destination folder to accept dropped files"}
                    </strong>
                    <span>Verified BLAKE3 copy · Existing files will never be silently overwritten</span>
                  </div>
                </div>
              )}
              {copyRecovery.length > 0 && <section className="copy-recovery-banner" role="status"><strong>File operations need review</strong><span>{copyRecovery.length} operation record{copyRecovery.length === 1 ? " has" : "s have"} no durable terminal outcome. Check the source and destination; Veyra will not repeat an operation automatically.</span><details><summary>Review paths</summary><ul>{copyRecovery.map((item) => <li key={`${item.jobId}-${item.itemId}`}><span>{item.operation.toUpperCase()} · {item.lastState}</span><code>{item.stagingPath || item.targetPath || item.sourcePath}</code></li>)}</ul></details></section>}

              {!appError && startLocations.length > 0 && !recycleBinOpen && (
                <div className="workspace-action-bar" role="toolbar" aria-label="File operations">
                  <div className="action-bar-group">
                    <button className="action-btn" type="button" disabled={!activeRealPath || copyBusy} onClick={openNewFolderModal} title="Create new folder in active pane (Ctrl+Shift+N)"><UiIcon name="plus" /> <span>{t.newFolder}</span></button>
                    <span className="action-divider" aria-hidden="true" />
                    <button className="action-btn" type="button" disabled={!selection || !activeRealPath || copyBusy} onClick={() => openRenameModal()} title="Rename selected item or open Batch Rename Studio (F2)">{t.rename}</button>
                    <button className="action-btn" type="button" disabled={!selection || !activeRealPath || copyBusy} onClick={() => selection && setPendingConvert(selection.entries)} title="Convert selected items to another format">{t.convert}</button>
                    <button className="action-btn" type="button" disabled={!selection || copyBusy} onClick={() => copySelection()} title={copyClipboard ? `Veyra clipboard: ${clipboardSummary}` : "Copy selected items (Ctrl+C)"}>{t.copy}</button>
                    <button className="action-btn" type="button" disabled={!copyClipboard || copyBusy || !activeRealPath} onClick={() => void pasteClipboard()} title={clipboardAction === "move" ? "Move into the active folder (Ctrl+V)" : "Paste into the active folder (Ctrl+V)"}>{copyBusy ? t.working : clipboardAction === "move" ? t.move : t.paste}</button>
                    <button className="action-btn" type="button" disabled={!selection || copyBusy} onClick={() => cutSelection()} title="Cut selected items (Ctrl+X)">{t.cut}</button>
                    <button className="action-btn danger-subtle" type="button" disabled={!selection || copyBusy} onClick={() => selection && requestDeleteSelection(selection.entries)} title="Move selected items to Recycle Bin (Delete)">{t.delete}</button>
                    {copyBusy && <button className="action-btn" type="button" disabled={copyCancelling} onClick={() => void requestCopyCancellation()}>{copyCancelling ? "Cancelling…" : "Cancel copy"}</button>}
                  </div>
                  <div className="action-bar-group action-bar-right">
                    {selectedCount > 0 && (
                      <button
                        type="button"
                        className="selection-chip"
                        title="Clear selection"
                        onClick={() => clearSelection()}
                      >
                        <span>{selectedCount} selected</span>
                        <UiIcon name="close" />
                      </button>
                    )}
                    {selection && (
                      <button
                        className="action-btn"
                        type="button"
                        onClick={() => addToDropShelf(selection.entries)}
                        title="Stage selected items in Drop Shelf"
                      >
                        <UiIcon name="shelf" /> <span>{t.stage}</span>
                      </button>
                    )}
                    <button className={`action-btn ${showHidden ? "active" : ""}`} type="button" onClick={() => setShowHidden((hidden) => !hidden)} aria-pressed={showHidden} title="Toggle hidden files (Ctrl+H)">{t.hidden}</button>
                    <button className={`action-btn ${storageIntelOpen ? "active" : ""}`} type="button" disabled={!activeRealPath} onClick={() => setStorageIntelOpen(true)} title="Analyze folder sizes, dev artifacts, and exact BLAKE3 duplicates">{t.storage}</button>
                  </div>
                </div>
              )}

              {diffAnalysis && (
                <section className="diff-banner" role="region" aria-label="Dual-pane comparison summary">
                  <div className="diff-stats">
                    <strong>DUAL-PANE DIFF</strong>
                    <span className="diff-stat-pill unique">{diffAnalysis.onlyLeft.length} only in Pane 01</span>
                    <span className="diff-stat-pill unique">{diffAnalysis.onlyRight.length} only in Pane 02</span>
                    <span className="diff-stat-pill modified">{diffAnalysis.modifiedCount} different</span>
                    <span className="diff-stat-pill identical">{diffAnalysis.identicalCount} identical</span>
                  </div>
                  <div className="diff-actions">
                    <button
                      type="button"
                      className="button secondary diff-sync-btn"
                      disabled={copyBusy || diffAnalysis.onlyLeft.length === 0 || !activeTab.rightPath}
                      onClick={() =>
                        activeTab.rightPath &&
                        void executeCopyBatch(
                          diffAnalysis.onlyLeft.map((item) => ({ path: item.path, name: item.name })),
                          activeTab.rightPath,
                          "refuse",
                          "right"
                        )
                      }
                    >
                      Sync {diffAnalysis.onlyLeft.length} Missing → Pane 02
                    </button>
                    <button
                      type="button"
                      className="button secondary diff-sync-btn"
                      disabled={copyBusy || diffAnalysis.onlyRight.length === 0 || !activeTab.leftPath}
                      onClick={() =>
                        activeTab.leftPath &&
                        void executeCopyBatch(
                          diffAnalysis.onlyRight.map((item) => ({ path: item.path, name: item.name })),
                          activeTab.leftPath,
                          "refuse",
                          "left"
                        )
                      }
                    >
                      ← Sync {diffAnalysis.onlyRight.length} Missing to Pane 01
                    </button>
                  </div>
                </section>
              )}

              {appError ? <div className="app-error" role="alert">{appError}</div> : startLocations.length === 0 ? <div className="startup-state" role="status">Preparing your locations…</div> : recycleBinOpen ? <RecycleBinView onBack={() => requestNavigation(activePaneId, activePaneId === "left" ? activeTab.leftPath : activeTab.rightPath)} onOperationRecorded={recordOperationJob} onNotify={showMessage} /> : <div
                ref={splitWorkspaceRef}
                className={`split-workspace ${activeTab.splitView ? "is-split" : "is-single"}`}
                style={{ "--split-left": `${layoutSizes.splitRatio}%` } as CSSProperties}
              >
                <BrowserPane
                  key={`${activeTab.id}-left`}
                  tabId={activeTab.id}
                  paneId="left"
                  messages={t}
                  initialPath={activeTab.leftPath}
                  startLocations={startLocations}
                  active={activePaneId === "left"}
                  splitView={activeTab.splitView}
                  showHidden={showHidden}
                  diffStatuses={diffAnalysis?.leftStatuses}
                  selectedPaths={selection?.paneId === "left" ? selection.entries.map((item) => item.path) : []}
                  navigationRequest={navigationRequests.left}
                  customIcons={customIcons}
                  nativeIconsMode={nativeIconsMode}
                  iconRevision={iconRevision}
                  internalDrag={internalDrag}
                  canAcceptInternalDrop={(dest) => Boolean(internalDragRef.current && canAcceptInternalDrop(internalDragRef.current, dest))}
                  onInternalDragStart={(items, srcPane, srcFolder) => {
                    const next: InternalDragState = { items, sourcePaneId: srcPane, sourceFolder: srcFolder };
                    internalDragRef.current = next;
                    setInternalDrag(next);
                  }}
                  onInternalDragEnd={() => {
                    internalDragRef.current = null;
                    setInternalDrag(null);
                  }}
                  onInternalDrop={(dest, targetPane, copyMode) => void handleInternalDrop(dest, targetPane, copyMode)}
                  onActivate={() => setActivePaneId("left")}
                  onPathChange={(path) => recordPath(activeTab.id, "left", path)}
                  onEntriesChange={(entries) => setPaneSnapshots((prev) => ({ ...prev, left: entries }))}
                  onRefreshLocations={() => void refreshStartLocations(false)}
                  onDirectoryEntered={(name) => handleSyncedDirectoryEnter("left", name)}
                  onParentEntered={() => void handleSyncedParentNav("left")}
                  onSelect={(primary, entries) => selectEntries(primary, "left", entries)}
                  onClearSelection={() => clearSelection("left")}
                  onContextMenu={(event, entry) => openContextMenu(event, entry, "left")}
                  onContextMenuAt={(x, y, entry) => openContextMenuAt(x, y, entry, "left")}
                  onBackgroundContextMenu={(event, path) => openBackgroundContextMenu(event, "left", path)}
                  onOpen={openEntry}
                  onQuickLook={(entry) => setQuickLookEntry(entry)}
                  onOpenCommandPalette={() => setCommandPaletteOpen(true)}
                />
                {activeTab.splitView && <><div
                  className="pane-divider"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize split panes"
                  title="Drag to resize panes · Double-click to reset"
                  onMouseDown={(event) => {
                    if (event.button !== 0) return;
                    event.preventDefault();
                    setResizingTarget("split");
                  }}
                  onDoubleClick={() => {
                    const next = { ...layoutSizesRef.current, splitRatio: DEFAULT_LAYOUT_SIZES.splitRatio };
                    setLayoutSizes(next);
                    saveLayoutSizes(next);
                  }}
                ><span /></div><BrowserPane
                  key={`${activeTab.id}-right`}
                  tabId={activeTab.id}
                  paneId="right"
                  messages={t}
                  initialPath={activeTab.rightPath}
                  startLocations={startLocations}
                  active={activePaneId === "right"}
                  splitView={activeTab.splitView}
                  showHidden={showHidden}
                  diffStatuses={diffAnalysis?.rightStatuses}
                  selectedPaths={selection?.paneId === "right" ? selection.entries.map((item) => item.path) : []}
                  navigationRequest={navigationRequests.right}
                  customIcons={customIcons}
                  nativeIconsMode={nativeIconsMode}
                  iconRevision={iconRevision}
                  internalDrag={internalDrag}
                  canAcceptInternalDrop={(dest) => Boolean(internalDragRef.current && canAcceptInternalDrop(internalDragRef.current, dest))}
                  onInternalDragStart={(items, srcPane, srcFolder) => {
                    const next: InternalDragState = { items, sourcePaneId: srcPane, sourceFolder: srcFolder };
                    internalDragRef.current = next;
                    setInternalDrag(next);
                  }}
                  onInternalDragEnd={() => {
                    internalDragRef.current = null;
                    setInternalDrag(null);
                  }}
                  onInternalDrop={(dest, targetPane, copyMode) => void handleInternalDrop(dest, targetPane, copyMode)}
                  onActivate={() => setActivePaneId("right")}
                  onPathChange={(path) => recordPath(activeTab.id, "right", path)}
                  onEntriesChange={(entries) => setPaneSnapshots((prev) => ({ ...prev, right: entries }))}
                  onRefreshLocations={() => void refreshStartLocations(false)}
                  onDirectoryEntered={(name) => handleSyncedDirectoryEnter("right", name)}
                  onParentEntered={() => void handleSyncedParentNav("right")}
                  onSelect={(primary, entries) => selectEntries(primary, "right", entries)}
                  onClearSelection={() => clearSelection("right")}
                  onContextMenu={(event, entry) => openContextMenu(event, entry, "right")}
                  onContextMenuAt={(x, y, entry) => openContextMenuAt(x, y, entry, "right")}
                  onBackgroundContextMenu={(event, path) => openBackgroundContextMenu(event, "right", path)}
                  onOpen={openEntry}
                  onQuickLook={(entry) => setQuickLookEntry(entry)}
                  onOpenCommandPalette={() => setCommandPaletteOpen(true)}
                /></>}
              </div>}
            </div>
          </section>
        </div>

        <Inspector
          messages={t}
          selection={selection}
          open={inspectorVisible}
          customIcon={selection?.entry ? customIcons[normalizeIconPath(selection.entry.path)] : undefined}
          nativeIconsMode={nativeIconsMode}
          iconRevision={iconRevision}
          onClose={() => setInspectorOpen(false)}
          onOpen={openEntry}
          onQuickLook={(entry) => setQuickLookEntry(entry)}
          onConvert={(entry) => activeRealPath && setPendingConvert([entry])}
          onRename={() => openRenameModal()}
          onChangeIcon={(entry) => setIconPickerTarget(entry)}
          onReveal={(targetPath) => void revealInExplorer(targetPath)}
          onOpenTerminal={(targetPath) => void openInTerminal(targetPath)}
          onResizeStart={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            setResizingTarget("inspector");
          }}
          onResetSize={() => {
            const next = { ...layoutSizesRef.current, inspectorWidth: DEFAULT_LAYOUT_SIZES.inspectorWidth };
            setLayoutSizes(next);
            saveLayoutSizes(next);
          }}
        />
      </div>

      {menu && (
        <AdaptiveContextMenu
          anchorX={menu.x}
          anchorY={menu.y}
          ariaLabel={`${menu.selection.entry.name} actions`}
          onDismiss={() => setMenu(null)}
        >
          <div className="context-menu-title" title={menu.selection.entry.name}>
            {menu.selection.entries.length > 1 ? `${menu.selection.entries.length} items selected` : menu.selection.entry.name}
          </div>
          <button role="menuitem" type="button" onClick={() => void handleMenuAction("open")}><span>{t.open}</span><kbd>Enter</kbd></button>
          <button role="menuitem" type="button" disabled={!isPreviewable(menu.selection.entry)} onClick={() => void handleMenuAction("quicklook")}><span>{getPreviewKind(menu.selection.entry.name) === "archive" ? t.browseArchive : t.quickLook}</span><kbd>Space</kbd></button>
          <button role="menuitem" type="button" disabled={!isPreviewable(menu.selection.entry)} onClick={() => void handleMenuAction("preview")}><span>{t.inspectInSidebar}</span></button>
          <button role="menuitem" type="button" disabled={copyBusy || !activeRealPath} onClick={() => void handleMenuAction("convert")}><span>{t.convertToEllipsis}</span></button>
          <button role="menuitem" type="button" onClick={() => void handleMenuAction("change-icon")}><span>Change icon…</span></button>
          <button role="menuitem" type="button" disabled={copyBusy || !activeRealPath} onClick={() => void handleMenuAction("rename")}><span>{t.rename}</span><kbd>F2</kbd></button>
          <button role="menuitem" type="button" disabled={copyBusy || !["file", "directory"].includes(menu.selection.entry.kind)} onClick={() => void handleMenuAction("copy")}><span>{t.copyInVeyra}</span><kbd>Ctrl+C</kbd></button>
          <button role="menuitem" type="button" disabled={copyBusy || !["file", "directory"].includes(menu.selection.entry.kind)} onClick={() => { cutSelection(menu.selection.entries.length === 1 ? menu.selection.entry : undefined); setMenu(null); }}><span>{t.cutInVeyra}</span><kbd>Ctrl+X</kbd></button>
          <button role="menuitem" type="button" disabled={!["file", "directory"].includes(menu.selection.entry.kind)} onClick={() => void handleMenuAction("stage-shelf")}><span>{t.addToDropShelf}</span></button>
          <button role="menuitem" type="button" disabled={copyBusy || !["file", "directory"].includes(menu.selection.entry.kind)} onClick={() => void handleMenuAction("delete")}><span>{t.moveToRecycleBin}</span><kbd>Delete</kbd></button>
          {copyClipboard && <button role="menuitem" type="button" disabled={copyBusy || menu.selection.entry.kind !== "directory"} onClick={() => void handleMenuAction("paste")}><span>Paste into this folder</span><kbd>Ctrl+V</kbd></button>}
          {menu.selection.entry.kind === "directory" && <>
            <button role="menuitem" type="button" onClick={() => void handleMenuAction("pin-folder")}>
              <span>{pinnedLocations.some((p) => p.path === menu.selection.entry.path) ? "Unpin from sidebar" : "Pin to sidebar"}</span>
            </button>
            <button role="menuitem" type="button" onClick={() => void handleMenuAction("new-tab")}><span>Open in new tab</span><kbd>Ctrl+Enter</kbd></button>
            <button role="menuitem" type="button" onClick={() => void handleMenuAction("other-pane")}><span>Open in other pane</span></button>
          </>}
          <div className="context-separator" />
          <button role="menuitem" type="button" onClick={() => void handleMenuAction("parent")}><span>{t.openContainingFolder}</span></button>
          <button role="menuitem" type="button" onClick={() => void handleMenuAction("reveal")}><span>{t.revealInExplorer}</span></button>
          <button role="menuitem" type="button" onClick={() => void handleMenuAction("terminal")}><span>{t.openInTerminal}</span></button>
          <button role="menuitem" type="button" onClick={() => void handleMenuAction("copy-path")}><span>{t.copyPath}</span><kbd>Ctrl+Shift+C</kbd></button>
          <button role="menuitem" type="button" onClick={() => void handleMenuAction("properties")}><span>{t.properties}</span><kbd>Alt+Enter</kbd></button>
        </AdaptiveContextMenu>
      )}
      {bgMenu && (
        <AdaptiveContextMenu
          anchorX={bgMenu.x}
          anchorY={bgMenu.y}
          ariaLabel="Folder actions"
          onDismiss={() => setBgMenu(null)}
        >
          <div className="context-menu-title" title={bgMenu.path ?? "Home"}>
            {bgMenu.path ? basename(bgMenu.path) : "Home"}
          </div>
          <button role="menuitem" type="button" disabled={!bgMenu.path || copyBusy} onClick={() => void handleBackgroundMenuAction("new-folder")}><span>{t.newFolder}</span><kbd>Ctrl+Shift+N</kbd></button>
          <button role="menuitem" type="button" disabled={!bgMenu.path || !copyClipboard || copyBusy} onClick={() => void handleBackgroundMenuAction("paste")}><span>{clipboardAction === "move" ? "Move here" : "Paste here"}</span><kbd>Ctrl+V</kbd></button>
          <button role="menuitem" type="button" onClick={() => void handleBackgroundMenuAction("select-all")}><span>{t.selectAll}</span><kbd>Ctrl+A</kbd></button>
          <button role="menuitem" type="button" onClick={() => void handleBackgroundMenuAction("refresh")}><span>{t.refresh}</span></button>
          <div className="context-separator" />
          <button role="menuitem" type="button" onClick={() => void handleBackgroundMenuAction("toggle-hidden")}><span>{showHidden ? "Hide hidden files" : "Show hidden files"}</span><kbd>Ctrl+H</kbd></button>
          {bgMenu.path && <>
            <button role="menuitem" type="button" onClick={() => void handleBackgroundMenuAction("pin-folder")}><span>{pinnedLocations.some((p) => p.path === bgMenu.path) ? "Unpin folder from sidebar" : "Pin folder to sidebar"}</span></button>
            <button role="menuitem" type="button" onClick={() => void handleBackgroundMenuAction("reveal")}><span>{t.revealInExplorer}</span></button>
            <button role="menuitem" type="button" onClick={() => void handleBackgroundMenuAction("terminal")}><span>{t.openInTerminal}</span></button>
            <button role="menuitem" type="button" onClick={() => void handleBackgroundMenuAction("copy-path")}><span>{t.copyFolderPath}</span></button>
          </>}
        </AdaptiveContextMenu>
      )}
      {toast && <div className="toast" role="status">{toast}</div>}
      {pendingDelete && pendingDelete.length > 0 && (
        <div className="confirm-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setPendingDelete(null); }}>
          <section className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-title" aria-describedby="delete-description">
            <span className="eyebrow">CONFIRM FILE OPERATION</span>
            <h2 id="delete-title">
              {pendingDelete.length === 1 ? "Move to Recycle Bin?" : `Move ${pendingDelete.length} items to Recycle Bin?`}
            </h2>
            {pendingDelete.length === 1 ? (
              <p id="delete-description"><strong>{pendingDelete[0].name}</strong> will be moved to the Windows Recycle Bin and can be restored from there.</p>
            ) : (
              <>
                <p id="delete-description">These {pendingDelete.length} items will be moved to the Windows Recycle Bin and can be restored from there:</p>
                <ul className="delete-item-list">
                  {pendingDelete.slice(0, 6).map((item) => (
                    <li key={item.path}><code>{item.name}</code></li>
                  ))}
                  {pendingDelete.length > 6 && <li>+{pendingDelete.length - 6} more…</li>}
                </ul>
              </>
            )}
            <div className="confirm-actions">
              <button type="button" className="text-button" onClick={() => setPendingDelete(null)}>Cancel</button>
              <button type="button" className="danger-button" onClick={() => void deleteToRecycleBin(pendingDelete)}>Move to Recycle Bin</button>
            </div>
          </section>
        </div>
      )}
      {pendingConflict && (
        <div
          className="confirm-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setPendingConflict(null);
          }}
        >
          <section className="confirm-dialog conflict-dialog" role="alertdialog" aria-modal="true" aria-labelledby="conflict-title">
            <span className="eyebrow">DESTINATION CONFLICT DETECTED</span>
            <h2 id="conflict-title">
              {pendingConflict.conflictedSources.length === 1
                ? `${pendingConflict.conflictedSources[0].name} already exists`
                : `${pendingConflict.conflictedSources.length} items already exist in destination`}
            </h2>
            <p>
              Veyra never silently overwrites existing files. Choose how to handle the colliding item{pendingConflict.conflictedSources.length === 1 ? "" : "s"} in{" "}
              <strong>{pendingConflict.destination}</strong>:
            </p>
            <ul className="conflict-item-list">
              {pendingConflict.conflictedSources.map((item) => (
                <li key={item.path}>
                  <code>{item.name}</code>
                </li>
              ))}
            </ul>
            <div className="confirm-actions">
              <button type="button" className="text-button" onClick={() => setPendingConflict(null)}>
                Skip conflicts
              </button>
              <button
                type="button"
                className="button secondary theme-done-btn"
                onClick={() => {
                  const { conflictedSources, destination } = pendingConflict;
                  setPendingConflict(null);
                  void executeCopyBatch(conflictedSources, destination, "keep_both", activePaneId);
                }}
              >
                Keep both (Auto-number)
              </button>
            </div>
          </section>
        </div>
      )}
      {operationCenterOpen && (
        <div
          className="confirm-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setOperationCenterOpen(false);
          }}
        >
          <section className="theme-modal operation-center-modal" role="dialog" aria-modal="true" aria-labelledby="op-center-title">
            <header className="theme-modal-header">
              <div>
                <span className="eyebrow">DURABLE JOURNAL & QUEUE</span>
                <h2 id="op-center-title">Operation Center</h2>
              </div>
              <div className="op-header-actions">
                {operationJobs.length > 0 && (
                  <button type="button" className="text-button" onClick={() => setOperationJobs([])}>
                    {t.clear} history
                  </button>
                )}
                <button type="button" className="icon-button" aria-label="Close Operation Center" onClick={() => setOperationCenterOpen(false)}>
                  ×
                </button>
              </div>
            </header>
            <div className="theme-modal-body">
              {copyRecovery.length > 0 && (
                <div className="op-recovery-section">
                  <label className="theme-group-label">INTERRUPTED OPERATIONS REQUIRING REVIEW</label>
                  {copyRecovery.map((item) => (
                    <div className="op-job-card warning" key={`${item.jobId}-${item.itemId}`}>
                      <div className="op-job-header">
                        <strong>{item.operation.toUpperCase()} · {item.lastState}</strong>
                        <span className="op-status-pill warning">RECOVERY NEEDED</span>
                      </div>
                      <code className="op-path-code">{item.stagingPath || item.targetPath || item.sourcePath}</code>
                    </div>
                  ))}
                </div>
              )}
              {operationJobs.length === 0 && copyRecovery.length === 0 ? (
                <div className="command-palette-empty">
                  No file operations recorded in this session yet. Copy, move, rename, folder creation, and Recycle Bin actions will appear here.
                </div>
              ) : (
                <div className="op-jobs-list">
                  {operationJobs.map((job) => (
                    <div className={`op-job-card ${job.status}`} key={job.id}>
                      <div className="op-job-header">
                        <strong>{job.operation} · {job.outcomes.length} item{job.outcomes.length === 1 ? "" : "s"}</strong>
                        <span className={`op-status-pill ${job.status}`}>{job.status.toUpperCase()}</span>
                      </div>
                      <ul className="op-outcome-list">
                        {job.outcomes.map((outcome, idx) => (
                          <li key={`${job.id}-${idx}`}>
                            <span className={`op-outcome-status ${outcome.status}`}>{outcome.status.toUpperCase()}</span>
                            <code className="op-path-code">{basename(outcome.sourcePath)} → {basename(outcome.targetPath)}</code>
                            <span className="op-outcome-msg">{outcome.message}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
      {dropShelfOpen && (
        <div
          className="confirm-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setDropShelfOpen(false);
          }}
        >
          <section className="theme-modal drop-shelf-modal" role="dialog" aria-modal="true" aria-labelledby="drop-shelf-title">
            <header className="theme-modal-header">
              <div>
                <span className="eyebrow">MULTI-FOLDER STAGING BASKET</span>
                <h2 id="drop-shelf-title">Drop Shelf ({dropShelf.length})</h2>
              </div>
              <button type="button" className="icon-button" aria-label="Close Drop Shelf" onClick={() => setDropShelfOpen(false)}>
                ×
              </button>
            </header>
            <div className="theme-modal-body">
              {dropShelf.length === 0 ? (
                <div className="command-palette-empty">
                  Your Drop Shelf is empty. Right-click any file or folder (or select items and press Stage in Command Palette) to collect items from different folders before copying them all at once.
                </div>
              ) : (
                <ul className="drop-shelf-list">
                  {dropShelf.map((item) => (
                    <li className="drop-shelf-item" key={item.path}>
                      <span className="entry-name">
                        <FileIcon entry={item} className="entry-glyph" />
                        <span className="drop-shelf-item-copy">
                          <strong>{item.name}</strong>
                          <code>{item.path}</code>
                        </span>
                      </span>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`Remove ${item.name} from Drop Shelf`}
                        onClick={() => setDropShelf((current) => current.filter((i) => i.path !== item.path))}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <footer className="theme-modal-footer">
              <button
                type="button"
                className="text-button"
                disabled={dropShelf.length === 0}
                onClick={() => setDropShelf([])}
              >
                Clear shelf
              </button>
              <div className="confirm-actions" style={{ marginTop: 0 }}>
                <button
                  type="button"
                  className="button secondary theme-done-btn"
                  disabled={dropShelf.length === 0 || !activeRealPath || copyBusy}
                  onClick={() => {
                    if (!activeRealPath) return;
                    const items = dropShelf.map((item) => ({ path: item.path, name: item.name }));
                    setDropShelfOpen(false);
                    void executeCopyBatch(items, activeRealPath, "refuse", activePaneId);
                  }}
                >
                  Copy all to active folder
                </button>
              </div>
            </footer>
          </section>
        </div>
      )}
      {pendingNewFolder && (
        <NamePromptModal
          eyebrow="CREATE FOLDER"
          title="New folder"
          description={`Create a new folder inside ${pendingNewFolder.parentPath}`}
          initialValue=""
          placeholder="Folder name"
          submitLabel="Create folder"
          onSubmit={(name) => void handleCreateFolder(name)}
          onClose={() => setPendingNewFolder(null)}
        />
      )}
      {pendingRename && (
        <NamePromptModal
          eyebrow="RENAME ITEM"
          title={`Rename ${pendingRename.entry.name}`}
          description="Existing files or folders with the same name will never be overwritten."
          initialValue={pendingRename.entry.name}
          placeholder="New name"
          submitLabel="Rename"
          onSubmit={(newName) => void handleRenameItem(newName)}
          onClose={() => setPendingRename(null)}
        />
      )}
      {pendingBatchRename && (
        <BatchRenameModal
          entries={pendingBatchRename.entries}
          siblingNames={(pendingBatchRename.paneId === "left" ? paneSnapshots.left : paneSnapshots.right).map((item) => item.name)}
          busy={batchRenameBusy}
          onApply={(renames) => void handleBatchRename(renames)}
          onClose={() => setPendingBatchRename(null)}
        />
      )}
      {commandPaletteOpen && (
        <CommandPaletteModal
          messages={t}
          mode={commandPaletteMode}
          onModeChange={setCommandPaletteMode}
          startLocations={startLocations}
          pinnedLocations={pinnedLocations}
          recentLocations={recentLocations}
          workspaces={workspaces}
          activeWorkspaceId={activeWorkspaceId}
          activePanePath={activeRealPath}
          hasSelection={Boolean(selection)}
          canQuickLook={Boolean(selection?.entry && isPreviewable(selection.entry))}
          canUndo={undoStack.length > 0 && !copyBusy}
          selectedCount={selectedCount}
          splitActive={activeTab.splitView}
          diffActive={diffMode}
          inspectorOpen={inspectorOpen}
          showHidden={showHidden}
          colorMode={themeSettings.colorMode}
          onSwitchWorkspace={(id) => {
            setCommandPaletteOpen(false);
            switchWorkspace(id);
          }}
          onCreateWorkspaceTrigger={() => {
            setCommandPaletteOpen(false);
            setRailCollapsed(false);
            setWorkspaceDraftOpen(true);
            setWorkspaceDraftName("");
          }}
          onNotify={showMessage}
          onNavigate={(path) => {
            setCommandPaletteOpen(false);
            requestNavigation(activePaneId, path);
          }}
          onNewFolder={() => {
            setCommandPaletteOpen(false);
            openNewFolderModal();
          }}
          onRename={() => {
            setCommandPaletteOpen(false);
            openRenameModal();
          }}
          onQuickLook={() => {
            setCommandPaletteOpen(false);
            if (selection?.entry && isPreviewable(selection.entry)) {
              setQuickLookEntry(selection.entry);
            }
          }}
          onConvertSelection={() => {
            setCommandPaletteOpen(false);
            if (selection && activePanePath) {
              setPendingConvert(selection.entries);
            }
          }}
          onRevealSelection={() => {
            setCommandPaletteOpen(false);
            if (selection?.entry) void revealInExplorer(selection.entry.path);
          }}
          onOpenTerminalCurrent={() => {
            setCommandPaletteOpen(false);
            if (activeRealPath) void openInTerminal(activeRealPath);
          }}
          onUndo={() => {
            setCommandPaletteOpen(false);
            void undoLastAction();
          }}
          onOpenStorageIntel={() => {
            setCommandPaletteOpen(false);
            if (activeRealPath) {
              setStorageIntelOpen(true);
            }
          }}
          onStageSelection={() => {
            setCommandPaletteOpen(false);
            if (selection) addToDropShelf(selection.entries);
          }}
          onOpenOperationCenter={() => {
            setCommandPaletteOpen(false);
            setOperationCenterOpen(true);
          }}
          onToggleSplit={() => {
            setCommandPaletteOpen(false);
            toggleSplitView();
          }}
          onToggleDiff={() => {
            setCommandPaletteOpen(false);
            if (!activeTab.splitView) toggleSplitView();
            setDiffMode((enabled) => !enabled);
          }}
          onToggleInspector={() => {
            setCommandPaletteOpen(false);
            setInspectorOpen((open) => !open);
          }}
          onToggleHidden={() => {
            setCommandPaletteOpen(false);
            setShowHidden((hidden) => !hidden);
          }}
          onToggleColorMode={() => {
            setCommandPaletteOpen(false);
            toggleColorMode();
          }}
          onOpenTheme={() => {
            setCommandPaletteOpen(false);
            setThemeModalOpen(true);
          }}
          onChangeLocale={(nextLocale) => {
            setCommandPaletteOpen(false);
            handleChangeLocale(nextLocale);
          }}
          onChangeIcon={() => {
            setCommandPaletteOpen(false);
            if (selection?.entry) setIconPickerTarget(selection.entry);
          }}
          onOpenRecycleBin={() => {
            setCommandPaletteOpen(false);
            void openRecycleBin();
          }}
          onNewTab={() => {
            setCommandPaletteOpen(false);
            addTab(activePanePath);
          }}
          onClose={() => setCommandPaletteOpen(false)}
        />
      )}
      {storageIntelOpen && activeRealPath && (
        <StorageIntelModal
          rootPath={activeRealPath}
          onNavigateFolder={(path) => requestNavigation(activePaneId, path)}
          onMoveToRecycleBin={handleStorageRecycleDelete}
          onNotify={showMessage}
          onClose={() => setStorageIntelOpen(false)}
        />
      )}
      {pendingConvert && activeRealPath && (
        <ConvertModal
          entries={pendingConvert}
          destinationDir={activeRealPath}
          onConverted={handleConvertedBatch}
          onNotify={showMessage}
          onClose={() => setPendingConvert(null)}
        />
      )}
      {quickLookEntry && (
        <QuickLookModal
          entry={quickLookEntry}
          siblings={(activePaneId === "left" ? paneSnapshots.left : paneSnapshots.right).filter((e) => e.kind === "file" && isPreviewable(e))}
          onSelectSibling={(sibling) => {
            const matched = (activePaneId === "left" ? paneSnapshots.left : paneSnapshots.right).find((e) => e.path === sibling.path);
            if (matched) {
              setQuickLookEntry(matched);
              selectEntries(matched, activePaneId, [matched]);
            }
          }}
          onOpenExternal={async (target) => {
            const matched = (activePaneId === "left" ? paneSnapshots.left : paneSnapshots.right).find((e) => e.path === target.path);
            if (matched) await openEntry(matched);
          }}
          onArchiveExtracted={handleArchiveExtracted}
          onNotify={showMessage}
          onClose={() => setQuickLookEntry(null)}
        />
      )}
      {themeModalOpen && (
        <ThemeModal
          settings={themeSettings}
          locale={locale}
          textScale={textScale}
          onUpdate={handleUpdateTheme}
          onReset={handleResetTheme}
          onChangeLocale={handleChangeLocale}
          onChangeTextScale={handleChangeTextScale}
          onClose={() => setThemeModalOpen(false)}
        />
      )}
      {iconPickerTarget && (
        <IconPickerModal
          target={iconPickerTarget}
          currentCustomIcon={customIcons[normalizeIconPath(iconPickerTarget.path)]}
          nativeIconsMode={nativeIconsMode}
          onChangeNativeIconsMode={(mode) => {
            setNativeIconsMode(mode);
            saveNativeIconsMode(mode);
            setIconRevision((r) => r + 1);
          }}
          onApply={async (spec, syncWindowsExplorer, explorerPngBytes) => {
            const key = normalizeIconPath(iconPickerTarget.path);
            const next = { ...customIcons, [key]: spec };
            setCustomIcons(next);
            saveCustomIcons(next);
            invalidateNativeIconCache(iconPickerTarget.path);
            if (syncWindowsExplorer && iconPickerTarget.kind === "directory") {
              try {
                await invoke("apply_windows_folder_icon", {
                  folderPath: iconPickerTarget.path,
                  iconPath: spec.kind === "file" ? spec.filePath : null,
                  pngBytes: explorerPngBytes,
                });
                showMessage(`Applied custom icon in Veyra and Windows Explorer for ${iconPickerTarget.name}`);
              } catch (reason) {
                showMessage(`Saved Veyra icon; Explorer sync failed: ${readableError(reason)}`);
              }
            } else {
              showMessage(`Updated icon for ${iconPickerTarget.name}`);
            }
            setIconRevision((r) => r + 1);
          }}
          onReset={async (clearWindowsExplorer) => {
            const key = normalizeIconPath(iconPickerTarget.path);
            const next = { ...customIcons };
            delete next[key];
            setCustomIcons(next);
            saveCustomIcons(next);
            invalidateNativeIconCache(iconPickerTarget.path);
            if (clearWindowsExplorer && iconPickerTarget.kind === "directory") {
              try {
                await invoke("clear_windows_folder_icon", { folderPath: iconPickerTarget.path });
              } catch {
                // Ignore if folder had no desktop.ini
              }
            }
            setIconRevision((r) => r + 1);
            showMessage(`Reset icon for ${iconPickerTarget.name}`);
          }}
          onClose={() => setIconPickerTarget(null)}
        />
      )}
    </main>
  );
}

export function computeAdaptiveMenuPosition(
  anchorX: number,
  anchorY: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8
): { left: number; top: number } {
  let left = anchorX;
  if (anchorX + menuWidth > viewportWidth - margin) {
    if (anchorX - menuWidth >= margin) {
      left = anchorX - menuWidth;
    } else {
      left = Math.max(margin, viewportWidth - menuWidth - margin);
    }
  }
  left = Math.max(margin, left);

  let top = anchorY;
  if (anchorY + menuHeight > viewportHeight - margin) {
    if (anchorY - menuHeight >= margin) {
      top = anchorY - menuHeight;
    } else {
      top = Math.max(margin, viewportHeight - menuHeight - margin);
    }
  }
  top = Math.max(margin, top);

  return { left, top };
}

function AdaptiveContextMenu(props: {
  anchorX: number;
  anchorY: number;
  ariaLabel: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: Math.max(8, props.anchorX),
    top: Math.max(8, props.anchorY),
  });

  useLayoutEffect(() => {
    const updatePosition = () => {
      const el = menuRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const width = rect.width || el.offsetWidth;
      const height = rect.height || el.offsetHeight;
      setPos(
        computeAdaptiveMenuPosition(
          props.anchorX,
          props.anchorY,
          width,
          height,
          window.innerWidth,
          window.innerHeight
        )
      );
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    return () => window.removeEventListener("resize", updatePosition);
  }, [props.anchorX, props.anchorY]);

  return (
    <div
      className="menu-dismiss"
      onMouseDown={props.onDismiss}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div
        ref={menuRef}
        className="context-menu"
        role="menu"
        aria-label={props.ariaLabel}
        style={{ left: pos.left, top: pos.top }}
        onMouseDown={(event) => event.stopPropagation()}
      >
        {props.children}
      </div>
    </div>
  );
}

function NamePromptModal(props: {
  eyebrow: string;
  title: string;
  description: string;
  initialValue: string;
  placeholder: string;
  submitLabel: string;
  onSubmit: (value: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(props.initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!value.trim()) return;
    props.onSubmit(value.trim());
  }

  return (
    <div
      className="confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <section className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="prompt-dialog-title">
        <span className="eyebrow">{props.eyebrow}</span>
        <h2 id="prompt-dialog-title">{props.title}</h2>
        <p>{props.description}</p>
        <form onSubmit={handleSubmit} className="prompt-form">
          <input
            ref={inputRef}
            className="prompt-input"
            type="text"
            aria-label={props.placeholder}
            placeholder={props.placeholder}
            value={value}
            onChange={(event) => setValue(event.currentTarget.value)}
            spellCheck={false}
          />
          <div className="confirm-actions">
            <button type="button" className="text-button" onClick={props.onClose}>
              Cancel
            </button>
            <button type="submit" className="button secondary theme-done-btn" disabled={!value.trim()}>
              {props.submitLabel}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function CommandPaletteModal(props: {
  messages: UiMessages;
  mode: "commands" | "files";
  onModeChange: (mode: "commands" | "files") => void;
  startLocations: StartLocation[];
  pinnedLocations: PinnedLocation[];
  recentLocations: PinnedLocation[];
  workspaces: VeyraWorkspace[];
  activeWorkspaceId: string;
  activePanePath: string | null;
  hasSelection: boolean;
  canQuickLook: boolean;
  canUndo: boolean;
  selectedCount: number;
  splitActive: boolean;
  diffActive: boolean;
  inspectorOpen: boolean;
  showHidden: boolean;
  colorMode: "dark" | "light";
  onSwitchWorkspace: (id: string) => void;
  onCreateWorkspaceTrigger: () => void;
  onNotify: (message: string) => void;
  onNavigate: (path: string | null) => void;
  onNewFolder: () => void;
  onRename: () => void;
  onQuickLook: () => void;
  onConvertSelection: () => void;
  onRevealSelection: () => void;
  onOpenTerminalCurrent: () => void;
  onUndo: () => void;
  onOpenStorageIntel: () => void;
  onStageSelection: () => void;
  onOpenOperationCenter: () => void;
  onToggleSplit: () => void;
  onToggleDiff: () => void;
  onToggleInspector: () => void;
  onToggleHidden: () => void;
  onToggleColorMode: () => void;
  onOpenTheme: () => void;
  onChangeLocale: (locale: Locale) => void;
  onChangeIcon: () => void;
  onOpenRecycleBin: () => void;
  onNewTab: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [fileQuery, setFileQuery] = useState("");
  const [fileScope, setFileScope] = useState<"all" | "current">("all");
  const [fileCategory, setFileCategory] = useState<"all" | "folders" | "code" | "docs" | "images" | "archives" | "media">("all");
  const [fileMinSize, setFileMinSize] = useState("");
  const [fileRecency, setFileRecency] = useState("");
  const [indexStatus, setIndexStatus] = useState<SearchIndexStatus | null>(null);
  const [searchResponse, setSearchResponse] = useState<SearchQueryResponse | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [activeResultIdx, setActiveResultIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (props.mode === "files") {
      fileInputRef.current?.focus();
    } else {
      inputRef.current?.focus();
    }
  }, [props.mode]);

  const refreshIndexStatus = () => {
    void invoke<SearchIndexStatus>("search_index_status")
      .then((res) => {
        if (res && Array.isArray(res.scopes)) {
          setIndexStatus(res);
        }
      })
      .catch(() => {
        // Ignore if index status backend is mocked or unavailable
      });
  };

  useEffect(() => {
    if (props.mode !== "files") return;
    refreshIndexStatus();
  }, [props.mode]);

  useEffect(() => {
    if (props.mode !== "files" || !indexStatus?.indexing) return;
    const timer = window.setInterval(refreshIndexStatus, 1000);
    return () => window.clearInterval(timer);
  }, [props.mode, indexStatus?.indexing]);

  useEffect(() => {
    if (props.mode !== "files") return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearchLoading(true);
      const now = Date.now();
      let modifiedAfterMs: number | undefined;
      if (fileRecency === "24h") modifiedAfterMs = now - 24 * 60 * 60 * 1000;
      else if (fileRecency === "7d") modifiedAfterMs = now - 7 * 24 * 60 * 60 * 1000;
      else if (fileRecency === "30d") modifiedAfterMs = now - 30 * 24 * 60 * 60 * 1000;

      const minSizeNum = fileMinSize ? Number(fileMinSize) : undefined;
      const scopePrefix = fileScope === "current" && props.activePanePath ? props.activePanePath : undefined;

      void invoke<SearchQueryResponse>("search_indexed_files", {
        request: {
          query: fileQuery,
          category: fileCategory === "all" ? undefined : fileCategory,
          minSize: minSizeNum,
          modifiedAfterMs,
          scopePrefix,
          limit: 60,
        },
      })
        .then((res) => {
          if (cancelled) return;
          if (res && Array.isArray(res.items)) {
            setSearchResponse(res);
            setActiveResultIdx(0);
          }
        })
        .catch((reason) => {
          if (!cancelled) props.onNotify(readableError(reason));
        })
        .finally(() => {
          if (!cancelled) setSearchLoading(false);
        });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    props.mode,
    fileQuery,
    fileScope,
    fileCategory,
    fileMinSize,
    fileRecency,
    props.activePanePath,
    indexStatus?.indexedCount,
  ]);

  function openSearchResult(item: SearchResultItem) {
    if (item.kind === "directory") {
      props.onNavigate(item.path);
    } else {
      props.onNavigate(item.parentPath);
      props.onNotify(`Located ${item.name} in ${item.parentPath}`);
    }
  }

  async function handleIndexCurrentFolder() {
    if (!props.activePanePath) return;
    try {
      const next = await invoke<SearchIndexStatus>("start_index_scope", { path: props.activePanePath });
      if (next) setIndexStatus(next);
    } catch (reason) {
      props.onNotify(readableError(reason));
    }
  }

  async function handleRebuildIndex() {
    try {
      const next = await invoke<SearchIndexStatus>("rebuild_search_index");
      if (next) setIndexStatus(next);
    } catch (reason) {
      props.onNotify(readableError(reason));
    }
  }

  async function handleTogglePauseIndex() {
    try {
      if (indexStatus?.paused) {
        await invoke("resume_index_walk");
      } else {
        await invoke("pause_index_walk");
      }
      refreshIndexStatus();
    } catch (reason) {
      props.onNotify(readableError(reason));
    }
  }

  async function handleCancelIndex() {
    try {
      await invoke("cancel_index_walk");
      refreshIndexStatus();
    } catch (reason) {
      props.onNotify(readableError(reason));
    }
  }

  const commands = useMemo(() => {
    const list: Array<{ id: string; label: string; category: string; shortcut?: string; disabled?: boolean; action: () => void }> = [
      { id: "search-files", label: "Search Indexed Files", category: "Search", shortcut: "Ctrl+Shift+F", action: () => props.onModeChange("files") },
      { id: "new-workspace", label: "Save New Workspace", category: "Workspace", action: props.onCreateWorkspaceTrigger },
      ...props.workspaces
        .filter((ws) => ws.id !== props.activeWorkspaceId)
        .map((ws) => ({
          id: `ws-${ws.id}`,
          label: `Switch Workspace: ${ws.name}`,
          category: "Workspace",
          action: () => props.onSwitchWorkspace(ws.id),
        })),
      { id: "new-folder", label: "Create New Folder", category: "Action", shortcut: "Ctrl+Shift+N", disabled: !props.activePanePath, action: props.onNewFolder },
      { id: "quick-look", label: "Quick Look Selected File", category: "Preview", shortcut: "Space", disabled: !props.canQuickLook, action: props.onQuickLook },
      { id: "convert-selection", label: "Convert Selected Files…", category: "Action", disabled: !props.hasSelection || !props.activePanePath, action: props.onConvertSelection },
      { id: "change-icon", label: "Change Icon of Selected Item…", category: "Appearance", disabled: !props.hasSelection, action: props.onChangeIcon },
      { id: "reveal-explorer", label: "Reveal Selected Item in Explorer", category: "Shell", disabled: !props.hasSelection, action: props.onRevealSelection },
      { id: "open-terminal", label: "Open Current Folder in Terminal", category: "Shell", disabled: !props.activePanePath, action: props.onOpenTerminalCurrent },
      { id: "undo-action", label: "Undo Last Rename or Move", category: "Action", shortcut: "Ctrl+Z", disabled: !props.canUndo, action: props.onUndo },
      { id: "storage-intel", label: "Open Storage Intelligence (Space Lens & Cleanup)", category: "Storage", disabled: !props.activePanePath, action: props.onOpenStorageIntel },
      { id: "rename", label: props.selectedCount > 1 ? "Batch Rename Selected Items" : "Rename Selected Item", category: "Action", shortcut: "F2", disabled: !props.hasSelection || !props.activePanePath, action: props.onRename },
      { id: "stage-shelf", label: "Add Selection to Drop Shelf", category: "Action", disabled: !props.hasSelection, action: props.onStageSelection },
      { id: "op-center", label: "Open Operation Center & Recovery Queue", category: "Workspace", action: props.onOpenOperationCenter },
      { id: "toggle-split", label: props.splitActive ? "Close Split Pane" : "Open Split Pane", category: "Workspace", shortcut: "Ctrl+Shift+S", action: props.onToggleSplit },
      { id: "toggle-diff", label: props.diffActive ? "Disable Dual-Pane Compare (Diff Mode)" : "Compare Left & Right Panes (Diff Mode)", category: "Workspace", action: props.onToggleDiff },
      { id: "toggle-inspector", label: props.inspectorOpen ? "Hide Preview Inspector" : "Show Preview Inspector", category: "Workspace", action: props.onToggleInspector },
      { id: "toggle-hidden", label: props.showHidden ? "Hide Hidden Files" : "Show Hidden Files", category: "View", shortcut: "Ctrl+H", action: props.onToggleHidden },
      { id: "new-tab", label: "Duplicate Active Pane in New Tab", category: "Workspace", shortcut: "Ctrl+T", action: props.onNewTab },
      { id: "color-mode", label: props.colorMode === "light" ? "Switch to Dark Mode" : "Switch to Light Mode", category: "Appearance", action: props.onToggleColorMode },
      { id: "theme", label: "Customize Theme & Glassmorphism", category: "Appearance", action: props.onOpenTheme },
      ...LOCALE_OPTIONS.map((opt) => ({
        id: `locale-${opt.code}`,
        label: `Switch Language: ${opt.nativeLabel}`,
        category: "Language",
        action: () => props.onChangeLocale(opt.code),
      })),
      { id: "recycle-bin", label: "Open Windows Recycle Bin Status", category: "Navigate", action: props.onOpenRecycleBin },
      { id: "go-this-pc", label: "Go to This PC (Drives & Folders)", category: "Navigate", action: () => props.onNavigate(THIS_PC_PATH) },
      { id: "go-home", label: "Go to Home", category: "Navigate", action: () => props.onNavigate(null) },
      ...props.pinnedLocations.map((pinned) => ({
        id: `pin-${pinned.path}`,
        label: `Go to Pinned: ${pinned.label} (${pinned.path})`,
        category: "Pinned",
        action: () => props.onNavigate(pinned.path),
      })),
      ...props.recentLocations.map((recent) => ({
        id: `recent-${recent.path}`,
        label: `Recent: ${recent.label} (${recent.path})`,
        category: "Recent",
        action: () => props.onNavigate(recent.path),
      })),
      ...props.startLocations
        .filter((loc) => loc.kind !== "home")
        .map((loc) => ({
          id: `nav-${loc.path}`,
          label: `Go to ${loc.label} (${loc.path})`,
          category: loc.kind === "drive" ? "Drive" : "Folder",
          action: () => props.onNavigate(loc.path),
        })),
    ];
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return list;
    return list.filter(
      (item) =>
        item.label.toLocaleLowerCase().includes(normalized) ||
        item.category.toLocaleLowerCase().includes(normalized)
    );
  }, [props, query]);

  const fileResults = searchResponse?.items ?? [];

  return (
    <div
      className="confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <section className={`command-palette ${props.mode === "files" ? "is-files-mode" : ""}`} role="dialog" aria-modal="true" aria-label="Command Palette">
        <div className="command-palette-tabs" role="tablist" aria-label="Palette mode">
          <button
            type="button"
            role="tab"
            aria-selected={props.mode === "commands"}
            className={`palette-mode-tab ${props.mode === "commands" ? "active" : ""}`}
            onClick={() => props.onModeChange("commands")}
          >
            Commands
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={props.mode === "files"}
            className={`palette-mode-tab ${props.mode === "files" ? "active" : ""}`}
            onClick={() => props.onModeChange("files")}
          >
            Files
          </button>
        </div>
        {props.mode === "commands" ? (
          <>
            <div className="command-palette-search">
              <span className="command-palette-icon" aria-hidden="true"><UiIcon name="command" /></span>
              <input
                ref={inputRef}
                type="search"
                aria-label="Search commands and locations"
                placeholder={props.messages.searchCommandsPlaceholder}
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    const firstEnabled = commands.find((cmd) => !cmd.disabled);
                    if (firstEnabled) {
                      event.preventDefault();
                      firstEnabled.action();
                    }
                  }
                }}
              />
              <kbd>ESC</kbd>
            </div>
            <div className="command-palette-list" role="listbox" aria-label="Available commands">
              {commands.length === 0 ? (
                <div className="command-palette-empty">No matching commands or locations.</div>
              ) : (
                commands.map((cmd) => (
                  <button
                    key={cmd.id}
                    type="button"
                    className="command-palette-item"
                    disabled={cmd.disabled}
                    onClick={cmd.action}
                  >
                    <span className="command-item-category">{cmd.category}</span>
                    <span className="command-item-label">{cmd.label}</span>
                    {cmd.shortcut && <kbd>{cmd.shortcut}</kbd>}
                  </button>
                ))
              )}
            </div>
          </>
        ) : (
          <>
            <div className="command-palette-search">
              <span className="command-palette-icon" aria-hidden="true"><UiIcon name="command" /></span>
              <input
                ref={fileInputRef}
                type="search"
                aria-label="Search indexed files"
                placeholder="Search indexed files by name or path…"
                value={fileQuery}
                onChange={(event) => setFileQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown" && fileResults.length > 0) {
                    event.preventDefault();
                    setActiveResultIdx((idx) => Math.min(fileResults.length - 1, idx + 1));
                  } else if (event.key === "ArrowUp" && fileResults.length > 0) {
                    event.preventDefault();
                    setActiveResultIdx((idx) => Math.max(0, idx - 1));
                  } else if (event.key === "Enter") {
                    const target = fileResults[activeResultIdx] ?? fileResults[0];
                    if (target) {
                      event.preventDefault();
                      openSearchResult(target);
                    }
                  }
                }}
              />
              <kbd>ESC</kbd>
            </div>
            <div className="command-palette-filters">
              <div className="filter-chip-row">
                <button
                  type="button"
                  className={`filter-chip ${fileScope === "all" ? "active" : ""}`}
                  onClick={() => setFileScope("all")}
                >
                  All indexed
                </button>
                <button
                  type="button"
                  className={`filter-chip ${fileScope === "current" ? "active" : ""}`}
                  disabled={!props.activePanePath}
                  onClick={() => setFileScope("current")}
                >
                  Current folder
                </button>
                {(["all", "folders", "code", "docs", "images", "archives", "media"] as const).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className={`filter-chip ${fileCategory === cat ? "active" : ""}`}
                    onClick={() => setFileCategory(cat)}
                  >
                    {cat === "all" ? "Any type" : cat.charAt(0).toUpperCase() + cat.slice(1)}
                  </button>
                ))}
              </div>
              <div className="filter-select-row">
                <select
                  aria-label="Minimum file size"
                  value={fileMinSize}
                  onChange={(event) => setFileMinSize(event.currentTarget.value)}
                >
                  <option value="">Any size</option>
                  <option value="1048576">&gt; 1 MB</option>
                  <option value="10485760">&gt; 10 MB</option>
                  <option value="104857600">&gt; 100 MB</option>
                </select>
                <select
                  aria-label="Modified timeframe"
                  value={fileRecency}
                  onChange={(event) => setFileRecency(event.currentTarget.value)}
                >
                  <option value="">Any time</option>
                  <option value="24h">Last 24h</option>
                  <option value="7d">Last 7d</option>
                  <option value="30d">Last 30d</option>
                </select>
              </div>
            </div>
            <div className="command-palette-list" role="listbox" aria-label="Indexed file results">
              {searchLoading && fileResults.length === 0 ? (
                <div className="command-palette-empty">Searching indexed files…</div>
              ) : fileResults.length === 0 ? (
                <div className="command-palette-empty">
                  {(indexStatus?.indexedCount ?? 0) === 0
                    ? "No folders indexed yet. Click 'Index current folder' below to start."
                    : "No indexed files match this query and filter set."}
                </div>
              ) : (
                fileResults.map((item, idx) => (
                  <button
                    key={item.path}
                    type="button"
                    role="option"
                    aria-selected={idx === activeResultIdx}
                    className={`command-palette-item search-result-item ${idx === activeResultIdx ? "selected" : ""}`}
                    onClick={() => openSearchResult(item)}
                  >
                    <span className="command-item-category">
                      {item.kind === "directory" ? "DIR" : item.extension ? item.extension.toUpperCase() : "FILE"}
                    </span>
                    <span className="search-result-text">
                      <span className="command-item-label">{item.name}</span>
                      <span className="search-result-path">{item.parentPath}</span>
                    </span>
                    {typeof item.size === "number" && (
                      <span className="search-result-size">{formatBytes(item.size)}</span>
                    )}
                  </button>
                ))
              )}
            </div>
            <div className="command-palette-footer">
              <span className="index-status-summary">
                {indexStatus?.indexing
                  ? indexStatus.paused
                    ? `Paused indexing ${indexStatus.activeScope ?? ""}`
                    : `Indexing ${indexStatus.activeScope ?? ""}…`
                  : indexStatus && indexStatus.indexedCount > 0
                    ? `${indexStatus.indexedCount.toLocaleString()} indexed across ${indexStatus.scopes.length} scope${indexStatus.scopes.length === 1 ? "" : "s"}${(indexStatus.watcherCount ?? 0) > 0 ? " · Live watch" : ""}${searchResponse ? ` · ${searchResponse.elapsedMs}ms` : ""}`
                    : "No folders indexed yet"}
              </span>
              <div className="index-status-actions">
                <button
                  type="button"
                  className="text-button"
                  disabled={!props.activePanePath || Boolean(indexStatus?.indexing)}
                  onClick={() => void handleIndexCurrentFolder()}
                >
                  Index current folder
                </button>
                {indexStatus?.indexing ? (
                  <>
                    <button type="button" className="text-button" onClick={() => void handleTogglePauseIndex()}>
                      {indexStatus.paused ? "Resume" : "Pause"}
                    </button>
                    <button type="button" className="text-button" onClick={() => void handleCancelIndex()}>
                      Cancel
                    </button>
                  </>
                ) : (
                  (indexStatus?.scopes.length ?? 0) > 0 && (
                    <button type="button" className="text-button" onClick={() => void handleRebuildIndex()}>
                      Rebuild index
                    </button>
                  )
                )}
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function RecycleBinView({
  onBack,
  onOperationRecorded,
  onNotify,
}: {
  onBack: () => void;
  onOperationRecorded: (op: OperationJobRecord["operation"], outcomes: CopyItemOutcome[], destination?: string) => void;
  onNotify: (message: string) => void;
}) {
  const [listing, setListing] = useState<RecycleBinListing | null>(null);
  const [filterText, setFilterText] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmMode, setConfirmMode] = useState<"purge" | "empty" | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    setError(null);
    setConfirmMode(null);
    void invoke<RecycleBinListing | undefined>("list_recycle_bin_items")
      .then(async (res) => {
        if (res && Array.isArray(res.items)) {
          setListing(res);
          setSelectedIds(new Set());
          return;
        }
        const summary = await invoke<RecycleBinSummary | undefined>("recycle_bin_summary");
        if (summary) {
          setListing({ itemCount: summary.item_count, totalBytes: summary.total_bytes, items: [] });
        } else {
          setListing({ itemCount: 0, totalBytes: 0, items: [] });
        }
      })
      .catch((reason) => setError(readableError(reason)));
  };

  useEffect(refresh, []);

  const filteredItems = useMemo(() => {
    if (!listing) return [];
    const q = filterText.trim().toLowerCase();
    if (!q) return listing.items;
    return listing.items.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.originalPath.toLowerCase().includes(q)
    );
  }, [listing, filterText]);

  async function handleRestore(ids: string[]) {
    if (ids.length === 0 || actionBusy) return;
    setActionBusy(true);
    setConfirmMode(null);
    try {
      const outcomes = await invoke<RecycleBinActionOutcome[]>("restore_recycle_bin_items", { ids });
      onOperationRecorded(
        "RESTORE",
        outcomes.map((o) => ({
          sourcePath: o.id,
          targetPath: o.targetPath,
          status: o.status,
          message: o.message,
        })),
        "Original Locations"
      );
      const restoredCount = outcomes.filter((o) => o.status === "completed").length;
      const conflictCount = outcomes.filter((o) => o.status === "conflict").length;
      if (conflictCount > 0) {
        onNotify(`Restored ${restoredCount} item${restoredCount === 1 ? "" : "s"} (${conflictCount} skipped: item already exists at destination)`);
      } else {
        onNotify(`Restored ${restoredCount} item${restoredCount === 1 ? "" : "s"} to original location`);
      }
      refresh();
    } catch (reason) {
      onNotify(readableError(reason));
    } finally {
      setActionBusy(false);
    }
  }

  async function handlePurge(ids: string[]) {
    if (ids.length === 0 || actionBusy) return;
    setActionBusy(true);
    setConfirmMode(null);
    try {
      const outcomes = await invoke<RecycleBinActionOutcome[]>("delete_recycle_bin_items_permanently", { ids });
      onOperationRecorded(
        "DELETE",
        outcomes.map((o) => ({
          sourcePath: o.name || o.id,
          targetPath: "Permanently Deleted",
          status: o.status,
          message: o.message,
        })),
        "Permanently Deleted"
      );
      const deletedCount = outcomes.filter((o) => o.status === "completed").length;
      onNotify(`Permanently deleted ${deletedCount} item${deletedCount === 1 ? "" : "s"}`);
      refresh();
    } catch (reason) {
      onNotify(readableError(reason));
    } finally {
      setActionBusy(false);
    }
  }

  async function handleEmptyBin() {
    if (actionBusy) return;
    setActionBusy(true);
    setConfirmMode(null);
    try {
      const next = await invoke<RecycleBinListing>("empty_recycle_bin");
      if (next) setListing(next);
      setSelectedIds(new Set());
      onOperationRecorded(
        "DELETE",
        [{ sourcePath: "Windows Recycle Bin", targetPath: "Permanently Deleted", status: "completed", message: "Recycle Bin emptied." }],
        "Permanently Deleted"
      );
      onNotify("Windows Recycle Bin emptied");
    } catch (reason) {
      onNotify(readableError(reason));
    } finally {
      setActionBusy(false);
    }
  }

  const allVisibleSelected =
    filteredItems.length > 0 && filteredItems.every((item) => selectedIds.has(item.id));

  return (
    <section className="recycle-bin-view" aria-label="Recycle Bin">
      <div className="recycle-bin-header">
        <button type="button" className="back-button" onClick={onBack} aria-label="Return to workspace">
          <UiIcon name="back" />
        </button>
        <div>
          <span className="eyebrow">WINDOWS SHELL · SAFE RESTORE</span>
          <h1>Recycle Bin</h1>
          <p>Browse deleted files with original paths, restore safely without overwriting, or purge permanently.</p>
        </div>
        <div className="recycle-bin-header-actions">
          <button type="button" className="inspector-toggle" disabled={actionBusy} onClick={refresh}>
            Refresh
          </button>
          <button
            type="button"
            className="action-btn danger-subtle"
            disabled={actionBusy || !listing || listing.itemCount === 0}
            onClick={() => setConfirmMode((m) => (m === "empty" ? null : "empty"))}
          >
            Empty Recycle Bin
          </button>
        </div>
      </div>

      {confirmMode === "empty" && listing && (
        <div className="cleanup-confirm-box recycle-bin-confirm" role="region" aria-label="Confirm Empty Recycle Bin">
          <div className="cleanup-confirm-row">
            <strong>
              Permanently delete all {listing.itemCount.toLocaleString()} item{listing.itemCount === 1 ? "" : "s"} ({formatBytes(listing.totalBytes)})? This cannot be undone.
            </strong>
            <div className="quicklook-header-actions">
              <button type="button" className="button secondary" onClick={() => setConfirmMode(null)}>Cancel</button>
              <button type="button" className="button primary" disabled={actionBusy} onClick={() => void handleEmptyBin()}>
                {actionBusy ? "Emptying…" : "Confirm Empty Recycle Bin"}
              </button>
            </div>
          </div>
        </div>
      )}

      {error ? (
        <div className="recycle-bin-message" role="alert">{error}</div>
      ) : !listing ? (
        <div className="recycle-bin-message" role="status">Reading Recycle Bin contents…</div>
      ) : (
        <>
          <div className="recycle-bin-toolbar">
            <div className="recycle-bin-pill">
              <span className="recycle-bin-pill-icon"><LocationIcon type="recycle-bin" /></span>
              <strong>{listing.itemCount.toLocaleString()} item{listing.itemCount === 1 ? "" : "s"}</strong>
              <span>· {formatBytes(listing.totalBytes)}</span>
            </div>
            <input
              type="search"
              className="recycle-bin-search"
              aria-label="Filter recycled items"
              placeholder="Filter by filename or original folder…"
              value={filterText}
              onChange={(event) => setFilterText(event.currentTarget.value)}
            />
            {selectedIds.size > 0 && (
              <div className="recycle-bin-selection-actions">
                <button
                  type="button"
                  className="button secondary"
                  disabled={actionBusy}
                  onClick={() => void handleRestore(Array.from(selectedIds))}
                >
                  Restore Selected ({selectedIds.size})
                </button>
                <button
                  type="button"
                  className="action-btn danger-subtle"
                  disabled={actionBusy}
                  onClick={() => setConfirmMode((m) => (m === "purge" ? null : "purge"))}
                >
                  Delete Permanently ({selectedIds.size})
                </button>
              </div>
            )}
          </div>

          {confirmMode === "purge" && selectedIds.size > 0 && (
            <div className="cleanup-confirm-box recycle-bin-confirm" role="region" aria-label="Confirm Permanent Delete">
              <div className="cleanup-confirm-row">
                <strong>
                  Permanently delete {selectedIds.size} selected item{selectedIds.size === 1 ? "" : "s"} from the Recycle Bin?
                </strong>
                <div className="quicklook-header-actions">
                  <button type="button" className="button secondary" onClick={() => setConfirmMode(null)}>Cancel</button>
                  <button
                    type="button"
                    className="button primary"
                    disabled={actionBusy}
                    onClick={() => void handlePurge(Array.from(selectedIds))}
                  >
                    {actionBusy ? "Deleting…" : "Confirm Delete Permanently"}
                  </button>
                </div>
              </div>
            </div>
          )}

          {filteredItems.length === 0 ? (
            <div className="recycle-bin-message">
              {listing.itemCount === 0
                ? "Your Windows Recycle Bin is empty."
                : listing.items.length === 0
                  ? `${listing.itemCount.toLocaleString()} item(s) reported (${formatBytes(listing.totalBytes)}); per-item headers are not available for display.`
                  : "No recycled items match this filter."}
            </div>
          ) : (
            <div className="archive-table-scroll recycle-bin-table-wrap">
              <table className="archive-table">
                <thead>
                  <tr>
                    <th style={{ width: 34 }}>
                      <input
                        type="checkbox"
                        aria-label="Select all recycled items"
                        checked={allVisibleSelected}
                        onChange={() => {
                          setConfirmMode(null);
                          if (allVisibleSelected) {
                            setSelectedIds(new Set());
                          } else {
                            setSelectedIds(new Set(filteredItems.map((i) => i.id)));
                          }
                        }}
                      />
                    </th>
                    <th>Item & Original Location</th>
                    <th>Deleted</th>
                    <th style={{ textAlign: "right" }}>Size</th>
                    <th style={{ textAlign: "right" }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredItems.map((item) => {
                    const checked = selectedIds.has(item.id);
                    return (
                      <tr key={item.id} className={checked ? "selected" : ""}>
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`Select recycled item ${item.name}`}
                            checked={checked}
                            onChange={() => {
                              setConfirmMode(null);
                              setSelectedIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(item.id)) next.delete(item.id);
                                else next.add(item.id);
                                return next;
                              });
                            }}
                          />
                        </td>
                        <td>
                          <div className="archive-entry-path">
                            {item.kind === "directory" ? "[DIR] " : ""}
                            {item.name}
                          </div>
                          <div className="recycle-bin-orig-path" title={item.originalPath}>
                            {item.originalDir || item.drive}
                          </div>
                        </td>
                        <td>{formatDate(item.deletedMs)}</td>
                        <td style={{ textAlign: "right" }}>
                          {item.kind === "directory" && item.sizeBytes === 0 ? "Folder" : formatBytes(item.sizeBytes)}
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <button
                            type="button"
                            className="text-button"
                            disabled={actionBusy}
                            aria-label={`Restore ${item.name}`}
                            onClick={() => void handleRestore([item.id])}
                          >
                            Restore
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

type BrowserPaneProps = {
  messages: UiMessages;
  tabId: number;
  paneId: PaneId;
  initialPath: string | null;
  startLocations: StartLocation[];
  active: boolean;
  splitView: boolean;
  showHidden: boolean;
  diffStatuses?: Map<string, DiffStatus>;
  selectedPaths: string[];
  navigationRequest: NavigationRequest | null;
  customIcons: CustomIconMap;
  nativeIconsMode: NativeIconsMode;
  iconRevision: number;
  internalDrag: InternalDragState | null;
  canAcceptInternalDrop: (destination: string) => boolean;
  onInternalDragStart: (items: Array<{ path: string; name: string }>, paneId: PaneId, sourceFolder: string | null) => void;
  onInternalDragEnd: () => void;
  onInternalDrop: (destination: string, paneId: PaneId, copyMode: boolean) => void;
  onActivate: () => void;
  onPathChange: (path: string | null) => void;
  onEntriesChange?: (entries: Entry[]) => void;
  onRefreshLocations: () => void;
  onDirectoryEntered?: (folderName: string) => void;
  onParentEntered?: () => void;
  onSelect: (primary: Entry, entries: Entry[]) => void;
  onClearSelection: () => void;
  onContextMenu: (event: MouseEvent, entry: Entry) => void;
  onContextMenuAt: (x: number, y: number, entry: Entry) => void;
  onBackgroundContextMenu: (event: MouseEvent, path: string | null) => void;
  onOpen: (entry: Entry) => Promise<void>;
  onQuickLook: (entry: Entry) => void;
  onOpenCommandPalette: () => void;
};

function BrowserPane(props: BrowserPaneProps) {
  const { messages: t, tabId, paneId, initialPath, startLocations, active, splitView, showHidden, diffStatuses, selectedPaths, navigationRequest, customIcons, nativeIconsMode, iconRevision } = props;
  const [path, setPath] = useState<string | null>(initialPath);
  const [pathDraft, setPathDraft] = useState(initialPath ?? "");
  const [editingPath, setEditingPath] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [breadcrumbs, setBreadcrumbs] = useState<Breadcrumb[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [complete, setComplete] = useState(false);
  const [viewportSize, setViewportSize] = useState({ width: 880, height: 640 });
  const [visibleRowRange, setVisibleRowRange] = useState({ startRow: 0, endRow: 45 });
  const [nameFilter, setNameFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [sortKey, setSortKey] = useState<SortKey>("type");
  const [sortDescending, setSortDescending] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("details");
  const [zoomLevel, setZoomLevel] = useState(3);
  const [marquee, setMarquee] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const [paneDropActive, setPaneDropActive] = useState(false);
  const anchorPathRef = useRef<string | null>(null);
  const watchedDirRef = useRef<string | null>(null);
  const typeAheadRef = useRef<{ buffer: string; lastMs: number }>({ buffer: "", lastMs: 0 });
  const listRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const pathInputRef = useRef<HTMLInputElement>(null);
  const marqueeRef = useRef<{ startX: number; startY: number; active: boolean } | null>(null);
  const marqueeCleanupRef = useRef<(() => void) | null>(null);
  const scrollTopRef = useRef(0);
  const scrollRafRef = useRef<number | null>(null);
  const visibleRowRangeRef = useRef(visibleRowRange);
  visibleRowRangeRef.current = visibleRowRange;
  const virtualMetricsRef = useRef<VirtualLayoutMetrics>({
    columns: 1,
    stride: 38,
    overscan: VIRTUAL_OVERSCAN_ROWS,
    totalRows: 0,
    visibleRows: 17,
  });
  const requestId = useRef(0);
  const lastNavigationId = useRef(0);
  const locationHistory = useRef<Array<string | null>>([]);
  const locationHistoryIndex = useRef(-1);
  const selectedSet = useMemo(() => new Set(selectedPaths), [selectedPaths]);

  useEffect(() => {
    props.onEntriesChange?.(entries);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries]);

  useEffect(() => {
    if (editingPath) {
      pathInputRef.current?.focus();
      pathInputRef.current?.select();
    }
  }, [editingPath]);

  useEffect(() => {
    return () => {
      marqueeCleanupRef.current?.();
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const syncViewport = () => {
      const nextWidth = el.clientWidth;
      const nextHeight = el.clientHeight;
      if (nextWidth <= 0 || nextHeight <= 0) return;
      setViewportSize((prev) =>
        Math.abs(prev.width - nextWidth) < 2 && Math.abs(prev.height - nextHeight) < 2
          ? prev
          : { width: nextWidth, height: nextHeight }
      );
    };
    syncViewport();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncViewport);
    observer.observe(el);
    return () => observer.disconnect();
  }, [entries.length, viewMode, zoomLevel]);

  useEffect(() => {
    if (!props.internalDrag) {
      setDropTargetPath(null);
      setPaneDropActive(false);
    }
  }, [props.internalDrag]);

  function rememberLocation(location: string | null) {
    const previous = locationHistory.current[locationHistoryIndex.current];
    if (previous === location) return;
    const next = locationHistory.current.slice(0, locationHistoryIndex.current + 1);
    next.push(location);
    locationHistory.current = next;
    locationHistoryIndex.current = next.length - 1;
  }

  async function loadDirectory(nextPath: string, addToHistory = true, silent = false) {
    if (!nextPath.trim()) return;
    if (nextPath === THIS_PC_PATH) {
      showThisPc(addToHistory);
      return;
    }
    const target = nextPath;
    if (addToHistory) rememberLocation(target);
    const currentRequest = ++requestId.current;
    setPath(target);
    setPathDraft(target);
    setEditingPath(false);
    props.onPathChange(target);
    if (!silent) {
      setEntries([]);
      setBreadcrumbs([]);
      scrollTopRef.current = 0;
      setVisibleRowRange({ startRow: 0, endRow: 45 });
      setComplete(false);
      setError(null);
      setLoading(true);
      anchorPathRef.current = null;
      if (listRef.current) listRef.current.scrollTop = 0;
    }

    const silentBuffer: Entry[] = [];
    const channel = new Channel<StreamEvent>();
    channel.onmessage = (event) => {
      if (currentRequest !== requestId.current) return;
      if (silent) {
        if (event.type === "batch") {
          silentBuffer.push(...event.entries);
        } else {
          setEntries(silentBuffer);
          setComplete(true);
          setLoading(false);
          setError(null);
        }
      } else if (event.type === "batch") {
        setEntries((previous) => event.is_first_batch ? event.entries : [...previous, ...event.entries]);
      } else {
        setComplete(true);
        setLoading(false);
      }
    };

    if (!silent) {
      void invoke<Breadcrumb[]>("path_ancestors", { path: target }).then((segments) => {
        if (currentRequest === requestId.current) setBreadcrumbs(segments);
      }).catch(() => {
        if (currentRequest === requestId.current) setBreadcrumbs([]);
      });
    }
    if (watchedDirRef.current !== target) {
      watchedDirRef.current = target;
      void Promise.resolve(invoke("watch_directory", { paneId, path: target })).catch(() => {});
    }
    try {
      await invoke("list_directory", { path: target, onEvent: channel });
    } catch (reason) {
      if (currentRequest !== requestId.current) return;
      if (!silent) {
        setError(readableError(reason));
        setLoading(false);
      }
    }
  }

  function showHome(addToHistory = true) {
    if (addToHistory) rememberLocation(null);
    requestId.current += 1;
    if (watchedDirRef.current !== null) {
      watchedDirRef.current = null;
      void Promise.resolve(invoke("unwatch_directory", { paneId })).catch(() => {});
    }
    setPath(null);
    setPathDraft("");
    setEditingPath(false);
    props.onPathChange(null);
    setBreadcrumbs([]);
    setEntries(startLocations.filter((location) => location.kind === "shortcut" || location.kind === "drive").map((location) => ({
      name: location.label,
      path: location.path,
      kind: "directory" as const,
      size: typeof location.free_bytes === "number" ? String(location.free_bytes) : null,
      modified_ms: null,
      hidden: false,
    })));
    scrollTopRef.current = 0;
    setVisibleRowRange({ startRow: 0, endRow: 45 });
    setComplete(true);
    setError(null);
    setLoading(false);
    anchorPathRef.current = null;
    if (listRef.current) listRef.current.scrollTop = 0;
  }

  function showThisPc(addToHistory = true) {
    if (addToHistory) rememberLocation(THIS_PC_PATH);
    requestId.current += 1;
    if (watchedDirRef.current !== null) {
      watchedDirRef.current = null;
      void Promise.resolve(invoke("unwatch_directory", { paneId })).catch(() => {});
    }
    setPath(THIS_PC_PATH);
    setPathDraft(THIS_PC_PATH);
    setEditingPath(false);
    props.onPathChange(THIS_PC_PATH);
    setBreadcrumbs([]);
    setEntries([]);
    scrollTopRef.current = 0;
    setVisibleRowRange({ startRow: 0, endRow: 45 });
    setComplete(true);
    setError(null);
    setLoading(false);
    anchorPathRef.current = null;
    if (listRef.current) listRef.current.scrollTop = 0;
  }

  useEffect(() => {
    if (path === null && startLocations.length > 0) {
      setEntries(startLocations.filter((location) => location.kind === "shortcut" || location.kind === "drive").map((location) => ({
        name: location.label,
        path: location.path,
        kind: "directory" as const,
        size: typeof location.free_bytes === "number" ? String(location.free_bytes) : null,
        modified_ms: null,
        hidden: false,
      })));
    }
  }, [startLocations, path]);

  const liveRefreshStateRef = useRef({ path, loading });
  liveRefreshStateRef.current = { path, loading };

  useEffect(() => {
    return () => {
      if (watchedDirRef.current !== null) {
        watchedDirRef.current = null;
        void Promise.resolve(invoke("unwatch_directory", { paneId })).catch(() => {});
      }
    };
  }, [paneId]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void (async () => {
      try {
        const fn = await listen<{ paneId: string; path: string }>("veyra://dir-changed", (event) => {
          const payload = event.payload;
          const current = liveRefreshStateRef.current;
          if (
            !payload ||
            payload.paneId !== paneId ||
            !current.path ||
            current.path === THIS_PC_PATH ||
            current.loading
          ) {
            return;
          }
          if (normalizeFsPath(payload.path) === normalizeFsPath(current.path)) {
            void loadDirectory(current.path, false, true);
          }
        });
        if (disposed) fn();
        else unlisten = fn;
      } catch {
        // Event bridge unavailable in headless test environments
      }
    })();
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId]);

  function moveHistory(direction: -1 | 1) {
    const nextIndex = locationHistoryIndex.current + direction;
    if (nextIndex < 0 || nextIndex >= locationHistory.current.length) return;
    locationHistoryIndex.current = nextIndex;
    const location = locationHistory.current[nextIndex];
    if (location === null) showHome(false);
    else if (location === THIS_PC_PATH) showThisPc(false);
    else if (location !== undefined) void loadDirectory(location, false);
  }

  function goToParent() {
    if (breadcrumbs.length < 2) return;
    const parent = breadcrumbs[breadcrumbs.length - 2];
    if (parent) {
      props.onParentEntered?.();
      void loadDirectory(parent.path);
    }
  }

  function refreshLocation() {
    if (path === null) showHome(false);
    else if (path === THIS_PC_PATH) props.onRefreshLocations();
    else void loadDirectory(path, false);
  }

  useEffect(() => {
    if (initialPath === THIS_PC_PATH) showThisPc();
    else if (initialPath) void loadDirectory(initialPath);
    else showHome();
    return () => { requestId.current += 1; };
    // A pane loads its saved tab path once when mounted; navigation thereafter is event-driven.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!navigationRequest || navigationRequest.tabId !== tabId || navigationRequest.paneId !== paneId || navigationRequest.id === lastNavigationId.current) return;
    lastNavigationId.current = navigationRequest.id;
    if (navigationRequest.path === null) showHome();
    else if (navigationRequest.path === THIS_PC_PATH) showThisPc();
    else void loadDirectory(navigationRequest.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigationRequest?.id]);

  const filteredEntries = useMemo(() => {
    const normalizedName = nameFilter.trim().toLocaleLowerCase();
    const filtered = entries.filter((entry) => {
      if (!showHidden && entry.hidden) return false;
      if (normalizedName && !entry.name.toLocaleLowerCase().includes(normalizedName)) return false;
      if (typeFilter !== "all" && categoryForEntry(entry) !== typeFilter) return false;
      return true;
    });
    if (loading) return filtered;
    const direction = sortDescending ? -1 : 1;
    return filtered.sort((left, right) => {
      if (sortKey === "type") {
        const leftCategory = categoryForEntry(left);
        const rightCategory = categoryForEntry(right);
        if ((leftCategory === "folders") !== (rightCategory === "folders")) {
          return leftCategory === "folders" ? -1 : 1;
        }
        const categoryComparison = TYPE_SORT_ORDER[leftCategory] - TYPE_SORT_ORDER[rightCategory];
        if (categoryComparison !== 0) return categoryComparison * direction;
        return left.name.localeCompare(right.name, undefined, { sensitivity: "base" }) * direction;
      }
      const leftValue = sortKey === "name" ? left.name.toLocaleLowerCase()
        : sortKey === "size" ? Number(left.size ?? 0)
        : left.modified_ms ?? 0;
      const rightValue = sortKey === "name" ? right.name.toLocaleLowerCase()
        : sortKey === "size" ? Number(right.size ?? 0)
        : right.modified_ms ?? 0;
      const comparison = typeof leftValue === "number" && typeof rightValue === "number"
        ? leftValue - rightValue
        : String(leftValue).localeCompare(String(rightValue));
      return comparison * direction;
    });
  }, [entries, loading, nameFilter, showHidden, sortDescending, sortKey, typeFilter]);

  // Continuous viewport virtualization across Details, List, Tiles, and Gallery modes
  const virtualMetrics = useMemo(
    () =>
      computeVirtualLayoutMetrics(
        viewMode,
        zoomLevel,
        viewportSize.width,
        viewportSize.height,
        filteredEntries.length
      ),
    [filteredEntries.length, viewMode, viewportSize.height, viewportSize.width, zoomLevel]
  );
  virtualMetricsRef.current = virtualMetrics;

  useEffect(() => {
    const target = computeTargetRowWindow(scrollTopRef.current, virtualMetrics);
    setVisibleRowRange((prev) =>
      prev.startRow === target.startRow && prev.endRow === target.endRow ? prev : target
    );
  }, [virtualMetrics]);

  const clampedStartRow = Math.min(visibleRowRange.startRow, virtualMetrics.totalRows);
  const clampedEndRow = Math.min(virtualMetrics.totalRows, Math.max(clampedStartRow, visibleRowRange.endRow));
  const virtualStartIndex = clampedStartRow * virtualMetrics.columns;
  const virtualEndIndex = Math.min(filteredEntries.length, clampedEndRow * virtualMetrics.columns);
  const visibleEntries = filteredEntries.slice(virtualStartIndex, virtualEndIndex);
  const topSpacerHeight = clampedStartRow * virtualMetrics.stride;
  const bottomSpacerHeight = Math.max(0, virtualMetrics.totalRows - clampedEndRow) * virtualMetrics.stride;

  function handleListScroll(nextScrollTop: number, clientWidth: number, clientHeight: number) {
    scrollTopRef.current = nextScrollTop;
    if (
      clientWidth > 0 &&
      clientHeight > 0 &&
      (Math.abs(viewportSize.width - clientWidth) >= 2 || Math.abs(viewportSize.height - clientHeight) >= 2)
    ) {
      setViewportSize({ width: clientWidth, height: clientHeight });
    }
    const metrics = virtualMetricsRef.current;
    const currentRange = visibleRowRangeRef.current;
    const viewportStartRow = Math.max(0, Math.floor(nextScrollTop / metrics.stride));
    const viewportEndRow = Math.min(metrics.totalRows, viewportStartRow + metrics.visibleRows + 1);
    const safeMargin = Math.max(2, Math.floor(metrics.overscan / 2));
    const needsTop = currentRange.startRow > 0 && viewportStartRow - currentRange.startRow < safeMargin;
    const needsBottom = currentRange.endRow < metrics.totalRows && currentRange.endRow - viewportEndRow < safeMargin;
    if (!needsTop && !needsBottom) {
      return;
    }

    const commitWindow = () => {
      scrollRafRef.current = null;
      const target = computeTargetRowWindow(scrollTopRef.current, virtualMetricsRef.current);
      setVisibleRowRange((prev) =>
        prev.startRow === target.startRow && prev.endRow === target.endRow ? prev : target
      );
    };

    if (scrollRafRef.current !== null) return;
    if (typeof requestAnimationFrame === "function") {
      scrollRafRef.current = requestAnimationFrame(commitWindow);
    } else {
      commitWindow();
    }
  }

  const paneLabel = paneId === "left" ? "PANE 01" : "PANE 02";
  const selectionBadge = selectedPaths.length > 1 ? ` · ${selectedPaths.length} SELECTED` : "";
  const status = error
    ? "LOCATION UNAVAILABLE"
    : path === THIS_PC_PATH
      ? `${startLocations.filter((l) => l.kind === "drive").length} DRIVES · ${startLocations.filter((l) => l.kind === "shortcut").length} FOLDERS`
      : loading
        ? `READING · ${entries.length.toLocaleString()} FOUND`
        : `${filteredEntries.length.toLocaleString()} ${path === null ? "PLACES" : "ITEMS"}${selectionBadge}`;

  function handleEntryClick(event: MouseEvent<HTMLButtonElement>, entry: Entry) {
    if (event.shiftKey && anchorPathRef.current) {
      const anchorIndex = filteredEntries.findIndex((item) => item.path === anchorPathRef.current);
      const targetIndex = filteredEntries.findIndex((item) => item.path === entry.path);
      if (anchorIndex !== -1 && targetIndex !== -1) {
        const start = Math.min(anchorIndex, targetIndex);
        const end = Math.max(anchorIndex, targetIndex);
        const range = filteredEntries.slice(start, end + 1);
        props.onSelect(entry, range);
        return;
      }
    }
    if (event.ctrlKey || event.metaKey) {
      const current = filteredEntries.filter((item) => selectedSet.has(item.path));
      const exists = selectedSet.has(entry.path);
      const next = exists ? current.filter((item) => item.path !== entry.path) : [...current, entry];
      anchorPathRef.current = entry.path;
      if (next.length > 0) {
        props.onSelect(exists ? next[next.length - 1] : entry, next);
      } else {
        anchorPathRef.current = null;
        props.onClearSelection();
      }
      return;
    }
    anchorPathRef.current = entry.path;
    props.onSelect(entry, [entry]);
  }

  function handleEmptySpaceMouseDown(event: MouseEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest(".entry-row, .entry-tile, button, input, select, a")) return;
    anchorPathRef.current = null;
    props.onClearSelection();
    listRef.current?.focus({ preventScroll: true });

    if (filteredEntries.length === 0 || !listRef.current || !surfaceRef.current) return;
    marqueeCleanupRef.current?.();

    const startX = event.clientX;
    const startY = event.clientY;
    marqueeRef.current = { startX, startY, active: false };

    const handleWindowMouseMove = (moveEvent: globalThis.MouseEvent) => {
      const state = marqueeRef.current;
      const surface = surfaceRef.current;
      const listEl = listRef.current;
      if (!state || !surface || !listEl) return;

      const dx = Math.abs(moveEvent.clientX - state.startX);
      const dy = Math.abs(moveEvent.clientY - state.startY);
      if (!state.active && Math.max(dx, dy) < 4) return;
      state.active = true;

      const selLeft = Math.min(state.startX, moveEvent.clientX);
      const selRight = Math.max(state.startX, moveEvent.clientX);
      const selTop = Math.min(state.startY, moveEvent.clientY);
      const selBottom = Math.max(state.startY, moveEvent.clientY);

      const surfaceRect = surface.getBoundingClientRect();
      const boxLeft = clamp(selLeft - surfaceRect.left, 0, surfaceRect.width);
      const boxTop = clamp(selTop - surfaceRect.top, 0, surfaceRect.height);
      const boxRight = clamp(selRight - surfaceRect.left, 0, surfaceRect.width);
      const boxBottom = clamp(selBottom - surfaceRect.top, 0, surfaceRect.height);
      setMarquee({
        left: boxLeft,
        top: boxTop,
        width: Math.max(0, boxRight - boxLeft),
        height: Math.max(0, boxBottom - boxTop),
      });

      const matchedPaths = new Set<string>();
      const renderedItems = listEl.querySelectorAll<HTMLElement>("[data-entry-path]");
      for (const el of renderedItems) {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        const intersects = rect.right >= selLeft && rect.left <= selRight && rect.bottom >= selTop && rect.top <= selBottom;
        if (intersects) {
          const entryPath = el.dataset.entryPath;
          if (entryPath) matchedPaths.add(entryPath);
        }
      }

      if (matchedPaths.size > 0) {
        const matchedEntries = filteredEntries.filter((item) => matchedPaths.has(item.path));
        if (matchedEntries.length > 0) {
          props.onSelect(matchedEntries[0], matchedEntries);
        }
      } else {
        props.onClearSelection();
      }
    };

    const cleanup = () => {
      window.removeEventListener("mousemove", handleWindowMouseMove);
      window.removeEventListener("mouseup", cleanup);
      marqueeRef.current = null;
      marqueeCleanupRef.current = null;
      setMarquee(null);
    };

    marqueeCleanupRef.current = cleanup;
    window.addEventListener("mousemove", handleWindowMouseMove);
    window.addEventListener("mouseup", cleanup);
  }

  function handleEntryDragStart(event: DragEvent<HTMLButtonElement>, entry: Entry) {
    if (path === null || (entry.kind !== "file" && entry.kind !== "directory")) {
      event.preventDefault();
      return;
    }
    const itemsToDrag =
      selectedSet.has(entry.path) && selectedPaths.length > 1
        ? filteredEntries.filter(
            (item) => selectedSet.has(item.path) && (item.kind === "file" || item.kind === "directory")
          )
        : [entry];
    const normalized = (itemsToDrag.length > 0 ? itemsToDrag : [entry]).map((item) => ({
      path: item.path,
      name: item.name,
    }));
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "copyMove";
      try {
        event.dataTransfer.setData("application/x-veyra-items", JSON.stringify(normalized.map((i) => i.path)));
        event.dataTransfer.setData("text/plain", normalized.map((i) => i.path).join("\n"));
      } catch {
        // Synthetic test events may omit mutable dataTransfer stores
      }
    }
    props.onInternalDragStart(normalized, paneId, path);
  }

  function handleEntryDragEnd() {
    setDropTargetPath(null);
    setPaneDropActive(false);
    props.onInternalDragEnd();
  }

  function handleFolderDragOver(event: DragEvent<HTMLButtonElement>, entry: Entry) {
    if (entry.kind !== "directory" || !props.canAcceptInternalDrop(entry.path)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = event.ctrlKey ? "copy" : "move";
    }
    if (dropTargetPath !== entry.path) setDropTargetPath(entry.path);
    if (paneDropActive) setPaneDropActive(false);
  }

  function handleFolderDragLeave(event: DragEvent<HTMLButtonElement>, entry: Entry) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null) && dropTargetPath === entry.path) {
      setDropTargetPath(null);
    }
  }

  function handleFolderDrop(event: DragEvent<HTMLButtonElement>, entry: Entry) {
    if (entry.kind !== "directory" || !props.canAcceptInternalDrop(entry.path)) return;
    event.preventDefault();
    event.stopPropagation();
    setDropTargetPath(null);
    setPaneDropActive(false);
    props.onInternalDrop(entry.path, paneId, event.ctrlKey);
  }

  function handleEmptySpaceContextMenu(event: MouseEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (target.closest(".entry-row, .entry-tile, button, input, select, a")) return;
    props.onBackgroundContextMenu(event, path);
  }

  function openEntry(entry: Entry) {
    anchorPathRef.current = entry.path;
    props.onSelect(entry, [entry]);
    if (entry.kind === "directory") {
      props.onDirectoryEntered?.(entry.name);
      void loadDirectory(entry.path);
    } else {
      void props.onOpen(entry);
    }
  }

  function scrollEntryIntoView(targetIndex: number, entryPath: string) {
    const listEl = listRef.current;
    if (listEl) {
      const metrics = virtualMetricsRef.current;
      const targetRow = Math.floor(targetIndex / metrics.columns);
      const rowTop = targetRow * metrics.stride;
      const rowBottom = rowTop + metrics.stride;
      const viewHeight = listEl.clientHeight > 0 ? listEl.clientHeight : viewportSize.height;
      let nextScroll = listEl.scrollTop;
      if (rowTop < listEl.scrollTop) {
        nextScroll = rowTop;
      } else if (rowBottom > listEl.scrollTop + viewHeight) {
        nextScroll = rowBottom - viewHeight;
      }
      if (nextScroll !== listEl.scrollTop) {
        listEl.scrollTop = nextScroll;
        scrollTopRef.current = nextScroll;
      }
      const target = computeTargetRowWindow(scrollTopRef.current, metrics);
      setVisibleRowRange((prev) =>
        targetRow < prev.startRow || targetRow >= prev.endRow ? target : prev
      );
    }
    window.requestAnimationFrame?.(() => {
      const escaped =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(entryPath)
          : entryPath.replace(/["\\]/g, "\\$&");
      const btn = listRef.current?.querySelector<HTMLButtonElement>(
        `[data-entry-path="${escaped}"]`
      );
      btn?.focus({ preventScroll: true });
    });
  }

  function selectIndexByKeyboard(targetIndex: number, extendRange = false) {
    if (filteredEntries.length === 0) return;
    const clamped = clamp(targetIndex, 0, filteredEntries.length - 1);
    const nextEntry = filteredEntries[clamped];
    if (!nextEntry) return;
    if (extendRange && anchorPathRef.current) {
      const anchorIndex = filteredEntries.findIndex((item) => item.path === anchorPathRef.current);
      if (anchorIndex !== -1) {
        const start = Math.min(anchorIndex, clamped);
        const end = Math.max(anchorIndex, clamped);
        props.onSelect(nextEntry, filteredEntries.slice(start, end + 1));
        scrollEntryIntoView(clamped, nextEntry.path);
        return;
      }
    }
    anchorPathRef.current = nextEntry.path;
    props.onSelect(nextEntry, [nextEntry]);
    scrollEntryIntoView(clamped, nextEntry.path);
  }

  function handleEntryKeyDown(event: KeyboardEvent<HTMLButtonElement>, entry: Entry) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      if (filteredEntries.length > 0) {
        props.onSelect(entry, filteredEntries);
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      openEntry(entry);
    } else if (event.key === " " && isPreviewable(entry)) {
      event.preventDefault();
      event.stopPropagation();
      props.onSelect(entry, [entry]);
      props.onQuickLook(entry);
    } else if ((event.key === "F10" && event.shiftKey) || event.key === "ContextMenu") {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      props.onContextMenuAt(rect.left + 20, rect.top + 20, entry);
    }
  }

  function resetScrollToTop() {
    scrollTopRef.current = 0;
    if (listRef.current) listRef.current.scrollTop = 0;
    setVisibleRowRange(computeTargetRowWindow(0, virtualMetricsRef.current));
  }

  const entryHandlersRef = useRef({
    onClick: (_event: MouseEvent<HTMLButtonElement>, _entry: Entry) => {},
    onDoubleClick: (_entry: Entry) => {},
    onContextMenu: (_event: MouseEvent<HTMLButtonElement>, _entry: Entry) => {},
    onKeyDown: (_event: KeyboardEvent<HTMLButtonElement>, _entry: Entry) => {},
    onDragStart: (_event: DragEvent<HTMLButtonElement>, _entry: Entry) => {},
    onDragEnd: () => {},
    onDragOver: (_event: DragEvent<HTMLButtonElement>, _entry: Entry) => {},
    onDragLeave: (_event: DragEvent<HTMLButtonElement>, _entry: Entry) => {},
    onDrop: (_event: DragEvent<HTMLButtonElement>, _entry: Entry) => {},
  });
  entryHandlersRef.current = {
    onClick: handleEntryClick,
    onDoubleClick: openEntry,
    onContextMenu: (event, entry) => props.onContextMenu(event, entry),
    onKeyDown: handleEntryKeyDown,
    onDragStart: handleEntryDragStart,
    onDragEnd: handleEntryDragEnd,
    onDragOver: handleFolderDragOver,
    onDragLeave: handleFolderDragLeave,
    onDrop: handleFolderDrop,
  };
  const entryCallbacks = useMemo<EntryItemCallbacks>(
    () => ({
      onClick: (event, entry) => entryHandlersRef.current.onClick(event, entry),
      onDoubleClick: (entry) => entryHandlersRef.current.onDoubleClick(entry),
      onContextMenu: (event, entry) => entryHandlersRef.current.onContextMenu(event, entry),
      onKeyDown: (event, entry) => entryHandlersRef.current.onKeyDown(event, entry),
      onDragStart: (event, entry) => entryHandlersRef.current.onDragStart(event, entry),
      onDragEnd: () => entryHandlersRef.current.onDragEnd(),
      onDragOver: (event, entry) => entryHandlersRef.current.onDragOver(event, entry),
      onDragLeave: (event, entry) => entryHandlersRef.current.onDragLeave(event, entry),
      onDrop: (event, entry) => entryHandlersRef.current.onDrop(event, entry),
    }),
    []
  );

  return (
    <section
      className={`browser-pane ${active ? "pane-active" : ""}`}
      aria-label={paneLabel}
      aria-busy={loading}
      onMouseDown={props.onActivate}
      onKeyDown={(event) => {
        const target = event.target as HTMLElement;
        const isEditable = target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
        if (event.altKey && event.key === "ArrowLeft") {
          event.preventDefault();
          moveHistory(-1);
          return;
        }
        if (event.altKey && event.key === "ArrowRight") {
          event.preventDefault();
          moveHistory(1);
          return;
        }
        if (event.altKey && event.key === "ArrowUp" && !isEditable) {
          event.preventDefault();
          goToParent();
          return;
        }
        if (((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") || (event.altKey && event.key.toLowerCase() === "d")) {
          event.preventDefault();
          setPathDraft(path === THIS_PC_PATH ? "" : (path ?? ""));
          setEditingPath(true);
          return;
        }
        if (isEditable || path === THIS_PC_PATH) return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a" && filteredEntries.length > 0) {
          event.preventDefault();
          props.onSelect(filteredEntries[0], filteredEntries);
          return;
        }
        if (event.key === "Backspace" && !event.ctrlKey && !event.altKey && !event.metaKey) {
          event.preventDefault();
          goToParent();
          return;
        }
        if (filteredEntries.length === 0) return;

        const cols = virtualMetrics.columns;
        const activeIdx = anchorPathRef.current
          ? filteredEntries.findIndex((item) => item.path === anchorPathRef.current)
          : filteredEntries.findIndex((item) => selectedSet.has(item.path));
        const hasCurrent = activeIdx !== -1;

        if (event.key === "ArrowDown") {
          event.preventDefault();
          selectIndexByKeyboard(hasCurrent ? activeIdx + cols : 0, event.shiftKey);
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          selectIndexByKeyboard(hasCurrent ? activeIdx - cols : filteredEntries.length - 1, event.shiftKey);
          return;
        }
        if (event.key === "ArrowRight" && cols > 1) {
          event.preventDefault();
          selectIndexByKeyboard(hasCurrent ? activeIdx + 1 : 0, event.shiftKey);
          return;
        }
        if (event.key === "ArrowLeft" && cols > 1) {
          event.preventDefault();
          selectIndexByKeyboard(hasCurrent ? activeIdx - 1 : 0, event.shiftKey);
          return;
        }
        if (event.key === "Home") {
          event.preventDefault();
          selectIndexByKeyboard(0, event.shiftKey);
          return;
        }
        if (event.key === "End") {
          event.preventDefault();
          selectIndexByKeyboard(filteredEntries.length - 1, event.shiftKey);
          return;
        }
        if (event.key === "PageDown") {
          event.preventDefault();
          const step = Math.max(1, virtualMetrics.visibleRows * cols);
          selectIndexByKeyboard(hasCurrent ? activeIdx + step : step, event.shiftKey);
          return;
        }
        if (event.key === "PageUp") {
          event.preventDefault();
          const step = Math.max(1, virtualMetrics.visibleRows * cols);
          selectIndexByKeyboard(hasCurrent ? activeIdx - step : 0, event.shiftKey);
          return;
        }
        if (
          event.key.length === 1 &&
          event.key !== " " &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.metaKey
        ) {
          const now = Date.now();
          const prev = typeAheadRef.current;
          const nextBuffer = now - prev.lastMs > 800 ? event.key : prev.buffer + event.key;
          typeAheadRef.current = { buffer: nextBuffer, lastMs: now };
          const needle = nextBuffer.toLocaleLowerCase();
          let matchIdx = filteredEntries.findIndex((item) =>
            item.name.toLocaleLowerCase().startsWith(needle)
          );
          if (matchIdx === -1) {
            matchIdx = filteredEntries.findIndex((item) =>
              item.name.toLocaleLowerCase().includes(needle)
            );
          }
          if (matchIdx !== -1) {
            selectIndexByKeyboard(matchIdx, false);
          }
        }
      }}
    >
      <div className="pane-nav-bar">
        <div className="nav-history-group">
          <button className="nav-icon-btn" type="button" aria-label="Go back in location history" title="Back" disabled={locationHistoryIndex.current <= 0} onClick={() => moveHistory(-1)}><UiIcon name="back" /></button>
          <button className="nav-icon-btn" type="button" aria-label="Go forward in location history" title="Forward" disabled={locationHistoryIndex.current >= locationHistory.current.length - 1} onClick={() => moveHistory(1)}><UiIcon name="forward" /></button>
          <button className="nav-icon-btn" type="button" aria-label="Go to parent folder" title="Up to parent folder" disabled={path === null || breadcrumbs.length < 2} onClick={goToParent}><UiIcon name="up" /></button>
          <button className="nav-icon-btn" type="button" aria-label="Refresh location" title="Refresh" onClick={refreshLocation}><UiIcon name="refresh" /></button>
        </div>

        <div className={`address-bar ${editingPath ? "editing" : ""}`}>
          {editingPath ? (
            <form
              className="pane-path-form"
              onSubmit={(event) => {
                event.preventDefault();
                const trimmed = pathDraft.trim();
                setEditingPath(false);
                if (trimmed) void loadDirectory(trimmed);
                else showHome();
              }}
            >
              <input
                ref={pathInputRef}
                aria-label={`${paneLabel} location path`}
                value={pathDraft}
                onChange={(event) => setPathDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setPathDraft(path ?? "");
                    setEditingPath(false);
                  }
                }}
                onBlur={() => setEditingPath(false)}
                placeholder={path === null ? t.home : path === THIS_PC_PATH ? t.thisPc : "Enter a folder path"}
                spellCheck={false}
              />
            </form>
          ) : (
            <div
              className="address-bar-display"
              role="group"
              aria-label={`${paneLabel} breadcrumbs`}
              title="Click empty bar space to type a path (Ctrl+L)"
              onClick={(event) => {
                if ((event.target as HTMLElement).closest("button")) return;
                setPathDraft(path ?? "");
                setEditingPath(true);
              }}
            >
              <div className="address-crumbs">
                <button
                  type="button"
                  className={`crumb ${path === null ? "current" : ""}`}
                  onClick={() => showHome()}
                  title={t.home}
                >
                  {t.home}
                </button>
                {path === THIS_PC_PATH && (
                  <span className="crumb-wrap">
                    <span className="crumb-separator" aria-hidden="true">/</span>
                    <button
                      type="button"
                      className="crumb current"
                      onClick={() => showThisPc()}
                      title={t.thisPc}
                    >
                      {t.thisPc}
                    </button>
                  </span>
                )}
                {breadcrumbs.map((segment, index) => (
                  <span className="crumb-wrap" key={segment.path}>
                    <span className="crumb-separator" aria-hidden="true">/</span>
                    <button
                      type="button"
                      className={`crumb ${index === breadcrumbs.length - 1 ? "current" : ""}`}
                      onClick={() => void loadDirectory(segment.path)}
                      title={segment.path}
                    >
                      {segment.name}
                    </button>
                  </span>
                ))}
              </div>
              <button
                type="button"
                className="address-edit-btn"
                aria-label={`Edit ${paneLabel} path`}
                title="Edit path (Ctrl+L)"
                onClick={() => {
                  setPathDraft(path ?? "");
                  setEditingPath(true);
                }}
              >
                <UiIcon name="edit" />
              </button>
            </div>
          )}
        </div>

        {splitView && (
          <span className={`pane-badge ${active ? "active" : ""}`}>
            {paneLabel}{active ? " · ACTIVE" : ""}
          </span>
        )}
      </div>

      <div className="pane-tools-bar">
        <div className="filter-tools">
          <div className="filter-input-wrap">
            <UiIcon name="search" />
            <input className="name-filter" type="search" aria-label="Filter by name" placeholder={t.filterNamesPlaceholder} value={nameFilter} onChange={(event) => { setNameFilter(event.currentTarget.value); resetScrollToTop(); }} />
          </div>
          <select aria-label="Filter by type" value={typeFilter} onChange={(event) => { setTypeFilter(event.currentTarget.value as TypeFilter); resetScrollToTop(); }}>
            <option value="all">{t.allTypes}</option><option value="folders">{t.typeFolders}</option><option value="images">{t.typeImages}</option><option value="documents">{t.typeDocuments}</option><option value="audio">{t.typeAudio}</option><option value="video">{t.typeVideo}</option><option value="archives">{t.typeArchives}</option><option value="applications">{t.typeApplications}</option><option value="other">{t.typeOther}</option>
          </select>
          <select aria-label="Sort items by" value={sortKey} onChange={(event) => setSortKey(event.currentTarget.value as SortKey)}><option value="name">{t.sortName}</option><option value="type">{t.sortType}</option><option value="modified">{t.sortDate}</option><option value="size">{t.sortSize}</option></select>
          <button className="sort-direction" type="button" aria-label={sortDescending ? "Sort ascending" : "Sort descending"} title={sortDescending ? "Descending" : "Ascending"} onClick={() => setSortDescending((descending) => !descending)}><UiIcon name={sortDescending ? "sort-desc" : "sort-asc"} /></button>
        </div>
        <div className="pane-tools">
          <div className="view-switch" role="group" aria-label="Content layout">
            <button type="button" aria-label="Details view" className={viewMode === "details" ? "active" : ""} aria-pressed={viewMode === "details"} onClick={() => setViewMode("details")} title="Details view"><UiIcon name="view-details" /></button>
            <button type="button" aria-label="List view" className={viewMode === "list" ? "active" : ""} aria-pressed={viewMode === "list"} onClick={() => setViewMode("list")} title="List view"><UiIcon name="view-list" /></button>
            <button type="button" aria-label="Tiles view" className={viewMode === "tiles" ? "active" : ""} aria-pressed={viewMode === "tiles"} onClick={() => setViewMode("tiles")} title="Tiles view"><UiIcon name="view-tiles" /></button>
            <button type="button" aria-label="Gallery view" className={viewMode === "gallery" ? "active" : ""} aria-pressed={viewMode === "gallery"} onClick={() => setViewMode("gallery")} title="Gallery view"><UiIcon name="view-gallery" /></button>
          </div>
          <div className="zoom-control" aria-label="View zoom">
            <button type="button" aria-label="Zoom out" title="Zoom out" disabled={zoomLevel === 0} onClick={() => setZoomLevel((level) => Math.max(0, level - 1))}>−</button>
            <span>{VIEW_ZOOMS[zoomLevel]}%</span>
            <button type="button" aria-label="Zoom in" title="Zoom in" disabled={zoomLevel === VIEW_ZOOMS.length - 1} onClick={() => setZoomLevel((level) => Math.min(VIEW_ZOOMS.length - 1, level + 1))}>+</button>
          </div>
        </div>
      </div>
      <div className={`surface-heading ${viewMode !== "details" || path === THIS_PC_PATH ? "hidden" : ""}`}><span>{t.colName}</span><span>{t.colType}</span><span>{t.colSize}</span><span className="modified-column">{t.colModified}</span></div>
      <div
        ref={surfaceRef}
        className={`pane-surface ${paneDropActive ? "is-drop-target" : ""}`}
        onMouseDown={handleEmptySpaceMouseDown}
        onContextMenu={handleEmptySpaceContextMenu}
        onDragOver={(event) => {
          if (!path || path === THIS_PC_PATH || !props.canAcceptInternalDrop(path)) return;
          event.preventDefault();
          if (event.dataTransfer) {
            event.dataTransfer.dropEffect = event.ctrlKey ? "copy" : "move";
          }
          if (!paneDropActive) setPaneDropActive(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setPaneDropActive(false);
          }
        }}
        onDrop={(event) => {
          if (!path || path === THIS_PC_PATH || !props.canAcceptInternalDrop(path)) return;
          event.preventDefault();
          setPaneDropActive(false);
          setDropTargetPath(null);
          props.onInternalDrop(path, paneId, event.ctrlKey);
        }}
      >
        {path === THIS_PC_PATH ? (
          <div className="this-pc-view" role="region" aria-label={t.thisPc}>
            <div className="this-pc-header">
              <div>
                <span className="eyebrow">{t.thisPcEyebrow}</span>
                <h1>{t.thisPc}</h1>
              </div>
              <button type="button" className="inspector-toggle" onClick={props.onRefreshLocations}>
                <UiIcon name="refresh" /> <span>{t.refreshDrives}</span>
              </button>
            </div>
            <div className="this-pc-section">
              <div className="this-pc-section-title">{t.foldersSection} ({startLocations.filter((l) => l.kind === "shortcut").length})</div>
              <div className="this-pc-folders-grid">
                {startLocations.filter((loc) => loc.kind === "shortcut").map((loc) => (
                  <button
                    key={loc.path}
                    type="button"
                    className="this-pc-folder-card"
                    title={loc.path}
                    onClick={() => void loadDirectory(loc.path)}
                    onContextMenu={(event) => {
                      const entryObj: Entry = {
                        name: loc.label,
                        path: loc.path,
                        kind: "directory",
                        size: null,
                        modified_ms: null,
                      };
                      props.onContextMenu(event, entryObj);
                    }}
                  >
                    <span className="this-pc-folder-icon">
                      <LocationIcon type={locationVisualType(loc.label)} />
                    </span>
                    <span className="this-pc-folder-copy">
                      <strong>{loc.label}</strong>
                      <small>{loc.path}</small>
                    </span>
                  </button>
                ))}
              </div>
            </div>
            <div className="this-pc-section">
              <div className="this-pc-section-title">{t.devicesAndDrives} ({startLocations.filter((l) => l.kind === "drive").length})</div>
              <div className="this-pc-drives-grid">
                {startLocations.filter((loc) => loc.kind === "drive").map((drive) => {
                  const hasSpace = typeof drive.total_bytes === "number" && drive.total_bytes > 0 && typeof drive.free_bytes === "number";
                  const usedBytes = hasSpace ? Math.max(0, drive.total_bytes! - drive.free_bytes!) : 0;
                  const usedPercent = hasSpace ? Math.min(100, Math.max(0, Math.round((usedBytes / drive.total_bytes!) * 100))) : 0;
                  const meterTone = usedPercent >= 90 ? "danger" : usedPercent >= 80 ? "warn" : "";
                  const titleText = driveDisplayTitle(drive);
                  return (
                    <button
                      key={drive.path}
                      type="button"
                      className="this-pc-drive-card"
                      title={`${titleText} — ${drive.path}`}
                      onClick={() => void loadDirectory(drive.path)}
                      onContextMenu={(event) => {
                        const driveEntry: Entry = {
                          name: titleText,
                          path: drive.path,
                          kind: "directory",
                          size: typeof drive.free_bytes === "number" ? String(drive.free_bytes) : null,
                          modified_ms: null,
                        };
                        props.onContextMenu(event, driveEntry);
                      }}
                    >
                      <div className="this-pc-drive-top">
                        <span className="this-pc-drive-icon">
                          <LocationIcon type="drive" />
                        </span>
                        <div className="this-pc-drive-meta">
                          <div className="this-pc-drive-title-row">
                            <strong>{titleText}</strong>
                            {drive.file_system && <span className="this-pc-fs-pill">{drive.file_system}</span>}
                          </div>
                          <span className="this-pc-drive-kind">{driveTypeLabel(drive.drive_type)}</span>
                        </div>
                      </div>
                      {hasSpace && (
                        <>
                          <div className="this-pc-drive-bar" aria-hidden="true">
                            <span className={`this-pc-drive-fill ${meterTone}`} style={{ width: `${usedPercent}%` }} />
                          </div>
                          <div className="this-pc-drive-space">
                            <span>{formatBytes(drive.free_bytes!)} free of {formatBytes(drive.total_bytes!)}</span>
                            <span>{usedPercent}% used</span>
                          </div>
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : error ? <div className="state-block error-state" role="alert"><span className="state-code">READ ERROR</span><strong>Could not open this location</strong><span>{error}</span><div className="confirm-actions" style={{ marginTop: 8 }}><button className="text-button" type="button" onClick={() => path && void loadDirectory(path)}>{t.retry}</button><button className="text-button" type="button" onClick={() => showThisPc()}>{t.goToThisPc}</button></div></div>
          : loading && entries.length === 0 ? <div className="state-block" role="status"><span className="scanline" /><strong>{path === null ? "Preparing Home" : "Reading location"}</strong><span>{path === null ? "Finding your folders and drives…" : "Waiting for the first entries…"}</span></div>
          : filteredEntries.length ? <div
              className={`entry-list mode-${viewMode} zoom-${zoomLevel}`}
              ref={listRef}
              tabIndex={-1}
              role="list"
              aria-label={`${paneLabel} files and folders`}
              onScroll={(event) =>
                handleListScroll(
                  event.currentTarget.scrollTop,
                  event.currentTarget.clientWidth,
                  event.currentTarget.clientHeight
                )
              }
            >
            <div
              className="entry-stage"
              style={
                {
                  paddingTop: topSpacerHeight,
                  paddingBottom: bottomSpacerHeight,
                  "--grid-cols": virtualMetrics.columns,
                } as CSSProperties
              }
            >
              {visibleEntries.map((entry) => (
                <EntryListItem
                  key={entry.path}
                  entry={entry}
                  viewMode={viewMode}
                  isSelected={selectedSet.has(entry.path)}
                  isDropTarget={entry.kind === "directory" && dropTargetPath === entry.path}
                  canDrag={path !== null && (entry.kind === "file" || entry.kind === "directory")}
                  isHome={path === null}
                  diffStatus={diffStatuses?.get(entry.path)}
                  customIcon={customIcons[normalizeIconPath(entry.path)]}
                  nativeIconsMode={nativeIconsMode}
                  iconRevision={iconRevision}
                  callbacks={entryCallbacks}
                />
              ))}
            </div>
          </div>
          : complete && entries.length ? <div className="state-block"><span className="state-code">NO MATCHES</span><strong>{t.noMatches}</strong><span>Adjust the name or type filter to see more items.</span><button className="text-button" type="button" onClick={() => { setNameFilter(""); setTypeFilter("all"); resetScrollToTop(); }}>{t.clearFilters}</button></div>
          : complete ? <div className="state-block"><span className="state-code">0 {path === null ? "PLACES" : "ENTRIES"}</span><strong>{path === null ? "No common folders found" : t.folderEmpty}</strong><span>{path === null ? "Use the sidebar or Command Palette to jump anywhere." : "Choose another location or return to its parent."}</span><button className="text-button" type="button" onClick={() => path === null ? props.onOpenCommandPalette() : breadcrumbs.length > 1 && void loadDirectory(breadcrumbs[breadcrumbs.length - 2].path)}>{path === null ? "Open Command Palette" : t.goToParent}</button></div>
          : null}
        {marquee && <div className="marquee-box" style={marquee} aria-hidden="true" />}
        {loading && entries.length > 0 && <div className="stream-status" role="status"><span className="pulse-dot" />Reading more · {entries.length.toLocaleString()} found</div>}
      </div>
      <footer className="pane-status"><span>{status}</span><span>{path === THIS_PC_PATH ? t.thisPc : path ? `${filteredEntries.length.toLocaleString()} of ${entries.length.toLocaleString()}` : t.home}</span></footer>
    </section>
  );
}

function Inspector({
  messages: t,
  selection,
  open,
  customIcon,
  nativeIconsMode,
  iconRevision,
  onClose,
  onOpen,
  onQuickLook,
  onConvert,
  onRename,
  onChangeIcon,
  onReveal,
  onOpenTerminal,
  onResizeStart,
  onResetSize,
}: {
  messages: UiMessages;
  selection: Selection | null;
  open: boolean;
  customIcon?: CustomIconSpec;
  nativeIconsMode: NativeIconsMode;
  iconRevision: number;
  onClose: () => void;
  onOpen: (entry: Entry) => Promise<void>;
  onQuickLook: (entry: Entry) => void;
  onConvert: (entry: Entry) => void;
  onRename: () => void;
  onChangeIcon: (entry: Entry) => void;
  onReveal: (path: string) => void;
  onOpenTerminal: (path: string) => void;
  onResizeStart: (event: MouseEvent) => void;
  onResetSize: () => void;
}) {
  const [preview, setPreview] = useState<PreviewState>({ kind: "idle" });
  const [checksum, setChecksum] = useState<FileChecksum | null>(null);
  const [checksumLoading, setChecksumLoading] = useState(false);
  const [checksumError, setChecksumError] = useState<string | null>(null);
  const [expectedHash, setExpectedHash] = useState("");
  const [folderSizeInfo, setFolderSizeInfo] = useState<{
    totalBytes: number;
    totalFiles: number;
    totalDirs: number;
    skippedEntries: number;
    truncated: boolean;
  } | null>(null);
  const [folderSizeLoading, setFolderSizeLoading] = useState(false);

  const entry = selection?.entry;
  const activeEntryPathRef = useRef<string | undefined>(entry?.path);
  activeEntryPathRef.current = entry?.path;
  const selectedCount = selection?.entries.length ?? 0;
  const previewKind = entry ? getPreviewKind(entry.name) : "unsupported";

  useEffect(() => {
    setChecksum(null);
    setChecksumLoading(false);
    setChecksumError(null);
    setExpectedHash("");
    setFolderSizeInfo(null);
    setFolderSizeLoading(false);
  }, [entry?.path]);

  async function calculateFolderSize() {
    if (!entry || entry.kind !== "directory" || folderSizeLoading) return;
    const targetPath = entry.path;
    setFolderSizeLoading(true);
    try {
      const report = await invoke<{
        totalBytes: number;
        totalFiles: number;
        totalDirs: number;
        skippedEntries?: number;
        truncated?: boolean;
      }>("analyze_folder_space", { path: targetPath });
      if (activeEntryPathRef.current !== targetPath) return;
      if (report && typeof report.totalBytes === "number") {
        setFolderSizeInfo({
          totalBytes: report.totalBytes,
          totalFiles: report.totalFiles ?? 0,
          totalDirs: report.totalDirs ?? 0,
          skippedEntries: report.skippedEntries ?? 0,
          truncated: Boolean(report.truncated),
        });
      }
    } catch {
      if (activeEntryPathRef.current === targetPath) {
        setFolderSizeInfo(null);
      }
    } finally {
      if (activeEntryPathRef.current === targetPath) {
        setFolderSizeLoading(false);
      }
    }
  }

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    if (!open || !entry) {
      setPreview({ kind: "idle" });
      return () => {};
    }
    if (entry.kind === "directory") {
      setPreview({ kind: "folder" });
      return () => {};
    }
    if (previewKind === "unsupported") {
      setPreview({ kind: "unsupported" });
      return () => {};
    }
    if (previewKind === "pdf" || previewKind === "audio" || previewKind === "video" || previewKind === "archive") {
      const label = previewKind === "archive"
        ? "Archive"
        : previewKind === "pdf"
          ? "PDF Document"
          : previewKind === "audio"
            ? "Audio File"
            : "Video File";
      setPreview({ kind: "rich", formatLabel: label });
      return () => {};
    }

    setPreview({ kind: "loading" });
    const load = async () => {
      try {
        if (previewKind === "text") {
          const result = await invoke<{ content: string; truncated: boolean }>("read_text_preview", { path: entry.path });
          if (!cancelled) {
            setPreview({
              kind: "text",
              ...result,
              label: textFormatLabel(entry.name),
            });
          }
        } else {
          const bytes = await invoke<ArrayBuffer>("read_image_preview", { path: entry.path });
          if (cancelled) return;
          objectUrl = URL.createObjectURL(new Blob([bytes], { type: getMimeType(entry.name) }));
          setPreview({ kind: "image", url: objectUrl });
        }
      } catch (reason) {
        if (!cancelled) setPreview({ kind: "error", message: readableError(reason) });
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [entry?.path, entry?.name, previewKind, open]);

  async function calculateChecksum() {
    if (!entry || entry.kind !== "file" || checksumLoading) return;
    setChecksumLoading(true);
    setChecksumError(null);
    try {
      const result = await invoke<FileChecksum>("compute_file_checksum", { path: entry.path });
      setChecksum(result);
    } catch (reason) {
      setChecksumError(readableError(reason));
    } finally {
      setChecksumLoading(false);
    }
  }

  const normalizedExpected = expectedHash.trim().toLowerCase();
  const hashMatches = checksum && normalizedExpected.length > 0
    ? checksum.digest.toLowerCase() === normalizedExpected
    : null;

  return <aside className={`inspector ${open ? "open" : "collapsed"}`} aria-label="Preview and details" aria-hidden={!open}>
    {open && (
      <div
        className="resize-handle resize-handle-inspector"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize preview panel"
        title="Drag to resize · Double-click to reset"
        onMouseDown={onResizeStart}
        onDoubleClick={onResetSize}
      />
    )}
    <header className="inspector-header">
      <div>
        <span className="eyebrow">{selectedCount > 1 ? `INSPECTOR · ${selectedCount} SELECTED` : "INSPECTOR"}</span>
        <strong>{entry?.name ?? t.noSelection}</strong>
      </div>
      <button type="button" className="icon-button" aria-label="Close inspector" onClick={onClose}><UiIcon name="close" /></button>
    </header>
    <div className="inspector-body">
    <section className="inspector-section">
      <h2 className="inspector-section-title">{t.preview}</h2>
      <div className={`preview-stage preview-${preview.kind}`}>
      {!entry ? <div className="preview-placeholder"><span className="preview-mark"><UiIcon name="preview" /></span><strong>{t.preview}</strong><span>Select a text, Markdown, code, PDF, archive, media, or image file to inspect it here.</span></div>
        : preview.kind === "loading" ? <div className="preview-placeholder" role="status"><span className="scanline" /><strong>Preparing preview</strong><span>Reading a bounded preview from disk…</span></div>
        : preview.kind === "text" ? <div className="text-preview"><div className="preview-caption">{preview.label}{preview.truncated ? " · FIRST 512 KB" : ""}</div><pre>{preview.content || "(Empty text file)"}</pre></div>
        : preview.kind === "image" ? <div className="image-preview"><img src={preview.url} alt={entry.name} /><div className="preview-caption">{entry.name}</div></div>
        : preview.kind === "rich" ? <div className="preview-placeholder"><span className="preview-mark"><UiIcon name="preview" /></span><strong>{preview.formatLabel}</strong><span>Press Space or open Quick Look to inspect this file inline.</span><button className="text-button" type="button" onClick={() => onQuickLook(entry)}>{previewKind === "archive" ? "Browse archive" : "Open Quick Look"}</button></div>
        : preview.kind === "folder" ? <div className="preview-placeholder"><span className="preview-mark">▰</span><strong>Folder</strong><span>Open it in either pane to browse its contents.</span></div>
        : preview.kind === "error" ? <div className="preview-placeholder error-state" role="alert"><strong>Preview unavailable</strong><span>{preview.message}</span><button className="text-button" type="button" onClick={() => void onOpen(entry)}>Open in default app</button></div>
        : <div className="preview-placeholder"><span className="preview-mark">▤</span><strong>No inline preview</strong><span>Open this item with its default app.</span><button className="text-button" type="button" onClick={() => void onOpen(entry)}>Open in default app</button></div>}
      </div>
    </section>
    <section className="inspector-section details-list">
      <h2 className="inspector-section-title">{t.detailsTitle}</h2>
      {entry ? <>
        <div className="details-icon">
          <FileIcon
            entry={entry}
            customIcon={customIcon}
            nativeIconsMode={nativeIconsMode}
            iconRevision={iconRevision}
          />
        </div>
        <dl>
          <dt>{t.nameLabel}</dt><dd title={entry.name}>{entry.name}</dd>
          <dt>{t.typeLabel}</dt><dd>{entry.kind}</dd>
          <dt>{t.sizeLabel}</dt>
          <dd title={entry.kind === "directory" ? "Click Calculate to measure total folder size on demand." : undefined}>
            {entry.kind === "directory" ? (
              folderSizeInfo ? (
                <span>
                  {formatBytes(folderSizeInfo.totalBytes)} ({folderSizeInfo.totalFiles.toLocaleString()} files)
                  {folderSizeInfo.truncated ? " · partial" : ""}
                  {folderSizeInfo.skippedEntries > 0
                    ? ` · ${folderSizeInfo.skippedEntries.toLocaleString()} skipped`
                    : ""}
                </span>
              ) : (
                <span className="inspector-folder-size-row">
                  <span>{t.notCalculated}</span>
                  <button
                    type="button"
                    className="text-button"
                    disabled={folderSizeLoading}
                    onClick={() => void calculateFolderSize()}
                  >
                    {folderSizeLoading ? t.scanning : t.calculate}
                  </button>
                </span>
              )
            ) : entry.size === null ? (
              "Unavailable"
            ) : (
              formatSize(entry.size)
            )}
          </dd>
          <dt>{t.modifiedLabel}</dt><dd>{formatDate(entry.modified_ms)}</dd>
          {entry.hidden && <><dt>Attributes</dt><dd>Hidden</dd></>}
          <dt>{t.pathLabel}</dt><dd className="detail-path">{entry.path}</dd>
        </dl>
        <div className="inspector-actions-row">
          <button className="button secondary inspector-open" type="button" onClick={() => void onOpen(entry)}>{entry.kind === "directory" ? t.openFolder : t.open}</button>
          {isPreviewable(entry) && (
            <button className="button secondary inspector-open" type="button" onClick={() => onQuickLook(entry)}>
              {previewKind === "archive" ? t.browseArchive : t.quickLook}
            </button>
          )}
          <button className="button secondary inspector-open" type="button" onClick={() => onConvert(entry)}>{t.convertToEllipsis}</button>
          <button className="button secondary inspector-open" type="button" onClick={onRename}>{t.rename}</button>
          <button className="button secondary inspector-open" type="button" onClick={() => onChangeIcon(entry)}>Change icon</button>
          <button className="button secondary inspector-open" type="button" onClick={() => onReveal(entry.path)}>{t.revealShort}</button>
          <button className="button secondary inspector-open" type="button" onClick={() => onOpenTerminal(entry.path)}>{t.terminalShort}</button>
        </div>
        {entry.kind === "file" && (
          <div className="checksum-panel">
            <div className="checksum-header">
              <span className="eyebrow">{t.integrityHeading}</span>
              {!checksum && (
                <button
                  type="button"
                  className="text-button"
                  disabled={checksumLoading}
                  onClick={() => void calculateChecksum()}
                >
                  {checksumLoading ? t.hashing : t.verifyChecksum}
                </button>
              )}
            </div>
            {checksumError && <p className="checksum-error" role="alert">{checksumError}</p>}
            {checksum && (
              <div className="checksum-result">
                <code className="checksum-digest" title={checksum.digest}>{checksum.digest}</code>
                <input
                  type="text"
                  className="checksum-compare-input"
                  aria-label="Compare expected BLAKE3 hash"
                  placeholder="Paste expected hash to compare…"
                  value={expectedHash}
                  onChange={(event) => setExpectedHash(event.currentTarget.value)}
                  spellCheck={false}
                />
                {hashMatches !== null && (
                  <div className={`checksum-match-badge ${hashMatches ? "match" : "mismatch"}`} role="status">
                    {hashMatches ? "✓ HASH MATCH" : "✕ HASH MISMATCH"}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </> : <p className="inspector-empty">Select an item to see its properties.</p>}
    </section>
    </div>
  </aside>;
}

type EntryItemCallbacks = {
  onClick: (event: MouseEvent<HTMLButtonElement>, entry: Entry) => void;
  onDoubleClick: (entry: Entry) => void;
  onContextMenu: (event: MouseEvent<HTMLButtonElement>, entry: Entry) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, entry: Entry) => void;
  onDragStart: (event: DragEvent<HTMLButtonElement>, entry: Entry) => void;
  onDragEnd: () => void;
  onDragOver: (event: DragEvent<HTMLButtonElement>, entry: Entry) => void;
  onDragLeave: (event: DragEvent<HTMLButtonElement>, entry: Entry) => void;
  onDrop: (event: DragEvent<HTMLButtonElement>, entry: Entry) => void;
};

const EntryListItem = memo(function EntryListItem({
  entry,
  viewMode,
  isSelected,
  isDropTarget,
  canDrag,
  isHome,
  diffStatus,
  customIcon,
  nativeIconsMode,
  iconRevision,
  callbacks,
}: {
  entry: Entry;
  viewMode: ViewMode;
  isSelected: boolean;
  isDropTarget: boolean;
  canDrag: boolean;
  isHome: boolean;
  diffStatus: DiffStatus | undefined;
  customIcon?: CustomIconSpec;
  nativeIconsMode: NativeIconsMode;
  iconRevision: number;
  callbacks: EntryItemCallbacks;
}) {
  return (
    <div className="entry-item-wrap" role="listitem">
      {viewMode === "details" || viewMode === "list" ? (
        <button
          type="button"
          data-entry-path={entry.path}
          draggable={canDrag}
          className={`entry-row ${viewMode === "list" ? "list-row" : ""} ${isSelected ? "selected" : ""} ${isDropTarget ? "is-drop-target" : ""} ${entry.hidden ? "entry-hidden" : ""}`}
          aria-selected={isSelected}
          onClick={(event) => callbacks.onClick(event, entry)}
          onDoubleClick={() => callbacks.onDoubleClick(entry)}
          onContextMenu={(event) => callbacks.onContextMenu(event, entry)}
          onKeyDown={(event) => callbacks.onKeyDown(event, entry)}
          onDragStart={(event) => callbacks.onDragStart(event, entry)}
          onDragEnd={callbacks.onDragEnd}
          onDragOver={(event) => callbacks.onDragOver(event, entry)}
          onDragLeave={(event) => callbacks.onDragLeave(event, entry)}
          onDrop={(event) => callbacks.onDrop(event, entry)}
        >
          <span className="entry-name">
            <FileIcon
              entry={entry}
              className="entry-glyph"
              customIcon={customIcon}
              nativeIconsMode={nativeIconsMode}
              iconRevision={iconRevision}
            />
            <span className="entry-text" title={entry.name}>{entry.name}</span>
            {entry.hidden && <span className="hidden-badge">HIDDEN</span>}
            {diffStatus && (
              <span className={`diff-badge diff-${diffStatus}`}>
                {diffStatus === "unique" ? "ONLY HERE" : diffStatus === "modified" ? "DIFFERENT" : "MATCH"}
              </span>
            )}
          </span>
          {viewMode === "details" && (
            <>
              <span className="entry-type">{entry.kind === "file" ? categoryForEntry(entry) : entry.kind}</span>
              <span
                className="entry-size"
                title={
                  entry.kind === "directory"
                    ? "Folder totals are not calculated. Veyra lists one level without recursively scanning inside folders."
                    : undefined
                }
              >
                {entry.size === null ? "—" : isHome ? `${formatSize(entry.size)} free` : formatSize(entry.size)}
              </span>
              <span className="entry-modified modified-column">{formatDate(entry.modified_ms)}</span>
            </>
          )}
        </button>
      ) : (
        <button
          type="button"
          data-entry-path={entry.path}
          draggable={canDrag}
          className={`entry-tile ${viewMode === "tiles" ? "compact-tile" : "gallery-tile"} ${isSelected ? "selected" : ""} ${isDropTarget ? "is-drop-target" : ""} ${entry.hidden ? "entry-hidden" : ""}`}
          aria-selected={isSelected}
          onClick={(event) => callbacks.onClick(event, entry)}
          onDoubleClick={() => callbacks.onDoubleClick(entry)}
          onContextMenu={(event) => callbacks.onContextMenu(event, entry)}
          onKeyDown={(event) => callbacks.onKeyDown(event, entry)}
          onDragStart={(event) => callbacks.onDragStart(event, entry)}
          onDragEnd={callbacks.onDragEnd}
          onDragOver={(event) => callbacks.onDragOver(event, entry)}
          onDragLeave={(event) => callbacks.onDragLeave(event, entry)}
          onDrop={(event) => callbacks.onDrop(event, entry)}
        >
          {viewMode === "gallery" && entry.kind === "file" && getPreviewKind(entry.name) === "image" ? (
            <Thumbnail entry={entry} />
          ) : (
            <span className="tile-icon">
              <FileIcon
                entry={entry}
                customIcon={customIcon}
                nativeIconsMode={nativeIconsMode}
                iconRevision={iconRevision}
              />
            </span>
          )}
          <span className="tile-copy">
            <span className="tile-name" title={entry.name}>{entry.name}</span>
            <span className="tile-meta">
              {entry.kind === "file" ? `${categoryForEntry(entry)} · ${formatSize(entry.size ?? "0")}` : entry.kind}
              {diffStatus ? ` · ${diffStatus.toUpperCase()}` : ""}
            </span>
          </span>
        </button>
      )}
    </div>
  );
});

const MAX_THUMBNAIL_CACHE = 120;
const MAX_CONCURRENT_THUMBNAILS = 4;
const thumbnailUrlCache = new Map<string, string>();
const thumbnailQueue: Array<() => void> = [];
let activeThumbnailLoads = 0;

function getCachedThumbnail(path: string): string | undefined {
  const hit = thumbnailUrlCache.get(path);
  if (hit !== undefined) {
    thumbnailUrlCache.delete(path);
    thumbnailUrlCache.set(path, hit);
  }
  return hit;
}

function setCachedThumbnail(path: string, url: string) {
  const existing = thumbnailUrlCache.get(path);
  if (existing && existing !== url) {
    URL.revokeObjectURL(existing);
  }
  thumbnailUrlCache.delete(path);
  thumbnailUrlCache.set(path, url);
  while (thumbnailUrlCache.size > MAX_THUMBNAIL_CACHE) {
    const oldestKey = thumbnailUrlCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestUrl = thumbnailUrlCache.get(oldestKey);
    thumbnailUrlCache.delete(oldestKey);
    if (oldestUrl) URL.revokeObjectURL(oldestUrl);
  }
}

function enqueueThumbnailLoad(task: () => Promise<void>) {
  const run = () => {
    activeThumbnailLoads += 1;
    void task().finally(() => {
      activeThumbnailLoads = Math.max(0, activeThumbnailLoads - 1);
      const next = thumbnailQueue.shift();
      if (next) next();
    });
  };
  if (activeThumbnailLoads < MAX_CONCURRENT_THUMBNAILS) {
    run();
  } else {
    thumbnailQueue.push(run);
  }
}

function Thumbnail({ entry }: { entry: Entry }) {
  const container = useRef<HTMLSpanElement>(null);
  const [source, setSource] = useState<string | null>(() => getCachedThumbnail(entry.path) ?? null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const cached = getCachedThumbnail(entry.path);
    if (cached) {
      setSource(cached);
      return;
    }
    let cancelled = false;
    let visible = false;
    let loading = false;
    let didFail = false;
    const element = container.current;
    if (!element) return;
    const load = () => {
      if (cancelled || loading || didFail) return;
      const again = getCachedThumbnail(entry.path);
      if (again) {
        setSource(again);
        return;
      }
      loading = true;
      enqueueThumbnailLoad(async () => {
        if (cancelled || !visible) {
          loading = false;
          return;
        }
        try {
          const bytes = await invoke<ArrayBuffer>("read_image_thumbnail", { path: entry.path });
          if (cancelled) return;
          const objectUrl = URL.createObjectURL(new Blob([bytes], { type: getMimeType(entry.name) }));
          setCachedThumbnail(entry.path, objectUrl);
          if (!cancelled) setSource(objectUrl);
        } catch {
          didFail = true;
          if (!cancelled) setFailed(true);
        } finally {
          loading = false;
        }
      });
    };

    if (typeof IntersectionObserver === "undefined") {
      visible = true;
      load();
      return () => {
        cancelled = true;
      };
    }
    const observer = new IntersectionObserver(
      (records) => {
        visible = records.some((record) => record.isIntersecting);
        if (visible) {
          load();
        }
      },
      { root: element.closest(".entry-list"), rootMargin: "120px" }
    );
    observer.observe(element);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [entry.name, entry.path]);

  return (
    <span className={`tile-thumb ${failed ? "failed" : ""}`} ref={container}>
      {source ? (
        <img src={source} alt="" decoding="async" loading="lazy" />
      ) : (
        <span className="thumb-placeholder" aria-hidden="true">
          {failed ? "×" : "◫"}
        </span>
      )}
    </span>
  );
}

function isPreviewable(entry: Entry) {
  return entry.kind === "file" && getPreviewKind(entry.name) !== "unsupported";
}

function getPreviewKind(name: string) {
  return getRichPreviewKind(name);
}

function textFormatLabel(name: string): string {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "md" || extension === "markdown") return "MARKDOWN";
  if (extension === "json") return "JSON";
  if (extension === "toml") return "TOML";
  if (extension === "yaml" || extension === "yml") return "YAML";
  if (extension === "rs") return "RUST SOURCE";
  if (extension === "ts" || extension === "tsx") return "TYPESCRIPT";
  if (extension === "js" || extension === "jsx") return "JAVASCRIPT";
  if (extension === "css") return "STYLESHEET";
  if (extension === "html" || extension === "xml") return "MARKUP";
  if (extension === "py") return "PYTHON";
  if (extension === "csv") return "CSV DATA";
  return "PLAIN TEXT";
}

type UiIconName =
  | "command"
  | "sun"
  | "moon"
  | "palette"
  | "operations"
  | "shelf"
  | "split"
  | "sync"
  | "diff"
  | "preview"
  | "back"
  | "forward"
  | "up"
  | "refresh"
  | "edit"
  | "search"
  | "view-details"
  | "view-list"
  | "view-tiles"
  | "view-gallery"
  | "sort-asc"
  | "sort-desc"
  | "plus"
  | "close";

function UiIcon({ name }: { name: UiIconName }) {
  return (
    <svg className="ui-svg" viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false">
      {name === "command" ? (
        <path d="M7.5 7.5V5.75a1.75 1.75 0 1 0-1.75 1.75H7.5Zm5 0V5.75a1.75 1.75 0 1 1 1.75 1.75H12.5Zm-5 5v1.75A1.75 1.75 0 1 1 5.75 12.5H7.5Zm5 0v1.75a1.75 1.75 0 1 0 1.75-1.75H12.5ZM7.5 7.5h5v5h-5v-5Z" />
      ) : name === "sun" ? (
        <>
          <circle cx="10" cy="10" r="3.25" />
          <path d="M10 2.75v1.75m0 11v1.75M4.87 4.87l1.24 1.24m7.78 7.78 1.24 1.24M2.75 10H4.5m11 0h1.75M4.87 15.13l1.24-1.24m7.78-7.78 1.24-1.24" />
        </>
      ) : name === "moon" ? (
        <path d="M15.8 12.4A6.2 6.2 0 0 1 7.6 4.2a6.25 6.25 0 1 0 8.2 8.2Z" />
      ) : name === "palette" ? (
        <>
          <path d="M10 3.25a6.75 6.75 0 1 0 0 13.5c.95 0 1.45-.65 1.45-1.35 0-.42-.16-.8-.42-1.1-.26-.3-.41-.65-.41-1.05 0-.82.68-1.45 1.53-1.45h1.55a3.05 3.05 0 0 0 3.05-3.05C16.75 5.65 13.72 3.25 10 3.25Z" />
          <circle cx="6.75" cy="9.25" r="0.85" fill="currentColor" stroke="none" />
          <circle cx="9.25" cy="6.6" r="0.85" fill="currentColor" stroke="none" />
          <circle cx="12.5" cy="7.2" r="0.85" fill="currentColor" stroke="none" />
        </>
      ) : name === "operations" ? (
        <>
          <circle cx="10" cy="10" r="6.75" />
          <path d="M10 6.25v4l2.75 1.65" />
        </>
      ) : name === "shelf" ? (
        <>
          <rect x="3.5" y="3.5" width="13" height="13" rx="2" />
          <path d="M3.5 11.75h3.6l1.35 1.75h3.1l1.35-1.75h3.6" />
        </>
      ) : name === "split" ? (
        <>
          <rect x="3.25" y="4.25" width="13.5" height="11.5" rx="2" />
          <path d="M10 4.25v11.5" />
        </>
      ) : name === "sync" ? (
        <path d="M8.5 11.5 11.5 8.5M7 9l-2 2a2.8 2.8 0 0 0 4 4l2-2m2-4 2-2a2.8 2.8 0 0 0-4-4l-2 2" />
      ) : name === "diff" ? (
        <path d="M4.25 7.25h11.5m-3-2.75 3 2.75-3 2.75M15.75 12.75H4.25m3-2.75-3 2.75 3 2.75" />
      ) : name === "preview" ? (
        <>
          <rect x="3.25" y="4.25" width="13.5" height="11.5" rx="2" />
          <path d="M12.25 4.25v11.5" />
        </>
      ) : name === "back" ? (
        <path d="M15.5 10H4.75m4-4L4.5 10l4.25 4" />
      ) : name === "forward" ? (
        <path d="M4.5 10h10.75m-4-4L15.5 10l-4.25 4" />
      ) : name === "up" ? (
        <path d="M10 15.5V4.75m-4 4L10 4.5l4 4.25" />
      ) : name === "refresh" ? (
        <path d="M15.75 10a5.75 5.75 0 1 1-1.45-3.8m.2-2.2v2.45h-2.45" />
      ) : name === "edit" ? (
        <path d="m13.5 4.25 2.25 2.25-8.5 8.5H5v-2.25l8.5-8.5Z" />
      ) : name === "search" ? (
        <>
          <circle cx="9" cy="9" r="4.75" />
          <path d="m12.5 12.5 3.5 3.5" />
        </>
      ) : name === "view-details" ? (
        <path d="M4 5.5h12M4 10h12M4 14.5h12" />
      ) : name === "view-list" ? (
        <path d="M7.5 5.5h8.5M7.5 10h8.5M7.5 14.5h8.5M4 5.5h.75M4 10h.75M4 14.5h.75" />
      ) : name === "view-tiles" ? (
        <>
          <rect x="3.75" y="4.5" width="5.25" height="4.5" rx="1" />
          <rect x="11" y="4.5" width="5.25" height="4.5" rx="1" />
          <rect x="3.75" y="11" width="5.25" height="4.5" rx="1" />
          <rect x="11" y="11" width="5.25" height="4.5" rx="1" />
        </>
      ) : name === "view-gallery" ? (
        <>
          <rect x="3.75" y="3.75" width="5.25" height="5.25" rx="1" />
          <rect x="11" y="3.75" width="5.25" height="5.25" rx="1" />
          <rect x="3.75" y="11" width="5.25" height="5.25" rx="1" />
          <rect x="11" y="11" width="5.25" height="5.25" rx="1" />
        </>
      ) : name === "sort-asc" ? (
        <path d="M10 15V5m-3.5 3.5L10 5l3.5 3.5" />
      ) : name === "sort-desc" ? (
        <path d="M10 5v10m-3.5-3.5L10 15l3.5-3.5" />
      ) : name === "plus" ? (
        <path d="M10 4.5v11M4.5 10h11" />
      ) : (
        <path d="m5.5 5.5 9 9m0-9-9 9" />
      )}
    </svg>
  );
}

function fileVisualType(entry: Entry): string {
  if (entry.kind === "directory") return "folder";
  if (entry.kind === "link") return "shortcut";
  if (entry.kind !== "file") return "other";
  const extension = entry.name.split(".").pop()?.toLowerCase() ?? "";
  if (["png", "jpg", "jpeg", "gif", "bmp", "webp", "svg", "tif", "tiff", "ico"].includes(extension)) return "image";
  if (extension === "pdf") return "pdf";
  if (["xls", "xlsx", "ods", "csv"].includes(extension)) return "spreadsheet";
  if (["ppt", "pptx", "odp"].includes(extension)) return "presentation";
  if (["mp3", "wav", "flac", "aac", "ogg", "m4a", "wma"].includes(extension)) return "audio";
  if (["mp4", "mkv", "avi", "mov", "webm", "wmv", "m4v"].includes(extension)) return "video";
  if (["zip", "7z", "rar", "tar", "gz", "bz2", "xz"].includes(extension)) return "archive";
  if (["exe", "msi", "msix", "bat", "cmd", "lnk", "appx"].includes(extension)) return "application";
  if (["js", "jsx", "ts", "tsx", "rs", "py", "java", "c", "cpp", "h", "css", "html", "xml", "json", "yaml", "yml", "toml", "sh"].includes(extension)) return "code";
  if (["txt", "md", "rtf", "doc", "docx", "odt"].includes(extension)) return "document";
  return "file";
}

const MAX_NATIVE_ICON_CACHE = 256;
const nativeIconCache = new Map<string, string>();
const nativeIconQueue: Array<() => void> = [];
let activeNativeIconLoads = 0;

function getCachedNativeIcon(key: string): string | undefined {
  const hit = nativeIconCache.get(key);
  if (hit !== undefined) {
    nativeIconCache.delete(key);
    nativeIconCache.set(key, hit);
  }
  return hit;
}

function setCachedNativeIcon(key: string, url: string) {
  const existing = nativeIconCache.get(key);
  if (existing && existing !== url) {
    URL.revokeObjectURL(existing);
  }
  nativeIconCache.delete(key);
  nativeIconCache.set(key, url);
  while (nativeIconCache.size > MAX_NATIVE_ICON_CACHE) {
    const oldestKey = nativeIconCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestUrl = nativeIconCache.get(oldestKey);
    nativeIconCache.delete(oldestKey);
    if (oldestUrl) URL.revokeObjectURL(oldestUrl);
  }
}

function invalidateNativeIconCache(targetPath: string) {
  const norm = normalizeIconPath(targetPath);
  for (const key of Array.from(nativeIconCache.keys())) {
    if (key.includes(norm)) {
      const url = nativeIconCache.get(key);
      nativeIconCache.delete(key);
      if (url) URL.revokeObjectURL(url);
    }
  }
}

function enqueueNativeIconLoad(task: () => Promise<void>) {
  const run = () => {
    activeNativeIconLoads += 1;
    void task().finally(() => {
      activeNativeIconLoads = Math.max(0, activeNativeIconLoads - 1);
      const next = nativeIconQueue.shift();
      if (next) next();
    });
  };
  if (activeNativeIconLoads < MAX_CONCURRENT_THUMBNAILS) {
    run();
  } else {
    nativeIconQueue.push(run);
  }
}

function FileIcon({
  entry,
  className = "",
  customIcon,
  nativeIconsMode = "apps-and-custom",
  iconRevision = 0,
}: {
  entry: Entry;
  className?: string;
  customIcon?: CustomIconSpec;
  nativeIconsMode?: NativeIconsMode;
  iconRevision?: number;
}) {
  const customFilePath = customIcon?.kind === "file" ? customIcon.filePath : null;
  const fetchNative = !customIcon && shouldFetchNativeIcon(entry, nativeIconsMode);
  const cacheKey = customFilePath
    ? `custom:${customFilePath}:${iconRevision}`
    : fetchNative
      ? `native:${normalizeIconPath(entry.path)}:${iconRevision}`
      : null;

  const [imgSrc, setImgSrc] = useState<string | null>(() =>
    cacheKey ? getCachedNativeIcon(cacheKey) ?? null : null
  );

  useEffect(() => {
    if (!cacheKey) {
      setImgSrc(null);
      return;
    }
    const hit = getCachedNativeIcon(cacheKey);
    if (hit) {
      setImgSrc(hit);
      return;
    }
    setImgSrc(null);
    let cancelled = false;
    enqueueNativeIconLoad(async () => {
      if (cancelled) return;
      try {
        const command = customFilePath ? "read_custom_icon_file" : "read_native_icon";
        const pathArg = customFilePath ?? entry.path;
        const result = await invoke<unknown>(command, { path: pathArg });
        if (cancelled) return;
        let bytes: ArrayBuffer | Uint8Array | null = null;
        if (result instanceof ArrayBuffer && result.byteLength > 0) {
          bytes = result;
        } else if (ArrayBuffer.isView(result) && result.byteLength > 0) {
          bytes = new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
        }
        if (!bytes) return;
        const mime = customFilePath?.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "image/png";
        let blobPart: BlobPart;
        if (bytes instanceof ArrayBuffer) {
          blobPart = bytes;
        } else {
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          blobPart = copy;
        }
        const objectUrl = URL.createObjectURL(new Blob([blobPart], { type: mime }));
        setCachedNativeIcon(cacheKey, objectUrl);
        if (!cancelled) setImgSrc(objectUrl);
      } catch {
        // Fallback to Veyra vector icon seamlessly
      }
    });
    return () => {
      cancelled = true;
    };
  }, [cacheKey, customFilePath, entry.path]);

  if (customIcon?.kind === "preset") {
    const preset = findPresetIcon(customIcon.presetId);
    if (preset) {
      return (
        <svg
          className={`file-icon custom-preset-icon ${className}`}
          viewBox="0 0 24 24"
          fill="none"
          stroke={customIcon.color}
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
          dangerouslySetInnerHTML={{ __html: preset.svgPaths }}
        />
      );
    }
  }

  if (imgSrc) {
    return (
      <img
        className={`file-icon native-file-icon ${className}`}
        src={imgSrc}
        alt=""
        aria-hidden="true"
        draggable={false}
      />
    );
  }

  const type = fileVisualType(entry);
  return <svg className={`file-icon ${className}`} data-visual={type} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
    {type === "folder" ? <path className="icon-outline" d="M2.75 6.75h7l2 2h9.5v9.5a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2zM2.75 8.75h18.5" />
      : type === "shortcut" ? <><path className="icon-outline" d="M5 3.75h9l5 5v11.5H5zM14 3.75v5h5" /><path className="icon-accent" d="M9 15h7m-3-3 3 3-3 3" /></>
      : <><path className="icon-outline" d="M5 2.75h9l5 5v13.5H5zM14 2.75v5h5" />
        {type === "image" ? <><circle className="icon-accent-fill" cx="10" cy="11" r="1.5" /><path className="icon-accent" d="m7 17 3.2-3.5 2.2 2 2.1-2.4L17 17z" /></>
          : type === "pdf" ? <text className="icon-accent-text" x="12" y="15.5" textAnchor="middle">PDF</text>
          : type === "spreadsheet" ? <path className="icon-accent" d="M8 10h8m-8 3h8m-8 3h8m-5-6v6m3-6v6" />
          : type === "presentation" ? <><rect className="icon-accent" x="8" y="10" width="8" height="5" /><path className="icon-accent" d="M12 15v3m-3 0h6" /></>
          : type === "audio" ? <path className="icon-accent" d="M8 12v4m3-7v10m3-13v16m3-12v8" />
          : type === "video" ? <><rect className="icon-accent" x="8" y="10" width="8" height="6" /><path className="icon-accent-fill" d="m11 11.5 3 1.5-3 1.5z" /></>
          : type === "archive" ? <><path className="icon-accent" d="M12 9v9m-1.5-7.5h3M10.5 14h3m-3 2.5h3" /><path className="icon-outline" d="M8 8.5h8" /></>
          : type === "application" ? <><rect className="icon-accent" x="8" y="10" width="8" height="7" /><path className="icon-accent" d="M8 12h8m-5-2v7" /></>
          : type === "code" ? <path className="icon-accent" d="m10.5 10.5-2 2 2 2m3-4 2 2-2 2" />
          : <path className="icon-accent" d="M8 11h8m-8 3h8m-8 3h5" />}
      </>}
  </svg>;
}

type LocationVisualType = "home" | "this-pc" | "desktop" | "documents" | "downloads" | "pictures" | "music" | "videos" | "drive" | "recycle-bin" | "folder";

function locationVisualType(label: string): LocationVisualType {
  switch (label.toLocaleLowerCase()) {
    case "desktop": return "desktop";
    case "documents": return "documents";
    case "downloads": return "downloads";
    case "pictures": return "pictures";
    case "music": return "music";
    case "videos": return "videos";
    default: return "folder";
  }
}

function LocationIcon({ type }: { type: LocationVisualType }) {
  return <svg className="location-svg" data-location={type} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
    {type === "home" ? <path d="m3.5 10 8.5-7 8.5 7v10a1 1 0 0 1-1 1h-5.5v-6h-4v6H4.5a1 1 0 0 1-1-1z" />
      : type === "this-pc" ? <><rect x="2.75" y="3.5" width="18.5" height="12.5" rx="1.75" /><path d="M8.5 20h7M12 16v4" /></>
      : type === "recycle-bin" ? <><path d="M4.5 7.5h15m-13.5 0 1 13h10l1-13M9 7.5V4h6v3.5" /><path d="M10 10.5v7m4-7v7" /></>
      : type === "drive" ? <><rect x="2.75" y="5" width="18.5" height="14" rx="1.5" /><path d="M4.5 15.5h15m-2.5 2h.01m2 0h.01" /></>
      : type === "desktop" ? <><rect x="2.75" y="3.5" width="18.5" height="13" rx="1.25" /><path d="M12 16.5v4m-4 0h8" /></>
      : type === "documents" ? <><path d="M5 3.5h9l5 5v12H5zM14 3.5v5h5" /><path d="M8 12h8m-8 3h8" /></>
      : type === "downloads" ? <><path d="M12 3.5v11m-4-4 4 4 4-4" /><path d="M4 15.5v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4" /></>
      : type === "pictures" ? <><rect x="3" y="4.5" width="18" height="15" rx="1.5" /><circle cx="8.5" cy="9" r="1.5" /><path d="m4.5 17 5-4.5 3.5 3 3-3 4.5 4.5" /></>
      : type === "music" ? <><path d="M10 18V5l10-2v13" /><circle cx="7" cy="18" r="3" /><circle cx="17" cy="16" r="3" /></>
      : type === "videos" ? <><rect x="2.75" y="5.5" width="13.5" height="13" rx="1.5" /><path d="m16.25 10 5-3v10l-5-3z" /></>
      : <path d="M2.75 6.75h7l2 2h9.5v9.5a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2zM2.75 8.75h18.5" />}
  </svg>;
}

function categoryForEntry(entry: Entry): TypeFilter {
  if (entry.kind === "directory") return "folders";
  if (entry.kind !== "file") return "other";
  const extension = entry.name.split(".").pop()?.toLowerCase() ?? "";
  if (["png", "jpg", "jpeg", "gif", "bmp", "webp", "svg", "tif", "tiff", "ico"].includes(extension)) return "images";
  if (["txt", "md", "rtf", "pdf", "doc", "docx", "odt", "xls", "xlsx", "ppt", "pptx", "csv", "json", "xml", "html", "css", "js", "ts", "rs"].includes(extension)) return "documents";
  if (["mp3", "wav", "flac", "aac", "ogg", "m4a", "wma"].includes(extension)) return "audio";
  if (["mp4", "mkv", "avi", "mov", "webm", "wmv", "m4v"].includes(extension)) return "video";
  if (["zip", "7z", "rar", "tar", "gz", "bz2", "xz"].includes(extension)) return "archives";
  if (["exe", "msi", "msix", "bat", "cmd", "lnk", "appx"].includes(extension)) return "applications";
  return "other";
}

function basename(path: string) {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function readableError(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message;
  if (typeof reason === "object" && reason !== null && "message" in reason && typeof (reason as ReadError).message === "string") return (reason as ReadError).message!;
  if (typeof reason === "string") {
    try {
      const parsed = JSON.parse(reason) as ReadError | string | null;
      if (typeof parsed === "string" && parsed.trim()) return parsed;
      if (typeof parsed === "object" && parsed !== null && parsed.message) return parsed.message;
    } catch { /* Keep generic bridge errors below. */ }
    if (reason.trim()) return reason.slice(0, 300);
  }
  return "This action could not be completed. Check the location and access permissions, then try again.";
}

function formatSize(value: string): string {
  const bytes = Number(value);
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function formatBytes(value: number): string {
  return formatSize(String(value));
}

const MEDIUM_DATE_FORMATTER = (() => {
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
  } catch {
    return null;
  }
})();
const FORMATTED_DATE_CACHE = new Map<number, string>();

function formatDate(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const cached = FORMATTED_DATE_CACHE.get(value);
  if (cached !== undefined) return cached;
  const formatted = MEDIUM_DATE_FORMATTER
    ? MEDIUM_DATE_FORMATTER.format(new Date(value))
    : new Date(value).toLocaleDateString();
  if (FORMATTED_DATE_CACHE.size >= 4000) {
    FORMATTED_DATE_CACHE.clear();
  }
  FORMATTED_DATE_CACHE.set(value, formatted);
  return formatted;
}

export default App;
