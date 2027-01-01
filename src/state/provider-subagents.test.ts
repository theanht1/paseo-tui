import type { PaseoAgentTimelineEvent } from "@getpaseo/client";
import type { ProviderSubagentDescriptorPayload } from "@getpaseo/protocol/messages";
import { expect, it } from "vitest";
import type {
  ProviderSubagentPort,
  ProviderSubagentUpdate,
} from "../connection/ports.js";
import { createProviderSubagentStore } from "./provider-subagents.js";
import { createTimelineStore } from "./timeline-store.js";

function descriptor(
  id: string,
  status: ProviderSubagentDescriptorPayload["status"] = "running",
): ProviderSubagentDescriptorPayload {
  return {
    id,
    parentAgentId: "parent",
    provider: "claude",
    title: id,
    description: null,
    status,
    createdAt: "2026-11-04T00:00:00Z",
    updatedAt: "2026-11-04T00:00:00Z",
    toolCallId: null,
  };
}
class FakePort implements ProviderSubagentPort {
  lists: string[] = [];
  fetches: unknown[] = [];
  handler: ((update: ProviderSubagentUpdate) => void) | null = null;
  async list(parentAgentId: string) {
    this.lists.push(parentAgentId);
    return [descriptor("a")];
  }
  observe(handler: (update: ProviderSubagentUpdate) => void) {
    this.handler = handler;
    return () => {
      this.handler = null;
    };
  }
  async timeline(
    parentAgentId: string,
    subagentId: string,
    options: Parameters<ProviderSubagentPort["timeline"]>[2],
  ): ReturnType<ProviderSubagentPort["timeline"]> {
    this.fetches.push([parentAgentId, subagentId, options.direction]);
    return {
      epoch: "e",
      error: null,
      reset: false,
      staleCursor: false,
      gap: false,
      hasOlder: false,
      hasNewer: false,
      endCursor: { epoch: "e", seq: 1 },
      window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
      rows: [
        {
          seq: 1,
          timestamp: "2026-11-04T00:00:00Z",
          item: { type: "assistant_message" as const, text: "child says hi" },
        },
      ],
    };
  }
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

it("lists a tracked parent once and applies upsert and remove updates", async () => {
  const port = new FakePort();
  const store = createProviderSubagentStore(port);
  store.track("parent");
  store.track("parent");
  await flush();
  expect(port.lists).toEqual(["parent"]);
  expect(store.getSnapshot().map((d) => d.id)).toEqual(["a"]);
  port.handler?.({ kind: "upsert", subagent: descriptor("b", "completed") });
  port.handler?.({ kind: "upsert", subagent: descriptor("a", "failed") });
  expect(store.getSnapshot().map((d) => [d.id, d.status])).toEqual([
    ["a", "failed"],
    ["b", "completed"],
  ]);
  port.handler?.({ kind: "remove", parentAgentId: "parent", subagentId: "a" });
  expect(store.getSnapshot().map((d) => d.id)).toEqual(["b"]);
  store.close();
  expect(port.handler).toBeNull();
});

it("serves a read-only child timeline with live rows to the timeline store", async () => {
  const port = new FakePort();
  const store = createProviderSubagentStore(port);
  const timeline = createTimelineStore(store.timelinePort("parent", "a"));
  await timeline.open();
  expect(timeline.getSnapshot().rows.map((row) => row.item)).toEqual([
    { type: "assistant_message", text: "child says hi" },
  ]);
  port.handler?.({
    kind: "timeline",
    parentAgentId: "parent",
    subagentId: "a",
    provider: "claude",
    item: { type: "assistant_message", text: "more" },
    timestamp: "2026-11-04T00:00:01Z",
    seq: 2,
    epoch: "e",
  });
  port.handler?.({
    kind: "timeline",
    parentAgentId: "parent",
    subagentId: "other",
    provider: "claude",
    item: { type: "assistant_message", text: "not mine" },
    timestamp: "2026-11-04T00:00:01Z",
    seq: 3,
    epoch: "e",
  });
  await flush();
  expect(timeline.getSnapshot().rows.map((row) => row.seq)).toEqual([1, 2]);
  await timeline.send("hello");
  expect(timeline.getSnapshot().lastActionError).toMatch(/read-only/);
  expect(port.fetches).toEqual([["parent", "a", "tail"]]);
  const seen: PaseoAgentTimelineEvent[] = [];
  const release = store.timelinePort("parent", "a").subscribe((event) => {
    seen.push(event);
  });
  release();
  expect(seen).toEqual([]);
});

it("pages a child's older rows in, each tool call once", async () => {
  const port = new FakePort();
  const text = (seq: number) => ({
    seq,
    timestamp: "t",
    item: { type: "assistant_message" as const, text: `${seq} ` },
  });
  const slow = {
    seq: 5,
    seqStart: 1,
    seqEnd: 5,
    sourceSeqRanges: [
      { startSeq: 1, endSeq: 1 },
      { startSeq: 5, endSeq: 5 },
    ],
    timestamp: "t",
    item: {
      type: "tool_call" as const,
      callId: "slow",
      name: "shell",
      status: "completed" as const,
      error: null,
      detail: { type: "shell" as const, command: "sleep" },
    },
  };
  const cursors: unknown[] = [];
  const single = port.timeline.bind(port);
  port.timeline = async (parent, child, options) => {
    const page = {
      ...(await single(parent, child, options)),
      endCursor: { epoch: "e", seq: 5 },
      window: { minSeq: 1, maxSeq: 5, nextSeq: 6 },
    };
    if (options.direction === "tail")
      return {
        ...page,
        hasOlder: true,
        startCursor: { epoch: "e", seq: 3 },
        rows: [text(3), text(4)],
      };
    cursors.push(options);
    return {
      ...page,
      startCursor: { epoch: "e", seq: 1 },
      rows: [slow, text(2)],
    };
  };
  const store = createProviderSubagentStore(port);
  const timeline = createTimelineStore(store.timelinePort("parent", "a"));
  await timeline.open();
  expect(timeline.getSnapshot().rows.map(({ seq }) => seq)).toEqual([3, 4]);
  expect(await timeline.older?.()).toBe(false);
  expect(cursors).toEqual([
    { direction: "before", limit: 200, cursor: { epoch: "e", seq: 3 } },
  ]);
  expect(timeline.getSnapshot().rows.map(({ seq }) => seq)).toEqual([
    5, 2, 3, 4,
  ]);
});

it("keeps an archived subagent's descriptor, so its open chat stays", async () => {
  const port = new FakePort();
  const store = createProviderSubagentStore(port);
  store.track("parent");
  await flush();
  const archivedAt = "2026-11-04T01:00:00Z";
  port.handler?.({
    kind: "upsert",
    subagent: { ...descriptor("a", "completed"), archivedAt },
  });
  expect(store.getSnapshot()).toMatchObject([{ id: "a", archivedAt }]);
});
