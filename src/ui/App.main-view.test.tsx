import { expect, it } from "vitest";
import type { ProviderSubagentUpdate } from "../connection/ports.js";
import { createProviderSubagentStore } from "../state/provider-subagents.js";
import {
  agents,
  rowText,
  settle,
  settleUntil,
  setup,
} from "../test/app-harness.js";
import {
  agent,
  idleSubscription,
  NO_PROJECT_ACTIONS,
} from "../test/fixtures.js";
import { promptEditing } from "../test/prompt-editing.js";
import type { AppProps } from "./App.js";
import { BINDINGS } from "./input/bindings.js";
import { applyKeyOverrides } from "./input/key-overrides.js";
import { loadLayoutMemory } from "./layout/layout-memory.js";

type Harness = Awaited<ReturnType<typeof setup>>;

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
const PREFIX = "\u0002";

async function press(app: Harness["app"], keys: string[]) {
  for (const key of keys) {
    app.stdin.write(key);
    await settle();
  }
}
interface StartOptions {
  catalog?: Parameters<typeof setup>[4];
  terminals?: AppProps["terminals"];
  management?: AppProps["management"];
}
function start(
  extra: Parameters<typeof setup>[8] = {},
  list = agents,
  options: StartOptions = {},
) {
  return setup(
    list,
    40,
    false,
    {},
    options.catalog,
    options.terminals,
    options.management,
    undefined,
    extra,
  );
}
/** A bare Esc is only read once no escape sequence follows it. */
async function esc(app: Harness["app"]) {
  app.stdin.write("\u001b");
  await new Promise((resolve) => setTimeout(resolve, 40));
  await settle();
}
/** Management actions that record closed tabs; agents need a sent message to get the confirmation. */
function closing() {
  const closed: string[] = [];
  const management: NonNullable<AppProps["management"]> = {
    ...NO_PROJECT_ACTIONS,
    baseBranches: async () => ({ branches: ["main"], defaultBranch: "main" }),
    openFile: async () => {
      throw Error("Unexpected");
    },
    createWorkspace: async () => {
      throw Error("Unexpected create");
    },
    createAgent: async () => agent("new"),
    createTerminal: async () => {
      throw Error("Unexpected terminal");
    },
    renameWorkspace: async () => {},
    renameTab: async () => {},
    closeTab: async (tab) => {
      closed.push(tab.key);
    },
    archiveWorkspace: async () => {},
  };
  return { closed, management };
}
function messaged<T>(list: readonly T[]): T[] {
  return list.map((value) => ({
    ...value,
    lastUserMessageAt: "2026-11-03T00:00:00Z",
  }));
}
/** Workspace one with three agents, in tab order alpha, beta, delta. */
const three = [
  ...agents,
  agent("delta", {
    title: "Delta agent",
    cwd: "/repo/one",
    workspaceId: "one",
  }),
];
/** Promote bound to `=`; it has no default key. */
function promoteKey() {
  const { bindings, errors } = applyKeyOverrides(
    BINDINGS,
    new Map([["main.promote", ["="]]]),
  );
  if (errors.length) throw Error(errors.join("; "));
  return { bindings };
}
function terminalApi(): NonNullable<AppProps["terminals"]> {
  const terminal = {
    id: "shell",
    current: () => null,
    refresh: async () => null,
    write: (data: string) => data.length,
    sendKeys: () => 0,
    capture: async () => ({
      terminalId: "shell",
      requestId: "r",
      lines: ["ready"],
      totalLines: 1,
    }),
    rename: async () => {},
    subscribe: idleSubscription,
    kill: async () => {},
  };
  return { ref: () => terminal };
}
function find(test: Harness["test"], id: string) {
  return test.renderer.root.findDescendantById(id) ?? null;
}
function box(test: Harness["test"], id: string) {
  const found = find(test, id);
  if (!found) throw Error(`Missing ${id}`);
  return found;
}
/** The screen text inside the element `id`. */
function region(test: Harness["test"], id: string): string {
  const { x, y, width, height } = box(test, id);
  return test
    .captureCharFrame()
    .split("\n")
    .slice(y, y + height)
    .map((line) => line.slice(x, x + width))
    .join("\n");
}

it("shows main on top, the others list and the selected other below, without the sidebar", async () => {
  const { app, test } = await start();
  await press(app, ["\r"]);
  expect(app.lastFrame()).toContain("/repo/two");
  await press(app, ["M"]);
  expect(app.lastFrame()).not.toContain("/repo/two");
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(region(test, "pane:other")).toContain("hello beta");
  const main = box(test, "pane:main");
  const other = box(test, "pane:other");
  const list = box(test, "others-list");
  expect(main.x).toBe(0);
  expect(main.width).toBe(120);
  expect(main.y + main.height).toBe(other.y);
  expect(list.y).toBe(other.y);
  expect(list.x).toBe(0);
  expect(list.width).toBe(28);
  expect(other.x).toBe(28);
  expect(rowText(test, "other:agent:beta")).toContain("Beta agent");
  expect(find(test, "other:agent:alpha")).toBeNull();
  // The promote action has no key, so the status hints do not list it.
  expect(app.lastFrame()).not.toContain("Make main agent");
});

it("returns to the sidebar and the same splits on leaving", async () => {
  const { app, test } = await start();
  // alpha | beta, side by side.
  await press(app, ["\r", PREFIX, "%", "g", "t"]);
  const before = [box(test, "pane:0").width, box(test, "pane:1").x];
  await press(app, ["M"]);
  expect(find(test, "pane:0")).toBeNull();
  expect(find(test, "others-list")).not.toBeNull();
  await press(app, ["M"]);
  expect(find(test, "others-list")).toBeNull();
  expect(find(test, "pane:main")).toBeNull();
  expect(app.lastFrame()).toContain("/repo/two");
  expect([box(test, "pane:0").width, box(test, "pane:1").x]).toEqual(before);
  expect(region(test, "pane:0")).toContain("hello alpha");
  expect(region(test, "pane:1")).toContain("hello beta");
});

it("is per workspace", async () => {
  const { app, test } = await start();
  await press(app, ["\r", "M", "]"]);
  expect(find(test, "others-list")).toBeNull();
  expect(app.lastFrame()).toContain("hello gamma");
  expect(app.lastFrame()).toContain("/repo/one");
  await press(app, ["["]);
  expect(find(test, "others-list")).not.toBeNull();
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(app.lastFrame()).not.toContain("/repo/two");
});

it("hides the others list with the sidebar key", async () => {
  const { app, test } = await start();
  await press(app, ["\r", "M", "\\"]);
  expect(find(test, "others-list")).toBeNull();
  expect(box(test, "pane:other").x).toBe(0);
  expect(box(test, "pane:other").width).toBe(120);
  expect(app.lastFrame()).not.toContain("/repo/two");
  await press(app, ["\\"]);
  expect(box(test, "others-list").width).toBe(28);
});

it("comes back after a restart, and leaving it restores the splits", async () => {
  const file = memoryFile();
  const layouts = await loadLayoutMemory(file, manual);
  const { app } = await start({ layouts });
  await press(app, ["\r", PREFIX, "%", "g", "t", "M"]);
  await layouts.flush();
  const saved: unknown = JSON.parse(file.contents ?? "null");
  expect(saved).toMatchObject({
    workspaces: {
      one: {
        main: {
          on: true,
          mainAgentId: "alpha",
          other: "agent:beta",
          listShown: true,
        },
      },
    },
  });

  const restarted = await loadLayoutMemory(memoryFile(file.contents), manual);
  const second = await start({ layouts: restarted });
  await press(second.app, ["\r"]);
  expect(find(second.test, "others-list")).not.toBeNull();
  expect(region(second.test, "pane:main")).toContain("hello alpha");
  expect(region(second.test, "pane:other")).toContain("hello beta");
  await press(second.app, ["M"]);
  expect(find(second.test, "others-list")).toBeNull();
  expect(region(second.test, "pane:0")).toContain("hello alpha");
  expect(region(second.test, "pane:1")).toContain("hello beta");
});

it("with a single agent, shows it as main and a hint for the rest", async () => {
  const { app, test } = await start(
    {},
    agents.filter((agent) => agent.id !== "beta"),
  );
  await press(app, ["\r", "M"]);
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(region(test, "pane:other")).toContain("No other tabs");
});

it("the other pane follows the list cursor", async () => {
  const { app, test } = await start({}, three);
  await press(app, ["\r", "M", "\t", "j"]);
  expect(region(test, "pane:other")).toContain("hello delta");
  expect(region(test, "pane:main")).toContain("hello alpha");
  await press(app, ["k"]);
  expect(region(test, "pane:other")).toContain("hello beta");
  await press(app, ["G"]);
  expect(region(test, "pane:other")).toContain("hello delta");
  await press(app, ["g", "g"]);
  expect(region(test, "pane:other")).toContain("hello beta");
});

it("cursoring past an unread agent leaves it unread until its pane is focused", async () => {
  const unread = {
    requiresAttention: true,
    attentionReason: "finished" as const,
    attentionTimestamp: "2026-11-04T00:00:05Z",
  };
  const { app, test } = await start(
    {},
    three.map((entry) =>
      entry.id === "delta" ? { ...entry, ...unread } : entry,
    ),
  );
  await press(app, ["\r", "M", "\t", "j", "k"]);
  expect(rowText(test, "other:agent:delta")).toContain("●");
  await press(app, ["j", "\r"]);
  expect(region(test, "pane:other")).toContain("hello delta");
  expect(rowText(test, "other:agent:delta")).not.toContain("●");
});

it("digits and g t pick list rows and never replace main", async () => {
  const { app, test } = await start({}, three);
  await press(app, ["\r", "M", "2"]);
  expect(region(test, "pane:other")).toContain("hello delta");
  expect(region(test, "pane:main")).toContain("hello alpha");
  await press(app, ["g", "t"]);
  expect(region(test, "pane:other")).toContain("hello beta");
  await press(app, ["g", "t"]);
  expect(region(test, "pane:other")).toContain("hello delta");
  expect(region(test, "pane:main")).toContain("hello alpha");
});

it("moves focus between main, the other pane and the list", async () => {
  const { app, test } = await start({}, three);
  await press(app, ["\r", "M", PREFIX, "j", "i", "zzz", "\u001b"]);
  expect(region(test, "pane:other")).toContain("zzz");
  expect(region(test, "pane:main")).not.toContain("zzz");
  // Left of the other pane is the list: j moves its selection.
  await press(app, [PREFIX, "h", "j"]);
  expect(region(test, "pane:other")).toContain("hello delta");
  // Up from the list is main.
  await press(app, [PREFIX, "k", "i", "qqq", "\u001b"]);
  expect(region(test, "pane:main")).toContain("qqq");
  // Prefix o cycles main, other pane, list.
  await press(app, [PREFIX, "o", PREFIX, "o", "k"]);
  expect(region(test, "pane:other")).toContain("hello beta");
});

it("Esc in a pane focuses the list", async () => {
  const { app, test } = await start({}, three);
  await press(app, ["\r", "M", "\u001b"]);
  // A bare Esc is only read once no escape sequence follows it.
  await new Promise((resolve) => setTimeout(resolve, 40));
  await press(app, ["j"]);
  expect(region(test, "pane:other")).toContain("hello delta");
});

it("promote swaps main with the selected other", async () => {
  const { app, test } = await start(promoteKey(), three);
  await press(app, ["\r", "M", PREFIX, "j", "="]);
  expect(region(test, "pane:main")).toContain("hello beta");
  expect(region(test, "pane:other")).toContain("hello alpha");
  expect(find(test, "other:agent:alpha")).not.toBeNull();
  expect(find(test, "other:agent:beta")).toBeNull();
  // Focus is on the new main.
  await press(app, ["i", "zzz", "\u001b"]);
  expect(region(test, "pane:main")).toContain("zzz");
});

it("promote from the normal layout turns main view on, and leaving restores that layout", async () => {
  const { app, test } = await start(promoteKey(), three);
  await press(app, ["\r", "g", "t", "="]);
  expect(find(test, "others-list")).not.toBeNull();
  expect(region(test, "pane:main")).toContain("hello beta");
  expect(find(test, "other:agent:alpha")).not.toBeNull();
  await press(app, ["M"]);
  expect(find(test, "others-list")).toBeNull();
  expect(region(test, "pane:0")).toContain("hello beta");
});

it("refuses to promote a tab that is not a live agent", async () => {
  const { app, test } = await start(promoteKey(), agents, {
    terminals: terminalApi(),
  });
  await press(app, ["\r", "M", "\t", "G", "="]);
  expect(app.lastFrame()).toContain("Only a live agent can be main");
  expect(region(test, "pane:main")).toContain("hello alpha");
});

it("refuses to split or close panes", async () => {
  const { app, test } = await start({}, three);
  await press(app, ["\r", "M", PREFIX, "%"]);
  expect(app.lastFrame()).toContain("Leave main view (M)");
  expect(find(test, "pane:0")).toBeNull();
  await press(app, [PREFIX, "x"]);
  expect(find(test, "pane:main")).not.toBeNull();
  expect(find(test, "pane:other")).not.toBeNull();
  expect(region(test, "pane:main")).toContain("hello alpha");
});

it("picks the next agent when main is archived", async () => {
  const { app, test, agentsPort } = await start({}, three);
  await press(app, ["\r", "M"]);
  const alpha = three.find((entry) => entry.id === "alpha");
  if (!alpha) throw Error("Missing alpha");
  agentsPort.handler?.({
    kind: "upsert",
    agent: { ...alpha, archivedAt: "2026-11-05T00:00:00Z" },
  });
  await settle();
  expect(region(test, "pane:main")).toContain("hello beta");
  expect(region(test, "pane:other")).toContain("hello delta");
  expect(find(test, "other:agent:beta")).toBeNull();
});

it("runs a terminal in the other pane, not over the whole area", async () => {
  const { app, test } = await start({}, agents, { terminals: terminalApi() });
  await press(app, ["\r", "M", "\t", "G"]);
  expect(rowText(test, "other:terminal:shell")).toContain("Shell");
  // Selecting the row shows the terminal live below, like any other tab.
  await settleUntil(() => region(test, "pane:other"), "ready");
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(find(test, "others-list")).not.toBeNull();
  expect(app.lastFrame()).not.toContain("/repo/two");
  // Enter focuses its pane; i types into the terminal.
  await press(app, ["\r", "i"]);
  expect(app.lastFrame()).toContain("Terminal input");
  expect(region(test, "pane:main")).toContain("hello alpha");
  // Ctrl-] returns to the TUI's keys; up is main, which was never covered.
  await press(app, ["\u001d", PREFIX, "k", "i", "zzz"]);
  await esc(app);
  expect(region(test, "pane:main")).toContain("zzz");
  expect(region(test, "pane:other")).toContain("ready");
  // The tab keys walk on from the terminal's row to an agent row.
  await press(app, ["g", "t"]);
  expect(region(test, "pane:other")).toContain("hello beta");
});

it("prefix z expands the focused pane to the whole area, a terminal included", async () => {
  const { app, test } = await start({}, agents, { terminals: terminalApi() });
  await press(app, ["\r", "M", "\t", "G", "\r"]);
  await settleUntil(() => region(test, "pane:other"), "ready");
  await press(app, [PREFIX, "z"]);
  const zoomed = box(test, "pane:other");
  expect([zoomed.x, zoomed.y, zoomed.width, zoomed.height]).toEqual([
    0, 0, 120, 39,
  ]);
  expect(region(test, "pane:other")).toContain("ready");
  expect(find(test, "others-list")).toBeNull();
  await press(app, [PREFIX, "z"]);
  expect(box(test, "pane:other").y).toBe(23);
  expect(find(test, "others-list")).not.toBeNull();
  // Main zooms the same way.
  await press(app, [PREFIX, "k", PREFIX, "z"]);
  expect(box(test, "pane:main").height).toBe(39);
  expect(region(test, "pane:main")).toContain("hello alpha");
});

it("opens the changes view in the other pane and returns to the pane it came from", async () => {
  const shell = {
    id: "shell",
    workspaceId: "one",
    cwd: "/repo/one",
    name: "Shell",
  };
  const tool = { id: "lg", workspaceId: "one", cwd: "/repo/one", name: "tig" };
  let setTerminals: (terminals: (typeof shell)[]) => void = () => {};
  const management: NonNullable<AppProps["management"]> = {
    ...closing().management,
    openFile: async () => {
      setTerminals([shell, tool]);
      return tool;
    },
  };
  const handle = (id: string) => ({
    id,
    current: () => null,
    refresh: async () => null,
    write: (data: string) => data.length,
    sendKeys: () => 0,
    capture: async () => ({
      terminalId: id,
      requestId: "r",
      lines: [id === "lg" ? "tig main view" : "$"],
      totalLines: 1,
    }),
    rename: async () => {},
    subscribe: idleSubscription,
    kill: async () => {},
  });
  const result = await start({ diffTool: "tig status" }, agents, {
    terminals: {
      ref: (terminal) =>
        handle(typeof terminal === "string" ? terminal : terminal.id),
    },
    management,
  });
  setTerminals = result.setTerminals;
  const { app, test } = result;
  // From the main pane, g d: the tool runs below and takes the keys; main stays put.
  await press(app, ["\r", "M", "g", "d"]);
  await settleUntil(() => region(test, "pane:other"), "tig main view");
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(region(test, "pane:main")).not.toContain("tig main view");
  expect(app.lastFrame()).toContain("Terminal input");
  expect(rowText(test, "other:terminal:lg")).toContain("tig");
  // Quitting the tool closes its tab and puts focus back on main.
  result.exitTerminal("lg");
  await settleUntil(() => region(test, "pane:other"), "hello beta");
  expect(find(test, "other:terminal:lg")).toBeNull();
  await press(app, ["i", "zzz"]);
  await esc(app);
  expect(region(test, "pane:main")).toContain("zzz");
});

it("keeps main view when the shown other closes next to a terminal", async () => {
  const closed: string[] = [];
  const management: NonNullable<AppProps["management"]> = {
    ...NO_PROJECT_ACTIONS,
    baseBranches: async () => ({ branches: ["main"], defaultBranch: "main" }),
    openFile: async () => {
      throw Error("Unexpected");
    },
    createWorkspace: async () => {
      throw Error("Unexpected create");
    },
    createAgent: async () => agent("new"),
    createTerminal: async () => {
      throw Error("Unexpected terminal");
    },
    renameWorkspace: async () => {},
    renameTab: async () => {},
    closeTab: async (tab) => {
      closed.push(tab.key);
    },
    archiveWorkspace: async () => {},
  };
  const { app, test } = await start(
    {},
    agents.map((value) => ({
      ...value,
      lastUserMessageAt: "2026-11-03T00:00:00Z",
    })),
    { terminals: terminalApi(), management },
  );
  // Tabs: alpha (main), beta, the Shell terminal. Close beta from the other pane.
  await press(app, ["\r", "M", PREFIX, "j", "Z", "Q", "y"]);
  expect(closed).toEqual(["agent:beta"]);
  expect(find(test, "others-list")).not.toBeNull();
  expect(find(test, "pane:main")).not.toBeNull();
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(find(test, "other:agent:beta")).toBeNull();
});

it("shows a new agent in the other pane before the daemon lists it", async () => {
  const { app, test, agentsPort } = await start({}, agents, {
    catalog: "agents",
  });
  agentsPort.created = agent("created", {
    title: "Created agent",
    cwd: "/repo/one",
    workspaceId: "one",
  });
  await press(app, [
    "\r",
    "M",
    "\u000b",
    "new agent",
    "\r",
    "\r",
    "\r",
    "\r",
    "\r",
    "hi",
    "\r",
  ]);
  expect(agentsPort.createdWorkspaces).toEqual(["one"]);
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(region(test, "pane:other")).toContain("Loading…");
  agentsPort.handler?.({ kind: "upsert", agent: agentsPort.created });
  await settle();
  expect(region(test, "pane:other")).toContain("hello created");
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(rowText(test, "other:agent:created")).toContain("Created agent");
});

it("focusing the list clears zoom", async () => {
  const { app, test } = await start({}, three);
  await press(app, ["\r", "M", PREFIX, "z"]);
  expect(find(test, "others-list")).toBeNull();
  await press(app, ["\t"]);
  expect(find(test, "others-list")).not.toBeNull();
  await press(app, ["j"]);
  expect(region(test, "pane:other")).toContain("hello delta");
});

it("opens main's provider subagent in the other pane", async () => {
  const push: { handler: ((update: ProviderSubagentUpdate) => void) | null } = {
    handler: null,
  };
  const subagents = createProviderSubagentStore({
    async list(parentAgentId) {
      return parentAgentId === "alpha"
        ? [
            {
              id: "task",
              parentAgentId: "alpha",
              provider: "claude",
              title: "Explore",
              description: "Find the parser",
              status: "running",
              createdAt: "2026-11-03T00:00:05Z",
              updatedAt: "2026-11-03T00:00:05Z",
              toolCallId: null,
            },
          ]
        : [];
    },
    observe(handler) {
      push.handler = handler;
      return () => {};
    },
    async timeline() {
      return {
        epoch: "e",
        error: null,
        reset: false,
        staleCursor: false,
        gap: false,
        hasOlder: false,
        hasNewer: false,
        endCursor: { epoch: "e", seq: 1 },
        window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
        rows: [
          {
            seq: 1,
            timestamp: "2026-11-03T00:00:06Z",
            item: { type: "assistant_message", text: "parser lives in src" },
          },
        ],
      };
    },
  });
  const { app, test } = await start({ subagents });
  // The main pane has focus; pick the subagent from its popup.
  await press(app, ["\r", "M", "s", "\r"]);
  await settleUntil(() => app.lastFrame(), "parser lives in src");
  expect(region(test, "pane:other")).toContain("parser lives in src");
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(region(test, "pane:main")).not.toContain("parser lives in src");
  expect(rowText(test, "other:subagent:alpha:task")).toContain("Explore");
  // Moving to an agent row shows that agent's own chat again.
  await press(app, ["\t", "k"]);
  expect(region(test, "pane:other")).toContain("hello beta");
  expect(region(test, "pane:other")).not.toContain("parser lives in src");
});

it("promotes from a list row's menu, and offers it on tabs in the normal layout", async () => {
  const { app, test } = await start({}, three);
  await press(app, ["\r", "M"]);
  const row = box(test, "other:agent:delta");
  await test.mockMouse.click(row.x + 2, row.y, 2);
  await settle();
  expect(app.lastFrame()).toContain("Make main");
  await press(app, ["m"]);
  expect(region(test, "pane:main")).toContain("hello delta");
  expect(find(test, "other:agent:alpha")).not.toBeNull();
  // Main's own tab has no Make main row.
  const strip = box(test, "tab:agent:delta");
  await test.mockMouse.click(strip.x + 2, strip.y, 2);
  await settle();
  expect(app.lastFrame()).toContain("Rename");
  expect(app.lastFrame()).not.toContain("Make main");
});

it("coming back to a workspace in main view keeps its parked splits and the pane you left", async () => {
  const layouts = await loadLayoutMemory(memoryFile(), manual);
  const { app, test } = await start({ layouts }, three);
  // alpha | beta in splits, then main view with delta selected and focused below.
  await press(app, ["\r", PREFIX, "%", "g", "t", "M", "2"]);
  expect(region(test, "pane:other")).toContain("hello delta");
  await press(app, ["]"]);
  expect(app.lastFrame()).toContain("hello gamma");
  await press(app, ["["]);
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(region(test, "pane:other")).toContain("hello delta");
  // Focus is back in the pane you left.
  await press(app, ["i", "zzz"]);
  await esc(app);
  expect(region(test, "pane:other")).toContain("zzz");
  // The parked splits were not touched by the tab that was open.
  await press(app, ["M"]);
  expect(region(test, "pane:0")).toContain("hello alpha");
  expect(region(test, "pane:1")).toContain("hello beta");
});

it("closes the highlighted row, not the pane focused before the list", async () => {
  const { closed, management } = closing();
  const { app, test } = await start({}, messaged(three), { management });
  // Focus was on main; the list's selection is delta.
  await press(app, ["\r", "M", "\t", "j", "Z", "Q", "y"]);
  expect(closed).toEqual(["agent:delta"]);
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(find(test, "other:agent:delta")).toBeNull();
});

it("turning main view on keeps the tab you were on as the selected other", async () => {
  const { app, test } = await start({}, three);
  await press(app, ["\r", "g", "t", "g", "t", "M"]);
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(region(test, "pane:other")).toContain("hello delta");
  // Select beta, leave, and come back from the delta tab: delta is shown again.
  await press(app, ["\t", "k"]);
  expect(region(test, "pane:other")).toContain("hello beta");
  await press(app, ["M", "M"]);
  expect(region(test, "pane:other")).toContain("hello delta");
});

it("prefix Space puts main beside the other pane, with no list, and back", async () => {
  const { app, test } = await start({}, three);
  await press(app, ["\r", "M", PREFIX, " "]);
  expect(find(test, "others-list")).toBeNull();
  const main = box(test, "pane:main");
  const other = box(test, "pane:other");
  expect([main.x, main.y, main.width]).toEqual([0, 0, 60]);
  expect([other.x, other.y, other.width]).toEqual([60, 0, 60]);
  expect(main.height).toBe(other.height);
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(region(test, "pane:other")).toContain("hello beta");
  // With no list, the other pane's tab strip holds every other tab.
  expect(find(test, "tab:other:agent:beta")).not.toBeNull();
  expect(find(test, "tab:other:agent:delta")).not.toBeNull();
  expect(find(test, "tab:other:agent:alpha")).toBeNull();
  // Focus moves right and left between the two panes.
  await press(app, [PREFIX, "l", "i", "zzz"]);
  await esc(app);
  expect(region(test, "pane:other")).toContain("zzz");
  await press(app, [PREFIX, "h", "i", "qqq"]);
  await esc(app);
  expect(region(test, "pane:main")).toContain("qqq");
  // The tab keys still pick among the others.
  await press(app, ["g", "t"]);
  expect(region(test, "pane:other")).toContain("hello delta");
  // The list key has nothing to toggle here and says so.
  await press(app, ["\\"]);
  expect(app.lastFrame()).toContain("stacked");
  expect(find(test, "others-list")).toBeNull();
  await press(app, [PREFIX, " "]);
  expect(find(test, "others-list")).not.toBeNull();
  expect(box(test, "pane:main").width).toBe(120);
});

it("Tab switches between the two panes when side by side", async () => {
  const { app, test } = await start({}, three);
  await press(app, ["\r", "M", PREFIX, " ", "\t", "i", "zzz"]);
  await esc(app);
  expect(region(test, "pane:other")).toContain("zzz");
  await press(app, ["\t", "i", "qqq"]);
  await esc(app);
  expect(region(test, "pane:main")).toContain("qqq");
});

it("says main view is off when asked to rearrange it", async () => {
  const { app, test } = await start({}, three);
  await press(app, ["\r", PREFIX, " "]);
  expect(app.lastFrame()).toContain("Main view is off (M)");
  expect(find(test, "pane:main")).toBeNull();
});

it("resizes the sections by dragging their borders, and remembers the sizes and arrangement", async () => {
  const file = memoryFile();
  const layouts = await loadLayoutMemory(file, manual);
  const { app, test } = await start({ layouts }, three);
  await press(app, ["\r", "M"]);
  // Main's bottom border is the handle: 39 rows, 23 of them main's.
  expect(box(test, "pane:main").height).toBe(23);
  await test.mockMouse.drag(10, 22, 10, 29);
  await settle();
  expect(box(test, "pane:main").height).toBe(30);
  expect(box(test, "pane:other").y).toBe(30);
  expect(box(test, "others-list").y).toBe(30);
  // The list's right border sets its width.
  await test.mockMouse.drag(27, 35, 35, 35);
  await settle();
  expect(box(test, "others-list").width).toBe(36);
  expect(box(test, "pane:other").x).toBe(36);
  // Side by side has its own size.
  await press(app, [PREFIX, " "]);
  expect(box(test, "pane:main").width).toBe(60);
  await test.mockMouse.drag(59, 10, 79, 10);
  await settle();
  expect(box(test, "pane:main").width).toBe(80);
  expect(box(test, "pane:other").x).toBe(80);
  await layouts.flush();

  const restarted = await loadLayoutMemory(memoryFile(file.contents), manual);
  const second = await start({ layouts: restarted }, three);
  await press(second.app, ["\r"]);
  expect(box(second.test, "pane:main").width).toBe(80);
  expect(find(second.test, "others-list")).toBeNull();
  await press(second.app, [PREFIX, " "]);
  expect(box(second.test, "pane:main").height).toBe(30);
  expect(box(second.test, "others-list").width).toBe(36);
});

it("a click on a border still leaves the chats readable and the sizes unchanged", async () => {
  const { app, test } = await start({}, three);
  await press(app, ["\r", "M"]);
  await test.mockMouse.click(10, 22);
  await settle();
  expect(box(test, "pane:main").height).toBe(23);
  expect(region(test, "pane:main")).toContain("hello alpha");
  // The border is still drawn under the handle.
  expect(app.lastFrame().split("\n")[22]).toContain("└");
});

const CTRL_G = "\u0007";

it("Ctrl-G edits the prompt in an editor inside the pane it was pressed in", async () => {
  const fake = promptEditing();
  const result = await start({}, three, fake);
  fake.attach(result);
  const { app, test } = result;
  await press(app, ["\r", "M", "i", "draft", CTRL_G]);
  await settleUntil(() => region(test, "pane:main"), "editing prompt");
  expect(region(test, "pane:main")).toContain("editing prompt");
  // The editor is a terminal on the agent's host, given the prompt and the file editor.
  expect(fake.opened).toHaveLength(1);
  const [request] = fake.opened;
  expect(request?.name).toBe("Prompt");
  expect(request?.command).toBe("sh");
  expect(request?.args[3]).toMatch(/^\/tmp\/paseo-tui-prompt-.+\.md$/);
  expect(request?.args.slice(4)).toEqual(["draft", "vim"]);
  // It takes the main pane only: the rest of main view stays where it was.
  expect(box(test, "pane:main").height).toBe(23);
  expect(region(test, "pane:other")).toContain("hello beta");
  expect(region(test, "pane:other")).not.toContain("editing prompt");
  expect(find(test, "others-list")).not.toBeNull();
  expect(find(test, "other:terminal:ed")).toBeNull();
  expect(app.lastFrame()).toContain("Terminal input");
  // Saving and quitting puts the edited text in the prompt and removes the file.
  fake.host.exited = true;
  result.exitTerminal("ed");
  await settleUntil(() => region(test, "pane:main"), "edited text");
  expect(region(test, "pane:main")).not.toContain("editing prompt");
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(fake.removed).toEqual([request?.args[3]]);
  expect(find(test, "other:terminal:ed")).toBeNull();
});

it("keeps the prompt when the editor exits with an error", async () => {
  const fake = promptEditing();
  fake.host.saved = null;
  const result = await start({}, three, fake);
  fake.attach(result);
  const { app, test } = result;
  await press(app, ["\r", "M", "i", "draft", CTRL_G]);
  await settleUntil(() => region(test, "pane:main"), "editing prompt");
  expect(region(test, "pane:main")).toContain("editing prompt");
  fake.host.exited = true;
  result.exitTerminal("ed");
  await settleUntil(() => region(test, "pane:main"), "draft");
  expect(region(test, "pane:main")).not.toContain("editing prompt");
  expect(fake.removed).toEqual([]);
});

it("Ctrl-G in the other pane opens the editor there, leaving main alone", async () => {
  const fake = promptEditing();
  const result = await start({}, three, fake);
  fake.attach(result);
  const { app, test } = result;
  await press(app, ["\r", "M", PREFIX, "j", "i", "note", CTRL_G]);
  await settleUntil(() => region(test, "pane:other"), "editing prompt");
  expect(region(test, "pane:main")).toContain("hello alpha");
  expect(region(test, "pane:main")).not.toContain("editing prompt");
  expect(box(test, "pane:other").y).toBe(23);
  // Prefix z gives the editor the whole area, and back.
  await press(app, ["\u001d", PREFIX, "z"]);
  expect(box(test, "pane:other").height).toBe(39);
  expect(region(test, "pane:other")).toContain("editing prompt");
  await press(app, [PREFIX, "z"]);
  fake.host.exited = true;
  result.exitTerminal("ed");
  await settleUntil(() => region(test, "pane:other"), "edited text");
});

it("says the daemon needs updating when it cannot read the edited prompt back", async () => {
  const fake = promptEditing({ files: false });
  const result = await start({}, three, fake);
  fake.attach(result);
  const { app, test } = result;
  await press(app, ["\r", "M", "i", "draft", CTRL_G]);
  await settleUntil(() => app.lastFrame(), "Update the Paseo daemon");
  expect(app.lastFrame()).toContain("Update the Paseo daemon");
  expect(fake.opened).toEqual([]);
  expect(region(test, "pane:main")).toContain("draft");
});

it("stops the prompt editor and removes its file when the agent goes away", async () => {
  const fake = promptEditing();
  const result = await start({}, three, fake);
  fake.attach(result);
  const { app, test, agentsPort } = result;
  await press(app, ["\r", "M", "i", "draft", CTRL_G]);
  await settleUntil(() => region(test, "pane:main"), "editing prompt");
  const alpha = three.find((entry) => entry.id === "alpha");
  if (!alpha) throw Error("Missing alpha");
  agentsPort.handler?.({
    kind: "upsert",
    agent: { ...alpha, archivedAt: "2026-11-05T00:00:00Z" },
  });
  await settleUntil(() => region(test, "pane:main"), "hello beta");
  expect(region(test, "pane:main")).toContain("hello beta");
  expect(app.lastFrame()).not.toContain("editing prompt");
  expect(fake.killed).toEqual(["ed"]);
  expect(fake.removed).toEqual([fake.opened[0]?.args[3]]);
});
