import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, inject, it } from "vitest";
import { connect } from "../../connection/connect.js";
import { createSession } from "../../session.js";
import { createManagementController } from "../management-controller.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}
function repository() {
  const parent = mkdtempSync(join(tmpdir(), "paseo-tui-archive-"));
  cleanups.push(() => rm(parent, { recursive: true, force: true }));
  const repo = join(parent, "repo");
  execFileSync("git", ["init", "-b", "main", repo]);
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  writeFileSync(join(repo, "tracked.txt"), "original\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "start");
  return repo;
}
/** A real host's session under the management controller, without the window. */
async function window() {
  const connection = await connect({
    kind: "host",
    connection: inject("daemonHost"),
  });
  const session = createSession(connection);
  cleanups.push(async () => {
    await session.close();
    await connection.close();
  });
  await session.directory.load();
  const notices: string[] = [];
  const workspaces = () => session.directory.getSnapshot().workspaces;
  const controller = createManagementController(() => ({
    projects: session.directory.getSnapshot().projects,
    agents: [],
    workspaces: workspaces(),
    workspace: null,
    tab: null,
    catalog: null,
    actions: session.management,
    refresh: session.refresh,
    opened() {},
    notify: (text) => notices.push(text),
  }));
  const listed = (id: string) => workspaces().some((row) => row.id === id);
  async function found(id: string) {
    await expect.poll(() => listed(id), { timeout: 10000 }).toBe(true);
    const row = workspaces().find((candidate) => candidate.id === id);
    if (!row) throw Error("The workspace is gone");
    return row;
  }
  return { connection, session, controller, notices, listed, found };
}
type Window = Awaited<ReturnType<typeof window>>;
const AGENT = {
  provider: "mock",
  model: "ten-second-stream",
  modeId: null,
  title: "Worker",
  prompt: "hello",
};
async function idle({ connection }: Window, agentId: string) {
  const handle = connection.api.agents.ref(agentId);
  await expect
    .poll(async () => (await handle.refresh())?.agent.status, {
      timeout: 40000,
    })
    .toBe("idle");
}
async function worktree(open: Window) {
  const repo = repository();
  const { connection, session } = open;
  if (!connection.projects.add) throw Error("Daemon lacks projectAdd");
  const project = await connection.projects.add(repo);
  const created = await session.management.createWorkspace(
    project,
    { ...AGENT, cwd: repo },
    { kind: "worktree", baseBranch: "main", branchName: null },
  );
  if (!created.agent) throw Error("No first agent");
  await idle(open, created.agent.id);
  const workspace = await open.found(created.workspace.id);
  return { project, workspace, agentId: created.agent.id };
}

describe("archiving on a real host", () => {
  it("blocks a dirty worktree, archives it once confirmed, and undoes with its agent", async () => {
    const open = await window();
    const { controller, session, notices, listed } = open;
    const { workspace, agentId } = await worktree(open);
    const tree = workspace.workspaceDirectory;
    writeFileSync(join(tree, "untracked.txt"), "new\n");

    expect(
      await session.management.archiveWorkspace(workspace, { force: false }),
    ).toMatchObject({
      kind: "blocked",
      warnings: [{ code: "worktree.uncommitted_changes" }],
    });
    expect(existsSync(join(tree, "untracked.txt"))).toBe(true);

    controller.archiveWorkspace(workspace);
    await controller.settled();
    const { overlay } = controller.getSnapshot();
    if (overlay.kind !== "confirm-archive" || overlay.check.kind !== "warned")
      throw Error(`Expected warnings, got ${JSON.stringify(overlay)}`);
    expect(overlay.check.reasons.join()).toMatch(
      /^1 uncommitted file will be permanently deleted/,
    );
    expect(listed(workspace.id)).toBe(true);

    controller.confirmArchiveWorkspace();
    await controller.settled();
    expect(controller.getSnapshot()).toEqual({
      overlay: { kind: "closed" },
      operation: { kind: "idle" },
    });
    expect(listed(workspace.id)).toBe(false);
    expect(existsSync(tree)).toBe(false);

    await controller.undoArchive();
    expect(notices.at(-1)).toMatch(/^Restored /);
    const restored = await open.found(workspace.id);
    expect(existsSync(join(restored.workspaceDirectory, "tracked.txt"))).toBe(
      true,
    );
    await expect
      .poll(
        () =>
          session.agents
            .getSnapshot()
            .groups.flatMap(({ agents }) => agents)
            .some(
              (agent) =>
                agent.id === agentId && agent.workspaceId === workspace.id,
            ),
        { timeout: 10000 },
      )
      .toBe(true);
    expect(controller.undoableArchive()).toBeNull();
  }, 90000);

  it("archives a clean worktree without asking and lets the undo cancel it midway", async () => {
    const open = await window();
    const { controller, listed, notices } = open;
    const { workspace } = await worktree(open);
    controller.archiveWorkspace(workspace);
    await expect
      .poll(() => controller.undoableArchive()?.id, { interval: 1 })
      .toBe(workspace.id);
    await controller.undoArchive();
    await controller.settled();
    expect(controller.getSnapshot()).toEqual({
      overlay: { kind: "closed" },
      operation: { kind: "idle" },
    });
    expect(notices.at(-1)).toMatch(/^Restored /);
    await open.found(workspace.id);
    expect(existsSync(workspace.workspaceDirectory)).toBe(true);
    // Undone, so it can be archived again.
    controller.archiveWorkspace(workspace);
    await controller.settled();
    expect(controller.getSnapshot().overlay).toEqual({ kind: "closed" });
    expect(listed(workspace.id)).toBe(false);
  }, 90000);

  it("removes a project, naming what its dirty worktree loses", async () => {
    const open = await window();
    const { controller, listed, session } = open;
    const { project, workspace } = await worktree(open);
    writeFileSync(join(workspace.workspaceDirectory, "untracked.txt"), "new\n");
    controller.removeProject(project);
    const { overlay } = controller.getSnapshot();
    if (overlay.kind !== "wizard" || overlay.step.kind !== "confirm")
      throw Error("Expected a confirmation");
    const question = await overlay.step.prepare?.();
    expect(question).toMatchObject({
      details: [
        expect.stringMatching(/: 1 uncommitted file will be permanently/),
      ],
    });
    overlay.step.confirm();
    await controller.settled();
    expect(controller.getSnapshot().operation).toEqual({ kind: "idle" });
    expect(listed(workspace.id)).toBe(false);
    expect(existsSync(workspace.workspaceDirectory)).toBe(false);
    expect(
      session.directory
        .getSnapshot()
        .projects.some(({ projectId }) => projectId === project.projectId),
    ).toBe(false);
  }, 90000);

  it("creates a workspace with no project, warns about its files and archives it", async () => {
    const open = await window();
    const { controller, session, listed } = open;
    expect(session.management.supportsNoProject()).toBe(true);
    const created = await session.management.createProjectlessWorkspace({
      ...AGENT,
      cwd: "",
    });
    if (!created.agent) throw Error("No first agent");
    await idle(open, created.agent.id);
    const workspace = await open.found(created.workspace.id);
    expect(workspace).toMatchObject({
      projectId: null,
      projectRootPath: null,
    });
    expect(created.agent.cwd).toBe(workspace.workspaceDirectory);
    writeFileSync(join(workspace.workspaceDirectory, "notes.txt"), "keep?\n");
    controller.archiveWorkspace(workspace);
    await controller.settled();
    expect(controller.getSnapshot().overlay).toMatchObject({
      kind: "confirm-archive",
      check: {
        kind: "warned",
        reasons: ["1 item in the folder will be permanently deleted"],
      },
    });
    controller.confirmArchiveWorkspace();
    await controller.settled();
    expect(controller.getSnapshot().operation).toEqual({ kind: "idle" });
    expect(listed(workspace.id)).toBe(false);
    expect(existsSync(workspace.workspaceDirectory)).toBe(false);
  }, 90000);
});
