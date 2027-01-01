import { expect, test } from "vitest";
import {
  createManagementAdapter,
  createWorkspaceArchiveAdapter,
  type WorkspaceArchiveDaemon,
} from "./daemon-adapter.js";

type Payload = Awaited<ReturnType<WorkspaceArchiveDaemon["archiveWorkspace"]>>;
type Inspection = Awaited<
  ReturnType<WorkspaceArchiveDaemon["inspectWorkspaceArchive"]>
>;
const RUNNING = {
  code: "agents.running",
  message: "1 agent is running",
  params: { count: 1 },
};
function fake(
  features:
    | { workspaceArchiveWarnings?: boolean; workspaceArchiveUndo?: boolean }
    | undefined,
  options: {
    archive?: Partial<Payload>;
    inspect?: Partial<Inspection>;
  } = {},
) {
  const calls: string[] = [];
  const daemon: WorkspaceArchiveDaemon = {
    async archiveWorkspace(workspaceId, _requestId, flags) {
      calls.push(`archive ${workspaceId}${flags?.force ? " force" : ""}`);
      return {
        requestId: "r",
        workspaceId,
        archivedAt: "2026-12-31T00:00:00Z",
        error: null,
        ...options.archive,
      };
    },
    async inspectWorkspaceArchive(ids) {
      calls.push(`inspect ${ids.join(" ")}`);
      return {
        requestId: "r",
        error: null,
        results: ids.map((workspaceId) => ({
          workspaceId,
          warnings: workspaceId === "busy" ? [RUNNING] : [],
          error: null,
        })),
        ...options.inspect,
      };
    },
    async undoWorkspaceArchive(id) {
      calls.push(`undo ${id}`);
    },
    getLastServerInfoMessage: () => (features ? { features } : null),
  };
  return { calls, port: createWorkspaceArchiveAdapter(daemon) };
}

test("archives, forcing only when asked, and reports a folder left behind", async () => {
  const plain = fake({});
  expect(await plain.port.archive("a", { force: false })).toEqual({
    kind: "archived",
    leftBehind: null,
  });
  expect(await plain.port.archive("a", { force: true })).toMatchObject({
    kind: "archived",
  });
  expect(plain.calls).toEqual(["archive a", "archive a force"]);
  const left = { path: "/w/a", reason: "Directory not empty" };
  const behind = fake({}, { archive: { directoryLeftBehind: left } });
  expect(await behind.port.archive("a", { force: false })).toEqual({
    kind: "archived",
    leftBehind: left,
  });
});

test("tells a blocked and a canceled archive from a failed one", async () => {
  const blocked = fake(
    {},
    { archive: { archivedAt: null, error: "Blocked", warnings: [RUNNING] } },
  );
  expect(await blocked.port.archive("a", { force: false })).toEqual({
    kind: "blocked",
    warnings: [RUNNING],
  });
  const canceled = fake(
    {},
    { archive: { archivedAt: null, error: "Canceled", canceled: true } },
  );
  expect(await canceled.port.archive("a", { force: false })).toEqual({
    kind: "canceled",
  });
  const failed = fake(
    {},
    { archive: { archivedAt: null, error: "Disk full" } },
  );
  await expect(failed.port.archive("a", { force: false })).rejects.toThrow(
    "Disk full",
  );
  const silent = fake({}, { archive: { archivedAt: null } });
  await expect(silent.port.archive("a", { force: false })).rejects.toThrow(
    "The host did not archive the workspace",
  );
});

test("inspects a set of workspaces together", async () => {
  const { calls, port } = fake({ workspaceArchiveWarnings: true });
  const warnings = await port.inspect?.(["busy", "calm"]);
  expect(warnings).toEqual(
    new Map([
      ["busy", [RUNNING]],
      ["calm", []],
    ]),
  );
  expect(calls).toEqual(["inspect busy calm"]);
});

test("an inspection the host could not make is an error, not a clean bill", async () => {
  const features = { workspaceArchiveWarnings: true };
  const whole = fake(features, { inspect: { error: "Not now" } });
  await expect(whole.port.inspect?.(["a"])).rejects.toThrow("Not now");
  const one = fake(features, {
    inspect: {
      results: [{ workspaceId: "a", warnings: [], error: "Unknown workspace" }],
    },
  });
  await expect(one.port.inspect?.(["a"])).rejects.toThrow("Unknown workspace");
  const missing = fake(features, { inspect: { results: [] } });
  await expect(missing.port.inspect?.(["a"])).rejects.toThrow(
    "The host did not check every workspace",
  );
});

test("warnings and undo need their features", async () => {
  expect(fake(undefined).port).toMatchObject({ inspect: null, undo: null });
  const undo = fake({ workspaceArchiveUndo: true });
  expect(undo.port.inspect).toBeNull();
  await undo.port.undo?.("a");
  expect(undo.calls).toEqual(["undo a"]);
});

test("No project workspaces need projectlessWorkspaces", () => {
  const capability = (features: object) =>
    createManagementAdapter({
      getLastServerInfoMessage: () => ({
        status: "server_info",
        serverId: "s",
        hostname: null,
        version: null,
        features,
      }),
      renameTerminal: async () => {
        throw Error("Unexpected");
      },
    }).capabilities.projectless;
  expect(capability({ projectlessWorkspaces: true })).toBe(true);
  expect(capability({})).toBe(false);
});
