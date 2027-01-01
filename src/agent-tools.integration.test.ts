import { afterEach, beforeEach, expect, inject, it } from "vitest";
import { type Connection, connect } from "./connection/connect.js";
import { createSession } from "./session.js";
import {
  profileConfigChange,
  profileFromAgent,
  removeProfile,
} from "./ui/agent/agent-profiles.js";
import { toBlocks } from "./ui/timeline/blocks.js";

let connection: Connection;
let session: ReturnType<typeof createSession>;
const created: string[] = [];

beforeEach(async () => {
  connection = await connect({
    kind: "host",
    connection: inject("daemonHost"),
  });
  session = createSession(connection);
  await session.agents.load();
});
/** Files share one daemon, and others expect only the mock provider on it. */
async function setTwin(enabled: boolean) {
  await connection.api.config.patch({
    providers: {
      "mock-twin": { extends: "mock", label: "Mock twin", enabled },
    },
  });
  await expect
    .poll(
      async () =>
        (await session.agentsPort.providers()).some(
          ({ id, available }) => id === "mock-twin" && available,
        ),
      { timeout: 15000 },
    )
    .toBe(enabled);
}
afterEach(async () => {
  for (const id of created.splice(0))
    await connection.api.agents.ref(id).archive();
  await session.close();
  await connection.close();
});
async function createAgent(reply: string) {
  const agent = (
    await connection.api.agents.create({
      cwd: process.cwd(),
      config: {
        provider: "mock/ten-second-stream",
        featureValues: {
          mockStreamingAssistantResponse: reply,
          mockStreamingAssistantIntervalMs: 20,
        },
      },
    })
  ).current();
  if (!agent) throw Error("Agent created but no snapshot");
  created.push(agent.id);
  return agent;
}
function listed(id: string) {
  return session.agents
    .getSnapshot()
    .groups.flatMap((group) => group.agents)
    .find((agent) => agent.id === id);
}

it("reloads an agent mid-turn and shows its chat again", async () => {
  const agent = await createAgent("A long response ".repeat(200));
  const held = session.timelines.acquire(agent);
  const text = () =>
    toBlocks(held.store.getSnapshot().rows)
      .map((block) => ("text" in block ? block.text : ""))
      .join("\n");
  await expect
    .poll(() => held.store.getSnapshot().status, { timeout: 10000 })
    .toBe("ready");
  await held.store.send("start streaming");
  await expect.poll(text, { timeout: 10000 }).toContain("A long response");
  await session.agentTools.reload(agent.id);
  session.timelines.rebind((candidate) => candidate.id === agent.id);
  await expect
    .poll(() => held.store.getSnapshot().turn.kind, { timeout: 10000 })
    .toBe("idle");
  await expect.poll(text, { timeout: 10000 }).toContain("start streaming");
  const before = held.store.getSnapshot().rows.length;
  await held.store.send("start streaming");
  await expect
    .poll(() => held.store.getSnapshot().rows.length, { timeout: 10000 })
    .toBeGreaterThan(before + 1);
  held.release();
}, 40000);

it("saves a profile from an agent, applies it to another, and removes it", async () => {
  const { profiles } = session.agentTools;
  if (!profiles) throw Error("No profiles on this daemon");
  const source = await createAgent("ok");
  const profile = {
    ...profileFromAgent(source, "profile-test", "Tester"),
    modeId: "approval-test",
  };
  await profiles.update((list) => [...list, profile]);
  expect(await session.agentsPort.profiles?.()).toMatchObject([
    { id: "profile-test", name: "Tester", provider: "mock" },
  ]);
  const agent = await createAgent("ok");
  const change = profileConfigChange(profile, agent);
  if (!change) throw Error("The profile changes nothing");
  await profiles.apply(agent.id, change, "mock");
  await expect
    .poll(() => listed(agent.id)?.currentModeId, { timeout: 10000 })
    .toBe("approval-test");
  await expect(profiles.apply(agent.id, change, "codex")).rejects.toThrow();
  await profiles.update((list) => removeProfile(list, "profile-test"));
  expect(await profiles.list()).toEqual([]);
}, 30000);

it("switches a chat's provider at once and with a queued message, and marks it in the chat", async () => {
  await setTwin(true);
  const agent = await createAgent("ok");
  const held = session.timelines.acquire(agent);
  const texts = () =>
    toBlocks(held.store.getSnapshot().rows).flatMap((block) =>
      block.kind === "notice" ? [block.text] : [],
    );
  const { switchProvider, switchWithMessage } = session.agentTools;
  if (!switchProvider || !switchWithMessage) throw Error("Cannot switch");
  const target = { model: null, modeId: null };
  await switchProvider(
    agent.id,
    { ...target, provider: "mock-twin" },
    "reject",
  );
  await expect
    .poll(() => listed(agent.id)?.provider, { timeout: 10000 })
    .toBe("mock-twin");
  await expect
    .poll(() => texts().at(-1), { timeout: 10000 })
    .toMatch(/Switched from mock\S* to mock-twin/);
  await switchWithMessage(
    agent.id,
    { ...target, provider: "mock" },
    "emit synthetic turn failure",
  );
  await expect
    .poll(() => listed(agent.id)?.provider, { timeout: 10000 })
    .toBe("mock");
  await expect
    .poll(() => texts().at(-1), { timeout: 10000 })
    .toMatch(/Switched from mock-twin\S* to mock/);
  held.release();
  await setTwin(false);
}, 60000);

it("lists a directory's provider sessions, and archives no subagent it does not know", async () => {
  const { sessions, archiveSubagents } = session.agentTools;
  expect(await sessions?.list(process.cwd(), "anything")).toMatchObject({
    entries: [],
  });
  const agent = await createAgent("ok");
  await expect(archiveSubagents?.(agent.id, ["nope"])).resolves.toEqual([]);
}, 30000);
