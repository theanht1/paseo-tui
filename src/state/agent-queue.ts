import type {
  PaseoAgent,
  PaseoAgentQueueItem,
  PaseoAgentQueuePromoteResult,
} from "@getpaseo/client";
import type {
  AgentAttachment,
  AgentQueuePort,
  PrepareExtras,
} from "../connection/ports.js";
import { createEmitter } from "./emitter.js";
import type { TimelineRegistry } from "./timeline-registry.js";

export interface AgentQueueSnapshot {
  /** Oldest first. */
  items: readonly PaseoAgentQueueItem[];
  /** The host holds the queue after a stopped turn until it is resumed. */
  paused: boolean;
  /** Reading the queue failed; `items` is the last list read. */
  error: string | null;
}
type Failed = { kind: "failed"; message: string };
export type QueueResult = { kind: "done" } | Failed;
export type TakeResult =
  | { kind: "taken"; text: string; attachments?: readonly AgentAttachment[] }
  | Failed;
/** One agent's messages waiting on its host. */
export interface AgentQueue {
  /** False when the host cannot queue messages; every request then fails. */
  readonly supported: boolean;
  subscribe(listener: () => void): () => void;
  getSnapshot(): AgentQueueSnapshot;
  enqueue(text: string, prepare?: PrepareExtras): Promise<QueueResult>;
  /** Sends the message, and all before it, into the running turn or replacing it. */
  sendNow(id: string, behavior: "steer" | "interrupt"): Promise<QueueResult>;
  /** Sends every waiting message, which unpauses the queue. */
  resume(): Promise<QueueResult>;
  remove(id: string): Promise<QueueResult>;
  /** Removes the message and returns its text and attachments (to edit it in the prompt). */
  take(id: string): Promise<TakeResult>;
  /** Removes the user's own waiting messages. */
  clear(): Promise<QueueResult>;
}
export interface AgentQueues {
  forAgent(agentId: string): AgentQueue;
}

const EMPTY: AgentQueueSnapshot = { items: [], paused: false, error: null };
const DONE: QueueResult = { kind: "done" };
export const NO_LONGER_QUEUED = "That message is no longer queued";
const MISSED: Record<
  Extract<PaseoAgentQueuePromoteResult, { promoted: false }>["reason"],
  string
> = {
  already_dispatching: "That message is already being sent",
  not_found: NO_LONGER_QUEUED,
};
function failed(message: string): Failed {
  return { kind: "failed", message };
}
function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
/** Why the message cannot be edited as prompt text; null when it can. */
function editRefusal(item: PaseoAgentQueueItem): string | null {
  if (item.state === "dispatching") return MISSED.already_dispatching;
  if (item.sender.kind !== "user")
    return "Only your own messages can be edited";
  if (item.providerSwitch)
    return "Edit this message in the Paseo app: it switches provider";
  return null;
}

/** An empty queue whose every request fails with `message`. */
export function unavailableQueue(message: string): AgentQueue {
  const refuse = async () => failed(message);
  return {
    supported: false,
    subscribe: () => () => {},
    getSnapshot: () => EMPTY,
    enqueue: refuse,
    sendNow: refuse,
    resume: refuse,
    remove: refuse,
    take: refuse,
    clear: refuse,
  };
}

function createAgentQueue(port: AgentQueuePort, agentId: string) {
  const emitter = createEmitter();
  let listed: readonly PaseoAgentQueueItem[] = [];
  /** Messages removed here. The host never reuses an id, so they stay hidden. */
  const removed = new Set<string>();
  let snapshot = EMPTY;
  let listeners = 0;
  let stopObserving: (() => void) | null = null;
  function publish(patch: Partial<Omit<AgentQueueSnapshot, "items">> = {}) {
    snapshot = {
      ...snapshot,
      ...patch,
      items: listed.filter((item) => !removed.has(item.id)),
    };
    emitter.notify();
  }
  function observe() {
    try {
      stopObserving = port.observe(agentId, {
        update(state) {
          listed = state.items;
          publish({ paused: state.held, error: null });
        },
        error: (error) => publish({ error: errorMessage(error) }),
      });
    } catch (error) {
      publish({ error: errorMessage(error) });
    }
  }
  function unobserve() {
    stopObserving?.();
    stopObserving = null;
  }
  async function withdraw(
    id: string,
  ): Promise<TakeResult | { kind: "missing" }> {
    removed.add(id);
    publish();
    function bringBack(message: string) {
      removed.delete(id);
      publish();
      return failed(message);
    }
    try {
      const result = await port.withdraw(agentId, id);
      if (result.withdrawn) {
        const { text, attachments } = result.item;
        return {
          kind: "taken",
          text,
          ...(attachments?.length ? { attachments } : {}),
        };
      }
      return result.reason === "not_found"
        ? { kind: "missing" }
        : bringBack(MISSED[result.reason]);
    } catch (error) {
      return bringBack(errorMessage(error));
    }
  }
  async function remove(id: string): Promise<QueueResult> {
    const result = await withdraw(id);
    return result.kind === "failed" ? result : DONE;
  }
  async function sendNow(
    id: string,
    behavior: "steer" | "interrupt",
  ): Promise<QueueResult> {
    try {
      const result = await port.promote(agentId, id, behavior);
      return result.promoted ? DONE : failed(MISSED[result.reason]);
    } catch (error) {
      return failed(errorMessage(error));
    }
  }
  return {
    supported: true,
    subscribe(listener: () => void) {
      const stop = emitter.subscribe(listener);
      listeners++;
      if (listeners === 1) observe();
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        stop();
        listeners--;
        if (listeners > 0) return;
        unobserve();
        listed = [];
        snapshot = EMPTY;
      };
    },
    getSnapshot: () => snapshot,
    async enqueue(text: string, prepare?: PrepareExtras): Promise<QueueResult> {
      try {
        await port.enqueue(agentId, text, await prepare?.());
        return DONE;
      } catch (error) {
        return failed(errorMessage(error));
      }
    },
    sendNow,
    async resume(): Promise<QueueResult> {
      const newest = snapshot.items.findLast((item) => item.state === "queued");
      return newest ? sendNow(newest.id, "steer") : DONE;
    },
    remove,
    async take(id: string): Promise<TakeResult> {
      const item = snapshot.items.find((entry) => entry.id === id);
      if (!item) return failed(MISSED.not_found);
      const refusal = editRefusal(item);
      if (refusal) return failed(refusal);
      const result = await withdraw(id);
      return result.kind === "missing" ? failed(MISSED.not_found) : result;
    },
    async clear(): Promise<QueueResult> {
      const own = snapshot.items.filter(
        (item) => item.state === "queued" && item.sender.kind === "user",
      );
      const results = await Promise.all(own.map((item) => remove(item.id)));
      return results.find((result) => result.kind === "failed") ?? DONE;
    },
    /** Starts reading when subscribing failed because the host was disconnected. */
    resync() {
      if (listeners > 0 && !stopObserving) observe();
    },
    close() {
      unobserve();
      emitter.clear();
    },
  };
}

/** Every agent's queue on one host. A null port is a host without message queues. */
export function createAgentQueues(
  port: AgentQueuePort | null,
): AgentQueues & { resync(): void; close(): void } {
  if (!port) {
    const unsupported = unavailableQueue(
      "Update this agent's host to queue messages (Paseo 0.18.2 or newer)",
    );
    return { forAgent: () => unsupported, resync() {}, close() {} };
  }
  const queues = new Map<string, ReturnType<typeof createAgentQueue>>();
  return {
    forAgent(agentId) {
      let queue = queues.get(agentId);
      if (!queue) {
        queue = createAgentQueue(port, agentId);
        queues.set(agentId, queue);
      }
      return queue;
    },
    resync() {
      for (const queue of queues.values()) queue.resync();
    },
    close() {
      for (const queue of queues.values()) queue.close();
    },
  };
}

/** Sends to an idle agent, or queues behind its running turn; works with no pane open. */
export async function submitPrompt(
  timelines: Pick<TimelineRegistry, "acquire">,
  queues: AgentQueues,
  agent: PaseoAgent,
  text: string,
): Promise<{ kind: "sent" | "queued" } | Failed> {
  const held = timelines.acquire(agent);
  try {
    await held.store.open();
    const store = held.store;
    const { status, error, turn } = store.getSnapshot();
    if (status !== "ready") return failed(error ?? "Agent unavailable");
    if (turn.kind === "running" || turn.kind === "stopping") {
      const result = await queues.forAgent(agent.id).enqueue(text);
      return result.kind === "failed" ? result : { kind: "queued" };
    }
    await store.send(text);
    const failure = store.getSnapshot().lastActionError;
    return failure ? failed(failure) : { kind: "sent" };
  } finally {
    held.release();
  }
}
