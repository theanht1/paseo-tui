import { stripVTControlCharacters } from "node:util";
import { PaseoConfigSchema } from "@getpaseo/protocol/paseo-config-schema";
import type {
  WorkspaceSetupPort,
  WorkspaceSetupSnapshot,
} from "../../connection/ports.js";
import type { CommandItem, CommandStep } from "../command-center/registry.js";

/** Every host's workspace setups; each request goes to the workspace's host. */
export interface WorkspaceSetups extends Pick<WorkspaceSetupPort, "observe"> {
  /** False when the host cannot report setups; observing one then fails with why. */
  supported(workspaceId: string): boolean;
  /** The host can run a setup it blocked. */
  canRun(workspaceId: string): boolean;
  runBlocked(workspaceId: string): Promise<void>;
  /** The text of the workspace's `paseo.json`. */
  readConfig(workspaceId: string, directory: string): Promise<string>;
}
export interface WorkspaceSetupContext {
  workspace: { id: string; name: string; directory: string };
  setup: WorkspaceSetups;
  /** How many columns a log line has before it wraps. */
  columns(): number;
  /** Shows a short status-bar notice; failures start with `!`. */
  notify(text: string): void;
}
type SetupCommand = WorkspaceSetupSnapshot["detail"]["commands"][number];
type SetupState =
  | { kind: "loading" }
  | { kind: "ready"; setup: WorkspaceSetupSnapshot | null }
  | { kind: "error"; message: string };

const STATUS: Record<WorkspaceSetupSnapshot["status"], string> = {
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  blocked: "Blocked",
};
const NO_COMMANDS = "No setup commands ran for this workspace.";
/** Rows of commands the confirmation has room for, and how much of each it shows. */
const SHOWN_ROWS = 8;
const SHOWN_LENGTH = 160;

function duration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
/** Log lines as a terminal would leave them: no colours, and progress bars at their last state. */
function logLines(log: string): string[] {
  return stripVTControlCharacters(log)
    .replace(/\r\n/g, "\n")
    .trimEnd()
    .split("\n")
    .map((line) => line.split("\r").at(-1) ?? "");
}
function wrap(line: string, columns: number): string[] {
  const characters = Array.from(line.replaceAll("\t", "  "));
  const rows: string[] = [];
  for (let at = 0; at < characters.length; at += columns)
    rows.push(characters.slice(at, at + columns).join(""));
  return rows.length ? rows : [""];
}
function commandStatus(command: SetupCommand): string {
  return [
    STATUS[command.status],
    command.exitCode ? `exit ${command.exitCode}` : null,
    command.durationMs === undefined ? null : duration(command.durationMs),
    command.status === "completed"
      ? null
      : logLines(command.log).at(-1)?.trim(),
  ]
    .filter(Boolean)
    .join(" · ");
}

function plannedCommands(text: string): string[] | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const worktree = PaseoConfigSchema.parse(json).worktree;
  const terminals = Array.isArray(worktree?.terminals)
    ? worktree.terminals.flatMap((entry: unknown) =>
        typeof entry === "object" &&
        entry !== null &&
        "command" in entry &&
        typeof entry.command === "string" &&
        entry.command.trim()
          ? [`${entry.command.trim()} (in a terminal)`]
          : [],
      )
    : [];
  return [...(worktree?.setup ?? []), ...terminals];
}
function shownCommand(command: string): string {
  const line = stripVTControlCharacters(command)
    .replace(/\s*[\r\n]+\s*/g, " ⏎ ")
    .replace(/\p{Cc}/gu, "");
  return line.length > SHOWN_LENGTH
    ? `${line.slice(0, SHOWN_LENGTH)}… (shortened)`
    : line;
}
/** What running a blocked setup would execute, for its confirmation. */
export function blockedSetupQuestion(
  repository: string,
  config: { text: string } | { error: string },
  columns: number,
): string {
  const warning = `This PR comes from ${repository}, a different repository. Its setup and scripts could run code you have not reviewed.`;
  const commands = "text" in config ? plannedCommands(config.text) : null;
  if (!commands) {
    const reason = "error" in config ? `: ${config.error}` : "";
    return `${warning}\n\nIts commands could not be read from paseo.json${reason}.\n\nRun setup?`;
  }
  if (!commands.length)
    return `${warning}\n\nIts paseo.json has no setup commands.\n\nRun setup?`;
  const rows: string[] = [];
  let shown = 0;
  for (const command of commands) {
    const wrapped = wrap(shownCommand(command), Math.max(1, columns - 2));
    if (shown && rows.length + wrapped.length > SHOWN_ROWS) break;
    rows.push(...wrapped.map((line, index) => `${index ? "  " : "$ "}${line}`));
    shown++;
  }
  const hidden = commands.length - shown;
  return [
    warning,
    "",
    "This will run:",
    ...rows,
    ...(hidden > 0
      ? [`… and ${hidden} more command${hidden === 1 ? "" : "s"} in paseo.json`]
      : []),
    "",
    "Run setup?",
  ].join("\n");
}

/** `Show setup log`: the open workspace's setup progress and output. */
export function workspaceSetupCommand(
  context: WorkspaceSetupContext,
): CommandItem {
  return {
    id: "workspace-setup",
    group: "Workspaces",
    title: "Show setup log",
    subtitle: context.workspace.name,
    keywords: ["setup", "worktree", "output", "progress", "blocked", "run"],
    run: () => workspaceSetupStep(context),
  };
}

export function workspaceSetupStep(
  context: WorkspaceSetupContext,
): CommandStep {
  const { workspace, setup } = context;
  let state: SetupState = { kind: "loading" };
  let arrived: () => void = () => {};
  const first = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  function subscribe(listener: () => void) {
    function set(next: SetupState) {
      state = next;
      arrived();
      listener();
    }
    return setup.observe(workspace.id, {
      update: (next) => set({ kind: "ready", setup: next }),
      error: (error) => set({ kind: "error", message: error.message }),
    });
  }
  function info(id: string, title: string, subtitle: string): CommandItem {
    return {
      id: `setup:${id}`,
      group: "Workspaces",
      title,
      subtitle,
      run: () => step,
    };
  }
  function logStep(index: number, title: string): CommandStep {
    return {
      kind: "readOnly",
      title,
      follow: true,
      subscribe,
      lines() {
        const command =
          state.kind === "ready"
            ? state.setup?.detail.commands.find(
                (entry) => entry.index === index,
              )
            : undefined;
        return command?.log.trim()
          ? logLines(command.log).flatMap((line) =>
              wrap(line, Math.max(1, context.columns())),
            )
          : ["No output"];
      },
    };
  }
  function blockedItems(repository: string): CommandItem[] {
    const title = "Run setup…";
    return [
      info(
        "blocked",
        "Setup was not run",
        `This PR comes from ${repository}, a different repository`,
      ),
      setup.canRun(workspace.id)
        ? {
            id: "setup:run",
            group: "Workspaces",
            title,
            subtitle: "Shows its commands first",
            run: () => ({
              kind: "confirm",
              title: "Run setup",
              prepare: async () =>
                blockedSetupQuestion(
                  repository,
                  await setup
                    .readConfig(workspace.id, workspace.directory)
                    .then(
                      (text) => ({ text }),
                      (error: unknown) => ({
                        error:
                          error instanceof Error
                            ? error.message
                            : String(error),
                      }),
                    ),
                  context.columns(),
                ),
              confirm() {
                setup.runBlocked(workspace.id).then(
                  () => context.notify(`Running setup in ${workspace.name}`),
                  (error: unknown) =>
                    context.notify(
                      `! ${error instanceof Error ? error.message : "Failed to run workspace setup"}`,
                    ),
                );
              },
            }),
          }
        : info(
            "run-unsupported",
            "Update the Paseo daemon to use Run setup",
            "workspaceSetupRun",
          ),
    ];
  }
  const step: CommandStep = {
    kind: "choice",
    title: "Setup",
    subscribe,
    async items() {
      if (state.kind === "loading") await first;
      if (state.kind === "error") throw Error(state.message);
      const current = state.kind === "ready" ? state.setup : null;
      if (!current) return [info("none", NO_COMMANDS, workspace.name)];
      if (current.status === "blocked" && current.blockedSource)
        return blockedItems(current.blockedSource.headRepository);
      const { commands } = current.detail;
      return [
        info(
          "status",
          STATUS[current.status],
          current.error ?? `${workspace.name} · ${workspace.directory}`,
        ),
        ...commands.map((command) => ({
          id: `setup:command:${command.index}`,
          group: "Workspaces" as const,
          title: command.command.replace(/\s+/g, " ").trim(),
          subtitle: commandStatus(command),
          run: () =>
            logStep(command.index, command.command.replace(/\s+/g, " ")),
        })),
        ...(commands.length || current.status === "running"
          ? []
          : [info("empty", NO_COMMANDS, "")]),
      ];
    },
  };
  return step;
}
