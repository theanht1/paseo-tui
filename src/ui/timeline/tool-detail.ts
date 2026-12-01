import type {
  ToolCallDetail,
  ToolCallTimelineItem,
} from "@getpaseo/protocol/agent-types";
import { createTwoFilesPatch } from "diff";

function json(value: unknown): string {
  return typeof value === "string"
    ? value
    : (JSON.stringify(value, null, 2) ?? String(value));
}
function present(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}
/** An edit's unified diff, or null when the call carries no change. */
export function editPatch(
  detail: Extract<ToolCallDetail, { type: "edit" }>,
): string | null {
  return (
    detail.unifiedDiff ??
    (detail.oldString !== undefined && detail.newString !== undefined
      ? createTwoFilesPatch(
          detail.filePath,
          detail.filePath,
          detail.oldString,
          detail.newString,
        )
      : null)
  );
}
function sections(detail: ToolCallDetail): (string | undefined)[] {
  switch (detail.type) {
    case "shell":
      return [`$ ${detail.command}`, detail.output];
    case "read":
    case "write":
      return [detail.content ?? detail.filePath];
    case "edit":
      return [editPatch(detail) ?? detail.filePath];
    case "search":
      return [
        detail.query,
        detail.content,
        detail.filePaths?.join("\n"),
        detail.webResults?.map((r) => `${r.title} ${r.url}`).join("\n"),
      ];
    case "fetch":
      return [detail.url, detail.prompt, detail.result];
    case "worktree_setup":
      return [
        `${detail.branchName} ${detail.worktreePath}`,
        ...detail.commands.map((c) => `$ ${c.command}\n${c.log}`.trimEnd()),
        detail.log,
      ];
    case "sub_agent":
      return [
        detail.description ?? detail.subAgentType,
        detail.actions
          ?.map((a) => `${a.toolName} ${a.summary ?? ""}`.trimEnd())
          .join("\n"),
        detail.log,
      ];
    case "plain_text":
      return [detail.text ?? detail.label];
    case "plan":
      return [detail.text];
    case "unknown":
      return [
        present(detail.input) ? `input:\n${json(detail.input)}` : undefined,
        present(detail.output) ? `output:\n${json(detail.output)}` : undefined,
      ];
    default:
      // A detail type newer than this client.
      return [json(detail)];
  }
}
/** The text an expanded tool call shows. */
export function toolDetailText(detail: ToolCallDetail): string {
  const text = sections(detail)
    .filter((part): part is string => present(part))
    .join("\n")
    .trimEnd();
  return text || "(no details)";
}
/** Why a failed tool call failed, or null when it did not. */
export function toolError(call: ToolCallTimelineItem): string | null {
  if (call.status !== "failed" || !present(call.error)) return null;
  const { error } = call;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  )
    return error.message;
  return json(error);
}
