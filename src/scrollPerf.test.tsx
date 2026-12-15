import { Profiler } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
}));

type DirectoryEvent =
  | {
      type: "batch";
      entries: Array<{
        name: string;
        path: string;
        kind: string;
        size: string | null;
        modified_ms: number | null;
      }>;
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
    onDragDropEvent: vi.fn(async () => () => {}),
  }),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openPath: vi.fn() }));

import App from "./App";

function buildEntries(count: number) {
  return Array.from({ length: count }, (_, idx) => {
    const ext = idx % 5 === 0 ? "png" : "txt";
    const name = `item_${String(idx).padStart(4, "0")}.${ext}`;
    return {
      name,
      path: `C:\\Veyra-scroll-fixture\\${name}`,
      kind: "file",
      size: String(1024 + idx * 17),
      modified_ms: 1765600000000 + idx * 1000,
    };
  });
}

describe("Veyra scroll performance harness", () => {
  let originalDateTimeFormat: typeof Intl.DateTimeFormat;

  beforeEach(() => {
    cleanup();
    localStorage.clear();
    originalDateTimeFormat = Intl.DateTimeFormat;
    const entries = buildEntries(2000);

    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "start_locations") {
        return [
          { label: "Home", path: "", kind: "home" },
          { label: "Documents", path: "C:\\Veyra-scroll-fixture", kind: "shortcut" },
        ];
      }
      if (command === "path_ancestors") {
        return [
          { name: "C:", path: "C:\\" },
          { name: "Veyra-scroll-fixture", path: "C:\\Veyra-scroll-fixture" },
        ];
      }
      if (command === "recycle_bin_summary") return { item_count: 0, total_bytes: 0 };
      if (command === "copy_recovery_items") return [];
      if (command === "read_image_thumbnail") return new ArrayBuffer(8);
      if (command === "list_directory") {
        const channel = args?.onEvent as { onmessage: (event: DirectoryEvent) => void };
        channel.onmessage({
          type: "batch",
          entries,
          is_first_batch: true,
          total_so_far: entries.length,
        });
        channel.onmessage({ type: "complete", total_entries: entries.length });
        return undefined;
      }
      return undefined;
    });
  });

  afterEach(() => {
    Intl.DateTimeFormat = originalDateTimeFormat;
    vi.restoreAllMocks();
  });

  it("avoids per-pixel render storms and DateTimeFormat allocations during Details scroll", async () => {
    let commits = 0;
    const user = userEvent.setup();
    render(
      <Profiler id="app" onRender={() => { commits += 1; }}>
        <App />
      </Profiler>
    );

    await user.click(await screen.findByRole("button", { name: "Documents" }));
    await screen.findByText("item_0001.txt");

    const listEl = document.querySelector(".entry-list") as HTMLDivElement;
    expect(listEl).toBeTruthy();

    let intlConstructions = 0;
    const RealDateTimeFormat = originalDateTimeFormat;
    Intl.DateTimeFormat = function WrappedDateTimeFormat(
      locales?: Intl.LocalesArgument,
      options?: Intl.DateTimeFormatOptions
    ) {
      intlConstructions += 1;
      return new RealDateTimeFormat(locales, options);
    } as unknown as typeof Intl.DateTimeFormat;

    commits = 0;
    const startedAt = performance.now();
    for (let step = 1; step <= 40; step += 1) {
      listEl.scrollTop = step * 6;
      fireEvent.scroll(listEl);
    }
    const elapsedMs = performance.now() - startedAt;
    const mountedRows = listEl.querySelectorAll('[role="listitem"]').length;

    console.info(
      `[SCROLL-PERF DETAILS] mounted=${mountedRows} commits=${commits} intlConstructions=${intlConstructions} elapsedMs=${elapsedMs.toFixed(2)}`
    );

    expect(mountedRows).toBeLessThanOrEqual(80);
    expect(intlConstructions).toBe(0);
    expect(commits).toBeLessThanOrEqual(6);
  });

  it("virtualizes Tiles and Gallery modes and avoids full-list re-renders during scroll", async () => {
    let commits = 0;
    const user = userEvent.setup();
    render(
      <Profiler id="app" onRender={() => { commits += 1; }}>
        <App />
      </Profiler>
    );

    await user.click(await screen.findByRole("button", { name: "Documents" }));
    await screen.findByText("item_0001.txt");

    // Test Tiles view
    await user.click(screen.getByRole("button", { name: "Tiles view" }));
    await waitFor(() => {
      const list = document.querySelector(".entry-list.mode-tiles");
      expect(list).toBeTruthy();
    });
    const tilesList = document.querySelector(".entry-list.mode-tiles") as HTMLDivElement;

    commits = 0;
    const tilesStarted = performance.now();
    for (let step = 1; step <= 30; step += 1) {
      tilesList.scrollTop = step * 8;
      fireEvent.scroll(tilesList);
    }
    const tilesElapsed = performance.now() - tilesStarted;
    const mountedTiles = tilesList.querySelectorAll('[role="listitem"]').length;
    console.info(
      `[SCROLL-PERF TILES] mounted=${mountedTiles} commits=${commits} elapsedMs=${tilesElapsed.toFixed(2)}`
    );

    expect(mountedTiles).toBeLessThanOrEqual(140);
    expect(commits).toBeLessThanOrEqual(6);

    // Test Gallery view
    await user.click(screen.getByRole("button", { name: "Gallery view" }));
    await waitFor(() => {
      const list = document.querySelector(".entry-list.mode-gallery");
      expect(list).toBeTruthy();
    });
    const galleryList = document.querySelector(".entry-list.mode-gallery") as HTMLDivElement;

    commits = 0;
    const galleryStarted = performance.now();
    for (let step = 1; step <= 30; step += 1) {
      galleryList.scrollTop = step * 8;
      fireEvent.scroll(galleryList);
    }
    const galleryElapsed = performance.now() - galleryStarted;
    const mountedGallery = galleryList.querySelectorAll('[role="listitem"]').length;
    console.info(
      `[SCROLL-PERF GALLERY] mounted=${mountedGallery} commits=${commits} elapsedMs=${galleryElapsed.toFixed(2)}`
    );

    expect(mountedGallery).toBeLessThanOrEqual(140);
    expect(commits).toBeLessThanOrEqual(6);
  });
});
