import type { WorkspaceArchiveWarning } from "../../connection/ports.js";

function counted(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}
function count(warning: WorkspaceArchiveWarning, name: string) {
  const value = warning.params?.[name];
  return typeof value === "number" ? value : null;
}
function uncommitted(warning: WorkspaceArchiveWarning) {
  const files = count(warning, "files");
  if (files === null) return null;
  const added = count(warning, "additions") ?? 0;
  const deleted = count(warning, "deletions") ?? 0;
  const lines = [
    ...(added > 0 ? [counted(added, "added line")] : []),
    ...(deleted > 0 ? [counted(deleted, "deleted line")] : []),
  ].join(", ");
  return `${counted(files, "uncommitted file")} will be permanently deleted${lines ? ` (${lines})` : ""}`;
}
/** The desktop app's words for the daemon's own warnings; null for a code it does not know. */
function known(warning: WorkspaceArchiveWarning): string | null {
  switch (warning.code) {
    case "agents.running": {
      const agents = count(warning, "count");
      return agents === null
        ? null
        : `${counted(agents, "running agent")} will be stopped (Undo cannot resume a stopped turn)`;
    }
    case "worktree.uncommitted_changes":
      return uncommitted(warning);
    case "directory.not_empty": {
      const entries = count(warning, "entries");
      return entries === null
        ? null
        : `${counted(entries, "item")} in the folder will be permanently deleted`;
    }
    case "check_failed":
      return `Couldn't check this workspace: ${warning.message}`;
    default:
      return null;
  }
}
/** What archiving would lose, one line per warning. */
export function archiveReasons(
  warnings: readonly WorkspaceArchiveWarning[],
): string[] {
  return warnings.map((warning) =>
    warning.plugin
      ? `${warning.plugin.name}: ${warning.message}`
      : (known(warning) ?? warning.message),
  );
}
