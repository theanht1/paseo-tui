import type { PaseoAgent } from "@getpaseo/client";
import type { AgentTools, HostTools } from "../agent/agent-tools.js";
import type { PaneSubagents } from "../subagents/subagent-popup.js";
import type { SubagentEntry } from "../subagents/subagents.js";
import type { WorkspaceTarget } from "./create-agent.js";
import type { CommandStep } from "./registry.js";

/** What the agent operations need from the window. */
export interface AgentToolsContext {
  tools: AgentTools;
  /** The focused agent, unless it is an archived view. */
  agent: PaseoAgent | undefined;
  /** The agent's turn is running, or stopping. */
  running: boolean;
  /** Messages queued for the agent. */
  queued: number;
  workspace: WorkspaceTarget | null;
  /** The focused pane's subagents, and the one whose chat it shows. */
  subagents: PaneSubagents | null;
  openSubagent: SubagentEntry | null;
  now(): number;
  /** Shows `message`, then what `work` resolves with, or why it failed or did not start. */
  run(
    message: string,
    work: () => Promise<string>,
    /** Called when `work` fails or does not start. */
    failed?: () => void,
  ): void;
  /** Adds text to the agent's unsent prompt. */
  keepText(agentId: string, text: string): void;
  /** Loads the agent's chat again, for when its live events may have a gap. */
  recover(agentId: string): void;
  /** Opens a new agent's tab, in whichever workspace it is. */
  opened(agent: PaseoAgent): Promise<void>;
}
export function updateRequired(use: string, feature: string): Error {
  return Error(`Update the Paseo daemon to ${use} (${feature})`);
}
/** Runs `next` with the host, or shows why it can't: offline, or a daemon that needs an update. */
export function withHost(
  title: string,
  host: () => HostTools,
  next: (host: HostTools) => CommandStep | undefined,
): CommandStep | undefined {
  try {
    return next(host());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { kind: "readOnly", title, lines: () => [message] };
  }
}
