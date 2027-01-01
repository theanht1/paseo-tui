import type { CompletionPort } from "../../connection/ports.js";
import type { ReadAction } from "../agent/read-state.js";
import { CommandCenter } from "../command-center/CommandCenter.js";
import type { CommandRegistry } from "../command-center/registry.js";
import type {
  createManagementController,
  ManagementOverlay,
} from "../management-controller.js";
import { ArchiveDialog } from "../workspace/ArchiveDialog.js";
import { CloseTabConfirm } from "../workspace/CloseTabConfirm.js";
import type { WorkspaceRow, WorkspaceTab } from "../workspace/workspaces.js";
import { ContextMenu } from "./ContextMenu.js";
import { menuItems } from "./context-menu-items.js";
import { MessageDialog } from "./MessageDialog.js";

type ManagementController = ReturnType<typeof createManagementController>;
/** The dialog, menu, or wizard the management controller has open. */
export function ManagementOverlayView({
  overlay,
  manager,
  registry,
  completions,
  onLabels,
  canPin,
  onPin,
  readAction,
  onMark,
  canMakeMain,
  onMakeMain,
  canSplit,
  onSplit,
}: {
  overlay: ManagementOverlay;
  manager: ManagementController;
  registry: CommandRegistry;
  completions?: CompletionPort;
  onLabels(workspace: WorkspaceRow): void;
  canPin(workspace: WorkspaceRow): boolean;
  onPin(workspace: WorkspaceRow, pinned: boolean): void;
  readAction(workspace: WorkspaceRow): ReadAction | null;
  onMark(workspace: WorkspaceRow, kind: ReadAction["kind"]): void;
  canMakeMain(tab: WorkspaceTab): boolean;
  onMakeMain(tab: WorkspaceTab): void;
  canSplit?(): boolean;
  onSplit?(tab: WorkspaceTab, direction: "right" | "down"): void;
}) {
  switch (overlay.kind) {
    case "closed":
      return null;
    case "confirm-close":
      return (
        <CloseTabConfirm
          tab={overlay.tab}
          onConfirm={manager.confirmCloseTab}
          onCancel={manager.close}
        />
      );
    case "confirm-archive":
      return (
        <ArchiveDialog
          workspace={overlay.workspace}
          check={overlay.check}
          onConfirm={manager.confirmArchiveWorkspace}
          onCancel={manager.close}
        />
      );
    case "message":
      return (
        <MessageDialog
          title={overlay.title}
          lines={overlay.lines}
          onClose={manager.close}
        />
      );
    case "menu": {
      return (
        <ContextMenu
          x={overlay.x}
          y={overlay.y}
          items={menuItems(overlay.target, {
            rename: manager.renameMenu,
            archive: manager.archiveWorkspace,
            labels: onLabels,
            canPin,
            setPinned: onPin,
            readAction,
            mark: onMark,
            canMakeMain,
            makeMain: onMakeMain,
            closeOthers: manager.closeOtherTabs,
            ...(canSplit ? { canSplit } : {}),
            ...(onSplit ? { split: onSplit } : {}),
          })}
          onClose={manager.close}
        />
      );
    }
    case "wizard":
      return (
        <CommandCenter
          key={overlay.title}
          registry={registry}
          title={overlay.title}
          initialStep={overlay.step}
          completions={completions}
          onClose={manager.close}
        />
      );
  }
}
