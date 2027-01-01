import type { PaseoAgent } from "@getpaseo/client";
import { isAgentBusy } from "@getpaseo/protocol/agent-state-bucket";
import type { AgentTools } from "../agent/agent-tools.js";
import { type SubagentEntry, subagentRow } from "./subagents.js";

const UPDATE =
  "Update the Paseo daemon to archive subagents (providerSubagentArchive)";

/** Nothing left to do: a turn, background work or an awaited agent keeps a child agent live. */
export function isFinishedSubagent(entry: SubagentEntry): boolean {
  if (entry.kind === "provider") return entry.descriptor.status !== "running";
  const { status, backgroundWork, waitingOn } = entry.agent;
  return (
    (status === "idle" || status === "error" || status === "closed") &&
    (backgroundWork?.count ?? 0) === 0 &&
    (waitingOn ?? 0) === 0
  );
}
/** The question before a child agent is archived. */
export function archiveQuestion(agent: PaseoAgent): string {
  const { label } = subagentRow({ kind: "paseo", agent });
  if (isAgentBusy(agent))
    return `Archive running subagent? ${label} is still running; archiving stops it`;
  if (agent.backgroundWork?.count)
    return `Archive subagent? Archiving ${label} stops its background work`;
  return `Archive subagent ${label}?`;
}
export async function archiveSubagent(
  entry: SubagentEntry,
  tools: AgentTools,
): Promise<string> {
  const { label } = subagentRow(entry);
  if (entry.kind === "paseo") {
    await tools.forAgent(entry.agent.id).port.archiveAgent(entry.agent.id);
    return `Archived ${label}`;
  }
  const { id, parentAgentId } = entry.descriptor;
  const archive = tools.forAgent(parentAgentId).port.archiveSubagents;
  if (!archive) throw Error(UPDATE);
  if ((await archive(parentAgentId, [id])).includes(id))
    throw Error(`${label} is still running`);
  return `Archived ${label}`;
}
/** Archives every finished one; what failed is reported after the rest is done. */
export async function archiveFinished(
  parentId: string,
  entries: readonly SubagentEntry[],
  tools: AgentTools,
): Promise<string> {
  const finished = entries.filter(isFinishedSubagent);
  const provided = finished.flatMap((entry) =>
    entry.kind === "provider" ? [entry.descriptor.id] : [],
  );
  const agents = finished.flatMap((entry) =>
    entry.kind === "paseo" ? [entry.agent.id] : [],
  );
  const failures: string[] = [];
  let archived = 0;
  let failed = 0;
  async function attempt(count: number, work: () => Promise<number>) {
    try {
      const skipped = await work();
      archived += count - skipped;
    } catch (error) {
      failed += count;
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  await Promise.all([
    ...agents.map((id) =>
      attempt(1, async () => {
        await tools.forAgent(id).port.archiveAgent(id);
        return 0;
      }),
    ),
    ...(provided.length
      ? [
          attempt(provided.length, async () => {
            const archive = tools.forAgent(parentId).port.archiveSubagents;
            if (!archive) throw Error(UPDATE);
            return (await archive(parentId, provided)).length;
          }),
        ]
      : []),
  ]);
  const summary = `Archived ${archived} subagent${archived === 1 ? "" : "s"}`;
  if (failed)
    throw Error(
      `${summary}; ${failed} failed: ${[...new Set(failures)].join("; ")}`,
    );
  return summary;
}
