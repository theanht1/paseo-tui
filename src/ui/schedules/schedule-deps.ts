import type { PaseoAgent } from "@getpaseo/client";
import type { CreateDeps } from "../command-center/create-agent.js";
import type { ScheduleDeps, ScheduleHost } from "./schedule-commands.js";

/** Every connected host's schedules; the first is the startup host. */
export interface ScheduleHosts {
  hosts(): readonly ScheduleHost[];
}
/** Schedules reuse the new-agent catalog and workspaces when the App has them. */
export function scheduleDeps(
  hosts: readonly ScheduleHost[],
  context: {
    notify(text: string): void;
    agents: readonly PaseoAgent[];
    focusedAgent: PaseoAgent | undefined;
    open(agent: PaseoAgent): void;
    createAgent: CreateDeps | undefined;
  },
): ScheduleDeps {
  const { createAgent } = context;
  return {
    hosts,
    notify: context.notify,
    agents: context.agents,
    focusedAgent: context.focusedAgent,
    open: context.open,
    workspaces: createAgent?.workspaces ?? [],
    ...(createAgent ? { configure: createAgent } : {}),
    now: Date.now,
  };
}
