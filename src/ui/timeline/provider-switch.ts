import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";

type ProviderSwitch = Extract<AgentTimelineItem, { type: "provider_switch" }>;
const REASONS: Readonly<Record<string, string>> = {
  tail_window_limit: "older history beyond window",
  char_budget: "character budget",
};
function count(value: number) {
  return value.toLocaleString("en-US");
}
/** One line: where the chat moved, and how much of it the new provider was given. */
export function providerSwitchText(item: ProviderSwitch): string {
  const { context } = item;
  const from = [item.fromProvider, item.fromModel].filter(Boolean).join("/");
  const to = [item.toProvider, item.toModel].filter(Boolean).join("/");
  const reasons = (context.omittedReasons ?? []).map(
    (reason) => REASONS[reason] ?? reason,
  );
  return [
    `── Switched from ${from} to ${to}`,
    `${context.includedItems} item${context.includedItems === 1 ? "" : "s"} transferred (${count(context.charCount)} / ${count(context.budgetChars)} chars)`,
    context.truncated && reasons.length
      ? `Trimmed: ${reasons.join(", ")}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
