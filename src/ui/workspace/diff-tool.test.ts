import { expect, it } from "vitest";
import { diffToolTab, diffToolTerminal, resolveDiffTool } from "./diff-tool.js";

it("prefers --diff-tool, then PASEO_TUI_DIFF_TOOL, then the config, then lazygit", () => {
  const env = { PASEO_TUI_DIFF_TOOL: "tig status" };
  expect(resolveDiffTool(" gitui ", env, "hunk")).toBe("gitui");
  expect(resolveDiffTool(undefined, env, "hunk")).toBe("tig status");
  expect(
    resolveDiffTool(undefined, { PASEO_TUI_DIFF_TOOL: "  " }, "hunk"),
  ).toBe("hunk");
  expect(resolveDiffTool(undefined, {}, undefined)).toBe("lazygit");
  expect(() => resolveDiffTool(" ", {}, "hunk")).toThrow("--diff-tool");
});

it("runs the command through sh in a terminal named after the program", () => {
  expect(diffToolTerminal("lazygit")).toEqual({
    name: "lazygit",
    command: "sh",
    args: ["-c", "lazygit"],
  });
  expect(diffToolTerminal("/opt/bin/gitui --watcher").name).toBe("gitui");
});

it("opens plain hunk as a live diff that shows agent notes, and keeps explicit arguments", () => {
  expect(diffToolTerminal("hunk")).toEqual({
    name: "hunk",
    command: "sh",
    args: ["-c", "hunk diff --watch --agent-notes"],
  });
  expect(diffToolTerminal("hunk diff main --watch").args).toEqual([
    "-c",
    "hunk diff main --watch",
  ]);
});

it("finds the tool's open tab in the workspace only", () => {
  const terminals = [
    { id: "shell", workspaceId: "w", cwd: "/repo", name: "Shell" },
    { id: "other", workspaceId: "x", cwd: "/x", name: "lazygit" },
    { id: "lg", workspaceId: "w", cwd: "/repo", name: "lazygit" },
  ];
  expect(diffToolTab("w", terminals, "lazygit")).toEqual({
    kind: "terminal",
    key: "terminal:lg",
    terminal: terminals[2],
  });
  expect(diffToolTab("w", terminals, "gitui")).toBeNull();
});
