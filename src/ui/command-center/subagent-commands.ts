import {
  archiveFinished,
  archiveQuestion,
  archiveSubagent,
  isFinishedSubagent,
} from "../subagents/archive-subagents.js";
import { type SubagentEntry, subagentRow } from "../subagents/subagents.js";
import type { AgentToolsContext } from "./agent-tools-context.js";
import type { CommandItem, CommandStep } from "./registry.js";

/** Archive subagent for the open one (else a list to pick from), and all finished ones. */
export function subagentCommands({
  subagents,
  openSubagent,
  tools,
  run,
}: AgentToolsContext): CommandItem[] {
  function archive(entry: SubagentEntry): CommandStep | undefined {
    const { label } = subagentRow(entry);
    const start = () =>
      run(`Archiving ${label}…`, () => archiveSubagent(entry, tools));
    if (entry.kind === "paseo")
      return {
        kind: "confirm",
        title: archiveQuestion(entry.agent),
        confirm: start,
      };
    if (!isFinishedSubagent(entry))
      return {
        kind: "readOnly",
        title: "Archive subagent",
        lines: () => [
          `${label} is still running. It can be archived once it finishes.`,
        ],
      };
    start();
    return undefined;
  }
  const entries = subagents?.entries ?? [];
  const finished = entries.filter(isFinishedSubagent).length;
  const keywords = ["subagent", "close", "remove"];
  const items: CommandItem[] = [];
  if (openSubagent)
    items.push({
      id: "archive-subagent",
      group: "Agent",
      title: "Archive subagent",
      subtitle: subagentRow(openSubagent).label,
      keywords,
      run: () => archive(openSubagent),
    });
  else if (entries.length)
    items.push({
      id: "archive-subagent",
      group: "Agent",
      title: "Archive subagent…",
      subtitle: `${entries.length} subagent${entries.length === 1 ? "" : "s"}`,
      keywords,
      run: () => ({
        kind: "choice",
        title: "Archive subagent",
        items: () =>
          entries.map((entry) => {
            const { key, label, subtitle, bucket } = subagentRow(entry);
            return {
              id: `archive-subagent:${key}`,
              group: "Agent" as const,
              title: label,
              subtitle: [
                isFinishedSubagent(entry) ? "finished" : "working",
                bucket === "failed" ? "failed" : null,
                subtitle,
              ]
                .filter(Boolean)
                .join(" · "),
              run: () => archive(entry),
            };
          }),
      }),
    });
  if (subagents && finished)
    items.push({
      id: "archive-finished-subagents",
      group: "Agent",
      title: "Archive finished subagents",
      subtitle: `${finished} finished`,
      keywords,
      run(): undefined {
        run("Archiving finished subagents…", () =>
          archiveFinished(subagents.parentId, entries, tools),
        );
      },
    });
  return items;
}
