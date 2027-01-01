import type { PaseoAgent } from "@getpaseo/client";
import { isViewOnlyTab } from "./close-others.js";
import type { SubagentTab, WorkspaceTab } from "./workspaces.js";

/** A tab closed in this run that Reopen closed tab can bring back. */
export type ClosedTab =
  /** Closing archived it, so it is unarchived first. */
  | { kind: "agent"; agent: PaseoAgent }
  /** An archived session's view-only tab. */
  | { kind: "archived"; agent: PaseoAgent }
  | SubagentTab;

/** What to remember of a closed tab; null for a terminal, whose process is gone. */
export function closedTab(tab: WorkspaceTab): ClosedTab | null {
  if (tab.kind === "terminal") return null;
  if (tab.kind === "subagent") return tab;
  return {
    kind: isViewOnlyTab(tab) ? "archived" : "agent",
    agent: tab.agent,
  };
}
/** The last closed tab that can come back, and the ones closed before it. */
export function takeClosed(
  stack: readonly ClosedTab[],
  canReopen: (tab: ClosedTab) => boolean,
): { tab: ClosedTab; rest: readonly ClosedTab[] } | null {
  const at = stack.findLastIndex(canReopen);
  const tab = stack[at];
  return tab ? { tab, rest: stack.slice(0, at) } : null;
}
