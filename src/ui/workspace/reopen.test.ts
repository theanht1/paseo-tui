import { expect, it } from "vitest";
import { agent } from "../../test/fixtures.js";
import { canReopen } from "./reopen.js";
import type { WorkspaceTab } from "./workspaces.js";

const alpha: WorkspaceTab = {
  kind: "agent",
  key: "agent:alpha",
  agent: agent("alpha"),
};
const shell: WorkspaceTab = {
  kind: "terminal",
  key: "terminal:shell",
  terminal: { id: "shell", workspaceId: "one", cwd: "/repo", name: "Shell" },
};

it("reopens as soon as the remembered tab is listed", () => {
  expect(canReopen("terminal:shell", [shell])).toBe(true);
  expect(canReopen("agent:alpha", [alpha])).toBe(true);
});

it("waits for the workspace's agents before giving up on the remembered tab", () => {
  expect(canReopen("agent:beta", [])).toBe(false);
  expect(canReopen("agent:beta", [shell])).toBe(false);
  expect(canReopen(null, [shell])).toBe(false);
  expect(canReopen("agent:beta", [shell, alpha])).toBe(true);
  expect(canReopen(null, [alpha])).toBe(true);
});
