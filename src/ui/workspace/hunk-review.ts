import type { PaseoAgent } from "@getpaseo/client";
import { toolName } from "./diff-tool.js";

export function usesHunk(diffTool: string): boolean {
  return toolName(diffTool) === "hunk";
}

/**
 * Hunk keeps comments only while it runs, and its CLI reaches them only from the host it
 * runs on, so the agent reads and answers them itself. Checked against Hunk 0.25.0: line
 * numbers don't follow edits, and a file leaving the diff takes its threads with it.
 */
export const REVIEW_PROMPT = `I reviewed your changes in Hunk and left comments on the diff. Work through them.

1. Before editing anything, run \`hunk session comment list --repo "$(git rev-parse --show-toplevel)" --type all --json\` and read the code each comment points at. Line numbers go stale once you edit.
2. Handle each thread whose newest note has \`"source": "user"\`. Replies carry the \`parentId\` of the note they answer.
3. Make the change if one is needed. If you disagree or it is a question, explain instead of changing code.
4. Reply to every handled thread with \`hunk session comment add --repo "$(git rev-parse --show-toplevel)" --reply-to <noteId> --author <your name> --summary "<what you did or why not>"\`. If a change would take the file out of the diff, reply before making it.
5. Do not commit, stash, or close or reload Hunk.

If there are no such comments, or Hunk can't be reached, say so and stop.`;

export type ReviewTarget =
  | { kind: "agent"; agent: PaseoAgent }
  | { kind: "choose"; agents: readonly PaseoAgent[] }
  | { kind: "none" };

/** Who gets the workspace's review: its main agent, else its only agent, else the user picks. */
export function reviewTarget(
  workspaceId: string,
  agents: readonly PaseoAgent[],
  mainAgentId: string | null,
): ReviewTarget {
  const candidates = agents
    .filter((agent) => agent.workspaceId === workspaceId && !agent.archivedAt)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const agent =
    candidates.find((candidate) => candidate.id === mainAgentId) ??
    (candidates.length === 1 ? candidates[0] : undefined);
  if (agent) return { kind: "agent", agent };
  return candidates.length
    ? { kind: "choose", agents: candidates }
    : { kind: "none" };
}
