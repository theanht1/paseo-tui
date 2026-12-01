import type { ReadAction } from "../agent/read-state.js";
import type { RenameTarget } from "../management-controller.js";
import type { WorkspaceRow, WorkspaceTab } from "../workspace/workspaces.js";

export interface MenuItem {
  id: string;
  title: string;
  shortcut: string;
  tone: "normal" | "danger";
  run(): void;
}
export interface MenuActions {
  rename(): void;
  archive(workspace: WorkspaceRow): void;
  labels(workspace: WorkspaceRow): void;
  /** The workspace's host has `workspacePinning`. */
  canPin(workspace: WorkspaceRow): boolean;
  setPinned(workspace: WorkspaceRow, pinned: boolean): void;
  /** Mark as read or unread for the workspace's status, or null when neither applies. */
  readAction(workspace: WorkspaceRow): ReadAction | null;
  mark(workspace: WorkspaceRow, kind: ReadAction["kind"]): void;
  /** The tab is a live agent that is not already the workspace's main agent. */
  canMakeMain(tab: WorkspaceTab): boolean;
  makeMain(tab: WorkspaceTab): void;
}

/** The context menu's rows for a right-clicked target, in display order. */
export function menuItems(
  target: RenameTarget,
  actions: MenuActions,
): MenuItem[] {
  const rename: MenuItem = {
    id: "rename",
    title: "Rename",
    shortcut: "r",
    tone: "normal",
    run: actions.rename,
  };
  if (target.kind === "tab") {
    const { tab } = target;
    return actions.canMakeMain(tab)
      ? [
          rename,
          {
            id: "make-main",
            title: "Make main",
            shortcut: "m",
            tone: "normal",
            run: () => actions.makeMain(tab),
          },
        ]
      : [rename];
  }
  const { workspace } = target;
  const pinned = workspace.pinnedAt != null;
  const read = actions.readAction(workspace);
  return [
    rename,
    ...(actions.canPin(workspace)
      ? [
          {
            id: "pin",
            title: pinned ? "Unpin" : "Pin",
            shortcut: "p",
            tone: "normal" as const,
            run: () => actions.setPinned(workspace, !pinned),
          },
        ]
      : []),
    ...(read
      ? [
          {
            id: "read",
            title: read.title,
            shortcut: "m",
            tone: "normal" as const,
            run: () => actions.mark(workspace, read.kind),
          },
        ]
      : []),
    {
      id: "labels",
      title: "Labels…",
      shortcut: "l",
      tone: "normal",
      run: () => actions.labels(workspace),
    },
    {
      id: "archive",
      title: "Archive workspace",
      shortcut: "a",
      tone: "danger",
      run: () => actions.archive(workspace),
    },
  ];
}
