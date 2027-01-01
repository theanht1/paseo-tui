import type { AgentToolsPort } from "../../connection/ports.js";
import type { AgentsPort } from "../../state/ports.js";

/** One host's agent operations and its own providers. */
export interface HostTools {
  label: string;
  port: AgentToolsPort;
  catalog: Pick<
    AgentsPort,
    "providers" | "models" | "modes" | "onProvidersChange"
  >;
}
/** The host that owns an agent or a workspace; both throw at once when it is offline. */
export interface AgentTools {
  forAgent(agentId: string): HostTools;
  forWorkspace(workspaceId: string): HostTools;
}
