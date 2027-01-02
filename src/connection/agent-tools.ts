import type { PaseoAgent, PaseoAgentHandle, PaseoApi } from "@getpaseo/client";
import type { AgentProfile as WireAgentProfile } from "@getpaseo/protocol/messages";
import { answered } from "./unanswered.js";

/** A saved provider, model, mode and thinking choice, kept in the host's daemon config. */
export type AgentProfile = WireAgentProfile;
export type AgentOptions = Record<string, unknown>;
export interface ProviderSwitchTarget {
  provider: string;
  /** Null uses the provider's default. */
  model: string | null;
  modeId: string | null;
  thinkingOptionId?: string;
  options?: AgentOptions;
}
type ApplyConfig = Parameters<PaseoAgentHandle["applyConfig"]>[0];
/** Settings for a running agent; what is left out stays as it is. */
export type AgentConfigChange = Pick<
  ApplyConfig,
  "model" | "modeId" | "thinkingOptionId" | "options"
>;
type SessionList = Awaited<
  ReturnType<PaseoApi["agents"]["listRecentProviderSessions"]>
>;
/** A session a provider saved that no agent holds. */
export type ProviderSession = SessionList["entries"][number];
export interface ProviderSessionPage {
  entries: readonly ProviderSession[];
  alreadyImported: number;
  providerErrors: readonly { provider: string; message: string }[];
}
export interface AgentProfilesPort {
  list(): Promise<readonly AgentProfile[]>;
  /** Edits the host's current list; edits run one after the other. */
  update(
    change: (current: readonly AgentProfile[]) => readonly AgentProfile[],
  ): Promise<void>;
  /** Resolves with the provider's notice about how the change takes effect. */
  apply(
    agentId: string,
    change: AgentConfigChange,
    expectedProvider: string,
  ): Promise<string | null>;
}
export interface SessionImportPort {
  /** A directory lists only its own sessions; null lists the whole host's. */
  list(cwd: string | null, query: string): Promise<ProviderSessionPage>;
  /** Without a workspace, the agent joins the one open on its directory or gets a new one. */
  import(
    session: ProviderSession,
    workspaceId: string | null,
  ): Promise<PaseoAgent>;
}
/** One host's agent operations; a null one is unsupported by its daemon. */
export interface AgentToolsPort {
  reload(agentId: string): Promise<void>;
  archiveAgent(agentId: string): Promise<void>;
  /** Switches without a prompt (`imperativeProviderSwitch`). */
  switchProvider:
    | ((
        agentId: string,
        target: ProviderSwitchTarget,
        activeTurn: "reject" | "interrupt",
      ) => Promise<void>)
    | null;
  /** Switches when this message leaves the queue, and runs it there (`providerSwitching`). */
  switchWithMessage:
    | ((
        agentId: string,
        target: ProviderSwitchTarget,
        text: string,
      ) => Promise<void>)
    | null;
  profiles: AgentProfilesPort | null;
  sessions: SessionImportPort | null;
  /** Archives finished provider subagents; resolves with the ids it skipped (still running). */
  archiveSubagents:
    | ((
        parentAgentId: string,
        subagentIds: readonly string[],
      ) => Promise<readonly string[]>)
    | null;
}

export interface AgentToolsFeatures {
  providerSwitching?: boolean | undefined;
  imperativeProviderSwitch?: boolean | undefined;
  agentMessageQueue?: boolean | undefined;
  nonAgentMessageQueue?: boolean | undefined;
  agentProfiles?: boolean | undefined;
  agentConfigApply?: boolean | undefined;
  importSessionSearch?: boolean | undefined;
  importSessionWorkspaceTarget?: boolean | undefined;
  providerSubagentArchive?: boolean | undefined;
}
type ConfigPatch = Parameters<PaseoApi["config"]["patch"]>[0];
/** The parts of the SDK these operations use. */
export interface AgentToolsApi {
  agents: {
    ref(agentId: string): Pick<
      PaseoAgentHandle,
      "reload" | "switchProvider" | "send" | "applyConfig" | "archive"
    > & {
      providerSubagents: Pick<PaseoAgentHandle["providerSubagents"], "archive">;
    };
    listRecentProviderSessions: PaseoApi["agents"]["listRecentProviderSessions"];
    import(
      options: Parameters<PaseoApi["agents"]["import"]>[0],
    ): Promise<Pick<PaseoAgentHandle, "current">>;
  };
  config: {
    get(): Promise<{
      config: { agentProfiles?: readonly AgentProfile[] | undefined };
    }>;
    patch(config: ConfigPatch): Promise<unknown>;
  };
}

const SESSION_LIMIT = 50;

function profilesPort(api: AgentToolsApi): AgentProfilesPort {
  let last: Promise<unknown> = Promise.resolve();
  async function list() {
    return (await api.config.get()).config.agentProfiles ?? [];
  }
  return {
    list,
    update(change) {
      const edit = last
        .catch(() => {})
        .then(async () => {
          const current = await list();
          const next = change(current);
          if (next !== current)
            await api.config.patch({ agentProfiles: [...next] });
        });
      last = edit;
      return edit;
    },
    async apply(agentId, change, expectedProvider) {
      const { notice } = await api.agents
        .ref(agentId)
        .applyConfig(change, { expectedProvider });
      return notice?.message ?? null;
    },
  };
}
function sessionsPort(api: AgentToolsApi): SessionImportPort {
  return {
    async list(cwd, query) {
      const result = await api.agents.listRecentProviderSessions({
        ...(cwd === null ? {} : { cwd }),
        ...(query.trim() ? { query: query.trim() } : {}),
        limit: SESSION_LIMIT,
      });
      return {
        entries: result.entries,
        alreadyImported: result.filteredAlreadyImportedCount ?? 0,
        providerErrors: result.providerErrors ?? [],
      };
    },
    async import({ providerId, providerHandleId, cwd }, workspaceId) {
      const agent = (
        await api.agents.import({
          providerId,
          providerHandleId,
          cwd,
          ...(workspaceId === null ? {} : { workspaceId }),
        })
      ).current();
      if (!agent)
        throw Error("The host imported the session but sent no agent");
      return agent;
    },
  };
}
export function createAgentTools(
  features: AgentToolsFeatures | undefined,
  api: AgentToolsApi,
): AgentToolsPort {
  return {
    async reload(agentId) {
      await api.agents.ref(agentId).reload();
    },
    async archiveAgent(agentId) {
      await api.agents.ref(agentId).archive();
    },
    switchProvider:
      features?.imperativeProviderSwitch === true
        ? async (agentId, target, activeTurnBehavior) => {
            await api.agents
              .ref(agentId)
              .switchProvider({ ...target, activeTurnBehavior });
          }
        : null,
    switchWithMessage:
      features?.providerSwitching === true &&
      features.agentMessageQueue === true &&
      features.nonAgentMessageQueue === true
        ? (agentId, providerSwitch, text) =>
            answered(
              api.agents
                .ref(agentId)
                .send(text, { activeTurnBehavior: "queue", providerSwitch }),
            )
        : null,
    profiles:
      features?.agentProfiles === true && features.agentConfigApply === true
        ? profilesPort(api)
        : null,
    sessions:
      features?.importSessionSearch === true &&
      features.importSessionWorkspaceTarget === true
        ? sessionsPort(api)
        : null,
    archiveSubagents:
      features?.providerSubagentArchive === true
        ? async (parentAgentId, subagentIds) => {
            const { skippedIds } = await api.agents
              .ref(parentAgentId)
              .providerSubagents.archive({ subagentIds: [...subagentIds] });
            return skippedIds;
          }
        : null,
  };
}
