import { expect, it } from "vitest";
import type {
  ArchiveOutcome,
  WorkspaceArchiveWarning,
} from "../connection/ports.js";
import { NO_PROJECT_ACTIONS } from "../test/fixtures.js";
import { createManagementController } from "./management-controller.js";
import type {
  ArchiveInspection,
  RemoveOutcome,
  WorkspaceActions,
} from "./workspace/workspace-actions.js";
import type { WorkspaceRow } from "./workspace/workspaces.js";

const unexpected = async (): Promise<never> => {
  throw Error("Unexpected");
};
function row(id: string, name = id): WorkspaceRow {
  return {
    id,
    projectId: "p",
    projectRootPath: "/repo",
    activityAt: null,
    statusEnteredAt: null,
    workspaceDirectory: `/trees/${id}`,
    name,
  };
}
const CLEAR: ArchiveInspection = { warned: [], unchecked: [], offline: [] };
const ARCHIVED: ArchiveOutcome = { kind: "archived", leftBehind: null };
const UNCOMMITTED: WorkspaceArchiveWarning = {
  code: "worktree.uncommitted_changes",
  message: "m",
  params: { files: 3 },
};
const RUNNING: WorkspaceArchiveWarning = {
  code: "agents.running",
  message: "m",
  params: { count: 1 },
};
/** A host with these workspaces; archiving and undoing move them in and out of the list. */
function setup(
  names: readonly string[],
  overrides: Partial<WorkspaceActions> = {},
) {
  const rows = names.map((name) => row(name));
  let listed = rows;
  const calls: string[] = [];
  const notices: string[] = [];
  const actions: WorkspaceActions = {
    ...NO_PROJECT_ACTIONS,
    baseBranches: unexpected,
    createWorkspace: unexpected,
    createAgent: unexpected,
    createTerminal: unexpected,
    openFile: unexpected,
    renameWorkspace: unexpected,
    renameTab: unexpected,
    closeTab: unexpected,
    inspectArchive: async () => CLEAR,
    async archiveWorkspace(workspace, { force }) {
      calls.push(`archive ${workspace.id}${force ? " force" : ""}`);
      listed = listed.filter(({ id }) => id !== workspace.id);
      return ARCHIVED;
    },
    canUndoArchive: () => true,
    async undoArchive(workspace) {
      calls.push(`undo ${workspace.id}`);
      listed = [...listed, workspace];
    },
    ...overrides,
  };
  const project = {
    projectId: "p",
    projectDisplayName: "Repo",
    projectRootPath: "/repo",
    projectKind: "git" as const,
  };
  const controller = createManagementController(() => ({
    projects: [project],
    agents: [],
    workspaces: listed,
    workspace: null,
    tab: null,
    catalog: null,
    actions,
    refresh: async () => {},
    opened() {},
    notify: (text) => notices.push(text),
    undoShortcut: () => "Ctrl-Z",
  }));
  const workspace = (id: string) => {
    const found = rows.find((candidate) => candidate.id === id);
    if (!found) throw Error(`No ${id}`);
    return found;
  };
  return {
    controller,
    project,
    workspace,
    calls,
    notices,
    restore: (id: string) => {
      listed = [...listed, workspace(id)];
    },
    drop: (id: string) => {
      listed = listed.filter((listedRow) => listedRow.id !== id);
    },
    async archive(id: string) {
      controller.archiveWorkspace(workspace(id));
      await controller.settled();
    },
  };
}
function gate() {
  let open = () => {};
  const passed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { passed, open };
}

it("archives at once when nothing would be lost, and says how to undo", async () => {
  const { controller, archive, calls, notices } = setup(["a"]);
  await archive("a");
  expect(calls).toEqual(["archive a"]);
  expect(controller.getSnapshot()).toEqual({
    overlay: { kind: "closed" },
    operation: { kind: "idle" },
  });
  expect(notices).toEqual(["Archived “a” · Ctrl-Z to undo"]);
});
it("lists what would be lost and forces the archive only once confirmed", async () => {
  const { controller, archive, calls, workspace } = setup(["a"], {
    inspectArchive: async ([first]) => ({
      ...CLEAR,
      warned: first ? [{ workspace: first, warnings: [UNCOMMITTED] }] : [],
    }),
  });
  await archive("a");
  expect(controller.getSnapshot().overlay).toEqual({
    kind: "confirm-archive",
    workspace: workspace("a"),
    check: {
      kind: "warned",
      reasons: ["3 uncommitted files will be permanently deleted"],
    },
  });
  controller.close();
  controller.confirmArchiveWorkspace();
  await controller.settled();
  expect(calls).toEqual([]);
  await archive("a");
  controller.confirmArchiveWorkspace();
  await controller.settled();
  expect(calls).toEqual(["archive a force"]);
});
it("asks plainly when the host cannot say what would be lost, without forcing", async () => {
  const { controller, archive, calls } = setup(["a"], {
    inspectArchive: async (workspaces) => ({
      ...CLEAR,
      unchecked: workspaces,
    }),
  });
  await archive("a");
  expect(controller.getSnapshot().overlay).toMatchObject({
    kind: "confirm-archive",
    check: { kind: "unchecked" },
  });
  controller.confirmArchiveWorkspace();
  await controller.settled();
  expect(calls).toEqual(["archive a"]);
});
it("does nothing when the check is canceled before the host answers", async () => {
  const checked = gate();
  const { controller, workspace, calls } = setup(["a"], {
    inspectArchive: async () => {
      await checked.passed;
      return CLEAR;
    },
  });
  controller.archiveWorkspace(workspace("a"));
  expect(controller.getSnapshot().overlay).toMatchObject({
    check: { kind: "checking" },
  });
  controller.confirmArchiveWorkspace();
  controller.close();
  checked.open();
  await controller.settled();
  expect(calls).toEqual([]);
  expect(controller.getSnapshot().overlay).toEqual({ kind: "closed" });
});
it("keeps the workspace and shows why when the check or the archive fails", async () => {
  const unchecked = setup(["a"], {
    inspectArchive: async () => {
      throw Error("Build is offline");
    },
  });
  await unchecked.archive("a");
  expect(unchecked.calls).toEqual([]);
  expect(unchecked.controller.getSnapshot()).toEqual({
    overlay: { kind: "closed" },
    operation: { kind: "error", message: "Build is offline" },
  });
  const failed = setup(["a"], {
    archiveWorkspace: async () => {
      throw Error("Teardown failed");
    },
  });
  await failed.archive("a");
  expect(failed.controller.getSnapshot().operation).toEqual({
    kind: "error",
    message: "Teardown failed",
  });
  expect(failed.notices).toEqual([]);
  expect(failed.controller.undoableArchive()).toBeNull();
});
it("opens no dialog when the host blocks a running archive; archiving again asks", async () => {
  const forced: boolean[] = [];
  let warned: ArchiveInspection["warned"] = [];
  const { controller, archive, workspace } = setup(["a"], {
    inspectArchive: async () => ({ ...CLEAR, warned }),
    archiveWorkspace: async (_, { force }) => {
      forced.push(force);
      return force ? ARCHIVED : { kind: "blocked", warnings: [RUNNING] };
    },
  });
  await archive("a");
  expect(controller.getSnapshot()).toEqual({
    overlay: { kind: "closed" },
    operation: {
      kind: "error",
      message:
        "“a” changed and was not archived; archive it again to see what would be lost",
    },
  });
  expect(controller.undoableArchive()).toBeNull();
  controller.confirmArchiveWorkspace();
  await controller.settled();
  expect(forced).toEqual([false]);
  warned = [{ workspace: workspace("a"), warnings: [RUNNING] }];
  await archive("a");
  controller.confirmArchiveWorkspace();
  await controller.settled();
  expect(forced).toEqual([false, true]);
});
it("says a workspace's host is offline instead of archiving", async () => {
  const { controller, archive, calls } = setup(["a"], {
    inspectArchive: async () => ({ ...CLEAR, offline: ["Build"] }),
  });
  await archive("a");
  expect(calls).toEqual([]);
  expect(controller.getSnapshot().operation).toEqual({
    kind: "error",
    message: "Build is offline",
  });
});
it("holds a result back until the open wizard closes", async () => {
  const deleted = gate();
  const { controller, workspace } = setup(["a"], {
    archiveWorkspace: async () => {
      await deleted.passed;
      return {
        kind: "archived",
        leftBehind: { path: "/trees/a", reason: "Busy" },
      };
    },
  });
  controller.archiveWorkspace(workspace("a"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.addProject();
  deleted.open();
  await controller.settled();
  expect(controller.getSnapshot().overlay).toMatchObject({ kind: "wizard" });
  controller.close();
  // The window shows it once nothing else has the keyboard.
  expect(controller.getSnapshot().overlay).toEqual({ kind: "closed" });
  controller.showUnread();
  expect(controller.getSnapshot().overlay).toMatchObject({ kind: "message" });
  controller.close();
  controller.showUnread();
  expect(controller.getSnapshot().overlay).toEqual({ kind: "closed" });
});
it("tells where a folder was left behind and why", async () => {
  const { controller, archive } = setup(["a"], {
    archiveWorkspace: async () => ({
      kind: "archived",
      leftBehind: { path: "/trees/a", reason: "Directory not empty" },
    }),
  });
  await archive("a");
  expect(controller.getSnapshot().overlay).toEqual({
    kind: "message",
    title: "Workspace archived",
    lines: ["Its folder is still on disk: /trees/a", "Directory not empty"],
  });
});

it("undoes the last archive first, then further back", async () => {
  const { controller, archive, calls, notices } = setup(["a", "b"]);
  expect(controller.undoableArchive()).toBeNull();
  await archive("a");
  await archive("b");
  await controller.undoArchive();
  await controller.undoArchive();
  expect(calls).toEqual(["archive a", "archive b", "undo b", "undo a"]);
  expect(notices.slice(-1)).toEqual(["Restored “a”"]);
  expect(controller.undoableArchive()).toBeNull();
  await controller.undoArchive();
  expect(notices.slice(-1)).toEqual(["Nothing to undo"]);
  expect(calls).toHaveLength(4);
});
it("undoes an archive that is still running; its cancellation is no error", async () => {
  const canceled = gate();
  const { controller, workspace, notices } = setup(["a"], {
    archiveWorkspace: async () => {
      await canceled.passed;
      return { kind: "canceled" };
    },
    undoArchive: async () => canceled.open(),
  });
  controller.archiveWorkspace(workspace("a"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(controller.getSnapshot().operation).toEqual({
    kind: "running",
    message: "Archiving “a”… Ctrl-Z to undo",
  });
  expect(controller.undoableArchive()?.id).toBe("a");
  await controller.undoArchive();
  await controller.settled();
  expect(controller.getSnapshot().operation).toEqual({ kind: "idle" });
  expect(notices).toEqual(["Restoring “a”…", "Restored “a”"]);
});
it("shows why an undo failed and keeps it for another try", async () => {
  let fail = true;
  const { controller, archive, notices } = setup(["a"], {
    undoArchive: async () => {
      if (fail) throw Error("Branch is checked out elsewhere");
    },
  });
  await archive("a");
  await controller.undoArchive();
  expect(notices.slice(-1)).toEqual([
    "Couldn't undo the archive: Branch is checked out elsewhere",
  ]);
  fail = false;
  await controller.undoArchive();
  expect(notices.slice(-1)).toEqual(["Restored “a”"]);
});
it("turns to older archives when one cannot be undone", async () => {
  const { controller, archive, notices } = setup(["a", "b"], {
    undoArchive: async ({ id }) => {
      if (id === "b") throw Error("Build is offline");
    },
  });
  await archive("a");
  await archive("b");
  await controller.undoArchive();
  await controller.undoArchive();
  expect(notices.slice(-1)).toEqual(["Restored “a”"]);
  expect(controller.undoableArchive()?.id).toBe("b");
});
it("can undo an archive the host finished after the connection was lost", async () => {
  const { controller, archive, calls, drop } = setup(["a"], {
    archiveWorkspace: async () => {
      throw Error("Connection lost");
    },
  });
  await archive("a");
  expect(controller.undoableArchive()).toBeNull();
  drop("a");
  await controller.undoArchive();
  expect(calls).toEqual(["undo a"]);
});
it("skips a workspace that came back another way", async () => {
  const { controller, archive, restore, calls } = setup(["a", "b"]);
  await archive("a");
  await archive("b");
  restore("b");
  await controller.undoArchive();
  expect(calls).toEqual(["archive a", "archive b", "undo a"]);
});
it("offers no undo on a host without it", async () => {
  const { controller, archive, notices } = setup(["a"], {
    canUndoArchive: () => false,
  });
  await archive("a");
  expect(notices).toEqual(["Archived “a”"]);
  expect(controller.undoableArchive()).toBeNull();
});

function removal(controller: ReturnType<typeof setup>["controller"]) {
  const { overlay } = controller.getSnapshot();
  if (
    overlay.kind !== "wizard" ||
    overlay.step.kind !== "confirm" ||
    !overlay.step.prepare
  )
    throw Error("Expected a removal confirmation");
  return { step: overlay.step, prepare: overlay.step.prepare };
}
it("leaves the hosts that were offline when asked, and offers no undo for a removed project", async () => {
  const skips: (readonly string[] | undefined)[] = [];
  const { controller, project, archive, restore, drop } = setup(["a", "b"], {
    inspectArchive: async ({ length }) =>
      length > 1 ? { ...CLEAR, offline: ["Build"] } : CLEAR,
    removeProject: async (_, _workspaces, _confirmed, skipped) => {
      skips.push(skipped);
      drop("a");
      return { kind: "removed", leftBehind: [] };
    },
  });
  await archive("a");
  expect(controller.undoableArchive()?.id).toBe("a");
  restore("a");
  controller.removeProject(project);
  const { step, prepare } = removal(controller);
  await prepare();
  step.confirm();
  await controller.settled();
  expect(skips).toEqual([["Build"]]);
  expect(controller.undoableArchive()).toBeNull();
});
it("inspects a project's workspaces together and accepts only the losses it listed", async () => {
  const asked: string[][] = [];
  const removed: { ids: string[]; confirmed: string[] }[] = [];
  const outcomes: RemoveOutcome[] = [
    {
      kind: "stopped",
      reason: "b changed and was not archived",
      leftBehind: [{ workspace: row("a"), path: "/trees/a", reason: "Busy" }],
    },
    {
      kind: "removed",
      leftBehind: [
        { workspace: row("b"), path: "/trees/b", reason: "Permission denied" },
      ],
    },
  ];
  const { controller, project, notices } = setup(["a", "b"], {
    inspectArchive: async (workspaces) => {
      asked.push(workspaces.map(({ id }) => id));
      const [, b] = workspaces;
      return {
        warned: b ? [{ workspace: b, warnings: [RUNNING, UNCOMMITTED] }] : [],
        unchecked: workspaces.slice(0, 1),
        offline: ["Build"],
      };
    },
    removeProject: async (_, workspaces, confirmed) => {
      removed.push({
        ids: workspaces.map(({ id }) => id),
        confirmed: [...confirmed],
      });
      return outcomes.shift() ?? { kind: "removed", leftBehind: [] };
    },
  });
  controller.removeProject(project);
  const first = removal(controller);
  expect(await first.prepare()).toEqual({
    text: "Remove Repo? Archives its 2 workspaces and deletes their worktrees; the main checkout stays",
    details: [
      "b: 1 running agent will be stopped (Undo cannot resume a stopped turn), 3 uncommitted files will be permanently deleted",
      "a: update the Paseo daemon on the host to see what would be lost",
      "Build is offline: its workspaces stay",
    ],
  });
  first.step.confirm();
  await controller.settled();
  // Stopped halfway: it says why and what stayed on disk, and never asks by itself.
  expect(controller.getSnapshot()).toEqual({
    overlay: {
      kind: "message",
      title: "Project Repo was not fully removed",
      lines: ["a: its folder is still on disk: /trees/a", "Busy"],
    },
    operation: { kind: "error", message: "b changed and was not archived" },
  });
  controller.close();
  controller.removeProject(project);
  const second = removal(controller);
  await second.prepare();
  second.step.confirm();
  await controller.settled();
  expect(asked).toEqual([
    ["a", "b"],
    ["a", "b"],
  ]);
  expect(removed).toEqual([
    { ids: ["a", "b"], confirmed: ["b"] },
    { ids: ["a", "b"], confirmed: ["b"] },
  ]);
  expect(controller.getSnapshot().overlay).toEqual({
    kind: "message",
    title: "Removed project Repo",
    lines: ["b: its folder is still on disk: /trees/b", "Permission denied"],
  });
  expect(notices).toEqual(["Removed project Repo"]);
});
