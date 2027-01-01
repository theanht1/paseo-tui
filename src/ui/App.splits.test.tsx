import { expect, it } from "vitest";
import { agents, settle, settleUntil, setup } from "../test/app-harness.js";
import {
  agent,
  idleSubscription,
  NO_PROJECT_ACTIONS,
} from "../test/fixtures.js";
import type { AppProps } from "./App.js";
import { loadLayoutMemory } from "./layout/layout-memory.js";

type Harness = Awaited<ReturnType<typeof setup>>;
const PREFIX = "\u0002";

async function press(app: Harness["app"], keys: readonly string[]) {
  for (const key of keys) {
    app.stdin.write(key);
    await settle();
  }
}

function box(test: Harness["test"], id: string) {
  const found = test.renderer.root.findDescendantById(id);
  if (!found) throw Error(`Missing ${id}`);
  return found;
}

function region(test: Harness["test"], id: string): string {
  const { x, y, width, height } = box(test, id);
  return test
    .captureCharFrame()
    .split("\n")
    .slice(y, y + height)
    .map((line) => line.slice(x, x + width))
    .join("\n");
}

function memoryFile(initial: string | null = null) {
  let contents = initial;
  return {
    get contents() {
      return contents;
    },
    async read() {
      return contents;
    },
    async write(next: string) {
      contents = next;
    },
  };
}

const manual = { schedule: () => () => {} };

async function splitSetup(extra: Partial<AppProps> = {}) {
  const shell = {
    id: "shell",
    workspaceId: "one",
    cwd: "/repo/one",
    name: "Shell",
  };
  const fresh = {
    id: "fresh",
    workspaceId: "one",
    cwd: "/repo/one",
    name: "Fresh",
  };
  const diff = {
    id: "lg",
    workspaceId: "one",
    cwd: "/repo/one",
    name: "tig",
  };
  const editor = {
    id: "ed",
    workspaceId: "one",
    cwd: "/repo/one",
    name: "nvim",
  };
  const writes = new Map<string, string[]>();
  const killed: string[] = [];
  let currentTerminals = [shell];
  let setTerminals: (terminals: (typeof shell)[]) => void = () => {};
  function addTerminal(terminal: typeof shell) {
    if (!currentTerminals.some((t) => t.id === terminal.id))
      currentTerminals = [...currentTerminals, terminal];
    setTerminals(currentTerminals);
  }
  const handle = (id: string) => ({
    id,
    current: () => null,
    refresh: async () => null,
    write(data: string) {
      writes.set(id, [...(writes.get(id) ?? []), data]);
      return data.length;
    },
    sendKeys: () => 0,
    capture: async () => ({
      terminalId: id,
      requestId: "r",
      lines: [
        id === "lg"
          ? "tig diff view"
          : id === "ed"
            ? "nvim editor view"
            : id === "fresh"
              ? "fresh shell ready"
              : "shell ready",
      ],
      totalLines: 1,
    }),
    rename: async () => {},
    subscribe: idleSubscription,
    kill: async () => {
      killed.push(id);
    },
  });
  const closedTabs: string[] = [];
  const management: NonNullable<AppProps["management"]> = {
    ...NO_PROJECT_ACTIONS,
    baseBranches: async () => ({ branches: [], defaultBranch: null }),
    createWorkspace: async () => {
      throw Error("Unexpected");
    },
    createAgent: async () => agent("a"),
    createTerminal: async () => {
      addTerminal(fresh);
      return fresh;
    },
    openFile: async (_workspace, spec) => {
      const target = spec.name === "nvim" ? editor : diff;
      addTerminal(target);
      return target;
    },
    renameWorkspace: async () => {},
    closeTab: async (tab) => {
      closedTabs.push(tab.key);
    },
    archiveWorkspace: async () => {},
    renameTab: async () => {},
  };
  const result = await setup(
    agents,
    24,
    false,
    {},
    undefined,
    {
      ref: (terminal) =>
        handle(typeof terminal === "string" ? terminal : terminal.id),
    },
    management,
    undefined,
    { diffTool: "tig status", editor: "nvim", ...extra },
  );
  setTerminals = result.setTerminals;
  return { ...result, writes, killed, closedTabs };
}

it("splits an agent beside a terminal with independent focus and input", async () => {
  const { app, test, ports, writes } = await splitSetup();
  await press(app, ["\r", PREFIX, "%", "g", "t", "g", "t"]);
  await settleUntil(app.lastFrame, "shell ready");
  expect(region(test, "pane:0")).toContain("hello alpha");
  expect(region(test, "pane:1")).toContain("shell ready");

  // Type into the terminal pane.
  await press(app, ["i", "pwd\r"]);
  expect(writes.get("shell")?.join("")).toBe("pwd\r");
  expect(ports.get("alpha")?.sent).toEqual([]);

  // Leave terminal input, focus the left agent pane, and send a prompt there.
  await press(app, ["\u001d", PREFIX, "h", "i", "hi alpha", "\r"]);
  expect(ports.get("alpha")?.sent).toEqual(["hi alpha"]);
  // Terminal stays visible in the right split while agent is focused.
  expect(region(test, "pane:1")).toContain("shell ready");
});

it("keeps splits when opening diff (gd) and editor (ge), and returns only that pane when diff exits", async () => {
  const { app, test, exitTerminal } = await splitSetup();
  // Open alpha, split right, open diff in right pane.
  await press(app, ["\r", PREFIX, "%", "g", "d"]);
  await settleUntil(app.lastFrame, "tig diff view");
  expect(region(test, "pane:0")).toContain("hello alpha");
  expect(region(test, "pane:1")).toContain("tig diff view");
  expect(app.lastFrame()).toContain("Terminal input");

  // Exiting diff returns the right pane to alpha while keeping the left pane intact.
  exitTerminal("lg");
  await settle();
  expect(app.lastFrame()).not.toContain("tig diff view");
  expect(region(test, "pane:0")).toContain("hello alpha");
  expect(region(test, "pane:1")).toContain("hello alpha");
  expect(app.lastFrame()).toContain("NORMAL");

  // Open workspace editor in the right pane beside alpha.
  await press(app, ["g", "e"]);
  await settleUntil(app.lastFrame, "nvim editor view");
  expect(region(test, "pane:0")).toContain("hello alpha");
  expect(region(test, "pane:1")).toContain("nvim editor view");
});

it("splits directly from an editor pane to show editor and diff side by side", async () => {
  const { app, test } = await splitSetup();
  await press(app, ["\r", "g", "e"]);
  await settleUntil(app.lastFrame, "nvim editor view");
  // Leave terminal input, split right from the editor pane, then open diff in the new pane.
  await press(app, ["\u001d", PREFIX, "%", "g", "d"]);
  await settleUntil(app.lastFrame, "tig diff view");
  expect(region(test, "pane:0")).toContain("nvim editor view");
  expect(region(test, "pane:1")).toContain("tig diff view");
});

it("opens terminal, editor, diff, and existing terminals in a split from Command Center", async () => {
  const { app, test } = await splitSetup();
  await press(app, ["\r"]);
  await settleUntil(app.lastFrame, "hello alpha");

  // Open changes in split right
  await press(app, ["\u000b", "open changes in split", "\r"]);
  await settleUntil(app.lastFrame, "tig diff view");
  expect(region(test, "pane:0")).toContain("hello alpha");
  expect(region(test, "pane:1")).toContain("tig diff view");

  // Delete that split via Command Center ("delete split")
  await press(app, ["\u001d", "\u000b", "delete split", "\r"]);
  expect(test.renderer.root.findDescendantById("pane:1")).toBeUndefined();
  expect(region(test, "pane:0")).toContain("hello alpha");

  // Open workspace in editor in split right
  await press(app, ["\u000b", "editor in split", "\r"]);
  await settleUntil(app.lastFrame, "nvim editor view");
  expect(region(test, "pane:0")).toContain("hello alpha");
  expect(region(test, "pane:2")).toContain("nvim editor view");

  // Close with Ctrl-w q, then New terminal in split right
  await press(app, ["\u001d", "\u0017", "q"]);
  expect(test.renderer.root.findDescendantById("pane:2")).toBeUndefined();
  await press(app, ["\u000b", "new terminal in split", "\r"]);
  await settleUntil(app.lastFrame, "fresh shell ready");
  expect(region(test, "pane:0")).toContain("hello alpha");
  expect(region(test, "pane:3")).toContain("fresh shell ready");

  // Close with Ctrl-w c, then open existing Shell in split right
  await press(app, ["\u001d", "\u0017", "c"]);
  await press(app, ["\u000b", "open shell in split", "\r"]);
  await settleUntil(app.lastFrame, "shell ready");
  expect(region(test, "pane:0")).toContain("hello alpha");
  expect(region(test, "pane:4")).toContain("shell ready");
});

it("deletes splits with prefix x or clicking the pane close button without closing tabs", async () => {
  const { app, test, closedTabs, killed } = await splitSetup();
  await press(app, ["\r"]);
  // Single pane has no close-split button.
  expect(test.renderer.root.findDescendantById("pane-close:0")).toBeUndefined();

  // Split right and open terminal in pane:1.
  await press(app, [PREFIX, "%", "g", "t", "g", "t"]);
  await settleUntil(app.lastFrame, "shell ready");
  const closeRight = box(test, "pane-close:1");
  expect(box(test, "pane-close:0")).toBeDefined();

  // Click the close button on pane:1 (focused): deletes pane:1, keeps alpha and Shell tab alive.
  await test.mockMouse.click(closeRight.x + 1, closeRight.y);
  await settle();
  expect(test.renderer.root.findDescendantById("pane:1")).toBeUndefined();
  expect(test.renderer.root.findDescendantById("pane-close:0")).toBeUndefined();
  expect(region(test, "pane:0")).toContain("hello alpha");
  expect(
    test.renderer.root.findDescendantById("tab:terminal:shell"),
  ).toBeDefined();
  expect(closedTabs).toEqual([]);
  expect(killed).toEqual([]);

  // Split again (alpha | shell), stay focused on shell (pane:2), click close on unfocused pane:0!
  await press(app, [PREFIX, "%", "g", "t", "g", "t"]);
  await settleUntil(app.lastFrame, "shell ready");
  const closeLeft = box(test, "pane-close:0");
  await test.mockMouse.click(closeLeft.x + 1, closeLeft.y);
  await settle();
  expect(test.renderer.root.findDescendantById("pane:0")).toBeUndefined();
  expect(region(test, "pane:2")).toContain("shell ready");
  expect(test.renderer.root.findDescendantById("pane-close:2")).toBeUndefined();

  // Split down from terminal pane and close with prefix x.
  await press(app, [PREFIX, '"']);
  expect(test.renderer.root.findDescendantById("pane:3")).toBeDefined();
  await press(app, [PREFIX, "x"]);
  expect(test.renderer.root.findDescendantById("pane:3")).toBeUndefined();
  expect(region(test, "pane:2")).toContain("shell ready");
});

it("splits any tab from its right-click context menu", async () => {
  const { app, test } = await splitSetup();
  await press(app, ["\r"]);
  const shellTab = box(test, "tab:terminal:shell");
  await test.mockMouse.click(shellTab.x + 1, shellTab.y, 2);
  await settle();
  expect(app.lastFrame()).toContain("Split right");
  expect(app.lastFrame()).toContain("Split down");
  await press(app, ["v"]);
  await settleUntil(app.lastFrame, "shell ready");
  expect(region(test, "pane:0")).toContain("hello alpha");
  expect(region(test, "pane:1")).toContain("shell ready");
});

it("remembers mixed agent + terminal splits across workspace switches and restarts", async () => {
  const file = memoryFile();
  const layouts = await loadLayoutMemory(file, manual);
  const first = await splitSetup({ layouts });
  await press(first.app, ["\r", PREFIX, "%", "g", "t", "g", "t"]);
  await settleUntil(first.app.lastFrame, "shell ready");
  expect(region(first.test, "pane:0")).toContain("hello alpha");
  expect(region(first.test, "pane:1")).toContain("shell ready");

  // Switch to workspace two and back: both alpha and shell return.
  await press(first.app, ["]"]);
  expect(first.app.lastFrame()).toContain("hello gamma");
  await press(first.app, ["["]);
  await settleUntil(first.app.lastFrame, "shell ready");
  expect(region(first.test, "pane:0")).toContain("hello alpha");
  expect(region(first.test, "pane:1")).toContain("shell ready");

  await layouts.flush();
  const restarted = await loadLayoutMemory(memoryFile(file.contents), manual);
  const second = await splitSetup({ layouts: restarted });
  await settleUntil(second.app.lastFrame, "shell ready");
  expect(region(second.test, "pane:0")).toContain("hello alpha");
  expect(region(second.test, "pane:1")).toContain("shell ready");
});
