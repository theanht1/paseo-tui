import { expect, it } from "vitest";
import type { ArchiveOutcome } from "../connection/ports.js";
import { agents, settle, setup } from "../test/app-harness.js";
import { agent, NO_PROJECT_ACTIONS } from "../test/fixtures.js";
import type { AppProps } from "./App.js";
import type { WorkspaceRow } from "./workspace/workspaces.js";

const unexpected = async (): Promise<never> => {
  throw Error("Unexpected");
};
const CTRL_Z = "\u001a";
const CTRL_K = "\u000b";
/** A window whose workspaces really leave and rejoin the list. */
async function archiving(
  overrides: Partial<NonNullable<AppProps["management"]>> = {},
) {
  const calls: string[] = [];
  const removed = new Map<string, WorkspaceRow>();
  const window = await setup(agents, 24, false, {}, undefined, undefined, {
    ...NO_PROJECT_ACTIONS,
    baseBranches: unexpected,
    createWorkspace: unexpected,
    createAgent: async () => agent("new"),
    createTerminal: unexpected,
    openFile: unexpected,
    renameWorkspace: unexpected,
    renameTab: unexpected,
    closeTab: unexpected,
    canUndoArchive: () => true,
    async archiveWorkspace({ id }, { force }) {
      calls.push(`archive ${id}${force ? " force" : ""}`);
      const row = window.removeWorkspace(id);
      if (row) removed.set(id, row);
      return { kind: "archived", leftBehind: null };
    },
    async undoArchive({ id }) {
      calls.push(`undo ${id}`);
      const row = removed.get(id);
      if (row) window.addWorkspace(row);
    },
    ...overrides,
  });
  async function archive() {
    for (const key of [CTRL_K, "archive workspace", "\r"]) {
      window.app.stdin.write(key);
      await settle();
    }
  }
  const sidebarRow = (id: string) =>
    window.test.renderer.root.findDescendantById(`workspace:${id}`);
  return { ...window, calls, archive, sidebarRow };
}

it("archives a safe workspace without asking and brings it back with Ctrl-Z", async () => {
  const { app, archive, calls, sidebarRow } = await archiving();
  app.stdin.write("\r");
  await settle();
  await archive();
  expect(calls).toEqual(["archive one"]);
  expect(sidebarRow("one")).toBeUndefined();
  expect(app.lastFrame()).toContain("Archived “/repo/one” · Ctrl-Z to undo");
  app.stdin.write(CTRL_K);
  await settle();
  app.stdin.write("undo archive");
  await settle();
  expect(app.lastFrame()).toContain("Undo archive");
  app.stdin.write("\u001b");
  await new Promise((resolve) => setTimeout(resolve, 40));
  await settle();
  app.stdin.write(CTRL_Z);
  await settle();
  expect(calls).toEqual(["archive one", "undo one"]);
  expect(sidebarRow("one")).toBeDefined();
  expect(app.lastFrame()).toContain("Restored “/repo/one”");
  app.stdin.write(CTRL_K);
  await settle();
  app.stdin.write("undo archive");
  await settle();
  expect(app.lastFrame()).not.toContain("Undo archive");
});

it("lists every loss before a forced archive", async () => {
  const reasons = Array.from({ length: 3 }, (_, index) => ({
    message: `Plugin thing number ${index} that takes enough words to need a second line of the dialog`,
    plugin: { id: "p", name: "Previews" },
  }));
  const { app, archive, calls } = await archiving({
    inspectArchive: async (workspaces) => ({
      warned: workspaces.map((workspace) => ({
        workspace,
        warnings: [
          {
            code: "worktree.uncommitted_changes",
            message: "m",
            params: { files: 3 },
          },
          ...reasons,
        ],
      })),
      unchecked: [],
      offline: [],
    }),
  });
  app.stdin.write("\r");
  await settle();
  await archive();
  const frame = app.lastFrame();
  expect(frame).toContain("Archive “/repo/one”?");
  expect(frame).toContain("3 uncommitted files will be permanently deleted");
  for (const index of [0, 1, 2])
    expect(frame).toContain(`Previews: Plugin thing number ${index}`);
  expect(frame).toContain("Confirm [y]");
  expect(calls).toEqual([]);
  app.stdin.write("y");
  await settle();
  expect(calls).toEqual(["archive one force"]);
});

it("keeps a workspace whose archive failed and shows why", async () => {
  const { app, archive, sidebarRow } = await archiving({
    archiveWorkspace: async () => {
      throw Error("Teardown failed");
    },
  });
  app.stdin.write("\r");
  await settle();
  await archive();
  expect(sidebarRow("one")).toBeDefined();
  expect(app.lastFrame()).toContain("Teardown failed");
});

it("shows the whole path of a folder left behind", async () => {
  const path = `/trees/${"deep/".repeat(16)}end`;
  const { app, test, archive } = await archiving({
    archiveWorkspace: async () => ({
      kind: "archived",
      leftBehind: { path, reason: "Directory not empty" },
    }),
  });
  app.stdin.write("\r");
  await settle();
  await archive();
  const dialog = test.renderer.root.findDescendantById("message-dialog");
  if (!dialog) throw Error("Missing the dialog");
  const text = app
    .lastFrame()
    .split("\n")
    .slice(dialog.y + 1, dialog.y + dialog.height - 1)
    .map((line) => line.slice(dialog.x + 1, dialog.x + dialog.width - 1).trim())
    .join("");
  expect(app.lastFrame()).toContain("Workspace archived");
  expect(app.lastFrame()).toContain("Directory not empty");
  expect(text).toContain(path);
  app.stdin.write("\r");
  await settle();
  expect(app.lastFrame()).not.toContain("Workspace archived");
});

/** Archives workspace one, then types in the prompt while the host is still at it. */
async function typingMeanwhile(outcome: ArchiveOutcome) {
  const forced: boolean[] = [];
  let finish = () => {};
  const answered = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const window = await archiving({
    archiveWorkspace: async (_, { force }) => {
      forced.push(force);
      await answered;
      return outcome;
    },
  });
  async function press(...keys: string[]) {
    for (const key of keys) {
      window.app.stdin.write(key);
      await settle();
    }
  }
  await press("\r");
  await window.archive();
  await press("i", "tr");
  finish();
  await settle();
  await press("y");
  return { ...window, forced, press };
}
it("does not take a typed y for consent when the host blocks an archive", async () => {
  const { app, forced } = await typingMeanwhile({
    kind: "blocked",
    warnings: [{ message: "3 uncommitted files" }],
  });
  expect(forced).toEqual([false]);
  expect(app.lastFrame()).toContain("try");
  expect(app.lastFrame()).toContain("changed and was not archived");
});
it("shows a folder left behind only once the prompt is left", async () => {
  const { app, press } = await typingMeanwhile({
    kind: "archived",
    leftBehind: { path: "/trees/one", reason: "Busy" },
  });
  expect(app.lastFrame()).toContain("try");
  expect(app.lastFrame()).not.toContain("/trees/one");
  await press("\u001b");
  await new Promise((resolve) => setTimeout(resolve, 40));
  await settle();
  expect(app.lastFrame()).toContain("/trees/one");
});

it("shows a folder left behind only once the Command Center is left", async () => {
  let finish = () => {};
  const answered = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { app, archive } = await archiving({
    archiveWorkspace: async () => {
      await answered;
      return {
        kind: "archived",
        leftBehind: { path: "/trees/one", reason: "Busy" },
      };
    },
  });
  await archive();
  app.stdin.write(CTRL_K);
  await settle();
  finish();
  await settle();
  expect(app.lastFrame()).not.toContain("/trees/one");
  app.stdin.write("\u001b");
  await new Promise((resolve) => setTimeout(resolve, 40));
  await settle();
  expect(app.lastFrame()).toContain("/trees/one");
});

it("lists what removing a project loses, and scrolls a long list", async () => {
  const removed: string[][] = [];
  const { app } = await archiving({
    inspectArchive: async (workspaces) => ({
      warned: workspaces.map((workspace) => ({
        workspace,
        warnings: Array.from({ length: 8 }, (_, index) => ({
          message: `${workspace.id} loses thing ${index} and quite a few more words`,
        })),
      })),
      unchecked: [],
      offline: [],
    }),
    removeProject: async (_, workspaces, confirmed) => {
      removed.push(
        workspaces.map(({ id }) => id),
        [...confirmed],
      );
      return { kind: "removed", leftBehind: [] };
    },
  });
  for (const key of [CTRL_K, "remove project", "\r", "\r"]) {
    app.stdin.write(key);
    await settle();
  }
  expect(app.lastFrame()).toContain("Remove Repo? Archives its 2 workspaces");
  expect(app.lastFrame()).toContain("/repo/one: one loses thing 0");
  expect(app.lastFrame()).toContain("y confirm");
  app.stdin.write("\u000e");
  await settle();
  expect(app.lastFrame()).not.toContain("one loses thing 0");
  expect(app.lastFrame()).toContain("/repo/two: two loses thing 0");
  expect(removed).toEqual([]);
  app.stdin.write("y");
  await settle();
  expect(removed).toEqual([
    ["one", "two"],
    ["one", "two"],
  ]);
});
