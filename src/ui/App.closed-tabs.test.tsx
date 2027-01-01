import { expect, it } from "vitest";
import {
  agents,
  FakeHistory,
  settle,
  settleUntil,
  setup,
} from "../test/app-harness.js";
import { agent, NO_PROJECT_ACTIONS } from "../test/fixtures.js";
import type { AppProps } from "./App.js";

const talked = { lastUserMessageAt: "2026-11-03T00:00:00Z" };
const WORKSPACE = [
  agent("alpha", { title: "Alpha agent", workspaceId: "one", ...talked }),
  agent("beta", {
    title: "Beta agent",
    workspaceId: "one",
    status: "running",
    ...talked,
  }),
  agent("delta", { title: "Delta agent", workspaceId: "one", ...talked }),
  ...agents.filter((value) => value.workspaceId === "two"),
];

async function closable() {
  const closed: string[] = [];
  const history = new FakeHistory();
  const unexpected = (): never => {
    throw Error("Unexpected");
  };
  const management: NonNullable<AppProps["management"]> = {
    ...NO_PROJECT_ACTIONS,
    baseBranches: unexpected,
    createWorkspace: unexpected,
    createAgent: unexpected,
    createTerminal: unexpected,
    openFile: unexpected,
    renameWorkspace: unexpected,
    renameTab: unexpected,
    archiveWorkspace: unexpected,
    async closeTab(tab) {
      closed.push(tab.key);
    },
  };
  const harness = await setup(
    WORKSPACE,
    24,
    true,
    {},
    undefined,
    undefined,
    management,
    undefined,
    { history },
  );
  const { app, test } = harness;
  async function press(...keys: string[]) {
    for (const key of keys) {
      app.stdin.write(key);
      await settle();
    }
  }
  const tabs = () =>
    WORKSPACE.map(({ id }) => id).filter((id) =>
      test.renderer.root.findDescendantById(`tab:agent:${id}`),
    );
  await press("\r");
  return { ...harness, closed, history, press, tabs };
}

it("closing an agent tab names the key that reopens it, and g r unarchives and shows it", async () => {
  const { app, closed, history, press, tabs } = await closable();
  await press("2");
  expect(app.lastFrame()).toContain("hello beta");
  await press("Z", "Q", "y");
  expect(closed).toEqual(["agent:beta"]);
  expect(app.lastFrame()).toContain("Closed Beta agent · g r reopens it");
  expect(tabs()).toEqual(["alpha", "delta"]);
  await press("g", "r");
  await settleUntil(app.lastFrame, "hello beta");
  expect(history.unarchived).toEqual(["beta"]);
  expect(tabs()).toEqual(["alpha", "beta", "delta"]);
  await press("g", "r");
  expect(app.lastFrame()).toContain("No closed tab to reopen");
});

it("a tab that could not be reopened can be tried again", async () => {
  const { app, history, press, tabs } = await closable();
  await press("2", "Z", "Q", "y");
  history.unarchiveError = Error("local is offline");
  await press("g", "r");
  expect(app.lastFrame()).toContain(
    "Could not reopen Beta agent: local is offline",
  );
  history.unarchiveError = null;
  await press("g", "r");
  await settleUntil(app.lastFrame, "hello beta");
  expect(tabs()).toContain("beta");
});

it("g r goes on to older tabs when one cannot be reopened", async () => {
  const { history, press, tabs } = await closable();
  await press("2", "Z", "Q", "y", "2", "Z", "Q", "y");
  expect(tabs()).toEqual(["alpha"]);
  history.unarchiveError = Error("offline");
  await press("g", "r");
  history.unarchiveError = null;
  await press("g", "r");
  await settle();
  expect(history.unarchived.at(-1)).toBe("beta");
});

it("Close other tabs asks once and leaves other workspaces alone; g r brings them back in turn", async () => {
  const { app, closed, history, press, tabs } = await closable();
  await press("1", ":", "Close other tabs", "\r");
  expect(closed).toEqual([]);
  expect(app.lastFrame()).toMatch(/Close 2 other tabs\?/);
  expect(app.lastFrame()).toMatch(/2 agents\s*\(1\s+running\)/);
  await press("n");
  expect(closed).toEqual([]);
  await press(":", "Close other tabs", "\r", "y");
  await settle();
  expect(closed).toEqual(["agent:beta", "agent:delta"]);
  expect(tabs()).toEqual(["alpha"]);
  expect(app.lastFrame()).toContain("hello alpha");
  await press("g", "r");
  await settleUntil(app.lastFrame, "hello delta");
  await press("g", "r");
  await settleUntil(app.lastFrame, "hello beta");
  expect(history.unarchived).toEqual(["delta", "beta"]);
  expect(tabs()).toEqual(["alpha", "beta", "delta"]);
});
