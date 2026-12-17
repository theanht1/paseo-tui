import type { PaseoAgent } from "@getpaseo/client";
import {
  listVisible,
  type MainView,
  mainViewPanes,
} from "../layout/main-view.js";
import {
  EMPTY_PANE,
  type Layout,
  type PaneContent,
} from "../layout/split-tree.js";
import type { WorkspaceTab } from "./workspaces.js";

const AGENT_PREFIX = "agent:";

/** Every tab except the main agent's, in tab order. */
export function otherTabs(
  tabs: readonly WorkspaceTab[],
  mainAgentId: string | null,
): WorkspaceTab[] {
  return tabs.filter(
    (tab) => !(tab.kind === "agent" && tab.agent.id === mainAgentId),
  );
}
/** A live agent tab: not a terminal, a provider subagent or an archived session. */
export function canBeMain(
  tab: WorkspaceTab,
): tab is Extract<WorkspaceTab, { kind: "agent" }> {
  return tab.kind === "agent" && tab.agent.archivedAt == null;
}
function liveAgents(tabs: readonly WorkspaceTab[]): PaseoAgent[] {
  return tabs.flatMap((tab) =>
    tab.kind === "agent" && tab.agent.archivedAt == null ? [tab.agent] : [],
  );
}
function oldest(agents: readonly PaseoAgent[]): PaseoAgent | undefined {
  return agents.toSorted(
    (x, y) =>
      Date.parse(x.createdAt) - Date.parse(y.createdAt) ||
      x.id.localeCompare(y.id),
  )[0];
}
/** The agent a tab key names when the daemon has not listed it yet. */
function pendingAgent(
  key: string | null,
  pending: ReadonlySet<string>,
): string | null {
  if (!key?.startsWith(AGENT_PREFIX)) return null;
  const id = key.slice(AGENT_PREFIX.length);
  return pending.has(id) ? id : null;
}

/**
 * Keeps main and the selected other pointing at existing tabs; returns `view` itself
 * when nothing changes. `pending`: ids of agents created but not listed yet. A main or
 * selection that nothing can replace is kept, so an empty list does not forget it.
 */
export function reconcileMainView(
  view: MainView,
  tabs: readonly WorkspaceTab[],
  pending: ReadonlySet<string>,
): MainView {
  if (!view.on && view.mainAgentId === null) return view;
  const live = liveAgents(tabs);
  const recorded = view.mainAgentId;
  const mainAgentId =
    recorded !== null &&
    (live.some((agent) => agent.id === recorded) || pending.has(recorded))
      ? recorded
      : (oldest(live)?.id ?? recorded);
  const rows = otherTabs(tabs, mainAgentId);
  const other =
    rows.some((row) => row.key === view.other) ||
    pendingAgent(view.other, pending) !== null
      ? view.other
      : (rows[0]?.key ?? view.other);
  return mainAgentId === view.mainAgentId && other === view.other
    ? view
    : { ...view, mainAgentId, other };
}
/** Turns main view on (recording a main the first time) or off; off keeps what it remembers. */
export function toggleMainView(
  view: MainView,
  tabs: readonly WorkspaceTab[],
  pending: ReadonlySet<string>,
): MainView {
  return view.on
    ? { ...view, on: false }
    : reconcileMainView({ ...view, on: true }, tabs, pending);
}
/** Makes `agentId` main and turns main view on; the old main becomes the selected other. */
export function promote(view: MainView, agentId: string): MainView {
  if (view.mainAgentId === agentId) return { ...view, on: true };
  return {
    ...view,
    on: true,
    mainAgentId: agentId,
    other:
      view.mainAgentId !== null
        ? `${AGENT_PREFIX}${view.mainAgentId}`
        : view.other === `${AGENT_PREFIX}${agentId}`
          ? null
          : view.other,
  };
}
/** Moves the selected row by `delta`, stopping at the ends; returns `view` itself when it does not move. */
export function moveOther(
  view: MainView,
  tabs: readonly WorkspaceTab[],
  delta: number,
): MainView {
  const rows = otherTabs(tabs, view.mainAgentId);
  const from = Math.max(
    0,
    rows.findIndex((row) => row.key === view.other),
  );
  const target = Math.min(rows.length - 1, Math.max(0, from + delta));
  const other = rows[target]?.key ?? view.other;
  return other === view.other ? view : { ...view, other };
}

export type TabTarget = { pane: "main" } | { pane: "other"; view: MainView };
/**
 * Where an opened tab goes in main view: main only ever shows the main agent's own chat;
 * every other tab, terminals included, runs in the other pane.
 */
export function showTab(view: MainView, tab: WorkspaceTab): TabTarget {
  if (tab.kind === "agent" && tab.agent.id === view.mainAgentId)
    return { pane: "main" };
  return { pane: "other", view: { ...view, other: tab.key } };
}
/** The tab a pane shows: the main agent's, or the selected other (an agent, subagent or terminal). */
export function focusedTab(
  view: MainView,
  tabs: readonly WorkspaceTab[],
  pane: "main" | "other",
): WorkspaceTab | undefined {
  return pane === "main"
    ? tabs.find(
        (tab) => tab.kind === "agent" && tab.agent.id === view.mainAgentId,
      )
    : otherTabs(tabs, view.mainAgentId).find((tab) => tab.key === view.other);
}

/** What the other pane shows for the selected row: an agent, terminal, or parent for a subagent. */
function otherContent(
  view: MainView,
  tabs: readonly WorkspaceTab[],
  pending: ReadonlySet<string>,
): PaneContent {
  const row = otherTabs(tabs, view.mainAgentId).find(
    (candidate) => candidate.key === view.other,
  );
  if (!row) {
    const id = pendingAgent(view.other, pending);
    return id !== null ? { kind: "agent", agentId: id } : EMPTY_PANE;
  }
  if (row.kind === "agent") return { kind: "agent", agentId: row.agent.id };
  if (row.kind === "terminal")
    return { kind: "terminal", terminalId: row.terminal.id };
  return { kind: "agent", agentId: row.descriptor.parentAgentId };
}
/** The on-screen layout for `view`: main over the selected other; `previous` keeps focus and zoom. */
export function mainViewLayout(
  view: MainView,
  tabs: readonly WorkspaceTab[],
  pending: ReadonlySet<string>,
  previous: Layout | null,
): Layout {
  const recorded = view.mainAgentId;
  const main =
    recorded !== null &&
    (pending.has(recorded) ||
      liveAgents(tabs).some((agent) => agent.id === recorded))
      ? recorded
      : null;
  return mainViewPanes(main, otherContent(view, tabs, pending), previous);
}

/** A main view pane's tab strip: main alone on top; below, the selected row, or every other tab while the list is hidden. */
export function paneStrip(
  view: MainView,
  tabs: readonly WorkspaceTab[],
  pane: "main" | "other",
): WorkspaceTab[] {
  if (pane === "main")
    return tabs.filter(
      (tab) => tab.kind === "agent" && tab.agent.id === view.mainAgentId,
    );
  const rows = otherTabs(tabs, view.mainAgentId);
  return listVisible(view)
    ? rows.filter((row) => row.key === view.other)
    : rows;
}
/** What the other pane says when there is nothing to select; null when there are other tabs. */
export function otherPaneHint(
  view: MainView,
  tabs: readonly WorkspaceTab[],
  newAgentKey: string,
): string | null {
  return otherTabs(tabs, view.mainAgentId).length === 0
    ? `No other tabs. ${newAgentKey} for a new agent.`
    : null;
}
