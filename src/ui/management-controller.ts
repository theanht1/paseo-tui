import type { PaseoAgent, PaseoProject, PaseoTerminal } from "@getpaseo/client";
import type { ForkAttachment } from "../connection/ports.js";
import { createEmitter } from "../state/emitter.js";
import type { AgentsPort, CreateAgentInput } from "../state/ports.js";
import { agentName, shortPath } from "./agent/agent-display.js";
import type { ThinkingPreference } from "./agent/thinking-preference.js";
import {
  agentConfigurationFlow,
  agentConfigurationStep,
  type ConfigurationDeps,
} from "./command-center/create-agent.js";
import type { CommandItem, CommandStep } from "./command-center/registry.js";
import { editorTerminal } from "./file-links/editor-terminal.js";
import type { FileLink } from "./file-links/links.js";
import { type HostScope, type HostsPort, hostSubtitle } from "./hosts/hosts.js";
import type { ProjectPlacement } from "./hosts/merge.js";
import { createArchiveUndo } from "./workspace/archive-undo.js";
import { archiveReasons } from "./workspace/archive-warnings.js";
import { defaultBaseBranch } from "./workspace/base-branch.js";
import {
  closeOthersPlan,
  closeOthersQuestion,
  isViewOnlyTab,
} from "./workspace/close-others.js";
import { diffToolTab, diffToolTerminal } from "./workspace/diff-tool.js";
import type { NewWorkspaceMemory } from "./workspace/new-workspace-memory.js";
import { newTabInput } from "./workspace/tab-template.js";
import type {
  CreatedWorkspace,
  LeftBehind,
  WorkspaceActions,
  WorkspacePlacement,
} from "./workspace/workspace-actions.js";
import {
  editorTab,
  workspaceEditorTerminal,
} from "./workspace/workspace-editor.js";
import {
  type AgentSettings,
  transferWorkspace as runTransfer,
  type TransferDestination,
} from "./workspace/workspace-transfer.js";
import {
  tabName,
  type WorkspaceRow,
  type WorkspaceTab,
} from "./workspace/workspaces.js";
export type RenameTarget =
  | { kind: "workspace"; workspace: WorkspaceRow }
  | { kind: "tab"; tab: WorkspaceTab };
export type ManagementOverlay =
  | { kind: "closed" }
  | { kind: "wizard"; title: string; step: CommandStep }
  | { kind: "confirm-close"; tab: WorkspaceTab }
  | { kind: "confirm-archive"; workspace: WorkspaceRow; check: ArchiveCheck }
  | { kind: "message"; title: string; lines: readonly string[] }
  | { kind: "menu"; target: RenameTarget; x: number; y: number };
/** What the workspace's host said an archive would lose. */
export type ArchiveCheck =
  | { kind: "checking" }
  /** The host is too old to say. */
  | { kind: "unchecked" }
  | { kind: "warned"; reasons: readonly string[] };
export interface ManagementSnapshot {
  overlay: ManagementOverlay;
  operation:
    | { kind: "idle" }
    | { kind: "running"; message: string }
    | { kind: "error"; message: string };
}
export interface ManagementContext {
  projects: readonly PaseoProject[];
  /** Live agents; the newest in the workspace seeds new tabs when the current tab is not an agent. */
  agents: readonly PaseoAgent[];
  workspaces: readonly WorkspaceRow[];
  workspace: WorkspaceRow | null;
  tab: WorkspaceTab | null;
  catalog: Pick<
    AgentsPort,
    "providers" | "models" | "modes" | "onProvidersChange" | "profiles"
  > | null;
  actions: WorkspaceActions | undefined;
  thinkingPreference?: ThinkingPreference;
  refresh(): Promise<void>;
  /** `input` puts the new tab straight into input mode; `file` is the path an editor tab opened. */
  opened(result: {
    workspace?: WorkspaceRow;
    tab?: WorkspaceTab;
    input?: boolean;
    file?: string;
  }): void;
  closed?(tab: WorkspaceTab): void;
  /** The tab's workspace's tabs, and its main agent while main view is on (Close other tabs). */
  siblings?(tab: WorkspaceTab): {
    tabs: readonly WorkspaceTab[];
    mainAgentId: string | null;
  };
  /** Shows a tab that stays open. */
  show?(tab: WorkspaceTab): void;
  /** Every host, to add projects and hosts on; absent with a single daemon (tests). */
  hosts?: HostsPort;
  /** Where a (merged) project lives, one entry per host; absent with a single daemon. */
  placements?(projectId: string): readonly ProjectPlacement[];
  /** Whether the user is typing or reading elsewhere, so that no dialog may open by itself. */
  occupied?(): boolean;
  /** The undo archive key's label; null when it has none. */
  undoShortcut?(): string | null;
  /** A short confirmation in the status bar, for `ms` when given. */
  notify?(text: string, ms?: number): void;
  /** The last New workspace's project and provider, offered first next time. */
  newWorkspaceMemory?: NewWorkspaceMemory;
}
/** A first agent already configured, e.g. a fork; `start` runs when the workspace is created. */
export interface AgentSeed {
  provider: string;
  model: string;
  modeId: string | null;
  thinkingOptionId?: string;
  title: string | null;
  start(): Promise<{
    prompt: string | null;
    attachments: readonly ForkAttachment[];
  }>;
}
/** The project as listed in the Project step, and the host chosen for it; kept as the last New workspace. */
interface Origin {
  /** Null for No project. */
  projectId: string | null;
  hostId: string | null;
}
/** A host to create on: the window's own management (`host` null) or one host's. */
interface Target {
  host: string | null;
  projects(): readonly PaseoProject[] | Promise<readonly PaseoProject[]>;
  actions(): WorkspaceActions;
  catalog: ConfigurationDeps;
  created(workspace: WorkspaceRow, agent: PaseoAgent | null): Promise<void>;
  added(project: PaseoProject): Promise<void>;
}
/** What the agents step has chosen: which agents move, and the settings they get (null: their own). */
interface TransferChoice {
  agentIds: ReadonlySet<string>;
  settings: AgentSettings | null;
}
function toggled(selected: ReadonlySet<string>, id: string) {
  const next = new Set(selected);
  if (!next.delete(id)) next.add(id);
  return next;
}
/** How long the desktop app offers Undo after an archive. */
const UNDO_NOTICE_MS = 6000;
/** A worktree can take a while to come back; the result replaces this. */
const RESTORING_NOTICE_MS = 60_000;
function workspaceName(workspace: WorkspaceRow) {
  return workspace.title || workspace.name;
}
function projectName(project: PaseoProject) {
  return project.projectCustomName || project.projectDisplayName;
}
export function createManagementController(context: () => ManagementContext) {
  const emitter = createEmitter();
  let snapshot: ManagementSnapshot = {
    overlay: { kind: "closed" },
    operation: { kind: "idle" },
  };
  let pending = Promise.resolve();
  const undo = createArchiveUndo(() => context().workspaces);
  function publish(next: ManagementSnapshot) {
    snapshot = next;
    emitter.notify();
  }
  function close() {
    publish({ ...snapshot, overlay: { kind: "closed" } });
  }
  function wizard(title: string, step: CommandStep) {
    publish({ ...snapshot, overlay: { kind: "wizard", title, step } });
  }
  /** Results to read that wait until nothing else has the keyboard. */
  let unread: readonly Extract<ManagementOverlay, { kind: "message" }>[] = [];
  function showUnread() {
    const [overlay, ...rest] = unread;
    if (
      !overlay ||
      snapshot.overlay.kind !== "closed" ||
      context().occupied?.()
    )
      return;
    unread = rest;
    publish({ ...snapshot, overlay });
  }
  function message(title: string, lines: readonly string[]) {
    unread = [...unread, { kind: "message", title, lines }];
    showUnread();
  }
  function actions() {
    const port = context().actions;
    if (!port)
      throw Error(
        "Workspace management is unavailable. Update the Paseo daemon and reconnect.",
      );
    return port;
  }
  function run(message: string, work: () => Promise<void>) {
    if (snapshot.operation.kind === "running") return;
    publish({
      overlay: { kind: "closed" },
      operation: { kind: "running", message },
    });
    pending = Promise.resolve()
      .then(work)
      .then(
        () => publish({ ...snapshot, operation: { kind: "idle" } }),
        (error: unknown) =>
          publish({
            ...snapshot,
            operation: {
              kind: "error",
              message: error instanceof Error ? error.message : String(error),
            },
          }),
      );
  }
  const catalog = {
    get thinkingPreference() {
      return context().thinkingPreference;
    },
    providers: () => {
      const port = context().catalog;
      if (!port) throw Error("Provider catalog is unavailable");
      return port.providers();
    },
    models: (provider: string) => {
      const port = context().catalog;
      if (!port) throw Error("Provider catalog is unavailable");
      return port.models(provider);
    },
    modes: (provider: string) => {
      const port = context().catalog;
      if (!port) throw Error("Provider catalog is unavailable");
      return port.modes(provider);
    },
    onProvidersChange: (listener: () => void) =>
      context().catalog?.onProvidersChange(listener) ?? (() => {}),
    profiles: async () => context().catalog?.profiles?.() ?? [],
  };
  function opened(workspace: WorkspaceRow, agent: PaseoAgent | null) {
    context().opened({
      workspace,
      ...(agent
        ? { tab: { kind: "agent", key: `agent:${agent.id}`, agent } }
        : {}),
    });
  }
  /** This window's host. */
  const here: Target = {
    host: null,
    projects: () => context().projects,
    actions,
    catalog,
    async created(workspace, agent) {
      await context().refresh();
      opened(workspace, agent);
    },
    async added() {
      await context().refresh();
    },
  };
  /** One host of several; what is made there joins the merged window. */
  function scoped(scope: HostScope): Target {
    return {
      ...here,
      host: scope.label,
      projects: scope.projects,
      actions: () => scope.actions,
      catalog: {
        get thinkingPreference() {
          return context().thinkingPreference;
        },
        providers: () => scope.catalog.providers(),
        models: (provider: string) => scope.catalog.models(provider),
        modes: (provider: string) => scope.catalog.modes(provider),
        onProvidersChange: (listener: () => void) =>
          scope.catalog.onProvidersChange(listener),
        profiles: async () => scope.catalog.profiles?.() ?? [],
        completions: scope.completions,
      },
    };
  }
  function connectedHosts(hosts: HostsPort) {
    return hosts.list().filter((host) => host.status === "connected");
  }
  function notify(text: string, ms?: number) {
    context().notify?.(text, ms);
  }
  /** Asks which connected host when there is more than one. */
  function hostStep(
    next: (target: () => Promise<Target>) => CommandStep,
  ): CommandStep {
    const hosts = context().hosts;
    if (!hosts || connectedHosts(hosts).length < 2)
      return next(async () => here);
    return {
      kind: "choice",
      title: "Host",
      items: () =>
        connectedHosts(hosts).map((host) => {
          let target: Promise<Target> | null = null;
          return {
            id: `host:${host.id}`,
            group: "Workspaces",
            title: host.label,
            subtitle: hostSubtitle(host),
            run: () =>
              next(() => {
                target ??= Promise.resolve().then(() =>
                  scoped(hosts.scope(host.id)),
                );
                return target;
              }),
          };
        }),
    };
  }
  /**
   * A merged project's host: straight to Local/Worktree when it lives on one, a Host
   * step when on several; each creates with that host's own project and catalog.
   */
  function placementStep(
    project: PaseoProject,
    seed: AgentSeed | null,
  ): CommandStep | undefined {
    const { hosts, placements } = context();
    const found = placements?.(project.projectId) ?? [];
    if (!hosts || found.length === 0)
      return workspaceStep(here, project, seed, {
        projectId: project.projectId,
        hostId: null,
      });
    function on(hostId: string, own: PaseoProject) {
      if (!hosts) throw Error("Hosts are unavailable");
      return workspaceStep(scoped(hosts.scope(hostId)), own, seed, {
        projectId: project.projectId,
        hostId,
      });
    }
    const only = found.length === 1 ? found[0] : undefined;
    if (only) return on(only.hostId, only.project);
    const lastHost = context().newWorkspaceMemory?.last()?.hostId;
    return {
      kind: "choice",
      title: "Host",
      items: () =>
        found
          .toSorted(
            (a, b) =>
              Number(b.hostId === lastHost) - Number(a.hostId === lastHost),
          )
          .map(({ hostId, project: own }) => {
            const host = hosts.list().find((option) => option.id === hostId);
            return {
              id: `host:${hostId}`,
              group: "Workspaces" as const,
              title: host?.label ?? hostId,
              subtitle: [
                own.projectRootPath,
                host?.status ?? "offline",
                hostId === lastHost ? "last used" : null,
              ]
                .filter(Boolean)
                .join(" · "),
              run: () => on(hostId, own),
            };
          }),
    };
  }
  async function seededInput(
    seed: AgentSeed,
    cwd: string,
  ): Promise<CreateAgentInput> {
    const { prompt, attachments } = await seed.start();
    return {
      provider: seed.provider,
      model: seed.model,
      modeId: seed.modeId,
      ...(seed.thinkingOptionId
        ? { thinkingOptionId: seed.thinkingOptionId }
        : {}),
      cwd,
      title: seed.title,
      prompt,
      attachments,
    };
  }
  function configure(
    target: Target,
    project: PaseoProject,
    placement: WorkspacePlacement,
    seed: AgentSeed | null,
    origin: Origin,
  ): CommandStep | undefined {
    return firstAgent(
      target,
      project.projectRootPath,
      (input) => target.actions().createWorkspace(project, input, placement),
      seed,
      origin,
    );
  }
  /** Creates the workspace, configuring its first agent unless a seed already did. */
  function firstAgent(
    target: Target,
    cwd: string,
    createWith: (input: CreateAgentInput) => Promise<CreatedWorkspace>,
    seed: AgentSeed | null,
    origin: Origin,
  ): CommandStep | undefined {
    const last = context().newWorkspaceMemory?.last() ?? null;
    function create(input: () => Promise<CreateAgentInput>) {
      run(
        target.host
          ? `Creating workspace on ${target.host}…`
          : "Creating workspace…",
        async () => {
          await context().thinkingPreference?.flush();
          const agentInput = await input();
          const result = await createWith(agentInput);
          context().newWorkspaceMemory?.set({
            ...origin,
            provider: agentInput.provider,
            model: agentInput.model,
            thinkingOptionId: agentInput.thinkingOptionId ?? null,
          });
          await target.created(result.workspace, result.agent);
        },
      );
    }
    if (seed) {
      create(() => seededInput(seed, cwd));
      return undefined;
    }
    return agentConfigurationStep(
      target.catalog,
      cwd,
      (input) => create(async () => input),
      {
        titlePlaceholder: "Workspace and tab title (optional)",
        last,
      },
    );
  }
  function worktreeStep(
    target: Target,
    project: PaseoProject,
    seed: AgentSeed | null,
    origin: Origin,
  ): CommandStep {
    return {
      kind: "choice",
      title: "Base branch",
      items: async () => {
        const { branches, defaultBranch } = await target
          .actions()
          .baseBranches(project);
        return branches.map((branch) => ({
          id: `branch:${branch}`,
          group: "Workspaces",
          title: branch,
          subtitle: branch === defaultBranch ? "default" : "",
          run: (): CommandStep => ({
            kind: "input",
            title: "Branch name",
            placeholder: "New branch name (optional, Enter to auto-name)",
            submit: (name) =>
              configure(
                target,
                project,
                {
                  kind: "worktree",
                  baseBranch: branch,
                  branchName: name.trim() || null,
                },
                seed,
                origin,
              ),
          }),
        }));
      },
    };
  }
  /** Git projects choose Local (a new workspace on the main checkout) or a new Worktree; other projects are local only. */
  function workspaceStep(
    target: Target,
    project: PaseoProject,
    seed: AgentSeed | null,
    origin: Origin,
  ): CommandStep | undefined {
    if (project.projectKind !== "git")
      return configure(target, project, { kind: "local" }, seed, origin);
    return {
      kind: "choice",
      title: "Workspace",
      items: () => [
        {
          id: "placement:local",
          group: "Workspaces",
          title: "Local",
          subtitle: `Main checkout · ${project.projectRootPath}`,
          run: () =>
            configure(target, project, { kind: "local" }, seed, origin),
        },
        {
          id: "placement:worktree",
          group: "Workspaces",
          title: "Worktree",
          subtitle: "New git worktree from a base branch",
          run: () => worktreeStep(target, project, seed, origin),
        },
      ],
    };
  }
  /** The host makes the folder, so the first agent names none. */
  function projectlessAgent(
    target: Target,
    hostId: string | null,
    seed: AgentSeed | null,
  ) {
    return firstAgent(
      target,
      "",
      (input) => target.actions().createProjectlessWorkspace(input),
      seed,
      { projectId: null, hostId },
    );
  }
  /** No project › Host (when several can) › first agent. */
  function projectlessStep(seed: AgentSeed | null): CommandStep | undefined {
    const { hosts } = context();
    const unsupported = () => {
      notify("Update the host to start a workspace with no project.");
      return undefined;
    };
    if (!hosts)
      return actions().supportsNoProject()
        ? projectlessAgent(here, null, seed)
        : unsupported();
    const able = connectedHosts(hosts)
      .map((host) => ({ host, scope: hosts.scope(host.id) }))
      .filter(({ scope }) => scope.actions.supportsNoProject());
    const [first] = able;
    if (!first) return unsupported();
    if (able.length === 1)
      return projectlessAgent(scoped(first.scope), first.host.id, seed);
    const lastHost = context().newWorkspaceMemory?.last()?.hostId;
    return {
      kind: "choice",
      title: "Host",
      items: () =>
        able
          .toSorted(
            (a, b) =>
              Number(b.host.id === lastHost) - Number(a.host.id === lastHost),
          )
          .map(({ host, scope }) => ({
            id: `host:${host.id}`,
            group: "Workspaces" as const,
            title: host.label,
            subtitle: `${hostSubtitle(host)}${host.id === lastHost ? " · last used" : ""}`,
            run: () => projectlessAgent(scoped(scope), host.id, seed),
          })),
    };
  }
  function createProjectlessWorkspace() {
    const step = projectlessStep(null);
    if (step) wizard("New workspace", step);
  }
  function addProjectItem() {
    return {
      id: "add-project",
      group: "Workspaces" as const,
      title: "Add project…",
      subtitle: "Find a directory on the host",
      run: () => hostStep(directoryStep),
    };
  }
  /** Every project (merged across hosts) and No project; each continues to its host and placement. */
  function projectStep(seed: AgentSeed | null): CommandStep {
    return {
      kind: "choice",
      title: "Project",
      items: () => {
        const last = context().newWorkspaceMemory?.last()?.projectId;
        const noProject: CommandItem = {
          id: "no-project",
          group: "Workspaces",
          title: "No project",
          subtitle: `A new folder the host makes${last === null ? " · last used" : ""}`,
          run: () => projectlessStep(seed),
        };
        return [
          ...(last === null ? [noProject] : []),
          ...context()
            .projects.toSorted(
              (a, b) =>
                Number(b.projectId === last) - Number(a.projectId === last),
            )
            .map((project) => ({
              id: `project:${project.projectId}`,
              group: "Workspaces" as const,
              title: projectName(project),
              subtitle:
                project.projectId === last
                  ? `${project.projectRootPath} · last used`
                  : project.projectRootPath,
              run: () => placementStep(project, seed),
            })),
          ...(last === null ? [] : [noProject]),
          addProjectItem(),
        ];
      },
    };
  }
  /** New workspace › Project › Host (when on several) › Local/Worktree › first agent. */
  function createWorkspace(
    project?: PaseoProject,
    seed: AgentSeed | null = null,
  ) {
    const title = seed ? "Fork to new workspace" : "New workspace";
    const step = project ? placementStep(project, seed) : projectStep(seed);
    if (step) wizard(title, step);
  }
  function directoryStep(target: () => Promise<Target>): CommandStep {
    return {
      kind: "search",
      title: "Directory",
      placeholder: "Search directories on the host, or type a full path",
      async search(query) {
        const host = await target();
        const paths = await host.actions().directories(query);
        const typed = query.trim();
        const literal =
          /^[~/]/.test(typed) && !paths.includes(typed) ? [typed] : [];
        return [...literal, ...paths].map((path) => ({
          id: `directory:${path}`,
          group: "Workspaces" as const,
          title: path,
          ...(literal.includes(path) ? { subtitle: "Use this path" } : {}),
          run(): undefined {
            run(
              host.host ? `Adding project on ${host.host}…` : "Adding project…",
              async () => {
                const project = await host.actions().addProject(path);
                await host.added(project);
                notify(`Added project ${projectName(project)}`);
              },
            );
          },
        }));
      },
    };
  }
  /** Add project › Host (when several) › Directory. */
  function addProject() {
    wizard("Add project", hostStep(directoryStep));
  }
  function leftBehindLines(
    left: readonly LeftBehind[],
    named: boolean,
  ): string[] {
    return left.flatMap(({ workspace, path, reason }) => [
      `${named ? `${workspaceName(workspace)}: its` : "Its"} folder is still on disk: ${path}`,
      reason,
    ]);
  }
  function removeStep(project: PaseoProject): CommandStep {
    const workspaces = context().workspaces.filter(
      (workspace) => workspace.projectId === project.projectId,
    );
    const count = workspaces.length;
    let confirmed: ReadonlySet<string> = new Set();
    let skipped: readonly string[] = [];
    return {
      kind: "confirm",
      title: `Remove ${projectName(project)}`,
      async prepare() {
        const { warned, unchecked, offline } =
          await actions().inspectArchive(workspaces);
        confirmed = new Set(warned.map(({ workspace }) => workspace.id));
        skipped = offline;
        return {
          text: `Remove ${projectName(project)}? Archives its ${count} workspace${count === 1 ? "" : "s"} and deletes their worktrees; the main checkout stays`,
          details: [
            ...warned.map(
              ({ workspace, warnings }) =>
                `${workspaceName(workspace)}: ${archiveReasons(warnings).join(", ")}`,
            ),
            ...(unchecked.length
              ? [
                  `${unchecked.map(workspaceName).join(", ")}: update the Paseo daemon on the host to see what would be lost`,
                ]
              : []),
            ...offline.map((host) => `${host} is offline: its workspaces stay`),
          ],
        };
      },
      confirm() {
        run("Removing project…", async () => {
          // Undo is for single archives only, this one included if it was archived before.
          for (const { id } of workspaces) undo.forget(id);
          const outcome = await actions().removeProject(
            project,
            workspaces,
            confirmed,
            skipped,
          );
          await context().refresh();
          const name = projectName(project);
          const removed = outcome.kind === "removed";
          if (outcome.leftBehind.length)
            message(
              removed
                ? `Removed project ${name}`
                : `Project ${name} was not fully removed`,
              leftBehindLines(outcome.leftBehind, true),
            );
          if (!removed) throw Error(outcome.reason);
          notify(`Removed project ${name}`);
        });
      },
    };
  }
  /** This host's projects; each opens New workspace or Remove. */
  function listProjects() {
    wizard("Projects", {
      kind: "choice",
      title: "Project",
      items: () => [
        ...context().projects.map((project) => {
          const count = context().workspaces.filter(
            (workspace) => workspace.projectId === project.projectId,
          ).length;
          return {
            id: `project:${project.projectId}`,
            group: "Workspaces" as const,
            title: projectName(project),
            subtitle: `${project.projectRootPath} · ${count} workspace${count === 1 ? "" : "s"}`,
            run: (): CommandStep => ({
              kind: "choice",
              title: projectName(project),
              items: () => [
                {
                  id: "project:new-workspace",
                  group: "Workspaces",
                  title: "New workspace…",
                  run: () => placementStep(project, null),
                },
                {
                  id: "project:remove",
                  group: "Workspaces",
                  title: "Remove project…",
                  subtitle: "Archive its workspaces and delete their worktrees",
                  run: () => removeStep(project),
                },
              ],
            }),
          };
        }),
        addProjectItem(),
      ],
    });
  }
  /** Remove project › Project › confirm; with a project, straight to confirm. */
  function removeProject(project?: PaseoProject) {
    wizard(
      "Remove project",
      project
        ? removeStep(project)
        : {
            kind: "choice",
            title: "Project",
            items: () =>
              context().projects.map((candidate) => ({
                id: `project:${candidate.projectId}`,
                group: "Workspaces" as const,
                title: projectName(candidate),
                subtitle: candidate.projectRootPath,
                run: () => removeStep(candidate),
              })),
          },
    );
  }
  /** The New workspace steps for a configured first agent, to continue another flow (Fork). */
  function seededWorkspaceStep(seed: AgentSeed): CommandStep {
    return projectStep(seed);
  }
  function requireHosts() {
    const hosts = context().hosts;
    if (!hosts) throw Error("Hosts are unavailable");
    return hosts;
  }
  function addHostStep(): CommandStep {
    return {
      kind: "input",
      title: "Address",
      placeholder: "host:port, tcp://host:port, or ssh://user@host",
      required: "Address",
      submit: (address): CommandStep => ({
        kind: "input",
        title: "Name",
        placeholder: "A name for this host, e.g. Build",
        required: "Name",
        submit: (name): CommandStep => ({
          kind: "input",
          title: "Password",
          placeholder: "The daemon's PASEO_PASSWORD (Enter for none)",
          secret: true,
          submit(password): undefined {
            // The address may carry `?password=`; say nothing of it.
            run("Connecting to the host…", async () => {
              const host = await requireHosts().add({
                connection: address,
                label: name.trim() || null,
                password: password || null,
              });
              notify(`Added host ${host.label}`);
            });
          },
        }),
      }),
    };
  }
  function addHost() {
    wizard("Add host", addHostStep());
  }
  /** Every host and its status; choosing an offline one reconnects it. */
  function listHosts() {
    const hosts = context().hosts;
    wizard("Hosts", {
      kind: "choice",
      title: "Host",
      items: () => [
        ...(hosts?.list() ?? []).map((host) => ({
          id: `host:${host.id}`,
          group: "Workspaces" as const,
          title: host.label,
          subtitle:
            host.status === "offline"
              ? `${hostSubtitle(host)} · Enter to reconnect`
              : hostSubtitle(host),
          run(): undefined {
            if (host.status === "offline" && hosts)
              run(`Connecting to ${host.label}…`, async () => {
                await hosts.connect(host.id);
                notify(`Connected to ${host.label}`);
              });
          },
        })),
        {
          id: "add-host",
          group: "Workspaces" as const,
          title: "Add host…",
          subtitle: "Connect to another Paseo daemon",
          run: addHostStep,
        },
      ],
    });
  }
  function selectedWorkspace() {
    const workspace = context().workspace;
    if (!workspace)
      publish({
        ...snapshot,
        operation: { kind: "error", message: "Select a workspace first" },
      });
    return workspace;
  }
  function createAgentTab(workspace: WorkspaceRow, input: CreateAgentInput) {
    run("Creating agent…", async () => {
      await context().thinkingPreference?.flush();
      const agent = await actions().createAgent(workspace, input);
      await context().refresh();
      context().opened({
        tab: { kind: "agent", key: `agent:${agent.id}`, agent },
      });
    });
  }
  function createTerminalTab() {
    const workspace = selectedWorkspace();
    if (!workspace) return;
    run("Creating terminal…", async () => {
      const terminal = await actions().createTerminal(workspace);
      await context().refresh();
      context().opened({
        tab: { kind: "terminal", key: `terminal:${terminal.id}`, terminal },
        input: true,
      });
    });
  }
  /** Runs the file editor (default vim) on the file in a new terminal tab named after it. */
  function openFile(
    workspace: WorkspaceRow,
    link: Pick<FileLink, "path" | "line" | "col">,
    command?: string,
  ) {
    run("Opening file…", async () => {
      const terminal = await actions().openFile(
        workspace,
        editorTerminal(link, command),
      );
      await context().refresh();
      context().opened({
        tab: { kind: "terminal", key: `terminal:${terminal.id}`, terminal },
        input: true,
        file: link.path,
      });
    });
  }
  /** Focuses the workspace's open diff-tool tab, or runs the tool in a new one. */
  function openDiffTool(command: string, terminals: readonly PaseoTerminal[]) {
    const workspace = selectedWorkspace();
    if (!workspace) return;
    const existing = diffToolTab(workspace.id, terminals, command);
    if (existing) {
      context().opened({ tab: existing, input: true });
      return;
    }
    run("Opening changes…", async () => {
      const terminal = await actions().openFile(
        workspace,
        diffToolTerminal(command),
      );
      await context().refresh();
      context().opened({
        tab: { kind: "terminal", key: `terminal:${terminal.id}`, terminal },
        input: true,
      });
    });
  }
  /** Focuses the workspace's open editor tab, or runs the editor on the workspace in a new one. */
  function openEditor(command: string, terminals: readonly PaseoTerminal[]) {
    const workspace = selectedWorkspace();
    if (!workspace) return;
    const existing = editorTab(workspace.id, terminals, command);
    if (existing) {
      context().opened({ tab: existing, input: true });
      return;
    }
    run("Opening editor…", async () => {
      const terminal = await actions().openFile(
        workspace,
        workspaceEditorTerminal(command),
      );
      await context().refresh();
      context().opened({
        tab: { kind: "terminal", key: `terminal:${terminal.id}`, terminal },
        input: true,
      });
    });
  }
  /** Copies the current (or newest) agent's config; only asks when nothing can be derived. */
  function createTab() {
    const workspace = selectedWorkspace();
    if (!workspace) return;
    const input = newTabInput(workspace, context().tab, context().agents);
    if (input) {
      createAgentTab(workspace, input);
      return;
    }
    wizard("New tab", {
      kind: "choice",
      title: "Tab type",
      items: () => [
        {
          id: "new-agent-tab",
          group: "Agents",
          title: "New agent with provider…",
          run: () =>
            agentConfigurationStep(
              catalog,
              workspace.workspaceDirectory ?? workspace.projectRootPath,
              (input) => createAgentTab(workspace, input),
            ),
        },
        {
          id: "new-terminal-tab",
          group: "Agents",
          title: "New terminal",
          run(): undefined {
            createTerminalTab();
          },
        },
      ],
    });
  }
  function renameWorkspace(workspace: WorkspaceRow) {
    wizard("Rename workspace", {
      kind: "input",
      title: "Name",
      placeholder: "Workspace name",
      initial: workspace.title || workspace.name,
      submit(title): undefined {
        run("Renaming workspace…", async () => {
          await actions().renameWorkspace(workspace, title);
          await context().refresh();
        });
      },
    });
  }
  function renameTab(tab: WorkspaceTab) {
    wizard("Rename tab", {
      kind: "input",
      title: "Name",
      placeholder: "Tab name",
      initial: tabName(tab),
      submit(title): undefined {
        run("Renaming tab…", async () => {
          await actions().renameTab(tab, title);
          await context().refresh();
        });
      },
    });
  }
  function renameCurrentTab() {
    const tab = context().tab;
    if (tab) renameTab(tab);
  }
  function closeTab(tab: WorkspaceTab | null = context().tab) {
    if (!tab || snapshot.operation.kind === "running") return;
    // A subagent tab or an archived session's view-only tab closes client-side only.
    if (
      tab.kind === "subagent" ||
      (tab.kind === "agent" && tab.agent.archivedAt != null)
    ) {
      context().closed?.(tab);
      return;
    }
    // An agent that was never sent a message has nothing to lose.
    if (tab.kind === "agent" && tab.agent.lastUserMessageAt == null) {
      closeNow(tab);
      return;
    }
    publish({ ...snapshot, overlay: { kind: "confirm-close", tab } });
  }
  /** Closes the workspace's other tabs, asking once when that archives agents or ends terminals. */
  function closeOtherTabs(keep: WorkspaceTab | null = context().tab) {
    if (!keep || snapshot.operation.kind === "running") return;
    const siblings = context().siblings?.(keep);
    if (!siblings) return;
    const plan = closeOthersPlan(keep, siblings.tabs, siblings.mainAgentId);
    close();
    if (!plan.close.length) {
      context().notify?.("No other tabs to close");
      return;
    }
    const question = closeOthersQuestion(plan);
    if (question)
      wizard("Close other tabs", {
        kind: "confirm",
        title: "Confirm",
        prepare: async () => question,
        confirm: () => closeTabs(keep, plan.close),
      });
    else closeTabs(keep, plan.close);
  }
  function closeTabs(keep: WorkspaceTab, tabs: readonly WorkspaceTab[]) {
    run("Closing other tabs…", async () => {
      context().show?.(keep);
      const failures: string[] = [];
      for (const tab of tabs)
        try {
          if (!isViewOnlyTab(tab)) await actions().closeTab(tab);
          context().closed?.(tab);
        } catch (error) {
          failures.push(
            `${tabName(tab)}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      await context().refresh();
      if (failures.length)
        throw Error(`Could not close ${failures.join("; ")}`);
    });
  }
  /** Archives at once unless the host says something would be lost. */
  function archiveWorkspace(workspace: WorkspaceRow) {
    if (snapshot.operation.kind === "running") return;
    const checking: ManagementOverlay = {
      kind: "confirm-archive",
      workspace,
      check: { kind: "checking" },
    };
    publish({ overlay: checking, operation: { kind: "idle" } });
    const canceled = () => snapshot.overlay !== checking;
    pending = Promise.resolve()
      .then(async () => {
        const found = await actions().inspectArchive([workspace]);
        if (found.offline.length)
          throw Error(`${found.offline.join(", ")} is offline`);
        return found;
      })
      .then(
        ({ warned, unchecked }) => {
          if (canceled()) return;
          const found = warned[0];
          if (found)
            publish({
              ...snapshot,
              overlay: {
                ...checking,
                check: {
                  kind: "warned",
                  reasons: archiveReasons(found.warnings),
                },
              },
            });
          else if (unchecked.length)
            publish({
              ...snapshot,
              overlay: { ...checking, check: { kind: "unchecked" } },
            });
          else return archiveNow(workspace, false);
        },
        (error: unknown) => {
          if (canceled()) return;
          publish({
            overlay: { kind: "closed" },
            operation: {
              kind: "error",
              message: error instanceof Error ? error.message : String(error),
            },
          });
        },
      );
  }
  function confirmArchiveWorkspace() {
    if (snapshot.overlay.kind !== "confirm-archive") return;
    const { workspace, check } = snapshot.overlay;
    if (check.kind === "checking") return;
    void archiveNow(workspace, check.kind === "warned");
  }
  function archiveNow(workspace: WorkspaceRow, force: boolean) {
    const { id } = workspace;
    const name = `“${workspaceName(workspace)}”`;
    const undoable = actions().canUndoArchive(workspace);
    const undoKey = (undoable && context().undoShortcut?.()) || null;
    run(
      `Archiving ${name}…${undoKey ? ` ${undoKey} to undo` : ""}`,
      async () => {
        if (undoable) undo.started(workspace);
        const outcome = await actions()
          .archiveWorkspace(workspace, { force })
          .catch((error: unknown) => {
            // The undo stopped it, and says itself how that went.
            if (undo.isUndoing(id)) return { kind: "canceled" as const };
            // A lost connection fails too, and the host may still finish the archive.
            undo.settled(id);
            throw error;
          });
        if (outcome.kind === "blocked") {
          undo.forget(id);
          // No dialog: the user has moved on, and would answer it by typing.
          throw Error(
            `${name} changed and was not archived; archive it again to see what would be lost`,
          );
        }
        undo.settled(id);
        await context().refresh();
        if (outcome.kind === "canceled") return;
        if (!undo.isUndoing(id))
          notify(
            `Archived ${name}${undoKey ? ` · ${undoKey} to undo` : ""}`,
            UNDO_NOTICE_MS,
          );
        if (outcome.leftBehind)
          message(
            "Workspace archived",
            leftBehindLines([{ workspace, ...outcome.leftBehind }], false),
          );
      },
    );
    return pending;
  }
  /** Restores the workspace archived last, even while its archive is still running. */
  async function undoArchive() {
    try {
      const result = await undo.run(async (workspace) => {
        const name = `“${workspaceName(workspace)}”`;
        notify(`Restoring ${name}…`, RESTORING_NOTICE_MS);
        await actions().undoArchive(workspace);
        await context().refresh();
        notify(`Restored ${name}`);
      });
      if (result === "nothing") notify("Nothing to undo");
    } catch (error) {
      notify(
        `Couldn't undo the archive: ${error instanceof Error ? error.message : String(error)}`,
        UNDO_NOTICE_MS,
      );
    }
  }
  function startTransfer(
    source: WorkspaceRow,
    destination: TransferDestination,
    target: Target,
    choice: TransferChoice,
  ) {
    run("Transferring agents…", async () => {
      const from = actions();
      const to = target.actions();
      const workspaceAgents = transferableAgents(source);
      const result = await runTransfer(
        {
          source,
          destination,
          agents: workspaceAgents.filter((agent) =>
            choice.agentIds.has(agent.id),
          ),
          workspaceAgents,
          settings: choice.settings,
        },
        {
          sourceGit: from.checkout(source),
          targetGit: to.checkout(source),
          unique: () => Date.now().toString(36),
          createWorktree: (project, spec) => to.createWorktree(project, spec),
          forkChat: (agent) => from.forkChat(agent),
          createAgent: (workspace, input) => to.createAgent(workspace, input),
          progress(message) {
            publish({ ...snapshot, operation: { kind: "running", message } });
          },
        },
      );
      await context().refresh();
      opened(result.workspace, result.agents[0] ?? null);
      if (result.notices.length) message("Transfer finished", result.notices);
    });
  }
  function transferableAgents(source: WorkspaceRow) {
    return context().agents.filter((agent) => agent.workspaceId === source.id);
  }
  /** Keep each agent's provider and model, or pick new ones for every moved agent. */
  function transferSettingsStep(
    source: WorkspaceRow,
    destination: TransferDestination,
    target: Target,
    agentIds: ReadonlySet<string>,
  ): CommandStep {
    const agents = (settings: AgentSettings | null) =>
      transferAgentsStep(source, destination, target, { agentIds, settings });
    return {
      kind: "choice",
      title: "Provider & model",
      items: () => [
        {
          id: "transfer:keep",
          group: "Workspaces",
          title: "Keep each agent's own",
          subtitle: "Same provider, model, mode and thinking as now",
          run: () => agents(null),
        },
        {
          id: "transfer:change",
          group: "Workspaces",
          title: "Change provider & model…",
          subtitle:
            "Pick the provider, model, mode and thinking of the new agents",
          run: () =>
            agentConfigurationFlow(
              target.catalog,
              source.workspaceDirectory,
              ({ provider, model, modeId, thinkingOptionId }) =>
                agents({
                  provider,
                  model,
                  modeId,
                  ...(thinkingOptionId !== undefined
                    ? { thinkingOptionId }
                    : {}),
                }),
              undefined,
              { settingsOnly: true },
            ),
        },
      ],
    };
  }
  /** Go, then a checkbox per agent. */
  function transferAgentsStep(
    source: WorkspaceRow,
    destination: TransferDestination,
    target: Target,
    choice: TransferChoice,
  ): CommandStep {
    const { agentIds, settings } = choice;
    const as = settings
      ? `As ${[settings.provider, settings.model, settings.thinkingOptionId].filter(Boolean).join(" · ")} · `
      : "";
    return {
      kind: "choice",
      title: "Agents to transfer",
      items: () => [
        {
          id: "transfer:go",
          group: "Workspaces",
          title: `Transfer ${agentIds.size} agent${agentIds.size === 1 ? "" : "s"}`,
          subtitle: `${as}${as ? "originals" : "Originals"} stay where they are`,
          run(): undefined {
            startTransfer(source, destination, target, choice);
          },
        },
        ...transferableAgents(source).map((agent) => ({
          id: `transfer:agent:${agent.id}`,
          group: "Workspaces" as const,
          title: `[${agentIds.has(agent.id) ? "x" : " "}] ${agentName(agent)}`,
          subtitle: agent.provider,
          run: () =>
            transferAgentsStep(source, destination, target, {
              ...choice,
              agentIds: toggled(agentIds, agent.id),
            }),
        })),
      ],
    };
  }
  function transferDestinationStep(
    source: WorkspaceRow,
    target: Target,
    project: PaseoProject,
    sameHost: boolean,
  ): CommandStep {
    const current = context().tab;
    const newest = transferableAgents(source)[0];
    const start = new Set(
      current?.kind === "agent" && current.agent.workspaceId === source.id
        ? [current.agent.id]
        : newest
          ? [newest.id]
          : [],
    );
    const agents = (destination: TransferDestination) =>
      transferSettingsStep(source, destination, target, start);
    return {
      kind: "choice",
      title: "Transfer to",
      items: async () => {
        const from = actions();
        const state = await from
          .checkout(source)
          .status(source.workspaceDirectory);
        const onDefault = state.branch === defaultBaseBranch([], state.baseRef);
        const worktree = (branchName: string | null): TransferDestination =>
          sameHost
            ? { kind: "new-worktree", project, branchName }
            : { kind: "other-host-worktree", project, branchName };
        const newWorktree: CommandItem = {
          id: "transfer:new-worktree",
          group: "Workspaces",
          title: "New worktree",
          subtitle: sameHost
            ? `Takes ${state.branch ?? "this checkout"} and its uncommitted changes`
            : onDefault
              ? `Branches off ${state.branch} there, nothing pushed; commit changes first`
              : `Pushes ${state.branch ?? "this checkout"}; commit changes first`,
          run: (): CommandStep =>
            onDefault
              ? {
                  kind: "input",
                  title: "Branch name",
                  placeholder: "New branch name (optional, Enter to auto-name)",
                  submit: (name) => agents(worktree(name.trim() || null)),
                }
              : agents(worktree(null)),
        };
        if (!sameHost) return [newWorktree];
        const home = from.hostId(source);
        return [
          {
            id: "transfer:current",
            group: "Workspaces",
            title: "This workspace",
            subtitle:
              "New agents here carry the chat over; files and branch stay as they are",
            run: () => agents({ kind: "current" }),
          },
          newWorktree,
          ...context()
            .workspaces.filter(
              (workspace) =>
                workspace.projectId === source.projectId &&
                workspace.id !== source.id &&
                from.hostId(workspace) === home,
            )
            .map(
              (workspace): CommandItem => ({
                id: `transfer:workspace:${workspace.id}`,
                group: "Workspaces",
                title: workspace.title || workspace.name,
                subtitle: shortPath(workspace.workspaceDirectory),
                run: () => agents({ kind: "existing", workspace }),
              }),
            ),
        ];
      },
    };
  }
  /** Transfer agents › Host (when on several) › Destination › Provider & model › Agents. */
  function transferWorkspace(source: WorkspaceRow) {
    if (snapshot.operation.kind === "running") return;
    const project = context().projects.find(
      (candidate) => candidate.projectId === source.projectId,
    );
    if (project?.projectKind !== "git") {
      notify("Only git workspaces can be transferred");
      return;
    }
    const { hosts, placements } = context();
    const found = placements?.(project.projectId) ?? [];
    if (!hosts || found.length === 0) {
      wizard(
        "Transfer agents",
        transferDestinationStep(source, here, project, true),
      );
      return;
    }
    const home = actions().hostId(source);
    function on(hostId: string, own: PaseoProject) {
      if (!hosts) throw Error("Hosts are unavailable");
      return transferDestinationStep(
        source,
        scoped(hosts.scope(hostId)),
        own,
        hostId === home,
      );
    }
    const only = found.length === 1 ? found[0] : undefined;
    if (only) {
      wizard("Transfer agents", on(only.hostId, only.project));
      return;
    }
    wizard("Transfer agents", {
      kind: "choice",
      title: "Host",
      items: () =>
        found.map(({ hostId, project: own }) => {
          const host = hosts.list().find((option) => option.id === hostId);
          return {
            id: `host:${hostId}`,
            group: "Workspaces" as const,
            title: host?.label ?? hostId,
            subtitle: `${own.projectRootPath} · ${hostId === home ? "this workspace's host" : (host?.status ?? "offline")}`,
            run: () => on(hostId, own),
          };
        }),
    });
  }
  function confirmCloseTab() {
    if (snapshot.overlay.kind !== "confirm-close") return;
    closeNow(snapshot.overlay.tab);
  }
  function closeNow(tab: WorkspaceTab) {
    run("Closing tab…", async () => {
      await actions().closeTab(tab);
      context().closed?.(tab);
      await context().refresh();
    });
  }
  function menu(target: RenameTarget, x: number, y: number) {
    publish({ ...snapshot, overlay: { kind: "menu", target, x, y } });
  }
  function renameMenu() {
    if (snapshot.overlay.kind !== "menu") return;
    const { target } = snapshot.overlay;
    if (target.kind === "workspace") renameWorkspace(target.workspace);
    else renameTab(target.tab);
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: emitter.subscribe,
    close,
    createWorkspace,
    createProjectlessWorkspace,
    addProject,
    listProjects,
    removeProject,
    seededWorkspaceStep,
    addHost,
    listHosts,
    createTab,
    createTerminalTab,
    openFile,
    openDiffTool,
    openEditor,
    renameWorkspace,
    renameTab,
    renameCurrentTab,
    closeTab,
    closeOtherTabs,
    archiveWorkspace,
    transferWorkspace,
    confirmArchiveWorkspace,
    /** Opens a result that had to wait, once the user is free to read it. */
    showUnread,
    undoableArchive: undo.next,
    undoArchive,
    confirmCloseTab,
    menu,
    renameMenu,
    /** Runs one operation at a time, its message and failure in the status bar. */
    run,
    settled: () => pending,
  };
}
