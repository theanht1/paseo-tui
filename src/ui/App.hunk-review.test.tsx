import { expect, it } from "vitest";
import { createAgentQueues } from "../state/agent-queue.js";
import { agents, settle, settleUntil, setup } from "../test/app-harness.js";
import { idleSubscription } from "../test/fixtures.js";
import type { AppProps } from "./App.js";
import { REVIEW_PROMPT } from "./workspace/hunk-review.js";

const hunkTab = {
  id: "hunk",
  workspaceId: "one",
  cwd: "/repo/one",
  name: "hunk",
};
const terminals: AppProps["terminals"] = {
  ref: (terminal) => {
    const id = typeof terminal === "string" ? terminal : terminal.id;
    return {
      id,
      current: () => null,
      refresh: async () => null,
      write: (data: string) => data.length,
      sendKeys: () => 0,
      capture: async () => ({
        terminalId: id,
        requestId: "r",
        lines: [id === "hunk" ? "hunk review view" : "$"],
        totalLines: 1,
      }),
      rename: async () => {},
      subscribe: idleSubscription,
      kill: async () => {},
    };
  },
};

/** The app on workspace one, with Hunk open there unless `open` is false. */
async function start(
  ids: readonly string[],
  {
    diffTool = "hunk",
    open = true,
    running = false,
    extra = {},
  }: {
    diffTool?: string;
    open?: boolean;
    running?: boolean;
    extra?: Partial<AppProps>;
  } = {},
) {
  const result = await setup(
    agents
      .filter((agent) => ids.includes(agent.id))
      .map((agent) => (running ? { ...agent, status: "running" } : agent)),
    24,
    false,
    {},
    undefined,
    terminals,
    undefined,
    undefined,
    { diffTool, ...extra },
  );
  if (open) result.setTerminals([hunkTab]);
  await settle();
  async function press(...keys: string[]) {
    for (const key of keys) {
      result.app.stdin.write(key);
      await settle();
    }
  }
  await press("\r");
  await settleUntil(result.app.lastFrame, "Alpha agent");
  return { ...result, press };
}

it("gs sends the review to the workspace's agent and leaves Hunk on screen", async () => {
  const { app, ports, press } = await start(["alpha", "gamma"]);
  await press("g", "d");
  await settleUntil(app.lastFrame, "hunk review view");
  await press("\u001d", "g", "s");
  await settleUntil(app.lastFrame, "Review sent to Alpha agent");
  expect(app.lastFrame()).toContain("Review sent to Alpha agent");
  expect(app.lastFrame()).toContain("hunk review view");
  expect(ports.get("alpha")?.sent).toEqual([REVIEW_PROMPT]);
});

it("asks which agent when the workspace has several", async () => {
  const { app, ports, press } = await start(["alpha", "beta"]);
  await press("g", "s");
  expect(app.lastFrame()).toContain("Send Hunk review to");
  await press("Beta", "\r");
  await settleUntil(app.lastFrame, "Review sent to Beta agent");
  expect(ports.get("beta")?.sent).toEqual([REVIEW_PROMPT]);
  expect(ports.get("alpha")?.sent).toEqual([]);
});

it("sends to the main agent without asking in main view", async () => {
  const { app, ports, press } = await start(["alpha", "beta"]);
  await press("M", "g", "s");
  await settleUntil(app.lastFrame, "Review sent to Alpha agent");
  expect(ports.get("alpha")?.sent).toEqual([REVIEW_PROMPT]);
});

it("queues the review behind a running turn", async () => {
  const { app, ports, queuePort, press } = await start(["alpha"], {
    running: true,
  });
  await press("g", "s");
  await settleUntil(app.lastFrame, "Review queued for Alpha agent");
  expect(app.lastFrame()).toContain("Review queued for Alpha agent");
  expect(queuePort.enqueued).toEqual([["alpha", REVIEW_PROMPT]]);
  expect(ports.get("alpha")?.sent).toEqual([]);
});

it("says to update an older host instead of queueing the review", async () => {
  const { app, ports, press } = await start(["alpha"], {
    running: true,
    extra: { queues: createAgentQueues(null) },
  });
  await press("g", "s");
  const refusal =
    "Could not send the review to Alpha agent: Update this agent's host";
  await settleUntil(app.lastFrame, refusal);
  expect(app.lastFrame()).toContain(refusal);
  expect(ports.get("alpha")?.sent).toEqual([]);
});

it("is in the Command Center only when the diff tool is hunk", async () => {
  const hunk = await start(["alpha"]);
  await hunk.press("\u000b", "hunk review");
  expect(hunk.app.lastFrame()).toContain("Send Hunk review to agent");
  await hunk.press("\r");
  await settleUntil(hunk.app.lastFrame, "Review sent to Alpha agent");
  expect(hunk.ports.get("alpha")?.sent).toEqual([REVIEW_PROMPT]);

  const lazygit = await start(["alpha"], { diffTool: "lazygit" });
  await lazygit.press("\u000b", "hunk review");
  expect(lazygit.app.lastFrame()).not.toContain("Send Hunk review");
});

it("says what is missing instead of sending", async () => {
  const closed = await start(["alpha"], { open: false });
  await closed.press("g", "s");
  expect(closed.app.lastFrame()).toContain("Open Hunk with g d first");
  expect(closed.ports.get("alpha")?.sent).toEqual([]);

  const lazygit = await start(["alpha"], { diffTool: "lazygit" });
  await lazygit.press("g", "s");
  expect(lazygit.app.lastFrame()).toContain(
    "Set diffTool to hunk in the config to send reviews",
  );
  expect(lazygit.ports.get("alpha")?.sent).toEqual([]);
});
