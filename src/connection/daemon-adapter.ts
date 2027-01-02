import { posix } from "node:path";
import type {
  CollectionState,
  PaseoAgent,
  PaseoAgentHandle,
  PaseoAgentQueueHandle,
  PaseoAgentQueueItem,
  PaseoProject,
  PaseoWorkspaceScriptsHandle,
  SyncSnapshot,
  SyncStore,
} from "@getpaseo/client";
import type { createHostClient } from "@getpaseo/client/node";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import {
  ForgeSearchItemSchema,
  type ProviderSubagentDescriptorPayload,
  type SessionOutboundMessage,
  UsageReportChangedStatusPayloadSchema,
  type WorkspaceRecoveryState,
} from "@getpaseo/protocol/messages";
import {
  type AgentToolsApi,
  type AgentToolsFeatures,
  createAgentTools,
} from "./agent-tools.js";
import type {
  AgentBackgroundWorkItem,
  AgentFeaturesPort,
  AgentQueuePort,
  AgentToolsPort,
  AttachmentPort,
  BackgroundWorkPort,
  CheckoutPort,
  CompletionPort,
  DirectoryPort,
  DraftCommandConfig,
  FileContentPort,
  HistoryPort,
  HostFilesPort,
  HostInfoPort,
  ProjectPort,
  ProviderCatalogPort,
  ProviderSnapshotEntry,
  ProviderSubagentPort,
  ProviderSubagentTimelinePage,
  ProviderSubagentUpdate,
  SchedulePort,
  TerminalEntry,
  TerminalListPort,
  TerminalStreamPort,
  TimelineCursor,
  UsagePort,
  UsageReportEntry,
  WorkspaceArchivePort,
  WorkspaceLabelCursor,
  WorkspaceLabelDefinition,
  WorkspaceLabelEdit,
  WorkspaceLabelList,
  WorkspaceLabelPort,
  WorkspacePinPort,
  WorkspaceReadPort,
  WorkspaceRecovery,
  WorkspaceScriptPort,
  WorkspaceSetupPort,
  WorkspaceSetupSnapshot,
} from "./ports.js";
import { UnansweredError } from "./ports.js";

type Daemon = Pick<
  ReturnType<typeof createHostClient>,
  | "cancelAgent"
  | "setAgentMode"
  | "setAgentModel"
  | "setAgentFeature"
  | "updateAgent"
  | "clearAgentAttention"
>;
export interface DaemonAdapter {
  cancelAgent(agentId: string): Promise<void>;
  setAgentMode(agentId: string, modeId: string): Promise<string | null>;
  setAgentModel(agentId: string, modelId: string): Promise<void>;
  /** A toggle from the agent's `features`, such as Claude's `fast_mode`. */
  setAgentFeature(
    agentId: string,
    featureId: string,
    value: boolean,
  ): Promise<void>;
  renameAgent(agentId: string, name: string): Promise<void>;
  clearAgentAttention(agentId: string): Promise<void>;
}
export function createDaemonAdapter(daemon: Daemon): DaemonAdapter {
  return {
    cancelAgent: (id) => daemon.cancelAgent(id),
    async setAgentMode(id, modeId) {
      const notice = await daemon.setAgentMode(id, modeId);
      if (notice?.type === "error") throw new Error(notice.message);
      return notice?.message ?? null;
    },
    setAgentModel: (id, modelId) => daemon.setAgentModel(id, modelId),
    setAgentFeature: (id, featureId, value) =>
      daemon.setAgentFeature(id, featureId, value),
    async renameAgent(id, name) {
      const trimmed = name.trim();
      if (!trimmed) throw new Error("Name can't be empty");
      await daemon.updateAgent(id, { name: trimmed });
    },
    clearAgentAttention: (id) => daemon.clearAgentAttention(id),
  };
}

export type AgentFeaturesDaemon = Pick<
  ReturnType<typeof createHostClient>,
  | "searchAgentTimeline"
  | "listAgentTimelinePrompts"
  | "rewindAgent"
  | "buildAgentForkContext"
  | "setAgentThinkingOption"
> & {
  getLastServerInfoMessage(): {
    features?: {
      agentHistorySearch?: boolean;
      agentTimelinePromptIndex?: boolean;
      rewind?: boolean;
      agentForkContext?: boolean;
      agentForkContextCursor?: boolean;
      agentThinkingUpdate?: boolean;
    };
  } | null;
};
/** The daemon returns at most 200 locations per page; five pages bound one search. */
const SEARCH_PAGES = 5;
export function createAgentFeaturesAdapter(
  daemon: AgentFeaturesDaemon,
): AgentFeaturesPort {
  const features = daemon.getLastServerInfoMessage()?.features;
  return {
    search:
      features?.agentHistorySearch === true
        ? async (agentId, query) => {
            const seqs: number[] = [];
            let epoch: string | null = null;
            let cursor: number | null = null;
            for (let page = 0; page < SEARCH_PAGES; page++) {
              const result = await daemon.searchAgentTimeline({
                agentId,
                query,
                ...(cursor === null ? {} : { cursor }),
              });
              if (result.error) throw Error(result.error);
              if (epoch !== null && result.epoch !== epoch)
                throw Error("History changed; search again");
              epoch = result.epoch;
              seqs.push(...result.locations.map((location) => location.seq));
              if (result.nextCursor === null)
                return { epoch, seqs, truncated: false };
              cursor = result.nextCursor;
            }
            return { epoch: epoch ?? "", seqs, truncated: true };
          }
        : null,
    prompts:
      features?.agentTimelinePromptIndex === true
        ? async (agentId) => {
            const result = await daemon.listAgentTimelinePrompts(agentId);
            if (result.error) throw Error(result.error);
            return { epoch: result.epoch, prompts: result.prompts };
          }
        : null,
    rewind:
      features?.rewind === true
        ? async (agentId, messageId, mode) => {
            const result = await daemon.rewindAgent(agentId, messageId, mode);
            if (!result.ok) throw Error(result.error ?? "Rewind failed");
          }
        : null,
    forkContext:
      features?.agentForkContext === true &&
      features.agentForkContextCursor === true
        ? async (agentId, boundary) => {
            const result = await daemon.buildAgentForkContext(
              agentId,
              boundary ? { boundaryCursor: boundary } : {},
            );
            if (result.error) throw Error(result.error);
            if (!result.attachment) throw Error("No chat history to fork");
            return result.attachment;
          }
        : null,
    setThinking:
      features?.agentThinkingUpdate === true
        ? async (agentId, optionId) => {
            const notice = await daemon.setAgentThinkingOption(
              agentId,
              optionId,
            );
            if (notice?.type === "error") throw Error(notice.message);
            return notice?.message ?? null;
          }
        : null,
  };
}

/**
 * Closes the client. @getpaseo/client 0.15.0 rejects close() with "Daemon client closed"
 * when a subscription release is still in flight: close rejects that release's request,
 * then awaits it. The transport is gone by then, so the rejection carries no failure.
 */
export async function closeDaemon(
  daemon: Pick<ReturnType<typeof createHostClient>, "close">,
): Promise<void> {
  try {
    await daemon.close();
  } catch (error) {
    if (!(error instanceof Error && error.message === "Daemon client closed"))
      throw error;
  }
}

export function requireWorkspaceCapabilities(
  daemon: Pick<ReturnType<typeof createHostClient>, "getLastServerInfoMessage">,
): void {
  const features = daemon.getLastServerInfoMessage()?.features;
  if (
    features?.workspaceMultiplicity !== true ||
    features.workspaceTerminals !== true ||
    features.projectList !== true ||
    features.providersSnapshot !== true
  )
    throw new Error(
      "Update the Paseo daemon to use projects, workspaces, terminal tabs and the provider catalog (projectList, workspaceMultiplicity, workspaceTerminals and providersSnapshot required).",
    );
}

export interface ProjectDaemon {
  getLastServerInfoMessage(): {
    features?: { projectAdd?: boolean; projectRemove?: boolean };
  } | null;
  addProject(cwd: string): Promise<{
    project: PaseoProject | null;
    error: string | null;
    errorCode?: "directory_not_found" | null;
  }>;
  removeProject(projectId: string): Promise<unknown>;
  getDirectorySuggestions(options: {
    query: string;
    includeFiles?: boolean;
    includeDirectories?: boolean;
    limit?: number;
  }): Promise<{
    entries: readonly { path: string; kind: "file" | "directory" }[];
    error: string | null;
  }>;
}
export function createProjectAdapter(daemon: ProjectDaemon): ProjectPort {
  const features = daemon.getLastServerInfoMessage()?.features;
  return {
    add:
      features?.projectAdd === true
        ? async (cwd) => {
            const result = await daemon.addProject(cwd);
            if (result.project) return result.project;
            throw Error(
              result.errorCode === "directory_not_found"
                ? `Directory not found: ${cwd}`
                : (result.error ?? "Adding the project failed"),
            );
          }
        : null,
    remove:
      features?.projectRemove === true
        ? async (projectId) => {
            await daemon.removeProject(projectId);
          }
        : null,
    async directories(query) {
      const result = await daemon.getDirectorySuggestions({
        query,
        includeDirectories: true,
        includeFiles: false,
        limit: 30,
      });
      if (result.error) throw Error(result.error);
      return result.entries.flatMap((entry) =>
        entry.kind === "directory" ? [entry.path] : [],
      );
    },
  };
}

export function createManagementAdapter(
  daemon: Pick<
    ReturnType<typeof createHostClient>,
    "getLastServerInfoMessage" | "renameTerminal"
  >,
) {
  const features = daemon.getLastServerInfoMessage()?.features;
  return {
    capabilities: {
      create: features?.creationLifecycle === true,
      thinking: features?.agentThinkingUpdate === true,
      workspace: features?.workspaceMultiplicity === true,
      terminal: features?.workspaceTerminals === true,
      projectless: features?.projectlessWorkspaces === true,
    },
    async renameTerminal(id: string, title: string) {
      if (features?.workspaceTerminals !== true)
        throw Error(
          "Update the Paseo daemon to rename terminals (workspaceTerminals required).",
        );
      const result = await daemon.renameTerminal({ terminalId: id, title });
      if (!result.success)
        throw Error(result.error ?? "Terminal rename failed");
    },
  };
}

export function createTerminalStreamAdapter(
  daemon: Pick<
    ReturnType<typeof createHostClient>,
    "observeTerminal" | "sendTerminalInput"
  >,
): TerminalStreamPort {
  return {
    observe(id, receive, onError, onExit) {
      const subscription = daemon.observeTerminal(id, receive);
      const unsubscribe = subscription.subscribe({
        snapshot() {},
        update(message) {
          if (message.type !== "terminal_stream_exit") return;
          if (message.payload.error) onError(message.payload.error);
          else onExit?.();
        },
        error: onError,
      });
      return {
        ready: subscription.ready.then((result) => {
          if (result.error) throw Error(result.error);
        }),
        async close() {
          unsubscribe();
          await subscription.release();
        },
      };
    },
    write(id, data) {
      daemon.sendTerminalInput(id, { type: "input", data });
    },
    resize(id, cols, rows) {
      daemon.sendTerminalInput(id, {
        type: "resize",
        cols,
        rows,
        intent: "claim",
      });
    },
  };
}

/** Any id the daemon does not know; with `draftConfig` it lists the provider's draft commands. */
export const DRAFT_COMMANDS_AGENT_ID = "paseo-tui-draft";
interface CompletionDaemon {
  listCommands(options: {
    agentId: string;
    draftConfig?: DraftCommandConfig;
  }): Promise<{
    error: string | null;
    commands: {
      name: string;
      description: string;
      argumentHint: string;
      kind?: "command" | "skill";
    }[];
  }>;
  getDirectorySuggestions(options: {
    query: string;
    cwd: string;
    includeFiles: boolean;
    includeDirectories: boolean;
    matchMode: "fuzzy";
    limit: number;
  }): Promise<{
    error: string | null;
    entries: { path: string; kind: "file" | "directory" }[];
  }>;
}
/** Both RPCs are baseline daemon requests (no server_info feature flag gates them). */
export function createCompletionAdapter(
  daemon: CompletionDaemon,
): CompletionPort {
  return {
    async commands(source) {
      const result = await daemon.listCommands(
        source.kind === "agent"
          ? { agentId: source.agentId }
          : { agentId: DRAFT_COMMANDS_AGENT_ID, draftConfig: source.config },
      );
      if (result.error) throw Error(result.error);
      return result.commands.map((command) => ({
        name: command.name,
        description: command.description,
        argumentHint: command.argumentHint,
        kind: command.kind ?? "command",
      }));
    },
    async files(cwd, query) {
      const result = await daemon.getDirectorySuggestions({
        query,
        cwd,
        includeFiles: true,
        includeDirectories: true,
        matchMode: "fuzzy",
        limit: 50,
      });
      if (result.error) throw Error(result.error);
      return result.entries.map((entry) => ({
        path: entry.path,
        kind: entry.kind,
      }));
    },
  };
}

interface GitDaemon {
  getBranchSuggestions(options: {
    cwd: string;
    limit?: number;
  }): Promise<{ branches: string[]; error: string | null }>;
  getCheckoutStatus(cwd: string): Promise<{
    baseRef: string | null;
    currentBranch: string | null;
    isDirty: boolean | null;
    error: DaemonGitError;
  }>;
  checkoutSwitchBranch(
    cwd: string,
    branch: string,
  ): Promise<{ error: DaemonGitError }>;
  renameBranch(input: {
    cwd: string;
    branch: string;
  }): Promise<{ error: DaemonGitError }>;
  stashSave(
    cwd: string,
    options: { branch: string },
  ): Promise<{ error: DaemonGitError }>;
  stashPop(cwd: string, index: number): Promise<{ error: DaemonGitError }>;
  stashList(
    cwd: string,
    options: { paseoOnly: boolean },
  ): Promise<{
    entries: { index: number; message: string }[];
    error: DaemonGitError;
  }>;
  checkoutPush(cwd: string): Promise<{ error: DaemonGitError }>;
}
type DaemonGitError = { message: string } | null;
function gitResult<T extends { error: DaemonGitError }>(result: T): T {
  if (result.error) throw Error(result.error.message);
  return result;
}
/** Baseline daemon requests (no server_info feature flag gates them). */
export function createGitAdapter(daemon: GitDaemon) {
  return {
    async branches(cwd: string) {
      const result = await daemon.getBranchSuggestions({ cwd, limit: 200 });
      if (result.error) throw Error(result.error);
      const status = await daemon.getCheckoutStatus(cwd);
      return { branches: result.branches, baseRef: status.baseRef };
    },
    checkout: {
      async status(cwd) {
        const status = gitResult(await daemon.getCheckoutStatus(cwd));
        return {
          branch: status.currentBranch,
          dirty: status.isDirty === true,
          baseRef: status.baseRef,
        };
      },
      async switchBranch(cwd, branch) {
        gitResult(await daemon.checkoutSwitchBranch(cwd, branch));
      },
      async renameBranch(cwd, branch) {
        gitResult(await daemon.renameBranch({ cwd, branch }));
      },
      async stash(cwd, label) {
        gitResult(await daemon.stashSave(cwd, { branch: label }));
      },
      async unstash(cwd, label) {
        const { entries } = gitResult(
          await daemon.stashList(cwd, { paseoOnly: true }),
        );
        const entry = entries.find((item) => item.message.includes(label));
        if (!entry) throw Error(`No stash named ${label}`);
        gitResult(await daemon.stashPop(cwd, entry.index));
      },
      async push(cwd) {
        gitResult(await daemon.checkoutPush(cwd));
      },
    } satisfies CheckoutPort,
  };
}

export interface ProviderCatalogDaemon {
  getProvidersSnapshot(): Promise<{ entries: ProviderSnapshotEntry[] }>;
  refreshProvidersSnapshot(): Promise<unknown>;
  observeEvents(events: ["providers_snapshot_update"]): {
    subscribe(observer: {
      snapshot(): void;
      update(message: SessionOutboundMessage): void;
    }): () => void;
    release(): Promise<void>;
  };
}
/** The global (no `cwd`) provider snapshot; the client expands compact payloads. */
export function createProviderCatalogAdapter(
  daemon: ProviderCatalogDaemon,
): ProviderCatalogPort {
  return {
    async snapshot() {
      return (await daemon.getProvidersSnapshot()).entries;
    },
    async refresh() {
      await daemon.refreshProvidersSnapshot();
    },
    observe(handler) {
      const subscription = daemon.observeEvents(["providers_snapshot_update"]);
      const unsubscribe = subscription.subscribe({
        snapshot() {},
        update(message) {
          if (
            message.type === "providers_snapshot_update" &&
            message.payload.cwd === undefined
          )
            handler(message.payload.entries);
        },
      });
      return async () => {
        unsubscribe();
        // A failed release (dropped transport) must not fail closing the session.
        await subscription.release().catch(() => {});
      };
    },
  };
}

export interface WorkspaceLabelDaemon {
  getLastServerInfoMessage(): {
    features?: { workspaceLabels?: boolean };
  } | null;
  listWorkspaceLabels(options?: {
    sync?: WorkspaceLabelCursor;
  }): Promise<WorkspaceLabelList>;
  observeWorkspaceLabels(): {
    subscribe(observer: {
      snapshot(payload: WorkspaceLabelList): void;
      update(message: SessionOutboundMessage): void;
      error?(error: unknown): void;
    }): () => void;
    release(): Promise<void>;
  };
  setWorkspaceLabel(options: {
    workspaceId: string;
    label: WorkspaceLabelDefinition;
    assigned: boolean;
  }): Promise<{ workspaceLabels: string[] }>;
  updateWorkspaceLabel(
    options: WorkspaceLabelEdit,
  ): Promise<{ label: WorkspaceLabelDefinition }>;
  inspectWorkspaceLabelDelete(options: {
    name: string;
  }): Promise<{ affectedWorkspaceCount: number }>;
  deleteWorkspaceLabel(options: {
    name: string;
  }): Promise<{ affectedWorkspaceCount: number }>;
}
/** The workspace label catalog and assignments; null without `workspaceLabels`. */
export function createWorkspaceLabelAdapter(
  daemon: WorkspaceLabelDaemon,
): WorkspaceLabelPort | null {
  if (daemon.getLastServerInfoMessage()?.features?.workspaceLabels !== true)
    return null;
  return {
    list: (sync) => daemon.listWorkspaceLabels(sync ? { sync } : {}),
    observe(observer) {
      const subscription = daemon.observeWorkspaceLabels();
      const unsubscribe = subscription.subscribe({
        snapshot: observer.list,
        update(message) {
          if (message.type === "workspace.label.update")
            observer.change(message.payload);
        },
        error: observer.error,
      });
      return async () => {
        unsubscribe();
        // A failed release (dropped transport) must not fail closing the session.
        await subscription.release().catch(() => {});
      };
    },
    async setAssignment(input) {
      return (await daemon.setWorkspaceLabel(input)).workspaceLabels;
    },
    async update(input) {
      return (await daemon.updateWorkspaceLabel(input)).label;
    },
    async inspectDelete(name) {
      return (await daemon.inspectWorkspaceLabelDelete({ name }))
        .affectedWorkspaceCount;
    },
    async delete(name) {
      return (await daemon.deleteWorkspaceLabel({ name }))
        .affectedWorkspaceCount;
    },
  };
}

interface SubagentDaemon {
  getLastServerInfoMessage(): {
    features?: {
      providerSubagents?: boolean;
      projectedSubagentTimeline?: boolean;
    };
  } | null;
  listProviderSubagents(parentAgentId: string): Promise<{
    error: string | null;
    subagents: ProviderSubagentDescriptorPayload[];
  }>;
  fetchProviderSubagentTimeline(
    parentAgentId: string,
    subagentId: string,
    options: {
      direction: "tail" | "before" | "after";
      limit: number;
      cursor?: TimelineCursor;
    },
  ): Promise<ProviderSubagentTimelinePage>;
  observeEvents(events: ["agent.provider_subagents.update"]): {
    subscribe(observer: {
      snapshot(): void;
      update(message: { type: string; payload?: unknown }): void;
    }): () => void;
    release(): Promise<void>;
  };
}
function isSubagentUpdate(message: {
  type: string;
  payload?: unknown;
}): message is {
  type: "agent.provider_subagents.update";
  payload: ProviderSubagentUpdate;
} {
  return message.type === "agent.provider_subagents.update";
}
/** Provider subagents need `providerSubagents`; their chats also need `projectedSubagentTimeline`. */
export function createSubagentAdapter(
  daemon: SubagentDaemon,
): ProviderSubagentPort | null {
  const features = daemon.getLastServerInfoMessage()?.features;
  if (features?.providerSubagents !== true) return null;
  const timelines = features.projectedSubagentTimeline === true;
  return {
    async list(parentAgentId) {
      const result = await daemon.listProviderSubagents(parentAgentId);
      if (result.error) throw Error(result.error);
      return result.subagents;
    },
    observe(handler) {
      const subscription = daemon.observeEvents([
        "agent.provider_subagents.update",
      ]);
      const unsubscribe = subscription.subscribe({
        snapshot() {},
        update(message) {
          if (isSubagentUpdate(message)) handler(message.payload);
        },
      });
      return () => {
        unsubscribe();
        void subscription.release().catch(() => {});
      };
    },
    async timeline(parentAgentId, subagentId, options) {
      if (!timelines)
        throw Error(
          "Update the Paseo daemon to view subagent chats (projectedSubagentTimeline required).",
        );
      const result = await daemon.fetchProviderSubagentTimeline(
        parentAgentId,
        subagentId,
        options,
      );
      if (result.error) throw Error(result.error);
      return result;
    },
  };
}

export interface BackgroundWorkDaemon {
  getLastServerInfoMessage(): {
    features?: {
      agentBackgroundWork?: boolean;
      agentBackgroundWorkStop?: boolean;
      agentMessageQueue?: boolean;
      nonAgentMessageQueue?: boolean;
    };
  } | null;
  listAgentBackgroundWork(
    agentId: string,
  ): Promise<readonly AgentBackgroundWorkItem[]>;
  stopAgentBackgroundWork(
    agentId: string,
    item: AgentBackgroundWorkItem,
  ): Promise<void>;
  observeAgentBackgroundWork(): {
    subscribe(observer: {
      snapshot(): void;
      update(message: { type: string; payload?: unknown }): void;
      error?(error: unknown): void;
    }): () => void;
    release(): Promise<void>;
  };
}
function isBackgroundWorkUpdate(message: {
  type: string;
  payload?: unknown;
}): message is {
  type: "agent.background_work.update";
  payload: { agentId: string; items: readonly AgentBackgroundWorkItem[] };
} {
  return message.type === "agent.background_work.update";
}
function stripStopCapability(
  items: readonly AgentBackgroundWorkItem[],
): AgentBackgroundWorkItem[] {
  return items.map(({ canStop: _canStop, stopToken: _stopToken, ...rest }) => {
    return rest;
  });
}
/** Agent background work needs `agentBackgroundWork`; stopping also needs `agentBackgroundWorkStop`. */
export function createBackgroundWorkAdapter(
  daemon: BackgroundWorkDaemon,
): BackgroundWorkPort | null {
  const features = daemon.getLastServerInfoMessage()?.features;
  if (features?.agentBackgroundWork !== true) return null;
  const canStop = features.agentBackgroundWorkStop === true;
  const sanitize = (items: readonly AgentBackgroundWorkItem[]) =>
    canStop ? items : stripStopCapability(items);
  return {
    canStop,
    async list(agentId) {
      return sanitize(await daemon.listAgentBackgroundWork(agentId));
    },
    observe(observer) {
      const subscription = daemon.observeAgentBackgroundWork();
      const unsubscribe = subscription.subscribe({
        snapshot: observer.snapshot,
        update(message) {
          if (isBackgroundWorkUpdate(message))
            observer.update(
              message.payload.agentId,
              sanitize(message.payload.items),
            );
        },
        error: observer.error,
      });
      return async () => {
        unsubscribe();
        await subscription.release().catch(() => {});
      };
    },
    async stop(agentId, item) {
      if (!canStop)
        throw Error(
          "Update the Paseo daemon to stop background tasks (agentBackgroundWorkStop required).",
        );
      await daemon.stopAgentBackgroundWork(agentId, item);
    },
  };
}

/** The part of `PaseoApi["agents"]` that message queues use. */
export interface AgentQueueHandles {
  ref(agentId: string): Pick<PaseoAgentHandle, "send"> & {
    queue: Pick<PaseoAgentQueueHandle, "list" | "withdraw" | "promote">;
    timeline: {
      refetch(
        options: NonNullable<
          Parameters<PaseoAgentHandle["timeline"]["refetch"]>[0]
        >,
      ): Promise<{
        entries: readonly { item: AgentTimelineItem; timestamp: string }[];
        startCursor: TimelineCursor | null;
        hasOlder: boolean;
        error?: string | null;
      }>;
    };
  };
}
/** How much history is read at a time to look for a sent message. */
const FIND_LIMIT = 200;
/**
 * The client does not export its connection errors. It marks a request it had already handed
 * to the lost connection with an unknown outcome; a timeout never says.
 */
function asUnanswered(error: unknown): unknown {
  if (!(error instanceof Error) || error.name !== "DaemonConnectionError")
    return error;
  const lost = "outcome" in error && error.outcome === "unknown";
  const late = "code" in error && error.code === "DAEMON_REQUEST_TIMEOUT";
  return lost || late
    ? new UnansweredError(error.message, { cause: error })
    : error;
}
/** Rejects with `UnansweredError` when the host may have acted on the request all the same. */
export async function answered<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    throw asUnanswered(error);
  }
}
type AgentQueueData = Pick<
  CollectionState<PaseoAgentQueueItem, { held: boolean }>,
  "items" | "meta"
>;
export interface AgentQueueDaemon
  extends Pick<BackgroundWorkDaemon, "getLastServerInfoMessage"> {
  /** Throws while disconnected. */
  agentQueue(agentId: string): Pick<
    SyncStore<CollectionState<PaseoAgentQueueItem, { held: boolean }>>,
    "subscribe" | "optimistic"
  > & {
    getSnapshot(): Pick<
      SyncSnapshot<AgentQueueData>,
      "status" | "data" | "error"
    >;
  };
}
/** Message queues need `agentMessageQueue`, and `nonAgentMessageQueue` to queue the user's own messages. */
export function createAgentQueueAdapter(
  daemon: AgentQueueDaemon,
  agents: AgentQueueHandles,
): AgentQueuePort | null {
  const features = daemon.getLastServerInfoMessage()?.features;
  if (
    features?.agentMessageQueue !== true ||
    features.nonAgentMessageQueue !== true
  )
    return null;
  return {
    // The handle's `queue.subscribe` stays silent when a failed read recovers unchanged.
    observe(agentId, observer) {
      const store = daemon.agentQueue(agentId);
      let ready = false;
      function deliver() {
        const { status, data, error } = store.getSnapshot();
        const answered = status === "ready" && !ready;
        ready = status === "ready";
        // The client (0.23.2) drops a change right behind a subscription's first answer.
        // Committing an overlay that changes nothing makes it ask for what it missed.
        if (answered)
          store
            .optimistic({ apply: (state) => state, settled: () => false })
            .commit();
        if (error) observer.error(error);
        else if (status === "ready" && data)
          observer.update({ held: data.meta.held, items: [...data.items] });
      }
      const stop = store.subscribe(deliver);
      deliver();
      return stop;
    },
    enqueue: (agentId, text, { messageId, attachments }) =>
      answered(
        agents.ref(agentId).send(text, {
          activeTurnBehavior: "queue",
          messageId,
          ...(attachments.length ? { attachments } : {}),
        }),
      ),
    withdraw: (agentId, id) => answered(agents.ref(agentId).queue.withdraw(id)),
    async find(agentId, id, queuedAt) {
      const handle = agents.ref(agentId);
      // The queue first: a message moves from there to the history, never back.
      const { items } = await handle.queue.list();
      if (items.some((item) => item.id === id)) return "queued";
      let cursor: TimelineCursor | null = null;
      for (;;) {
        const page = await handle.timeline.refetch({
          ...(cursor ? { direction: "before", cursor } : { direction: "tail" }),
          limit: FIND_LIMIT,
          projection: "canonical",
        });
        if (page.error) throw Error(page.error);
        const sent = page.entries.some(
          ({ item }) =>
            item.type === "user_message" &&
            (item.clientMessageId === id || item.messageId === id),
        );
        if (sent) return "sent";
        const oldest = page.entries[0];
        if (
          !queuedAt ||
          !oldest ||
          !page.hasOlder ||
          Date.parse(oldest.timestamp) < Date.parse(queuedAt)
        )
          return "missing";
        cursor = page.startCursor;
        if (!cursor) return "missing";
      }
    },
    promote: (agentId, id, behavior) =>
      agents.ref(agentId).queue.promote(id, behavior),
  };
}

/**
 * Baseline file-explorer request (no feature flag). Rooting the listing at the directory
 * itself keeps it inside the daemon's workspace scope check, and the daemon expands `~`.
 */
export function createDirectoryAdapter(daemon: {
  listDirectory(
    cwd: string,
    path: string,
  ): Promise<{
    entries: readonly { name: string; kind: "file" | "directory" }[];
  }>;
}): DirectoryPort {
  return {
    async list(directory) {
      const listing = await daemon.listDirectory(directory, ".");
      return listing.entries.map((entry) => ({
        name: entry.name,
        kind: entry.kind,
      }));
    },
  };
}

export interface FileContentDaemon {
  readFile(
    cwd: string,
    path: string,
    requestId?: string,
    maxBytes?: number,
    timeout?: number,
  ): Promise<{ bytes: Uint8Array; mime: string }>;
}
/**
 * Baseline file read (no feature flag). Like the directory listing, the request is rooted at
 * the file's own directory: that keeps it inside the daemon's scope check, and the daemon expands `~`.
 */
export function createFileContentAdapter(
  daemon: FileContentDaemon,
): FileContentPort {
  return {
    async read(path, { maxBytes, timeoutMs }) {
      const { bytes, mime } = await daemon.readFile(
        posix.dirname(path),
        posix.basename(path),
        undefined,
        maxBytes,
        timeoutMs,
      );
      return { bytes, mime };
    },
  };
}

type HostClient = ReturnType<typeof createHostClient>;
export interface UsageDaemon extends Pick<HostClient, "listUsageReports"> {
  getLastServerInfoMessage(): {
    features?: {
      usageSources?: boolean;
      providerUsageList?: boolean;
      usageReportUpdates?: boolean;
    };
  } | null;
  observeEvents(
    events: ["status.usage_report_changed"],
  ): EventObservation<SessionOutboundMessage>;
}
/** Usage meters need `usageSources` or `providerUsageList`; the client bridges the two. */
export function createUsageAdapter(daemon: UsageDaemon): UsagePort | null {
  const features = daemon.getLastServerInfoMessage()?.features;
  if (features?.usageSources !== true && features?.providerUsageList !== true)
    return null;
  return {
    async list(options = {}) {
      return (await daemon.listUsageReports(options)).reports;
    },
    ...(features.usageReportUpdates === true
      ? { observe: (handler) => observeUsage(daemon, handler) }
      : {}),
  };
}

function observeUsage(
  daemon: UsageDaemon,
  handler: (report: UsageReportEntry) => void,
): () => void {
  const subscription = daemon.observeEvents(["status.usage_report_changed"]);
  const unsubscribe = subscription.subscribe({
    snapshot() {},
    update(message) {
      if (message.type !== "status") return;
      const changed = UsageReportChangedStatusPayloadSchema.safeParse(
        message.payload,
      );
      if (changed.success) handler(changed.data.report);
    },
  });
  return () => {
    unsubscribe();
    void subscription.release().catch(() => {});
  };
}

export interface WorkspaceReadDaemon
  extends Pick<HostClient, "clearWorkspaceAttention" | "markWorkspaceUnread"> {
  getLastServerInfoMessage(): {
    features?: { workspaceMarkUnread?: boolean };
  } | null;
}
export function createWorkspaceReadAdapter(
  daemon: WorkspaceReadDaemon,
): WorkspaceReadPort {
  const features = daemon.getLastServerInfoMessage()?.features;
  return {
    markRead: (ids) => daemon.clearWorkspaceAttention([...ids]),
    markUnread:
      features?.workspaceMarkUnread === true
        ? (id) => daemon.markWorkspaceUnread(id)
        : null,
  };
}

export interface WorkspacePinDaemon
  extends Pick<HostClient, "setWorkspacePinned"> {
  getLastServerInfoMessage(): {
    features?: { workspacePinning?: boolean };
  } | null;
}
export function createWorkspacePinAdapter(
  daemon: WorkspacePinDaemon,
): WorkspacePinPort | null {
  if (daemon.getLastServerInfoMessage()?.features?.workspacePinning !== true)
    return null;
  return {
    async setPinned(id, pinned) {
      await daemon.setWorkspacePinned(id, pinned);
    },
  };
}

export interface WorkspaceArchiveDaemon
  extends Pick<
    HostClient,
    "archiveWorkspace" | "inspectWorkspaceArchive" | "undoWorkspaceArchive"
  > {
  getLastServerInfoMessage(): {
    features?: {
      workspaceArchiveWarnings?: boolean;
      workspaceArchiveUndo?: boolean;
    };
  } | null;
}
export function createWorkspaceArchiveAdapter(
  daemon: WorkspaceArchiveDaemon,
): WorkspaceArchivePort {
  const features = daemon.getLastServerInfoMessage()?.features;
  return {
    async archive(id, { force }) {
      const result = await daemon.archiveWorkspace(id, undefined, { force });
      // `error` is set for canceled and blocked archives too.
      if (result.canceled) return { kind: "canceled" };
      if (!result.archivedAt && result.warnings?.length)
        return { kind: "blocked", warnings: result.warnings };
      if (result.error || !result.archivedAt)
        throw Error(result.error ?? "The host did not archive the workspace");
      return {
        kind: "archived",
        leftBehind: result.directoryLeftBehind ?? null,
      };
    },
    inspect:
      features?.workspaceArchiveWarnings === true
        ? async (ids) => {
            const { results, error } =
              await daemon.inspectWorkspaceArchive(ids);
            const failed = error ?? results.find((row) => row.error)?.error;
            if (failed) throw Error(failed);
            const warnings = new Map(
              results.map((row) => [row.workspaceId, row.warnings]),
            );
            if (!ids.every((id) => warnings.has(id)))
              throw Error("The host did not check every workspace");
            return warnings;
          }
        : null,
    undo:
      features?.workspaceArchiveUndo === true
        ? (id) => daemon.undoWorkspaceArchive(id)
        : null,
  };
}

export interface HostFilesDaemon {
  readFile(cwd: string, path: string): Promise<{ bytes: Uint8Array }>;
  deleteFileEntry(input: {
    cwd: string;
    path: string;
  }): Promise<{ success: boolean; error?: string | null | undefined }>;
  getLastServerInfoMessage(): {
    features?: { fsEntryOps?: boolean };
  } | null;
}
/** Host files need `fsEntryOps` (file entries can be deleted); null without it. */
export function createHostFilesAdapter(
  daemon: HostFilesDaemon,
): HostFilesPort | null {
  if (daemon.getLastServerInfoMessage()?.features?.fsEntryOps !== true)
    return null;
  return {
    async read(cwd, path) {
      try {
        const { bytes } = await daemon.readFile(cwd, path);
        return new TextDecoder().decode(bytes);
      } catch (error) {
        // The daemon reports a missing file as the host's ENOENT message.
        if (error instanceof Error && error.message.includes("ENOENT"))
          return null;
        throw error;
      }
    },
    async remove(cwd, path) {
      const result = await daemon.deleteFileEntry({ cwd, path });
      if (!result.success) throw Error(result.error ?? "File delete failed");
    },
  };
}

export interface HistoryDaemon {
  fetchAgentHistory(
    options: Parameters<HostClient["fetchAgentHistory"]>[0],
  ): Promise<{
    entries: readonly {
      agent: PaseoAgent;
      project: { projectName: string; workspaceName?: string | null } | null;
    }[];
    pageInfo: { hasMore: boolean };
    searchTruncated?: boolean | undefined;
  }>;
  refreshAgent(agentId: string): Promise<unknown>;
  inspectWorkspaceRecovery(
    workspaceId: string,
  ): Promise<WorkspaceRecoveryState>;
  restoreWorkspace(workspaceId: string): Promise<void>;
  getLastServerInfoMessage(): {
    features?: { agentHistorySearch?: boolean };
  } | null;
}
export function createHistoryAdapter(daemon: HistoryDaemon): HistoryPort {
  const searchable =
    daemon.getLastServerInfoMessage()?.features?.agentHistorySearch === true;
  return {
    searchable,
    async list(query) {
      const search = searchable ? query.trim() : "";
      const result = await daemon.fetchAgentHistory({
        filter: { includeArchived: true },
        ...(search ? { search } : {}),
        sort: [{ key: "updated_at", direction: "desc" }],
        page: { limit: 200 },
      });
      return {
        entries: result.entries.map((entry) => ({
          agent: entry.agent,
          projectName: entry.project?.projectName ?? null,
          workspaceName: entry.project?.workspaceName ?? null,
        })),
        truncated: result.pageInfo.hasMore || result.searchTruncated === true,
      };
    },
    inspectWorkspace,
    restoreWorkspace,
    async unarchive(agent) {
      // The daemon unarchives only the agent; bring back its workspace first, or
      // the agent has no sidebar row. One that cannot return keeps the agent archived.
      await restoreWorkspace(agent);
      await daemon.refreshAgent(agent.id);
    },
  };
  async function inspectWorkspace({
    workspaceId,
  }: Pick<PaseoAgent, "workspaceId">): Promise<WorkspaceRecovery> {
    if (!workspaceId) return { kind: "active" };
    const recovery = await daemon.inspectWorkspaceRecovery(workspaceId);
    if (recovery.kind === "recoverable")
      return {
        kind: "recoverable",
        name: recovery.workspaceName,
        branch: recovery.branch,
      };
    return recovery.reason === "workspace_not_archived"
      ? { kind: "active" }
      : { kind: "unavailable", message: recovery.message };
  }
  async function restoreWorkspace({
    workspaceId,
  }: Pick<PaseoAgent, "workspaceId">) {
    if (!workspaceId) return;
    const recovery = await inspectWorkspace({ workspaceId });
    if (recovery.kind === "recoverable")
      await daemon.restoreWorkspace(workspaceId);
    else if (recovery.kind === "unavailable") throw Error(recovery.message);
  }
}

export type ScheduleDaemon = Pick<
  HostClient,
  | "scheduleList"
  | "scheduleInspect"
  | "scheduleLogs"
  | "schedulePause"
  | "scheduleResume"
  | "scheduleRunOnce"
  | "scheduleDelete"
  | "scheduleCreate"
  | "scheduleUpdate"
>;
function checked<T extends { error: string | null }>(payload: T): T {
  if (payload.error) throw Error(payload.error);
  return payload;
}
/** Schedule RPCs are baseline daemon requests (no server_info feature flag gates them). */
export function createScheduleAdapter(daemon: ScheduleDaemon): SchedulePort {
  return {
    list: async () => checked(await daemon.scheduleList()).schedules,
    async inspect(id) {
      const { schedule } = checked(await daemon.scheduleInspect({ id }));
      if (!schedule) throw Error("Schedule not found");
      return schedule;
    },
    logs: async (id) => checked(await daemon.scheduleLogs({ id })).runs,
    async pause(id) {
      checked(await daemon.schedulePause({ id }));
    },
    async resume(id) {
      checked(await daemon.scheduleResume({ id }));
    },
    async runOnce(id) {
      checked(await daemon.scheduleRunOnce({ id }));
    },
    async remove(id) {
      checked(await daemon.scheduleDelete({ id }));
    },
    async create(input) {
      const { schedule } = checked(
        await daemon.scheduleCreate({
          prompt: input.prompt,
          ...(input.name ? { name: input.name } : {}),
          cadence: { type: "cron", expression: input.cron },
          target: input.target,
        }),
      );
      if (!schedule) throw Error("The daemon did not create the schedule");
      return schedule;
    },
    async update(id, { name, prompt, cron, newAgent }) {
      checked(
        await daemon.scheduleUpdate({
          id,
          ...(name !== undefined ? { name } : {}),
          ...(prompt !== undefined ? { prompt } : {}),
          ...(cron !== undefined
            ? { cadence: { type: "cron", expression: cron } }
            : {}),
          ...(newAgent ? { newAgentConfig: newAgent } : {}),
        }),
      );
    },
  };
}

interface EventObservation<M> {
  subscribe(observer: {
    snapshot(): void;
    update(message: M): void;
  }): () => void;
  release(): Promise<void>;
}
export interface WorkspaceScriptDaemon {
  getLastServerInfoMessage(): {
    features?: { workspaceScriptManagement?: boolean };
  } | null;
  observeEvents(
    events: ["script_status_update"],
  ): EventObservation<SessionOutboundMessage>;
}
/** The part of `PaseoApi["workspaces"]` that scripts use. */
export interface WorkspaceScriptHandles {
  ref(workspaceId: string): { scripts: PaseoWorkspaceScriptsHandle };
}
export function createWorkspaceScriptAdapter(
  daemon: WorkspaceScriptDaemon,
  workspaces: WorkspaceScriptHandles,
): WorkspaceScriptPort | null {
  const features = daemon.getLastServerInfoMessage()?.features;
  if (features?.workspaceScriptManagement !== true) return null;
  const scripts = (workspaceId: string) => workspaces.ref(workspaceId).scripts;
  return {
    list: (workspaceId) => scripts(workspaceId).list(),
    start: (workspaceId, name) => scripts(workspaceId).start(name),
    stop: (workspaceId, name) => scripts(workspaceId).stop(name),
    observe(workspaceId, observer) {
      const subscription = daemon.observeEvents(["script_status_update"]);
      const unsubscribe = subscription.subscribe({
        snapshot: () => observer.stale(),
        update(message) {
          if (
            message.type === "script_status_update" &&
            message.payload.workspaceId === workspaceId
          )
            observer.scripts(message.payload.scripts);
        },
      });
      return () => {
        unsubscribe();
        void subscription.release().catch(() => {});
      };
    },
  };
}

export interface WorkspaceSetupDaemon {
  getLastServerInfoMessage(): {
    features?: {
      workspaceSetupObservation?: boolean;
      ownedSubscriptions?: boolean;
      workspaceSetupRun?: boolean;
    };
  } | null;
  observeWorkspaceSetup(workspaceId: string): {
    subscribe(observer: {
      snapshot(payload: { snapshot: WorkspaceSetupSnapshot | null }): void;
      update(message: SessionOutboundMessage): void;
      error(error: unknown): void;
    }): () => void;
    release(): Promise<void>;
  };
  runWorkspaceSetup(workspaceId: string): Promise<{ error: string | null }>;
}
export function createWorkspaceSetupAdapter(
  daemon: WorkspaceSetupDaemon,
): WorkspaceSetupPort | null {
  const features = daemon.getLastServerInfoMessage()?.features;
  if (
    features?.workspaceSetupObservation !== true ||
    features.ownedSubscriptions !== true
  )
    return null;
  return {
    observe(workspaceId, observer) {
      const subscription = daemon.observeWorkspaceSetup(workspaceId);
      const unsubscribe = subscription.subscribe({
        snapshot: ({ snapshot }) => observer.update(snapshot),
        update(message) {
          if (
            message.type === "workspace_setup_progress" &&
            message.payload.workspaceId === workspaceId
          )
            observer.update(message.payload);
        },
        error: (error) =>
          observer.error(error instanceof Error ? error : Error(String(error))),
      });
      return () => {
        unsubscribe();
        void subscription.release().catch(() => {});
      };
    },
    runBlocked:
      features.workspaceSetupRun === true
        ? async (workspaceId) => {
            checked(await daemon.runWorkspaceSetup(workspaceId));
          }
        : null,
  };
}

export type TerminalListDaemon = Pick<HostClient, "listTerminals">;
/**
 * The raw listing keeps each terminal's optional `title` and `activity` (the SDK's terminal list strips them).
 * Requires `workspaceTerminals`, which `requireWorkspaceCapabilities` checks at connect.
 */
export function createTerminalListAdapter(
  daemon: TerminalListDaemon,
): TerminalListPort {
  return {
    async list() {
      const { terminals } = await daemon.listTerminals();
      return {
        entries: terminals.flatMap((terminal): TerminalEntry[] =>
          terminal.workspaceId !== undefined && terminal.cwd !== undefined
            ? [
                {
                  id: terminal.id,
                  workspaceId: terminal.workspaceId,
                  cwd: terminal.cwd,
                  name: terminal.name,
                  ...(terminal.title !== undefined
                    ? { title: terminal.title }
                    : {}),
                  activity: terminal.activity ?? null,
                },
              ]
            : [],
        ),
      };
    },
  };
}

export interface HostInfoDaemon {
  getLastServerInfoMessage(): { version: string | null } | null;
  ensureConnected(options?: { verify?: boolean }): void;
}
export function createHostInfoAdapter(daemon: HostInfoDaemon): HostInfoPort {
  return {
    version: () => daemon.getLastServerInfoMessage()?.version ?? null,
    reconnect: () => daemon.ensureConnected(),
  };
}

/** Reload, provider switch, profiles, session import and subagent archive (agent-tools.ts). */
export function createAgentToolsAdapter(
  daemon: {
    getLastServerInfoMessage(): { features?: AgentToolsFeatures } | null;
  },
  api: AgentToolsApi,
): AgentToolsPort {
  return createAgentTools(daemon.getLastServerInfoMessage()?.features, api);
}

const MB = 1024 * 1024;
/** The Paseo app's limit for uploads that cross a relay; other connections have none. */
const RELAY_MAX_BYTES = 50 * MB;
/** The host reads no larger uploaded image. */
const IMAGE_MAX_BYTES = 50 * MB;
const SEARCH_LIMIT = 20;

export interface AttachmentDaemon
  extends Pick<HostClient, "isRelayed" | "uploadFile" | "searchForge"> {
  getLastServerInfoMessage(): {
    features?: { uploadedImageAttachments?: boolean; forgeSearch?: boolean };
  } | null;
}
/** Why a search without results could not have had any; null when it simply found nothing. */
function searchProblem(authState: unknown): string | null {
  switch (authState) {
    case "unauthenticated":
      return "The agent's host is not signed in to this repository's forge (for GitHub: gh auth login)";
    case "cli_missing":
      return "The agent's host lacks the forge's command line tool (for GitHub: gh)";
    case "no_remote":
      return "This workspace has no GitHub repository";
    default:
      return null;
  }
}
/** Uploading is a baseline request; images need `uploadedImageAttachments`, issues and PRs `forgeSearch`. */
export function createAttachmentAdapter(
  daemon: AttachmentDaemon,
): AttachmentPort {
  const features = daemon.getLastServerInfoMessage()?.features;
  return {
    refusal({ fileName, size, image }) {
      if (image && features?.uploadedImageAttachments !== true)
        return "Update the Paseo daemon to use image attachments (uploadedImageAttachments)";
      if (daemon.isRelayed && size > RELAY_MAX_BYTES)
        return `${fileName} is over the 50MB relay upload limit. Use a direct or Tailscale connection for larger uploads.`;
      if (image && size > IMAGE_MAX_BYTES)
        return `${fileName} is too large (max 50MB)`;
      return null;
    },
    async upload({ fileName, mimeType, bytes, image }) {
      const { file, error } = await daemon.uploadFile({
        fileName,
        mimeType,
        bytes,
      });
      if (error || !file) throw Error(error ?? "Upload failed.");
      return image ? { ...file, role: "image" } : file;
    },
    async searchForge(cwd, query) {
      if (features?.forgeSearch !== true)
        throw Error(
          "Update the Paseo daemon to use issue and PR attachments (forgeSearch)",
        );
      const result = await daemon.searchForge({
        cwd,
        query: query.trim(),
        limit: SEARCH_LIMIT,
      });
      if (result.error) throw Error(result.error);
      const items = result.items.flatMap((item) => {
        const parsed = ForgeSearchItemSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      });
      const problem = items.length ? null : searchProblem(result.authState);
      if (problem) throw Error(problem);
      return items;
    },
  };
}
