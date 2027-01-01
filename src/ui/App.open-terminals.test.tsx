import { expect, it } from "vitest";
import {
  agents,
  rowText,
  settle,
  settleUntil,
  setup,
} from "../test/app-harness.js";
import { idleSubscription } from "../test/fixtures.js";
import type { AppProps } from "./App.js";

const terminals: AppProps["terminals"] = {
  ref: (terminal) => {
    const id = typeof terminal === "string" ? terminal : terminal.id;
    return {
      id,
      current: () => null,
      refresh: async () => null,
      write: (data: string) => data.length,
      sendKeys: () => 0,
      capture: async () => ({
        terminalId: id,
        requestId: "r",
        lines: [`screen of ${id}`],
        totalLines: 1,
      }),
      rename: async () => {},
      subscribe: idleSubscription,
      kill: async () => {},
    };
  },
};
const shell = {
  id: "shell",
  workspaceId: "one",
  cwd: "/repo/one",
  name: "Terminal 1",
  title: "~/repo/one",
};
/** An nvim in the other workspace, in a tab named after its file. */
const editor = {
  id: "ed",
  workspaceId: "two",
  cwd: "/repo/two",
  name: "plan.md",
  title: "nvim -- plan.md",
};

async function start() {
  const result = await setup(
    agents,
    40,
    false,
    {},
    undefined,
    terminals,
    undefined,
    undefined,
  );
  result.setTerminals([shell, editor]);
  await settle();
  async function press(...keys: string[]) {
    for (const key of keys) {
      result.app.stdin.write(key);
      await settle();
    }
  }
  await press("\r");
  await settleUntil(result.app.lastFrame, "Alpha agent");
  return { ...result, press };
}

it("finds an editor in another workspace with g o and focuses its tab in normal mode", async () => {
  const { app, test, press } = await start();
  await press("g", "o");
  await settleUntil(app.lastFrame, "nvim · ");
  expect(app.lastFrame()).toContain("Open terminals · 1 editor");
  expect(rowText(test, "command:terminal:ed")).toContain("plan.md");
  await press("nvim", "\r");
  await settleUntil(app.lastFrame, "screen of ed");
  expect(app.lastFrame()).toContain("NORMAL");
  expect(app.lastFrame()).not.toContain("Terminal input");
});

it("lands in normal mode when the Command Center was opened while typing", async () => {
  const { app, press } = await start();
  await press("i", "\u000b", "open terminals", "\r");
  await settleUntil(app.lastFrame, "nvim · ");
  await press("nvim", "\r");
  await settleUntil(app.lastFrame, "screen of ed");
  expect(app.lastFrame()).toContain("NORMAL");
});

it("drops a terminal from the open list when it exits", async () => {
  const { app, test, press, setTerminals } = await start();
  await press("g", "o");
  await settleUntil(app.lastFrame, "nvim · ");
  expect(app.lastFrame()).toContain("1 editor");
  setTerminals([shell]);
  await settle();
  expect(app.lastFrame()).toContain("Open terminals");
  expect(app.lastFrame()).not.toContain("1 editor");
  expect(
    test.renderer.root.findDescendantById("command:terminal:ed"),
  ).toBeFalsy();
});

it("says so when nothing is open", async () => {
  const { app, press, setTerminals } = await start();
  setTerminals([]);
  await settle();
  await press("g", "o");
  await settleUntil(app.lastFrame, "No open terminals");
  expect(app.lastFrame()).toContain("No open terminals");
});
