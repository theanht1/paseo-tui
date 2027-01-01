import type { PaseoAgentQueueItem } from "@getpaseo/client";
import { beforeEach, describe, expect, it } from "vitest";
import { deferred, FakeAgent } from "../test/fake-agent-port.js";
import { FakeAgentQueuePort, queueItem } from "../test/fake-agent-queue.js";
import { agent } from "../test/fixtures.js";
import {
  type AgentQueue,
  createAgentQueues,
  submitPrompt,
} from "./agent-queue.js";
import { createTimelineRegistry } from "./timeline-registry.js";
import { createTimelineStore } from "./timeline-store.js";

const SENDING = {
  kind: "failed",
  message: "That message is already being sent",
};
const NOT_QUEUED = {
  kind: "failed",
  message: "That message is no longer queued",
};
let port: FakeAgentQueuePort;
let queues: ReturnType<typeof createAgentQueues>;
let queue: AgentQueue;
beforeEach(() => {
  port = new FakeAgentQueuePort();
  queues = createAgentQueues(port);
  queue = queues.forAgent("a");
});
function ids() {
  return queue.getSnapshot().items.map((item) => item.id);
}
/** Subscribes and delivers the host's list; returns the unsubscribe. */
function show(...items: PaseoAgentQueueItem[]) {
  const stop = queue.subscribe(() => {});
  port.push("a", { held: false, items });
  return stop;
}

describe("reading the queue", () => {
  it("observes the host only while someone is subscribed", () => {
    const stop = queue.subscribe(() => {});
    const stopOther = queue.subscribe(() => {});
    expect([...port.observing]).toEqual(["a"]);
    port.push("a", { held: true, items: [queueItem("one")] });
    expect(queue.getSnapshot()).toMatchObject({
      paused: true,
      items: [{ text: "one" }],
    });
    stop();
    stop();
    expect([...port.observing]).toEqual(["a"]);
    stopOther();
    expect([...port.observing]).toEqual([]);
    expect(queue.getSnapshot()).toEqual({
      items: [],
      paused: false,
      error: null,
    });
  });
  it("gives one queue per agent, with a snapshot that is stable between changes", () => {
    expect(queues.forAgent("a")).toBe(queue);
    expect(queues.forAgent("b")).not.toBe(queue);
    let changes = 0;
    queue.subscribe(() => changes++);
    port.push("a", { held: false, items: [queueItem("one")] });
    expect(changes).toBe(1);
    expect(queue.getSnapshot()).toBe(queue.getSnapshot());
  });
  it("keeps the last list when reading the queue fails", () => {
    show(queueItem("one"));
    port.failReading("a", Error("boom"));
    expect(queue.getSnapshot()).toMatchObject({
      error: "boom",
      items: [{ id: "one" }],
    });
    port.push("a", { held: false, items: [] });
    expect(queue.getSnapshot()).toMatchObject({ error: null, items: [] });
  });
  it("clears a read error once the same list is read again", () => {
    const state = { held: false, items: [queueItem("one")] };
    queue.subscribe(() => {});
    port.push("a", state);
    port.failReading("a", Error("boom"));
    port.push("a", state);
    expect(queue.getSnapshot()).toMatchObject({
      error: null,
      items: [{ id: "one" }],
    });
  });
  it("starts reading after a reconnect when the host was offline at first", () => {
    port.observeError = Error("Transport not connected");
    const stop = queue.subscribe(() => {});
    expect(queue.getSnapshot().error).toBe("Transport not connected");
    port.observeError = null;
    queues.forAgent("unwatched");
    queues.resync();
    expect([...port.observing]).toEqual(["a"]);
    port.push("a", { held: false, items: [queueItem("one")] });
    expect(queue.getSnapshot()).toMatchObject({
      error: null,
      items: [{ id: "one" }],
    });
    stop();
    expect([...port.observing]).toEqual([]);
  });
  it("stops observing when closed with a subscriber left", () => {
    const stop = show(queueItem("one"));
    queues.close();
    expect([...port.observing]).toEqual([]);
    stop();
    expect(ids()).toEqual([]);
  });
});

describe("removing messages", () => {
  it("removes two messages when asked twice before the host answers", async () => {
    show(queueItem("one"), queueItem("two"));
    const gate = deferred<void>();
    port.gate = gate.promise;
    const first = queue.remove("one");
    expect(ids()).toEqual(["two"]);
    const second = queue.remove("two");
    expect(ids()).toEqual([]);
    gate.resolve();
    expect(await Promise.all([first, second])).toEqual([
      { kind: "done" },
      { kind: "done" },
    ]);
    expect(port.withdrawn).toEqual([
      ["a", "one"],
      ["a", "two"],
    ]);
  });
  it("keeps a removed row hidden when an older list arrives around the answer", async () => {
    const one = queueItem("one");
    const two = queueItem("two");
    show(one);
    const gate = deferred<void>();
    port.gate = gate.promise;
    const removed = queue.remove("one");
    port.push("a", { held: false, items: [one, two] });
    expect(ids()).toEqual(["two"]);
    gate.resolve();
    await removed;
    expect(ids()).toEqual(["two"]);
    port.push("a", { held: false, items: [two] });
    expect(ids()).toEqual(["two"]);
  });
  it("brings a row back when the host fails or is already sending it", async () => {
    show(queueItem("one"));
    port.error = Error("offline");
    expect(await queue.remove("one")).toEqual({
      kind: "failed",
      message: "offline",
    });
    expect(ids()).toEqual(["one"]);
    port.error = null;
    port.miss = "already_dispatching";
    expect(await queue.remove("one")).toEqual(SENDING);
    expect(ids()).toEqual(["one"]);
  });
  it("does not bring a row back that the host dropped before the request failed", async () => {
    show(queueItem("one"));
    const gate = deferred<void>();
    port.gate = gate.promise;
    port.error = Error("offline");
    const removed = queue.remove("one");
    port.push("a", { held: false, items: [] });
    gate.resolve();
    await removed;
    expect(ids()).toEqual([]);
  });
  it("stays empty when a removal fails after the last subscriber left", async () => {
    const stop = show(queueItem("one"));
    const gate = deferred<void>();
    port.gate = gate.promise;
    port.error = Error("offline");
    const removed = queue.remove("one");
    stop();
    gate.resolve();
    await removed;
    expect(ids()).toEqual([]);
    show(queueItem("one"));
    expect(ids()).toEqual(["one"]);
  });
  it("counts a message that already left the queue as removed", async () => {
    show(queueItem("one"));
    port.miss = "not_found";
    expect(await queue.remove("one")).toEqual({ kind: "done" });
    expect(ids()).toEqual([]);
  });
  it("clears only the user's own waiting messages", async () => {
    show(
      queueItem("one"),
      queueItem("two", { sender: { kind: "agent_message", agentId: "b" } }),
      queueItem("three", { state: "dispatching" }),
    );
    const cleared = queue.clear();
    expect(ids()).toEqual(["two", "three"]);
    expect(await cleared).toEqual({ kind: "done" });
    expect(port.withdrawn).toEqual([["a", "one"]]);
  });
  it("counts messages that already left the queue as cleared, and reports a failure", async () => {
    show(queueItem("one"), queueItem("two"));
    port.error = Error("offline");
    expect(await queue.clear()).toEqual({ kind: "failed", message: "offline" });
    expect(ids()).toEqual(["one", "two"]);
    port.error = null;
    port.miss = "not_found";
    expect(await queue.clear()).toEqual({ kind: "done" });
    expect(ids()).toEqual([]);
  });
});

describe("sending messages", () => {
  it("queues a message and reports why the host refused one", async () => {
    expect(await queue.enqueue("review")).toEqual({ kind: "done" });
    expect(port.enqueued).toEqual([["a", "review"]]);
    const extras = { messageId: "m", attachments: [] };
    await queue.enqueue("look", async () => extras);
    expect(port.enqueuedExtras).toEqual([undefined, extras]);
    expect(
      await queue.enqueue("look", async () => {
        throw Error("upload failed");
      }),
    ).toEqual({ kind: "failed", message: "upload failed" });
    expect(port.enqueued).toHaveLength(2);
    port.error = Error("offline");
    expect(await queue.enqueue("review")).toEqual({
      kind: "failed",
      message: "offline",
    });
  });
  it("sends a message now, or says why it cannot", async () => {
    show(queueItem("one"));
    expect(await queue.sendNow("one", "interrupt")).toEqual({ kind: "done" });
    expect(port.promoted).toEqual([["a", "one", "interrupt"]]);
    port.miss = "already_dispatching";
    expect(await queue.sendNow("one", "steer")).toEqual(SENDING);
    port.miss = "not_found";
    expect(await queue.sendNow("one", "steer")).toEqual(NOT_QUEUED);
    port.error = Error("offline");
    expect(await queue.sendNow("one", "steer")).toEqual({
      kind: "failed",
      message: "offline",
    });
  });
  it("resumes by promoting the newest waiting message", async () => {
    show(
      queueItem("one"),
      queueItem("two"),
      queueItem("three", { state: "dispatching" }),
    );
    expect(await queue.resume()).toEqual({ kind: "done" });
    expect(port.promoted).toEqual([["a", "two", "steer"]]);
  });
  it("has nothing to resume when no message waits", async () => {
    show(queueItem("one", { state: "dispatching" }));
    expect(await queue.resume()).toEqual({ kind: "done" });
    expect(port.promoted).toEqual([]);
  });
});

describe("editing a message", () => {
  it("returns the host's text when taking a message", async () => {
    show(queueItem("one", { text: "listed" }));
    const taken = queue.take("one");
    expect(ids()).toEqual([]);
    expect(await taken).toEqual({ kind: "taken", text: "one" });
    expect(port.withdrawn).toEqual([["a", "one"]]);
  });
  const attachments: PaseoAgentQueueItem["attachments"] = [
    { type: "text", mimeType: "text/plain", text: "notes" },
  ];
  it("returns the attachments too", async () => {
    show(queueItem("one", { attachments }));
    port.withdrawnAttachments = attachments;
    expect(await queue.take("one")).toEqual({
      kind: "taken",
      text: "one",
      attachments,
    });
  });
  const providerSwitch: PaseoAgentQueueItem["providerSwitch"] = {
    provider: "claude",
  };
  const sender: PaseoAgentQueueItem["sender"] = {
    kind: "agent_message",
    agentId: "b",
  };
  const otherSender = "Only your own messages can be edited";
  it.each([
    [
      "a message being sent",
      { state: "dispatching" as const, sender, attachments, providerSwitch },
      SENDING.message,
    ],
    [
      "another sender's message",
      { sender, attachments, providerSwitch },
      otherSender,
    ],
    [
      "a message that switches provider",
      { attachments: [], providerSwitch },
      "Edit this message in the Paseo app: it switches provider",
    ],
  ])(
    "refuses %s without asking the host",
    async (_name, overrides, message) => {
      show(queueItem("one", overrides));
      expect(await queue.take("one")).toEqual({ kind: "failed", message });
      expect(port.withdrawn).toEqual([]);
      expect(ids()).toEqual(["one"]);
    },
  );
  it("says when the message left the queue, or is being sent after all", async () => {
    show(queueItem("one"));
    port.miss = "already_dispatching";
    expect(await queue.take("one")).toEqual(SENDING);
    expect(ids()).toEqual(["one"]);
    port.miss = "not_found";
    expect(await queue.take("one")).toEqual(NOT_QUEUED);
    expect(ids()).toEqual([]);
    expect(await queue.take("one")).toEqual(NOT_QUEUED);
    expect(port.withdrawn).toHaveLength(2);
  });
});

it("says to update a host without the queue", async () => {
  const update = {
    kind: "failed",
    message:
      "Update this agent's host to queue messages (Paseo 0.18.2 or newer)",
  };
  const old = createAgentQueues(null).forAgent("a");
  expect([old.supported, queue.supported]).toEqual([false, true]);
  old.subscribe(() => {})();
  expect(old.getSnapshot()).toEqual({ items: [], paused: false, error: null });
  expect(await old.enqueue("review")).toEqual(update);
  expect(await old.sendNow("one", "steer")).toEqual(update);
  expect(await old.resume()).toEqual(update);
  expect(await old.remove("one")).toEqual(update);
  expect(await old.take("one")).toEqual(update);
  expect(await old.clear()).toEqual(update);
});

describe("submitPrompt", () => {
  function setup(status: "running" | "idle") {
    const timeline = new FakeAgent();
    timeline.current = agent("a", { status });
    const timelines = createTimelineRegistry(() =>
      createTimelineStore(timeline),
    );
    return {
      timeline,
      submit: () => submitPrompt(timelines, queues, agent("a"), "review"),
    };
  }
  it("sends to an idle agent, opening its timeline only for the send", async () => {
    const { timeline, submit } = setup("idle");
    expect(await submit()).toEqual({ kind: "sent" });
    expect(timeline.sent).toEqual(["review"]);
    expect(port.enqueued).toEqual([]);
    expect(timeline.released).toBe(1);
  });
  it("queues on the host while the turn runs", async () => {
    const { timeline, submit } = setup("running");
    expect(await submit()).toEqual({ kind: "queued" });
    expect(timeline.sent).toEqual([]);
    expect(port.enqueued).toEqual([["a", "review"]]);
    expect(timeline.released).toBe(1);
  });
  it("reports why the agent did not open, or refused the message", async () => {
    const unopened = setup("idle");
    unopened.timeline.tailResult = Promise.reject(Error("no such agent"));
    expect(await unopened.submit()).toEqual({
      kind: "failed",
      message: "no such agent",
    });
    expect(unopened.timeline.sent).toEqual([]);
    expect(unopened.timeline.released).toBe(1);

    const refused = setup("idle");
    refused.timeline.sendError = Error("host offline");
    expect(await refused.submit()).toEqual({
      kind: "failed",
      message: "host offline",
    });
    expect(refused.timeline.released).toBe(1);

    const full = setup("running");
    port.error = Error("queue refused");
    expect(await full.submit()).toEqual({
      kind: "failed",
      message: "queue refused",
    });
    expect(full.timeline.released).toBe(1);
  });
});
