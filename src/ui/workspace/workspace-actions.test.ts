import { expect, it } from "vitest";
import type { ProjectPort } from "../../connection/ports.js";
import { agent, NO_TRANSFER_API } from "../../test/fixtures.js";
import {
  createWorkspaceActions,
  type ManagementApi,
} from "./workspace-actions.js";

const project = {
  projectId: "p",
  projectDisplayName: "Project",
  projectRootPath: "/repo",
  projectKind: "git" as const,
};
const workspace = {
  id: "w",
  projectId: "p",
  projectRootPath: "/repo",
  activityAt: null,
  statusEnteredAt: null,
  workspaceDirectory: "/tree",
  name: "Worktree",
};
const NO_PROJECTS: ProjectPort = {
  add: null,
  remove: null,
  directories: async () => [],
};
const input = {
  provider: "codex",
  model: "best",
  modeId: "ask",
  title: "Agent",
  prompt: "hello",
  cwd: "/repo",
};
it("creates a project worktree with the requested initial agent and creates tabs in the exact workspace", async () => {
  const calls: unknown[] = [];
  const api: ManagementApi = {
    ...NO_TRANSFER_API,
    createWorkspace: async (options) => {
      calls.push(options);
      return { workspace, agent: agent("a", { workspaceId: "w" }) };
    },
    createAgent: async (id, options) => {
      calls.push({ id, options });
      return agent("b", { workspaceId: id });
    },
    createTerminal: async (workspaceId) => ({
      id: "t",
      name: "Shell",
      cwd: "/tree",
      workspaceId,
    }),
    renameWorkspace: async (id, title) => {
      calls.push({ id, title });
    },
    archiveAgent: async () => {},
    killTerminal: async () => {},
    renameAgent: async () => {},
    renameTerminal: async () => {},
    branches: async () => ({ branches: [], baseRef: null }),
    projects: NO_PROJECTS,
  };
  const actions = createWorkspaceActions(api, {
    create: true,
    thinking: true,
    workspace: true,
    terminal: true,
  });
  await actions.createWorkspace(
    project,
    { ...input, thinkingOptionId: "high" },
    { kind: "worktree", baseBranch: "master", branchName: null },
  );
  expect(calls[0]).toMatchObject({
    source: {
      kind: "worktree",
      projectId: "p",
      cwd: "/repo",
      action: "branch-off",
      baseBranch: "master",
    },
    agent: {
      config: {
        provider: "codex/best",
        modeId: "ask",
        thinkingOptionId: "high",
      },
      prompt: "hello",
      title: "Agent",
    },
  });
  expect(calls[0]).not.toHaveProperty("source.branchName");
  expect(calls[0]).not.toHaveProperty("agent.config.featureValues");
  await actions.createWorkspace(project, input, {
    kind: "worktree",
    baseBranch: "main",
    branchName: "feature/x",
  });
  expect(calls.pop()).toMatchObject({
    source: { baseBranch: "main", branchName: "feature/x" },
  });
  await actions.createWorkspace(project, input, { kind: "local" });
  expect(calls.pop()).toMatchObject({
    source: { kind: "directory", path: "/repo", projectId: "p" },
  });
  await actions.createAgent(workspace, { ...input, thinkingOptionId: "high" });
  expect(calls[1]).toMatchObject({
    id: "w",
    options: {
      config: {
        provider: "codex/best",
        modeId: "ask",
        thinkingOptionId: "high",
      },
    },
  });
  await actions.createAgent(workspace, { ...input, provider: "claude" });
  expect(calls.pop()).toMatchObject({
    options: {
      config: {
        provider: "claude/best",
        featureValues: { fast_mode: false, ultracode: false },
      },
    },
  });
  const profile = { options: { fast_mode: true }, systemPrompt: "Plan first." };
  await actions.createAgent(workspace, { ...input, ...profile });
  expect(calls.pop()).toMatchObject({ options: { config: profile } });
  await actions.renameWorkspace(workspace, " New name ");
  expect(calls[2]).toEqual({ id: "w", title: "New name" });
  expect((await actions.createTerminal(workspace)).workspaceId).toBe("w");
});
it("blocks unsupported operations before RPC and rejects blank names", async () => {
  let calls = 0;
  const api: ManagementApi = {
    ...NO_TRANSFER_API,
    createWorkspace: async () => {
      calls++;
      return { workspace, agent: null };
    },
    createAgent: async () => agent("a"),
    createTerminal: async () => {
      calls++;
      return { id: "t", name: "s", cwd: "/tree", workspaceId: "w" };
    },
    renameWorkspace: async () => {
      calls++;
    },
    archiveAgent: async () => {},
    killTerminal: async () => {},
    renameAgent: async () => {},
    renameTerminal: async () => {
      calls++;
    },
    branches: async () => ({ branches: [], baseRef: null }),
    projects: NO_PROJECTS,
  };
  const actions = createWorkspaceActions(api, {
    create: false,
    workspace: false,
    terminal: false,
  });
  await expect(
    actions.createWorkspace(project, input, { kind: "local" }),
  ).rejects.toThrow(/Update/);
  await expect(actions.createTerminal(workspace)).rejects.toThrow(/Update/);
  await expect(actions.renameWorkspace(workspace, "name")).rejects.toThrow(
    /Update/,
  );
  await expect(
    actions.renameTab(
      {
        kind: "terminal",
        key: "terminal:t",
        terminal: { id: "t", name: "s", cwd: "/tree", workspaceId: "w" },
      },
      "new",
    ),
  ).rejects.toThrow(/Update/);
  await expect(
    createWorkspaceActions(api, {
      create: true,
      workspace: true,
      terminal: true,
    }).renameWorkspace(workspace, " "),
  ).rejects.toThrow(/empty/);
  expect(calls).toBe(0);
});

it("archives agent tabs and kills terminal tabs, gating terminals before RPC", async () => {
  const calls: string[] = [];
  const api: ManagementApi = {
    ...NO_TRANSFER_API,
    branches: async () => ({ branches: [], baseRef: null }),
    projects: NO_PROJECTS,
    createWorkspace: async () => {
      throw Error("Unexpected");
    },
    createAgent: async () => agent("a"),
    createTerminal: async () => {
      throw Error("Unexpected");
    },
    renameWorkspace: async () => {},
    renameAgent: async () => {},
    renameTerminal: async () => {},
    archiveAgent: async (id) => {
      calls.push(`archive:${id}`);
    },
    killTerminal: async (id) => {
      calls.push(`kill:${id}`);
    },
  };
  const actions = createWorkspaceActions(api, {
    create: true,
    workspace: true,
    terminal: true,
  });
  const terminal = {
    kind: "terminal" as const,
    key: "terminal:t",
    terminal: { id: "t", workspaceId: "w", cwd: "/repo", name: "Shell" },
  };
  await actions.closeTab({ kind: "agent", key: "agent:a", agent: agent("a") });
  await actions.closeTab(terminal);
  expect(calls).toEqual(["archive:a", "kill:t"]);
  const unsupported = createWorkspaceActions(api, {
    create: true,
    workspace: true,
    terminal: false,
  });
  await expect(unsupported.closeTab(terminal)).rejects.toThrow(/Update/);
  expect(calls).toEqual(["archive:a", "kill:t"]);
});

it("archives the exact workspace and blocks unsupported workspace archive before RPC", async () => {
  const calls: string[] = [];
  const api: ManagementApi = {
    ...NO_TRANSFER_API,
    branches: async () => ({ branches: [], baseRef: null }),
    projects: NO_PROJECTS,
    createWorkspace: async () => {
      throw Error("Unexpected");
    },
    createAgent: async () => agent("a"),
    createTerminal: async () => {
      throw Error("Unexpected");
    },
    renameWorkspace: async () => {},
    renameAgent: async () => {},
    renameTerminal: async () => {},
    archiveAgent: async () => {},
    killTerminal: async () => {},
    archives: {
      ...NO_TRANSFER_API.archives,
      archive: async (id, { force }) => {
        calls.push(force ? `${id} force` : id);
        return { kind: "archived", leftBehind: null };
      },
    },
  };
  await createWorkspaceActions(api, {
    create: true,
    workspace: true,
    terminal: true,
  }).archiveWorkspace(workspace, { force: false });
  await expect(
    createWorkspaceActions(api, {
      create: true,
      workspace: false,
      terminal: true,
    }).archiveWorkspace(workspace, { force: false }),
  ).rejects.toThrow(/Update/);
  expect(calls).toEqual(["w"]);
});

it("lists base branches for the project root with the default first", async () => {
  const roots: string[] = [];
  const api: ManagementApi = {
    ...NO_TRANSFER_API,
    createWorkspace: async () => ({ workspace, agent: null }),
    createAgent: async () => agent("a"),
    createTerminal: async () => ({
      id: "t",
      name: "s",
      cwd: "/tree",
      workspaceId: "w",
    }),
    renameWorkspace: async () => {},
    archiveAgent: async () => {},
    killTerminal: async () => {},
    renameAgent: async () => {},
    renameTerminal: async () => {},
    branches: async (cwd) => {
      roots.push(cwd);
      return { branches: ["dev", "master", "feature"], baseRef: null };
    },
    projects: NO_PROJECTS,
  };
  const actions = createWorkspaceActions(api, {
    create: true,
    workspace: true,
    terminal: true,
  });
  expect(await actions.baseBranches(project)).toEqual({
    branches: ["master", "dev", "feature"],
    defaultBranch: "master",
  });
  expect(roots).toEqual(["/repo"]);
});

it("opens a file by creating a named terminal in the workspace that runs the editor", async () => {
  const created: unknown[] = [];
  const api: ManagementApi = {
    ...NO_TRANSFER_API,
    createWorkspace: async () => ({ workspace, agent: null }),
    createAgent: async () => agent("a"),
    createTerminal: async (workspaceId, options) => {
      created.push({ workspaceId, options });
      return { id: "t", name: options?.name ?? "", cwd: "/tree", workspaceId };
    },
    renameWorkspace: async () => {},
    archiveAgent: async () => {},
    killTerminal: async () => {},
    renameAgent: async () => {},
    renameTerminal: async () => {},
    branches: async () => ({ branches: [], baseRef: null }),
    projects: NO_PROJECTS,
  };
  const editor = {
    name: "a.ts",
    command: "vim",
    args: ["+3", "--", "/tree/a.ts"],
  };
  const terminal = await createWorkspaceActions(api, {
    create: true,
    workspace: true,
    terminal: true,
  }).openFile(workspace, editor);
  expect(terminal.name).toBe("a.ts");
  expect(created).toEqual([{ workspaceId: "w", options: editor }]);
  await expect(
    createWorkspaceActions(api, {
      create: true,
      workspace: true,
      terminal: false,
    }).openFile(workspace, editor),
  ).rejects.toThrow(/Update/);
});

it("adds and removes projects through the host, asking for an update when it can't", async () => {
  const calls: unknown[] = [];
  const projects: ProjectPort = {
    add: async (cwd) => {
      calls.push(["add", cwd]);
      return { ...project, projectRootPath: cwd };
    },
    remove: async (id) => {
      calls.push(["remove", id]);
    },
    directories: async (query) => [`/src/${query}`],
  };
  const api = (port: ProjectPort): ManagementApi => ({
    ...NO_TRANSFER_API,
    createWorkspace: async () => {
      throw Error("Unexpected");
    },
    createAgent: async () => {
      throw Error("Unexpected");
    },
    createTerminal: async () => {
      throw Error("Unexpected");
    },
    renameWorkspace: async () => {},
    archives: {
      ...NO_TRANSFER_API.archives,
      archive: async (id, { force }) => {
        calls.push(["archive", id, ...(force ? ["force"] : [])]);
        return {
          kind: "archived",
          leftBehind:
            id === "tree" ? { path: "/trees/tree", reason: "busy" } : null,
        };
      },
    },
    archiveAgent: async () => {},
    killTerminal: async () => {},
    renameAgent: async () => {},
    renameTerminal: async () => {},
    branches: async () => ({ branches: [], baseRef: null }),
    projects: port,
  });
  const capabilities = {
    create: true,
    workspace: true,
    terminal: true,
  };
  const actions = createWorkspaceActions(api(projects), capabilities);
  expect(await actions.directories("app")).toEqual(["/src/app"]);
  expect((await actions.addProject(" /src/app ")).projectRootPath).toBe(
    "/src/app",
  );
  // Each workspace archives first: the daemon deletes Paseo worktrees only on workspace archive.
  const tree = { ...workspace, id: "tree" };
  const removal = await actions.removeProject(
    project,
    [tree, { ...workspace, id: "main", workspaceDirectory: "/repo" }],
    new Set(["tree"]),
  );
  expect(removal).toEqual({
    kind: "removed",
    leftBehind: [{ workspace: tree, path: "/trees/tree", reason: "busy" }],
  });
  expect(calls).toEqual([
    ["add", "/src/app"],
    ["archive", "tree", "force"],
    ["archive", "main"],
    ["remove", "p"],
  ]);
  const old = createWorkspaceActions(api(NO_PROJECTS), capabilities);
  await expect(old.addProject("/src/app")).rejects.toThrow(
    "Update the Paseo daemon to use adding projects (projectAdd).",
  );
  calls.length = 0;
  await expect(
    old.removeProject(project, [workspace], new Set()),
  ).rejects.toThrow(
    "Update the Paseo daemon to use removing projects (projectRemove).",
  );
  expect(calls).toEqual([]);
  await expect(actions.addProject("  ")).rejects.toThrow("Choose a directory");
});
it("gives a new workspace's first agent the fork's chat history", async () => {
  const calls: unknown[] = [];
  const actions = createWorkspaceActions(
    {
      ...NO_TRANSFER_API,
      createWorkspace: async (options) => {
        calls.push(options);
        return { workspace, agent: null };
      },
      createAgent: async () => {
        throw Error("Unexpected");
      },
      createTerminal: async () => {
        throw Error("Unexpected");
      },
      renameWorkspace: async () => {},
      archiveAgent: async () => {},
      killTerminal: async () => {},
      renameAgent: async () => {},
      renameTerminal: async () => {},
      branches: async () => ({ branches: [], baseRef: null }),
      projects: NO_PROJECTS,
    },
    { create: true, workspace: true, terminal: true },
  );
  const history = {
    type: "text" as const,
    mimeType: "text/plain" as const,
    contextKind: "chat_history",
    title: "Chat history",
    text: "earlier",
  };
  await actions.createWorkspace(
    project,
    { ...input, attachments: [history] },
    { kind: "local" },
  );
  expect(calls[0]).toMatchObject({ agent: { attachments: [history] } });
});

function titleRecorder() {
  const calls: unknown[] = [];
  const api: ManagementApi = {
    ...NO_TRANSFER_API,
    createWorkspace: async (options) => {
      calls.push(options);
      return { workspace, agent: null };
    },
    createAgent: async () => agent("b"),
    createTerminal: async () => {
      throw Error("Unexpected");
    },
    renameWorkspace: async () => {},
    archiveAgent: async () => {},
    killTerminal: async () => {},
    renameAgent: async () => {},
    renameTerminal: async () => {},
    branches: async () => ({ branches: [], baseRef: null }),
    projects: NO_PROJECTS,
  };
  const actions = createWorkspaceActions(api, {
    create: true,
    thinking: true,
    workspace: true,
    terminal: true,
  });
  return { calls, actions };
}
it("createWorkspace titles the workspace and its agent", async () => {
  const { calls, actions } = titleRecorder();
  await actions.createWorkspace(
    project,
    { ...input, title: "Fix login" },
    { kind: "local" },
  );
  expect(calls[0]).toMatchObject({
    title: "Fix login",
    agent: { title: "Fix login" },
  });
});
it("createWorkspace without a title lets the daemon name it", async () => {
  const { calls, actions } = titleRecorder();
  await actions.createWorkspace(
    project,
    { ...input, title: null },
    { kind: "local" },
  );
  expect(calls[0]).not.toHaveProperty("title");
  expect(calls[0]).toHaveProperty("agent");
  expect(calls[0]).not.toHaveProperty("agent.title");
});

function filesApi(files: ManagementApi["files"]): ManagementApi {
  return {
    ...NO_TRANSFER_API,
    files,
    createWorkspace: async () => {
      throw Error("Unexpected");
    },
    createAgent: async () => {
      throw Error("Unexpected");
    },
    createTerminal: async () => {
      throw Error("Unexpected");
    },
    renameWorkspace: async () => {},
    archiveAgent: async () => {},
    killTerminal: async () => {},
    renameAgent: async () => {},
    renameTerminal: async () => {},
    branches: async () => ({ branches: [], baseRef: null }),
    projects: NO_PROJECTS,
  };
}
const ALL = {
  create: true,
  thinking: true,
  workspace: true,
  terminal: true,
  projectless: true,
};

it("reads and removes a file on the workspace's host", async () => {
  const removed: string[] = [];
  const actions = createWorkspaceActions(
    filesApi({
      read: async (cwd, path) => `${cwd}/${path} text`,
      remove: async (cwd, path) => {
        removed.push(`${cwd}/${path}`);
      },
    }),
    ALL,
  );
  expect(await actions.readHostFile(workspace, "/tmp", "a.md")).toBe(
    "/tmp/a.md text",
  );
  await actions.removeHostFile(workspace, "/tmp", "a.md");
  expect(removed).toEqual(["/tmp/a.md"]);
});

it("asks for a daemon update when the host has no file access", async () => {
  const actions = createWorkspaceActions(filesApi(null), ALL);
  await expect(actions.readHostFile(workspace, "/tmp", "a.md")).rejects.toThrow(
    "Update the Paseo daemon to use editing the prompt in a pane (fsEntryOps).",
  );
  await expect(
    actions.removeHostFile(workspace, "/tmp", "a.md"),
  ).rejects.toThrow("Update the Paseo daemon");
});

function apiWith(overrides: Partial<ManagementApi>): ManagementApi {
  const unexpected = async (): Promise<never> => {
    throw Error("Unexpected");
  };
  return {
    ...NO_TRANSFER_API,
    createWorkspace: unexpected,
    createAgent: unexpected,
    createTerminal: unexpected,
    renameWorkspace: unexpected,
    renameAgent: unexpected,
    renameTerminal: unexpected,
    archiveAgent: unexpected,
    killTerminal: unexpected,
    branches: unexpected,
    projects: NO_PROJECTS,
    ...overrides,
  };
}
it("keeps the project when one of its archives is blocked or undone", async () => {
  const removed: string[] = [];
  const projects: ProjectPort = {
    ...NO_PROJECTS,
    remove: async (id) => {
      removed.push(id);
    },
  };
  const removal = (archives: ManagementApi["archives"]) =>
    createWorkspaceActions(apiWith({ projects, archives }), ALL).removeProject(
      project,
      [workspace],
      new Set(),
    );
  expect(
    await removal({
      ...NO_TRANSFER_API.archives,
      archive: async () => ({ kind: "blocked", warnings: [] }),
    }),
  ).toEqual({
    kind: "stopped",
    reason:
      "Worktree changed and was not archived; remove the project again to see what would be lost",
    leftBehind: [],
  });
  expect(
    await removal({
      ...NO_TRANSFER_API.archives,
      archive: async () => ({ kind: "canceled" }),
    }),
  ).toEqual({
    kind: "stopped",
    reason: "Archiving Worktree was undone; the project stays",
    leftBehind: [],
  });
  expect(removed).toEqual([]);
});
it("still tells of a folder left behind when a later archive fails", async () => {
  const other = { ...workspace, id: "x" };
  const leftBehind = { path: "/trees/w", reason: "Busy" };
  const removal = createWorkspaceActions(
    apiWith({
      projects: { ...NO_PROJECTS, remove: async () => {} },
      archives: {
        ...NO_TRANSFER_API.archives,
        archive: async (id) => {
          if (id === "x") throw Error("Teardown failed");
          return { kind: "archived", leftBehind };
        },
      },
    }),
    ALL,
  ).removeProject(project, [workspace, other], new Set());
  expect(await removal).toEqual({
    kind: "stopped",
    reason: "Teardown failed",
    leftBehind: [{ workspace, ...leftBehind }],
  });
});
it("inspects the set at once and keeps only what would lose something", async () => {
  const asked: (readonly string[])[] = [];
  const other = { ...workspace, id: "x" };
  const warning = { message: "1 uncommitted file" };
  const inspecting = createWorkspaceActions(
    apiWith({
      archives: {
        ...NO_TRANSFER_API.archives,
        inspect: async (ids) => {
          asked.push(ids);
          return new Map([
            ["w", [warning]],
            ["x", []],
          ]);
        },
      },
    }),
    ALL,
  );
  expect(await inspecting.inspectArchive([workspace, other])).toEqual({
    warned: [{ workspace, warnings: [warning] }],
    unchecked: [],
    offline: [],
  });
  expect(asked).toEqual([["w", "x"]]);
  const old = createWorkspaceActions(apiWith({}), ALL);
  expect(await old.inspectArchive([workspace])).toEqual({
    warned: [],
    unchecked: [workspace],
    offline: [],
  });
});
it("undoes an archive only on a host that can", async () => {
  const undone: string[] = [];
  const able = createWorkspaceActions(
    apiWith({
      archives: {
        ...NO_TRANSFER_API.archives,
        undo: async (id) => {
          undone.push(id);
        },
      },
    }),
    ALL,
  );
  expect(able.canUndoArchive(workspace)).toBe(true);
  await able.undoArchive(workspace);
  expect(undone).toEqual(["w"]);
  const old = createWorkspaceActions(apiWith({}), ALL);
  expect(old.canUndoArchive(workspace)).toBe(false);
  await expect(old.undoArchive(workspace)).rejects.toThrow(
    "Update the Paseo daemon to use undoing an archive (workspaceArchiveUndo).",
  );
});
it("creates a workspace with no project in a folder the host manages", async () => {
  const created: unknown[] = [];
  const api = apiWith({
    createWorkspace: async (options) => {
      created.push(options);
      return { workspace, agent: null };
    },
  });
  await createWorkspaceActions(api, ALL).createProjectlessWorkspace({
    ...input,
    cwd: "",
  });
  expect(created).toMatchObject([
    {
      source: { kind: "managed_directory" },
      title: "Agent",
      agent: { cwd: "", prompt: "hello" },
    },
  ]);
  const old = createWorkspaceActions(api, { ...ALL, projectless: false });
  expect(old.supportsNoProject()).toBe(false);
  await expect(old.createProjectlessWorkspace(input)).rejects.toThrow(
    "Update the Paseo daemon to use workspaces with no project (projectlessWorkspaces).",
  );
});
