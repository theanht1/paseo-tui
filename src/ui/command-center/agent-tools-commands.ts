import type { AgentToolsContext } from "./agent-tools-context.js";
import { importSessionCommand } from "./import-session.js";
import { profileCommands } from "./profile-commands.js";
import type { CommandItem } from "./registry.js";
import { reloadCommand } from "./reload-agent.js";
import { subagentCommands } from "./subagent-commands.js";
import { switchProviderStep } from "./switch-provider.js";

/** Switch provider, profiles, import, reload and subagent archive. */
export function agentToolsCommands(context: AgentToolsContext): CommandItem[] {
  const { agent, workspace } = context;
  return [
    ...(agent
      ? [
          {
            id: "switch-provider",
            group: "Agent" as const,
            title: "Switch provider…",
            subtitle: "Continue this chat on another provider",
            keywords: ["model", "claude", "codex", "handoff"],
            run: () => switchProviderStep(context, agent),
          },
          reloadCommand(context, agent),
        ]
      : []),
    ...profileCommands(context),
    ...subagentCommands(context),
    ...(workspace ? [importSessionCommand({ ...context, workspace })] : []),
  ];
}
