import type { ProviderSubagentDescriptorPayload } from "@getpaseo/protocol/messages";
import { expect, it } from "vitest";
import type { ProviderSubagentUpdate } from "../connection/ports.js";
import { createProviderSubagentStore } from "../state/provider-subagents.js";
import {
  agents,
  rowText,
  settle,
  settleUntil,
  setup,
} from "../test/app-harness.js";
import { FakeAgentTools } from "../test/fake-agent-tools.js";
import { agent } from "../test/fixtures.js";
import type { AppProps } from "./App.js";

const task: ProviderSubagentDescriptorPayload = {
  id: "task",
  parentAgentId: "alpha",
  provider: "claude",
  title: "Explore",
  description: "Find the parser",
  status: "completed",
  createdAt: "2026-11-03T00:00:05Z",
  updatedAt: "2026-11-03T00:00:05Z",
  toolCallId: null,
};
async function start(
  tools: FakeAgentTools,
  extra: Partial<AppProps> = {},
  reply: () => string = () => "there",
) {
  const harness = await setup(
    agents,
    24,
    false,
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    { agentTools: tools, ...extra },
    () => [{ type: "assistant_message", text: reply() }],
  );
  async function press(...keys: string[]) {
    for (const key of keys) {
      harness.app.stdin.write(key);
      await settle();
    }
  }
  await press("\r");
  return { ...harness, press };
}

it("reloads the agent and shows its chat as the daemon has it afterwards", async () => {
  const tools = new FakeAgentTools();
  let reply = "before the reload";
  const { app, ports, press } = await start(tools, {}, () => reply);
  await settleUntil(() => app.lastFrame(), "before the reload");
  expect(app.lastFrame()).toContain("before the reload");
  const old = ports.get("alpha");
  reply = "after the reload";
  await press(":", "Reload agent", "\r");
  await settleUntil(() => app.lastFrame(), "after the reload");
  expect(tools.calls).toEqual([["reload", "alpha"]]);
  expect(app.lastFrame()).toContain("after the reload");
  expect(app.lastFrame()).toContain("Reloaded agent");
  expect(old?.released).toBe(true);
});

it("asks before reloading an agent whose turn is running", async () => {
  const tools = new FakeAgentTools();
  const { app, ports, press } = await start(tools);
  ports.get("alpha")?.startTurn();
  await settle();
  await press(":", "Reload agent", "\r");
  expect(app.lastFrame()).toContain("Its running turn is interrupted");
  expect(tools.calls).toEqual([]);
  await press("y");
  expect(tools.calls).toEqual([["reload", "alpha"]]);
});

it("does not take a failed turn for a running one", async () => {
  const tools = new FakeAgentTools();
  const { ports, press } = await start(tools);
  ports.get("alpha")?.endTurn({
    type: "turn_failed",
    error: "Usage limit reached",
  });
  await settle();
  await press(":", "Reload agent", "\r");
  expect(tools.calls).toEqual([["reload", "alpha"]]);
});

it("opens an imported session in its own tab", async () => {
  const tools = new FakeAgentTools();
  tools.sessions = [
    {
      providerId: "claude",
      providerLabel: "Claude Code",
      providerHandleId: "session-1",
      cwd: "/repo/one",
      title: "Fix the parser",
      firstPromptPreview: null,
      lastPromptPreview: null,
      lastActivityAt: "2026-11-03T00:00:00Z",
    },
  ];
  const { app, test, agentsPort, press } = await start(tools);
  const imported = agent("imported", {
    title: "Fix the parser",
    cwd: "/repo/one",
    workspaceId: "one",
  });
  const sessions = tools.port.sessions;
  if (!sessions) throw Error("Missing sessions");
  tools.port.sessions = {
    ...sessions,
    async import() {
      agentsPort.handler?.({ kind: "upsert", agent: imported });
      return imported;
    },
  };
  await press(":", "Import session", "\r");
  await settleUntil(() => app.lastFrame(), "Claude Code ·");
  expect(app.lastFrame()).toContain("Fix the parser");
  await press("\r");
  await settleUntil(() => app.lastFrame(), "Imported Fix the parser");
  expect(rowText(test, "tab:agent:imported")).toContain("Fix the parser");
});

it("archives a finished subagent: its row goes, its open tab stays", async () => {
  const tools = new FakeAgentTools();
  const push: { handler: ((update: ProviderSubagentUpdate) => void) | null } = {
    handler: null,
  };
  const subagents = createProviderSubagentStore({
    list: async (parent) => (parent === "alpha" ? [task] : []),
    observe(handler) {
      push.handler = handler;
      return () => {};
    },
    timeline: async () => ({
      epoch: "e",
      error: null,
      reset: false,
      staleCursor: false,
      gap: false,
      hasOlder: false,
      hasNewer: false,
      endCursor: { epoch: "e", seq: 1 },
      window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
      rows: [
        {
          seq: 1,
          timestamp: "2026-11-03T00:00:06Z",
          item: { type: "assistant_message", text: "parser lives in src" },
        },
      ],
    }),
  });
  const { app, test, press } = await start(tools, { subagents });
  expect(app.lastFrame()).toContain("1 subagent");
  await press("s", "\r");
  await settleUntil(() => app.lastFrame(), "parser lives in src");
  await press(":", "Archive subagent", "\r");
  expect(tools.calls).toEqual([["archiveSubagents", "alpha", ["task"]]]);
  push.handler?.({
    kind: "upsert",
    subagent: { ...task, archivedAt: "2026-11-03T00:01:00Z" },
  });
  await settle();
  expect(app.lastFrame()).toContain("parser lives in src");
  expect(rowText(test, "tab:subagent:alpha:task")).toContain("Explore");
  expect(app.lastFrame()).not.toContain("1 subagent");
});
