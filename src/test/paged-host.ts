import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { TimelineCursor } from "../connection/ports.js";
import type {
  AgentHistoryPort,
  OlderTimelinePage,
  TimelinePage,
} from "../state/ports.js";
import { FakeAgent } from "./fake-agent-port.js";

type Entry = TimelinePage["entries"][number];

/**
 * An agent whose history is paged as the daemon pages it: rows are whole and placed by
 * their first source sequence, and `tail` and `before` cut wherever `maxRows` runs out.
 * `wholeTail` is the daemon before 0.23 (and with `bounded_timeline_pages` off), whose
 * tail also holds every earlier row updated inside it.
 */
export class PagedHost extends FakeAgent {
  epoch = "epoch";
  rows: Entry[] = [];
  seq = 0;
  beforeCalls: number[] = [];
  /** Holds `before` replies back, once built, until it resolves. */
  beforeGate: Promise<void> = Promise.resolve();
  readonly history: AgentHistoryPort = {
    fetchBefore: (cursor, limit) => this.fetchBefore(cursor, limit),
    search: null,
    prompts: null,
    rewind: null,
    forkContext: null,
    setThinking: null,
  };
  constructor(
    readonly maxRows: number,
    readonly wholeTail = false,
  ) {
    super();
  }
  /** Records one source row, folding it into the row it continues. */
  record(item: AgentTimelineItem, turnId = "turn") {
    const seq = ++this.seq;
    const index = this.rows.findLastIndex((row, position) => {
      const held = row.item;
      if (row.turnId !== turnId) return false;
      if (held.type === "tool_call" && item.type === "tool_call")
        return held.callId === item.callId;
      if (held.type === "assistant_message" && item.type === held.type)
        return item.messageId !== undefined
          ? held.messageId === item.messageId
          : position === this.rows.length - 1;
      return (
        held.type === "reasoning" &&
        item.type === "reasoning" &&
        position === this.rows.length - 1
      );
    });
    const row = this.rows[index];
    if (!row) {
      this.rows.push({
        seqStart: seq,
        seqEnd: seq,
        timestamp: "t",
        turnId,
        item,
        sourceSeqRanges: [{ startSeq: seq, endSeq: seq }],
      });
      return seq;
    }
    const last = row.sourceSeqRanges.at(-1);
    const adjacent = last?.endSeq === seq - 1;
    this.rows[index] = {
      ...row,
      seqEnd: seq,
      item:
        "text" in item && "text" in row.item
          ? { ...row.item, text: `${row.item.text}${item.text}` }
          : item,
      sourceSeqRanges:
        last && adjacent
          ? [...row.sourceSeqRanges.slice(0, -1), { ...last, endSeq: seq }]
          : [...row.sourceSeqRanges, { startSeq: seq, endSeq: seq }],
    };
    return seq;
  }
  /** Records a source row and sends it live. */
  stream(item: AgentTimelineItem, turnId = "turn") {
    const seq = this.record(item, turnId);
    this.push({
      agentId: "a",
      epoch: this.epoch,
      seq,
      timestamp: "t",
      event: { type: "timeline", provider: "codex", item, turnId },
    });
  }
  private page(
    entries: Entry[],
    start: number,
    end: number,
    flags: { hasOlder: boolean; hasNewer: boolean },
  ): OlderTimelinePage {
    return {
      epoch: this.epoch,
      error: null,
      reset: false,
      staleCursor: false,
      gap: false,
      agent: null,
      window: { maxSeq: this.seq },
      startCursor: { epoch: this.epoch, seq: start },
      endCursor: { epoch: this.epoch, seq: end },
      entries,
      ...flags,
    };
  }
  override async fetchTail(limit: number) {
    this.tailCalls.push(limit);
    let first = Math.max(0, this.rows.length - Math.min(limit, this.maxRows));
    if (this.wholeTail)
      while (
        first > 0 &&
        this.rows
          .slice(0, first)
          .some((row) => row.seqEnd > (this.rows[first]?.seqStart ?? 0))
      )
        first--;
    const entries = this.rows.slice(first);
    return this.page(entries, entries[0]?.seqStart ?? 1, this.seq, {
      hasOlder: first > 0,
      hasNewer: false,
    });
  }
  private async fetchBefore(cursor: TimelineCursor, limit: number) {
    this.beforeCalls.push(cursor.seq);
    const older = this.rows.filter((row) => row.seqStart < cursor.seq);
    const entries = older.slice(-Math.min(limit, this.maxRows));
    const page = this.page(
      entries,
      entries[0]?.seqStart ?? cursor.seq,
      cursor.seq - 1,
      { hasOlder: older.length > entries.length, hasNewer: true },
    );
    await this.beforeGate;
    return page;
  }
  override async fetchAfter(cursor: TimelineCursor, limit = 200) {
    this.afterCalls.push(cursor);
    const entries: Entry[] = [];
    let end = cursor.seq;
    while (end < this.seq) {
      const next = this.rows.find((row) =>
        row.sourceSeqRanges.some(
          (range) => range.startSeq <= end + 1 && end + 1 <= range.endSeq,
        ),
      );
      if (!next) throw Error(`No row holds ${end + 1}`);
      if (!entries.includes(next)) {
        if (entries.length >= Math.min(limit, this.maxRows)) break;
        entries.push(next);
      }
      end++;
    }
    entries.sort((a, b) => a.seqStart - b.seqStart);
    return this.page(entries, cursor.seq + 1, end, {
      hasOlder: cursor.seq > 0,
      hasNewer: end < this.seq,
    });
  }
}
