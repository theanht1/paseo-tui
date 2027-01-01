import stringWidth from "fast-string-width";
import type { ManagementSnapshot } from "./management-controller.js";

const HELP = "? shortcuts";
const SEPARATOR = " · ";
export function fitHints(hints: readonly string[], width: number): string {
  const selected: string[] = [];
  let used = stringWidth(HELP);
  for (const hint of hints) {
    if (hint === HELP || hint.startsWith("? ")) continue;
    const size = stringWidth(hint) + stringWidth(SEPARATOR);
    if (used + size <= width) {
      selected.push(hint);
      used += size;
    }
  }
  return [...selected, HELP].join(SEPARATOR);
}
export function truncateCells(text: string, width: number): string {
  let result = "";
  for (const { segment } of new Intl.Segmenter(undefined, {
    granularity: "grapheme",
  }).segment(text)) {
    if (stringWidth(result + segment) > width) break;
    result += segment;
  }
  return result;
}
export function statusLine(
  width: number,
  status: string,
  hints: readonly string[],
): string {
  const head = truncateCells(
    status,
    Math.max(0, width - stringWidth(HELP) - 3),
  );
  const tail = fitHints(hints, width - stringWidth(head) - (head ? 3 : 0));
  return head ? `${head}${SEPARATOR}${tail}` : tail;
}

export interface StatusLabelInput {
  label: string;
  quitPending: boolean;
  notice: string | null;
  operation: string | null;
  createError: string | null;
  /** The sidebar's active label filter. */
  filter?: string | null;
}
/** The status bar's left text: the most urgent message, else the connection label. */
/** What the management controller is busy with, or why its last operation failed. */
export function operationStatus({ overlay, operation }: ManagementSnapshot): {
  running: boolean;
  text: string | null;
} {
  if (overlay.kind === "confirm-archive" && overlay.check.kind === "checking")
    return { running: true, text: "Checking what would be lost… · Esc cancel" };
  if (operation.kind === "idle") return { running: false, text: null };
  return { running: operation.kind === "running", text: operation.message };
}
export function statusLabel(input: StatusLabelInput): string {
  if (input.quitPending) return "Press Ctrl+C again to quit";
  if (input.notice) return input.notice;
  if (input.operation) return input.operation;
  const label = input.filter ? `${input.label} · ${input.filter}` : input.label;
  if (input.createError) return `! ${input.createError} · ${label}`;
  return label;
}
