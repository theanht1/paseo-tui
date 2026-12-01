import type { ToolCallTimelineItem } from "@getpaseo/protocol/agent-types";
import { expect, it } from "vitest";
import { toolDetailText, toolError } from "./tool-detail.js";

function call(
  detail: ToolCallTimelineItem["detail"],
  failure?: unknown,
): ToolCallTimelineItem {
  const base = {
    type: "tool_call" as const,
    callId: "c",
    name: "tool",
    detail,
  };
  return failure === undefined
    ? { ...base, status: "completed", error: null }
    : { ...base, status: "failed", error: failure };
}

it("shows the input and output of a generic tool call", () => {
  const text = toolDetailText(
    call({
      type: "unknown",
      input: { issue: "LIN-1" },
      output: "Issue title",
    }).detail,
  );
  expect(text).toContain('"issue": "LIN-1"');
  expect(text).toContain("Issue title");
});

it("shows a fetch's prompt and result", () => {
  const text = toolDetailText(
    call({
      type: "fetch",
      url: "https://example.com",
      prompt: "summarize",
      result: "A page",
    }).detail,
  );
  expect(text).toContain("https://example.com");
  expect(text).toContain("summarize");
  expect(text).toContain("A page");
});

it("shows a subagent's actions and log", () => {
  const text = toolDetailText(
    call({
      type: "sub_agent",
      description: "Explore",
      actions: [{ index: 0, toolName: "Read", summary: "src/a.ts" }],
      log: "found it",
    }).detail,
  );
  expect(text).toContain("Read src/a.ts");
  expect(text).toContain("found it");
});

it("shows a worktree setup's commands and their logs", () => {
  const text = toolDetailText(
    call({
      type: "worktree_setup",
      worktreePath: "/wt",
      branchName: "feature",
      log: "",
      commands: [
        {
          index: 0,
          command: "npm ci",
          cwd: "/wt",
          log: "added 10 packages",
          status: "completed",
          exitCode: 0,
        },
      ],
    }).detail,
  );
  expect(text).toContain("feature");
  expect(text).toContain("$ npm ci");
  expect(text).toContain("added 10 packages");
});

it("shows search file paths and web results", () => {
  const text = toolDetailText(
    call({
      type: "search",
      query: "needle",
      filePaths: ["src/a.ts"],
      webResults: [{ title: "Docs", url: "https://docs" }],
    }).detail,
  );
  expect(text).toContain("src/a.ts");
  expect(text).toContain("Docs https://docs");
});

it("builds an edit's diff from its old and new strings", () => {
  const text = toolDetailText(
    call({
      type: "edit",
      filePath: "a.ts",
      oldString: "one",
      newString: "two",
    }).detail,
  );
  expect(text).toContain("-one");
  expect(text).toContain("+two");
});

it("says so when a tool call carries no details", () => {
  expect(toolDetailText(call({ type: "sub_agent" }).detail)).toBe(
    "(no details)",
  );
});

it("reports why a tool call failed", () => {
  expect(toolError(call({ type: "sub_agent" }, "boom"))).toBe("boom");
  expect(toolError(call({ type: "sub_agent" }, { message: "denied" }))).toBe(
    "denied",
  );
  expect(toolError(call({ type: "sub_agent" }))).toBeNull();
});
