import type {
  AgentTimelineItem,
  ToolCallTimelineItem,
} from "@getpaseo/protocol/agent-types";
import {
  CLEARED_DIVIDER,
  isSessionSwitchNotice,
} from "../agent/clear-session.js";
import { providerSwitchText } from "./provider-switch.js";

type TimelineItem = AgentTimelineItem | { type: string };
export type PlanOutcome = "proposed" | "approved" | "rejected" | "canceled";
export type Block =
  | { kind: "user" | "assistant" | "reasoning"; key: string; text: string }
  | { kind: "history"; key: string; source: string | null; text: string }
  | { kind: "tool"; key: string; call: ToolCallTimelineItem }
  | { kind: "plan"; key: string; outcome: PlanOutcome; text: string }
  | {
      kind: "todo";
      key: string;
      items: readonly { text: string; completed: boolean }[];
    }
  | { kind: "error"; key: string; message: string }
  | { kind: "notice"; key: string; text: string }
  | { kind: "unknown"; key: string; type: string };
const KNOWN_TYPES: ReadonlySet<string> = new Set<AgentTimelineItem["type"]>([
  "user_message",
  "assistant_message",
  "reasoning",
  "tool_call",
  "todo",
  "error",
  "notification",
  "compaction",
  "provider_switch",
  "plugin",
]);

function isKnown(item: TimelineItem): item is AgentTimelineItem {
  return KNOWN_TYPES.has(item.type);
}

/**
 * The daemon records a plan proposal as a tool call with a `plan` detail and
 * settles it in place: `metadata.approved` false when the user rejected or
 * steered past it, `canceled` when the turn was interrupted.
 */
function planOutcome(call: ToolCallTimelineItem): PlanOutcome {
  if (call.status === "canceled") return "canceled";
  if (call.metadata?.approved === false) return "rejected";
  if (call.metadata?.approved === true) return "approved";
  return "proposed";
}
const HISTORY_OPEN = "<chat-history-summary>";
const HISTORY_CLOSE = "</chat-history-summary>";
/**
 * The chat history the daemon puts before a fork's first prompt, or null for any other
 * message. The last closing tag ends it: the history itself may quote the tag.
 */
export function splitForkHistory(text: string) {
  if (!text.startsWith(HISTORY_OPEN)) return null;
  const end = text.lastIndexOf(HISTORY_CLOSE);
  if (end < 0) return null;
  const history = text.slice(HISTORY_OPEN.length, end).trim();
  return {
    history,
    source: /^Source agent: (.+)$/m.exec(history)?.[1] ?? null,
    prompt: text.slice(end + HISTORY_CLOSE.length).trim(),
  };
}
export function historyLabel(source: string | null): string {
  return source ? `Chat history from ${source}` : "Chat history";
}
export function planLabel(outcome: PlanOutcome): string {
  switch (outcome) {
    case "proposed":
      return "Plan";
    case "approved":
      return "Approved plan";
    case "rejected":
      return "Rejected plan";
    case "canceled":
      return "Canceled plan";
  }
}
/** Blocks the block toggle (`{` `}` `o` `O`) selects and expands. */
export function isExpandable(block: Block): boolean {
  return (
    block.kind === "tool" ||
    block.kind === "reasoning" ||
    block.kind === "plan" ||
    block.kind === "history"
  );
}

/** Labels of what a message sent from here carried, by its id. */
export type SentLabels = (messageId: string) => readonly string[];
type UserMessage = Extract<AgentTimelineItem, { type: "user_message" }>;
/** The message, then one line for each thing it carried. */
function userText(
  { text, images = [], messageId, clientMessageId }: UserMessage,
  sent: SentLabels | undefined,
): string {
  const id = clientMessageId ?? messageId;
  const labels = [
    ...images.map(({ fileName }) => `[image ${fileName}]`),
    ...(id === undefined ? [] : (sent?.(id) ?? [])),
  ];
  if (text.trim()) return [text, ...labels].join("\n");
  // The host tells of images only, so whatever else it was can't be named.
  return labels.length ? labels.join("\n") : "[attachment]";
}
/** `owners`, when given, receives the block key of every user and assistant message row. */
export function toBlocks(
  rows: readonly { seq: number; start?: number; item: TimelineItem }[],
  owners?: Map<number, string>,
  sent?: SentLabels,
): Block[] {
  const latest = new Map<string, ToolCallTimelineItem>();
  for (const { item } of rows)
    if (isKnown(item) && item.type === "tool_call")
      latest.set(item.callId, item);
  const seen = new Set<string>();
  const blocks: Block[] = [];
  for (const { seq, start = seq, item } of rows) {
    if (!isKnown(item)) {
      blocks.push({ kind: "unknown", key: `unknown:${seq}`, type: item.type });
      continue;
    }
    if (item.type === "tool_call") {
      if (seen.has(item.callId)) continue;
      seen.add(item.callId);
      const call = latest.get(item.callId) ?? item;
      if (call.detail.type === "plan") {
        // A running plan is awaiting approval; the permission card shows it.
        if (call.status !== "running")
          blocks.push({
            kind: "plan",
            key: `plan:${call.callId}`,
            outcome: planOutcome(call),
            text: call.detail.text,
          });
        continue;
      }
      blocks.push({ kind: "tool", key: `tool:${item.callId}`, call });
      continue;
    }
    if (item.type === "assistant_message" && isSessionSwitchNotice(item.text)) {
      blocks.push({
        kind: "notice",
        key: `notice:${seq}`,
        text: CLEARED_DIVIDER,
      });
      continue;
    }
    if (item.type === "assistant_message" || item.type === "reasoning") {
      const kind = item.type === "reasoning" ? "reasoning" : "assistant";
      const previous = blocks.at(-1);
      const key = previous?.kind === kind ? previous.key : `${kind}:${start}`;
      if (previous?.kind === kind) previous.text += item.text;
      else blocks.push({ kind, key, text: item.text });
      if (kind === "assistant") owners?.set(seq, key);
      continue;
    }
    switch (item.type) {
      case "user_message": {
        const fork = splitForkHistory(item.text);
        if (fork)
          blocks.push({
            kind: "history",
            key: `history:${seq}`,
            source: fork.source,
            text: fork.history,
          });
        blocks.push({
          kind: "user",
          key: `user:${seq}`,
          text: fork ? fork.prompt : userText(item, sent),
        });
        owners?.set(seq, `user:${seq}`);
        break;
      }
      case "todo":
        blocks.push({ kind: "todo", key: `todo:${seq}`, items: item.items });
        break;
      case "error":
        blocks.push({
          kind: "error",
          key: `error:${seq}`,
          message: item.message,
        });
        break;
      case "notification":
        blocks.push({
          kind: "notice",
          key: `notice:${seq}`,
          text: item.message,
        });
        break;
      case "compaction":
        blocks.push({
          kind: "notice",
          key: `notice:${seq}`,
          text: `compaction ${item.status}`,
        });
        break;
      case "provider_switch":
        blocks.push({
          kind: "notice",
          key: `notice:${seq}`,
          text: providerSwitchText(item),
        });
        break;
      case "plugin":
        blocks.push({ kind: "notice", key: `notice:${seq}`, text: "[plugin]" });
        break;
    }
  }
  return blocks;
}
export function blockText(block: Block): string {
  switch (block.kind) {
    case "unknown":
      return `[${block.type}]`;
    case "error":
      return block.message;
    case "plan":
      return `${planLabel(block.outcome)}\n${block.text}`;
    case "todo":
      return block.items.map((i) => i.text).join("\n");
    case "tool":
      return `${block.call.name} ${Object.values(block.call.detail)
        .filter((v) => typeof v === "string")
        .join("\n")}`;
    default:
      return block.text;
  }
}

type ToolCallDetail = ToolCallTimelineItem["detail"];
/** The one-line summary a collapsed tool call shows. */
export function toolSummary(detail: ToolCallDetail): string {
  switch (detail.type) {
    case "shell":
      return detail.command;
    case "read":
    case "edit":
    case "write":
      return detail.filePath;
    case "search":
      return detail.query;
    case "fetch":
      return detail.url;
    case "sub_agent":
      return detail.description ?? detail.subAgentType ?? "";
    case "plan":
      return detail.text;
    case "plain_text":
      return detail.text ?? detail.label ?? "";
    default:
      return "";
  }
}
export function toolGlyph(status: ToolCallTimelineItem["status"]): string {
  return status === "running"
    ? "◌"
    : status === "completed"
      ? "✓"
      : status === "failed"
        ? "✗"
        : "·";
}
