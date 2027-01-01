import type { PaseoAgent } from "@getpaseo/client";
import { type AgentToolsContext, withHost } from "./agent-tools-context.js";
import type { CommandItem } from "./registry.js";

/** Reopens the agent's provider session, asking first when that stops a turn. */
export function reloadCommand(
  { tools, running, run, recover }: AgentToolsContext,
  agent: PaseoAgent,
): CommandItem {
  return {
    id: "reload-agent",
    group: "Agent",
    title: "Reload agent",
    subtitle: "Update skills, MCPs or login status",
    keywords: ["restart", "refresh", "skills", "mcp"],
    run: () =>
      withHost(
        "Reload agent",
        () => tools.forAgent(agent.id),
        ({ port }) => {
          function reload(): undefined {
            run("Reloading agent…", async () => {
              await port.reload(agent.id);
              recover(agent.id);
              return "Reloaded agent";
            });
          }
          if (!running) return reload();
          return {
            kind: "confirm",
            title: "Reload this agent? Its running turn is interrupted.",
            confirm: reload,
          };
        },
      ),
  };
}
