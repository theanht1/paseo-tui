import type { WorkspaceRow } from "./workspaces.js";

interface Entry {
  workspace: WorkspaceRow;
  archive: "running" | "settled";
  undoing: boolean;
}
/**
 * The workspaces archived from this window, newest last. One that is listed after its
 * archive settled was not archived or came back another way, so there is nothing to undo.
 */
export function createArchiveUndo(listed: () => readonly WorkspaceRow[]) {
  let entries: readonly Entry[] = [];
  const find = (id: string) =>
    entries.find(({ workspace }) => workspace.id === id);
  function next() {
    const ids = new Set(listed().map(({ id }) => id));
    return entries.findLast(
      ({ workspace, archive, undoing }) =>
        !undoing && (archive === "running" || !ids.has(workspace.id)),
    );
  }
  function forget(id: string) {
    entries = entries.filter(({ workspace }) => workspace.id !== id);
  }
  return {
    started(workspace: WorkspaceRow) {
      forget(workspace.id);
      entries = [...entries, { workspace, archive: "running", undoing: false }];
    },
    settled(id: string) {
      const entry = find(id);
      if (entry) entry.archive = "settled";
    },
    forget,
    isUndoing: (id: string) => find(id)?.undoing === true,
    /** The workspace an undo would restore. */
    next: () => next()?.workspace ?? null,
    /** Undoes the newest archive with `work`; a failed one is tried again after the others. */
    async run(
      work: (workspace: WorkspaceRow) => Promise<void>,
    ): Promise<"nothing" | "restored"> {
      const entry = next();
      if (!entry) return "nothing";
      entry.undoing = true;
      try {
        await work(entry.workspace);
        forget(entry.workspace.id);
        return "restored";
      } catch (error) {
        entry.undoing = false;
        entries = [entry, ...entries.filter((other) => other !== entry)];
        throw error;
      }
    },
  };
}
