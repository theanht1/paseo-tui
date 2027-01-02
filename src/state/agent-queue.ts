import { randomUUID } from "node:crypto";
import type {
  PaseoAgent,
  PaseoAgentQueueItem,
  PaseoAgentQueuePromoteResult,
} from "@getpaseo/client";
import {
  type AgentAttachment,
  type AgentQueuePort,
  type MessageExtras,
  type PrepareExtras,
  UnansweredError,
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
  /** The host is slow to accept a message, or may or may not have it; its text is still a draft. */
  unaccepted?: "waiting" | "unconfirmed";
}
type Failed = { kind: "failed"; message: string };
export type QueueResult = { kind: "done" } | Failed;
export type TakeResult =
  | { kind: "taken"; text: string; attachments?: readonly AgentAttachment[] }
  | Failed;
/** The host has not answered; `settled` follows once it is known what became of the request. */
export interface Unanswered<Result> {
  kind: "unanswered";
  message: string;
  settled: Promise<Result>;
}
export interface UnansweredMessage extends Unanswered<QueueResult> {
  /** Forgets the message, whose `settled` then never follows. */
  giveUp(): void;
}
export interface UnconfirmedMessage {
  /** Sends it again; the host takes it only once, and then its `settled` follows. */
  retry(): Promise<QueueResult>;
}
/** One agent's messages waiting on its host. */
export interface AgentQueue {
  /** False when the host cannot queue messages; every request then fails. */
  readonly supported: boolean;
  subscribe(listener: () => void): () => void;
  getSnapshot(): AgentQueueSnapshot;
  /** `attached` are the prompt's attachments that `prepare` gets ready. */
  enqueue(
    text: string,
    prepare?: PrepareExtras,
    attached?: readonly object[],
  ): Promise<QueueResult | UnansweredMessage>;
  /**
   * The message the host may already have that the prompt still holds: `text` starts with its
   * text and `attached` has its attachments. `retry` sends it instead of the prompt. Messages
   * neither this prompt nor `others`, the agent's other prompts, still hold are given up.
   */
  unconfirmed(
    text: string,
    attached?: readonly object[],
    others?: readonly string[],
  ): UnconfirmedMessage | null;
  /** Whether the host has a message of this id, queued or in the chat as far back as `since`. */
  has(
    id: string,
    since: string,
  ): Promise<{ kind: "checked"; has: boolean } | Failed>;
  /** Sends the message, and all before it, into the running turn or replacing it. */
  sendNow(id: string, behavior: "steer" | "interrupt"): Promise<QueueResult>;
  /** Sends every waiting message, which unpauses the queue. */
  resume(): Promise<QueueResult>;
  remove(id: string): Promise<QueueResult>;
  /** Removes the message and returns its text and attachments (to edit it in the prompt). */
  take(id: string): Promise<TakeResult | Unanswered<TakeResult>>;
  /** Removes the user's own waiting messages. */
  clear(): Promise<QueueResult>;
}
export interface AgentQueues {
  forAgent(agentId: string): AgentQueue;
}

const EMPTY: AgentQueueSnapshot = { items: [], paused: false, error: null };
const DONE: QueueResult = { kind: "done" };
/** How long the host may take to accept a message before the queue says it is waiting. */
export const SLOW_MS = 3000;
/** How long a request holds up the prompt; the host itself may take 5 s to answer. */
export const UNANSWERED_MS = 10_000;
const NOT_ANSWERED = "The host has not answered yet";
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
/** What the request answers, or null when it takes longer than `UNANSWERED_MS`. */
async function soon<T>(request: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), UNANSWERED_MS);
  });
  try {
    return await Promise.race([request, late]);
  } finally {
    clearTimeout(timer);
  }
}
function taken({
  text,
  attachments,
}: PaseoAgentQueueItem): Extract<TakeResult, { kind: "taken" }> {
  return {
    kind: "taken",
    text,
    ...(attachments?.length ? { attachments } : {}),
  };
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
    unconfirmed: () => null,
    has: refuse,
    sendNow: refuse,
    resume: refuse,
    remove: refuse,
    take: refuse,
    clear: refuse,
  };
}

/** A message sent here that the host is not yet known to have or to have refused. */
interface Sending {
  text: string;
  /** What the prompt had attached, to tell whether it still does. */
  attached: readonly object[];
  /** Sent again unchanged: the host refuses a known id with other content. */
  extras: MessageExtras;
  state: "sent" | "waiting" | "unconfirmed";
  settle(result: QueueResult): void;
}
type Withdrawal =
  | Extract<TakeResult, { kind: "taken" }>
  | { kind: "missing" }
  | { kind: "dispatching" }
  | { kind: "error"; error: unknown };

function createAgentQueue(port: AgentQueuePort, agentId: string) {
  const emitter = createEmitter();
  let listed: readonly PaseoAgentQueueItem[] = [];
  /** Messages removed here. The host never reuses an id, so they stay hidden. */
  const removed = new Set<string>();
  /** Messages sent now from here: shown as sending until the host refuses, or lists them anew. */
  const promoting = new Map<string, "asked" | "answered">();
  /** By message id, oldest first. */
  const sending = new Map<string, Sending>();
  /** Messages whose unanswered withdrawal is being followed. */
  const taking = new Set<string>();
  /** Called when the host is heard from again, or the queue closes. */
  const waiting = new Set<() => void>();
  let closed = false;
  let snapshot = EMPTY;
  let listeners = 0;
  let stopObserving: (() => void) | null = null;
  function publish(
    patch: Partial<Pick<AgentQueueSnapshot, "paused" | "error">> = {},
  ) {
    const unaccepted = [...sending.values()].findLast(
      ({ state }) => state !== "sent",
    )?.state;
    snapshot = {
      paused: snapshot.paused,
      error: snapshot.error,
      ...patch,
      items: listed
        .filter((item) => !removed.has(item.id))
        .map((item) =>
          promoting.has(item.id) ? { ...item, state: "dispatching" } : item,
        ),
      ...(unaccepted && unaccepted !== "sent" ? { unaccepted } : {}),
    };
    emitter.notify();
  }
  function heard() {
    const wake = [...waiting];
    waiting.clear();
    for (const resolve of wake) resolve();
  }
  function settleSending(id: string, result: QueueResult) {
    const message = sending.get(id);
    if (!message) return;
    sending.delete(id);
    publish();
    message.settle(result);
  }
  function doubt(id: string, state: "waiting" | "unconfirmed") {
    const message = sending.get(id);
    if (!message) return;
    message.state = state;
    publish();
  }
  /** Looks for an unconfirmed message on the host; not finding it proves nothing. */
  async function confirm(id: string) {
    try {
      const found = await port.find(agentId, id);
      if (found !== "missing") settleSending(id, DONE);
    } catch {
      // Looked for again after the next reconnect.
    }
  }
  async function retry({ text, extras }: Sending): Promise<QueueResult> {
    const answer = port.enqueue(agentId, text, extras).then(
      () => {
        settleSending(extras.messageId, DONE);
        return DONE;
      },
      (error: unknown) => failed(errorMessage(error)),
    );
    return (await soon(answer)) ?? failed(NOT_ANSWERED);
  }
  function observe() {
    try {
      stopObserving = port.observe(agentId, {
        update(state) {
          listed = state.items;
          for (const [id, state] of promoting)
            if (state === "answered") promoting.delete(id);
          publish({ paused: state.held, error: null });
          for (const { id } of listed) settleSending(id, DONE);
          heard();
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
  function bringBack(id: string) {
    removed.delete(id);
    publish();
  }
  async function withdraw(id: string): Promise<Withdrawal> {
    removed.add(id);
    publish();
    try {
      const result = await port.withdraw(agentId, id);
      if (!result.withdrawn && result.reason === "already_dispatching") {
        bringBack(id);
        return { kind: "dispatching" };
      }
      // A slow answer finds the row listed again.
      removed.add(id);
      publish();
      return result.withdrawn ? taken(result.item) : { kind: "missing" };
    } catch (error) {
      bringBack(id);
      return { kind: "error", error };
    }
  }
  function toTaken(result: Withdrawal): TakeResult {
    switch (result.kind) {
      case "taken":
        return result;
      case "missing":
        return failed(MISSED.not_found);
      case "dispatching":
        return failed(MISSED.already_dispatching);
      case "error":
        return failed(errorMessage(result.error));
    }
  }
  /**
   * Withdraws a message again after an unanswered request, until the host says where it is.
   * The first request may have removed it, so `item` is kept unless the message was sent.
   */
  async function takeAgain(item: PaseoAgentQueueItem): Promise<TakeResult> {
    const { id } = item;
    for (;;) {
      const news = new Promise<void>((resolve) => waiting.add(resolve));
      const result = await withdraw(id);
      if (result.kind === "taken" || result.kind === "dispatching")
        return toTaken(result);
      if (result.kind === "missing") {
        const found = await port
          .find(agentId, id, item.enqueuedAt)
          .catch(() => null);
        if (found === "sent") return failed("That message was already sent");
        if (found) return taken(item);
      }
      if (closed) return taken(item);
      await news;
    }
  }
  async function remove(id: string): Promise<QueueResult> {
    const result = await withdraw(id);
    if (result.kind === "missing") return DONE;
    const taken = toTaken(result);
    return taken.kind === "failed" ? taken : DONE;
  }
  async function sendNow(
    id: string,
    behavior: "steer" | "interrupt",
  ): Promise<QueueResult> {
    const { items } = snapshot;
    const last = items.findIndex((item) => item.id === id);
    if (items[last]?.state === "dispatching")
      return failed(MISSED.already_dispatching);
    const ids = items
      .slice(0, last + 1)
      .flatMap((item) => (item.state === "queued" ? [item.id] : []));
    for (const sent of ids) promoting.set(sent, "asked");
    publish();
    function refused(message: string) {
      for (const sent of ids) promoting.delete(sent);
      publish();
      return failed(message);
    }
    try {
      const result = await port.promote(agentId, id, behavior);
      if (!result.promoted) return refused(MISSED[result.reason]);
      for (const sent of ids) promoting.set(sent, "answered");
      return DONE;
    } catch (error) {
      return refused(errorMessage(error));
    }
  }
  return {
    supported: true,
    subscribe(listener: () => void) {
      const stop = emitter.subscribe(listener);
      listeners++;
      if (listeners === 1) {
        if (sending.size) publish();
        observe();
      }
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
    async enqueue(
      text: string,
      prepare?: PrepareExtras,
      attached: readonly object[] = [],
    ): Promise<QueueResult | UnansweredMessage> {
      let extras: MessageExtras;
      try {
        // Uploads take as long as they need; only the host's answer is timed.
        extras = prepare
          ? await prepare()
          : { messageId: randomUUID(), attachments: [] };
      } catch (error) {
        return failed(errorMessage(error));
      }
      const id = extras.messageId;
      const settled = new Promise<QueueResult>((settle) => {
        sending.set(id, { text, attached, extras, state: "sent", settle });
      });
      const slow = setTimeout(() => doubt(id, "waiting"), SLOW_MS);
      /** Null when the connection was lost before the answer. */
      const answer = port.enqueue(agentId, text, extras).then(
        () => DONE,
        (error: unknown) =>
          error instanceof UnansweredError ? null : failed(errorMessage(error)),
      );
      void answer.then((result) => result && settleSending(id, result));
      const result = await soon(Promise.race([settled, answer]));
      clearTimeout(slow);
      if (result) return result;
      doubt(id, "unconfirmed");
      void confirm(id);
      return {
        kind: "unanswered",
        message:
          "The host has not confirmed your message, so it stays in the prompt",
        settled,
        giveUp() {
          sending.delete(id);
          publish();
        },
      };
    },
    unconfirmed(
      text: string,
      attached: readonly object[] = [],
      others: readonly string[] = [],
    ): UnconfirmedMessage | null {
      let found: UnconfirmedMessage | null = null;
      const before = sending.size;
      for (const [id, message] of sending) {
        if (message.state !== "unconfirmed") continue;
        const kept = message.attached.every((item) => attached.includes(item));
        if (kept && text.startsWith(message.text))
          found = { retry: () => retry(message) };
        else if (
          !kept ||
          !others.some((other) => other.startsWith(message.text))
        )
          sending.delete(id);
      }
      if (sending.size < before) publish();
      return found;
    },
    async has(id: string, since: string) {
      try {
        const found = await soon(port.find(agentId, id, since));
        return found
          ? { kind: "checked" as const, has: found !== "missing" }
          : failed(NOT_ANSWERED);
      } catch (error) {
        return failed(errorMessage(error));
      }
    },
    sendNow,
    async resume(): Promise<QueueResult> {
      const newest = snapshot.items.findLast((item) => item.state === "queued");
      if (!newest) return DONE;
      const result = await soon(sendNow(newest.id, "steer"));
      return result ?? failed(NOT_ANSWERED);
    },
    remove,
    async take(id: string): Promise<TakeResult | Unanswered<TakeResult>> {
      const item = snapshot.items.find((entry) => entry.id === id);
      if (!item) return failed(MISSED.not_found);
      const refusal = editRefusal(item);
      if (refusal) return failed(refusal);
      if (taking.has(id)) return failed(NOT_ANSWERED);
      const request = withdraw(id);
      const result = await soon(request);
      const lost =
        result?.kind === "error" && result.error instanceof UnansweredError;
      if (result && !lost) return toTaken(result);
      if (!result) bringBack(id);
      taking.add(id);
      const settled = request
        .then((late) =>
          late.kind === "error" ? takeAgain(item) : toTaken(late),
        )
        .finally(() => taking.delete(id));
      return {
        kind: "unanswered",
        message:
          "The host has not answered; the message will move to the prompt or stay queued",
        settled,
      };
    },
    async clear(): Promise<QueueResult> {
      const own = snapshot.items.filter(
        (item) => item.state === "queued" && item.sender.kind === "user",
      );
      const results = await Promise.all(own.map((item) => remove(item.id)));
      return results.find((result) => result.kind === "failed") ?? DONE;
    },
    /** After a reconnect: settles what went unanswered, and starts reading if that failed before. */
    resync() {
      heard();
      for (const [id, { state }] of sending)
        if (state === "unconfirmed") void confirm(id);
      if (listeners > 0 && !stopObserving) observe();
    },
    close() {
      closed = true;
      heard();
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
      if (result.kind === "unanswered") {
        result.giveUp();
        return failed(
          "The host has not confirmed it, so it may still be queued",
        );
      }
      return result.kind === "failed" ? result : { kind: "queued" };
    }
    const failure = await store.send(text);
    return failure ? failed(failure.message) : { kind: "sent" };
  } finally {
    held.release();
  }
}
