import type { PaseoAgentQueueState } from "@getpaseo/client";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { expect, test } from "vitest";
import { queueItem } from "../test/fake-agent-queue.js";
import {
  type AgentQueueDaemon,
  type AgentQueueHandles,
  createAgentQueueAdapter,
} from "./daemon-adapter.js";
import { UnansweredError } from "./ports.js";

type QueueStore = ReturnType<AgentQueueDaemon["agentQueue"]>;
type QueueSnapshot = ReturnType<QueueStore["getSnapshot"]>;
const BOTH = { agentMessageQueue: true, nonAgentMessageQueue: true };

class FakeDaemon implements AgentQueueDaemon {
  listener: (() => void) | null = null;
  observed: string[] = [];
  disconnected: Error | null = null;
  reads = 0;
  snapshot: QueueSnapshot = { status: "loading", data: null, error: null };
  constructor(
    private features: {
      agentMessageQueue?: boolean;
      nonAgentMessageQueue?: boolean;
    } | null = BOTH,
  ) {}
  getLastServerInfoMessage() {
    return this.features && { features: this.features };
  }
  agentQueue(agentId: string): QueueStore {
    if (this.disconnected) throw this.disconnected;
    this.observed.push(agentId);
    return {
      getSnapshot: () => this.snapshot,
      optimistic: () => ({
        commit: () => {
          this.reads++;
        },
        rollback() {},
      }),
      subscribe: (listener) => {
        this.listener = listener;
        return () => {
          this.listener = null;
        };
      },
    };
  }
  set(snapshot: QueueSnapshot) {
    this.snapshot = snapshot;
    this.listener?.();
  }
}
class FakeAgents implements AgentQueueHandles {
  calls: unknown[][] = [];
  sendError: Error | null = null;
  queued: PaseoAgentQueueState["items"] = [];
  history: AgentTimelineItem[] = [];
  ref(id: string): ReturnType<AgentQueueHandles["ref"]> {
    return {
      send: async (text, options) => {
        this.calls.push(["send", id, text, options]);
        if (this.sendError) throw this.sendError;
      },
      timeline: {
        refetch: async () => ({
          entries: this.history.map((item) => ({ item })),
        }),
      },
      queue: {
        list: async () => ({ held: false, items: this.queued }),
        withdraw: async (messageId) => {
          this.calls.push(["withdraw", id, messageId]);
          return { withdrawn: false, reason: "not_found" };
        },
        promote: async (messageId, behavior) => {
          this.calls.push(["promote", id, messageId, behavior]);
          return { promoted: true };
        },
      },
    };
  }
}
function adapter(daemon: FakeDaemon, agents = new FakeAgents()) {
  const port = createAgentQueueAdapter(daemon, agents);
  if (!port) throw Error("Expected a queue adapter");
  return port;
}
/** Observes agent "a", logging each call the observer gets. */
function observe(daemon: FakeDaemon) {
  const log: (["update", PaseoAgentQueueState] | ["error", unknown])[] = [];
  const stop = adapter(daemon).observe("a", {
    update: (state) => log.push(["update", state]),
    error: (error) => log.push(["error", error]),
  });
  return { log, stop };
}

test("needs both queue features", () => {
  const create = (features: ConstructorParameters<typeof FakeDaemon>[0]) =>
    createAgentQueueAdapter(new FakeDaemon(features), new FakeAgents());
  expect(create(null)).toBeNull();
  expect(create({ agentMessageQueue: true })).toBeNull();
  expect(create({ nonAgentMessageQueue: true })).toBeNull();
  expect(create(BOTH)).not.toBeNull();
});

test("queues, withdraws and promotes through the agent's handle", async () => {
  const agents = new FakeAgents();
  const port = adapter(new FakeDaemon(), agents);
  await port.enqueue("a", "review", { messageId: "m1", attachments: [] });
  const attachments = [
    {
      type: "forge_issue" as const,
      mimeType: "application/paseo-forge-issue" as const,
      forge: "github",
      number: 12,
      title: "Crash",
      url: "https://example.com/12",
    },
  ];
  await port.enqueue("a", "look", { messageId: "m2", attachments });
  expect(await port.withdraw("a", "one")).toEqual({
    withdrawn: false,
    reason: "not_found",
  });
  expect(await port.promote("a", "one", "interrupt")).toEqual({
    promoted: true,
  });
  expect(agents.calls).toEqual([
    ["send", "a", "review", { activeTurnBehavior: "queue", messageId: "m1" }],
    [
      "send",
      "a",
      "look",
      { activeTurnBehavior: "queue", messageId: "m2", attachments },
    ],
    ["withdraw", "a", "one"],
    ["promote", "a", "one", "interrupt"],
  ]);
});

/** As the client throws them; it does not export the class. */
function connectionError(details: object) {
  return Object.assign(Error("lost"), {
    name: "DaemonConnectionError",
    ...details,
  });
}
test.each([
  [
    "was cut off",
    connectionError({ code: "DAEMON_CONNECTION_LOST", outcome: "unknown" }),
    true,
  ],
  ["timed out", connectionError({ code: "DAEMON_REQUEST_TIMEOUT" }), true],
  ["never left", connectionError({ code: "DAEMON_CONNECTION_LOST" }), false],
  ["was refused", Error("Queue is full"), false],
])(
  "tells whether the host may have acted on a request that %s",
  async (_, error, unanswered) => {
    const agents = new FakeAgents();
    agents.sendError = error;
    const thrown = await adapter(new FakeDaemon(), agents)
      .enqueue("a", "review", { messageId: "m1", attachments: [] })
      .catch((reason: unknown) => reason);
    expect(thrown).toHaveProperty("message", error.message);
    expect(thrown instanceof UnansweredError).toBe(unanswered);
  },
);

test("finds a message in the queue, else in the history", async () => {
  const agents = new FakeAgents();
  const port = adapter(new FakeDaemon(), agents);
  expect(await port.find("a", "m1")).toBe("missing");
  agents.history = [
    { type: "user_message", text: "review", clientMessageId: "m1" },
  ];
  expect(await port.find("a", "m1")).toBe("sent");
  agents.queued = [queueItem("m1")];
  expect(await port.find("a", "m1")).toBe("queued");
});

test("reports recovery from a failed read even when the queue did not change", () => {
  const daemon = new FakeDaemon();
  const { log, stop } = observe(daemon);
  expect(daemon.observed).toEqual(["a"]);
  expect(log).toEqual([]);
  const data = { items: [queueItem("one")], meta: { held: true } };
  const failure = Error("boom");
  daemon.set({ status: "ready", data, error: null });
  daemon.set({ status: "retrying", data, error: failure });
  daemon.set({ status: "ready", data, error: null });
  const state = { held: true, items: [queueItem("one")] };
  expect(log).toEqual([
    ["update", state],
    ["error", failure],
    ["update", state],
  ]);
  stop();
  expect(daemon.listener).toBeNull();
});

test("delivers a queue that is already loaded, and waits out a stale one", () => {
  const daemon = new FakeDaemon();
  const data = { items: [queueItem("one")], meta: { held: false } };
  daemon.snapshot = { status: "ready", data, error: null };
  const { log } = observe(daemon);
  const state = { held: false, items: [queueItem("one")] };
  expect(log).toEqual([["update", state]]);
  daemon.set({ status: "stale", data, error: null });
  expect(log).toEqual([["update", state]]);
});

test("reads the queue once more after each subscription's first answer", () => {
  const daemon = new FakeDaemon();
  observe(daemon);
  expect(daemon.reads).toBe(0);
  const data = { items: [], meta: { held: false } };
  daemon.set({ status: "ready", data, error: null });
  daemon.set({ status: "ready", data: { ...data }, error: null });
  expect(daemon.reads).toBe(1);
  daemon.set({ status: "stale", data, error: null });
  expect(daemon.reads).toBe(1);
  daemon.set({ status: "ready", data, error: null });
  expect(daemon.reads).toBe(2);
});

test("throws when observing while disconnected", () => {
  const daemon = new FakeDaemon();
  daemon.disconnected = Error("Transport not connected");
  expect(() => observe(daemon)).toThrow("Transport not connected");
});
