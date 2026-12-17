import { posix } from "node:path";
import type { CommandItem, CommandStep } from "../command-center/registry.js";
import { toolName } from "../workspace/diff-tool.js";
import type { DirectoryTerminal } from "../workspace/workspace-directory.js";
import type { WorkspaceTab } from "../workspace/workspaces.js";

/** What a terminal runs, read from its title: the command, or the shell's prompt when idle. */
export type TerminalUse =
  | { kind: "editor"; program: string; command: string }
  | { kind: "running"; command: string }
  | { kind: "shell" };

const EDITORS = [
  "vi",
  "vim",
  "nvim",
  "lvim",
  "view",
  "vimdiff",
  "emacs",
  "emacsclient",
  "nano",
  "micro",
  "hx",
  "helix",
  "kak",
];
const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "nu"]);
/** Words that may precede the program: `sudo EDITOR=x vim`. */
const WRAPPER =
  /^(?:sudo|env|exec|command|noglob|nocorrect|time|[A-Za-z_]\w*=.*)$/;

function isIdleShell(title: string): boolean {
  const [first = "", ...rest] = title.split(/\s+/);
  return (
    title === "" ||
    // `user@host:~/repo`, and a bare directory, which may itself be named nvim.
    /^[^\s@/]+@\S/.test(title) ||
    /^[~/]\S*$/.test(title) ||
    (SHELLS.has(posix.basename(first.replace(/^-/, ""))) &&
      rest.every((word) => word.startsWith("-") && word !== "-c"))
  );
}

/** Drops the `sh -c exec` that runs a command with arguments, and the quote its file path loses. */
function shownCommand(title: string): string {
  const script = title.match(/^(?:sh|bash|zsh) -c (?:exec )?(.+)$/)?.[1];
  if (script === undefined) return title;
  const quotes = script.split("'").length - 1;
  return quotes % 2 ? script.replace(/'$/, "") : script;
}

/** `editors` are the user's editor commands, recognised besides the common terminal editors. */
export function terminalUse(
  { name, title }: Pick<DirectoryTerminal, "name" | "title">,
  editors: readonly string[],
): TerminalUse {
  const known = new Set([...EDITORS, ...editors.map(toolName)]);
  const text = title?.trim() ?? "";
  // The title vim and nvim set themselves: `app.ts (~/repo) - NVIM`.
  const own = text.match(/^(.+) - (n?vim)$/i);
  if (own?.[1] && own[2]) {
    const program = own[2].toLowerCase();
    return { kind: "editor", program, command: `${program} ${own[1]}` };
  }
  const command = shownCommand(text);
  const idle = isIdleShell(text);
  if (!idle)
    for (const part of command.split(/&&|\|\||[;|]/)) {
      const word = part
        .trim()
        .split(/\s+/)
        .find((word) => !WRAPPER.test(word));
      const program = posix.basename(word ?? "");
      if (known.has(program)) return { kind: "editor", program, command };
    }
  // A renamed editor tab: the title is the user's, the name still the program.
  if (known.has(name)) return { kind: "editor", program: name, command: name };
  if (idle) return { kind: "shell" };
  // `/Users/me/my repo`: a prompt's directory with a space in it.
  return /^[~/]/.test(text) ? { kind: "shell" } : { kind: "running", command };
}

export interface OpenTerminalsContext {
  /** The terminals open as tabs, in every workspace. */
  terminals(): readonly DirectoryTerminal[];
  /** The workspace's name, and its project and host; null when it isn't listed. */
  workspace(id: string): { name: string; place: readonly string[] } | null;
  editors: readonly string[];
  subscribe(listener: () => void): () => void;
  open(tab: WorkspaceTab): void;
  openInSplit?(tab: Extract<WorkspaceTab, { kind: "terminal" }>): void;
}

function openRows(context: OpenTerminalsContext) {
  return context.terminals().flatMap((terminal) => {
    const workspace = context.workspace(terminal.workspaceId);
    return workspace
      ? [{ terminal, workspace, use: terminalUse(terminal, context.editors) }]
      : [];
  });
}
type OpenRow = ReturnType<typeof openRows>[number];

function rowText({ terminal, use }: OpenRow) {
  switch (use.kind) {
    case "editor":
      return {
        group: "Editors",
        title: terminal.name,
        // The command only adds something when the tab isn't already named after its file.
        detail: [
          use.command.includes(terminal.name) ? use.program : use.command,
        ],
        keywords: ["editor"],
      } as const;
    case "running":
      return {
        group: "Running",
        title: use.command,
        detail: [terminal.name],
        keywords: ["running"],
      } as const;
    case "shell":
      return {
        group: "Shells",
        title: terminal.name,
        detail: [],
        keywords: ["shell", "idle"],
      } as const;
  }
}

function editorCount(rows: readonly OpenRow[]): string {
  const count = rows.filter(({ use }) => use.kind === "editor").length;
  return count ? ` · ${count} editor${count === 1 ? "" : "s"}` : "";
}

/** Every open terminal by what it runs, editors first; a row opens the terminal's tab. */
export function openTerminalsStep(context: OpenTerminalsContext): CommandStep {
  return {
    kind: "choice",
    /** Counts what is open now, as the list does. */
    get title() {
      return `Open terminals${editorCount(openRows(context))}`;
    },
    subscribe: context.subscribe,
    items: () =>
      openRows(context).map((row): CommandItem => {
        const { terminal, workspace } = row;
        const { group, title, detail, keywords } = rowText(row);
        return {
          id: `terminal:${terminal.id}`,
          group,
          title,
          subtitle: [...detail, workspace.name, ...workspace.place].join(" · "),
          keywords,
          run(): undefined {
            context.open({
              kind: "terminal",
              key: `terminal:${terminal.id}`,
              terminal,
            });
          },
        };
      }),
  };
}

export function openTerminalsCommand(
  context: OpenTerminalsContext,
): CommandItem {
  const rows = openRows(context);
  return {
    id: "open-terminals",
    group: "Workspaces",
    title: "Open terminals…",
    subtitle: `${rows.length} open${editorCount(rows)}`,
    keywords: ["editors", "files", "nvim", "vim", "tabs", "memory"],
    action: { type: "terminals.open" },
    run: () => openTerminalsStep(context),
  };
}

/** Command Center items to open each running terminal, editor or diff tool in a right split. */
export function openTerminalSplitCommands(
  context: OpenTerminalsContext,
): CommandItem[] {
  const openInSplit = context.openInSplit;
  if (!openInSplit) return [];
  return openRows(context).map((row): CommandItem => {
    const { terminal, workspace } = row;
    const { group, title, detail, keywords } = rowText(row);
    return {
      id: `terminal:${terminal.id}:split`,
      group,
      title: `Open ${title} in split right`,
      subtitle: [...detail, workspace.name, ...workspace.place].join(" · "),
      keywords: [...keywords, "split", "terminal"],
      run(): undefined {
        openInSplit({
          kind: "terminal",
          key: `terminal:${terminal.id}`,
          terminal,
        });
      },
    };
  });
}
