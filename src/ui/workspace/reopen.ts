import type { WorkspaceTab } from "./workspaces.js";

/**
 * Whether the workspace open at the last quit can reopen now, on `remembered` (its last
 * selected tab key) if that is still there. A host lists all its agents at once, so once
 * one of the workspace's agents is listed a remembered tab still missing is gone.
 */
export function canReopen(
  remembered: string | null,
  tabs: readonly WorkspaceTab[],
): boolean {
  return tabs.some((tab) => tab.key === remembered || tab.kind === "agent");
}
