import type {
  ConnectionState,
  PaseoAgent,
  PaseoAgentBackgroundWorkItem,
  PaseoAgentHandle,
  PaseoAgentQueuePromoteResult,
  PaseoAgentQueueState,
  PaseoAgentQueueWithdrawResult,
  PaseoProject,
  PaseoProviderSnapshotResult,
  PaseoWorkspaceScript,
  TerminalStreamEvent,
} from "@getpaseo/client";
import type {
  AgentAttachment,
  ForgeSearchItem,
  ProviderSubagentDescriptorPayload,
  SessionOutboundMessage,
  UploadedFileAttachment,
  UsageReportEntry,
  WorkspaceArchiveWarning,
  WorkspaceSetupSnapshot,
} from "@getpaseo/protocol/messages";
import type {
  ScheduleRun,
  ScheduleSummary,
  StoredSchedule,
} from "@getpaseo/protocol/schedule/types";
import type { TerminalActivity } from "@getpaseo/protocol/terminal-activity";
import type { WorkspaceLabelDefinition } from "@getpaseo/protocol/workspace-labels";

export type {
  AgentConfigChange,
  AgentOptions,
  AgentProfile,
  AgentProfilesPort,
  AgentToolsPort,
  ProviderSession,
  ProviderSwitchTarget,
  SessionImportPort,
} from "./agent-tools.js";
export type {
  ScheduleRun,
  ScheduleSummary,
  StoredSchedule,
  TerminalActivity,
  UsageReportEntry,
  WorkspaceLabelDefinition,
  WorkspaceSetupSnapshot,
};
export interface HistoryEntry {
  agent: PaseoAgent;
  projectName: string | null;
  workspaceName: string | null;
}
export interface HistoryPage {
  entries: HistoryEntry[];
  truncated: boolean;
}
/** Past sessions, archived ones included, newest first. */
/** Whether an agent's workspace is archived and can come back; `active` when it is not archived (or has no workspace). */
export type WorkspaceRecovery =
  | { kind: "active" }
  | { kind: "recoverable"; name: string; branch: string | null }
  | { kind: "unavailable"; message: string };
export interface HistoryPort {
  /** False when the daemon lacks `agentHistorySearch`; `list` then ignores `query`. */
  searchable: boolean;
  list(query: string): Promise<HistoryPage>;
  /** Unarchives the agent, restoring its archived workspace first. */
  unarchive(agent: Pick<PaseoAgent, "id" | "workspaceId">): Promise<void>;
  /** What restoring the agent's workspace would do, for the Workspace archived callout. */
  inspectWorkspace(
    agent: Pick<PaseoAgent, "id" | "workspaceId">,
  ): Promise<WorkspaceRecovery>;
  /** Brings back the agent's archived workspace; rejects with why when it cannot. */
  restoreWorkspace(
    agent: Pick<PaseoAgent, "id" | "workspaceId">,
  ): Promise<void>;
}
/** Workspace read state; `markUnread` is null without the daemon's `workspaceMarkUnread`. */
export interface WorkspaceReadPort {
  markRead(workspaceIds: readonly string[]): Promise<void>;
  markUnread: ((workspaceId: string) => Promise<void>) | null;
}
/** Pins a workspace to the sidebar top; absent without the daemon's `workspacePinning`. */
export interface WorkspacePinPort {
  setPinned(workspaceId: string, pinned: boolean): Promise<void>;
}
/** One thing an archive would lose: the host's `message`, and a `code` with `params` for known ones. */
export type { WorkspaceArchiveWarning };
/** What a finished archive request did; a failed one throws. */
export type ArchiveOutcome =
  | {
      kind: "archived";
      /** A worktree folder the host could not delete. */
      leftBehind: { path: string; reason: string } | null;
    }
  /** Something would be lost and `force` was not set: nothing was archived. */
  | { kind: "blocked"; warnings: readonly WorkspaceArchiveWarning[] }
  /** Undone while it was still running. */
  | { kind: "canceled" };
export interface WorkspaceArchivePort {
  /** `force` also deletes uncommitted files and stops running agents. */
  archive(
    workspaceId: string,
    options: { force: boolean },
  ): Promise<ArchiveOutcome>;
  /**
   * What archiving these workspaces together would lose, per workspace.
   * Null without the daemon's `workspaceArchiveWarnings`.
   */
  inspect:
    | ((
        workspaceIds: readonly string[],
      ) => Promise<ReadonlyMap<string, readonly WorkspaceArchiveWarning[]>>)
    | null;
  /** Null without the daemon's `workspaceArchiveUndo`. */
  undo: ((workspaceId: string) => Promise<void>) | null;
}
/** Provider usage/quota reports; absent unless the daemon has `usageSources` or `providerUsageList`. */
export interface UsagePort {
  /** `forceRefresh` bypasses the daemon's five-minute report cache. */
  list(options?: { forceRefresh?: boolean }): Promise<UsageReportEntry[]>;
  /** Reports the daemon updates on its own; absent without `usageReportUpdates`. */
  observe?(handler: (report: UsageReportEntry) => void): () => void;
}
export interface NewAgentScheduleConfig {
  provider: string;
  cwd: string;
  model?: string;
  modeId?: string;
  thinkingOptionId?: string;
  title?: string | null;
  featureValues?: Record<string, unknown>;
}
export type ScheduleTargetInput =
  | { type: "agent"; agentId: string }
  | { type: "new-agent"; config: NewAgentScheduleConfig };
export interface CreateScheduleInput {
  name: string | null;
  prompt: string;
  /** Five-field cron expression; the client only sends cron cadences. */
  cron: string;
  target: ScheduleTargetInput;
}
/** Fields left out keep their value; a null setting goes back to the provider's default. */
export interface UpdateScheduleInput {
  name?: string | null;
  prompt?: string;
  /** Five-field cron expression. */
  cron?: string;
  /** Only for schedules that start a new agent. */
  newAgent?: {
    provider?: string;
    model?: string | null;
    modeId?: string | null;
    thinkingOptionId?: string | null;
    cwd?: string;
  };
}
/** Daemon schedules: baseline RPCs, no server_info feature flag gates them. */
export interface SchedulePort {
  list(): Promise<ScheduleSummary[]>;
  inspect(id: string): Promise<StoredSchedule>;
  logs(id: string): Promise<ScheduleRun[]>;
  pause(id: string): Promise<void>;
  resume(id: string): Promise<void>;
  runOnce(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  create(input: CreateScheduleInput): Promise<ScheduleSummary>;
  update(id: string, changes: UpdateScheduleInput): Promise<void>;
}
/** A script or service of the workspace's `paseo.json`, with its live state. */
export type WorkspaceScript = PaseoWorkspaceScript;
export interface WorkspaceScriptObserver {
  /** The workspace's scripts after a change. */
  scripts(scripts: readonly WorkspaceScript[]): void;
  /** Changes may have been missed (watching just began or resumed): list them again. */
  stale(): void;
}
/** Absent without the daemon's `workspaceScriptManagement`. */
export interface WorkspaceScriptPort {
  list(workspaceId: string): Promise<readonly WorkspaceScript[]>;
  start(workspaceId: string, name: string): Promise<WorkspaceScript>;
  /** Resolves once the script has ended. */
  stop(workspaceId: string, name: string): Promise<WorkspaceScript>;
  observe(workspaceId: string, observer: WorkspaceScriptObserver): () => void;
}
/** Absent without the daemon's `workspaceSetupObservation`. */
export interface WorkspaceSetupPort {
  /** Calls `update` with the setup so far (null when none ran), then on each change. */
  observe(
    workspaceId: string,
    observer: {
      update(setup: WorkspaceSetupSnapshot | null): void;
      error(error: Error): void;
    },
  ): () => void;
  /** Runs a setup the host blocked; null without `workspaceSetupRun`. */
  runBlocked: ((workspaceId: string) => Promise<void>) | null;
}
/** A workspace terminal plus its daemon-reported title and activity (absent / null while unknown). */
export interface TerminalEntry {
  id: string;
  workspaceId: string;
  cwd: string;
  name: string;
  /** What it runs (`nvim -- plan.md`), the shell's prompt title, or the name a user gave it. */
  title?: string;
  activity: TerminalActivity | null;
}
export interface TerminalListPort {
  list(): Promise<{ entries: TerminalEntry[] }>;
}

export interface SlashCommand {
  name: string;
  description: string;
  argumentHint: string;
  kind: "command" | "skill";
}
export interface FileEntry {
  path: string;
  kind: "file" | "directory";
}
/** Provider settings for listing commands before an agent exists (new workspace/tab prompt). */
export interface DraftCommandConfig {
  provider: string;
  cwd: string;
  model?: string;
  modeId?: string;
  thinkingOptionId?: string;
}
export type CommandListSource =
  | { kind: "agent"; agentId: string }
  | { kind: "draft"; config: DraftCommandConfig };
export interface CompletionPort {
  commands(source: CommandListSource): Promise<SlashCommand[]>;
  files(cwd: string, query: string): Promise<FileEntry[]>;
  /** A completion session starts for this source; a caching port drops answers from earlier ones. */
  opened?(source: CommandListSource): void;
}
export interface TerminalStreamPort {
  /** `onExit` runs as soon as the terminal's process exits cleanly, before the daemon's lists catch up. */
  observe(
    id: string,
    receive: (event: TerminalStreamEvent) => void,
    onError: (error: unknown) => void,
    onExit?: () => void,
  ): { ready: Promise<void>; close(): Promise<void> };
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
}
export interface DirectoryPort {
  list(
    directory: string,
  ): Promise<readonly { name: string; kind: "file" | "directory" }[]>;
}

export type AgentTimelinePage = Awaited<
  ReturnType<PaseoAgentHandle["timeline"]["refetch"]>
>;
export type TimelineCursor = NonNullable<AgentTimelinePage["endCursor"]>;
export type ProviderSubagent = ProviderSubagentDescriptorPayload;

export type ProviderSubagentUpdate = Extract<
  SessionOutboundMessage,
  { type: "agent.provider_subagents.update" }
>["payload"];
type TimelinePayload = Extract<
  SessionOutboundMessage,
  { type: "agent.provider_subagents.timeline.get.response" }
>["payload"];
export type ProviderSubagentTimelinePage = Pick<
  TimelinePayload,
  | "epoch"
  | "error"
  | "reset"
  | "staleCursor"
  | "gap"
  | "hasOlder"
  | "hasNewer"
  | "startCursor"
  | "endCursor"
  | "window"
> & {
  rows: readonly Pick<
    TimelinePayload["rows"][number],
    "seq" | "seqStart" | "seqEnd" | "timestamp" | "item" | "sourceSeqRanges"
  >[];
};
export type ProviderSnapshotEntry =
  PaseoProviderSnapshotResult["entries"][number];
/** The daemon's provider snapshot (`providersSnapshot`, checked at connect). */
export interface ProviderCatalogPort {
  snapshot(): Promise<readonly ProviderSnapshotEntry[]>;
  /** Asks the daemon to detect providers again; changes arrive through `observe`. */
  refresh(): Promise<void>;
  /** Pushed snapshots; the returned stop resolves once the daemon released it. */
  observe(
    handler: (entries: readonly ProviderSnapshotEntry[]) => void,
  ): () => Promise<void>;
}
export type AgentBackgroundWorkItem = PaseoAgentBackgroundWorkItem;
export interface BackgroundWorkObserver {
  snapshot(): void;
  update(agentId: string, items: readonly AgentBackgroundWorkItem[]): void;
  error(error: unknown): void;
}
/** Running background work of agents (`agentBackgroundWork`; stop needs `agentBackgroundWorkStop`). */
export interface BackgroundWorkPort {
  canStop: boolean;
  list(agentId: string): Promise<readonly AgentBackgroundWorkItem[]>;
  observe(observer: BackgroundWorkObserver): () => Promise<void>;
  stop(agentId: string, item: AgentBackgroundWorkItem): Promise<void>;
}
/** The host may have done what was asked, but its answer never came. */
export class UnansweredError extends Error {
  override name = "UnansweredError";
}
/** Messages the host holds for an agent until its turn ends (`agentMessageQueue` and `nonAgentMessageQueue`). */
export interface AgentQueuePort {
  /** The queue now and after each change, across reconnects. Throws when the host is disconnected. */
  observe(
    agentId: string,
    observer: {
      update(state: PaseoAgentQueueState): void;
      error(error: unknown): void;
    },
  ): () => void;
  /** The host takes a message of one id only once. Requests reject with `UnansweredError` when it may have acted. */
  enqueue(agentId: string, text: string, extras: MessageExtras): Promise<void>;
  withdraw(agentId: string, id: string): Promise<PaseoAgentQueueWithdrawResult>;
  /**
   * Whether the message shows up in the queue, or already in the agent's history: as far back
   * as `queuedAt`, or only recently without it.
   */
  find(
    agentId: string,
    id: string,
    queuedAt?: string,
  ): Promise<"queued" | "sent" | "missing">;
  /** Sends the message, and all before it, now: into the running turn or replacing it. */
  promote(
    agentId: string,
    id: string,
    behavior: "steer" | "interrupt",
  ): Promise<PaseoAgentQueuePromoteResult>;
}
export interface ProviderSubagentPort {
  list(parentAgentId: string): Promise<ProviderSubagent[]>;
  observe(handler: (update: ProviderSubagentUpdate) => void): () => void;
  timeline(
    parentAgentId: string,
    subagentId: string,
    options: {
      direction: "tail" | "before" | "after";
      limit: number;
      cursor?: TimelineCursor;
    },
  ): Promise<ProviderSubagentTimelinePage>;
}

export type RewindMode = "conversation" | "files" | "both";
/** Daemon-side matches across the whole history, oldest first (seq of each matching message). */
export interface TimelineSearchResult {
  epoch: string;
  seqs: readonly number[];
  /** More matches exist than were collected. */
  truncated: boolean;
}
export interface TimelinePrompt {
  seq: number;
  timestamp: string;
  preview: string;
}
export interface TimelinePromptIndex {
  epoch: string;
  prompts: readonly TimelinePrompt[];
}
type ForkContextPayload = Extract<
  SessionOutboundMessage,
  { type: "agent.fork_context.response" }
>["payload"];
export type ForkAttachment = NonNullable<ForkContextPayload["attachment"]>;
/** Agent operations gated on `server_info.features`; each is null when the daemon lacks it. */
export interface AgentFeaturesPort {
  /** `agentHistorySearch` */
  search:
    | ((agentId: string, query: string) => Promise<TimelineSearchResult>)
    | null;
  /** `agentTimelinePromptIndex` */
  prompts: ((agentId: string) => Promise<TimelinePromptIndex>) | null;
  /** `rewind` */
  rewind:
    | ((agentId: string, messageId: string, mode: RewindMode) => Promise<void>)
    | null;
  /** `agentForkContext` and `agentForkContextCursor`; a null boundary forks the whole chat. */
  forkContext:
    | ((
        agentId: string,
        boundary: TimelineCursor | null,
      ) => Promise<ForkAttachment>)
    | null;
  /** `agentThinkingUpdate`; resolves to the provider's notice, if any. */
  setThinking:
    | ((agentId: string, optionId: string) => Promise<string | null>)
    | null;
}
/** Text files on the daemon host: a prompt edited in an editor terminal there travels through one. */
export interface HostFilesPort {
  /** The file's text; null when it does not exist. */
  read(cwd: string, path: string): Promise<string | null>;
  remove(cwd: string, path: string): Promise<void>;
}
/** A file's bytes as the daemon host reports them. */
export interface FileContent {
  bytes: Uint8Array;
  /** The daemon's guess, such as `image/png` or `text/plain`. */
  mime: string;
}
export interface FileReadOptions {
  maxBytes: number;
  /** Bounds the whole transfer; 0 waits as long as the connection lives. Daemon default when absent. */
  timeoutMs?: number;
}
/** Whole files from the daemon host: a baseline request, no feature flag. */
export interface FileContentPort {
  /** `path` is absolute or `~/…`. Rejects when the file is missing or larger than `maxBytes`. */
  read(path: string, options: FileReadOptions): Promise<FileContent>;
}
/** `FileContentPort` on the host that owns an agent. */
export interface AgentFilesPort {
  read(
    agentId: string,
    path: string,
    options: FileReadOptions,
  ): Promise<FileContent>;
}
/** A checkout's git state; `baseRef` is the daemon-reported default or comparison branch. */
export interface CheckoutState {
  branch: string | null;
  dirty: boolean;
  baseRef: string | null;
}
/** Git operations on a host's checkouts: baseline daemon requests. */
export interface CheckoutPort {
  status(cwd: string): Promise<CheckoutState>;
  switchBranch(cwd: string, branch: string): Promise<void>;
  /** Renames the branch `cwd` has checked out. */
  renameBranch(cwd: string, branch: string): Promise<void>;
  /** Stashes tracked and untracked changes under `label`. */
  stash(cwd: string, label: string): Promise<void>;
  /** Applies and drops the stash saved under `label`; stashes are shared across worktrees. */
  unstash(cwd: string, label: string): Promise<void>;
  push(cwd: string): Promise<void>;
}
/** Project registry operations; `add` and `remove` are null when the daemon lacks `projectAdd` / `projectRemove`. */
export interface ProjectPort {
  add: ((cwd: string) => Promise<PaseoProject>) | null;
  remove: ((projectId: string) => Promise<void>) | null;
  /** Directories on the host matching `query`, best first. */
  directories(query: string): Promise<string[]>;
}
/** What the window shows of a daemon connection beyond its state. */
export interface HostInfoPort {
  /** `server_info.version`; null while disconnected or unreported. */
  version(): string | null;
  /** Retries a dropped connection now instead of after the client's backoff. */
  reconnect(): void;
}
/** The client's connection state, with the retry details the public type leaves out. */
export type HostConnectionState =
  | Exclude<ConnectionState, { status: "disconnected" }>
  | {
      status: "disconnected";
      reason?: string;
      /** When the client library retries; absent once it stopped retrying. */
      nextRetryAt?: string;
      failureCode?: string;
    };
/** A label catalog listing: a full `snapshot`, or the `changes` after a sync cursor. */
export type WorkspaceLabelList = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.list.response" }
>["payload"];
/** One pushed catalog change, numbered `seq` within `generation`. */
export type WorkspaceLabelChange = Extract<
  SessionOutboundMessage,
  { type: "workspace.label.update" }
>["payload"];
export interface WorkspaceLabelCursor {
  generation: string;
  afterSeq: number;
}
export interface WorkspaceLabelObserver {
  list(payload: WorkspaceLabelList): void;
  change(change: WorkspaceLabelChange): void;
  error(error: unknown): void;
}
/** A host's workspace label catalog (`workspaceLabels`). */
export interface WorkspaceLabelPort {
  /** The whole catalog, or only what changed after `sync`. */
  list(sync?: WorkspaceLabelCursor): Promise<WorkspaceLabelList>;
  /** The catalog snapshot (again after each reconnect), then its changes; stop resolves once released. */
  observe(observer: WorkspaceLabelObserver): () => Promise<void>;
  /** Assigns or unassigns a label, creating it when the catalog lacks it; resolves to the workspace's labels. */
  setAssignment(input: {
    workspaceId: string;
    label: WorkspaceLabelDefinition;
    assigned: boolean;
  }): Promise<readonly string[]>;
  /** Renames and/or recolors in one request; omitted fields are left alone. */
  update(input: WorkspaceLabelEdit): Promise<WorkspaceLabelDefinition>;
  /** How many workspaces deleting the label would unassign. */
  inspectDelete(name: string): Promise<number>;
  /** Deletes the label; resolves to how many workspaces lost it. */
  delete(name: string): Promise<number>;
}
export interface WorkspaceLabelEdit {
  name: string;
  newName?: string;
  color?: WorkspaceLabelDefinition["color"];
}

export type { AgentAttachment, ForgeSearchItem };
/** What a message carries besides its text. */
export interface MessageExtras {
  /** The timeline repeats it as the prompt's `clientMessageId`. */
  messageId: string;
  attachments: AgentAttachment[];
}
/** Gets a message's extras ready (uploads its files) as part of sending it. */
export type PrepareExtras = () => Promise<MessageExtras>;
/** A file of this machine, before it is uploaded. */
export interface UploadCandidate {
  fileName: string;
  size: number;
  /** Sent for the model to look at, rather than as a file the agent can read. */
  image: boolean;
}
export interface UploadFile extends Omit<UploadCandidate, "size"> {
  mimeType: string;
  bytes: Uint8Array;
}
/** Prompt attachments on one host. */
export interface AttachmentPort {
  /** Why the host would not take the file; null when it would. */
  refusal(file: UploadCandidate): string | null;
  upload(file: UploadFile): Promise<UploadedFileAttachment>;
  /** Issues and pull requests of the repository checked out at `cwd`. */
  searchForge(cwd: string, query: string): Promise<ForgeSearchItem[]>;
}
/** `AttachmentPort` on the host that owns an agent. */
export interface AgentAttachmentsPort {
  refusal(agentId: string, file: UploadCandidate): string | null;
  upload(agentId: string, file: UploadFile): Promise<UploadedFileAttachment>;
  searchForge(
    agentId: string,
    cwd: string,
    query: string,
  ): Promise<ForgeSearchItem[]>;
}
