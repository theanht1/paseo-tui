import type { PaseoAgent, PaseoProject } from "@getpaseo/client";
import { expect, it } from "vitest";
import type {
  HostConnectionState,
  SchedulePort,
  WorkspaceLabelDefinition,
  WorkspaceScriptPort,
  WorkspaceSetupPort,
} from "./connection/ports.js";
import { UnansweredError } from "./connection/ports.js";
import type { LiveHost } from "./hosts.js";
import {
  createMultiHost,
  type HostSession,
  windowLabel,
} from "./multi-host.js";
import { type AgentQueues, createAgentQueues } from "./state/agent-queue.js";
import { createEmitter } from "./state/emitter.js";
import type {
  LabelCatalog,
  LabelCatalogSnapshot,
} from "./state/label-catalog.js";
import type { UsageSnapshot, UsageStore } from "./state/usage-store.js";
import { FakeAgentQueuePort, queueItem } from "./test/fake-agent-queue.js";
import { FakeAgentTools } from "./test/fake-agent-tools.js";
import { agent, NO_PROJECT_ACTIONS, timelineStore } from "./test/fixtures.js";
import { createManagementController } from "./ui/management-controller.js";
import type { ExternalStore } from "./ui/use-store.js";
import type { DirectorySnapshot } from "./ui/workspace/workspace-directory.js";
import type { WorkspaceRow } from "./ui/workspace/workspaces.js";

function fixed<T>(value: T): ExternalStore<T> {
  return { subscribe: () => () => {}, getSnapshot: () => value };
}
function project(projectId: string, key: string): PaseoProject {
  return {
    projectId,
    projectDisplayName: "app",
    projectRootPath: `/src/${projectId}`,
    projectKind: "git",
    projectKey: key,
  };
}
function row(id: string, projectId: string): WorkspaceRow {
  return {
    id,
    projectId,
    projectRootPath: "/src",
    activityAt: null,
    statusEnteredAt: null,
    workspaceDirectory: `/src/${id}`,
    name: id,
  };
}
function unexpected(): never {
  throw Error("Unexpected");
}
function host(
  id: string,
  options: {
    agents: PaseoAgent[];
    directory: Omit<DirectorySnapshot, "error">;
    calls: string[];
    historyFails?: boolean;
    status?: ExternalStore<HostConnectionState>;
    error?: string;
    schedules?: SchedulePort;
    usage?: UsageStore;
    labels?: LabelCatalog;
    queues?: AgentQueues;
    agentTools?: HostSession["agentTools"];
    workspaceScripts?: WorkspaceScriptPort;
    workspaceSetup?: WorkspaceSetupPort;
  },
): LiveHost<{ session: HostSession }> {
  const { calls } = options;
  const record =
    (name: string) =>
    async (...args: unknown[]) => {
      calls.push(
        `${id}.${name}(${args
          .map((arg) =>
            typeof arg === "object" && arg && "key" in arg
              ? String(arg.key)
              : typeof arg === "object" && arg && "id" in arg
                ? String(arg.id)
                : JSON.stringify(arg),
          )
          .join(", ")})`,
      );
    };
  const session: HostSession = {
    status: options.status ?? fixed({ status: "connected" }),
    agents: fixed({
      groups: options.agents.map((a) => ({
        key: a.workspaceId ?? a.cwd,
        agents: [a],
        updatedAt: a.updatedAt,
      })),
      error: options.error ?? null,
    }),
    directory: fixed({ ...options.directory, error: options.error ?? null }),
    terminals: { ref: unexpected },
    terminalStream: {
      observe: unexpected,
      write: (terminal, data) => {
        calls.push(`${id}.write(${terminal}, ${data})`);
      },
      resize: unexpected,
    },
    management: {
      ...NO_PROJECT_ACTIONS,
      directories: async (query) => [`${id}:${query}`],
      removeProject: async (p, workspaces) => {
        calls.push(
          `${id}.removeProject(${p.projectId}, ${workspaces.map((w) => w.id).join(" ")})`,
        );
        return { kind: "removed", leftBehind: [] };
      },
      inspectArchive: async (workspaces) => {
        calls.push(
          `${id}.inspectArchive(${workspaces.map((w) => w.id).join(" ")})`,
        );
        return {
          warned: workspaces.map((workspace) => ({
            workspace,
            warnings: [{ message: `${id} loses ${workspace.id}` }],
          })),
          unchecked: [],
          offline: [],
        };
      },
      canUndoArchive: () => true,
      undoArchive: record("undoArchive"),
      baseBranches: unexpected,
      createWorkspace: unexpected,
      createAgent: unexpected,
      createTerminal: unexpected,
      openFile: unexpected,
      renameWorkspace: record("renameWorkspace"),
      renameTab: record("renameTab"),
      closeTab: record("closeTab"),
      archiveWorkspace: async (workspace, { force }) => {
        calls.push(
          `${id}.archiveWorkspace(${workspace.id}${force ? ", force" : ""})`,
        );
        return { kind: "archived", leftBehind: null };
      },
    },
    agentsPort: {
      providers: unexpected,
      models: unexpected,
      modes: unexpected,
      onProvidersChange() {
        calls.push(`${id}.onProvidersChange()`);
        return () => {};
      },
    },
    clearAttention: record("clearAttention"),
    refresh: record("refresh"),
    refreshProviders: record("refreshProviders"),
    agentTools: options.agentTools ?? new FakeAgentTools().port,
    openTimeline(opened) {
      calls.push(`${id}.openTimeline(${opened.id})`);
      return timelineStore();
    },
    queues: options.queues ?? createAgentQueues(null),
    completions: { commands: unexpected, files: unexpected },
    directories: { list: unexpected },
    fileContent: { read: unexpected },
    history: {
      searchable: id === "home",
      async list() {
        if (id === "build" && options.historyFails) throw Error("offline");
        return {
          entries: [
            {
              agent: agent(`h-${id}`, {
                updatedAt:
                  id === "home"
                    ? "2026-11-01T00:00:00Z"
                    : "2026-11-03T00:00:00Z",
              }),
              projectName: id,
              workspaceName: null,
            },
          ],
          truncated: id === "home",
        };
      },
      async unarchive(agent) {
        calls.push(`${id}.unarchive(${agent.id})`);
      },
      async restoreWorkspace(agent) {
        calls.push(`${id}.restoreWorkspace(${agent.id})`);
      },
      async inspectWorkspace(agent) {
        calls.push(`${id}.inspectWorkspace(${agent.id})`);
        return { kind: "active" as const };
      },
    },
    workspaceRead: {
      async markRead(ids) {
        calls.push(`${id}.markRead(${ids.join(" ")})`);
      },
      markUnread:
        id === "home"
          ? async (workspaceId) => {
              calls.push(`${id}.markUnread(${workspaceId})`);
            }
          : null,
    },
    workspacePins:
      id === "home"
        ? {
            async setPinned(workspaceId, pinned) {
              calls.push(`${id}.setPinned(${workspaceId}, ${pinned})`);
            },
          }
        : null,
    ...(options.usage ? { usage: options.usage } : {}),
    ...(options.labels ? { labels: options.labels } : {}),
    workspaceScripts: options.workspaceScripts ?? null,
    workspaceSetup: options.workspaceSetup ?? null,
    schedules: options.schedules ?? {
      list: unexpected,
      inspect: unexpected,
      logs: unexpected,
      pause: unexpected,
      resume: unexpected,
      runOnce: unexpected,
      remove: unexpected,
      create: unexpected,
      update: unexpected,
    },
  };
  return { id, label: id === "home" ? "local" : "Build", live: { session } };
}
/** The configured hosts, as hosts.ts's health list names them. */
function expected(ids: readonly string[]) {
  return fixed(ids.map((id) => ({ id })));
}
function setup(
  options: {
    historyFails?: boolean;
    status?: ExternalStore<HostConnectionState>;
    localStatus?: ExternalStore<HostConnectionState>;
    error?: string;
    labels?: LabelCatalog;
    queues?: AgentQueues;
    agentTools?: HostSession["agentTools"];
    workspaceScripts?: WorkspaceScriptPort;
    workspaceSetup?: WorkspaceSetupPort;
  } = {},
) {
  const calls: string[] = [];
  const local = host("home", {
    ...(options.localStatus ? { status: options.localStatus } : {}),
    agents: [
      agent("a1", { workspaceId: "w1", updatedAt: "2026-11-01T00:00:00Z" }),
    ],
    directory: {
      projects: [project("p1", "github.com/me/app")],
      workspaces: [row("w1", "p1")],
      terminals: [],
    },
    calls,
  });
  const build = host("build", {
    agents: [
      agent("a2", { workspaceId: "w2", updatedAt: "2026-11-02T00:00:00Z" }),
    ],
    directory: {
      projects: [project("p9", "github.com/me/app")],
      workspaces: [row("w2", "p9")],
      terminals: [{ id: "t2", workspaceId: "w2", cwd: "/src", name: "zsh" }],
    },
    calls,
    ...options,
  });
  const emitter = createEmitter();
  let live = [local, build];
  const hosts = {
    subscribe: emitter.subscribe,
    getSnapshot: () => live,
    set(next: typeof live) {
      live = next;
      emitter.notify();
    },
    health: expected(["home", "build"]),
  };
  return { multi: createMultiHost(hosts), hosts, calls, local };
}

it("shows every host's agents and workspaces, tagging each workspace with its host", () => {
  const { multi } = setup();
  expect(multi.agents.getSnapshot().groups.map((group) => group.key)).toEqual([
    "w2",
    "w1",
  ]);
  const directory = multi.directory.getSnapshot();
  expect(directory.projects.map((p) => p.projectId)).toEqual([
    "github.com/me/app",
  ]);
  expect(directory.workspaces.map((w) => [w.id, w.projectId])).toEqual([
    ["w1", "github.com/me/app"],
    ["w2", "github.com/me/app"],
  ]);
  expect([...(directory.hosts?.labels ?? [])]).toEqual([
    ["w1", "local"],
    ["w2", "Build"],
  ]);
  expect(directory.terminals.map((t) => t.id)).toEqual(["t2"]);
});

it("drops the host tags when only one host is connected", () => {
  const { multi, hosts, local } = setup();
  hosts.set([local]);
  expect(multi.directory.getSnapshot().hosts).toBeUndefined();
  expect(multi.directory.getSnapshot().workspaces.map((w) => w.id)).toEqual([
    "w1",
  ]);
});

it("sends a merged project's actions to its host when only one host is connected", async () => {
  const { multi, hosts, local, calls } = setup();
  hosts.set([local]);
  const project = multi.directory.getSnapshot().projects[0];
  const [w1] = multi.directory.getSnapshot().workspaces;
  if (!project || !w1) throw Error("missing project");
  expect(project.projectId).toBe("github.com/me/app");
  await expect(multi.management.baseBranches(project)).rejects.toThrow(
    "Unexpected",
  );
  await multi.management.removeProject(project, [w1], new Set());
  expect(calls).toEqual(["home.removeProject(p1, w1)"]);
});
it("lists base branches for New workspace › Worktree when only one host is connected", async () => {
  const { multi, hosts, local } = setup();
  hosts.set([local]);
  local.live.session.management.baseBranches = async (project) => ({
    branches: [`${project.projectId}:main`],
    defaultBranch: `${project.projectId}:main`,
  });
  const controller = createManagementController(() => ({
    projects: multi.directory.getSnapshot().projects,
    agents: [],
    workspaces: multi.directory.getSnapshot().workspaces,
    workspace: null,
    tab: null,
    catalog: null,
    actions: multi.management,
    refresh: async () => {},
    opened() {},
  }));
  controller.createWorkspace(multi.directory.getSnapshot().projects[0]);
  const state = controller.getSnapshot();
  if (state.overlay.kind !== "wizard") throw Error("Expected wizard");
  const placement = state.overlay.step;
  if (placement.kind !== "choice") throw Error("Expected placement");
  const worktree = (await placement.items())
    .find((item) => item.title === "Worktree")
    ?.run();
  if (worktree?.kind !== "choice") throw Error("Expected base branches");
  expect((await worktree.items()).map((item) => item.title)).toEqual([
    "p1:main",
  ]);
});
it("sends each action to the host that owns its workspace, agent or terminal", async () => {
  const { multi, calls } = setup();
  const [w1, w2] = multi.directory.getSnapshot().workspaces;
  if (!w1 || !w2) throw Error("missing workspaces");
  await multi.management.archiveWorkspace(w2, { force: true });
  await multi.management.renameWorkspace(w1, "x");
  await multi.management.closeTab({
    kind: "agent",
    key: "agent:a2",
    agent: agent("a2"),
  });
  await multi.clearAttention("a1");
  multi.terminalStream.write("t2", "ls");
  multi.timelines.acquire(agent("a2"));
  await multi.management.removeProject(
    multi.directory.getSnapshot().projects[0] as PaseoProject,
    [w1, w2],
    new Set(),
  );
  expect(calls).toEqual([
    "build.archiveWorkspace(w2, force)",
    'home.renameWorkspace(w1, "x")',
    "build.closeTab(agent:a2)",
    'home.clearAttention("a1")',
    "build.write(t2, ls)",
    "build.openTimeline(a2)",
    "home.removeProject(p1, w1)",
    "build.removeProject(p9, w2)",
  ]);
});

it("creates an agent on the host owning its workspace, whichever host is focused", async () => {
  const { multi, hosts, local } = setup();
  const [w1, w2] = multi.directory.getSnapshot().workspaces;
  if (!w1 || !w2) throw Error("missing workspaces");
  const remote = hosts.getSnapshot().find((host) => host !== local);
  if (!remote) throw Error("missing remote host");
  const created: string[] = [];
  local.live.session.management.createAgent = async (workspace) => {
    created.push(`local:${workspace.id}`);
    return agent("from-local", { workspaceId: workspace.id });
  };
  remote.live.session.management.createAgent = async (workspace) => {
    created.push(`remote:${workspace.id}`);
    return agent("from-remote", { workspaceId: workspace.id });
  };
  const input = {
    provider: "codex",
    model: "m",
    modeId: null,
    cwd: "/repo",
    title: null,
    prompt: null,
  };
  multi.focus(w1.id);
  await multi.management.createAgent(w2, input);
  expect(created).toEqual(["remote:w2"]);
});
it("sends host-less requests to the focused workspace's host", async () => {
  const { multi } = setup();
  expect(await multi.management.directories("app")).toEqual(["home:app"]);
  multi.focus("w2");
  expect(await multi.management.directories("app")).toEqual(["build:app"]);
});

it("watches the focused host's providers and refreshes every host's", async () => {
  const { multi, calls } = setup();
  multi.focus("w2");
  multi.catalog.onProvidersChange(() => {});
  await multi.refreshProviders();
  expect(calls).toEqual([
    "build.onProvidersChange()",
    "home.refreshProviders()",
    "build.refreshProviders()",
  ]);
});

it("history merges hosts newest first and routes unarchive to the owner", async () => {
  const { multi, calls } = setup();
  const history = multi.history;
  if (!history) throw Error("expected history");
  expect(history.searchable).toBe(true);
  const page = await history.list("");
  expect(page.entries.map((entry) => entry.agent.id)).toEqual([
    "h-build",
    "h-home",
  ]);
  expect(page.truncated).toBe(true);
  expect(page.hostErrors).toEqual([]);
  await history.unarchive({ id: "h-build" });
  expect(calls).toEqual(["build.unarchive(h-build)"]);
});

it("history reports a failing host and still returns the others", async () => {
  const { multi } = setup({ historyFails: true });
  const history = multi.history;
  if (!history) throw Error("expected history");
  const page = await history.list("");
  expect(page.entries.map((entry) => entry.agent.id)).toEqual(["h-home"]);
  expect(page.hostErrors).toEqual(["Build: offline"]);
});

it("history search skips hosts that cannot search and says why", async () => {
  const { multi } = setup();
  const history = multi.history;
  if (!history) throw Error("expected history");
  const page = await history.list("  fix ");
  expect(page.entries.map((entry) => entry.agent.id)).toEqual(["h-home"]);
  expect(page.truncated).toBe(true);
  expect(page.hostErrors).toEqual([
    "Build: search needs a newer daemon (agentHistorySearch)",
  ]);
  const blank = await history.list("   ");
  expect(blank.entries.map((entry) => entry.agent.id)).toEqual([
    "h-build",
    "h-home",
  ]);
  expect(blank.hostErrors).toEqual([]);
});

it("history unarchive rejects instead of throwing for an unknown agent", async () => {
  const { multi } = setup();
  const history = multi.history;
  if (!history) throw Error("expected history");
  let pending: Promise<void> | undefined;
  expect(() => {
    pending = history.unarchive({ id: "nobody" });
  }).not.toThrow();
  await expect(pending).rejects.toThrow("host is not connected");
});

it("knows which agents run on another machine", () => {
  const { multi } = setup();
  multi.agents.getSnapshot();
  expect(multi.isRemoteAgent("a1")).toBe(false);
  expect(multi.isRemoteAgent("a2")).toBe(true);
  expect(multi.isRemoteAgent("unknown")).toBe(false);
});

function connection(initial: HostConnectionState) {
  const emitter = createEmitter();
  let state = initial;
  return {
    subscribe: emitter.subscribe,
    getSnapshot: () => state,
    set(next: HostConnectionState) {
      state = next;
      emitter.notify();
    },
  };
}
const DROPPED: HostConnectionState = {
  status: "disconnected",
  reason: "Transport closed",
  nextRetryAt: "2026-11-06T00:00:00Z",
};

it("keeps an offline host's workspaces, marks them offline and leaves its errors out", () => {
  const status = connection({ status: "connected" });
  const { multi, hosts } = setup({
    status,
    error: "DaemonConnectionError: Transport not connected",
  });
  expect(multi.directory.getSnapshot().error).toBe(
    "Build: DaemonConnectionError: Transport not connected",
  );
  status.set(DROPPED);
  hosts.set([...hosts.getSnapshot()]);
  const directory = multi.directory.getSnapshot();
  expect(directory.error).toBeNull();
  expect(multi.agents.getSnapshot().error).toBeNull();
  expect(directory.workspaces.map((w) => w.id)).toEqual(["w1", "w2"]);
  expect([...(directory.offline ?? [])]).toEqual(["w2"]);
  expect(multi.agents.getSnapshot().groups.map((g) => g.key)).toEqual([
    "w2",
    "w1",
  ]);
});

it("fails actions on an offline host fast and skips it in refreshes and history", async () => {
  const status = connection(DROPPED);
  const { multi, calls } = setup({ status });
  const w2 = multi.directory.getSnapshot().workspaces[1];
  if (!w2) throw Error("missing workspace");
  await expect(
    multi.management.archiveWorkspace(w2, { force: false }),
  ).rejects.toThrow("Build is offline");
  await expect(multi.clearAttention("a2")).rejects.toThrow("Build is offline");
  multi.focus("w2");
  await expect(multi.management.directories("app")).rejects.toThrow(
    "Build is offline",
  );
  await multi.refresh();
  await multi.refreshProviders();
  expect(calls).toEqual(["home.refresh()", "home.refreshProviders()"]);
  const page = await multi.history?.list("");
  expect(page?.hostErrors).toEqual([]);
  expect(page?.entries.map((entry) => entry.agent.id)).toEqual(["h-home"]);
  multi.timelines.acquire(agent("a2"));
  expect(calls).toContain("build.openTimeline(a2)");
});

it("labels the window with the startup host, the other hosts and how many are offline", () => {
  const hosts = [
    {
      id: "home",
      label: "local",
      live: { connection: { label: "local (127.0.0.1:6767)" } },
    },
  ];
  expect(
    windowLabel(hosts, [
      {
        id: "home",
        label: "local",
        health: { kind: "connected" },
        version: "1",
      },
      {
        id: "b",
        label: "Build",
        health: {
          kind: "offline",
          since: 0,
          lastError: null,
          nextRetryAt: null,
        },
        version: null,
      },
      { id: "c", label: "GPU", health: { kind: "connected" }, version: "1" },
    ]),
  ).toBe("local (127.0.0.1:6767) +2 hosts · 1 offline");
});

function usageOf(snapshot: UsageSnapshot): UsageStore {
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refresh: async () => {},
    close() {},
  };
}
function schedulesNamed(name: string): SchedulePort {
  const none = async () => {
    throw Error("Unexpected");
  };
  return {
    list: async () => [
      {
        id: name,
        name,
        status: "active",
        createdAt: "2026-11-01T00:00:00Z",
        updatedAt: "2026-11-01T00:00:00Z",
        cadence: { type: "every", everyMs: 60_000 },
        target: { type: "new-agent", config: { provider: "codex", cwd: "/" } },
        prompt: name,
        nextRunAt: null,
        lastRunAt: null,
        pausedAt: null,
        expiresAt: null,
        maxRuns: null,
      },
    ],
    inspect: none,
    logs: none,
    pause: none,
    resume: none,
    runOnce: none,
    remove: none,
    create: none,
    update: none,
  };
}

it("follows the startup host's current connection for status, usage and schedules", async () => {
  const calls: string[] = [];
  const directory = { projects: [], workspaces: [], terminals: [] };
  const oldStatus = connection({ status: "disconnected", reason: "auth" });
  const old = host("home", {
    agents: [],
    directory,
    calls,
    status: oldStatus,
    usage: usageOf({ kind: "loading" }),
    schedules: schedulesNamed("old"),
  });
  const emitter = createEmitter();
  let live = [old];
  const hosts = {
    subscribe: emitter.subscribe,
    getSnapshot: () => live,
    health: expected(["home"]),
  };
  const multi = createMultiHost(hosts);
  const { status, usage } = multi.startup;
  expect(multi.schedules.hosts()[0]?.unavailable()).toBe(
    "local is offline, reconnecting…",
  );
  let changes = 0;
  status.subscribe(() => changes++);
  usage?.subscribe(() => {});
  expect(status.getSnapshot().status).toBe("disconnected");
  const ready: UsageSnapshot = { kind: "ready", reports: [] };
  live = [
    host("home", {
      agents: [],
      directory,
      calls,
      usage: usageOf(ready),
      schedules: schedulesNamed("new"),
    }),
  ];
  emitter.notify();
  expect(changes).toBeGreaterThan(0);
  expect(status.getSnapshot().status).toBe("connected");
  expect(usage?.getSnapshot()).toBe(ready);
  const [home] = multi.schedules.hosts();
  expect(home?.unavailable()).toBeNull();
  expect((await home?.port.list())?.map((schedule) => schedule.id)).toEqual([
    "new",
  ]);
});

it("sends project actions to an online host and fails fast when every owner is offline", async () => {
  const localStatus = connection(DROPPED);
  const { multi, calls } = setup({ status: connection(DROPPED), localStatus });
  const project = multi.directory.getSnapshot().projects[0];
  const [w1, w2] = multi.directory.getSnapshot().workspaces;
  if (!project || !w1 || !w2) throw Error("missing project");
  await expect(multi.management.baseBranches(project)).rejects.toThrow(
    "local is offline",
  );
  await expect(
    multi.management.removeProject(project, [w1, w2], new Set()),
  ).rejects.toThrow("local is offline");
  expect(calls).toEqual([]);
  localStatus.set({ status: "connected" });
  expect(
    await multi.management.removeProject(project, [w1, w2], new Set()),
  ).toEqual({
    kind: "stopped",
    reason: "Removed on local; Build is offline, its workspaces stay",
    leftBehind: [],
  });
  expect(calls).toEqual(["home.removeProject(p1, w1)"]);
  localStatus.set(DROPPED);
  const offlineProject = project;
  await expect(
    multi.management.createWorkspace(
      offlineProject,
      {
        provider: "codex",
        model: "best",
        modeId: "ask",
        cwd: "/src",
        title: "Agent",
        prompt: "hi",
      },
      { kind: "local" },
    ),
  ).rejects.toThrow("local is offline");
});

it("sends a project shared by several hosts to an online one", async () => {
  const { multi } = setup({ localStatus: connection(DROPPED) });
  const project = multi.directory.getSnapshot().projects[0];
  if (!project) throw Error("missing project");
  await expect(multi.management.baseBranches(project)).rejects.toThrow(
    "Unexpected",
  );
});

it("sends each workspace's read state to its host, one request per host", async () => {
  const { multi, calls } = setup();
  multi.directory.getSnapshot();
  await multi.workspaceRead.markRead(["w2", "w1"]);
  await multi.workspaceRead.markUnread("w1");
  expect(calls).toEqual([
    "home.markRead(w1)",
    "build.markRead(w2)",
    "home.markUnread(w1)",
  ]);
});

it("offers mark-unread only for workspaces whose host supports it", async () => {
  const { multi } = setup();
  multi.directory.getSnapshot();
  expect(multi.workspaceRead.canMarkUnread("w1")).toBe(true);
  expect(multi.workspaceRead.canMarkUnread("w2")).toBe(false);
  await expect(multi.workspaceRead.markUnread("w2")).rejects.toThrow(
    "Build needs a newer daemon (workspaceMarkUnread)",
  );
});

it("marks the online hosts' workspaces read and reports the offline one", async () => {
  const { multi, calls } = setup({ status: connection(DROPPED) });
  multi.directory.getSnapshot();
  await expect(multi.workspaceRead.markRead(["w1", "w2"])).rejects.toThrow(
    "Build is offline",
  );
  expect(calls).toEqual(["home.markRead(w1)"]);
  await expect(multi.workspaceRead.markUnread("w2")).rejects.toThrow(
    "Build is offline",
  );
});

it("pins a workspace through its host, only where the host supports it, failing fast offline", async () => {
  const { multi, calls } = setup();
  multi.directory.getSnapshot();
  expect(multi.workspacePins.canPin("w1")).toBe(true);
  expect(multi.workspacePins.canPin("w2")).toBe(false);
  await multi.workspacePins.setPinned("w1", true);
  await multi.workspacePins.setPinned("w1", false);
  expect(calls).toEqual([
    "home.setPinned(w1, true)",
    "home.setPinned(w1, false)",
  ]);
  await expect(multi.workspacePins.setPinned("w2", true)).rejects.toThrow(
    "Build needs a newer daemon (workspacePinning)",
  );
  const offline = setup({ localStatus: connection(DROPPED) });
  offline.multi.directory.getSnapshot();
  await expect(
    offline.multi.workspacePins.setPinned("w1", true),
  ).rejects.toThrow("local is offline");
  expect(offline.calls).not.toContain("home.setPinned(w1, true)");
});

it("reads each workspace's labels from its host and assigns through it, failing fast offline", async () => {
  const assigned: string[] = [];
  const labels: LabelCatalog = {
    getSnapshot: () => ({
      kind: "ready",
      labels: [{ name: "Bug", color: "red" }],
      error: null,
    }),
    subscribe: () => () => {},
    load: async () => {},
    async setAssignment(input) {
      assigned.push(`${input.workspaceId}:${input.label.name}`);
      return [input.label.name];
    },
    async update(input) {
      assigned.push(`update ${input.name}`);
      return { name: input.newName ?? input.name, color: "red" };
    },
    async inspectDelete(name) {
      assigned.push(`inspect ${name}`);
      return 1;
    },
    async delete(name) {
      assigned.push(`delete ${name}`);
      return 1;
    },
    close: async () => {},
  };
  const status = connection({ status: "connected" });
  const { multi } = setup({ status, labels });
  multi.directory.getSnapshot();
  const view = multi.labels.getSnapshot();
  expect(view.host("w1")).toEqual({ kind: "unsupported" });
  expect(view.host("w2")).toEqual(labels.getSnapshot());
  expect(view.merged(null)).toEqual([{ name: "Bug", color: "red" }]);
  expect(view.authoritative).toBe(true);
  const bug = { name: "Bug", color: "red" } as const;
  await multi.labels.setAssignment({
    workspaceId: "w2",
    label: bug,
    assigned: true,
  });
  expect(assigned).toEqual(["w2:Bug"]);
  expect(view.catalogs).toEqual([
    {
      hostId: "build",
      label: "Build",
      online: true,
      labels: [{ name: "Bug", color: "red" }],
    },
  ]);
  await multi.labels.update("build", { name: "Bug", newName: "bug" });
  expect(await multi.labels.inspectDelete("build", "Bug")).toBe(1);
  await multi.labels.delete("build", "Bug");
  expect(assigned.slice(1)).toEqual([
    "update Bug",
    "inspect Bug",
    "delete Bug",
  ]);
  await expect(multi.labels.delete("home", "Bug")).rejects.toThrow(
    "Update the Paseo daemon on local",
  );
  await expect(
    multi.labels.setAssignment({
      workspaceId: "w1",
      label: bug,
      assigned: true,
    }),
  ).rejects.toThrow("Update the Paseo daemon on local");
  status.set(DROPPED);
  const offline = multi.labels.getSnapshot();
  expect(offline.host("w2")).toEqual(labels.getSnapshot());
  expect(offline.merged(null)).toEqual([{ name: "Bug", color: "red" }]);
  expect(offline.authoritative).toBe(false);
  await expect(
    multi.labels.setAssignment({
      workspaceId: "w2",
      label: bug,
      assigned: false,
    }),
  ).rejects.toThrow("Build is offline");
  expect(offline.catalogs[0]?.online).toBe(false);
  await expect(
    multi.labels.update("build", { name: "Bug", color: "sky" }),
  ).rejects.toThrow("Build is offline");
});

function listed(labels: readonly WorkspaceLabelDefinition[]): LabelCatalog {
  const snapshot: LabelCatalogSnapshot = { kind: "ready", labels, error: null };
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    load: async () => {},
    setAssignment: unexpected,
    update: unexpected,
    inspectDelete: unexpected,
    delete: unexpected,
    close: async () => {},
  };
}

it("keeps the label view non-authoritative until every configured host has listed", () => {
  const calls: string[] = [];
  const directory = { projects: [], workspaces: [], terminals: [] };
  const local = host("home", {
    agents: [],
    directory,
    calls,
    labels: listed([{ name: "Bug", color: "red" }]),
  });
  const build = host("build", {
    agents: [],
    directory,
    calls,
    labels: listed([{ name: "UI", color: "sky" }]),
  });
  const emitter = createEmitter();
  let live = [local];
  const multi = createMultiHost({
    subscribe: emitter.subscribe,
    getSnapshot: () => live,
    health: expected(["home", "build"]),
  });
  expect(multi.labels.getSnapshot().authoritative).toBe(false);
  live = [local, build];
  emitter.notify();
  expect(multi.labels.getSnapshot().authoritative).toBe(true);
});

it("reads file bytes from the agent's host rather than the focused host", async () => {
  const { multi, hosts, calls } = setup();
  const bytes = new Uint8Array([0, 255, 128]);
  for (const host of hosts.getSnapshot()) {
    host.live.session.fileContent = {
      async read(path, options) {
        calls.push(
          `${host.id}.fileContent(${path}, ${options.maxBytes}, ${options.timeoutMs})`,
        );
        return { bytes, mime: "image/png" };
      },
    };
  }
  multi.agents.getSnapshot();
  expect(
    await multi.agentFiles.read("a2", "~/shot.png", {
      maxBytes: 512,
      timeoutMs: 0,
    }),
  ).toEqual({ bytes, mime: "image/png" });
  expect(calls).toEqual(["build.fileContent(~/shot.png, 512, 0)"]);
});

it("takes attachments to the agent's host, refusing at once while it is offline", async () => {
  let status: HostConnectionState = { status: "connected" };
  const { multi, hosts } = setup({
    status: { subscribe: () => () => {}, getSnapshot: () => status },
  });
  const asked: string[] = [];
  for (const host of hosts.getSnapshot())
    host.live.session.attachments = {
      refusal: () => null,
      upload: unexpected,
      async searchForge(cwd, query) {
        asked.push(`${host.id}: ${cwd} ${query}`);
        return [];
      },
    };
  const file = { fileName: "shot.png", size: 1, image: true };
  const port = multi.agentAttachments;
  expect(port.refusal("a2", file)).toBeNull();
  expect(await port.searchForge("a2", "/repo", "login")).toEqual([]);
  expect(asked).toEqual(["build: /repo login"]);
  status = { status: "disconnected" };
  expect(port.refusal("a2", file)).toBe("Build is offline");
  await expect(port.searchForge("a2", "/repo", "login")).rejects.toThrow(
    "Build is offline",
  );
  expect(asked).toHaveLength(1);
});
it("sends queue requests to the agent's host, following it to a replacement session", async () => {
  const old = new FakeAgentQueuePort();
  const { multi, hosts, local, calls } = setup({
    queues: createAgentQueues(old),
  });
  const queue = multi.queues.forAgent("a2");
  expect(multi.queues.forAgent("a2")).toBe(queue);
  expect(queue.supported).toBe(true);
  const stop = queue.subscribe(() => {});
  old.push("a2", { held: false, items: [queueItem("one")] });
  expect(queue.getSnapshot().items.map((item) => item.id)).toEqual(["one"]);
  expect(await queue.enqueue("review")).toEqual({ kind: "done" });
  expect(old.enqueued).toEqual([["a2", "review"]]);

  const replacement = new FakeAgentQueuePort();
  hosts.set([
    local,
    host("build", {
      agents: [agent("a2", { workspaceId: "w2" })],
      directory: { projects: [], workspaces: [], terminals: [] },
      calls,
      queues: createAgentQueues(replacement),
    }),
  ]);
  stop();
  expect(await multi.queues.forAgent("a2").enqueue("again")).toEqual({
    kind: "done",
  });
  expect(replacement.enqueued).toEqual([["a2", "again"]]);
  expect(old.enqueued).toEqual([["a2", "review"]]);
});
it("passes on that an agent's host cannot queue messages", () => {
  const { multi } = setup({ queues: createAgentQueues(null) });
  expect(multi.queues.forAgent("a2").supported).toBe(false);
});
it("fails every queue request on an offline host without asking it, still showing the queue", async () => {
  const port = new FakeAgentQueuePort();
  let status: HostConnectionState = { status: "connected" };
  const { multi } = setup({
    queues: createAgentQueues(port),
    status: { subscribe: () => () => {}, getSnapshot: () => status },
  });
  const queue = multi.queues.forAgent("a2");
  queue.subscribe(() => {});
  port.push("a2", { held: true, items: [queueItem("one")] });
  status = { status: "disconnected" };
  const offline = { kind: "failed", message: "Build is offline" };
  expect(await queue.enqueue("review")).toEqual(offline);
  expect(await queue.sendNow("one", "steer")).toEqual(offline);
  expect(await queue.resume()).toEqual(offline);
  expect(await queue.remove("one")).toEqual(offline);
  expect(await queue.take("one")).toEqual(offline);
  expect(await queue.clear()).toEqual(offline);
  expect([port.enqueued, port.promoted, port.withdrawn]).toEqual([[], [], []]);
  expect(queue.getSnapshot()).toMatchObject({
    paused: true,
    items: [{ id: "one" }],
  });
});
it("sends an unconfirmed message again only once its host is back", async () => {
  const port = new FakeAgentQueuePort();
  let status: HostConnectionState = { status: "connected" };
  const { multi } = setup({
    queues: createAgentQueues(port),
    status: { subscribe: () => () => {}, getSnapshot: () => status },
  });
  const queue = multi.queues.forAgent("a2");
  port.error = new UnansweredError("lost");
  await queue.enqueue("review");
  port.error = null;
  status = { status: "disconnected" };
  expect(await queue.unconfirmed("review")?.retry()).toEqual({
    kind: "failed",
    message: "Build is offline",
  });
  expect(port.enqueued).toHaveLength(1);
  status = { status: "connected" };
  expect(await queue.unconfirmed("review")?.retry()).toEqual({ kind: "done" });
  expect(port.enqueued).toHaveLength(2);
});
it("gives an agent no host lists one empty queue that says so", async () => {
  const { multi } = setup();
  const queue = multi.queues.forAgent("missing");
  expect(multi.queues.forAgent("other")).toBe(queue);
  expect(queue.getSnapshot().items).toEqual([]);
  expect(await queue.enqueue("review")).toEqual({
    kind: "failed",
    message: "That item's host is not connected",
  });
});
it("sends agent operations to the owning host, an imported agent included", async () => {
  const build = new FakeAgentTools();
  const { multi } = setup({ agentTools: build.port });
  const { label, port } = multi.agentTools.forWorkspace("w2");
  expect(label).toBe("Build");
  const session = {
    providerId: "codex",
    providerLabel: "Codex",
    providerHandleId: "h",
    cwd: "/src/w2",
    title: null,
    firstPromptPreview: null,
    lastPromptPreview: null,
    lastActivityAt: "2026-11-01T00:00:00Z",
  };
  const imported = await port.sessions?.import(session, "w2");
  await multi.agentTools.forAgent(imported?.id ?? "").port.reload("imported");
  expect(build.calls).toEqual([
    ["import", "h", "w2"],
    ["reload", "imported"],
  ]);
});
it("refuses agent operations on an offline host at once", () => {
  const { multi } = setup({ status: fixed({ status: "disconnected" }) });
  expect(() => multi.agentTools.forAgent("a2")).toThrow("Build is offline");
});

function runtimePorts() {
  const seen: string[] = [];
  const workspaceScripts: WorkspaceScriptPort = {
    async list(id) {
      seen.push(`list ${id}`);
      return [];
    },
    start: unexpected,
    stop: unexpected,
    observe(id) {
      seen.push(`observe ${id}`);
      return () => {};
    },
  };
  const workspaceSetup: WorkspaceSetupPort = {
    observe(id) {
      seen.push(`setup ${id}`);
      return () => {};
    },
    async runBlocked(id) {
      seen.push(`run ${id}`);
    },
  };
  return { seen, workspaceScripts, workspaceSetup };
}
const ignored = { scripts() {}, stale() {} };

it("sends workspace scripts and setup to the workspace's host", async () => {
  const { seen, ...ports } = runtimePorts();
  const { multi } = setup(ports);
  await multi.workspaceScripts.list("w2");
  multi.workspaceScripts.observe("w2", ignored);
  multi.workspaceSetup.observe("w2", { update() {}, error() {} });
  await multi.workspaceSetup.runBlocked("w2");
  expect(seen).toEqual(["list w2", "observe w2", "setup w2", "run w2"]);
  await expect(multi.workspaceScripts.list("w1")).rejects.toThrow(
    "Update the Paseo daemon on local to use workspace scripts",
  );
  expect(multi.workspaceSetup.supported("w1")).toBe(false);
});

it("fails workspace scripts and setup at once while their host is offline", async () => {
  const { seen, ...ports } = runtimePorts();
  const { multi } = setup({ ...ports, status: connection(DROPPED) });
  await expect(multi.workspaceScripts.list("w2")).rejects.toThrow(
    "Build is offline",
  );
  multi.workspaceScripts.observe("w2", ignored);
  const errors: string[] = [];
  multi.workspaceSetup.observe("w2", {
    update() {},
    error: (error) => errors.push(error.message),
  });
  await expect(multi.workspaceSetup.runBlocked("w2")).rejects.toThrow(
    "Build is offline",
  );
  expect(errors.join()).toContain("Build is offline");
  expect(seen).toEqual([]);
});

it("offers each host's own workspaces when editing its schedules", () => {
  const { multi } = setup();
  expect(
    multi.schedules
      .hosts()
      .map((entry) => entry.newAgents?.().workspaces.map(({ key }) => key)),
  ).toEqual([["w1"], ["w2"]]);
});

it("asks each owner what its workspaces would lose, leaving out an offline host", async () => {
  const status = connection({ status: "connected" });
  const { multi, calls } = setup({ status });
  const [w1, w2] = multi.directory.getSnapshot().workspaces;
  if (!w1 || !w2) throw Error("missing workspaces");
  const both = await multi.management.inspectArchive([w1, w2]);
  expect(calls).toEqual([
    "home.inspectArchive(w1)",
    "build.inspectArchive(w2)",
  ]);
  expect(
    both.warned.map(({ workspace, warnings }) => [
      workspace.id,
      warnings[0]?.message,
    ]),
  ).toEqual([
    ["w1", "home loses w1"],
    ["w2", "build loses w2"],
  ]);
  status.set(DROPPED);
  expect(await multi.management.inspectArchive([w1, w2])).toMatchObject({
    warned: [{ workspace: { id: "w1" } }],
    offline: ["Build"],
  });
  expect(await multi.management.inspectArchive([w2])).toEqual({
    warned: [],
    unchecked: [],
    offline: ["Build"],
  });
});
it("leaves a project's workspaces on a host that was offline when the user was asked", async () => {
  const { multi, calls } = setup();
  const { projects, workspaces } = multi.directory.getSnapshot();
  const [project] = projects;
  if (!project) throw Error("missing project");
  const outcome = await multi.management.removeProject(
    project,
    workspaces,
    new Set(),
    ["Build"],
  );
  expect(calls.filter((call) => call.startsWith("build."))).toEqual([]);
  expect(calls).toContain(`home.removeProject(p1, w1)`);
  expect(outcome).toMatchObject({
    kind: "stopped",
    reason: expect.stringContaining("Build was offline, its workspaces stay"),
  });
});
it("undoes an archive on its host after the row is gone and the host reconnected", async () => {
  const { multi, hosts, local, calls } = setup();
  const w2 = multi.directory.getSnapshot().workspaces[1];
  if (!w2) throw Error("missing workspace");
  await multi.management.archiveWorkspace(w2, { force: false });
  hosts.set([local]);
  await expect(multi.management.undoArchive(w2)).rejects.toThrow(
    "not connected",
  );
  hosts.set([
    local,
    host("build", {
      agents: [],
      directory: { projects: [], workspaces: [], terminals: [] },
      calls,
    }),
  ]);
  await multi.management.undoArchive(w2);
  expect(calls).toEqual([
    "build.archiveWorkspace(w2)",
    "build.undoArchive(w2)",
  ]);
});
