import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { expect, it } from "vitest";
import { deferred, FakeAgent, settle } from "../test/fake-agent-port.js";
import { agent, page } from "../test/fixtures.js";
import { toBlocks } from "../ui/timeline/blocks.js";
import type { AgentHistoryPort, TimelinePage } from "./ports.js";
import {
  type CachedTimeline,
  createTimelineStore,
  type TimelineCacheEntry,
  type TimelineRow,
} from "./timeline-store.js";

function row(seq: number): TimelineRow {
  return {
    seq,
    timestamp: "2026-11-03T00:00:00Z",
    item: { type: "assistant_message", text: String(seq) },
  };
}
const cached: CachedTimeline = {
  epoch: "epoch",
  seq: 2,
  rows: [row(1), row(2)],
};
class FakeCache implements TimelineCacheEntry {
  saved: CachedTimeline[] = [];
  constructor(private readonly value: CachedTimeline | null) {}
  async load() {
    return this.value;
  }
  save(timeline: CachedTimeline) {
    this.saved.push(timeline);
  }
}
function setup(value: CachedTimeline | null = cached) {
  const port = new FakeAgent();
  const cache = new FakeCache(value);
  const store = createTimelineStore(port, cache);
  const sequences = () => store.getSnapshot().rows.map(({ seq }) => seq);
  return { port, cache, store, sequences };
}

it("shows cached rows before the subscription is ready", async () => {
  const { port, store, sequences } = setup();
  port.ready = deferred<void>().promise;
  void store.open();
  await settle();
  expect(store.getSnapshot().status).toBe("updating");
  expect(sequences()).toEqual([1, 2]);
});
it("fetches only what is new", async () => {
  const { port, store, sequences } = setup();
  port.afterPages = [page([3])];
  await store.open();
  expect(port.afterCalls).toEqual([{ epoch: "epoch", seq: 2 }]);
  expect(port.tailCalls).toEqual([]);
  expect(sequences()).toEqual([1, 2, 3]);
  expect(store.getSnapshot().status).toBe("ready");
});
it("reloads the tail when the cached cursor is stale", async () => {
  const { port, store, sequences } = setup();
  port.afterPages = [page([9], { epoch: "new", staleCursor: true })];
  port.tail = page([8, 9], { epoch: "new" });
  await store.open();
  expect(port.afterCalls).toHaveLength(1);
  expect(sequences()).toEqual([8, 9]);
  expect(store.getSnapshot().epoch).toBe("new");
});
it("reloads the tail when more than a page is new", async () => {
  const { port, store, sequences } = setup();
  port.afterPages = [page([3], { hasNewer: true })];
  port.tail = page([800, 801]);
  await store.open();
  expect(port.afterCalls).toHaveLength(1);
  expect(port.tailCalls).toEqual([200]);
  expect(sequences()).toEqual([800, 801]);
});
it("takes the turn and permissions from the live agent while updating", async () => {
  const { port } = setup();
  const permission = {
    id: "p",
    name: "write",
    kind: "tool" as const,
    provider: "codex",
  };
  port.current = agent("a", {
    status: "running",
    pendingPermissions: [permission],
  });
  port.ready = deferred<void>().promise;
  const store = createTimelineStore(port, new FakeCache(cached));
  void store.open();
  await settle();
  expect(store.getSnapshot()).toMatchObject({
    status: "updating",
    turn: { kind: "running" },
    pendingPermissions: [permission],
  });
});
it("applies events that arrive while updating", async () => {
  const { port, store, sequences } = setup();
  const update = deferred<TimelinePage>();
  port.afterPages = [update.promise];
  const opened = store.open();
  await settle();
  port.timeline(4);
  update.resolve(page([3]));
  await opened;
  expect(sequences()).toEqual([1, 2, 3, 4]);
});
it("keeps cached rows when the update fails", async () => {
  const { port, store, sequences } = setup();
  port.ready = Promise.reject(Error("host went away"));
  await store.open();
  expect(store.getSnapshot()).toMatchObject({
    status: "error",
    error: "host went away",
  });
  expect(sequences()).toEqual([1, 2]);
});
it("pages older rows only after the update", async () => {
  const port = new FakeAgent();
  const update = deferred<TimelinePage>();
  port.afterPages = [update.promise];
  port.tail = page([800, 801]);
  const before: number[] = [];
  const history: AgentHistoryPort = {
    async fetchBefore(cursor) {
      before.push(cursor.seq);
      return { ...page([799]), hasOlder: true };
    },
    search: null,
    prompts: null,
    rewind: null,
    forkContext: null,
    setThinking: null,
  };
  const store = createTimelineStore(
    Object.assign(port, { history }),
    new FakeCache(cached),
  );
  void store.open();
  await settle();
  const older = store.older?.();
  await settle();
  expect(before).toEqual([]);
  update.resolve(page([3], { hasNewer: true }));
  await older;
  expect(before).toEqual([800]);
  expect(store.getSnapshot().rows.map(({ seq }) => seq)).toEqual([
    799, 800, 801,
  ]);
});
it("saves the last 200 rows when it closes", async () => {
  const { port, cache, store } = setup(null);
  const seqs = Array.from({ length: 250 }, (_, index) => index + 1);
  port.tail = page(seqs, {
    entries: page(seqs).entries.map((entry) => ({
      ...entry,
      item: { type: "user_message", text: String(entry.seqEnd) },
    })),
  });
  await store.open();
  store.close();
  expect(cache.saved).toHaveLength(1);
  expect(cache.saved[0]).toMatchObject({ epoch: "epoch", seq: 250 });
  expect(cache.saved[0]?.rows.map(({ seq }) => seq)).toEqual(
    Array.from({ length: 200 }, (_, index) => index + 51),
  );
});
/** Rows 1 and 2 as the daemon keeps them apart: replies of different turns. */
function separateReplies() {
  return page([1, 2], {
    entries: page([1, 2]).entries.map((entry) => ({
      ...entry,
      turnId: `turn ${entry.seqEnd}`,
    })),
  });
}
/** Pushes live items after the tail's rows 1 and 2, one sequence each. */
async function stream(port: FakeAgent, items: AgentTimelineItem[]) {
  for (const [index, item] of items.entries())
    port.push({
      agentId: "a",
      epoch: "epoch",
      seq: index + 3,
      timestamp: "t",
      event: { type: "timeline", provider: "codex", item, turnId: "turn" },
    });
  await settle();
}
/** A prompt, then a reply streamed in `count` chunks. */
function longReply(count: number): AgentTimelineItem[] {
  return [
    { type: "user_message", text: "question" },
    ...Array.from(
      { length: count },
      (_, index): AgentTimelineItem => ({
        type: "assistant_message",
        text: `[${index}]`,
        messageId: "m",
      }),
    ),
  ];
}
const wholeReply = (count: number) =>
  Array.from({ length: count }, (_, index) => `[${index}]`).join("");
it("saves a long streamed reply whole, with what came before it", async () => {
  const { port, cache, store } = setup(null);
  port.tail = separateReplies();
  await store.open();
  await stream(port, longReply(300));
  store.close();
  const saved = cache.saved[0];
  expect(saved?.seq).toBe(303);
  expect(saved?.rows.map(({ seq }) => seq)).toEqual([1, 2, 3, 303]);
  expect(saved?.rows.at(-1)?.item).toMatchObject({ text: wholeReply(300) });
});
it("keeps a reply longer than the live row cap whole on screen", async () => {
  const { port, store } = setup(null);
  port.tail = separateReplies();
  await store.open();
  await stream(port, longReply(700));
  const blocks = toBlocks(store.getSnapshot().rows);
  expect(blocks.map(({ kind }) => kind)).toEqual([
    "assistant",
    "user",
    "assistant",
  ]);
  expect(blocks.at(-1)).toMatchObject({
    // The key a selection or an expanded block is remembered by must not change.
    key: "assistant:4",
    text: wholeReply(700),
  });
});
it("saves only the latest update of each tool call", async () => {
  const { port, cache, store } = setup(null);
  port.tail = separateReplies();
  await store.open();
  const call = (status: "running" | "completed"): AgentTimelineItem => ({
    type: "tool_call",
    callId: "call",
    name: "shell",
    status,
    error: null,
    detail: { type: "shell", command: "ls" },
  });
  await stream(port, [
    ...Array.from({ length: 250 }, () => call("running")),
    call("completed"),
  ]);
  store.close();
  expect(cache.saved[0]?.rows.map(({ seq }) => seq)).toEqual([1, 2, 253]);
});
it("does not join messages of different turns or ids", async () => {
  const { port, cache, store } = setup(null);
  port.tail = separateReplies();
  await store.open();
  const text = (messageId: string): AgentTimelineItem => ({
    type: "assistant_message",
    text: messageId,
    messageId,
  });
  await stream(port, [text("m1"), text("m2")]);
  store.close();
  expect(cache.saved[0]?.rows.map(({ seq }) => seq)).toEqual([1, 2, 3, 4]);
});
it("shows cached rows when the error event arrives before they load", async () => {
  const port = new FakeAgent();
  const load = deferred<CachedTimeline | null>();
  const store = createTimelineStore(port, {
    load: () => load.promise,
    save() {},
  });
  port.ready = deferred<void>().promise;
  void store.open();
  port.push({ agentId: "a", event: { type: "error", error: "offline" } });
  load.resolve(cached);
  await settle();
  expect(store.getSnapshot()).toMatchObject({
    status: "error",
    error: "offline",
    rows: cached.rows,
  });
});
it("keeps the saved timeline when it closes before the update finishes", async () => {
  const { port, cache, store } = setup();
  port.afterPages = [deferred<TimelinePage>().promise];
  void store.open();
  await settle();
  store.close();
  expect(cache.saved.at(-1)).toEqual(cached);
});
it("saves nothing when it closes before anything loaded", async () => {
  const { port, cache, store } = setup(null);
  port.ready = deferred<void>().promise;
  void store.open();
  await settle();
  store.close();
  expect(cache.saved).toEqual([]);
});
