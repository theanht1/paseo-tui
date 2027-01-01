import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { expect, test } from "vitest";
import { agent } from "../../test/fixtures.js";
import { closeOthersPlan, closeOthersQuestion } from "./close-others.js";
import { subagentTab, type WorkspaceTab } from "./workspaces.js";

function agentTab(
  id: string,
  overrides: Parameters<typeof agent>[1] = {},
): WorkspaceTab {
  return { kind: "agent", key: `agent:${id}`, agent: agent(id, overrides) };
}
function terminalTab(id: string): WorkspaceTab {
  return {
    kind: "terminal",
    key: `terminal:${id}`,
    terminal: { id, workspaceId: "workspace", cwd: "/project", name: id },
  };
}
const child = (id: string, parent: string) =>
  agentTab(id, { labels: { [PARENT_AGENT_ID_LABEL]: parent } });
const keys = (tabs: readonly WorkspaceTab[]) => tabs.map((tab) => tab.key);

test("the question counts archived agents, running ones and terminals", () => {
  const keep = agentTab("keep");
  const plan = closeOthersPlan(
    keep,
    [
      agentTab("a"),
      keep,
      agentTab("b", { status: "running" }),
      agentTab("c"),
      terminalTab("t"),
    ],
    null,
  );
  expect(keys(plan.close)).toEqual([
    "agent:a",
    "agent:b",
    "agent:c",
    "terminal:t",
  ]);
  expect(closeOthersQuestion(plan)).toBe(
    "Close 4 other tabs? This archives 3 agents (1 running) and closes 1 terminal.",
  );
});

test("the main agent stays open", () => {
  const plan = closeOthersPlan(
    terminalTab("t"),
    [agentTab("main"), agentTab("a"), terminalTab("t")],
    "main",
  );
  expect(keys(plan.close)).toEqual(["agent:a"]);
  expect(closeOthersQuestion(plan)).toBe(
    "Close 1 other tab? This archives 1 agent (none running).",
  );
});

test("parents of the kept agent stay, since archiving one archives its children", () => {
  const keep = child("keep", "parent");
  const plan = closeOthersPlan(
    keep,
    [
      agentTab("grandparent"),
      child("parent", "grandparent"),
      keep,
      child("sibling", "parent"),
    ],
    null,
  );
  expect(keys(plan.close)).toEqual(["agent:sibling"]);
  expect(closeOthersQuestion(plan)).toContain(
    "grandparent and parent stay open: closing them would archive an agent that stays.",
  );
});

test("a kept subagent tab keeps its agent, and view-only tabs need no question", () => {
  const view = (id: string) =>
    subagentTab("workspace", {
      id,
      parentAgentId: "a",
      provider: "claude",
      title: id,
      description: null,
      toolCallId: null,
      status: "completed",
      createdAt: "2026-11-01T00:00:00Z",
      updatedAt: "2026-11-01T00:00:00Z",
    });
  const keep = view("one");
  const plan = closeOthersPlan(
    keep,
    [
      agentTab("a"),
      agentTab("old", { archivedAt: "2026-11-02T00:00:00Z" }),
      keep,
      view("two"),
    ],
    null,
  );
  expect(keys(plan.close)).toEqual(["agent:old", "subagent:a:two"]);
  expect(closeOthersQuestion(plan)).toBeNull();
});
