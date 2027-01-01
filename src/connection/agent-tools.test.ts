import { expect, it } from "vitest";
import { agent } from "../test/fixtures.js";
import {
  type AgentProfile,
  type AgentToolsApi,
  createAgentTools,
} from "./agent-tools.js";

const ALL = {
  providerSwitching: true,
  imperativeProviderSwitch: true,
  agentMessageQueue: true,
  nonAgentMessageQueue: true,
  agentProfiles: true,
  agentConfigApply: true,
  importSessionSearch: true,
  importSessionWorkspaceTarget: true,
  providerSubagentArchive: true,
};
function profile(id: string): AgentProfile {
  return { id, name: id, provider: "codex" };
}
function fakeApi() {
  const calls: unknown[][] = [];
  let profiles: AgentProfile[] = [profile("a")];
  const api: AgentToolsApi = {
    agents: {
      ref: (id) => ({
        async reload() {
          calls.push(["reload", id]);
          return null;
        },
        async archive() {
          calls.push(["archive", id]);
          return { archivedAt: "now" };
        },
        async switchProvider(options) {
          calls.push(["switch", id, options]);
          return { agent: agent(id) };
        },
        async send(text, options) {
          calls.push(["send", id, text, options]);
        },
        async applyConfig(patch, options) {
          calls.push(["apply", id, patch, options]);
          return { notice: { type: "info", message: "From the next turn" } };
        },
        providerSubagents: {
          async archive(options) {
            calls.push(["archiveSubagents", id, options]);
            return { archived: [], skippedIds: ["busy"] };
          },
        },
      }),
      async listRecentProviderSessions(options) {
        calls.push(["sessions", options]);
        return { entries: [] };
      },
      async import(options) {
        calls.push(["import", options]);
        return { current: () => agent("imported") };
      },
    },
    config: {
      async get() {
        const read = profiles;
        await Promise.resolve();
        return { config: { agentProfiles: read } };
      },
      async patch({ agentProfiles }) {
        await Promise.resolve();
        profiles = agentProfiles ?? [];
      },
    },
  };
  return { api, calls, profiles: () => profiles };
}

it("offers only the operations the daemon advertises", () => {
  const { api } = fakeApi();
  const old = createAgentTools(
    { ...ALL, imperativeProviderSwitch: false, providerSubagentArchive: false },
    api,
  );
  expect(old.switchProvider).toBeNull();
  expect(old.archiveSubagents).toBeNull();
  expect(old.switchWithMessage).not.toBeNull();
  const none = createAgentTools(undefined, api);
  expect([
    none.switchWithMessage,
    none.profiles,
    none.sessions,
    none.archiveSubagents,
  ]).toEqual([null, null, null, null]);
});

it("switches at once, or with a queued message", async () => {
  const { api, calls } = fakeApi();
  const tools = createAgentTools(ALL, api);
  const target = { provider: "claude", model: null, modeId: "plan" };
  await tools.switchProvider?.("a", target, "interrupt");
  await tools.switchWithMessage?.("a", target, "go on");
  expect(calls).toEqual([
    ["switch", "a", { ...target, activeTurnBehavior: "interrupt" }],
    [
      "send",
      "a",
      "go on",
      { activeTurnBehavior: "queue", providerSwitch: target },
    ],
  ]);
});

it("applies overlapping profile edits on top of each other, and goes on after a failed one", async () => {
  const { api, profiles } = fakeApi();
  const port = createAgentTools(ALL, api).profiles;
  const results = await Promise.allSettled([
    port?.update((current) => [...current, profile("b")]),
    port?.update(() => {
      throw Error("This profile no longer exists");
    }),
    port?.update((current) => [...current, profile("c")]),
  ]);
  expect(results.map((result) => result.status)).toEqual([
    "fulfilled",
    "rejected",
    "fulfilled",
  ]);
  expect(profiles().map(({ id }) => id)).toEqual(["a", "b", "c"]);
});

it("applies a config only on the expected provider and passes the notice on", async () => {
  const { api, calls } = fakeApi();
  const port = createAgentTools(ALL, api).profiles;
  await expect(port?.apply("a", { model: "best" }, "codex")).resolves.toBe(
    "From the next turn",
  );
  expect(calls).toEqual([
    ["apply", "a", { model: "best" }, { expectedProvider: "codex" }],
  ]);
});

it("lists and imports provider sessions, for a workspace or by directory", async () => {
  const { api, calls } = fakeApi();
  const port = createAgentTools(ALL, api).sessions;
  await port?.list("/repo", " fix ");
  await port?.list(null, "");
  const session = {
    providerId: "codex",
    providerLabel: "Codex",
    providerHandleId: "h",
    cwd: "/repo",
    title: null,
    firstPromptPreview: null,
    lastPromptPreview: null,
    lastActivityAt: "2026-11-01T00:00:00Z",
  };
  await port?.import(session, "one");
  await port?.import(session, null);
  const chosen = { providerId: "codex", providerHandleId: "h", cwd: "/repo" };
  expect(calls).toEqual([
    ["sessions", { cwd: "/repo", query: "fix", limit: 50 }],
    ["sessions", { limit: 50 }],
    ["import", { ...chosen, workspaceId: "one" }],
    ["import", chosen],
  ]);
});
