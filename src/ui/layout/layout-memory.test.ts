import { expect, test } from "vitest";
import { layoutsPath, loadLayoutMemory, pruneLayout } from "./layout-memory.js";
import { type MainView, NO_MAIN_VIEW } from "./main-view.js";
import {
  assign,
  EMPTY_PANE,
  initialLayout,
  type Layout,
  paneAgentId,
  panes,
  split,
  toggleZoom,
} from "./split-tree.js";

function storage(initial: string | null = null) {
  const writes: string[] = [];
  return {
    writes,
    async read() {
      return initial;
    },
    async write(contents: string) {
      writes.push(contents);
    },
  };
}
/** A manual timer: `run()` fires whatever is scheduled. */
function scheduler() {
  let pending: (() => void) | null = null;
  return {
    schedule(run: () => void) {
      pending = run;
      return () => {
        pending = null;
      };
    },
    get scheduled() {
      return pending !== null;
    },
    run() {
      const run = pending;
      pending = null;
      run?.();
    },
  };
}
const agentPane = (agentId: string) => ({ kind: "agent" as const, agentId });
const terminalPane = (terminalId: string) => ({
  kind: "terminal" as const,
  terminalId,
});
/** alpha | beta, beta focused and zoomed. */
function twoPanes(): Layout {
  return toggleZoom(
    assign(
      split(assign(initialLayout(), agentPane("alpha")), "right"),
      agentPane("beta"),
    ),
  );
}
const live = new Set(["alpha", "beta"]);

test("state lives under XDG_STATE_HOME, else ~/.local/state", () => {
  expect(layoutsPath({ XDG_STATE_HOME: "/s" }, "/home/me")).toBe(
    "/s/paseo-tui/layouts.json",
  );
  expect(layoutsPath({}, "/home/me")).toBe(
    "/home/me/.local/state/paseo-tui/layouts.json",
  );
});

test("restores a recorded split, pane agents, zoom and tab after a restart", async () => {
  const timer = scheduler();
  const first = storage();
  const memory = await loadLayoutMemory(first, timer);
  memory.record("one", twoPanes(), "agent:beta", NO_MAIN_VIEW);
  expect(first.writes).toEqual([]);
  expect(timer.scheduled).toBe(true);
  timer.run();
  await memory.flush();
  expect(first.writes).toHaveLength(1);

  const reopened = await loadLayoutMemory(
    storage(first.writes[0] ?? null),
    scheduler(),
  );
  expect(reopened.tabs()).toEqual(new Map([["one", "agent:beta"]]));
  expect(reopened.restore("one", { agentIds: live, tabContent: null })).toEqual(
    twoPanes(),
  );
  expect(reopened.restore("two", { agentIds: live, tabContent: null })).toBe(
    null,
  );
});

test("flush writes a pending change at once and skips unchanged records", async () => {
  const timer = scheduler();
  const file = storage();
  const memory = await loadLayoutMemory(file, timer);
  memory.record("one", twoPanes(), "agent:beta", NO_MAIN_VIEW);
  await memory.flush();
  expect(file.writes).toHaveLength(1);
  expect(timer.scheduled).toBe(false);
  memory.record("one", twoPanes(), "agent:beta", NO_MAIN_VIEW);
  expect(timer.scheduled).toBe(false);
  await memory.flush();
  expect(file.writes).toHaveLength(1);
});

test("restoring drops panes whose agents or terminals are gone and shows the opened tab", async () => {
  const memory = await loadLayoutMemory(storage(), scheduler());
  memory.record("one", twoPanes(), "agent:beta", NO_MAIN_VIEW);
  const alone = memory.restore("one", {
    agentIds: new Set(["alpha"]),
    tabContent: null,
  });
  expect(alone && panes(alone).map(paneAgentId)).toEqual(["alpha"]);
  expect(alone?.zoomedId).toBeNull();
  expect(alone?.focusedId).toBe(alone && panes(alone)[0]?.id);

  const focused = memory.restore("one", {
    agentIds: live,
    tabContent: agentPane("alpha"),
  });
  expect(focused?.focusedId).toBe("0");
  const assigned = memory.restore("one", {
    agentIds: new Set([...live, "gamma"]),
    tabContent: agentPane("gamma"),
  });
  expect(assigned && panes(assigned).map(paneAgentId)).toEqual([
    "alpha",
    "gamma",
  ]);
});

test("remembers and prunes terminal panes alongside agents, and reads legacy agentId panes", async () => {
  const mixed = assign(
    split(assign(initialLayout(), agentPane("alpha")), "right"),
    terminalPane("nvim"),
  );
  const file = storage();
  const memory = await loadLayoutMemory(file, scheduler());
  memory.record("one", mixed, "terminal:nvim", NO_MAIN_VIEW);
  await memory.flush();

  const reopened = await loadLayoutMemory(
    storage(file.writes[0] ?? null),
    scheduler(),
  );
  expect(
    reopened.restore("one", {
      agentIds: live,
      terminalIds: new Set(["nvim"]),
      tabContent: terminalPane("nvim"),
    }),
  ).toEqual(mixed);
  const pruned = reopened.restore("one", {
    agentIds: live,
    terminalIds: new Set(),
    tabContent: null,
  });
  expect(pruned && panes(pruned).map((pane) => pane.content)).toEqual([
    agentPane("alpha"),
  ]);

  const legacy = await loadLayoutMemory(
    storage(
      JSON.stringify({
        version: 1,
        workspaces: {
          one: {
            layout: {
              root: { kind: "pane", id: "0", agentId: "alpha" },
              focusedId: "0",
              zoomedId: null,
              nextId: 1,
            },
            tab: "agent:alpha",
          },
        },
      }),
    ),
    scheduler(),
  );
  expect(legacy.restore("one", { agentIds: live, tabContent: null })).toEqual(
    assign(initialLayout(), agentPane("alpha")),
  );
});

test("pruning every pane leaves one empty pane with a fresh id", () => {
  const layout = pruneLayout(twoPanes(), new Set());
  expect(panes(layout)).toEqual([
    { kind: "pane", id: "2", content: EMPTY_PANE },
  ]);
  expect(layout.focusedId).toBe("2");
  expect(layout.nextId).toBe(3);
});

test("ignores malformed state files and entries", async () => {
  const valid = { layout: twoPanes(), tab: "agent:beta" };
  const memory = await loadLayoutMemory(
    storage(
      JSON.stringify({
        version: 1,
        workspaces: {
          one: valid,
          bad: { layout: { root: { kind: "pane" } }, tab: 3 },
        },
      }),
    ),
    scheduler(),
  );
  expect(memory.tabs()).toEqual(new Map([["one", "agent:beta"]]));
  expect(memory.restore("bad", { agentIds: live, tabContent: null })).toBe(
    null,
  );
  for (const text of ["{", "[]", '{"version":2,"workspaces":{}}']) {
    const empty = await loadLayoutMemory(storage(text), scheduler());
    expect(empty.tabs()).toEqual(new Map());
  }
});

const main: MainView = {
  on: true,
  mainAgentId: "alpha",
  other: "agent:beta",
  listShown: false,
  arrangement: "side",
  stackedShare: 0.75,
  sideShare: 0.4,
  listWidth: 20,
};
function savedEntry(extra: Record<string, unknown>): string {
  return JSON.stringify({
    version: 1,
    workspaces: { one: { layout: twoPanes(), tab: null, ...extra } },
  });
}

test("remembers a workspace's main view across a restart", async () => {
  const file = storage();
  const memory = await loadLayoutMemory(file, scheduler());
  memory.record("one", twoPanes(), null, main);
  memory.record("two", twoPanes(), null, NO_MAIN_VIEW);
  expect(memory.mainViews()).toEqual(new Map([["one", main]]));
  await memory.flush();

  const reopened = await loadLayoutMemory(
    storage(file.writes[0] ?? null),
    scheduler(),
  );
  expect(reopened.mainViews()).toEqual(new Map([["one", main]]));
});

test("a change of main view alone is written", async () => {
  const file = storage();
  const memory = await loadLayoutMemory(file, scheduler());
  memory.record("one", twoPanes(), null, NO_MAIN_VIEW);
  await memory.flush();
  memory.record("one", twoPanes(), null, main);
  await memory.flush();
  expect(file.writes).toHaveLength(2);
});

test("loads a file written before main view with none remembered", async () => {
  const memory = await loadLayoutMemory(storage(savedEntry({})), scheduler());
  expect(memory.mainViews().size).toBe(0);
  expect(memory.restore("one", { agentIds: live, tabContent: null })).toEqual(
    twoPanes(),
  );
});

test("drops a malformed main view but keeps the layout", async () => {
  const memory = await loadLayoutMemory(
    storage(savedEntry({ main: { on: "yes" } })),
    scheduler(),
  );
  expect(memory.mainViews().size).toBe(0);
  expect(memory.restore("one", { agentIds: live, tabContent: null })).toEqual(
    twoPanes(),
  );
});

test("a main view saved without arrangement or sizes loads with the defaults", async () => {
  const memory = await loadLayoutMemory(
    storage(
      savedEntry({
        main: {
          on: true,
          mainAgentId: "alpha",
          other: "agent:beta",
          listShown: true,
        },
      }),
    ),
    scheduler(),
  );
  expect(memory.mainViews().get("one")).toEqual({
    ...NO_MAIN_VIEW,
    on: true,
    mainAgentId: "alpha",
    other: "agent:beta",
  });
});

test("a saved size that is not a usable number falls back to the default", async () => {
  const memory = await loadLayoutMemory(
    storage(
      savedEntry({
        main: {
          on: true,
          mainAgentId: "alpha",
          other: null,
          listShown: true,
          arrangement: "diagonal",
          stackedShare: "big",
          sideShare: 7,
          listWidth: -3,
        },
      }),
    ),
    scheduler(),
  );
  expect(memory.mainViews().get("one")).toEqual({
    ...NO_MAIN_VIEW,
    on: true,
    mainAgentId: "alpha",
  });
});

test("remembers the open workspace across a restart", async () => {
  const timer = scheduler();
  const file = storage();
  const memory = await loadLayoutMemory(file, timer);
  expect(memory.openWorkspace()).toBeNull();
  memory.recordOpen("one");
  memory.recordOpen("two");
  await memory.flush();
  expect(file.writes).toHaveLength(1);
  const restarted = await loadLayoutMemory(storage(file.writes[0]), timer);
  expect(restarted.openWorkspace()).toBe("two");
  restarted.recordOpen("two");
  expect(timer.scheduled).toBe(false);
});

test("reads no open workspace from a file written before it was kept", async () => {
  const memory = await loadLayoutMemory(
    storage(JSON.stringify({ version: 1, workspaces: {} })),
    scheduler(),
  );
  expect(memory.openWorkspace()).toBeNull();
});
