import { getParentAgentIdFromLabels } from "@getpaseo/protocol/agent-labels";
import { tabName, type WorkspaceTab } from "./workspaces.js";

export interface CloseOthersPlan {
  close: readonly WorkspaceTab[];
  /** Open tabs left alone because archiving them would archive the kept or main agent. */
  parents: readonly WorkspaceTab[];
}
/** A subagent chat or an archived session: closing its tab changes nothing on the host. */
export function isViewOnlyTab(tab: WorkspaceTab): boolean {
  return (
    tab.kind === "subagent" ||
    (tab.kind === "agent" && tab.agent.archivedAt != null)
  );
}
/** Which of a workspace's `tabs` Close other tabs closes; the host archives an agent's children with it. */
export function closeOthersPlan(
  keep: WorkspaceTab,
  tabs: readonly WorkspaceTab[],
  mainAgentId: string | null,
): CloseOthersPlan {
  const parentOf = new Map(
    tabs.flatMap((tab) =>
      tab.kind === "agent"
        ? [[tab.agent.id, getParentAgentIdFromLabels(tab.agent.labels)]]
        : [],
    ),
  );
  const parents = new Set<string>();
  function protectParents(id: string | null | undefined) {
    for (let at = id; at && !parents.has(at); at = parentOf.get(at))
      parents.add(at);
  }
  if (keep.kind === "subagent") protectParents(keep.descriptor.parentAgentId);
  if (keep.kind === "agent") protectParents(parentOf.get(keep.agent.id));
  if (mainAgentId) protectParents(parentOf.get(mainAgentId));
  const rest = tabs.filter(
    (tab) =>
      tab.key !== keep.key &&
      !(tab.kind === "agent" && tab.agent.id === mainAgentId),
  );
  const isParent = (tab: WorkspaceTab) =>
    tab.kind === "agent" && parents.has(tab.agent.id);
  return {
    close: rest.filter((tab) => !isParent(tab)),
    parents: rest.filter(isParent),
  };
}
function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? "" : "s"}`;
}
/** What closing would do; null when no agent is archived and no terminal closed. */
export function closeOthersQuestion({
  close,
  parents,
}: CloseOthersPlan): string | null {
  const agents = close.flatMap((tab) =>
    tab.kind === "agent" && !isViewOnlyTab(tab) ? [tab.agent] : [],
  );
  const terminals = close.filter((tab) => tab.kind === "terminal").length;
  if (!agents.length && !terminals) return null;
  const running = agents.filter(
    (agent) => agent.status === "running" || agent.status === "initializing",
  ).length;
  const effects = [
    ...(agents.length
      ? [
          `archives ${count(agents.length, "agent")} (${running || "none"} running)`,
        ]
      : []),
    ...(terminals ? [`closes ${count(terminals, "terminal")}`] : []),
  ];
  const names = parents.map(tabName);
  return [
    `Close ${count(close.length, "other tab")}? This ${effects.join(" and ")}.`,
    ...(names.length
      ? [
          `${names.join(" and ")} ${names.length === 1 ? "stays" : "stay"} open: closing ${names.length === 1 ? "it" : "them"} would archive an agent that stays.`,
        ]
      : []),
  ].join(" ");
}
