import type { AppProps } from "../ui/App.js";
import type { setup } from "./app-harness.js";
import { agent, idleSubscription, NO_PROJECT_ACTIONS } from "./fixtures.js";

/**
 * A workspace host that runs a prompt editor terminal (`ed`, showing "editing prompt")
 * and keeps the prompt's file, as the daemon would. Pass `management` and `terminals`
 * to `setup`, then `attach` its result.
 */
export function promptEditing(options: { files?: boolean } = {}) {
  const editor = {
    id: "ed",
    workspaceId: "one",
    cwd: "/repo/one",
    name: "Prompt",
  };
  const opened: { name: string; command: string; args: string[] }[] = [];
  const removed: string[] = [];
  const killed: string[] = [];
  const host = {
    /** What the editor leaves in the file; null when it exited with an error. */
    saved: "edited text\n" as string | null,
    exited: false,
  };
  let setTerminals: (terminals: (typeof editor)[]) => void = () => {};
  const management: NonNullable<AppProps["management"]> = {
    ...NO_PROJECT_ACTIONS,
    baseBranches: async () => ({ branches: ["main"], defaultBranch: "main" }),
    createWorkspace: async () => {
      throw Error("Unexpected create");
    },
    createAgent: async () => agent("new"),
    createTerminal: async () => {
      throw Error("Unexpected terminal");
    },
    renameWorkspace: async () => {},
    renameTab: async () => {},
    closeTab: async () => {},
    archiveWorkspace: async () => {},
    openFile: async (_workspace, terminal) => {
      opened.push(terminal);
      setTerminals([editor]);
      return editor;
    },
    readHostFile: async () => {
      if (options.files === false)
        throw Error(
          "Update the Paseo daemon to use editing the prompt in a pane (fsEntryOps).",
        );
      return host.exited ? host.saved : null;
    },
    removeHostFile: async (_workspace, cwd, path) => {
      removed.push(`${cwd}/${path}`);
    },
  };
  const handle = (id: string) => ({
    id,
    current: () => null,
    refresh: async () => null,
    write: (data: string) => data.length,
    sendKeys: () => 0,
    capture: async () => ({
      terminalId: id,
      requestId: "r",
      lines: [id === "ed" ? "editing prompt" : "$"],
      totalLines: 1,
    }),
    rename: async () => {},
    subscribe: idleSubscription,
    kill: async () => {
      killed.push(id);
    },
  });
  const terminals: NonNullable<AppProps["terminals"]> = {
    ref: (terminal) =>
      handle(typeof terminal === "string" ? terminal : terminal.id),
  };
  return {
    opened,
    removed,
    killed,
    host,
    management,
    terminals,
    attach(result: Awaited<ReturnType<typeof setup>>) {
      setTerminals = result.setTerminals;
    },
  };
}
