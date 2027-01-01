import { expect, test } from "vitest";
import { archiveReasons } from "./archive-warnings.js";

test("names what an archive would lose", () => {
  expect(
    archiveReasons([
      { code: "agents.running", message: "m", params: { count: 2 } },
      { code: "agents.running", message: "m", params: { count: 1 } },
      {
        code: "worktree.uncommitted_changes",
        message: "m",
        params: { files: 3, additions: 12, deletions: 1 },
      },
      {
        code: "worktree.uncommitted_changes",
        message: "m",
        params: { files: 1 },
      },
      { code: "directory.not_empty", message: "m", params: { entries: 4 } },
      { code: "check_failed", message: "git is missing" },
    ]),
  ).toEqual([
    "2 running agents will be stopped (Undo cannot resume a stopped turn)",
    "1 running agent will be stopped (Undo cannot resume a stopped turn)",
    "3 uncommitted files will be permanently deleted (12 added lines, 1 deleted line)",
    "1 uncommitted file will be permanently deleted",
    "4 items in the folder will be permanently deleted",
    "Couldn't check this workspace: git is missing",
  ]);
});

test("shows the host's message for unknown codes and missing counts, and names the plugin", () => {
  expect(
    archiveReasons([
      { code: "tunnel.open", message: "A tunnel is open" },
      { code: "agents.running", message: "Agents are running" },
      { message: "No code" },
      {
        code: "agents.running",
        message: "3 previews stop",
        params: { count: 9 },
        plugin: { id: "previews", name: "Previews" },
      },
    ]),
  ).toEqual([
    "A tunnel is open",
    "Agents are running",
    "No code",
    "Previews: 3 previews stop",
  ]);
});
