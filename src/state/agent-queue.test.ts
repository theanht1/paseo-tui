import type { PaseoAgentQueueItem } from "@getpaseo/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UnansweredError } from "../connection/ports.js";
import { deferred, FakeAgent } from "../test/fake-agent-port.js";
import { FakeAgentQueuePort, queueItem } from "../test/fake-agent-queue.js";
import { agent } from "../test/fixtures.js";
import {
  type AgentQueue,
  createAgentQueues,
  SLOW_MS,
  submitPrompt,
  UNANSWERED_MS,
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
    expect(port.enqueuedExtras).toEqual([
      { messageId: expect.any(String), attachments: [] },
      extras,
    ]);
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
    port.push("a", { held: true, items: [queueItem("one")] });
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
  it("shows messages as sending from the request on, and as waiting again once refused", async () => {
    show(queueItem("one"), queueItem("two"), queueItem("three"));
    const states = () => queue.getSnapshot().items.map((item) => item.state);
    const gate = deferred<void>();
    port.gate = gate.promise;
    const sent = queue.sendNow("two", "steer");
    expect(states()).toEqual(["dispatching", "dispatching", "queued"]);
    expect(await queue.sendNow("one", "steer")).toEqual(SENDING);
    expect(port.promoted).toHaveLength(1);
    port.error = Error("offline");
    gate.resolve();
    await sent;
    expect(states()).toEqual(["queued", "queued", "queued"]);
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

describe("a host that does not answer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const unaccepted = () => queue.getSnapshot().unaccepted;
  const never = new Promise<void>(() => {});

  it("says it is waiting after 3 s, and lets go of the prompt after 10 s", async () => {
    show();
    const gate = deferred<void>();
    port.gate = gate.promise;
    const queued = queue.enqueue("review");
    await vi.advanceTimersByTimeAsync(SLOW_MS - 1);
    expect(unaccepted()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(unaccepted()).toBe("waiting");
    await vi.advanceTimersByTimeAsync(UNANSWERED_MS - SLOW_MS);
    const result = await queued;
    if (result.kind !== "unanswered") throw Error(result.kind);
    expect(unaccepted()).toBe("unconfirmed");
    port.gate = null;
    gate.resolve();
    expect(await result.settled).toEqual({ kind: "done" });
    expect(unaccepted()).toBeUndefined();
  });
  it("reports a refusal that comes late", async () => {
    const gate = deferred<void>();
    port.gate = gate.promise;
    const queued = queue.enqueue("review");
    await vi.advanceTimersByTimeAsync(UNANSWERED_MS);
    const result = await queued;
    if (result.kind !== "unanswered") throw Error(result.kind);
    port.error = Error("Queue is full");
    gate.resolve();
    expect(await result.settled).toEqual({
      kind: "failed",
      message: "Queue is full",
    });
    expect(queue.unconfirmed("review")).toBeNull();
  });
  it("accepts a message the host lists before it answers", async () => {
    show();
    port.gate = never;
    const queued = queue.enqueue("review");
    const [id = ""] = port.enqueuedIds;
    port.push("a", { held: false, items: [queueItem(id)] });
    expect(await queued).toEqual({ kind: "done" });
  });
  it("keeps a message unconfirmed when sending it again fails", async () => {
    port.error = new UnansweredError("lost");
    const result = await queue.enqueue("review");
    if (result.kind !== "unanswered") throw Error(result.kind);
    port.error = Error("Transport not connected");
    expect(await queue.unconfirmed("review now")?.retry()).toEqual({
      kind: "failed",
      message: "Transport not connected",
    });
    port.error = null;
    expect(await queue.unconfirmed("review now")?.retry()).toEqual({
      kind: "done",
    });
    expect(await result.settled).toEqual({ kind: "done" });
    expect(new Set(port.enqueuedIds).size).toBe(1);
  });
  it("gives up an unconfirmed message once other text is sent", async () => {
    show();
    port.error = new UnansweredError("lost");
    await queue.enqueue("review");
    expect(unaccepted()).toBe("unconfirmed");
    expect(queue.unconfirmed("other")).toBeNull();
    expect(unaccepted()).toBeUndefined();
    expect(queue.unconfirmed("review")).toBeNull();
  });
  it("keeps an unconfirmed message that another prompt of the agent still holds", async () => {
    port.error = new UnansweredError("lost");
    await queue.enqueue("hello");
    expect(queue.unconfirmed("other", [], ["other", "hello"])).toBeNull();
    port.error = null;
    expect(await queue.unconfirmed("hello")?.retry()).toEqual({ kind: "done" });
    expect(new Set(port.enqueuedIds).size).toBe(1);
  });
  it("still says a message is unconfirmed after its pane was closed and reopened", async () => {
    const stop = show();
    port.error = new UnansweredError("lost");
    await queue.enqueue("review");
    stop();
    show();
    expect(unaccepted()).toBe("unconfirmed");
  });
  const note = { type: "text", mimeType: "text/plain", text: "notes" } as const;
  it("times only the host's answer, not the upload before it", async () => {
    show();
    const upload = deferred<void>();
    const queued = queue.enqueue("look", async () => {
      await upload.promise;
      return { messageId: "m", attachments: [note] };
    });
    await vi.advanceTimersByTimeAsync(UNANSWERED_MS * 2);
    expect(unaccepted()).toBeUndefined();
    upload.resolve();
    expect(await queued).toEqual({ kind: "done" });
  });
  it("sends the same attachments again, without getting them ready twice", async () => {
    show();
    const shot = {};
    const prepare = vi.fn(async () => ({
      messageId: "m",
      attachments: [note],
    }));
    port.error = new UnansweredError("lost");
    const result = await queue.enqueue("", prepare, [shot]);
    if (result.kind !== "unanswered") throw Error(result.kind);
    port.error = null;
    const message = queue.unconfirmed("typed below", [shot, {}]);
    expect(await message?.retry()).toEqual({ kind: "done" });
    expect(await result.settled).toEqual({ kind: "done" });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(port.enqueued).toEqual([
      ["a", ""],
      ["a", ""],
    ]);
    expect(port.enqueuedExtras[1]).toEqual(port.enqueuedExtras[0]);
  });
  it("gives up an unconfirmed message once one of its attachments is removed", async () => {
    show();
    port.error = new UnansweredError("lost");
    await queue.enqueue(
      "look",
      async () => ({ messageId: "m", attachments: [note] }),
      [{}],
    );
    expect(queue.unconfirmed("look", [])).toBeNull();
    expect(unaccepted()).toBeUndefined();
  });
  it("does not hold up the prompt for a slow resume", async () => {
    show(queueItem("one"));
    port.gate = never;
    const resumed = queue.resume();
    await vi.advanceTimersByTimeAsync(UNANSWERED_MS);
    expect(await resumed).toEqual({
      kind: "failed",
      message: "The host has not answered yet",
    });
  });
  it("lists a message again while the host is slow to give it back, then takes it", async () => {
    show(queueItem("one"));
    const gate = deferred<void>();
    port.gate = gate.promise;
    const taken = queue.take("one");
    expect(ids()).toEqual([]);
    await vi.advanceTimersByTimeAsync(UNANSWERED_MS);
    const result = await taken;
    if (result.kind !== "unanswered") throw Error(result.kind);
    expect(ids()).toEqual(["one"]);
    expect(await queue.take("one")).toMatchObject({ kind: "failed" });
    gate.resolve();
    expect(await result.settled).toEqual({ kind: "taken", text: "one" });
    expect(ids()).toEqual([]);
    expect(port.withdrawn).toHaveLength(1);
  });
  it("asks for a message again until the host answers", async () => {
    show(queueItem("one", { text: "listed" }));
    port.error = new UnansweredError("lost");
    const result = await queue.take("one");
    if (result.kind !== "unanswered") throw Error(result.kind);
    port.error = Error("Transport not connected");
    await vi.advanceTimersByTimeAsync(0);
    queues.resync();
    await vi.advanceTimersByTimeAsync(0);
    expect(ids()).toEqual(["one"]);
    port.error = null;
    port.miss = "already_dispatching";
    queues.resync();
    expect(await result.settled).toEqual(SENDING);
  });
  it("returns the text of a message it can no longer ask about", async () => {
    show(queueItem("one", { text: "listed" }));
    port.error = new UnansweredError("lost");
    const result = await queue.take("one");
    if (result.kind !== "unanswered") throw Error(result.kind);
    queues.close();
    expect(await result.settled).toEqual({ kind: "taken", text: "listed" });
  });
  it("returns the attachments of a message the host had already given back", async () => {
    show(queueItem("one", { attachments: [note] }));
    port.error = new UnansweredError("lost");
    const result = await queue.take("one");
    if (result.kind !== "unanswered") throw Error(result.kind);
    await vi.advanceTimersByTimeAsync(0);
    port.error = null;
    port.miss = "not_found";
    queues.resync();
    expect(await result.settled).toEqual({
      kind: "taken",
      text: "one",
      attachments: [note],
    });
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

    const lost = setup("running");
    port.error = new UnansweredError("lost");
    expect(await lost.submit()).toEqual({
      kind: "failed",
      message: "The host has not confirmed it, so it may still be queued",
    });
    expect(queue.unconfirmed("review")).toBeNull();
  });
});

describe("looking for a message", () => {
  const since = "2026-11-01T00:00:00Z";
  it("finds it queued or already in the chat", async () => {
    for (const [found, has] of [
      ["queued", true],
      ["sent", true],
      ["missing", false],
    ] as const) {
      port.found = found;
      expect(await queue.has("one", since)).toEqual({ kind: "checked", has });
    }
  });
  it("fails rather than calling it missing when the host cannot say", async () => {
    port.error = Error("Connection lost");
    expect(await queue.has("one", since)).toEqual({
      kind: "failed",
      message: "Connection lost",
    });
  });
});
