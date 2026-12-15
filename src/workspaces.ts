export type WorkspaceTabSnapshot = {
  id: number;
  label: string;
  leftPath: string | null;
  rightPath: string | null;
  splitView: boolean;
};

export type WorkspacePinnedLocation = {
  label: string;
  path: string;
};

export type VeyraWorkspace = {
  id: string;
  name: string;
  color: string;
  activeTabId: number;
  tabs: WorkspaceTabSnapshot[];
  pinnedLocations: WorkspacePinnedLocation[];
};

export type WorkspaceStore = {
  activeId: string;
  workspaces: VeyraWorkspace[];
};

export const WORKSPACES_STORAGE_KEY = "veyra_workspaces_v1";

export const WORKSPACE_COLORS = [
  "#8b5cf6",
  "#3b82f6",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#ec4899",
] as const;

function sanitizeTab(raw: unknown, fallbackId: number): WorkspaceTabSnapshot | null {
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as Partial<WorkspaceTabSnapshot>;
  return {
    id: typeof candidate.id === "number" ? candidate.id : fallbackId,
    label: typeof candidate.label === "string" && candidate.label.trim() ? candidate.label : "Home",
    leftPath: typeof candidate.leftPath === "string" ? candidate.leftPath : null,
    rightPath: typeof candidate.rightPath === "string" ? candidate.rightPath : null,
    splitView: Boolean(candidate.splitView),
  };
}

function sanitizePin(raw: unknown): WorkspacePinnedLocation | null {
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as Partial<WorkspacePinnedLocation>;
  if (typeof candidate.label !== "string" || typeof candidate.path !== "string") return null;
  return { label: candidate.label, path: candidate.path };
}

export function loadWorkspaceStore(
  fallbackTabs: WorkspaceTabSnapshot[],
  fallbackPins: WorkspacePinnedLocation[]
): WorkspaceStore {
  const defaultTabs = fallbackTabs.length > 0
    ? fallbackTabs
    : [{ id: 1, label: "Home", leftPath: null, rightPath: null, splitView: false }];
  const defaultWorkspace: VeyraWorkspace = {
    id: "ws-default",
    name: "Default",
    color: WORKSPACE_COLORS[0],
    activeTabId: defaultTabs[0].id,
    tabs: defaultTabs,
    pinnedLocations: fallbackPins,
  };

  try {
    const raw = localStorage.getItem(WORKSPACES_STORAGE_KEY);
    if (!raw) {
      return { activeId: defaultWorkspace.id, workspaces: [defaultWorkspace] };
    }
    const parsed = JSON.parse(raw) as Partial<WorkspaceStore>;
    if (!parsed || !Array.isArray(parsed.workspaces) || parsed.workspaces.length === 0) {
      return { activeId: defaultWorkspace.id, workspaces: [defaultWorkspace] };
    }
    const sanitized = parsed.workspaces
      .map((item, idx): VeyraWorkspace | null => {
        if (typeof item !== "object" || item === null) return null;
        const candidate = item as Partial<VeyraWorkspace>;
        const tabs = Array.isArray(candidate.tabs)
          ? candidate.tabs
              .map((t, tIdx) => sanitizeTab(t, tIdx + 1))
              .filter((t): t is WorkspaceTabSnapshot => t !== null)
          : [];
        const safeTabs = tabs.length > 0 ? tabs : defaultTabs;
        const pins = Array.isArray(candidate.pinnedLocations)
          ? candidate.pinnedLocations
              .map(sanitizePin)
              .filter((p): p is WorkspacePinnedLocation => p !== null)
          : [];
        const activeTabId =
          typeof candidate.activeTabId === "number" && safeTabs.some((t) => t.id === candidate.activeTabId)
            ? candidate.activeTabId
            : safeTabs[0].id;
        return {
          id: typeof candidate.id === "string" && candidate.id ? candidate.id : `ws-${idx + 1}`,
          name: typeof candidate.name === "string" && candidate.name.trim() ? candidate.name.trim() : `Workspace ${idx + 1}`,
          color: typeof candidate.color === "string" && candidate.color ? candidate.color : WORKSPACE_COLORS[idx % WORKSPACE_COLORS.length],
          activeTabId,
          tabs: safeTabs,
          pinnedLocations: pins,
        };
      })
      .filter((w): w is VeyraWorkspace => w !== null);

    if (sanitized.length === 0) {
      return { activeId: defaultWorkspace.id, workspaces: [defaultWorkspace] };
    }

    const activeId =
      typeof parsed.activeId === "string" && sanitized.some((w) => w.id === parsed.activeId)
        ? parsed.activeId
        : sanitized[0].id;

    return { activeId, workspaces: sanitized };
  } catch {
    return { activeId: defaultWorkspace.id, workspaces: [defaultWorkspace] };
  }
}

export function saveWorkspaceStore(store: WorkspaceStore) {
  try {
    localStorage.setItem(WORKSPACES_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Graceful fallback when localStorage is unavailable
  }
}

export function createWorkspaceEntry(
  name: string,
  tabs: WorkspaceTabSnapshot[],
  pinnedLocations: WorkspacePinnedLocation[],
  existingCount: number
): VeyraWorkspace {
  const safeTabs = tabs.length > 0
    ? tabs.map((t) => ({ ...t }))
    : [{ id: 1, label: "Home", leftPath: null, rightPath: null, splitView: false }];
  return {
    id: `ws-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim(),
    color: WORKSPACE_COLORS[existingCount % WORKSPACE_COLORS.length],
    activeTabId: safeTabs[0].id,
    tabs: safeTabs,
    pinnedLocations: pinnedLocations.map((p) => ({ ...p })),
  };
}
