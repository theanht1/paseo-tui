import type { PaseoAgentTimelineEvent } from "@getpaseo/client";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { describe, expect, it, vi } from "vitest";
import { deferred, FakeAgent, settle } from "../test/fake-agent-port.js";
import { agent, page } from "../test/fixtures.js";
import type { TimelinePage } from "./ports.js";
import { createTimelineStore } from "./timeline-store.js";

const permission: AgentPermissionRequest = {
  id: "p",
  name: "write",
  kind: "tool",
  provider: "codex",
};
function sequences(store: ReturnType<typeof createTimelineStore>) {
  return store.getSnapshot().rows.map((row) => row.seq);
}

describe("timeline store", () => {
  it("preserves the turn failure message when an attention event follows", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    await store.open();
    port.push({
      agentId: "a",
      timestamp: "now",
      event: {
        type: "turn_failed",
        provider: "codex",
        error: "Provider rejected the request",
      },
    });
    port.push({
      agentId: "a",
      timestamp: "now",
      event: {
        type: "attention_required",
        provider: "codex",
        reason: "error",
        timestamp: "now",
        shouldNotify: true,
      },
    });
    await settle();
    expect(store.getSnapshot().turn).toEqual({
      kind: "failed",
      message: "Provider rejected the request",
    });
  });

  it("says why a prompt was not sent once the store has closed", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    await store.open();
    port.sendError = Error("host refused");
    const sending = store.send("hi");
    store.close();
    expect(await sending).toEqual({
      message: "host refused",
      unanswered: false,
    });
    expect(await store.send("hi")).toMatchObject({
      message: "Agent unavailable",
    });
  });

  it("loads history then appends live rows, keeping a stable snapshot between updates", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    await store.open();
    expect(port.tailCalls).toEqual([200]);
    const before = store.getSnapshot();
    expect(store.getSnapshot()).toBe(before);
    port.timeline(3);
    await settle();
    expect(sequences(store)).toEqual([1, 2, 3]);
  });
  it("subscribes before ready and buffers live rows during fetch, deduping history", async () => {
    const port = new FakeAgent();
    const ready = deferred<void>();
    const tail = deferred<TimelinePage>();
    port.ready = ready.promise;
    port.tailResult = tail.promise;
    const store = createTimelineStore(port);
    const opened = store.open();
    expect(port.handler).not.toBeNull();
    expect(port.tailCalls).toEqual([]);
    port.timeline(2);
    ready.resolve();
    await settle();
    expect(port.tailCalls).toEqual([200]);
    port.timeline(3);
    tail.resolve(page([1, 2]));
    await opened;
    expect(sequences(store)).toEqual([1, 2, 3]);
  });
  it("drops duplicate and stale sequences", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    await store.open();
    const before = store.getSnapshot();
    port.timeline(2);
    port.timeline(1);
    await settle();
    expect(store.getSnapshot()).toBe(before);
    expect(port.afterCalls).toEqual([]);
  });
  it("fills a gap in order and dedupes the triggering event", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    port.afterPages = [page([3, 4], { direction: "after" })];
    await store.open();
    port.timeline(4);
    port.timeline(5);
    await settle();
    expect(port.afterCalls).toEqual([{ epoch: "epoch", seq: 2 }]);
    expect(sequences(store)).toEqual([1, 2, 3, 4, 5]);
  });
  it("paginates catch-up without skipping rows", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    port.afterPages = [
      page([3], {
        direction: "after",
        hasNewer: true,
        window: { minSeq: 1, maxSeq: 5, nextSeq: 6 },
      }),
      page([4, 5], { direction: "after" }),
    ];
    await store.open();
    port.timeline(5);
    await settle();
    expect(port.afterCalls.map((c) => c.seq)).toEqual([2, 3]);
    expect(sequences(store)).toEqual([1, 2, 3, 4, 5]);
  });
  it.each(["replacement", "epoch mismatch"])(
    "resets rows on %s",
    async (kind) => {
      const port = new FakeAgent();
      const store = createTimelineStore(port);
      await store.open();
      port.tail = page([1], { epoch: "new" });
      if (kind === "replacement")
        port.push({
          agentId: "a",
          event: { type: "replacement", epoch: "new" },
        });
      else port.timeline(1, "new");
      await settle();
      expect(store.getSnapshot().epoch).toBe("new");
      expect(sequences(store)).toEqual([1]);
      expect(port.tailCalls).toEqual([200, 200]);
    },
  );
  it("catches up after subscription restoration", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    port.afterPages = [page([3, 4], { direction: "after" })];
    await store.open();
    port.push({
      agentId: "a",
      subscriptionId: "restored",
      event: { type: "subscription_restored" },
    });
    await settle();
    expect(port.afterCalls).toEqual([{ epoch: "epoch", seq: 2 }]);
    expect(sequences(store)).toEqual([1, 2, 3, 4]);
  });
  it("reloads the tail when a live rewind retires rows", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    await store.open();
    port.tail = page([1]);
    port.push({
      agentId: "a",
      event: { type: "rewind", epoch: "epoch", seq: 3, retireFromSeq: 2 },
    });
    await settle();
    expect(sequences(store)).toEqual([1]);
  });
  it("reloads the tail when catch-up crosses a rewind", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    await store.open();
    port.tail = page([1, 4]);
    port.afterPages = [
      page([4], { retirements: [{ seq: 3, retireFromSeq: 2 }] }),
    ];
    port.push({
      agentId: "a",
      subscriptionId: "restored",
      event: { type: "subscription_restored" },
    });
    await settle();
    expect(sequences(store)).toEqual([1, 4]);
  });
  it.each(["assistant_message", "reasoning"] as const)(
    "replaces the part of a streamed %s that catch-up returns whole",
    async (type) => {
      const port = new FakeAgent();
      const store = createTimelineStore(port);
      await store.open();
      port.push({
        agentId: "a",
        epoch: "epoch",
        seq: 3,
        timestamp: "t",
        event: {
          type: "timeline",
          provider: "codex",
          item: { type, text: "Hel" },
        },
      });
      const [entry] = page([5]).entries;
      if (!entry) throw Error("missing entry");
      port.afterPages = [
        page([5], {
          entries: [
            {
              ...entry,
              seqStart: 3,
              item: { type, text: "Hello" },
              sourceSeqRanges: [{ startSeq: 3, endSeq: 5 }],
            },
          ],
        }),
      ];
      port.push({
        agentId: "a",
        subscriptionId: "restored",
        event: { type: "subscription_restored" },
      });
      await settle();
      expect(sequences(store)).toEqual([1, 2, 5]);
      expect(store.getSnapshot().rows.at(-1)?.item).toEqual({
        type,
        text: "Hello",
      });
    },
  );
  it("seeds permissions, adds requests once, and removes resolved requests", async () => {
    const port = new FakeAgent();
    port.current = agent("a", { pendingPermissions: [permission] });
    const store = createTimelineStore(port);
    await store.open();
    expect(store.getSnapshot().pendingPermissions).toEqual([permission]);
    const second = { ...permission, id: "second" };
    port.push({
      agentId: "a",
      timestamp: "now",
      event: {
        type: "permission_requested",
        provider: "codex",
        request: second,
      },
    });
    port.push({
      agentId: "a",
      timestamp: "now",
      event: {
        type: "permission_requested",
        provider: "codex",
        request: second,
      },
    });
    port.push({
      agentId: "a",
      timestamp: "now",
      event: {
        type: "permission_resolved",
        provider: "codex",
        requestId: "p",
        resolution: { behavior: "allow" },
      },
    });
    await settle();
    expect(store.getSnapshot().pendingPermissions).toEqual([second]);
  });
  it("reseeds permissions from authoritative refetch snapshots", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    await store.open();
    port.tail = page([1], {
      agent: agent("a", { pendingPermissions: [permission] }),
    });
    port.push({ agentId: "a", event: { type: "replacement", epoch: "epoch" } });
    await settle();
    expect(store.getSnapshot().pendingPermissions).toEqual([permission]);
    port.tail = page([1], { agent: agent("a") });
    port.push({ agentId: "a", event: { type: "replacement", epoch: "epoch" } });
    await settle();
    expect(store.getSnapshot().pendingPermissions).toEqual([]);
  });
  it("ignores future stream events and preserves unknown timeline items", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    await store.open();
    const before = store.getSnapshot();
    if (!port.handler) throw new Error("Missing subscription");
    Reflect.apply(port.handler, undefined, [
      { agentId: "a", event: { type: "future_event" } },
    ]);
    await settle();
    expect(store.getSnapshot()).toBe(before);
    const item = { type: "future_item", extra: 1 };
    Reflect.apply(port.handler, undefined, [
      {
        agentId: "a",
        epoch: "epoch",
        seq: 3,
        timestamp: "now",
        event: { type: "timeline", provider: "codex", item },
      },
    ]);
    await settle();
    expect(store.getSnapshot().rows.at(-1)?.item).toEqual(item);
  });
  it("caps rows at the latest 500 without losing its sequence cursor", async () => {
    const port = new FakeAgent();
    const seqs = Array.from({ length: 500 }, (_, i) => i + 1);
    port.tail = page(seqs, {
      // Prompts: the daemon would join adjacent replies of one turn into one row.
      entries: page(seqs).entries.map((entry) => ({
        ...entry,
        item: { type: "user_message", text: String(entry.seqEnd) },
      })),
    });
    const store = createTimelineStore(port);
    await store.open();
    port.timeline(501);
    await settle();
    expect(store.getSnapshot().rows).toHaveLength(500);
    expect(sequences(store)[0]).toBe(2);
    expect(sequences(store).at(-1)).toBe(501);
  });
  it("trims sends, ignores empty input, waits for daemon echo, and reports failures", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    await store.open();
    await store.send("  ");
    await store.send(" hello ");
    expect(port.sent).toEqual(["hello"]);
    expect(sequences(store)).toEqual([1, 2]);
    port.sendError = new Error("offline");
    await store.send("fail");
    expect(store.getSnapshot().lastActionError).toBe("offline");
    port.sendError = null;
    await store.send("retry");
    expect(store.getSnapshot().lastActionError).toBeNull();
  });
  it("sends what a prompt carries, even without text, unless preparing it fails", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    await store.open();
    const extras = { messageId: "m", attachments: [] };
    await store.send("", async () => extras);
    expect([port.sent, port.sentExtras]).toEqual([[""], [extras]]);
    await store.send("look", async () => {
      throw Error("upload failed");
    });
    expect(port.sent).toEqual([""]);
    expect(store.getSnapshot().lastActionError).toBe("upload failed");
  });
  it("steers into the turn and leaves the permission to the daemon's resolution", async () => {
    const port = new FakeAgent();
    port.current = agent("a", { pendingPermissions: [permission] });
    const store = createTimelineStore(port);
    await store.open();
    await store.steer("   ");
    await store.steer(" do X instead ");
    expect(port.steered).toEqual(["do X instead"]);
    expect(port.sent).toEqual([]);
    expect(store.getSnapshot().pendingPermissions).toEqual([permission]);
    port.push({
      agentId: "a",
      timestamp: "2026-11-03T00:00:00Z",
      event: {
        type: "permission_resolved",
        provider: "codex",
        requestId: "p",
        resolution: { behavior: "deny" },
      },
    });
    await settle();
    expect(store.getSnapshot().pendingPermissions).toEqual([]);
    port.sendError = new Error("offline");
    await store.steer("again");
    expect(store.getSnapshot().lastActionError).toBe("offline");
  });
  it("removes a permission only after a successful response and records action errors", async () => {
    const port = new FakeAgent();
    port.current = agent("a", { pendingPermissions: [permission] });
    const store = createTimelineStore(port);
    await store.open();
    const response = deferred<void>();
    port.responseResult = response.promise;
    const responding = store.respond("p", { behavior: "allow" });
    expect(store.getSnapshot().pendingPermissions).toEqual([permission]);
    response.resolve();
    await responding;
    expect(store.getSnapshot().pendingPermissions).toEqual([]);
    port.responseResult = Promise.reject(new Error("denied"));
    await store.respond("p", { behavior: "deny" });
    expect(store.getSnapshot().lastActionError).toBe("denied");
    await store.cancel();
    expect(port.cancels).toBe(1);
  });
  it("tracks turn start, failure, completion, cancel, and attention", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    await store.open();
    port.push({
      agentId: "a",
      timestamp: "now",
      event: { type: "turn_started", provider: "codex", turnId: "turn" },
    });
    await settle();
    expect(store.getSnapshot().turn).toEqual({
      kind: "running",
      turnId: "turn",
    });
    port.push({
      agentId: "a",
      timestamp: "now",
      event: { type: "turn_failed", provider: "codex", error: "failed" },
    });
    await settle();
    expect(store.getSnapshot().turn).toEqual({
      kind: "failed",
      message: "failed",
    });
    const endings: Extract<
      PaseoAgentTimelineEvent,
      { timestamp: string }
    >["event"][] = [
      { type: "turn_completed", provider: "codex" },
      { type: "turn_canceled", provider: "codex", reason: "stop" },
    ];
    for (const event of endings) {
      port.push({ agentId: "a", timestamp: "now", event });
      await settle();
      expect(store.getSnapshot().turn).toEqual({ kind: "idle" });
    }
    port.push({
      agentId: "a",
      timestamp: "now",
      event: {
        type: "attention_required",
        provider: "codex",
        reason: "error",
        timestamp: "now",
        shouldNotify: true,
      },
    });
    await settle();
    expect(store.getSnapshot().turn.kind).toBe("failed");
  });
  it("surfaces subscription errors and releases the stream", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    await store.open();
    port.push({
      agentId: "a",
      event: { type: "error", error: "lost subscription" },
    });
    await settle();
    expect(store.getSnapshot().error).toBe("lost subscription");
    expect(port.released).toBe(1);
  });
  it("close during a fetch discards its result and drops listeners", async () => {
    const port = new FakeAgent();
    const tail = deferred<TimelinePage>();
    port.tailResult = tail.promise;
    const store = createTimelineStore(port);
    let changes = 0;
    store.subscribe(() => changes++);
    const opened = store.open();
    await settle();
    store.close();
    const count = changes;
    tail.resolve(page([1, 2]));
    await opened;
    expect(store.getSnapshot().rows).toEqual([]);
    expect(changes).toBe(count);
    expect(port.released).toBe(1);
  });
});

it("captures mode failures and clears notices on the next action", async () => {
  const port = new FakeAgent();
  const store = createTimelineStore(port);
  await store.open();
  expect(store.getSnapshot().lastNotice).toBeNull();
  port.notice = "Changed mode";
  await store.setMode("ask");
  expect(store.getSnapshot().lastNotice).toBe("Changed mode");
  port.modeError = new Error("Mode unavailable");
  await store.setMode("edit");
  expect(store.getSnapshot().lastNotice).toBeNull();
  expect(store.getSnapshot().lastActionError).toBe("Mode unavailable");
  expect(port.modes).toEqual(["ask", "edit"]);
  await store.cancel();
  expect(store.getSnapshot().lastActionError).toBeNull();
});
it("forwards model, rename and archive actions", async () => {
  const port = new FakeAgent();
  const store = createTimelineStore(port);
  await store.open();
  port.notice = "Changed";
  await store.setMode("ask");
  await store.setModel("model");
  expect(store.getSnapshot().lastNotice).toBeNull();
  await store.rename("Name");
  await store.archive();
  expect(port.models).toEqual(["model"]);
  expect(port.names).toEqual(["Name"]);
  expect(port.archives).toBe(1);
});

it("sets agent features and reports a rejected one", async () => {
  const port = new FakeAgent();
  const store = createTimelineStore(port);
  await store.open();
  await store.setFeature("fast_mode", true);
  expect(store.getSnapshot().lastActionError).toBeNull();
  port.featureError = new Error("Fast mode needs Opus");
  await store.setFeature("ultracode", false);
  expect(store.getSnapshot().lastActionError).toBe("Fast mode needs Opus");
  expect(port.features).toEqual([
    ["fast_mode", true],
    ["ultracode", false],
  ]);
});

describe("stopping a turn", () => {
  function running(port: FakeAgent) {
    port.push({
      agentId: "a",
      timestamp: "now",
      event: { type: "turn_started", provider: "codex", turnId: "turn" },
    });
  }
  it("shows stopping at once, ignores repeats, and ends when the turn does", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    await store.open();
    void store.stop();
    expect(store.getSnapshot().turn.kind).toBe("idle");
    expect(port.cancels).toBe(0);
    running(port);
    await settle();
    const ack = deferred<void>();
    port.cancelResult = ack.promise;
    const stopping = store.stop();
    expect(store.getSnapshot().turn).toEqual({
      kind: "stopping",
      turnId: "turn",
      phase: "requested",
    });
    void store.stop();
    expect(port.cancels).toBe(1);
    ack.resolve();
    await stopping;
    expect(store.getSnapshot().turn).toMatchObject({ phase: "acknowledged" });
    port.push({
      agentId: "a",
      timestamp: "now",
      event: { type: "turn_canceled", provider: "codex", reason: "stop" },
    });
    await settle();
    expect(store.getSnapshot().turn).toEqual({ kind: "idle" });
  });
  it("goes back to running with the error when the daemon rejects the stop", async () => {
    const port = new FakeAgent();
    const store = createTimelineStore(port);
    await store.open();
    running(port);
    await settle();
    port.cancelResult = Promise.reject(Error("Stop rejected"));
    await store.stop();
    expect(store.getSnapshot().turn).toEqual({
      kind: "running",
      turnId: "turn",
    });
    expect(store.getSnapshot().lastActionError).toBe("Stop rejected");
  });
  it("says the agent is still stopping after a while, and a second stop retries", async () => {
    vi.useFakeTimers();
    try {
      const port = new FakeAgent();
      const store = createTimelineStore(port);
      await store.open();
      running(port);
      await vi.advanceTimersByTimeAsync(0);
      await store.stop();
      void store.stop();
      expect(port.cancels).toBe(1);
      await vi.advanceTimersByTimeAsync(5000);
      expect(store.getSnapshot().turn).toMatchObject({
        kind: "stopping",
        phase: "stalled",
      });
      await store.stop();
      expect(port.cancels).toBe(2);
      expect(store.getSnapshot().turn).toMatchObject({ phase: "acknowledged" });
    } finally {
      vi.useRealTimers();
    }
  });
  it("keeps stopping when a page still reports the agent running", async () => {
    const port = new FakeAgent();
    port.current = agent("a", { status: "running" });
    const store = createTimelineStore(port);
    await store.open();
    await store.stop();
    port.tail = page([1, 2], { agent: agent("a", { status: "running" }) });
    port.push({ agentId: "a", event: { type: "replacement", epoch: "epoch" } });
    await settle();
    expect(store.getSnapshot().turn.kind).toBe("stopping");
  });
});
