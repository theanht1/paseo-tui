import type {
  PaseoAgent,
  PaseoAgentCreateOptions,
  PaseoApi,
  PaseoProject,
  PaseoTerminal,
  PaseoWorkspaceAgentCreateOptions,
  PaseoWorkspaceCreateOptions,
} from "@getpaseo/client";
import type {
  AgentFeaturesPort,
  ArchiveOutcome,
  CheckoutPort,
  ForkAttachment,
  HostFilesPort,
  ProjectPort,
  WorkspaceArchivePort,
  WorkspaceArchiveWarning,
} from "../../connection/ports.js";
import type { CreateAgentInput } from "../../state/ports.js";
import { newAgentFeatureValues } from "../agent/new-agent-features.js";
import type { EditorTerminal } from "../file-links/editor-terminal.js";
import { defaultBaseBranch } from "./base-branch.js";
import type { WorktreeSpec } from "./workspace-transfer.js";
import type { WorkspaceRow, WorkspaceTab } from "./workspaces.js";
export interface ManagementCapabilities {
  create: boolean;
  thinking?: boolean;
  workspace: boolean;
  terminal: boolean;
  projectless?: boolean;
}
export type WorkspacePlacement =
  | { kind: "local" }
  | { kind: "worktree"; baseBranch: string; branchName: string | null };
export interface BaseBranches {
  branches: readonly string[];
  defaultBranch: string | null;
}
export interface CreatedWorkspace {
  workspace: WorkspaceRow;
  agent: PaseoAgent | null;
}
/** What archiving a set of workspaces together would lose. */
export interface ArchiveInspection {
  /** Only the workspaces that would lose something. */
  warned: readonly {
    workspace: WorkspaceRow;
    warnings: readonly WorkspaceArchiveWarning[];
  }[];
  /** Workspaces on hosts too old to say. */
  unchecked: readonly WorkspaceRow[];
  /** Hosts that are offline, by name; their workspaces were not looked at. */
  offline: readonly string[];
}
/** A workspace folder the host could not delete. */
export interface LeftBehind {
  workspace: WorkspaceRow;
  path: string;
  reason: string;
}
export type RemoveOutcome = (
  | { kind: "removed" }
  /** The project stays, on one host at least; workspaces before `reason` are archived. */
  | { kind: "stopped"; reason: string }
) & { leftBehind: readonly LeftBehind[] };
function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
export interface ManagementApi {
  createWorkspace(
    options: PaseoWorkspaceCreateOptions,
  ): Promise<CreatedWorkspace>;
  createAgent(
    workspaceId: string,
    options: PaseoWorkspaceAgentCreateOptions,
  ): Promise<PaseoAgent>;
  /** `options` names the terminal and runs `command` instead of the shell. */
  createTerminal(
    workspaceId: string,
    options?: EditorTerminal,
  ): Promise<PaseoTerminal>;
  renameWorkspace(id: string, title: string): Promise<void>;
  renameAgent(id: string, title: string): Promise<void>;
  renameTerminal(id: string, title: string): Promise<void>;
  archiveAgent(id: string): Promise<void>;
  archives: WorkspaceArchivePort;
  killTerminal(id: string): Promise<void>;
  /** Branch names of the repository at `cwd` and the daemon-reported base ref. */
  branches(
    cwd: string,
  ): Promise<{ branches: string[]; baseRef: string | null }>;
  projects: ProjectPort;
  checkout: CheckoutPort;
  forkContext: AgentFeaturesPort["forkContext"];
  /** Text files on the host; null when the daemon lacks `fsEntryOps`. */
  files: HostFilesPort | null;
}
function updateRequired(feature: string) {
  return Error(`Update the Paseo daemon to use ${feature}.`);
}
const PANE_PROMPT_FEATURE = "editing the prompt in a pane (fsEntryOps)";
function requireCapability(supported: boolean, feature: string) {
  if (!supported) throw updateRequired(feature);
}
function agentOptions(input: CreateAgentInput): PaseoAgentCreateOptions {
  return {
    cwd: input.cwd,
    config: {
      provider: `${input.provider}/${input.model}`,
      ...(input.thinkingOptionId !== undefined
        ? { thinkingOptionId: input.thinkingOptionId }
        : {}),
      ...(input.modeId ? { modeId: input.modeId } : {}),
      ...newAgentFeatureValues(input.provider),
      ...(input.options ? { options: input.options } : {}),
      ...(input.systemPrompt ? { systemPrompt: input.systemPrompt } : {}),
    },
    ...(input.title ? { title: input.title } : {}),
    ...(input.prompt ? { prompt: input.prompt } : {}),
    ...(input.attachments?.length
      ? { attachments: [...input.attachments] }
      : {}),
  };
}
function trimmedTitle(title: string) {
  const value = title.trim();
  if (!value) throw Error("Name can't be empty");
  return value;
}
export function createWorkspaceActions(
  api: ManagementApi,
  capabilities: ManagementCapabilities,
) {
  function checkThinking(input: CreateAgentInput) {
    if (input.thinkingOptionId !== undefined)
      requireCapability(
        capabilities.thinking === true,
        "thinking configuration (agentThinkingUpdate)",
      );
  }
  return {
    async baseBranches(project: PaseoProject): Promise<BaseBranches> {
      const { branches, baseRef } = await api.branches(project.projectRootPath);
      const defaultBranch = defaultBaseBranch(branches, baseRef);
      return {
        branches: defaultBranch
          ? [
              defaultBranch,
              ...branches.filter((name) => name !== defaultBranch),
            ]
          : branches,
        defaultBranch,
      };
    },
    async createWorkspace(
      project: PaseoProject,
      input: CreateAgentInput,
      placement: WorkspacePlacement,
    ) {
      requireCapability(
        capabilities.create,
        "workspace creation (creationLifecycle)",
      );
      requireCapability(
        capabilities.workspace,
        "workspaces (workspaceMultiplicity)",
      );
      checkThinking(input);
      return api.createWorkspace({
        source:
          placement.kind === "worktree"
            ? {
                kind: "worktree",
                projectId: project.projectId,
                cwd: project.projectRootPath,
                action: "branch-off",
                baseBranch: placement.baseBranch,
                ...(placement.branchName
                  ? { branchName: placement.branchName }
                  : {}),
              }
            : {
                kind: "directory",
                path: project.projectRootPath,
                projectId: project.projectId,
              },
        agent: agentOptions(input),
        ...(input.title ? { title: input.title } : {}),
      });
    },
    /** A worktree workspace with no first agent. */
    async createWorktree(
      project: PaseoProject,
      spec: WorktreeSpec,
    ): Promise<WorkspaceRow> {
      requireCapability(
        capabilities.create,
        "workspace creation (creationLifecycle)",
      );
      requireCapability(
        capabilities.workspace,
        "workspaces (workspaceMultiplicity)",
      );
      const { workspace } = await api.createWorkspace({
        source: {
          kind: "worktree",
          projectId: project.projectId,
          cwd: project.projectRootPath,
          ...(spec.kind === "checkout"
            ? { action: "checkout", refName: spec.branch }
            : {
                action: "branch-off",
                baseBranch: spec.base,
                ...(spec.branch ? { branchName: spec.branch } : {}),
              }),
        },
      });
      return workspace;
    },
    /** The git port of the host holding `workspace`. */
    checkout(_workspace: WorkspaceRow): CheckoutPort {
      return api.checkout;
    },
    /** The host holding `workspace`; null with a single daemon. */
    hostId(_workspace: WorkspaceRow): string | null {
      return null;
    },
    async forkChat(agent: PaseoAgent): Promise<ForkAttachment> {
      if (!api.forkContext)
        throw updateRequired("agent transfer (agentForkContext)");
      return api.forkContext(agent.id, null);
    },
    async createAgent(workspace: WorkspaceRow, input: CreateAgentInput) {
      requireCapability(
        capabilities.create,
        "agent creation (creationLifecycle)",
      );
      checkThinking(input);
      const { cwd: _, ...options } = agentOptions(input);
      return api.createAgent(workspace.id, options);
    },
    async createTerminal(workspace: WorkspaceRow) {
      requireCapability(
        capabilities.terminal,
        "workspace terminals (workspaceTerminals)",
      );
      return api.createTerminal(workspace.id);
    },
    async openFile(workspace: WorkspaceRow, editor: EditorTerminal) {
      requireCapability(
        capabilities.terminal,
        "editor terminals (workspaceTerminals)",
      );
      return api.createTerminal(workspace.id, editor);
    },
    /** The text of a file on the workspace's host; null when it does not exist. */
    async readHostFile(_workspace: WorkspaceRow, cwd: string, path: string) {
      if (!api.files) throw updateRequired(PANE_PROMPT_FEATURE);
      return api.files.read(cwd, path);
    },
    async removeHostFile(_workspace: WorkspaceRow, cwd: string, path: string) {
      if (!api.files) throw updateRequired(PANE_PROMPT_FEATURE);
      await api.files.remove(cwd, path);
    },
    async renameWorkspace(workspace: WorkspaceRow, title: string) {
      requireCapability(
        capabilities.workspace,
        "workspace titles (workspaceMultiplicity)",
      );
      await api.renameWorkspace(workspace.id, trimmedTitle(title));
    },
    async renameTab(tab: WorkspaceTab, title: string) {
      const name = trimmedTitle(title);
      if (tab.kind === "agent") await api.renameAgent(tab.agent.id, name);
      else if (tab.kind === "subagent")
        throw Error("Subagent tabs are named after their subagent");
      else {
        requireCapability(
          capabilities.terminal,
          "terminal renaming (workspaceTerminals)",
        );
        await api.renameTerminal(tab.terminal.id, name);
      }
    },
    async closeTab(tab: WorkspaceTab) {
      if (tab.kind === "agent") await api.archiveAgent(tab.agent.id);
      else if (tab.kind === "subagent") return;
      else {
        requireCapability(
          capabilities.terminal,
          "terminal closing (workspaceTerminals)",
        );
        await api.killTerminal(tab.terminal.id);
      }
    },
    directories: (query: string) => api.projects.directories(query),
    async addProject(cwd: string) {
      const add = api.projects.add;
      if (!add) throw updateRequired("adding projects (projectAdd)");
      const path = cwd.trim();
      if (!path) throw Error("Choose a directory");
      return add(path);
    },
    /**
     * Archives each of the project's workspaces first, as Archive workspace does: the
     * daemon deletes a workspace's Paseo worktree on that archive, but removing the
     * project alone leaves worktrees on disk. The main checkout is never deleted.
     * `confirmed` are the workspaces whose losses the user accepted.
     */
    async removeProject(
      project: PaseoProject,
      workspaces: readonly WorkspaceRow[],
      confirmed: ReadonlySet<string>,
      /** Labels of hosts to leave alone: they were offline when the user was asked. */
      _skippedHosts?: readonly string[],
    ): Promise<RemoveOutcome> {
      const remove = api.projects.remove;
      if (!remove) throw updateRequired("removing projects (projectRemove)");
      requireCapability(
        capabilities.workspace,
        "workspace archiving (workspaceMultiplicity)",
      );
      const leftBehind: LeftBehind[] = [];
      for (const workspace of workspaces) {
        const name = workspace.title || workspace.name;
        try {
          const outcome = await api.archives.archive(workspace.id, {
            force: confirmed.has(workspace.id),
          });
          if (outcome.kind === "blocked")
            throw Error(
              `${name} changed and was not archived; remove the project again to see what would be lost`,
            );
          if (outcome.kind === "canceled")
            throw Error(`Archiving ${name} was undone; the project stays`);
          if (outcome.leftBehind)
            leftBehind.push({ workspace, ...outcome.leftBehind });
        } catch (error) {
          return { kind: "stopped", reason: errorMessage(error), leftBehind };
        }
      }
      try {
        await remove(project.projectId);
      } catch (error) {
        return { kind: "stopped", reason: errorMessage(error), leftBehind };
      }
      return { kind: "removed", leftBehind };
    },
    /** Judges the workspaces together: a shared worktree goes only with its last one. */
    async inspectArchive(
      workspaces: readonly WorkspaceRow[],
    ): Promise<ArchiveInspection> {
      const inspect = api.archives.inspect;
      if (!workspaces.length) return { warned: [], unchecked: [], offline: [] };
      if (!inspect) return { warned: [], unchecked: workspaces, offline: [] };
      const found = await inspect(workspaces.map(({ id }) => id));
      return {
        warned: workspaces.flatMap((workspace) => {
          const warnings = found.get(workspace.id) ?? [];
          return warnings.length ? [{ workspace, warnings }] : [];
        }),
        unchecked: [],
        offline: [],
      };
    },
    /** `force` accepts what the archive loses: uncommitted files are deleted for good. */
    async archiveWorkspace(
      workspace: WorkspaceRow,
      options: { force: boolean },
    ): Promise<ArchiveOutcome> {
      requireCapability(
        capabilities.workspace,
        "workspace archiving (workspaceMultiplicity)",
      );
      return api.archives.archive(workspace.id, options);
    },
    canUndoArchive(_workspace: WorkspaceRow): boolean {
      return api.archives.undo !== null;
    },
    async undoArchive(workspace: WorkspaceRow) {
      if (!api.archives.undo)
        throw updateRequired("undoing an archive (workspaceArchiveUndo)");
      await api.archives.undo(workspace.id);
    },
    supportsNoProject: () => capabilities.projectless === true,
    /** A workspace in a folder the host makes for it, outside any project. */
    async createProjectlessWorkspace(input: CreateAgentInput) {
      requireCapability(
        capabilities.projectless === true,
        "workspaces with no project (projectlessWorkspaces)",
      );
      requireCapability(
        capabilities.create,
        "workspace creation (creationLifecycle)",
      );
      checkThinking(input);
      return api.createWorkspace({
        source: { kind: "managed_directory" },
        agent: agentOptions(input),
        ...(input.title ? { title: input.title } : {}),
      });
    },
  };
}
export type WorkspaceActions = ReturnType<typeof createWorkspaceActions>;
export function managementApi(
  api: Pick<PaseoApi, "workspaces" | "terminals" | "agents">,
  daemon: Pick<
    ManagementApi,
    | "renameAgent"
    | "renameTerminal"
    | "branches"
    | "projects"
    | "checkout"
    | "forkContext"
    | "files"
    | "archives"
  >,
): ManagementApi {
  return {
    async createWorkspace(options) {
      let agent: PaseoAgent | null = null;
      const handle = await api.workspaces.create({
        ...options,
        onEvent(snapshot) {
          if (snapshot.agent) agent = snapshot.agent;
        },
      });
      const workspace = handle.current();
      if (!workspace) throw Error("Workspace created without a snapshot");
      return { workspace, agent };
    },
    async createAgent(id, options) {
      const handle = await api.workspaces.ref(id).agents.create(options);
      const agent = handle.current();
      if (!agent) throw Error("Agent created without a snapshot");
      return agent;
    },
    async createTerminal(workspaceId, options) {
      const handle = await api.terminals.create({ workspaceId, ...options });
      const terminal = handle.current();
      if (!terminal) throw Error("Terminal created without a snapshot");
      return terminal;
    },
    async renameWorkspace(id, title) {
      await api.workspaces.ref(id).setTitle(title);
    },
    async archiveAgent(id) {
      await api.agents.ref(id).archive();
    },
    async killTerminal(id) {
      await api.terminals.ref(id).kill();
    },
    ...daemon,
  };
}
