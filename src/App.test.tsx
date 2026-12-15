import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  open: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  dragDropHandler: { current: null as ((event: { payload: { type: string; paths?: string[]; position?: { x: number; y: number } } }) => void) | null },
}));

type DirectoryEvent =
  | {
      type: "batch";
      entries: Array<{ name: string; path: string; kind: string; size: number | string | null; modified_ms: number | null; custom_shell_icon?: boolean }>;
      is_first_batch: boolean;
      total_so_far: number;
    }
  | { type: "complete"; total_entries: number };

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    constructor(public onmessage: (event: DirectoryEvent) => void) {}
  },
  invoke: mocks.invoke,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
    onDragDropEvent: vi.fn(async (handler: (event: { payload: { type: string; paths?: string[] } }) => void) => {
      mocks.dragDropHandler.current = handler;
      return () => {
        if (mocks.dragDropHandler.current === handler) mocks.dragDropHandler.current = null;
      };
    }),
  }),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.open }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openPath: vi.fn() }));

import App, { computeAdaptiveMenuPosition } from "./App";

describe("Veyra directory browsing", () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    document.documentElement.dir = "ltr";
    document.documentElement.lang = "en";
    document.documentElement.style.fontSize = "";
    mocks.open.mockResolvedValue("C:\\Veyra-fixture");
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
        { label: "C:", path: "C:\\", kind: "drive" },
      ];
      if (command === "path_ancestors") return [
        { name: "C:", path: "C:\\" },
        { name: "Veyra-fixture", path: "C:\\Veyra-fixture" },
      ];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "notes.txt", path: "C:\\Veyra-fixture\\notes.txt", kind: "file", size: 18, modified_ms: null },
            { name: "archive", path: "C:\\Veyra-fixture\\archive", kind: "directory", size: null, modified_ms: null },
          ],
          is_first_batch: true,
          total_so_far: 2,
        });
        channel.onmessage({ type: "complete", total_entries: 2 });
        return undefined;
      }
      return undefined;
    });
  });

  it("opens a Home view with common folders and drives without listing the profile root", async () => {
    render(<App />);

    expect(await screen.findByRole("button", { name: "Home" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Documents" }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByRole("button", { name: "C:" }).length).toBeGreaterThanOrEqual(1);
    expect(mocks.invoke).toHaveBeenCalledWith("start_locations");
    expect(mocks.invoke).not.toHaveBeenCalledWith("list_directory", expect.objectContaining({ path: "C:\\Users\\Fixture" }));
  });

  it("shows the selected folder's entries after the user navigates to a folder", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Click on Documents in the sidebar rail
    const documentsButton = await screen.findByRole("button", { name: "Documents" });
    await user.click(documentsButton);

    expect(await screen.findByText("notes.txt")).toBeTruthy();
    expect(screen.getByText("archive")).toBeTruthy();
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("list_directory", expect.objectContaining({ path: "C:\\Users\\Fixture\\Documents" })));
  });

  it("shows an empty state only after a successful empty listing", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "list_directory") {
        (args?.onEvent as { onmessage: (event: DirectoryEvent) => void }).onmessage({ type: "complete", total_entries: 0 });
        return undefined;
      }
      return undefined;
    });
    const user = userEvent.setup();
    render(<App />);

    const documentsButton = await screen.findByRole("button", { name: "Documents" });
    await user.click(documentsButton);

    expect(await screen.findByText("This folder is empty")).toBeTruthy();
  });

  it("shows a read error instead of presenting a failed read as empty", async () => {
    mocks.invoke.mockImplementation(async (command) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "list_directory") {
        throw JSON.stringify({ code: "permission_denied", message: "Windows denied access to this location." });
      }
      return undefined;
    });
    const user = userEvent.setup();
    render(<App />);

    const documentsButton = await screen.findByRole("button", { name: "Documents" });
    await user.click(documentsButton);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("This folder is empty")).toBeNull();
    expect(screen.getByText("Windows denied access to this location.")).toBeTruthy();
  });

  it("keeps an explicit loading state until the stream reports completion", async () => {
    mocks.invoke.mockImplementation((command) => {
      if (command === "start_locations") return Promise.resolve([
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ]);
      if (command === "path_ancestors") return Promise.resolve([]);
      if (command === "recycle_bin_summary") return Promise.resolve({ item_count: 0, total_bytes: 0 });
      if (command === "copy_recovery_items") return Promise.resolve([]);
      if (command === "list_directory") {
        return new Promise(() => {}); // never resolves
      }
      return Promise.resolve(undefined);
    });
    const user = userEvent.setup();
    render(<App />);

    const documentsButton = await screen.findByRole("button", { name: "Documents" });
    await user.click(documentsButton);

    expect(await screen.findByText("Waiting for the first entries…")).toBeTruthy();
    expect(screen.getByText("Reading location")).toBeTruthy();
  });

  it("opens the theme customizer and allows selecting themes and accents", async () => {
    const user = userEvent.setup();
    render(<App />);

    const themeButton = await screen.findByRole("button", { name: /theme/i });
    await user.click(themeButton);

    expect(await screen.findByRole("dialog", { name: /theme & glassmorphism/i })).toBeTruthy();
    expect(screen.getByText("Aura Obsidian")).toBeTruthy();
    expect(screen.getByText("Vivaldi Midnight")).toBeTruthy();

    // Select Vivaldi Midnight
    await user.click(screen.getByText("Vivaldi Midnight"));

    // Check accent readout
    expect(screen.getByText(/selected accent:/i)).toBeTruthy();

    // Switch to Glass tab
    await user.click(screen.getByRole("button", { name: /glass & acrylic/i }));
    expect(screen.getByLabelText(/acrylic glass blur/i)).toBeTruthy();

    // Switch to Background tab
    await user.click(screen.getByRole("button", { name: /background wallpaper/i }));
    expect(screen.getByText("Aurora Mesh")).toBeTruthy();
    expect(screen.getByText("Cyber Grid")).toBeTruthy();

    // Close modal
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /theme & glassmorphism/i })).toBeNull());
  });

  it("creates a new folder, renames an item, and verifies BLAKE3 checksums", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "read_text_preview") return { content: "hello veyra", truncated: false };
      if (command === "compute_file_checksum") return {
        algorithm: "BLAKE3",
        digest: "a1b2c3d4e5f6",
        bytesHashed: 18,
      };
      if (command === "create_folder") return {
        name: args?.name,
        path: `${args?.parent}\\${args?.name}`,
        kind: "directory",
        size: null,
        modified_ms: null,
        hidden: false,
      };
      if (command === "rename_item") return {
        name: args?.newName,
        path: `C:\\Users\\Fixture\\Documents\\${args?.newName}`,
        kind: "file",
        size: "18",
        modified_ms: null,
        hidden: false,
      };
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "notes.txt", path: "C:\\Users\\Fixture\\Documents\\notes.txt", kind: "file", size: 18, modified_ms: null },
          ],
          is_first_batch: true,
          total_so_far: 1,
        });
        channel.onmessage({ type: "complete", total_entries: 1 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    const documentsButton = await screen.findByRole("button", { name: "Documents" });
    await user.click(documentsButton);

    // Create folder
    const newFolderBtn = await screen.findByRole("button", { name: "New folder" });
    await user.click(newFolderBtn);
    const folderInput = await screen.findByLabelText("Folder name");
    await user.type(folderInput, "Specs");
    await user.click(screen.getByRole("button", { name: "Create folder" }));
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("create_folder", {
      parent: "C:\\Users\\Fixture\\Documents",
      name: "Specs",
    }));

    // Select notes.txt and verify checksum
    const notesRow = await screen.findByText("notes.txt");
    await user.click(notesRow);
    const verifyBtn = await screen.findByRole("button", { name: "Verify checksum" });
    await user.click(verifyBtn);
    expect(await screen.findByText("a1b2c3d4e5f6")).toBeTruthy();

    const compareInput = screen.getByLabelText("Compare expected BLAKE3 hash");
    await user.type(compareInput, "a1b2c3d4e5f6");
    expect(await screen.findByText("✓ HASH MATCH")).toBeTruthy();
  });

  it("handles destination conflicts with Keep Both and records jobs in the Operation Center", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "read_text_preview") return { content: "hello", truncated: false };
      if (command === "copy_items") {
        if (args?.conflictPolicy === "keep_both") {
          return {
            jobId: "job-keep-both",
            outcomes: [
              {
                sourcePath: "C:\\Users\\Fixture\\Documents\\notes.txt",
                targetPath: "C:\\Users\\Fixture\\Documents\\notes (2).txt",
                status: "completed",
                message: "Copied and verified.",
              },
            ],
          };
        }
        return {
          jobId: "job-conflict",
          outcomes: [
            {
              sourcePath: "C:\\Users\\Fixture\\Documents\\notes.txt",
              targetPath: "C:\\Users\\Fixture\\Documents\\notes.txt",
              status: "conflict",
              message: "An item with that name already exists. Nothing was overwritten.",
            },
          ],
        };
      }
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "notes.txt", path: "C:\\Users\\Fixture\\Documents\\notes.txt", kind: "file", size: 18, modified_ms: null },
          ],
          is_first_batch: true,
          total_so_far: 1,
        });
        channel.onmessage({ type: "complete", total_entries: 1 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    const documentsButton = await screen.findByRole("button", { name: "Documents" });
    await user.click(documentsButton);

    const notesRow = await screen.findByText("notes.txt");
    await user.click(notesRow);

    await user.click(screen.getByRole("button", { name: "Copy" }));
    await user.click(screen.getByRole("button", { name: "Paste" }));

    // Conflict resolution dialog should appear
    expect(await screen.findByRole("alertdialog", { name: /notes\.txt already exists/i })).toBeTruthy();

    // Choose Keep both (Auto-number)
    await user.click(screen.getByRole("button", { name: /keep both/i }));

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("copy_items", {
        sources: [{ path: "C:\\Users\\Fixture\\Documents\\notes.txt" }],
        destination: "C:\\Users\\Fixture\\Documents",
        conflictPolicy: "keep_both",
      })
    );

    // Open Operation Center and verify the recorded jobs
    const opsButton = await screen.findByRole("button", { name: /operations/i });
    await user.click(opsButton);
    expect(await screen.findByRole("dialog", { name: "Operation Center" })).toBeTruthy();
    expect(screen.getByText(/notes\.txt → notes \(2\)\.txt/i)).toBeTruthy();
  });

  it("toggles between Dark and Light mode from the visible topbar button", async () => {
    const user = userEvent.setup();
    render(<App />);

    const toLightBtn = await screen.findByRole("button", { name: /switch to light mode/i });
    await user.click(toLightBtn);
    expect(document.documentElement.dataset.colorMode).toBe("light");

    const toDarkBtn = await screen.findByRole("button", { name: /switch to dark mode/i });
    await user.click(toDarkBtn);
    expect(document.documentElement.dataset.colorMode).toBe("dark");
  });

  it("unselects selected items when clicking empty space inside a folder", async () => {
    const user = userEvent.setup();
    render(<App />);

    const documentsButton = await screen.findByRole("button", { name: "Documents" });
    await user.click(documentsButton);

    const notesRow = (await screen.findByText("notes.txt")).closest("button")!;
    await user.click(notesRow);
    expect(notesRow.getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByText("No selection")).toBeNull();

    // Click empty space inside the entry list container
    const entryList = screen.getByRole("list", { name: /pane 01 files and folders/i });
    await user.click(entryList);

    expect(notesRow.getAttribute("aria-selected")).toBe("false");
    expect(screen.getByText("No selection")).toBeTruthy();
  });

  it("supports clickable breadcrumb address bar editing and Back/Forward history", async () => {
    const user = userEvent.setup();
    render(<App />);

    // Navigate to Documents (index 1: Home -> Documents)
    await user.click(await screen.findByRole("button", { name: "Documents" }));
    await screen.findByText("notes.txt");

    // Edit path via the unified address bar button
    const editPathBtn = screen.getByRole("button", { name: "Edit PANE 01 path" });
    await user.click(editPathBtn);

    const pathInput = screen.getByLabelText("PANE 01 location path") as HTMLInputElement;
    expect(pathInput.value).toBe("C:\\Users\\Fixture\\Documents");

    await user.clear(pathInput);
    await user.type(pathInput, "C:\\Veyra-fixture{Enter}");

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("list_directory", expect.objectContaining({ path: "C:\\Veyra-fixture" }))
    );

    // Go Back then Forward
    const backBtn = screen.getByRole("button", { name: "Go back in location history" });
    const forwardBtn = screen.getByRole("button", { name: "Go forward in location history" });
    expect((backBtn as HTMLButtonElement).disabled).toBe(false);
    expect((forwardBtn as HTMLButtonElement).disabled).toBe(true);

    await user.click(backBtn);
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenLastCalledWith("list_directory", expect.objectContaining({ path: "C:\\Users\\Fixture\\Documents" }))
    );
    expect((forwardBtn as HTMLButtonElement).disabled).toBe(false);

    await user.click(forwardBtn);
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenLastCalledWith("list_directory", expect.objectContaining({ path: "C:\\Veyra-fixture" }))
    );
  });

  it("supports marquee rubber-band drag selection across folder items and resize separators", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Documents" }));
    const notesRow = (await screen.findByText("notes.txt")).closest("button")!;
    const entryList = screen.getByRole("list", { name: /pane 01 files and folders/i });
    const paneSurface = entryList.parentElement!;

    vi.spyOn(paneSurface, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, x: 0, y: 0, toJSON: () => ({}),
    });
    vi.spyOn(notesRow, "getBoundingClientRect").mockReturnValue({
      left: 10, top: 20, right: 200, bottom: 58, width: 190, height: 38, x: 10, y: 20, toJSON: () => ({}),
    });

    // Drag marquee box from empty area (300, 120) over notesRow (50, 30)
    fireEvent.mouseDown(entryList, { button: 0, clientX: 300, clientY: 120 });
    fireEvent.mouseMove(window, { clientX: 50, clientY: 30 });
    fireEvent.mouseUp(window);

    expect(notesRow.getAttribute("aria-selected")).toBe("true");

    // Verify sidebar and preview panel resize separators exist
    expect(screen.getByRole("separator", { name: "Resize sidebar" })).toBeTruthy();
    expect(screen.getByRole("separator", { name: "Resize preview panel" })).toBeTruthy();
  });

  it("opens Batch Rename Studio for multi-selected items and submits batch_rename_items", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "read_text_preview") return { content: "hello", truncated: false };
      if (command === "batch_rename_items") {
        const items = (args?.items ?? []) as Array<{ source: string; newName: string }>;
        return items.map((item) => ({
          sourcePath: item.source,
          targetPath: `C:\\Users\\Fixture\\Documents\\${item.newName}`,
          status: "completed",
          message: `Renamed to ${item.newName}.`,
        }));
      }
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "notes.txt", path: "C:\\Users\\Fixture\\Documents\\notes.txt", kind: "file", size: 18, modified_ms: null },
            { name: "draft.md", path: "C:\\Users\\Fixture\\Documents\\draft.md", kind: "file", size: 42, modified_ms: null },
          ],
          is_first_batch: true,
          total_so_far: 2,
        });
        channel.onmessage({ type: "complete", total_entries: 2 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Documents" }));
    const notesRow = (await screen.findByText("notes.txt")).closest("button")!;
    await user.click(notesRow);
    await user.keyboard("{Control>}a{/Control}");

    const fileOpsToolbar = screen.getByRole("toolbar", { name: "File operations" });
    await user.click(fileOpsToolbar.querySelector('button[title*="Batch Rename"]')!);
    expect(await screen.findByRole("dialog", { name: "Batch Rename Studio" })).toBeTruthy();

    await user.type(screen.getByLabelText("Filename prefix"), "2026_");
    expect(await screen.findByText("2026_notes.txt")).toBeTruthy();
    expect(screen.getByText("2026_draft.md")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Apply 2 renames" }));

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("batch_rename_items", {
        items: expect.arrayContaining([
          { source: "C:\\Users\\Fixture\\Documents\\notes.txt", newName: "2026_notes.txt" },
          { source: "C:\\Users\\Fixture\\Documents\\draft.md", newName: "2026_draft.md" },
        ]),
      })
    );
  });

  it("supports multi-item Recycle Bin deletion and external OS drag-and-drop copy", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "read_text_preview") return { content: "hello", truncated: false };
      if (command === "delete_items_to_recycle_bin") {
        const paths = (args?.paths ?? []) as string[];
        return paths.map((p) => ({
          sourcePath: p,
          targetPath: "Windows Recycle Bin",
          status: "completed",
          message: "Moved to Recycle Bin.",
        }));
      }
      if (command === "copy_items") {
        return {
          jobId: "job-dnd-1",
          outcomes: [
            {
              sourcePath: "C:\\External\\photo.png",
              targetPath: "C:\\Users\\Fixture\\Documents\\photo.png",
              status: "completed",
              message: "Copied and verified.",
            },
          ],
        };
      }
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "notes.txt", path: "C:\\Users\\Fixture\\Documents\\notes.txt", kind: "file", size: 18, modified_ms: null },
            { name: "draft.md", path: "C:\\Users\\Fixture\\Documents\\draft.md", kind: "file", size: 42, modified_ms: null },
          ],
          is_first_batch: true,
          total_so_far: 2,
        });
        channel.onmessage({ type: "complete", total_entries: 2 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Documents" }));
    const notesRow = (await screen.findByText("notes.txt")).closest("button")!;
    await user.click(notesRow);
    await user.keyboard("{Control>}a{/Control}");

    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(await screen.findByRole("alertdialog", { name: "Move 2 items to Recycle Bin?" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Move to Recycle Bin" }));
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("delete_items_to_recycle_bin", {
        paths: expect.arrayContaining([
          "C:\\Users\\Fixture\\Documents\\notes.txt",
          "C:\\Users\\Fixture\\Documents\\draft.md",
        ]),
      })
    );

    // Simulate OS drag-and-drop into active Documents folder
    expect(mocks.dragDropHandler.current).toBeTruthy();
    mocks.dragDropHandler.current?.({
      payload: { type: "enter", paths: ["C:\\External\\photo.png"], position: { x: 100, y: 100 } },
    });
    expect(await screen.findByText(/drop 1 item to copy into documents/i)).toBeTruthy();

    mocks.dragDropHandler.current?.({
      payload: { type: "drop", paths: ["C:\\External\\photo.png"], position: { x: 100, y: 100 } },
    });
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("copy_items", {
        sources: [{ path: "C:\\External\\photo.png" }],
        destination: "C:\\Users\\Fixture\\Documents",
      })
    );
  });

  it("syncs OS clipboard copy/cut and invokes cross-volume move_item on paste", async () => {
    let osClipboard: { action: string; items: Array<{ path: string; name: string }> } | null = {
      action: "copy",
      items: [{ path: "C:\\External\\from_explorer.txt", name: "from_explorer.txt" }],
    };

    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "read_text_preview") return { content: "hello", truncated: false };
      if (command === "read_os_clipboard_files") return osClipboard;
      if (command === "write_os_clipboard_files") {
        const paths = (args?.paths ?? []) as string[];
        const action = String(args?.action ?? "copy");
        osClipboard = {
          action,
          items: paths.map((p) => ({
            path: p,
            name: p.split("\\").pop() ?? p,
          })),
        };
        return undefined;
      }
      if (command === "copy_items") {
        const sources = (args?.sources ?? []) as Array<{ path: string }>;
        return {
          jobId: "job-os-clip-copy",
          outcomes: sources.map((s) => ({
            sourcePath: s.path,
            targetPath: `C:\\Users\\Fixture\\Documents\\${s.path.split("\\").pop()}`,
            status: "completed",
            message: "Copied and verified.",
          })),
        };
      }
      if (command === "move_item") {
        const source = String(args?.source ?? "");
        const destination = String(args?.destination ?? "");
        return {
          sourcePath: source,
          targetPath: `${destination}\\${source.split("\\").pop()}`,
          status: "completed",
          message: "Moved across volumes with unbuffered BLAKE3 verification.",
        };
      }
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "alpha.txt", path: "D:\\Source\\alpha.txt", kind: "file", size: 12, modified_ms: null },
            { name: "beta.txt", path: "D:\\Source\\beta.txt", kind: "file", size: 24, modified_ms: null },
          ],
          is_first_batch: true,
          total_so_far: 2,
        });
        channel.onmessage({ type: "complete", total_entries: 2 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Documents" }));
    await screen.findByText("alpha.txt");

    // 1. Paste item that originated from OS clipboard (e.g. Windows Explorer Ctrl+C)
    await user.keyboard("{Control>}v{/Control}");
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("copy_items", {
        sources: [{ path: "C:\\External\\from_explorer.txt" }],
        destination: "C:\\Users\\Fixture\\Documents",
      })
    );

    // 2. Copy single item writes OS clipboard with action="copy"
    const alphaRow = (await screen.findByText("alpha.txt")).closest("button")!;
    await user.click(alphaRow);
    await user.keyboard("{Control>}c{/Control}");
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("write_os_clipboard_files", {
        paths: ["D:\\Source\\alpha.txt"],
        action: "copy",
      })
    );

    // 3. Select all + Cut writes OS clipboard with action="move", then Paste calls move_item
    await user.keyboard("{Control>}a{/Control}");
    await user.keyboard("{Control>}x{/Control}");
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("write_os_clipboard_files", {
        paths: expect.arrayContaining(["D:\\Source\\alpha.txt", "D:\\Source\\beta.txt"]),
        action: "move",
      })
    );

    await user.keyboard("{Control>}v{/Control}");
    await waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith("move_item", {
        source: "D:\\Source\\alpha.txt",
        destination: "C:\\Users\\Fixture\\Documents",
      });
      expect(mocks.invoke).toHaveBeenCalledWith("move_item", {
        source: "D:\\Source\\beta.txt",
        destination: "C:\\Users\\Fixture\\Documents",
      });
    });
  });

  it("switches to Indexed File Search in Command Palette, applies filters, and indexes current folder", async () => {
    let indexed = false;
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "read_text_preview") return { content: "hello", truncated: false };
      if (command === "search_index_status") {
        return {
          indexing: false,
          paused: false,
          activeScope: null,
          indexedCount: indexed ? 12 : 0,
          scopes: indexed ? [{ path: "C:\\Users\\Fixture\\Documents", entryCount: 12, lastIndexedMs: 1000 }] : [],
          lastIndexedMs: indexed ? 1000 : null,
          lastError: null,
        };
      }
      if (command === "start_index_scope") {
        indexed = true;
        return {
          indexing: false,
          paused: false,
          activeScope: null,
          indexedCount: 12,
          scopes: [{ path: String(args?.path ?? ""), entryCount: 12, lastIndexedMs: 1000 }],
          lastIndexedMs: 1000,
          lastError: null,
        };
      }
      if (command === "search_indexed_files") {
        return {
          items: [
            {
              path: "C:\\Users\\Fixture\\Documents\\Reports\\budget_2026.xlsx",
              name: "budget_2026.xlsx",
              parentPath: "C:\\Users\\Fixture\\Documents\\Reports",
              kind: "file",
              extension: "xlsx",
              size: 4096,
              modifiedMs: 1000,
            },
          ],
          totalIndexed: 12,
          elapsedMs: 2,
        };
      }
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [{ name: "notes.txt", path: "C:\\Users\\Fixture\\Documents\\notes.txt", kind: "file", size: 12, modified_ms: null }],
          is_first_batch: true,
          total_so_far: 1,
        });
        channel.onmessage({ type: "complete", total_entries: 1 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Documents" }));
    await screen.findByText("notes.txt");

    // Open Command Palette via Ctrl+K and switch to Files tab
    await user.keyboard("{Control>}k{/Control}");
    expect(await screen.findByRole("dialog", { name: "Command Palette" })).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "Files" }));

    expect(await screen.findByLabelText("Search indexed files")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Index current folder" }));
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("start_index_scope", {
        path: "C:\\Users\\Fixture\\Documents",
      })
    );

    await user.type(screen.getByLabelText("Search indexed files"), "budget");
    await user.click(screen.getByRole("button", { name: "Docs" }));

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("search_indexed_files", {
        request: expect.objectContaining({
          query: "budget",
          category: "docs",
        }),
      })
    );

    const hit = await screen.findByText("budget_2026.xlsx");
    await user.click(hit.closest("button")!);
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("list_directory", expect.objectContaining({
        path: "C:\\Users\\Fixture\\Documents\\Reports",
      }))
    );
  });

  it("creates and switches persistent workspaces in the sidebar rail", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [{ name: "alpha.txt", path: "C:\\Users\\Fixture\\Documents\\alpha.txt", kind: "file", size: 10, modified_ms: null }],
          is_first_batch: true,
          total_so_far: 1,
        });
        channel.onmessage({ type: "complete", total_entries: 1 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Documents" }));
    await screen.findByText("alpha.txt");

    await user.click(screen.getByRole("button", { name: "New workspace" }));
    await user.type(screen.getByLabelText("Workspace name"), "Work{Enter}");

    expect(await screen.findByRole("button", { name: "Workspace Work" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Workspace Work" }).getAttribute("aria-current")).toBe("true");

    await user.click(screen.getByRole("button", { name: "Workspace Default" }));
    expect(screen.getByRole("button", { name: "Workspace Default" }).getAttribute("aria-current")).toBe("true");

    await user.click(screen.getByRole("button", { name: "Workspace Work" }));
    expect(screen.getByRole("button", { name: "Workspace Work" }).getAttribute("aria-current")).toBe("true");
  });

  it("opens Spacebar Quick Look for Markdown files and renders preview with sibling navigation", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "read_text_preview") {
        const target = String(args?.path ?? "");
        if (target.endsWith("draft.md")) {
          return { content: "# Release Roadmap\n- Fast search", truncated: false };
        }
        return { content: "Plain text notes", truncated: false };
      }
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "draft.md", path: "C:\\Users\\Fixture\\Documents\\draft.md", kind: "file", size: 40, modified_ms: null },
            { name: "notes.txt", path: "C:\\Users\\Fixture\\Documents\\notes.txt", kind: "file", size: 16, modified_ms: null },
          ],
          is_first_batch: true,
          total_so_far: 2,
        });
        channel.onmessage({ type: "complete", total_entries: 2 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Documents" }));
    const mdRow = (await screen.findByText("draft.md")).closest("button")!;
    await user.click(mdRow);
    await user.keyboard(" ");

    const dialog = await screen.findByRole("dialog", { name: "Quick Look" });
    expect(dialog).toBeTruthy();
    expect(await within(dialog).findByRole("heading", { name: "Release Roadmap" })).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Raw source" }));
    expect(await within(dialog).findByText("# Release Roadmap")).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Next file" }));
    expect(await within(dialog).findByText("Plain text notes")).toBeTruthy();
  });

  it("inspects ZIP archive inline in Quick Look and extracts selected entries safely", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "list_archive_entries") {
        return {
          archivePath: "C:\\Users\\Fixture\\Documents\\bundle.zip",
          format: "ZIP",
          totalEntries: 2,
          totalUncompressedBytes: 512,
          totalCompressedBytes: 256,
          truncated: false,
          entries: [
            { path: "src/main.rs", name: "main.rs", isDir: false, uncompressedSize: 300, compressedSize: 150, method: "Deflate", modifiedMs: null },
            { path: "README.md", name: "README.md", isDir: false, uncompressedSize: 212, compressedSize: 106, method: "Store", modifiedMs: null },
          ],
        };
      }
      if (command === "extract_archive_entries") {
        return {
          destination: String(args?.destination ?? ""),
          extractedCount: 1,
          skippedOrFailedCount: 0,
          outcomes: [
            {
              entryPath: "src/main.rs",
              targetPath: "C:\\Users\\Fixture\\Documents\\bundle\\src\\main.rs",
              status: "completed",
              message: "Extracted and CRC32-verified.",
            },
          ],
        };
      }
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "bundle.zip", path: "C:\\Users\\Fixture\\Documents\\bundle.zip", kind: "file", size: 256, modified_ms: null },
          ],
          is_first_batch: true,
          total_so_far: 1,
        });
        channel.onmessage({ type: "complete", total_entries: 1 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Documents" }));
    const zipRow = (await screen.findByText("bundle.zip")).closest("button")!;
    await user.click(zipRow);

    await user.click(await screen.findByRole("button", { name: "Browse Archive" }));
    expect(await screen.findByRole("dialog", { name: "Quick Look" })).toBeTruthy();
    expect(await screen.findByText("src/main.rs")).toBeTruthy();

    await user.click(screen.getByLabelText("Select src/main.rs"));
    await user.click(screen.getByRole("button", { name: "Extract Selected (1)" }));

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("extract_archive_entries", {
        archivePath: "C:\\Users\\Fixture\\Documents\\bundle.zip",
        destination: "C:\\Users\\Fixture\\Documents\\bundle",
        selectedPaths: ["src/main.rs"],
      })
    );
  });

  it("opens context-aware Convert to modal, selects target format, and submits convert_files", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "plan_file_conversions") {
        return {
          sources: args?.sources ?? [],
          engines: [
            { id: "native", name: "Veyra Native", available: true, resolvedPath: null, note: "Built-in" },
            { id: "ffmpeg", name: "FFmpeg", available: false, resolvedPath: null, note: "Missing" },
          ],
          targets: [
            {
              format: "bmp",
              label: "BMP Bitmap",
              category: "image",
              engineId: "native",
              engineName: "Veyra Native",
              available: true,
              route: ["bmp"],
              supportsQuality: false,
              supportsResize: true,
            },
            {
              format: "ico",
              label: "Windows Icon (ICO)",
              category: "image",
              engineId: "native",
              engineName: "Veyra Native",
              available: true,
              route: ["ico"],
              supportsQuality: false,
              supportsResize: true,
            },
          ],
        };
      }
      if (command === "convert_files") {
        const req = (args?.request ?? {}) as { targetFormat?: string; destinationDir?: string; sources?: string[] };
        return {
          targetFormat: req.targetFormat ?? "ico",
          completedCount: 1,
          failedOrSkippedCount: 0,
          outcomes: [
            {
              sourcePath: req.sources?.[0] ?? "",
              targetPath: `${req.destinationDir}\\diagram.ico`,
              status: "completed",
              engine: "Veyra Native",
              message: "Converted to ICO (source preserved).",
            },
          ],
        };
      }
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "diagram.png", path: "C:\\Users\\Fixture\\Documents\\diagram.png", kind: "file", size: 1024, modified_ms: null },
          ],
          is_first_batch: true,
          total_so_far: 1,
        });
        channel.onmessage({ type: "complete", total_entries: 1 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Documents" }));
    const pngRow = (await screen.findByText("diagram.png")).closest("button")!;
    await user.click(pngRow);

    await user.click(screen.getByRole("button", { name: "Convert" }));
    const modal = await screen.findByRole("dialog", { name: "Convert Files" });
    expect(modal).toBeTruthy();

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("plan_file_conversions", {
        sources: ["C:\\Users\\Fixture\\Documents\\diagram.png"],
      })
    );

    await user.click(within(modal).getByRole("radio", { name: /Windows Icon \(ICO\)/i }));
    await user.type(within(modal).getByLabelText("Max width"), "128");
    await user.click(within(modal).getByRole("button", { name: "Convert to .ICO" }));

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("convert_files", {
        request: {
          sources: ["C:\\Users\\Fixture\\Documents\\diagram.png"],
          targetFormat: "ico",
          destinationDir: "C:\\Users\\Fixture\\Documents",
          options: expect.objectContaining({ maxWidth: 128 }),
        },
      })
    );
  });

  it("opens Storage Intelligence modal for Space Lens, Dev-Artifact cleanup, and BLAKE3 duplicate preview", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "analyze_folder_space") {
        return {
          rootPath: String(args?.path ?? ""),
          totalBytes: 5_000_000,
          totalFiles: 42,
          totalDirs: 6,
          skippedEntries: 0,
          truncated: false,
          elapsedMs: 18,
          topChildren: [
            { path: "C:\\Users\\Fixture\\Documents\\webapp", name: "webapp", kind: "directory", sizeBytes: 4_000_000, fileCount: 38, sharePercent: 80 },
          ],
          largestFiles: [
            { path: "C:\\Users\\Fixture\\Documents\\archive.zip", name: "archive.zip", kind: "file", sizeBytes: 1_000_000, fileCount: 1, sharePercent: 20 },
          ],
        };
      }
      if (command === "scan_cleanup_candidates") {
        return {
          rootPath: String(args?.path ?? ""),
          totalReclaimableBytes: 4_000_000,
          skippedEntries: 0,
          elapsedMs: 11,
          candidates: [
            {
              path: "C:\\Users\\Fixture\\Documents\\webapp\\node_modules",
              name: "node_modules",
              category: "Dev Dependencies",
              reason: "JavaScript package cache (node_modules)",
              sizeBytes: 4_000_000,
              fileCount: 38,
            },
          ],
        };
      }
      if (command === "find_exact_duplicates") {
        return {
          rootPath: String(args?.path ?? ""),
          scannedFiles: 42,
          sizeCandidateGroups: 1,
          partialHashGroups: 1,
          confirmedGroups: [
            {
              digest: "aabbccddeeff00112233445566778899",
              fileSize: 200_000,
              reclaimableBytes: 200_000,
              confirmedExact: true,
              paths: [
                "C:\\Users\\Fixture\\Documents\\a.iso",
                "C:\\Users\\Fixture\\Documents\\copy_of_a.iso",
              ],
            },
          ],
          totalReclaimableBytes: 200_000,
          skippedEntries: 0,
          elapsedMs: 25,
        };
      }
      if (command === "delete_items_to_recycle_bin") {
        const paths = (args?.paths ?? []) as string[];
        return paths.map((p) => ({
          sourcePath: p,
          targetPath: "Windows Recycle Bin",
          status: "completed",
          message: "Moved to Recycle Bin.",
        }));
      }
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [{ name: "webapp", path: "C:\\Users\\Fixture\\Documents\\webapp", kind: "directory", size: null, modified_ms: null }],
          is_first_batch: true,
          total_so_far: 1,
        });
        channel.onmessage({ type: "complete", total_entries: 1 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Documents" }));
    await screen.findByText("webapp");

    await user.click(screen.getByRole("button", { name: "Storage" }));
    const modal = await screen.findByRole("dialog", { name: "Storage Intelligence" });
    expect(modal).toBeTruthy();
    expect(await within(modal).findByText(/DIR · webapp/)).toBeTruthy();

    await user.click(within(modal).getByRole("tab", { name: /Cleanup/ }));
    expect(await within(modal).findByText("node_modules")).toBeTruthy();
    await user.click(within(modal).getByLabelText("Select cleanup candidate node_modules"));

    // Must not delete until two-step confirmation finishes
    await user.click(within(modal).getByRole("button", { name: "Review Cleanup" }));
    expect(mocks.invoke).not.toHaveBeenCalledWith("delete_items_to_recycle_bin", expect.anything());

    await user.click(within(modal).getByRole("button", { name: "Confirm Move to Recycle Bin" }));
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("delete_items_to_recycle_bin", {
        paths: ["C:\\Users\\Fixture\\Documents\\webapp\\node_modules"],
      })
    );

    await user.click(within(modal).getByRole("tab", { name: /Duplicates/ }));
    expect(await within(modal).findByText(/2 exact copies/)).toBeTruthy();
    expect(await within(modal).findByText(/copy_of_a\.iso/)).toBeTruthy();
  });

  it("lists Windows Recycle Bin items, restores selected items, and confirms before permanent delete", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "copy_recovery_items") return [];
      if (command === "list_recycle_bin_items") {
        return {
          itemCount: 2,
          totalBytes: 4096,
          items: [
            {
              id: "C:\\$Recycle.Bin\\S-1-5\\$IOLD1.txt",
              dataPath: "C:\\$Recycle.Bin\\S-1-5\\$ROLD1.txt",
              name: "old_notes.txt",
              originalPath: "C:\\Users\\Fixture\\Documents\\old_notes.txt",
              originalDir: "C:\\Users\\Fixture\\Documents",
              kind: "file",
              sizeBytes: 1024,
              deletedMs: 1765600000000,
              drive: "C:",
            },
            {
              id: "C:\\$Recycle.Bin\\S-1-5\\$IOLD2",
              dataPath: "C:\\$Recycle.Bin\\S-1-5\\$ROLD2",
              name: "old_folder",
              originalPath: "C:\\Users\\Fixture\\Desktop\\old_folder",
              originalDir: "C:\\Users\\Fixture\\Desktop",
              kind: "directory",
              sizeBytes: 3072,
              deletedMs: 1765500000000,
              drive: "C:",
            },
          ],
        };
      }
      if (command === "restore_recycle_bin_items") {
        const ids = (args?.ids ?? []) as string[];
        return ids.map((id) => ({
          id,
          name: "old_notes.txt",
          targetPath: "C:\\Users\\Fixture\\Documents\\old_notes.txt",
          status: "completed",
          message: "Restored to original location.",
        }));
      }
      if (command === "delete_recycle_bin_items_permanently") {
        const ids = (args?.ids ?? []) as string[];
        return ids.map((id) => ({
          id,
          name: "old_folder",
          targetPath: "Permanent Delete",
          status: "completed",
          message: "Permanently deleted from Recycle Bin.",
        }));
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Recycle Bin" }));
    expect(await screen.findByText("old_notes.txt")).toBeTruthy();
    expect(await screen.findByText(/old_folder/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Restore old_notes.txt" }));
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("restore_recycle_bin_items", {
        ids: ["C:\\$Recycle.Bin\\S-1-5\\$IOLD1.txt"],
      })
    );

    await user.click(screen.getByLabelText("Select recycled item old_folder"));
    await user.click(screen.getByRole("button", { name: "Delete Permanently (1)" }));
    expect(mocks.invoke).not.toHaveBeenCalledWith("delete_recycle_bin_items_permanently", expect.anything());

    await user.click(screen.getByRole("button", { name: "Confirm Delete Permanently" }));
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("delete_recycle_bin_items_permanently", {
        ids: ["C:\\$Recycle.Bin\\S-1-5\\$IOLD2"],
      })
    );
  });

  it("moves or Ctrl-copies items via internal drag-and-drop onto folders", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Workspace", path: "C:\\Veyra-fixture", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [
        { name: "C:", path: "C:\\" },
        { name: "Veyra-fixture", path: "C:\\Veyra-fixture" },
      ];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "move_item") {
        return {
          sourcePath: String(args?.source ?? ""),
          targetPath: `${String(args?.destination ?? "")}\\notes.txt`,
          status: "completed",
          message: "Moved item.",
        };
      }
      if (command === "copy_items") {
        return {
          jobId: "job-internal-copy",
          outcomes: [
            {
              sourcePath: "C:\\Veyra-fixture\\notes.txt",
              targetPath: "C:\\Veyra-fixture\\archive\\notes.txt",
              status: "completed",
              message: "Copied and verified.",
            },
          ],
        };
      }
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "notes.txt", path: "C:\\Veyra-fixture\\notes.txt", kind: "file", size: 18, modified_ms: null },
            { name: "archive", path: "C:\\Veyra-fixture\\archive", kind: "directory", size: null, modified_ms: null },
          ],
          is_first_batch: true,
          total_so_far: 2,
        });
        channel.onmessage({ type: "complete", total_entries: 2 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Workspace" }));
    const notesBtn = (await screen.findByText("notes.txt")).closest("button")!;
    const archiveBtn = (await screen.findByText("archive")).closest("button")!;

    const mockDt = {
      effectAllowed: "all",
      dropEffect: "none",
      setData: vi.fn(),
    };

    fireEvent.dragStart(notesBtn, { dataTransfer: mockDt });
    fireEvent.dragOver(archiveBtn, { dataTransfer: mockDt });
    fireEvent.drop(archiveBtn, { dataTransfer: mockDt, ctrlKey: false });

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("move_item", {
        source: "C:\\Veyra-fixture\\notes.txt",
        destination: "C:\\Veyra-fixture\\archive",
      })
    );
    expect(await screen.findByText("Moved notes.txt")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "New folder" }).hasAttribute("disabled")).toBe(false)
    );

    const freshNotesBtn = (await screen.findByText("notes.txt")).closest("button")!;
    const freshArchiveBtn = (await screen.findByText("archive")).closest("button")!;
    fireEvent.dragStart(freshNotesBtn, { dataTransfer: mockDt });
    const ctrlDragOver = new MouseEvent("dragover", { bubbles: true, cancelable: true, ctrlKey: true });
    Object.defineProperty(ctrlDragOver, "dataTransfer", { value: mockDt });
    fireEvent(freshArchiveBtn, ctrlDragOver);
    const ctrlDrop = new MouseEvent("drop", { bubbles: true, cancelable: true, ctrlKey: true });
    Object.defineProperty(ctrlDrop, "dataTransfer", { value: mockDt });
    fireEvent(freshArchiveBtn, ctrlDrop);

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("copy_items", {
        sources: [{ path: "C:\\Veyra-fixture\\notes.txt" }],
        destination: "C:\\Veyra-fixture\\archive",
      })
    );
  });

  it("tracks recent locations in the rail and invokes Windows shell actions from context menus", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Workspace", path: "C:\\Veyra-fixture", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [
        { name: "C:", path: "C:\\" },
        { name: "Veyra-fixture", path: "C:\\Veyra-fixture" },
      ];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "notes.txt", path: "C:\\Veyra-fixture\\notes.txt", kind: "file", size: 18, modified_ms: null },
          ],
          is_first_batch: true,
          total_so_far: 1,
        });
        channel.onmessage({ type: "complete", total_entries: 1 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Workspace" }));
    const notesBtn = (await screen.findByText("notes.txt")).closest("button")!;

    expect(await screen.findByRole("button", { name: "Recent Veyra-fixture" })).toBeTruthy();

    fireEvent.contextMenu(notesBtn);
    await user.click(await screen.findByRole("menuitem", { name: "Reveal in Explorer" }));
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("reveal_in_explorer", {
        path: "C:\\Veyra-fixture\\notes.txt",
      })
    );

    const surface = document.querySelector(".pane-surface");
    expect(surface).toBeTruthy();
    fireEvent.contextMenu(surface!);
    await user.click(await screen.findByRole("menuitem", { name: "Open in Terminal" }));
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("open_in_terminal", {
        path: "C:\\Veyra-fixture",
      })
    );
  });

  it("renders Windows Explorer-style This PC view with drive telemetry and navigates into selected drives", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
        {
          label: "C:",
          path: "C:\\",
          kind: "drive",
          total_bytes: 500_000_000_000,
          free_bytes: 150_000_000_000,
          volume_name: "Windows",
          file_system: "NTFS",
          drive_type: "fixed",
        },
        {
          label: "E:",
          path: "E:\\",
          kind: "drive",
          total_bytes: 64_000_000_000,
          free_bytes: 32_000_000_000,
          volume_name: null,
          file_system: "exFAT",
          drive_type: "removable",
        },
      ];
      if (command === "path_ancestors") return [{ name: "C:", path: "C:\\" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [{ name: "Users", path: "C:\\Users", kind: "directory", size: null, modified_ms: null }],
          is_first_batch: true,
          total_so_far: 1,
        });
        channel.onmessage({ type: "complete", total_entries: 1 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "This PC" }));
    const region = await screen.findByRole("region", { name: "This PC" });
    expect(within(region).getByText("Devices and drives (2)")).toBeTruthy();
    expect(within(region).getByText("Windows (C:)")).toBeTruthy();
    expect(within(region).getByText("NTFS")).toBeTruthy();
    expect(within(region).getByText("Removable Drive (E:)")).toBeTruthy();
    expect(within(region).getByText("exFAT")).toBeTruthy();

    await user.click(within(region).getByRole("button", { name: /Windows \(C:\)/ }));
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("list_directory", expect.objectContaining({
        path: "C:\\",
      }))
    );
  });

  it("supports keyboard navigation, type-ahead jump, Backspace parent, and Ctrl+Z undo after rename", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Workspace", path: "C:\\Veyra-fixture\\Sub", kind: "shortcut" },
      ];
      if (command === "path_ancestors") {
        return [
          { name: "C:", path: "C:\\" },
          { name: "Veyra-fixture", path: "C:\\Veyra-fixture" },
          { name: "Sub", path: "C:\\Veyra-fixture\\Sub" },
        ];
      }
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "rename_item") {
        const source = String(args?.source ?? "");
        const newName = String(args?.newName ?? "");
        return {
          name: newName,
          path: source.replace(/[^\\]+$/, newName),
          kind: "file",
          size: "18",
          modified_ms: null,
        };
      }
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "alpha.txt", path: "C:\\Veyra-fixture\\Sub\\alpha.txt", kind: "file", size: 10, modified_ms: null },
            { name: "notes.txt", path: "C:\\Veyra-fixture\\Sub\\notes.txt", kind: "file", size: 18, modified_ms: null },
            { name: "archive", path: "C:\\Veyra-fixture\\Sub\\archive", kind: "directory", size: null, modified_ms: null },
          ],
          is_first_batch: true,
          total_so_far: 3,
        });
        channel.onmessage({ type: "complete", total_entries: 3 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Workspace" }));
    await screen.findByText("notes.txt");

    const pane = screen.getByRole("region", { name: "PANE 01" });
    const listEl = screen.getByRole("list", { name: /pane 01 files and folders/i });
    fireEvent.keyDown(pane, { key: "ArrowDown" });
    const firstBtn = within(listEl).getByText("archive").closest("button")!;
    expect(firstBtn.getAttribute("aria-selected")).toBe("true");

    fireEvent.keyDown(pane, { key: "ArrowDown" });
    const secondBtn = within(listEl).getByText("alpha.txt").closest("button")!;
    expect(secondBtn.getAttribute("aria-selected")).toBe("true");

    // Type-ahead jumps to notes.txt
    fireEvent.keyDown(pane, { key: "n" });
    fireEvent.keyDown(pane, { key: "o" });
    const notesBtn = within(listEl).getByText("notes.txt").closest("button")!;
    expect(notesBtn.getAttribute("aria-selected")).toBe("true");

    // Rename selected item, then press Ctrl+Z to undo
    await user.click(
      within(screen.getByRole("toolbar", { name: "File operations" })).getByRole("button", {
        name: "Rename",
      })
    );
    const renameInput = await screen.findByLabelText("New name");
    await user.clear(renameInput);
    await user.type(renameInput, "renamed.txt{Enter}");
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("rename_item", {
        source: "C:\\Veyra-fixture\\Sub\\notes.txt",
        newName: "renamed.txt",
      })
    );

    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("rename_item", {
        source: "C:\\Veyra-fixture\\Sub\\renamed.txt",
        newName: "notes.txt",
      })
    );

    // Backspace navigates to parent folder
    fireEvent.keyDown(pane, { key: "Backspace" });
    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("list_directory", expect.objectContaining({
        path: "C:\\Veyra-fixture",
      }))
    );
  });

  it("calculates folder size on demand inside the Inspector", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Veyra-fixture", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Veyra-fixture", path: "C:\\Veyra-fixture" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "analyze_folder_space") {
        return {
          rootPath: String(args?.path ?? ""),
          totalBytes: 2_097_152,
          totalFiles: 14,
          totalDirs: 2,
          skippedEntries: 0,
          truncated: false,
          elapsedMs: 5,
          topChildren: [],
          largestFiles: [],
        };
      }
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "archive", path: "C:\\Veyra-fixture\\archive", kind: "directory", size: null, modified_ms: null },
          ],
          is_first_batch: true,
          total_so_far: 1,
        });
        channel.onmessage({ type: "complete", total_entries: 1 });
        return undefined;
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: "Documents" }));
    const archiveBtn = (await screen.findByText("archive")).closest("button")!;
    await user.click(archiveBtn);

    const calcBtn = await screen.findByRole("button", { name: "Calculate" });
    await user.click(calcBtn);

    await waitFor(() =>
      expect(mocks.invoke).toHaveBeenCalledWith("analyze_folder_space", {
        path: "C:\\Veyra-fixture\\archive",
      })
    );
    expect(await screen.findByText("2.0 MB (14 files)")).toBeTruthy();
  });

  it("switches UI languages (EN/FR/AR), toggles RTL layout, and applies text scaling", async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByRole("button", { name: "This PC" })).toBeTruthy();
    expect(document.documentElement.lang).toBe("en");
    expect(document.documentElement.dir).toBe("ltr");

    await user.click(screen.getByRole("button", { name: "Theme" }));
    await user.click(await screen.findByRole("button", { name: "Language & Access" }));

    await user.click(screen.getByRole("button", { name: /Français/i }));
    expect(document.documentElement.lang).toBe("fr");
    expect(document.documentElement.dir).toBe("ltr");
    expect(await screen.findByRole("button", { name: "Ce PC" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Corbeille" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /العربية/i }));
    expect(document.documentElement.lang).toBe("ar");
    expect(document.documentElement.dir).toBe("rtl");
    expect(await screen.findByRole("button", { name: "هذا الكمبيوتر" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "سلة المحذوفات" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "110%" }));
    expect(document.documentElement.style.fontSize).toBe("110%");

    await user.click(screen.getByRole("button", { name: /English/i }));
    expect(document.documentElement.lang).toBe("en");
    expect(document.documentElement.dir).toBe("ltr");
    expect(await screen.findByRole("button", { name: "This PC" })).toBeTruthy();
  });

  it("displays explicit partial-scan and skipped-entries warnings in Storage Intelligence", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "analyze_folder_space") {
        return {
          rootPath: String(args?.path ?? ""),
          totalBytes: 70_000_000_000,
          totalFiles: 1200,
          totalDirs: 80,
          skippedEntries: 3,
          truncated: true,
          elapsedMs: 42,
          topChildren: [],
          largestFiles: [],
        };
      }
      return {};
    });

    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Documents" }));
    await user.click(await screen.findByRole("button", { name: "Storage" }));

    const modal = await screen.findByRole("dialog", { name: "Storage Intelligence" });
    expect(await within(modal).findByText(/Partial scan: entry limit reached/i)).toBeTruthy();
    expect(within(modal).getByText(/3 item\(s\) skipped/i)).toBeTruthy();
  });

  it("adapts context menu coordinates to flip and clamp inside the viewport", () => {
    // Fits comfortably below and to the right of cursor
    expect(computeAdaptiveMenuPosition(120, 140, 252, 520, 1280, 820)).toEqual({
      left: 120,
      top: 140,
    });

    // Near bottom edge -> flips upward above cursor
    expect(computeAdaptiveMenuPosition(120, 700, 252, 520, 1280, 820)).toEqual({
      left: 120,
      top: 180,
    });

    // Near bottom-middle where neither below nor full upward flip fits -> clamps cleanly inside viewport
    expect(computeAdaptiveMenuPosition(120, 450, 252, 520, 1280, 820)).toEqual({
      left: 120,
      top: 292,
    });

    // Near right edge -> flips leftward
    expect(computeAdaptiveMenuPosition(1200, 140, 252, 520, 1280, 820)).toEqual({
      left: 948,
      top: 140,
    });

    // Taller than viewport -> clamps top to 8px so CSS max-height scroll handles overflow
    expect(computeAdaptiveMenuPosition(120, 300, 252, 900, 1280, 620)).toEqual({
      left: 120,
      top: 8,
    });
  });

  it("preserves native Windows icons for executables, shortcuts, and custom folders", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "read_native_icon") return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer;
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "app.exe", path: "C:\\Users\\Fixture\\Documents\\app.exe", kind: "file", size: 4096, modified_ms: 1765600000000 },
            { name: "MyDocs", path: "C:\\Users\\Fixture\\Documents\\MyDocs", kind: "directory", size: null, modified_ms: 1765600000000, custom_shell_icon: true },
            { name: "PlainFolder", path: "C:\\Users\\Fixture\\Documents\\PlainFolder", kind: "directory", size: null, modified_ms: 1765600000000 },
            { name: "notes.txt", path: "C:\\Users\\Fixture\\Documents\\notes.txt", kind: "file", size: 120, modified_ms: 1765600000000 },
          ],
          is_first_batch: true,
          total_so_far: 4,
        });
        channel.onmessage({ type: "complete", total_entries: 4 });
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Documents" }));
    expect(await screen.findByText("app.exe")).toBeTruthy();

    await waitFor(() => {
      expect(mocks.invoke).toHaveBeenCalledWith("read_native_icon", { path: "C:\\Users\\Fixture\\Documents\\app.exe" });
      expect(mocks.invoke).toHaveBeenCalledWith("read_native_icon", { path: "C:\\Users\\Fixture\\Documents\\MyDocs" });
    });
    expect(mocks.invoke).not.toHaveBeenCalledWith("read_native_icon", { path: "C:\\Users\\Fixture\\Documents\\PlainFolder" });
    expect(mocks.invoke).not.toHaveBeenCalledWith("read_native_icon", { path: "C:\\Users\\Fixture\\Documents\\notes.txt" });
  });

  it("customizes and resets an item icon via the Icon Picker modal", async () => {
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") return [
        { label: "Home", path: "", kind: "home" },
        { label: "Documents", path: "C:\\Users\\Fixture\\Documents", kind: "shortcut" },
      ];
      if (command === "path_ancestors") return [{ name: "Documents", path: "C:\\Users\\Fixture\\Documents" }];
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries: [
            { name: "Projects", path: "C:\\Users\\Fixture\\Documents\\Projects", kind: "directory", size: null, modified_ms: 1765600000000 },
          ],
          is_first_batch: true,
          total_so_far: 1,
        });
        channel.onmessage({ type: "complete", total_entries: 1 });
      }
      return undefined;
    });

    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Documents" }));
    const projectsRow = (await screen.findByText("Projects")).closest("button");
    expect(projectsRow).toBeTruthy();

    fireEvent.contextMenu(projectsRow!);
    await user.click(await screen.findByRole("menuitem", { name: /Change icon/i }));

    const dialog = await screen.findByRole("dialog", { name: "Customize Icon" });
    await user.click(within(dialog).getByRole("option", { name: "Code" }));
    await user.click(within(dialog).getByRole("button", { name: "Emerald" }));
    await user.click(within(dialog).getByRole("button", { name: "Apply Icon" }));

    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem("veyra_custom_icons_v1") ?? "{}") as Record<string, { presetId?: string; color?: string }>;
      expect(saved["c:\\users\\fixture\\documents\\projects"]?.presetId).toBe("dev-code");
      expect(saved["c:\\users\\fixture\\documents\\projects"]?.color).toBe("#10b981");
    });

    fireEvent.contextMenu(projectsRow!);
    await user.click(await screen.findByRole("menuitem", { name: /Change icon/i }));
    const dialogAgain = await screen.findByRole("dialog", { name: "Customize Icon" });
    await user.click(within(dialogAgain).getByRole("button", { name: "Reset to default" }));

    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem("veyra_custom_icons_v1") ?? "{}") as Record<string, unknown>;
      expect(saved["c:\\users\\fixture\\documents\\projects"]).toBeUndefined();
    });
  });
});
