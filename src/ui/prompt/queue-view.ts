import type { PaseoAgentQueueItem } from "@getpaseo/client";
import type { AgentQueueSnapshot } from "../../state/agent-queue.js";
import type { Action } from "../input/keymap.js";

const VISIBLE = 3;
export interface QueueRow {
  id: string;
  label: string;
  selected: boolean;
  /** The host has started sending it, so it can no longer be changed. */
  sending: boolean;
}
const EVENTS: Partial<Record<string, string>> = {
  finished: "finished",
  errored: "failed",
  "permission-required": "needs permission",
  closed: "closed",
};
function agentTitle(title: string | undefined) {
  return title ? `"${title}"` : "another agent";
}
/** What the message says, naming its sender unless that is the user. */
function describe({ sender, text, attachments }: PaseoAgentQueueItem): string {
  const content =
    !text.trim() && attachments?.length ? "(attachments only)" : text;
  switch (sender.kind) {
    case "agent_message":
      return `from ${agentTitle(sender.title)}: ${content}`;
    case "agent_notification":
      return `${agentTitle(sender.title)} ${EVENTS[sender.event] ?? sender.event}`;
    case "change_request_update":
      return `PR update: ${sender.url}`;
    default:
      return content;
  }
}
/** Up to three queued messages (first line each) around the selection, plus how many are hidden. */
export function queueRows(
  items: readonly PaseoAgentQueueItem[],
  selectedId: string | null,
): { rows: QueueRow[]; more: number } {
  const selected = items.findIndex((item) => item.id === selectedId);
  const start = Math.max(0, Math.min(selected - VISIBLE + 1, items.length));
  const rows = items.slice(start, start + VISIBLE).map((item, offset) => {
    const [first = "", ...rest] = describe(item).split("\n");
    const attached = item.text.trim() ? (item.attachments?.length ?? 0) : 0;
    return {
      id: item.id,
      label: `⧗ ${start + offset + 1}. ${first}${rest.length ? " …" : ""}${attached ? ` · ${attached} attachment${attached === 1 ? "" : "s"}` : ""}`,
      selected: item.id === selectedId,
      sending: item.state === "dispatching",
    };
  });
  return { rows, more: items.length - rows.length };
}
/** The selection after moving `delta`; from none, up starts at the newest and down at the oldest. */
export function moveSelection(
  items: readonly PaseoAgentQueueItem[],
  selectedId: string | null,
  delta: number,
): string | null {
  if (!items.length) return null;
  const index = items.findIndex((item) => item.id === selectedId);
  const next =
    index < 0
      ? delta < 0
        ? items.length - 1
        : 0
      : Math.max(0, Math.min(items.length - 1, index + delta));
  return items[next]?.id ?? null;
}
export interface QueueSelection {
  selectedId: string | null;
  /** The user sent the selected message, so it is expected to leave the queue. */
  sent?: boolean;
  /** A multi-line message the remove key was pressed on once. */
  confirming: string | null;
}
export const NO_SELECTION: QueueSelection = {
  selectedId: null,
  confirming: null,
};
export function isListed(
  items: readonly PaseoAgentQueueItem[],
  id: string,
): boolean {
  return items.some((item) => item.id === id);
}
/** The selection without messages that left the queue; the same one when none did. */
export function listedSelection(
  items: readonly PaseoAgentQueueItem[],
  selection: QueueSelection,
): QueueSelection {
  const keep = (id: string | null) => (id && isListed(items, id) ? id : null);
  const selectedId = keep(selection.selectedId);
  const confirming = keep(selection.confirming);
  if (selectedId !== selection.selectedId) return { selectedId, confirming };
  return confirming === selection.confirming
    ? selection
    : { ...selection, confirming };
}
/** The selection while `lastId` and every message before it are being sent. */
export function sentSelection(
  items: readonly PaseoAgentQueueItem[],
  selection: QueueSelection,
  lastId: string,
): QueueSelection {
  const ids = items.map((item) => item.id);
  const sent = ids.slice(0, ids.indexOf(lastId) + 1);
  return selection.selectedId && sent.includes(selection.selectedId)
    ? { ...selection, sent: true }
    : selection;
}
/**
 * The message queue keys act on: the selected one, else the oldest still waiting
 * (of the user's own when `editing`), else the oldest, whose refusal says why.
 */
export function targetItem(
  items: readonly PaseoAgentQueueItem[],
  selectedId: string | null,
  editing = false,
): PaseoAgentQueueItem | null {
  return (
    items.find((item) => item.id === selectedId) ??
    items.find(
      (item) =>
        item.state === "queued" && (!editing || item.sender.kind === "user"),
    ) ??
    items[0] ??
    null
  );
}
/**
 * The line under the queue: its keys, what became of a message just sent, how to resume a paused queue, why the list
 * may be old, or that a multi-line message (`confirming`) needs the remove key again.
 */
export function queueHint(
  {
    paused,
    error,
    unaccepted,
  }: Pick<AgentQueueSnapshot, "paused" | "error" | "unaccepted">,
  confirming: string | null,
  shortcut: (action: Action) => string | null,
): string {
  const remove = shortcut({ type: "queue.remove" });
  if (confirming)
    return `${remove ?? "Remove"} again removes this multi-line message`;
  if (unaccepted === "waiting")
    return "Waiting for the host to accept your message · you can keep typing";
  if (unaccepted === "unconfirmed")
    return "The host may not have your message · Enter tries again, never twice";
  if (error) return `Queue not up to date · ${error}`;
  if (paused) return "Queue paused · Enter to resume";
  const up = shortcut({ type: "queue.select", delta: -1 });
  const down = shortcut({ type: "queue.select", delta: 1 });
  return [
    [shortcut({ type: "queue.send" }), "send now"],
    [shortcut({ type: "queue.edit" }), "edit"],
    [remove, "remove"],
    [up && down ? `${up} ${down}` : (up ?? down), "select"],
  ]
    .filter(([key]) => key)
    .map(([key, what]) => `${key} ${what}`)
    .join(" · ");
}
