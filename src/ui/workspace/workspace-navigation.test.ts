import { expect, it } from "vitest";
import { at } from "../../test/at.js";
import { agent } from "../../test/fixtures.js";
import { workspaceTabs } from "./workspaces.js";

const main = {
  id: "main",
  projectId: "repo",
  projectRootPath: "/repo",
  name: "Main",
  activityAt: null,
  statusEnteredAt: null,
  workspaceDirectory: "/repo",
};
const branch = {
  ...main,
  id: "branch",
  name: "Branch",
  activityAt: null,
  statusEnteredAt: null,
  workspaceDirectory: "/trees/branch",
};
it("remembers each workspace tab, selects empty workspaces, and moves the cursor independently", async () => {
  const { createWorkspaceNavigation } = await import(
    "./workspace-navigation.js"
  );
  const nav = createWorkspaceNavigation();
  const agents = [
    agent("a", { workspaceId: "main" }),
    agent("b", { workspaceId: "main" }),
    agent("c", { workspaceId: "branch" }),
  ];
  nav.selectWorkspace(main, agents, []);
  const beta = at(workspaceTabs("main", agents, []), 1);
  nav.selectTab(beta);
  nav.selectWorkspace(branch, agents, []);
  expect(nav.selectWorkspace(main, agents, [])?.key).toBe("agent:b");
  nav.moveCursor([main, branch], 1);
  expect(nav.getSnapshot().cursorId).toBe("branch");
  expect(nav.getSnapshot().workspaceId).toBe("main");
  expect(nav.selectWorkspace({ ...main, id: "empty" }, agents, [])).toBeNull();
  expect(nav.getSnapshot().tab).toBeNull();
});

it("selects the neighboring workspace after archive and clears its stale tabs", async () => {
  const { createWorkspaceNavigation } = await import(
    "./workspace-navigation.js"
  );
  const nav = createWorkspaceNavigation();
  const third = { ...main, id: "third" };
  const agents = [
    agent("a", { workspaceId: "main" }),
    agent("b", { workspaceId: "branch" }),
    agent("c", { workspaceId: "third" }),
  ];
  nav.reconcile([main, branch, third], agents, []);
  nav.selectWorkspace(branch, agents, []);
  nav.reconcile([main, third], agents, []);
  expect(nav.getSnapshot()).toMatchObject({
    workspaceId: "third",
    cursorId: "third",
    tab: { key: "agent:c" },
  });
  nav.reconcile([main], agents, []);
  expect(nav.getSnapshot()).toMatchObject({
    workspaceId: "main",
    tab: { key: "agent:a" },
  });
  nav.reconcile([], agents, []);
  expect(nav.getSnapshot()).toEqual({
    workspaceId: null,
    cursorId: null,
    tab: null,
  });
});

it("moves off an archived agent tab while retaining its workspace", async () => {
  const { createWorkspaceNavigation } = await import(
    "./workspace-navigation.js"
  );
  const nav = createWorkspaceNavigation();
  const agents = [
    agent("a", { workspaceId: "main" }),
    agent("b", { workspaceId: "main" }),
  ];
  nav.selectWorkspace(main, agents, []);
  nav.reconcile([main], agents.slice(1), []);
  expect(nav.getSnapshot()).toMatchObject({
    workspaceId: "main",
    tab: { key: "agent:b" },
  });
});

it("retains a newly created workspace and pending tab until the directory catches up", async () => {
  const { createWorkspaceNavigation } = await import(
    "./workspace-navigation.js"
  );
  const nav = createWorkspaceNavigation();
  const created = { ...branch, id: "new" };
  const pendingAgent = agent("created", { workspaceId: created.id });
  nav.reconcile([main], [], []);
  nav.selectTab({ kind: "agent", key: "agent:created", agent: pendingAgent });
  nav.reconcile([main], [], []);
  nav.reconcile([main], [], []);
  expect(nav.getSnapshot()).toMatchObject({
    workspaceId: "new",
    cursorId: "new",
    tab: { key: "agent:created" },
  });
  expect(nav.isWorkspaceRemoved("new")).toBe(false);
  nav.reconcile([main, created], [pendingAgent], []);
  nav.reconcile([main], [pendingAgent], []);
  expect(nav.isWorkspaceRemoved("new")).toBe(true);
  expect(nav.getSnapshot()).toEqual({
    workspaceId: "main",
    cursorId: "main",
    tab: null,
  });
  nav.reconcile([main, created], [pendingAgent], []);
  expect(nav.isWorkspaceRemoved("new")).toBe(false);
});

it("reconciles pane assignments after archive while preserving pending creation", async () => {
  const { reconcileWorkspaceLayout } = await import(
    "./workspace-navigation.js"
  );
  const { assign, EMPTY_PANE, initialLayout, panes, split } = await import(
    "../layout/split-tree.js"
  );
  const old = agent("a", { workspaceId: "main" });
  const neighbor = agent("b", { workspaceId: "branch" });
  const layout = assign(
    split(assign(initialLayout(), { kind: "agent", agentId: old.id }), "right"),
    { kind: "agent", agentId: "pending" },
  );
  const context = {
    agents: [old, neighbor],
    terminals: [],
    tab: { kind: "agent" as const, key: "agent:b", agent: neighbor },
    pendingAgentIds: new Set(["pending"]),
    isWorkspaceRemoved: (id: string) => id === "main",
  };
  const pending = reconcileWorkspaceLayout(layout, context);
  expect(panes(pending).map((pane) => pane.content)).toEqual([
    EMPTY_PANE,
    { kind: "agent", agentId: "pending" },
  ]);
  const completed = reconcileWorkspaceLayout(pending, {
    ...context,
    pendingAgentIds: new Set<string>(),
  });
  expect(panes(completed).map((pane) => pane.content)).toEqual([
    EMPTY_PANE,
    { kind: "agent", agentId: "b" },
  ]);
});

it("reconciles terminal panes, clearing exited ones and assigning selected terminal tabs", async () => {
  const { reconcileWorkspaceLayout } = await import(
    "./workspace-navigation.js"
  );
  const { assign, EMPTY_PANE, initialLayout, panes, split } = await import(
    "../layout/split-tree.js"
  );
  const a = agent("a", { workspaceId: "main" });
  const shell = { id: "sh", workspaceId: "main", cwd: "/repo", name: "Shell" };
  const diff = { id: "lg", workspaceId: "main", cwd: "/repo", name: "lazygit" };
  const layout = assign(
    split(assign(initialLayout(), { kind: "agent", agentId: a.id }), "right"),
    { kind: "terminal", terminalId: diff.id },
  );
  // While diff is live, both panes stay assigned.
  const live = reconcileWorkspaceLayout(layout, {
    agents: [a],
    terminals: [shell, diff],
    tab: { kind: "terminal", key: "terminal:lg", terminal: diff },
    pendingAgentIds: new Set(),
    isWorkspaceRemoved: () => false,
  });
  expect(panes(live).map((pane) => pane.content)).toEqual([
    { kind: "agent", agentId: "a" },
    { kind: "terminal", terminalId: "lg" },
  ]);
  // Once diff exits and navigation moves to shell, the focused pane takes shell.
  const replaced = reconcileWorkspaceLayout(live, {
    agents: [a],
    terminals: [shell],
    tab: { kind: "terminal", key: "terminal:sh", terminal: shell },
    pendingAgentIds: new Set(),
    isWorkspaceRemoved: () => false,
  });
  expect(panes(replaced).map((pane) => pane.content)).toEqual([
    { kind: "agent", agentId: "a" },
    { kind: "terminal", terminalId: "sh" },
  ]);
  // If an unfocused terminal exits while agent is focused, the unfocused pane empties.
  const unfocusedExit = reconcileWorkspaceLayout(
    { ...live, focusedId: "0" },
    {
      agents: [a],
      terminals: [shell],
      tab: { kind: "agent", key: "agent:a", agent: a },
      pendingAgentIds: new Set(),
      isWorkspaceRemoved: () => false,
    },
  );
  expect(panes(unfocusedExit).map((pane) => pane.content)).toEqual([
    { kind: "agent", agentId: "a" },
    EMPTY_PANE,
  ]);
});

it("returns to the tab an editor terminal was opened from once its terminal exits", async () => {
  const { createWorkspaceNavigation } = await import(
    "./workspace-navigation.js"
  );
  const nav = createWorkspaceNavigation();
  const agents = [
    agent("a", { workspaceId: "main" }),
    agent("b", { workspaceId: "main" }),
  ];
  const vim = { id: "vim", workspaceId: "main", cwd: "/repo", name: "a.ts" };
  nav.reconcile([main], agents, []);
  const beta = at(workspaceTabs("main", agents, []), 1);
  if (!beta) throw Error("missing tab");
  nav.selectTab(beta);
  nav.selectTab(
    { kind: "terminal", key: "terminal:vim", terminal: vim },
    beta.key,
  );
  nav.reconcile([main], agents, [vim]);
  expect(nav.getSnapshot().tab?.key).toBe("terminal:vim");
  nav.reconcile([main], agents, []);
  expect(nav.getSnapshot().tab?.key).toBe("agent:b");
});

it("keeps the original return tab when an open tool terminal is focused again", async () => {
  const { createWorkspaceNavigation } = await import(
    "./workspace-navigation.js"
  );
  const nav = createWorkspaceNavigation();
  const agents = [
    agent("a", { workspaceId: "main" }),
    agent("b", { workspaceId: "main" }),
  ];
  const lazygit = {
    id: "lg",
    workspaceId: "main",
    cwd: "/repo",
    name: "lazygit",
  };
  nav.reconcile([main], agents, [lazygit]);
  const beta = at(workspaceTabs("main", agents, [lazygit]), 1);
  const tool = at(workspaceTabs("main", agents, [lazygit]), 2);
  if (!beta || !tool) throw Error("missing tab");
  nav.selectTab(beta);
  nav.selectTab(tool, beta.key);
  nav.selectTab(tool, tool.key);
  nav.reconcile([main], agents, []);
  expect(nav.getSnapshot().tab?.key).toBe("agent:b");
});
it("keeps an archived view's tab selected while the view is open", async () => {
  const { createWorkspaceNavigation } = await import(
    "./workspace-navigation.js"
  );
  const nav = createWorkspaceNavigation();
  const live = [agent("a", { workspaceId: "main" })];
  const old = agent("old", { workspaceId: "main", archivedAt: "2026-11-04" });
  nav.selectWorkspace(main, live, []);
  nav.selectTab({ kind: "agent", key: "agent:old", agent: old });
  expect(nav.reconcile([main], live, [], [], [old]).tab?.key).toBe("agent:old");
  expect(nav.reconcile([main], live, []).tab?.key).toBe("agent:a");
});

it("returns to a workspace whose remembered tab is an open archived view", async () => {
  const { createWorkspaceNavigation } = await import(
    "./workspace-navigation.js"
  );
  const nav = createWorkspaceNavigation();
  const live = [
    agent("a", { workspaceId: "main" }),
    agent("c", { workspaceId: "branch" }),
  ];
  const old = agent("old", { workspaceId: "main", archivedAt: "2026-11-04" });
  nav.selectWorkspace(main, live, [], [], [old]);
  nav.selectTab({ kind: "agent", key: "agent:old", agent: old });
  nav.selectWorkspace(branch, live, [], [], [old]);
  expect(nav.selectWorkspace(main, live, [], [], [old])?.key).toBe("agent:old");
});

it("remembers the workspace left last, swapping on each return", async () => {
  const { createWorkspaceNavigation } = await import(
    "./workspace-navigation.js"
  );
  const nav = createWorkspaceNavigation();
  const agents = [
    agent("a", { workspaceId: "main" }),
    agent("c", { workspaceId: "branch" }),
  ];
  expect(nav.lastWorkspaceId()).toBeNull();
  nav.selectWorkspace(main, agents, []);
  expect(nav.lastWorkspaceId()).toBeNull();
  nav.selectWorkspace(branch, agents, []);
  expect(nav.lastWorkspaceId()).toBe("main");
  nav.selectWorkspace(main, agents, []);
  expect(nav.lastWorkspaceId()).toBe("branch");
});
it("counts a tab opened in another workspace and ignores moves within one", async () => {
  const { createWorkspaceNavigation } = await import(
    "./workspace-navigation.js"
  );
  const nav = createWorkspaceNavigation();
  const agents = [
    agent("a", { workspaceId: "main" }),
    agent("b", { workspaceId: "main" }),
    agent("c", { workspaceId: "branch" }),
  ];
  nav.selectWorkspace(branch, agents, []);
  nav.selectTab(at(workspaceTabs("main", agents, []), 0));
  expect(nav.lastWorkspaceId()).toBe("branch");
  nav.selectTab(at(workspaceTabs("main", agents, []), 1));
  expect(nav.lastWorkspaceId()).toBe("branch");
});

it("stays on a workspace archived this run while one of its sessions is open view-only", async () => {
  const { createWorkspaceNavigation } = await import(
    "./workspace-navigation.js"
  );
  const nav = createWorkspaceNavigation();
  const live = [agent("a", { workspaceId: "main" })];
  const old = agent("old", { workspaceId: "branch", archivedAt: "2026-11-04" });
  nav.reconcile([main, branch], live, []);
  nav.reconcile([main], live, []);
  nav.selectTab({ kind: "agent", key: "agent:old", agent: old });
  expect(nav.reconcile([main], live, [], [], [old])).toMatchObject({
    workspaceId: "branch",
    tab: { key: "agent:old" },
  });
  expect(nav.reconcile([main], live, [])).toMatchObject({
    workspaceId: "main",
    tab: { key: "agent:a" },
  });
});

it("focuses the tab visited last in the workspace when the open tab closes", async () => {
  const { createWorkspaceNavigation } = await import(
    "./workspace-navigation.js"
  );
  const nav = createWorkspaceNavigation();
  const agents = ["a", "b", "c", "d"].map((id) =>
    agent(id, { workspaceId: "main" }),
  );
  const other = agent("x", { workspaceId: "branch" });
  nav.reconcile([main, branch], [...agents, other], []);
  const tabs = workspaceTabs("main", agents, []);
  nav.selectTab(at(tabs, 3));
  nav.selectTab(at(workspaceTabs("branch", [other], []), 0));
  nav.selectTab(at(tabs, 1));
  const open = agents.filter((candidate) => candidate.id !== "b");
  expect(nav.reconcile([main, branch], [...open, other], []).tab?.key).toBe(
    "agent:d",
  );
});

it("focuses the nearest tab to the left when no other tab in the workspace was visited", async () => {
  const { createWorkspaceNavigation } = await import(
    "./workspace-navigation.js"
  );
  const nav = createWorkspaceNavigation();
  const agents = ["a", "b", "c", "d"].map((id) =>
    agent(id, { workspaceId: "main" }),
  );
  nav.reconcile([main], agents, []);
  nav.selectTab(at(workspaceTabs("main", agents, []), 2));
  nav.reconcile([main], agents, []);
  const open = agents.filter((candidate) => candidate.id !== "c");
  expect(nav.reconcile([main], open, []).tab?.key).toBe("agent:b");
});
