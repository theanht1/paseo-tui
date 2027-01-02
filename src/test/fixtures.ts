import type {
  PaseoAgent,
  PaseoAgentListResult,
  PaseoTerminalSubscription,
} from "@getpaseo/client";
import type { AgentTimelinePage } from "../connection/ports.js";
import type {
  TimelineSnapshot,
  TimelineStore,
} from "../state/timeline-store.js";

/** A terminal handle's `subscribe` for tests that never stream through it. */
export function idleSubscription(): PaseoTerminalSubscription {
  return Object.assign(() => {}, {
    ready: Promise.resolve(),
    release: async () => {},
  });
}

export function agent(
  id: string,
  overrides: Partial<PaseoAgent> = {},
): PaseoAgent {
  return {
    id,
    provider: "codex",
    cwd: "/project",
    workspaceId: "workspace",
    model: null,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    lastUserMessageAt: null,
    status: "idle",
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: id,
    labels: {},
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    ...overrides,
  };
}
export function listSnapshot(
  agents: PaseoAgent[],
): PaseoAgentListResult & { subscriptionId: string } {
  return {
    requestId: "list",
    subscriptionId: "subscription",
    entries: agents.map((value) => ({
      agent: value,
      project: {
        projectKey: "project",
        projectName: "Project",
        checkout: {
          cwd: value.cwd,
          isGit: false,
          currentBranch: null,
          remoteUrl: null,
          worktreeRoot: null,
          isPaseoOwnedWorktree: false,
          mainRepoRoot: null,
        },
      },
    })),
    pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
  };
}
export function page(
  seqs: number[],
  overrides: Partial<AgentTimelinePage> = {},
): AgentTimelinePage {
  const maxSeq = seqs.at(-1) ?? 0;
  const minSeq = seqs[0] ?? 0;
  return {
    requestId: "tail",
    agentId: "a",
    agent: null,
    direction: "tail",
    projection: "canonical",
    epoch: "epoch",
    reset: false,
    staleCursor: false,
    gap: false,
    window: { minSeq, maxSeq, nextSeq: maxSeq + 1 },
    startCursor: { epoch: "epoch", seq: minSeq },
    endCursor: { epoch: "epoch", seq: maxSeq },
    hasOlder: false,
    hasNewer: false,
    error: null,
    entries: seqs.map((seq) => ({
      seqStart: seq,
      seqEnd: seq,
      timestamp: "2026-11-03T00:00:00Z",
      provider: "codex",
      item: { type: "assistant_message", text: String(seq) },
      sourceSeqRanges: [],
      collapsed: [],
    })),
    ...overrides,
  };
}

/** An inert timeline store; tests tell instances apart by identity. */
export function timelineStore(
  overrides: Partial<TimelineStore> = {},
): TimelineStore {
  const snapshot: TimelineSnapshot = {
    status: "closed",
    epoch: null,
    error: null,
    rows: [],
    turn: { kind: "idle" },
    pendingPermissions: [],
    lastActionError: null,
    lastNotice: null,
  };
  return {
    open: async () => {},
    close: () => {},
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
    send: async () => null,
    arrived: () => false,
    clearActionError: () => {},
    steer: async () => {},
    interrupt: async () => {},
    respond: async () => {},
    cancel: async () => {},
    stop: async () => {},
    setMode: async () => {},
    setModel: async () => {},
    setFeature: async () => {},
    rename: async () => {},
    archive: async () => {},
    search: null,
    reveal: null,
    prompts: null,
    rewind: null,
    fork: null,
    setThinking: null,
    older: null,
    ...overrides,
  };
}
/** Project operations for WorkspaceActions fakes in tests that don't touch projects. */
export const NO_TRANSFER_API = {
  checkout: {
    status: async (): Promise<never> => {
      throw Error("Unexpected checkout");
    },
    switchBranch: async (): Promise<never> => {
      throw Error("Unexpected checkout");
    },
    renameBranch: async (): Promise<never> => {
      throw Error("Unexpected checkout");
    },
    stash: async (): Promise<never> => {
      throw Error("Unexpected checkout");
    },
    unstash: async (): Promise<never> => {
      throw Error("Unexpected checkout");
    },
    push: async (): Promise<never> => {
      throw Error("Unexpected checkout");
    },
  },
  forkContext: null,
  files: null,
  archives: {
    archive: async () => ({ kind: "archived" as const, leftBehind: null }),
    inspect: null,
    undo: null,
  },
};
export const NO_PROJECT_ACTIONS = {
  checkout: (): never => {
    throw Error("Unexpected checkout");
  },
  hostId: () => null,
  forkChat: async (): Promise<never> => {
    throw Error("Unexpected forkChat");
  },
  createWorktree: async (): Promise<never> => {
    throw Error("Unexpected createWorktree");
  },
  directories: async (): Promise<string[]> => [],
  readHostFile: async (): Promise<never> => {
    throw Error("Unexpected readHostFile");
  },
  removeHostFile: async (): Promise<never> => {
    throw Error("Unexpected removeHostFile");
  },
  addProject: async (): Promise<never> => {
    throw Error("Unexpected addProject");
  },
  removeProject: async (): Promise<never> => {
    throw Error("Unexpected removeProject");
  },
  inspectArchive: async () => ({ warned: [], unchecked: [], offline: [] }),
  archiveWorkspace: async () => ({
    kind: "archived" as const,
    leftBehind: null,
  }),
  canUndoArchive: () => false,
  undoArchive: async (): Promise<never> => {
    throw Error("Unexpected undoArchive");
  },
  supportsNoProject: () => false,
  createProjectlessWorkspace: async (): Promise<never> => {
    throw Error("Unexpected createProjectlessWorkspace");
  },
};
