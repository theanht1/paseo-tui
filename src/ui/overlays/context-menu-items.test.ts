import { expect, it } from "vitest";
import { agent } from "../../test/fixtures.js";
import type { ReadAction } from "../agent/read-state.js";
import type { WorkspaceRow, WorkspaceTab } from "../workspace/workspaces.js";
import { type MenuActions, menuItems } from "./context-menu-items.js";

const workspace: WorkspaceRow = {
  id: "one",
  activityAt: null,
  statusEnteredAt: null,
  projectId: "repo",
  name: "one",
  workspaceDirectory: "/repo/one",
  projectRootPath: "/repo",
};
const tab: WorkspaceTab = { kind: "agent", key: "agent:a", agent: agent("a") };
function recorder(
  canPin = false,
  canMakeMain = false,
  read: ReadAction | null = null,
  canSplit = false,
) {
  const events: string[] = [];
  const actions: MenuActions = {
    canMakeMain: () => canMakeMain,
    makeMain: (target) => events.push(`main ${target.key}`),
    canSplit: () => canSplit,
    split: (target, direction) =>
      events.push(`split ${direction} ${target.key}`),
    closeOthers: (target) => events.push(`others ${target.key}`),
    rename: () => events.push("rename"),
    archive: (target) => events.push(`archive ${target.id}`),
    labels: (target) => events.push(`labels ${target.id}`),
    canPin: () => canPin,
    readAction: () => read,
    mark: (target, kind) => events.push(`${kind} ${target.id}`),
    setPinned: (target, pinned) =>
      events.push(`${pinned ? "pin" : "unpin"} ${target.id}`),
  };
  return { events, actions };
}

it("lists Rename, Labels… and Archive for a workspace with distinct shortcuts", () => {
  const { actions, events } = recorder();
  const items = menuItems({ kind: "workspace", workspace }, actions);
  expect(items.map((item) => [item.title, item.shortcut])).toEqual([
    ["Rename", "r"],
    ["Labels…", "l"],
    ["Archive workspace", "a"],
  ]);
  for (const item of items) item.run();
  expect(events).toEqual(["rename", "labels one", "archive one"]);
});

it("offers Pin or Unpin with p when the workspace's host supports pinning", () => {
  const { actions, events } = recorder(true);
  const pin = menuItems({ kind: "workspace", workspace }, actions);
  expect(pin.map((item) => [item.title, item.shortcut])).toEqual([
    ["Rename", "r"],
    ["Pin", "p"],
    ["Labels…", "l"],
    ["Archive workspace", "a"],
  ]);
  pin.find((item) => item.id === "pin")?.run();
  const pinned = { ...workspace, pinnedAt: "2026-11-06T00:00:00Z" };
  const unpin = menuItems({ kind: "workspace", workspace: pinned }, actions);
  expect(unpin.find((item) => item.id === "pin")?.title).toBe("Unpin");
  unpin.find((item) => item.id === "pin")?.run();
  expect(events).toEqual(["pin one", "unpin one"]);
});

it("lists Rename and Close other tabs for a tab", () => {
  const { actions } = recorder();
  expect(
    menuItems({ kind: "tab", tab }, actions).map((item) => item.id),
  ).toEqual(["rename", "close-others"]);
});

it("offers Split right and Split down for any tab when splitting is available", () => {
  const terminalTab: WorkspaceTab = {
    kind: "terminal",
    key: "terminal:nvim",
    terminal: {
      id: "nvim",
      workspaceId: "one",
      cwd: "/repo/one",
      name: "nvim",
    },
  };
  const { actions, events } = recorder(false, false, null, true);
  const items = menuItems({ kind: "tab", tab: terminalTab }, actions);
  expect(items.map((item) => [item.id, item.title, item.shortcut])).toEqual([
    ["rename", "Rename", "r"],
    ["split-right", "Split right", "v"],
    ["split-down", "Split down", "s"],
    ["close-others", "Close other tabs", "o"],
  ]);
  for (const item of items) item.run();
  expect(events).toEqual([
    "rename",
    "split right terminal:nvim",
    "split down terminal:nvim",
    "others terminal:nvim",
  ]);
});

it("offers Make main with m for a tab that can become the main agent", () => {
  const { actions, events } = recorder(false, true);
  const items = menuItems({ kind: "tab", tab }, actions);
  expect(items.map((item) => [item.id, item.title, item.shortcut])).toEqual([
    ["rename", "Rename", "r"],
    ["make-main", "Make main", "m"],
    ["close-others", "Close other tabs", "o"],
  ]);
  for (const item of items) item.run();
  expect(events).toEqual(["rename", "main agent:a", "others agent:a"]);
});

it("offers the workspace's Mark as read or Mark as unread with m", () => {
  const read = recorder(false, false, { kind: "read", title: "Mark as read" });
  const items = menuItems({ kind: "workspace", workspace }, read.actions);
  expect(items.map((item) => [item.title, item.shortcut])).toEqual([
    ["Rename", "r"],
    ["Mark as read", "m"],
    ["Labels…", "l"],
    ["Archive workspace", "a"],
  ]);
  items.find((item) => item.id === "read")?.run();
  const unread = recorder(false, false, {
    kind: "unread",
    title: "Mark as unread",
  });
  menuItems({ kind: "workspace", workspace }, unread.actions)
    .find((item) => item.title === "Mark as unread")
    ?.run();
  expect([...read.events, ...unread.events]).toEqual([
    "read one",
    "unread one",
  ]);
});
