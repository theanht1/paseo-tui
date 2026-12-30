import type { TimelineRow } from "./timeline-store.js";

/** `next` with the text of `previous` before it, when it streams on in the same message. */
function joined(
  previous: TimelineRow | undefined,
  next: TimelineRow,
): TimelineRow | null {
  if (
    !previous ||
    previous.turnId !== next.turnId ||
    (next.start ?? next.seq) !== previous.seq + 1
  )
    return null;
  const before = previous.item;
  const { item } = next;
  const start = previous.start ?? previous.seq;
  if (before.type === "reasoning" && item.type === "reasoning")
    return {
      ...next,
      start,
      item: { ...before, text: before.text + item.text },
    };
  if (
    before.type === "assistant_message" &&
    item.type === "assistant_message" &&
    (item.messageId === undefined || item.messageId === before.messageId)
  )
    return {
      ...next,
      start,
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
  const updated = new Map<string, number>();
  for (const { seq, item } of rows)
    if (item.type === "tool_call") updated.set(item.callId, seq);
  const folded: TimelineRow[] = [];
  for (const row of rows) {
    if (
      row.item.type === "tool_call" &&
      updated.get(row.item.callId) !== row.seq
    )
      continue;
    const whole = joined(folded.at(-1), row);
    if (whole) folded[folded.length - 1] = whole;
    else folded.push(row);
  }
  return folded.slice(-limit);
}
