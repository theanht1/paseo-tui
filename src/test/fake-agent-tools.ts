import type {
  AgentProfile,
  AgentToolsPort,
  ProviderSession,
} from "../connection/ports.js";
import type { CatalogMode, CatalogModel } from "../state/ports.js";
import type { AgentTools, HostTools } from "../ui/agent/agent-tools.js";
import { agent } from "./fixtures.js";

/** A host whose daemon supports every agent operation; tests null out what it lacks. */
export class FakeAgentTools implements AgentTools {
  calls: unknown[][] = [];
  stored: AgentProfile[] = [];
  sessions: ProviderSession[] = [];
  providerErrors: { provider: string; message: string }[] = [];
  alreadyImported = 0;
  skipped: string[] = [];
  error: Error | null = null;
  /** Why the host can't take requests. */
  offline: string | null = null;
  models: Record<string, CatalogModel[]> = {
    claude: [
      { id: "opus", label: "Opus", description: null, isDefault: false },
      { id: "sonnet", label: "Sonnet", description: null, isDefault: true },
    ],
    codex: [{ id: "best", label: "Best", description: null, isDefault: true }],
  };
  modes: Record<string, CatalogMode[]> = {
    claude: [
      { id: "plan", label: "Plan", description: null },
      { id: "ask", label: "Ask", description: null },
    ],
    codex: [{ id: "auto", label: "Auto", description: null }],
  };
  private async record(...call: unknown[]) {
    this.calls.push(call);
    if (this.error) throw this.error;
  }
  port: AgentToolsPort = {
    reload: (id) => this.record("reload", id),
    archiveAgent: (id) => this.record("archiveAgent", id),
    switchProvider: (id, target, activeTurn) =>
      this.record("switch", id, target, activeTurn),
    switchWithMessage: (id, target, text) =>
      this.record("switchWithMessage", id, target, text),
    profiles: {
      list: async () => this.stored,
      update: async (change) => {
        await this.record("updateProfiles");
        this.stored = [...change(this.stored)];
      },
      apply: async (id, change, provider) => {
        await this.record("apply", id, change, provider);
        return null;
      },
    },
    sessions: {
      list: async (cwd, query) => {
        await this.record("sessions", cwd, query);
        return {
          entries: this.sessions,
          alreadyImported: this.alreadyImported,
          providerErrors: this.providerErrors,
        };
      },
      import: async (session, workspaceId) => {
        await this.record("import", session.providerHandleId, workspaceId);
        return agent("imported", { cwd: session.cwd });
      },
    },
    archiveSubagents: async (parentId, ids) => {
      await this.record("archiveSubagents", parentId, ids);
      return this.skipped;
    },
  };
  private host(): HostTools {
    if (this.offline) throw Error(this.offline);
    return {
      label: "build",
      port: this.port,
      catalog: {
        providers: async () =>
          ["claude", "codex"].map((id) => ({
            id,
            label: id === "claude" ? "Claude Code" : "Codex",
            available: true,
            error: null,
            defaultModeId: id === "claude" ? "ask" : "auto",
          })),
        models: async (provider) => this.models[provider] ?? [],
        modes: async (provider) => this.modes[provider] ?? [],
        onProvidersChange: () => () => {},
      },
    };
  }
  forAgent() {
    return this.host();
  }
  forWorkspace() {
    return this.host();
  }
}
