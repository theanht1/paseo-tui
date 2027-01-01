import { useKeyboard } from "@opentui/react";
import type { ArchiveCheck } from "../management-controller.js";
import { ConfirmDialog } from "../overlays/ConfirmDialog.js";
import type { WorkspaceRow } from "./workspaces.js";

/** Nothing to see while the host checks (the status bar says so), but Esc still cancels. */
function Checking({ onCancel }: { onCancel(): void }) {
  useKeyboard((event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.sequence === "n" || event.name === "escape") onCancel();
  });
  return null;
}
export function ArchiveDialog({
  workspace,
  check,
  onConfirm,
  onCancel,
}: {
  workspace: WorkspaceRow;
  check: ArchiveCheck;
  onConfirm(): void;
  onCancel(): void;
}) {
  const name = workspace.title || workspace.name;
  switch (check.kind) {
    case "checking":
      return <Checking onCancel={onCancel} />;
    case "unchecked":
      return (
        <ConfirmDialog
          id="archive-workspace"
          title="Archive workspace?"
          message={`Archive workspace “${name}”? Its tabs close.`}
          details={[
            "Update the Paseo daemon on its host to see what would be lost.",
          ]}
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      );
    case "warned":
      return (
        <ConfirmDialog
          id="archive-workspace"
          title={`Archive “${name}”?`}
          details={check.reasons}
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
      );
  }
}
