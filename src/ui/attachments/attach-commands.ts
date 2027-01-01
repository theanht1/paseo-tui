import { getForgeDefinitionOrNeutral } from "@getpaseo/protocol/forge-manifest";
import type { ForgeSearchItem } from "../../connection/ports.js";
import type { CommandItem, CommandStep } from "../command-center/registry.js";
import { forgeTitle } from "./labels.js";
import { listLocal } from "./local-files.js";
import {
  type AgentAttachments,
  attachmentTitle,
} from "./prompt-attachments.js";

export interface AttachContext {
  /** Those of the focused agent's prompt. */
  attachments: AgentAttachments;
  /** The agent's directory, whose repository's issues and PRs are searched. */
  cwd: string;
  /** Where browsing this machine's files starts. */
  base: string;
  home: string;
  notify(text: string): void;
  /** Returns to the prompt once the Command Center closes. */
  prompt(): void;
}
const KEYWORDS = ["attachment", "add", "upload"];

function fileStep(
  context: AttachContext,
  base: string,
  title: string,
): CommandStep {
  return {
    kind: "search",
    title,
    placeholder: "Path or name on this machine",
    tall: true,
    exact: true,
    async search(query) {
      const entries = await listLocal(base, query, context.home);
      return entries.map(({ name, kind, path }) => ({
        id: `attach:${path}`,
        group: "Agent",
        title: kind === "directory" ? `${name}/` : name,
        subtitle: path,
        run() {
          if (kind === "directory") return fileStep(context, path, `${name}/`);
          context.prompt();
          void context.attachments.attachFile(path).then((problem) => {
            if (problem) context.notify(problem);
          });
          return undefined;
        },
      }));
    },
  };
}
function forgeSubtitle({ kind, forge, state }: ForgeSearchItem): string {
  const type =
    kind === "issue"
      ? "Issue"
      : getForgeDefinitionOrNeutral(forge ?? "github").changeRequestAbbrev;
  return `${type} · ${state.toLowerCase()}`;
}
function forgeStep(context: AttachContext): CommandStep {
  return {
    kind: "search",
    title: "Attach issue or PR",
    placeholder: "Search issues and PRs...",
    exact: true,
    async search(query) {
      const found = await context.attachments.searchForge(
        context.cwd,
        query.trim(),
      );
      return found.map((item) => ({
        id: `attach:${item.kind}:${item.number}`,
        group: "Agent",
        title: forgeTitle(item),
        subtitle: forgeSubtitle(item),
        run(): undefined {
          context.prompt();
          if (!context.attachments.attachForge(item))
            context.notify(`${forgeTitle(item)} is attached`);
        },
      }));
    },
  };
}
function removeStep({ attachments, prompt }: AttachContext): CommandStep {
  return {
    kind: "choice",
    title: "Remove attachment",
    items: () =>
      attachments.getSnapshot().items.map((item, index) => ({
        id: `remove-attachment:${index}`,
        group: "Agent",
        title: attachmentTitle(item),
        run(): undefined {
          prompt();
          attachments.remove([item]);
        },
      })),
  };
}
/** Adding to and removing from the focused agent's prompt. */
export function attachCommands(context: AttachContext): CommandItem[] {
  const { items } = context.attachments.getSnapshot();
  return [
    {
      id: "attach-file",
      group: "Agent",
      title: "Attach file…",
      keywords: [...KEYWORDS, "image", "picture"],
      run: () => fileStep(context, context.base, "Attach file"),
    },
    {
      id: "attach-forge",
      group: "Agent",
      title: "Attach GitHub issue or PR…",
      keywords: [...KEYWORDS, "pull request", "gitlab", "merge request"],
      run: () => forgeStep(context),
    },
    ...(items.length
      ? [
          {
            id: "remove-attachment",
            group: "Agent" as const,
            title: "Remove attachment…",
            subtitle: `${items.length} attached`,
            keywords: ["delete", "detach"],
            run: () => removeStep(context),
          },
        ]
      : []),
  ];
}
