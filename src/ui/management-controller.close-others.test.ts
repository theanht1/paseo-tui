import { expect, it } from "vitest";
import { agent, NO_PROJECT_ACTIONS } from "../test/fixtures.js";
import { createManagementController } from "./management-controller.js";
import type { WorkspaceTab } from "./workspace/workspaces.js";

function agentTab(id: string): WorkspaceTab {
  return { kind: "agent", key: `agent:${id}`, agent: agent(id) };
}
function setup(tabs: readonly WorkspaceTab[], failing: string | null = null) {
  const events: string[] = [];
  const keep = agentTab("keep");
  const unexpected = (): never => {
    throw Error("Unexpected");
  };
  const controller = createManagementController(() => ({
    projects: [],
    agents: [],
    workspaces: [],
    workspace: null,
    tab: keep,
    catalog: null,
    actions: {
      ...NO_PROJECT_ACTIONS,
      baseBranches: unexpected,
      openFile: unexpected,
      createWorkspace: unexpected,
      createAgent: unexpected,
      createTerminal: unexpected,
      renameWorkspace: unexpected,
      renameTab: unexpected,
      archiveWorkspace: unexpected,
      async closeTab(tab) {
        if (tab.key === failing) throw Error("denied");
        events.push(`close ${tab.key}`);
      },
    },
    siblings: () => ({ tabs: [keep, ...tabs], mainAgentId: null }),
    show: (tab) => events.push(`show ${tab.key}`),
    closed: (tab) => events.push(`closed ${tab.key}`),
    notify: (text) => events.push(text),
    refresh: async () => {},
    opened() {},
  }));
  async function confirm() {
    const { overlay } = controller.getSnapshot();
    if (overlay.kind !== "wizard" || overlay.step.kind !== "confirm")
      throw Error("Expected a confirmation");
    const question = await overlay.step.prepare?.();
    overlay.step.confirm();
    controller.close();
    await controller.settled();
    return question;
  }
  return { controller, events, confirm };
}

it("asks once, then closes every other tab and keeps the focused one shown", async () => {
  const { controller, events, confirm } = setup([agentTab("a"), agentTab("b")]);
  controller.closeOtherTabs();
  expect(events).toEqual([]);
  expect(await confirm()).toContain("archives 2 agents");
  expect(events).toEqual([
    "show agent:keep",
    "close agent:a",
    "closed agent:a",
    "close agent:b",
    "closed agent:b",
  ]);
  expect(controller.getSnapshot().operation).toEqual({ kind: "idle" });
});

it("closes the rest when one tab cannot close, and says which", async () => {
  const { controller, events, confirm } = setup(
    [agentTab("a"), agentTab("b")],
    "agent:a",
  );
  controller.closeOtherTabs();
  await confirm();
  expect(events).toContain("closed agent:b");
  expect(events).not.toContain("closed agent:a");
  expect(controller.getSnapshot().operation).toEqual({
    kind: "error",
    message: "Could not close a: denied",
  });
});

it("says so when there is nothing else to close", () => {
  const { controller, events } = setup([]);
  controller.closeOtherTabs();
  expect(events).toEqual(["No other tabs to close"]);
  expect(controller.getSnapshot().overlay.kind).toBe("closed");
});
