import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { expect, test } from "vitest";
import {
  createWorkspaceScriptAdapter,
  createWorkspaceSetupAdapter,
  type WorkspaceScriptDaemon,
  type WorkspaceSetupDaemon,
} from "./daemon-adapter.js";
import type { WorkspaceScript, WorkspaceSetupSnapshot } from "./ports.js";

const web: WorkspaceScript = {
  scriptName: "web",
  type: "service",
  hostname: "localhost",
  port: 3000,
  proxyUrl: null,
  lifecycle: "running",
  health: "healthy",
  exitCode: null,
  terminalId: "t1",
};

function scriptDaemon(workspaceScriptManagement: boolean) {
  const feed = {
    snapshot() {},
    update(_message: SessionOutboundMessage) {},
    released: 0,
  };
  const daemon: WorkspaceScriptDaemon = {
    getLastServerInfoMessage: () => ({
      features: { workspaceScriptManagement },
    }),
    observeEvents: () => ({
      subscribe(observer) {
        feed.snapshot = observer.snapshot;
        feed.update = observer.update;
        return () => {};
      },
      async release() {
        feed.released++;
        throw Error("Transport closed");
      },
    }),
  };
  return { daemon, feed };
}
const handles = {
  ref: () => ({
    scripts: {
      list: async () => [web],
      start: async () => web,
      stop: async () => web,
    },
  }),
};

test("workspace scripts need the host's script management", () => {
  expect(
    createWorkspaceScriptAdapter(scriptDaemon(false).daemon, handles),
  ).toBeNull();
});

test("script changes of other workspaces are ignored", () => {
  const { daemon, feed } = scriptDaemon(true);
  const seen: unknown[] = [];
  const stop = createWorkspaceScriptAdapter(daemon, handles)?.observe("w1", {
    scripts: (scripts) => seen.push(scripts),
    stale: () => seen.push("stale"),
  });
  feed.snapshot();
  for (const workspaceId of ["w2", "w1"])
    feed.update({
      type: "script_status_update",
      payload: { workspaceId, scripts: [web] },
    });
  expect(seen).toEqual(["stale", [web]]);
  stop?.();
  expect(feed.released).toBe(1);
});

const running: WorkspaceSetupSnapshot = {
  status: "running",
  error: null,
  detail: {
    type: "worktree_setup",
    worktreePath: "/src",
    branchName: "feature",
    log: "",
    commands: [],
  },
};
function setupDaemon(
  features: NonNullable<
    ReturnType<WorkspaceSetupDaemon["getLastServerInfoMessage"]>
  >["features"],
  error: string | null = null,
) {
  const feed = {
    snapshot(_payload: { snapshot: WorkspaceSetupSnapshot | null }) {},
    update(_message: SessionOutboundMessage) {},
  };
  const daemon: WorkspaceSetupDaemon = {
    getLastServerInfoMessage: () => ({ ...(features ? { features } : {}) }),
    observeWorkspaceSetup: () => ({
      subscribe(observer) {
        feed.snapshot = observer.snapshot;
        feed.update = observer.update;
        return () => {};
      },
      async release() {},
    }),
    runWorkspaceSetup: async () => ({ error }),
  };
  return { daemon, feed };
}
const observable = {
  workspaceSetupObservation: true,
  ownedSubscriptions: true,
};

test("setup logs need the host's setup observation, running one also setup runs", () => {
  expect(createWorkspaceSetupAdapter(setupDaemon({}).daemon)).toBeNull();
  expect(
    createWorkspaceSetupAdapter(setupDaemon(observable).daemon)?.runBlocked,
  ).toBeNull();
});

test("a setup's state so far and its later changes reach the observer", () => {
  const { daemon, feed } = setupDaemon(observable);
  const seen: (string | null)[] = [];
  createWorkspaceSetupAdapter(daemon)?.observe("w1", {
    update: (setup) => seen.push(setup?.status ?? null),
    error: () => {},
  });
  feed.snapshot({ snapshot: null });
  feed.update({
    type: "workspace_setup_progress",
    payload: { workspaceId: "w2", ...running },
  });
  feed.update({
    type: "workspace_setup_progress",
    payload: { workspaceId: "w1", ...running, status: "completed" },
  });
  expect(seen).toEqual([null, "completed"]);
});

test("a refused setup run fails with the host's reason", async () => {
  const { daemon } = setupDaemon(
    { ...observable, workspaceSetupRun: true },
    "Setup is not blocked",
  );
  await expect(
    createWorkspaceSetupAdapter(daemon)?.runBlocked?.("w1"),
  ).rejects.toThrow("Setup is not blocked");
});
