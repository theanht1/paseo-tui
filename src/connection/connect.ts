import { randomUUID } from "node:crypto";
import { createPaseoApi, type PaseoApi } from "@getpaseo/client";
import { createHostClient, parseHostTarget } from "@getpaseo/client/node";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import packageJson from "../../package.json" with { type: "json" };
import { createAttachmentAdapter } from "./attachment-adapter.js";
import {
  closeDaemon,
  createAgentFeaturesAdapter,
  createAgentQueueAdapter,
  createAgentToolsAdapter,
  createBackgroundWorkAdapter,
  createCompletionAdapter,
  createDaemonAdapter,
  createDirectoryAdapter,
  createFileContentAdapter,
  createGitAdapter,
  createHistoryAdapter,
  createHostFilesAdapter,
  createHostInfoAdapter,
  createManagementAdapter,
  createProjectAdapter,
  createProviderCatalogAdapter,
  createScheduleAdapter,
  createSubagentAdapter,
  createTerminalListAdapter,
  createTerminalStreamAdapter,
  createUsageAdapter,
  createWorkspaceArchiveAdapter,
  createWorkspaceLabelAdapter,
  createWorkspacePinAdapter,
  createWorkspaceReadAdapter,
  createWorkspaceScriptAdapter,
  createWorkspaceSetupAdapter,
  type DaemonAdapter,
  requireWorkspaceCapabilities,
} from "./daemon-adapter.js";
import { readLocalCredentialForTarget } from "./local-credential.js";
import type {
  AgentFeaturesPort,
  AgentQueuePort,
  AgentToolsPort,
  AttachmentPort,
  FileContentPort,
  HistoryPort,
  HostConnectionState,
  HostFilesPort,
  HostInfoPort,
  ProjectPort,
  ProviderCatalogPort,
  WorkspaceArchivePort,
  WorkspaceLabelPort,
  WorkspacePinPort,
  WorkspaceReadPort,
  WorkspaceScriptPort,
  WorkspaceSetupPort,
} from "./ports.js";
import {
  type HostTarget,
  type LocalEndpoint,
  resolveLocalEndpoint,
} from "./target.js";

export interface Connection {
  api: PaseoApi;
  daemon: DaemonAdapter;
  agentFeatures: AgentFeaturesPort;
  agentTools: AgentToolsPort;
  management: ReturnType<typeof createManagementAdapter>;
  terminalStream: ReturnType<typeof createTerminalStreamAdapter>;
  completions: ReturnType<typeof createCompletionAdapter>;
  git: ReturnType<typeof createGitAdapter>;
  directories: ReturnType<typeof createDirectoryAdapter>;
  fileContent: FileContentPort;
  attachments: AttachmentPort;
  subagents: ReturnType<typeof createSubagentAdapter>;
  backgroundWork: ReturnType<typeof createBackgroundWorkAdapter>;
  /** Null when the daemon lacks `agentMessageQueue` or `nonAgentMessageQueue`. */
  queue: AgentQueuePort | null;
  usage: ReturnType<typeof createUsageAdapter>;
  history: HistoryPort;
  /** Null when the daemon lacks `fsEntryOps`. */
  files: HostFilesPort | null;
  workspaceRead: WorkspaceReadPort;
  /** Null when the daemon lacks `workspacePinning`. */
  workspacePins: WorkspacePinPort | null;
  /** Null when the daemon lacks `workspaceScriptManagement`. */
  workspaceScripts: WorkspaceScriptPort | null;
  /** Null when the daemon lacks `workspaceSetupObservation`. */
  workspaceSetup: WorkspaceSetupPort | null;
  archives: WorkspaceArchivePort;
  schedules: ReturnType<typeof createScheduleAdapter>;
  terminalList: ReturnType<typeof createTerminalListAdapter>;
  projects: ProjectPort;
  providers: ProviderCatalogPort;
  /** Null when the daemon lacks `workspaceLabels`. */
  labels: WorkspaceLabelPort | null;
  host: HostInfoPort;
  label: string;
  onConnectionState(cb: (state: HostConnectionState) => void): () => void;
  close(): Promise<void>;
}

export interface ConnectionPlan {
  connection: string;
  label: string;
  password: string | null;
  /** Home directory to read `local-credential` from; null for owner IPC or password auth. */
  localCredentialHome: string | null;
}

function describeLocal(
  endpoint: LocalEndpoint,
  parsedDescription: string,
): string {
  if (endpoint.kind === "owner" && endpoint.listen) {
    try {
      return parseHostTarget(endpoint.listen).description.replace(
        /^tcp:\/\//,
        "",
      );
    } catch {
      // Fall back to the owner socket description if listen cannot be parsed.
    }
  }
  return parsedDescription.replace(/^tcp:\/\//, "");
}

export function planConnection(
  target: HostTarget,
  options: {
    name?: string | null;
    savedPassword?: string | null;
    envPassword?: string;
    resolveLocal?: (home: string) => LocalEndpoint;
  } = {},
): ConnectionPlan {
  const {
    name = null,
    savedPassword = null,
    envPassword = process.env.PASEO_PASSWORD,
    resolveLocal = resolveLocalEndpoint,
  } = options;
  if (target.kind === "home") {
    const local = resolveLocal(target.home);
    const parsed = parseHostTarget(local.connection);
    const label = `local (${describeLocal(local, parsed.description)})`;
    if (local.kind === "owner") {
      return {
        connection: local.connection,
        label,
        password: null,
        localCredentialHome: null,
      };
    }
    const password = savedPassword || parsed.password || envPassword || null;
    return {
      connection: local.connection,
      label,
      password,
      localCredentialHome: password ? null : target.home,
    };
  }
  const parsed = parseHostTarget(target.connection);
  const label = name ? `${name} (${parsed.description})` : parsed.description;
  const password = savedPassword || parsed.password || envPassword || null;
  return {
    connection: target.connection,
    label,
    password,
    localCredentialHome: null,
  };
}

type HostClientConfig = Parameters<typeof createHostClient>[1];
/** Optional fields are assigned by name so that the compiler notices a renamed one. */
export function hostClientConfig({
  connection,
  password,
  localCredentialHome,
}: Omit<ConnectionPlan, "label">): HostClientConfig {
  const config: HostClientConfig = {
    clientId: `paseo-tui-${randomUUID()}`,
    clientType: "cli",
    appVersion: packageJson.version,
    capabilities: {
      [CLIENT_CAPS.providerSubagentArchive]: true,
      [CLIENT_CAPS.workspaceArchiveWarnings]: true,
      [CLIENT_CAPS.projectlessWorkspaces]: true,
    },
    reconnect: { enabled: true },
  };
  if (password) config.password = password;
  const credential =
    localCredentialHome &&
    readLocalCredentialForTarget(localCredentialHome, connection);
  if (credential) config.legacyLocalCredential = credential;
  return config;
}

/**
 * `name` labels a saved host (`build (tcp://…)`); `password` is its daemon's, ahead of
 * one in the address and then PASEO_PASSWORD.
 */
export async function connect(
  target: HostTarget,
  name: string | null = null,
  savedPassword: string | null = null,
): Promise<Connection> {
  const plan = planConnection(target, { name, savedPassword });
  const { label } = plan;
  const daemon = createHostClient(plan.connection, hostClientConfig(plan));
  // Startup must fail promptly; retries belong to an established TUI session.
  const unsubscribe = daemon.subscribeConnectionStatus((state) => {
    if (state.status === "disconnected") daemon.setReconnectEnabled(false);
  });
  try {
    await daemon.connect();
    requireWorkspaceCapabilities(daemon);
  } catch (error) {
    const authFailure = daemon.authFailureReason;
    await daemon.close();
    if (authFailure === "password_required") {
      throw new Error(
        "Paseo requires a password. Set PASEO_PASSWORD and retry.",
      );
    }
    if (authFailure === "incorrect_password") {
      throw new Error(
        "Paseo rejected the password. Check PASEO_PASSWORD and retry.",
      );
    }
    const message = error instanceof Error ? error.message : String(error);
    const detail = /ECONNREFUSED|connection refused/i.test(message)
      ? "connection refused. Start Paseo, or check --host."
      : message;
    throw new Error(
      `Cannot connect to Paseo at ${label}: ${detail}`.replace(/\s+/g, " "),
    );
  } finally {
    unsubscribe();
  }
  const api = createPaseoApi(daemon);
  return {
    api,
    label,
    daemon: createDaemonAdapter(daemon),
    agentFeatures: createAgentFeaturesAdapter(daemon),
    agentTools: createAgentToolsAdapter(daemon, api),
    management: createManagementAdapter(daemon),
    terminalStream: createTerminalStreamAdapter(daemon),
    completions: createCompletionAdapter(daemon),
    git: createGitAdapter(daemon),
    directories: createDirectoryAdapter(daemon),
    fileContent: createFileContentAdapter(daemon),
    attachments: createAttachmentAdapter(daemon),
    subagents: createSubagentAdapter(daemon),
    backgroundWork: createBackgroundWorkAdapter(daemon),
    queue: createAgentQueueAdapter(daemon, api.agents),
    usage: createUsageAdapter(daemon),
    history: createHistoryAdapter(daemon),
    files: createHostFilesAdapter(daemon),
    workspaceRead: createWorkspaceReadAdapter(daemon),
    workspacePins: createWorkspacePinAdapter(daemon),
    workspaceScripts: createWorkspaceScriptAdapter(daemon, api.workspaces),
    workspaceSetup: createWorkspaceSetupAdapter(daemon),
    archives: createWorkspaceArchiveAdapter(daemon),
    schedules: createScheduleAdapter(daemon),
    terminalList: createTerminalListAdapter(daemon),
    projects: createProjectAdapter(daemon),
    providers: createProviderCatalogAdapter(daemon),
    labels: createWorkspaceLabelAdapter(daemon),
    host: createHostInfoAdapter(daemon),
    onConnectionState: (cb) => daemon.subscribeConnectionStatus(cb),
    close: () => closeDaemon(daemon),
  };
}
