import type { PaseoAgent } from "@getpaseo/client";
import { expect, it } from "vitest";
import type { ProviderSubagent } from "../../connection/ports.js";
import { agent } from "../../test/fixtures.js";
import { type MainView, NO_MAIN_VIEW } from "../layout/main-view.js";
import { panes } from "../layout/split-tree.js";
import {
  canBeMain,
  focusedTab,
  mainViewLayout,
  moveOther,
  otherPaneHint,
  otherTabs,
  paneStrip,
  promote,
  reconcileMainView,
  showTab,
  toggleMainView,
} from "./main-view-tabs.js";
import { subagentTab, type WorkspaceTab, workspaceTabs } from "./workspaces.js";

const a = agent("a", { workspaceId: "one", createdAt: "2026-11-01T00:00:01Z" });
const b = agent("b", { workspaceId: "one", createdAt: "2026-11-01T00:00:02Z" });
const c = agent("c", { workspaceId: "one", createdAt: "2026-11-01T00:00:03Z" });
const shell = { id: "shell", workspaceId: "one", cwd: "/repo", name: "Shell" };
const task: ProviderSubagent = {
  id: "task",
  parentAgentId: "a",
  provider: "claude",
  title: "Explore",
  description: null,
  status: "running",
  createdAt: "2026-11-01T00:00:05Z",
  updatedAt: "2026-11-01T00:00:05Z",
  toolCallId: null,
};
const none = new Set<string>();
function tabs(...list: PaseoAgent[]): WorkspaceTab[] {
  return workspaceTabs("one", list, []);
}
function tab(list: readonly WorkspaceTab[], key: string): WorkspaceTab {
  const found = list.find((candidate) => candidate.key === key);
  if (!found) throw Error(`Missing tab ${key}`);
  return found;
}
function shown(view: MainView, list: readonly WorkspaceTab[], pending = none) {
  return panes(mainViewLayout(view, list, pending, null)).map(
    (pane) => pane.agentId,
  );
}
const on: MainView = {
  ...NO_MAIN_VIEW,
  on: true,
  mainAgentId: "a",
  other: "agent:b",
};

it("records the oldest agent as main the first time it turns on", () => {
  expect(toggleMainView(NO_MAIN_VIEW, tabs(c, b, a), none)).toEqual(on);
});

it("keeps main, selection and list state across off and on", () => {
  const custom: MainView = {
    ...NO_MAIN_VIEW,
    on: true,
    mainAgentId: "c",
    other: "agent:a",
    listShown: false,
    arrangement: "side",
  };
  const off = toggleMainView(custom, tabs(a, b, c), none);
  expect(off).toEqual({ ...custom, on: false });
  expect(toggleMainView(off, tabs(a, b, c), none)).toEqual(custom);
});

it("does not swap main when an older agent appears", () => {
  const view = { ...on, mainAgentId: "b", other: "agent:c" };
  expect(reconcileMainView(view, tabs(a, b, c), none)).toBe(view);
});

it("takes the oldest remaining agent when main is gone", () => {
  expect(reconcileMainView(on, tabs(b, c), none)).toEqual({
    ...on,
    mainAgentId: "b",
    other: "agent:c",
  });
});

it("keeps the recorded main while no agent is live", () => {
  const empty = reconcileMainView(on, [], none);
  expect(empty.mainAgentId).toBe("a");
  expect(shown(empty, [])).toEqual([null, null]);
  expect(reconcileMainView(empty, tabs(a, b), none).mainAgentId).toBe("a");
});

it("selects the first row when the selected other is gone", () => {
  expect(
    reconcileMainView({ ...on, other: "agent:c" }, tabs(a, b), none).other,
  ).toBe("agent:b");
});

it("keeps a pending other", () => {
  const view = { ...on, other: "agent:new" };
  const pending = new Set(["new"]);
  expect(reconcileMainView(view, tabs(a, b), pending)).toBe(view);
  expect(shown(view, tabs(a, b), pending)).toEqual(["a", "new"]);
});

it("leaves an off view without a recorded main alone", () => {
  expect(reconcileMainView(NO_MAIN_VIEW, tabs(a, b), none).mainAgentId).toBe(
    null,
  );
});

it("promotes by swapping with the old main", () => {
  expect(promote(on, "b")).toEqual({
    ...on,
    mainAgentId: "b",
    other: "agent:a",
  });
});

it("promoting from the normal layout turns main view on", () => {
  expect(promote(NO_MAIN_VIEW, "b")).toMatchObject({
    on: true,
    mainAgentId: "b",
  });
});

it("lists every tab but main, and only live agents can be main", () => {
  const archived = agent("old", {
    workspaceId: "one",
    createdAt: "2026-11-01T00:00:04Z",
    archivedAt: "2026-11-02T00:00:00Z",
  });
  const all = workspaceTabs("one", [a, b], [shell], [], [archived]);
  expect(otherTabs(all, "a").map((entry) => entry.key)).toEqual([
    "agent:b",
    "agent:old",
    "terminal:shell",
  ]);
  expect(all.map(canBeMain)).toEqual([true, true, false, false]);
});

it("moves the selection and stops at the ends", () => {
  expect(moveOther(on, tabs(a, b, c), 1).other).toBe("agent:c");
  expect(moveOther(on, tabs(a, b, c), 5).other).toBe("agent:c");
  expect(moveOther(on, tabs(a, b, c), -1)).toBe(on);
});

it("routes an opened tab", () => {
  const all = workspaceTabs("one", [a, b, c], [shell]);
  expect(showTab(on, tab(all, "agent:a"))).toEqual({ pane: "main" });
  expect(showTab(on, tab(all, "agent:c"))).toEqual({
    pane: "other",
    view: { ...on, other: "agent:c" },
  });
  // A terminal is one of the others too: it runs in the other pane.
  expect(showTab(on, tab(all, "terminal:shell"))).toEqual({
    pane: "other",
    view: { ...on, other: "terminal:shell" },
  });
});

it("shows main over the selected other, and nothing for a terminal row", () => {
  const all = workspaceTabs("one", [a, b], [shell]);
  expect(shown(on, all)).toEqual(["a", "b"]);
  expect(shown({ ...on, other: "terminal:shell" }, all)).toEqual(["a", null]);
});

it("shows a provider subagent row through its parent, also when the parent is main", () => {
  const row = subagentTab("one", task);
  const all = workspaceTabs("one", [a, b], [], [row]);
  expect(otherTabs(all, "a").map((entry) => entry.key)).toEqual([
    "agent:b",
    row.key,
  ]);
  expect(showTab(on, row)).toEqual({
    pane: "other",
    view: { ...on, other: row.key },
  });
  expect(shown({ ...on, other: row.key }, all)).toEqual(["a", "a"]);
});

it("keeps the layout object while nothing changes", () => {
  const first = mainViewLayout(on, tabs(a, b), none, null);
  expect(mainViewLayout(on, tabs(a, b), none, first)).toBe(first);
});

it("the main pane's strip holds main alone; the other pane's holds the selected row, or every other while the list is hidden", () => {
  const all = workspaceTabs("one", [a, b, c], [shell]);
  const keys = (list: readonly WorkspaceTab[]) =>
    list.map((entry) => entry.key);
  expect(keys(paneStrip(on, all, "main"))).toEqual(["agent:a"]);
  expect(keys(paneStrip(on, all, "other"))).toEqual(["agent:b"]);
  expect(keys(paneStrip({ ...on, listShown: false }, all, "other"))).toEqual([
    "agent:b",
    "agent:c",
    "terminal:shell",
  ]);
});

it("hints at what the other pane is waiting for", () => {
  const all = workspaceTabs("one", [a, b], [shell]);
  expect(otherPaneHint(on, tabs(a), "Ctrl-T")).toBe(
    "No other tabs. Ctrl-T for a new agent.",
  );
  // A terminal row has its terminal to show.
  expect(
    otherPaneHint({ ...on, other: "terminal:shell" }, all, "Ctrl-T"),
  ).toBeNull();
  expect(otherPaneHint(on, all, "Ctrl-T")).toBeNull();
});

it("side by side, the other pane's strip holds every other tab: there is no list", () => {
  const all = workspaceTabs("one", [a, b, c], [shell]);
  expect(
    paneStrip({ ...on, arrangement: "side" }, all, "other").map(
      (entry) => entry.key,
    ),
  ).toEqual(["agent:b", "agent:c", "terminal:shell"]);
});

it("names the tab each pane shows, terminals included", () => {
  const all = workspaceTabs("one", [a, b], [shell]);
  expect(focusedTab(on, all, "main")?.key).toBe("agent:a");
  expect(focusedTab(on, all, "other")?.key).toBe("agent:b");
  expect(
    focusedTab({ ...on, other: "terminal:shell" }, all, "other")?.key,
  ).toBe("terminal:shell");
  expect(focusedTab({ ...on, other: "agent:gone" }, all, "other")).toBe(
    undefined,
  );
});

it("keeps a terminal that is selected before the daemon lists it", () => {
  const view = { ...on, other: "terminal:new" };
  const fresh: WorkspaceTab = {
    kind: "terminal",
    key: "terminal:new",
    terminal: { id: "new", workspaceId: "one", cwd: "/repo", name: "tig" },
  };
  expect(reconcileMainView(view, [...tabs(a, b), fresh], none)).toBe(view);
});
