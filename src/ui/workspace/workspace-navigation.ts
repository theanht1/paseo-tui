import type { PaseoAgent, PaseoTerminal } from "@getpaseo/client";
import { createEmitter } from "../../state/emitter.js";
import {
  assign,
  clearAgent,
  clearTerminal,
  type Layout,
  paneAgentId,
  panes,
  paneTerminalId,
} from "../layout/split-tree.js";
import { NO_ORDER, type StoredOrder } from "./ordering.js";
import {
  type SubagentTab,
  tabWorkspaceId,
  type WorkspaceRow,
  type WorkspaceTab,
  workspaceTabs,
} from "./workspaces.js";

interface NavigationSnapshot {
  cursorId: string | null;
  workspaceId: string | null;
  tab: WorkspaceTab | null;
}
/**
 * `tabs`: the tab key to reopen per workspace, e.g. remembered from the last run;
 * `order`: the user's tab order.
 */
export function createWorkspaceNavigation(
  tabs: ReadonlyMap<string, string> = new Map(),
  order: () => StoredOrder = () => NO_ORDER,
) {
  const emitter = createEmitter();
  const remembered = new Map(tabs);
  let previousIds: readonly string[] = [];
  const removedIds = new Set<string>();
  /** Tab key to reselect when the keyed tab disappears (an exited editor terminal). */
  const returns = new Map<string, string>();
  let lastWorkspaceId: string | null = null;
  /** Tab keys each workspace showed, most recent last. */
  const visits = new Map<string, string[]>();
  /** The open workspace's tab keys at the last reconcile, in tab order. */
  let shownKeys: readonly string[] = [];
  let snapshot: NavigationSnapshot = {
    cursorId: null,
    workspaceId: null,
    tab: null,
  };
  function visit(workspaceId: string, key: string) {
    const keys = (visits.get(workspaceId) ?? []).filter(
      (visited) => visited !== key,
    );
    visits.set(workspaceId, [...keys, key]);
  }
  /** The tab to show after `closedKey` left: the one visited last, else its nearest neighbor, left first. */
  function replacement(
    workspaceId: string,
    closedKey: string,
    tabs: readonly WorkspaceTab[],
  ): WorkspaceTab | undefined {
    const byKey = new Map(tabs.map((tab) => [tab.key, tab]));
    const visited = (visits.get(workspaceId) ?? []).findLast(
      (key) => key !== closedKey && byKey.has(key),
    );
    if (visited) return byKey.get(visited);
    const index = shownKeys.indexOf(closedKey);
    if (index < 0) return undefined;
    const left = shownKeys.slice(0, index).findLast((key) => byKey.has(key));
    const right = shownKeys.slice(index + 1).find((key) => byKey.has(key));
    const key = left ?? right;
    return key ? byKey.get(key) : undefined;
  }
  /** Call before `snapshot` moves to `workspaceId`. */
  function rememberLeaving(workspaceId: string | null) {
    if (
      workspaceId &&
      snapshot.workspaceId &&
      workspaceId !== snapshot.workspaceId
    )
      lastWorkspaceId = snapshot.workspaceId;
  }
  function selectTab(tab: WorkspaceTab, returnTo?: string) {
    // Refocusing a tab from itself keeps the tab it first returns to.
    if (returnTo && returnTo !== tab.key) returns.set(tab.key, returnTo);
    const workspaceId = tabWorkspaceId(tab);
    if (workspaceId) {
      remembered.set(workspaceId, tab.key);
      visit(workspaceId, tab.key);
    }
    rememberLeaving(workspaceId);
    snapshot = { cursorId: workspaceId, workspaceId, tab };
    emitter.notify();
  }
  function selectWorkspace(
    workspace: WorkspaceRow,
    agents: readonly PaseoAgent[],
    terminals: readonly PaseoTerminal[],
    subagents: readonly SubagentTab[] = [],
    /** Archived sessions open as view-only tabs. */
    archived: readonly PaseoAgent[] = [],
  ): WorkspaceTab | null {
    const tabs = workspaceTabs(
      workspace.id,
      agents,
      terminals,
      subagents,
      archived,
      order(),
    );
    const tab =
      tabs.find((tab) => tab.key === remembered.get(workspace.id)) ??
      tabs[0] ??
      null;
    if (tab) visit(workspace.id, tab.key);
    rememberLeaving(workspace.id);
    snapshot = { cursorId: workspace.id, workspaceId: workspace.id, tab };
    emitter.notify();
    return tab;
  }
  function cursor(id: string) {
    snapshot = { ...snapshot, cursorId: id };
    emitter.notify();
  }
  function moveCursor(workspaces: readonly WorkspaceRow[], delta: number) {
    const index = workspaces.findIndex(
      (workspace) => workspace.id === snapshot.cursorId,
    );
    const next =
      workspaces[
        Math.max(0, Math.min(workspaces.length - 1, Math.max(0, index) + delta))
      ];
    if (next) cursor(next.id);
  }
  function isWorkspaceRemoved(id: string): boolean {
    return removedIds.has(id);
  }
  function reconcile(
    workspaces: readonly WorkspaceRow[],
    agents: readonly PaseoAgent[],
    terminals: readonly PaseoTerminal[],
    subagents: readonly SubagentTab[] = [],
    /** Archived sessions open as view-only tabs. */
    archived: readonly PaseoAgent[] = [],
  ): NavigationSnapshot {
    const ids = new Set(workspaces.map((workspace) => workspace.id));
    for (const id of previousIds) {
      if (!ids.has(id)) removedIds.add(id);
    }
    for (const id of ids) removedIds.delete(id);
    // A workspace not listed yet, or an archived one whose sessions are open view-only, stays open.
    const current = snapshot.workspaceId;
    if (
      current &&
      !ids.has(current) &&
      (!isWorkspaceRemoved(current) ||
        archived.some((agent) => agent.workspaceId === current))
    ) {
      previousIds = [...ids];
      return snapshot;
    }
    function surviving(id: string | null): string | null {
      if (id === null) return null;
      if (workspaces.some((workspace) => workspace.id === id)) return id;
      const index = Math.max(0, previousIds.indexOf(id));
      return workspaces[Math.min(index, workspaces.length - 1)]?.id ?? null;
    }
    const workspaceId = surviving(snapshot.workspaceId);
    const cursorId = surviving(snapshot.cursorId);
    const tabs = workspaceTabs(
      workspaceId,
      agents,
      terminals,
      subagents,
      archived,
      order(),
    );
    const currentKey = snapshot.tab?.key;
    const closedKey =
      currentKey && !tabs.some((tab) => tab.key === currentKey)
        ? currentKey
        : undefined;
    const returnKey = closedKey ? returns.get(closedKey) : undefined;
    if (closedKey && returnKey) returns.delete(closedKey);
    const sameWorkspace = workspaceId === snapshot.workspaceId;
    const key = sameWorkspace
      ? (returnKey ?? currentKey)
      : workspaceId
        ? remembered.get(workspaceId)
        : undefined;
    const tab =
      workspaceId === null
        ? null
        : (tabs.find((tab) => tab.key === key) ??
          (sameWorkspace && closedKey
            ? replacement(workspaceId, closedKey, tabs)
            : undefined) ??
          tabs[0] ??
          null);
    if (tab && workspaceId) {
      // A replaced closed tab is no longer the one to reopen.
      if (sameWorkspace && closedKey) remembered.set(workspaceId, tab.key);
      visit(workspaceId, tab.key);
    }
    shownKeys = tabs.map((tab) => tab.key);
    previousIds = workspaces.map((workspace) => workspace.id);
    for (const id of remembered.keys()) {
      if (isWorkspaceRemoved(id)) remembered.delete(id);
    }
    for (const id of visits.keys()) {
      if (isWorkspaceRemoved(id)) visits.delete(id);
    }
    const previousTab = snapshot.tab;
    const sameTab =
      previousTab?.kind === "agent" && tab?.kind === "agent"
        ? previousTab.agent === tab.agent
        : previousTab?.kind === "terminal" && tab?.kind === "terminal"
          ? previousTab.terminal === tab.terminal
          : previousTab?.kind === "subagent" && tab?.kind === "subagent"
            ? previousTab.descriptor === tab.descriptor
            : previousTab === tab;
    if (
      workspaceId !== snapshot.workspaceId ||
      cursorId !== snapshot.cursorId ||
      !sameTab
    ) {
      snapshot = { workspaceId, cursorId, tab };
      emitter.notify();
    }
    return snapshot;
  }
  return {
    getSnapshot: () => snapshot,
    /** The workspace open before this one; it may since have been archived. */
    lastWorkspaceId: () => lastWorkspaceId,
    subscribe: emitter.subscribe,
    selectWorkspace,
    selectTab,
    cursor,
    moveCursor,
    reconcile,
    isWorkspaceRemoved,
  };
}

interface WorkspaceLayoutContext {
  agents: readonly PaseoAgent[];
  terminals: readonly PaseoTerminal[];
  tab: WorkspaceTab | null;
  pendingAgentIds: ReadonlySet<string>;
  isWorkspaceRemoved(id: string): boolean;
}
export function reconcileWorkspaceLayout(
  previous: Layout,
  context: WorkspaceLayoutContext,
): Layout {
  let result = previous;
  for (const pane of panes(previous)) {
    if (pane.content.kind === "agent") {
      const { agentId } = pane.content;
      const agent = context.agents.find(
        (candidate) => candidate.id === agentId,
      );
      if (
        (!agent ||
          (agent.workspaceId != null &&
            context.isWorkspaceRemoved(agent.workspaceId))) &&
        !context.pendingAgentIds.has(agentId)
      )
        result = clearAgent(result, agentId);
    } else if (pane.content.kind === "terminal") {
      const { terminalId } = pane.content;
      const terminal = context.terminals.find(
        (candidate) => candidate.id === terminalId,
      );
      if (!terminal || context.isWorkspaceRemoved(terminal.workspaceId))
        result = clearTerminal(result, terminalId);
    }
  }
  const tab = context.tab;
  const focused = panes(result).find((pane) => pane.id === result.focusedId);
  const focusedAgent = paneAgentId(focused);
  const focusedPending =
    focusedAgent !== null && context.pendingAgentIds.has(focusedAgent);
  if (focusedPending) return result;
  if (
    tab?.kind === "agent" &&
    context.agents.some((agent) => agent.id === tab.agent.id) &&
    focusedAgent !== tab.agent.id
  )
    result = assign(result, { kind: "agent", agentId: tab.agent.id });
  else if (
    tab?.kind === "terminal" &&
    context.terminals.some((terminal) => terminal.id === tab.terminal.id) &&
    paneTerminalId(focused) !== tab.terminal.id
  )
    result = assign(result, { kind: "terminal", terminalId: tab.terminal.id });
  return result;
}
