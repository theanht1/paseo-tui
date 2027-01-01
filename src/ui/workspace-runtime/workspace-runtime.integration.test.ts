import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, inject, it } from "vitest";
import { connect } from "../../connection/connect.js";
import type {
  WorkspaceScript,
  WorkspaceSetupSnapshot,
} from "../../connection/ports.js";
import { createSession } from "../../session.js";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function open() {
  const connection = await connect({
    kind: "host",
    connection: inject("daemonHost"),
  });
  const session = createSession(connection);
  cleanups.push(async () => {
    await session.close();
    await connection.close();
  });
  return { connection, session };
}
/** A worktree of a fresh repository whose `paseo.json` is `config`. */
async function worktree(config: object) {
  const { connection, session } = await open();
  const parent = mkdtempSync(join(tmpdir(), "paseo-tui-runtime-"));
  cleanups.push(() => rm(parent, { recursive: true, force: true }));
  const repo = join(parent, "repo");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: parent, stdio: "ignore" });
  git("init", "-b", "main", repo);
  writeFileSync(join(repo, "paseo.json"), JSON.stringify(config));
  git("-C", repo, "add", ".");
  git(
    "-C",
    repo,
    "-c",
    "user.email=test@example.com",
    "-c",
    "user.name=Test",
    "commit",
    "-m",
    "start",
  );
  if (!connection.projects.add) throw Error("Daemon lacks projectAdd");
  const project = await connection.projects.add(repo);
  const workspace = await session.management.createWorktree(project, {
    kind: "branch-off",
    base: "main",
    branch: `runtime-${Date.now().toString(36)}`,
  });
  cleanups.push(async () => {
    await session.management.archiveWorkspace(workspace, { force: true });
  });
  return { connection, workspace };
}

it("starts a workspace's script, follows it and stops it", async () => {
  const { connection, workspace } = await worktree({
    scripts: { wait: { command: "sleep 60" } },
  });
  const port = connection.workspaceScripts;
  if (!port) throw Error("Daemon lacks workspaceScriptManagement");
  expect(await port.list(workspace.id)).toMatchObject([
    { scriptName: "wait", lifecycle: "stopped" },
  ]);
  let followed: readonly WorkspaceScript[] = [];
  let ready = false;
  const stop = port.observe(workspace.id, {
    scripts(scripts) {
      followed = scripts;
    },
    stale() {
      ready = true;
    },
  });
  try {
    await expect.poll(() => ready, { timeout: 10_000 }).toBe(true);
    const started = await port.start(workspace.id, "wait");
    expect(started).toMatchObject({ lifecycle: "running" });
    expect(started.terminalId).toBeTruthy();
    await expect
      .poll(() => followed[0]?.lifecycle, { timeout: 10_000 })
      .toBe("running");
    await port.stop(workspace.id, "wait");
    await expect
      .poll(() => followed[0]?.lifecycle, { timeout: 10_000 })
      .toBe("stopped");
  } finally {
    stop();
  }
});

it("reports a workspace's failed setup with its output", async () => {
  const { connection, workspace } = await worktree({
    worktree: { setup: ["echo preparing", "echo broken && exit 3"] },
  });
  const port = connection.workspaceSetup;
  if (!port) throw Error("Daemon lacks workspaceSetupObservation");
  let setup: WorkspaceSetupSnapshot | null = null;
  const errors: Error[] = [];
  const stop = port.observe(workspace.id, {
    update(next) {
      setup = next;
    },
    error: (error) => errors.push(error),
  });
  try {
    await expect
      .poll(() => setup, { timeout: 20_000 })
      .toMatchObject({
        status: "failed",
        detail: {
          commands: [
            { command: "echo preparing", exitCode: 0 },
            { command: "echo broken && exit 3", exitCode: 3 },
          ],
        },
      });
    expect(JSON.stringify(setup)).toContain("preparing");
    expect(errors).toEqual([]);
  } finally {
    stop();
  }
});

it("edits a schedule and leaves the fields not named alone", async () => {
  const { connection } = await open();
  const { schedules } = connection;
  const created = await schedules.create({
    name: "Nightly",
    prompt: "Run the tests",
    cron: "0 2 * * *",
    target: {
      type: "new-agent",
      config: { provider: "mock", model: "ten-second-stream", cwd: tmpdir() },
    },
  });
  cleanups.push(() => schedules.remove(created.id));
  await schedules.update(created.id, { name: "Early", cron: "0 1 * * *" });
  const edited = (await schedules.list()).find(({ id }) => id === created.id);
  expect(edited).toMatchObject({
    name: "Early",
    prompt: "Run the tests",
    cadence: { type: "cron", expression: "0 1 * * *" },
    target: { config: { model: "ten-second-stream" } },
  });
});
