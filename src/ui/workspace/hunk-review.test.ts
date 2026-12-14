import { expect, it } from "vitest";
import { agent } from "../../test/fixtures.js";
import { reviewTarget, usesHunk } from "./hunk-review.js";

const older = agent("older", {
  workspaceId: "w",
  updatedAt: "2026-12-01T00:00:00Z",
});
const newer = agent("newer", {
  workspaceId: "w",
  updatedAt: "2026-12-02T00:00:00Z",
});
const elsewhere = agent("elsewhere", { workspaceId: "x" });

it("recognises hunk by its program, whatever its path or arguments", () => {
  expect(usesHunk("hunk")).toBe(true);
  expect(usesHunk("/opt/homebrew/bin/hunk diff main --watch")).toBe(true);
  expect(usesHunk("lazygit")).toBe(false);
});

it("sends to the main agent, else the workspace's only agent", () => {
  expect(reviewTarget("w", [older, newer, elsewhere], "older")).toEqual({
    kind: "agent",
    agent: older,
  });
  expect(reviewTarget("w", [older, elsewhere], null)).toEqual({
    kind: "agent",
    agent: older,
  });
});

it("offers several agents most recently active first", () => {
  expect(reviewTarget("w", [older, elsewhere, newer], null)).toEqual({
    kind: "choose",
    agents: [newer, older],
  });
  // A main agent that has left the workspace no longer decides.
  expect(reviewTarget("w", [older, newer], "elsewhere").kind).toBe("choose");
});

it("finds no target among other workspaces' and archived agents", () => {
  const archived = agent("gone", {
    workspaceId: "w",
    archivedAt: "2026-12-03T00:00:00Z",
  });
  expect(reviewTarget("w", [elsewhere, archived], null)).toEqual({
    kind: "none",
  });
});
