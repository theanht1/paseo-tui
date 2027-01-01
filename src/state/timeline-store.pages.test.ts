import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { describe, expect, it } from "vitest";
import { deferred, settle } from "../test/fake-agent-port.js";
import { PagedHost } from "../test/paged-host.js";
import { type Block, toBlocks } from "../ui/timeline/blocks.js";
import {
  type CachedTimeline,
  createTimelineStore,
  type TimelineStore,
} from "./timeline-store.js";

const user = (text: string): AgentTimelineItem => ({
  type: "user_message",
  text,
});
const reply = (text: string, messageId = "m"): AgentTimelineItem => ({
  type: "assistant_message",
  text,
  messageId,
});
const thought = (text: string): AgentTimelineItem => ({
  type: "reasoning",
  text,
});
const notice = (message: string): AgentTimelineItem => ({
  type: "notification",
  level: "info",
  message,
});
const tool = (
  callId: string,
  status: "running" | "completed",
): AgentTimelineItem => ({
  type: "tool_call",
  callId,
  name: "shell",
  status,
  error: null,
  detail: { type: "shell", command: callId },
});

function describeBlock(block: Block): string {
  if (block.kind === "tool") return `${block.call.callId} ${block.call.status}`;
  if (block.kind === "user" || block.kind === "assistant") return block.text;
  if (block.kind === "reasoning") return `(${block.text})`;
  if (block.kind === "notice") return `! ${block.text}`;
  return block.kind;
}
function shown(store: TimelineStore) {
  return toBlocks(store.getSnapshot().rows).map(describeBlock);
}
/** What the host's whole history shows as, had it come in one page. */
function whole(host: PagedHost) {
  return toBlocks(
    host.rows.map((row) => ({ seq: row.seqEnd, item: row.item })),
  ).map(describeBlock);
}
async function pageToStart(store: TimelineStore) {
  let pages = 0;
  while (await store.older?.()) pages++;
  return pages + 1;
}
function opened(host: PagedHost) {
  const store = createTimelineStore(host);
  return store.open().then(() => store);
}
/** A turn whose background command starts first and ends last. */
function longTurn(host: PagedHost, turn = "turn") {
  const slow = turn === "turn" ? "slow" : `${turn} slow`;
  const quick = (index: number) => `${turn} quick ${index}`;
  host.record(user("go"), turn);
  host.record(tool(slow, "running"), turn);
  for (let index = 0; index < 4; index++) {
    host.record(thought(`think ${index} `), turn);
    host.record(thought("more"), turn);
    host.record(tool(quick(index), "running"), turn);
    host.record(tool(quick(index), "completed"), turn);
    host.record(reply(`part ${index} `, `${turn}${index}`), turn);
    host.record(reply("end", `${turn}${index}`), turn);
  }
  host.record(tool(slow, "completed"), turn);
  host.record(reply("done", `${turn} last`), turn);
}
function cacheOf(value: CachedTimeline | null) {
  const saved: CachedTimeline[] = [];
  return {
    saved,
    load: async () => value,
    save: (timeline: CachedTimeline) => saved.push(timeline),
  };
}
const restored = {
  agentId: "a",
  subscriptionId: "restored",
  event: { type: "subscription_restored" },
} as const;

describe.each([
  { name: "bounded pages", wholeTail: false },
  { name: "a tail of whole spans, as older hosts send", wholeTail: true },
])("timeline pages cut inside a turn: $name", ({ wholeTail }) => {
  it.each([1, 2, 3, 5, 7])(
    "stitches pages of %i rows into the whole history",
    async (maxRows) => {
      const host = new PagedHost(maxRows, wholeTail);
      longTurn(host);
      const store = await opened(host);
      await pageToStart(store);
      expect(shown(store)).toEqual(whole(host));
      const calls = host.beforeCalls.length;
      expect(await store.older?.()).toBe(false);
      expect(host.beforeCalls).toHaveLength(calls);
    },
  );
  it("shows a tool call once, settled, when its start is pages before its end", async () => {
    const host = new PagedHost(3, wholeTail);
    longTurn(host);
    const store = await opened(host);
    await pageToStart(store);
    expect(shown(store).slice(0, 2)).toEqual(["go", "slow completed"]);
    expect(shown(store).filter((text) => text.startsWith("slow"))).toEqual([
      "slow completed",
    ]);
  });
  it("settles a tool call live, then places it where it began once that pages in", async () => {
    const host = new PagedHost(2, wholeTail);
    host.record(user("go"));
    host.record(tool("slow", "running"));
    for (const index of [1, 2, 3]) host.record(notice(String(index)));
    const store = await opened(host);
    host.stream(tool("slow", "completed"));
    await settle();
    expect(shown(store)).toEqual(["! 2", "! 3", "slow completed"]);
    await pageToStart(store);
    expect(shown(store)).toEqual(whole(host));
  });
  it("joins a reply that goes on after a notice on another page", async () => {
    const host = new PagedHost(1, wholeTail);
    host.record(user("go"));
    host.record(reply("one "));
    host.record(notice("busy"));
    host.record(reply("two "));
    const store = await opened(host);
    host.record(reply("three"));
    host.push(restored);
    await settle();
    await pageToStart(store);
    expect(shown(store)).toEqual(["go", "one two three", "! busy"]);
  });
  it("adds nothing twice when rows stream in while an older page loads", async () => {
    const host = new PagedHost(2, wholeTail);
    host.record(user("go"));
    host.record(reply("one "));
    host.record(tool("slow", "running"));
    for (const index of [1, 2, 3]) host.record(notice(String(index)));
    const store = await opened(host);
    const gate = deferred<void>();
    host.beforeGate = gate.promise;
    // The host moves on before it reads the page, and the events arrive before the reply.
    host.stream(tool("slow", "completed"));
    host.stream(reply("two "));
    const older = store.older?.();
    host.stream(notice("4"));
    host.stream(reply("three"));
    gate.resolve();
    await older;
    await settle();
    await pageToStart(store);
    expect(shown(store)).toEqual(whole(host));
    expect(store.getSnapshot().status).toBe("ready");
  });
  it("catches up after a reconnect over several pages", async () => {
    const host = new PagedHost(3, wholeTail);
    host.record(user("go"));
    host.record(reply("one "));
    const store = await opened(host);
    host.record(reply("two"));
    longTurn(host);
    host.push(restored);
    await settle();
    expect(host.afterCalls.length).toBeGreaterThan(2);
    expect(shown(store)).toEqual(whole(host));
    host.stream(reply("live", "new"));
    await settle();
    expect(shown(store)).toEqual(whole(host));
  });
  it("leaves out an update to a row that is not loaded until that row pages in", async () => {
    const host = new PagedHost(2, wholeTail);
    host.record(user("go"));
    host.record(tool("slow", "running"));
    for (const index of [1, 2, 3]) host.record(notice(String(index)));
    const store = await opened(host);
    host.record(tool("slow", "completed"));
    host.push(restored);
    await settle();
    expect(shown(store)).toEqual(["! 2", "! 3"]);
    await pageToStart(store);
    expect(shown(store)).toEqual(whole(host));
  });
  it("pages back to a prompt and stops there", async () => {
    const host = new PagedHost(3, wholeTail);
    host.record(user("first"), "t0");
    for (const turn of ["t1", "t2", "t3"]) longTurn(host, turn);
    const prompt = host.record(user("target"), "t4");
    longTurn(host, "t4");
    const store = await opened(host);
    await store.reveal?.(prompt);
    const { rows } = store.getSnapshot();
    expect(rows.find(({ seq }) => seq === prompt)?.item).toEqual(
      user("target"),
    );
    // The page's edge can cut the first block: two replies that show as one.
    const loaded = shown(store).slice(1);
    expect(loaded).toEqual(whole(host).slice(-loaded.length));
    expect(loaded).toContain("target");
    expect(loaded).not.toContain("first");
    await pageToStart(store);
    expect(shown(store)).toEqual(whole(host));
  });
  it("drops what a rewind retired and pages back from the new tail", async () => {
    const host = new PagedHost(2, wholeTail);
    longTurn(host);
    const store = await opened(host);
    await store.older?.();
    host.rows = host.rows.slice(0, 4);
    host.push({
      agentId: "a",
      event: {
        type: "rewind",
        epoch: "epoch",
        seq: ++host.seq,
        retireFromSeq: 6,
      },
    });
    await settle();
    await pageToStart(store);
    expect(shown(store)).toEqual(whole(host));
  });
  it("starts over when the history is replaced, as after /clear", async () => {
    const host = new PagedHost(2, wholeTail);
    longTurn(host);
    const store = await opened(host);
    await store.older?.();
    host.epoch = "cleared";
    host.rows = [];
    host.seq = 0;
    host.stream(user("fresh"));
    await settle();
    expect(shown(store)).toEqual(["fresh"]);
    expect(await store.older?.()).toBe(false);
  });
  it("reopens from its own cache, catches up and pages back", async () => {
    const host = new PagedHost(3, wholeTail);
    longTurn(host);
    const first = cacheOf(null);
    const before = createTimelineStore(host, first);
    await before.open();
    await before.older?.();
    before.close();
    host.record(reply(" and more", "turn last"));
    host.record(tool("slow", "completed"));
    const stored: CachedTimeline = JSON.parse(JSON.stringify(first.saved[0]));
    const store = createTimelineStore(host, cacheOf(stored));
    await store.open();
    expect(host.tailCalls).toHaveLength(1);
    await pageToStart(store);
    expect(shown(store)).toEqual(whole(host));
  });
  it("reopens from a cache of the previous version, which kept no row starts", async () => {
    const host = new PagedHost(3, wholeTail);
    longTurn(host);
    const rows = host.rows
      .map(({ seqEnd, timestamp, item, turnId }) => ({
        seq: seqEnd,
        timestamp,
        item,
        turnId,
      }))
      .sort((a, b) => a.seq - b.seq)
      .slice(-6);
    const cache = cacheOf({ epoch: "epoch", seq: host.seq, rows });
    host.record(reply(" and more", "turn last"));
    const store = createTimelineStore(host, cache);
    await store.open();
    expect(shown(store).at(-1)).toBe("done and more");
    await pageToStart(store);
    expect(shown(store)).toEqual(whole(host));
  });
});

it("still pages back after the live row cap dropped rows from a fully loaded chat", async () => {
  const host = new PagedHost(200);
  host.record(user("go"));
  const store = await opened(host);
  expect(await store.older?.()).toBe(false);
  for (let index = 0; index < 600; index++) host.stream(notice(String(index)));
  await settle();
  expect(store.getSnapshot().rows).toHaveLength(500);
  await pageToStart(store);
  expect(shown(store)).toEqual(whole(host));
});
it("keeps a capped tool call where it began", async () => {
  const host = new PagedHost(200);
  host.record(user("go"));
  const store = await opened(host);
  for (let index = 0; index < 100; index++) host.stream(notice(String(index)));
  host.stream(tool("slow", "running"));
  for (let index = 0; index < 450; index++) host.stream(notice("later"));
  host.stream(tool("slow", "completed"));
  await settle();
  const rows = shown(store);
  expect(rows).toEqual(whole(host).slice(-rows.length));
});
