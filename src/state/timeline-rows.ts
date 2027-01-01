import type { TimelinePage } from "./ports.js";
import type { TimelineRow } from "./timeline-store.js";

export type SeqRange =
  TimelinePage["entries"][number]["sourceSeqRanges"][number];

/** Where a row is placed in the history: its first sequence. */
export function anchor(row: TimelineRow): number {
  return row.start ?? row.seq;
}
function rangesOf(row: TimelineRow): readonly SeqRange[] {
  return row.ranges ?? [{ startSeq: anchor(row), endSeq: row.seq }];
}
/** `row` placed at `start` and made of `ranges`, which are kept only when they say more. */
function spanning(
  { start: _start, ranges: _ranges, ...row }: TimelineRow,
  start: number,
  ranges: readonly SeqRange[],
): TimelineRow {
  const [only] = ranges;
  const plain =
    ranges.length === 1 && only?.startSeq === start && only.endSeq === row.seq;
  return {
    ...row,
    ...(start === row.seq ? {} : { start }),
    ...(plain ? {} : { ranges }),
  };
}
/** A page's entry: the daemon folds all of a message's chunks or a tool call's updates into it. */
export function wholeRow(entry: TimelinePage["entries"][number]): TimelineRow {
  return spanning(
    {
      seq: entry.seqEnd,
      timestamp: entry.timestamp,
      item: entry.item,
      turnId: entry.turnId,
    },
    entry.seqStart,
    entry.sourceSeqRanges.length
      ? entry.sourceSeqRanges
      : [{ startSeq: entry.seqStart, endSeq: entry.seqEnd }],
  );
}
/** Whether a row already includes `seq`. */
export function holds(rows: readonly TimelineRow[], seq: number): boolean {
  return rows.some(
    (row) =>
      row.seq >= seq &&
      rangesOf(row).some(
        ({ startSeq, endSeq }) => startSeq <= seq && seq <= endSeq,
      ),
  );
}
/**
 * `held` with a page's whole rows in it, each in place of the rows it includes. One that
 * begins before `from`, where the loaded history does, keeps the place of the rows it
 * replaces; with none to replace it is left out, as the page it begins on brings it.
 */
export function mergePage(
  held: readonly TimelineRow[],
  page: readonly TimelineRow[],
  from: number,
): TimelineRow[] {
  const spans = page
    .flatMap((row) => rangesOf(row).map((range) => ({ ...range, row })))
    .sort((a, b) => a.startSeq - b.startSeq);
  function including(seq: number): TimelineRow | null {
    let low = 0;
    let high = spans.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((spans[middle]?.startSeq ?? Infinity) <= seq) low = middle + 1;
      else high = middle;
    }
    const span = spans[low - 1];
    return span && seq <= span.endSeq ? span.row : null;
  }
  const places = new Map<TimelineRow, number>();
  const merged = held.filter((row) => {
    const whole = including(row.seq);
    if (!whole) return true;
    const place = places.get(whole) ?? Infinity;
    places.set(whole, Math.min(place, anchor(row)));
    return false;
  });
  for (const row of page) {
    const place = places.get(row);
    if (anchor(row) >= from) merged.push(row);
    else if (place !== undefined)
      merged.push(spanning(row, place, rangesOf(row)));
  }
  return merged.sort((a, b) => anchor(a) - anchor(b));
}

/** `next` as the rest of `previous`, in its place. */
function continued(previous: TimelineRow, next: TimelineRow): TimelineRow {
  const ranges = [...rangesOf(previous)];
  for (const range of rangesOf(next)) {
    const last = ranges.at(-1);
    if (last && last.endSeq + 1 === range.startSeq)
      ranges[ranges.length - 1] = { ...last, endSeq: range.endSeq };
    else ranges.push(range);
  }
  return spanning(next, anchor(previous), ranges);
}
/** `next` with the text of `previous` before it, when it streams on in the same message. */
function joined(
  previous: TimelineRow | undefined,
  next: TimelineRow,
): TimelineRow | null {
  if (
    !previous ||
    previous.turnId !== next.turnId ||
    anchor(next) !== previous.seq + 1
  )
    return null;
  const before = previous.item;
  const { item } = next;
  if (before.type === "reasoning" && item.type === "reasoning")
    return {
      ...continued(previous, next),
      item: { ...before, text: before.text + item.text },
    };
  if (
    before.type === "assistant_message" &&
    item.type === "assistant_message" &&
    (item.messageId === undefined || item.messageId === before.messageId)
  )
    return {
      ...continued(previous, next),
      item: { ...before, text: before.text + item.text },
    };
  return null;
}
/**
 * The last `limit` rows, counted as the daemon counts them: live events add a row per
 * message chunk and tool call update, so counting those would cut a long message in two.
 */
export function lastRows(
  rows: readonly TimelineRow[],
  limit: number,
): readonly TimelineRow[] {
  if (rows.length <= limit) return rows;
  const calls = new Map<string, number>();
  const folded: TimelineRow[] = [];
  for (const row of rows) {
    const { item } = row;
    if (item.type === "tool_call") {
      const index = calls.get(item.callId);
      const call = index === undefined ? undefined : folded[index];
      if (index !== undefined && call && call.turnId === row.turnId) {
        folded[index] = continued(call, row);
        continue;
      }
      calls.set(item.callId, folded.length);
    }
    const whole = joined(folded.at(-1), row);
    if (whole) folded[folded.length - 1] = whole;
    else folded.push(row);
  }
  return folded.slice(-limit);
}
