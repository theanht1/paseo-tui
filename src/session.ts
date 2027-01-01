import type { PaseoAgent } from "@getpaseo/client";
import type { Connection } from "./connection/connect.js";
import { createAgentQueues } from "./state/agent-queue.js";
import { createAgentsStore } from "./state/agents-store.js";
import { createBackgroundWorkStore } from "./state/background-work.js";
import { createLabelCatalog } from "./state/label-catalog.js";
import { createAgentPort, createAgentsPort } from "./state/ports.js";
import { createProviderCatalog } from "./state/provider-catalog.js";
import { createProviderSubagentStore } from "./state/provider-subagents.js";
import type { TimelineCache } from "./state/timeline-cache.js";
import { createTimelineRegistry } from "./state/timeline-registry.js";
import { createTimelineStore } from "./state/timeline-store.js";
import { createUsageStore } from "./state/usage-store.js";
import { watchConnection } from "./ui/connection-status.js";
import {
  createWorkspaceActions,
  managementApi,
} from "./ui/workspace/workspace-actions.js";
import { createWorkspaceDirectory } from "./ui/workspace/workspace-directory.js";

export function createSession(
  connection: Connection,
  timelineCache?: TimelineCache,
) {
  const management = createWorkspaceActions(
    managementApi(connection.api, {
      renameAgent: connection.daemon.renameAgent,
      renameTerminal: connection.management.renameTerminal,
      branches: connection.git.branches,
      projects: connection.projects,
      checkout: connection.git.checkout,
      forkContext: connection.agentFeatures.forkContext,
      files: connection.files,
      archives: {
        ...connection.archives,
        async archive(id, options) {
          const outcome = await connection.archives.archive(id, options);
          if (outcome.kind === "archived") directory.drop(id);
          return outcome;
        },
      },
    }),
    connection.management.capabilities,
  );
  const providers = createProviderCatalog(connection.providers);
  const profiles = connection.agentTools.profiles;
  const agentsPort = {
    ...createAgentsPort(
      connection.api,
      providers,
      connection.management.capabilities.thinking,
    ),
    ...(profiles ? { profiles: () => profiles.list() } : {}),
  };
  const agents = createAgentsStore(agentsPort);
  const directory = createWorkspaceDirectory({
    ...connection.api,
    terminals: connection.terminalList,
  });
  const usage = connection.usage
    ? createUsageStore(connection.usage)
    : undefined;
  const labels = connection.labels
    ? createLabelCatalog(connection.labels)
    : undefined;
  const queues = createAgentQueues(connection.queue);
  const status = watchConnection(connection, () => {
    queues.resync();
    void agents.resync();
    void directory.resync();
    void providers.load();
    void labels?.load();
  });
  /** A timeline store for one of this host's agents. */
  function openTimeline(agent: PaseoAgent) {
    return createTimelineStore(
      createAgentPort(
        connection.api.agents.ref(agent),
        connection.daemon,
        connection.agentFeatures,
      ),
      timelineCache?.forAgent(agent.id),
    );
  }
  const timelines = createTimelineRegistry(openTimeline);
  const subagents = connection.subagents
    ? createProviderSubagentStore(connection.subagents)
    : undefined;
  const backgroundWork = connection.backgroundWork
    ? createBackgroundWorkStore(connection.backgroundWork)
    : undefined;
  const stopBgDisconnect = backgroundWork
    ? status.subscribe(() => {
        if (status.getSnapshot().status !== "connected")
          backgroundWork.disconnect();
      })
    : undefined;
  void agents.load();
  void directory.load();
  return {
    agentsPort,
    providers,
    refreshProviders: () => providers.refresh(),
    management,
    clearAttention: connection.daemon.clearAgentAttention,
    agentTools: connection.agentTools,
    async refresh() {
      await Promise.all([agents.resync(), directory.resync()]);
    },
    directory,
    labels,
    terminals: connection.api.terminals,
    terminalStream: connection.terminalStream,
    agents,
    status,
    timelines,
    openTimeline,
    subagents,
    backgroundWork,
    queues,
    usage,
    history: connection.history,
    workspaceRead: connection.workspaceRead,
    workspacePins: connection.workspacePins,
    workspaceScripts: connection.workspaceScripts,
    workspaceSetup: connection.workspaceSetup,
    schedules: connection.schedules,
    completions: connection.completions,
    directories: connection.directories,
    fileContent: connection.fileContent,
    attachments: connection.attachments,
    async close() {
      usage?.close();
      subagents?.close();
      queues.close();
      stopBgDisconnect?.();
      timelines.close();
      status.close();
      await Promise.all([
        agents.close(),
        directory.close(),
        providers.close(),
        labels?.close(),
        backgroundWork?.close(),
      ]);
    },
  };
}
