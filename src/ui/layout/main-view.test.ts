import { expect, it } from "vitest";
import {
  cycleMainFocus,
  leaveMainLayout,
  listVisible,
  type MainView,
  mainViewPanes,
  mainViewRects,
  moveMainFocus,
  NO_MAIN_VIEW,
  nextArrangement,
  resizeMainView,
  settleMainLayout,
} from "./main-view.js";
import { EMPTY_PANE, initialLayout, panes } from "./split-tree.js";

const area = { x: 0, y: 0, width: 100, height: 40 };
const stacked: MainView = NO_MAIN_VIEW;
const noList: MainView = { ...NO_MAIN_VIEW, listShown: false };
const side: MainView = { ...NO_MAIN_VIEW, arrangement: "side" };

it("gives main 60% of the rows and the list 28 columns", () => {
  expect(mainViewRects(area, stacked)).toMatchObject({
    main: { x: 0, y: 0, width: 100, height: 24 },
    list: { x: 0, y: 24, width: 28, height: 16 },
    other: { x: 28, y: 24, width: 72, height: 16 },
  });
});

it("gives the other pane the full width when the list is hidden", () => {
  expect(mainViewRects(area, noList)).toMatchObject({
    main: { x: 0, y: 0, width: 100, height: 24 },
    list: null,
    other: { x: 0, y: 24, width: 100, height: 16 },
  });
});

it("caps the list at a third of the width", () => {
  expect(mainViewRects({ ...area, width: 60 }, stacked).list?.width).toBe(20);
});

it("tiles a tiny area without negative sizes", () => {
  const rects = mainViewRects({ x: 0, y: 0, width: 2, height: 1 }, stacked);
  for (const rect of [rects.main, rects.other, rects.list]) {
    if (!rect) continue;
    expect(rect.width).toBeGreaterThanOrEqual(0);
    expect(rect.height).toBeGreaterThanOrEqual(0);
  }
  expect(rects.main.height + rects.other.height).toBe(1);
  expect((rects.list?.width ?? 0) + rects.other.width).toBe(2);
});

it("moves focus between the three regions", () => {
  expect(moveMainFocus("main", "down", "stacked")).toBe("other");
  expect(moveMainFocus("main", "left", "stacked")).toBe("main");
  expect(moveMainFocus("other", "up", "stacked")).toBe("main");
  expect(moveMainFocus("other", "left", "stacked")).toBe("list");
  expect(moveMainFocus("other", "right", "stacked")).toBe("other");
  expect(moveMainFocus("list", "up", "stacked")).toBe("main");
  expect(moveMainFocus("list", "right", "stacked")).toBe("other");
  expect(moveMainFocus("list", "down", "stacked")).toBe("list");
});

it("cycles main, other pane, list, skipping a hidden list", () => {
  expect(cycleMainFocus("main", true)).toBe("other");
  expect(cycleMainFocus("other", true)).toBe("list");
  expect(cycleMainFocus("list", true)).toBe("main");
  expect(cycleMainFocus("other", false)).toBe("main");
});

const agentPane = (agentId: string) => ({ kind: "agent" as const, agentId });
const terminalPane = (terminalId: string) => ({
  kind: "terminal" as const,
  terminalId,
});

it("builds main over other, focused on main", () => {
  const layout = mainViewPanes("a", agentPane("b"), null);
  expect(panes(layout)).toEqual([
    { kind: "pane", id: "main", content: agentPane("a") },
    { kind: "pane", id: "other", content: agentPane("b") },
  ]);
  expect(layout.root).toMatchObject({ kind: "split", direction: "column" });
  expect(layout.focusedId).toBe("main");
  expect(layout.zoomedId).toBeNull();
});

it("keeps focus and zoom, and the same object when nothing changed", () => {
  const first = {
    ...mainViewPanes("a", agentPane("b"), null),
    focusedId: "other",
    zoomedId: "other",
  };
  expect(mainViewPanes("a", agentPane("b"), first)).toBe(first);
  expect(mainViewPanes("a", terminalPane("sh"), first)).toMatchObject({
    focusedId: "other",
    zoomedId: "other",
  });
});

it("starts over from a layout that is not a main view", () => {
  expect(mainViewPanes("a", agentPane("b"), initialLayout()).focusedId).toBe(
    "main",
  );
});

it("leaving brings the parked splits back, and never throws away a layout that is not main view's", () => {
  const splits = initialLayout();
  const main = mainViewPanes("a", agentPane("b"), null);
  expect(leaveMainLayout(main, splits)).toBe(splits);
  // Nothing parked: main view was recorded on while the normal layout was showing.
  expect(leaveMainLayout(splits, null)).toBe(splits);
  expect(panes(leaveMainLayout(main, null))).toEqual([
    { kind: "pane", id: "0", content: EMPTY_PANE },
  ]);
});

it("says how the screen must change to match whether main view is on", () => {
  const splits = initialLayout();
  const main = mainViewPanes("a", agentPane("b"), null);
  expect(settleMainLayout(true, main)).toBe("keep");
  expect(settleMainLayout(false, splits)).toBe("keep");
  expect(settleMainLayout(true, splits)).toBe("enter");
  expect(settleMainLayout(false, main)).toBe("leave");
});

it("side by side puts main left of the other pane, with no list", () => {
  expect(mainViewRects(area, side)).toMatchObject({
    main: { x: 0, y: 0, width: 50, height: 40 },
    list: null,
    other: { x: 50, y: 0, width: 50, height: 40 },
  });
  expect(listVisible(side)).toBe(false);
  expect(listVisible(stacked)).toBe(true);
  expect(listVisible(noList)).toBe(false);
});

it("side by side, focus moves left and right between the two panes", () => {
  expect(moveMainFocus("main", "right", "side")).toBe("other");
  expect(moveMainFocus("other", "left", "side")).toBe("main");
  expect(moveMainFocus("main", "down", "side")).toBe("main");
  expect(moveMainFocus("other", "up", "side")).toBe("other");
  expect(moveMainFocus("main", "left", "side")).toBe("main");
});

it("cycles between the two arrangements", () => {
  expect(nextArrangement("stacked")).toBe("side");
  expect(nextArrangement("side")).toBe("stacked");
});

it("places a drag handle on each border between sections", () => {
  // Stacked: main's bottom border row, and the list's right border column.
  expect(mainViewRects(area, stacked).handles).toEqual({
    main: { x: 0, y: 23, width: 100, height: 1 },
    list: { x: 27, y: 24, width: 1, height: 16 },
  });
  expect(mainViewRects(area, noList).handles.list).toBeNull();
  // Side by side: main's right border column, below the tab strip.
  expect(mainViewRects(area, side).handles).toEqual({
    main: { x: 49, y: 1, width: 1, height: 39 },
    list: null,
  });
});

it("dragging main's border moves it to the pointer", () => {
  // Pointer on row 29: main's last row becomes row 29, so main is 30 rows.
  const lower = resizeMainView(stacked, area, "main", { x: 10, y: 29 });
  expect(mainViewRects(area, lower)).toMatchObject({
    main: { height: 30 },
    other: { y: 30, height: 10 },
  });
  // Side by side the pointer's column becomes main's last column.
  const wider = resizeMainView(side, area, "main", { x: 69, y: 5 });
  expect(mainViewRects(area, wider)).toMatchObject({
    main: { width: 70 },
    other: { x: 70, width: 30 },
  });
  // Each arrangement keeps its own size.
  expect(
    mainViewRects(area, { ...wider, arrangement: "stacked" }).main,
  ).toEqual({ x: 0, y: 0, width: 100, height: 24 });
});

it("dragging the list's border sets its width", () => {
  const wide = resizeMainView(stacked, area, "list", { x: 31, y: 30 });
  expect(mainViewRects(area, wide)).toMatchObject({
    list: { width: 32 },
    other: { x: 32, width: 68 },
  });
});

it("keeps every section usable however far a border is dragged", () => {
  const top = resizeMainView(stacked, area, "main", { x: 0, y: -5 });
  const bottom = resizeMainView(stacked, area, "main", { x: 0, y: 500 });
  expect(mainViewRects(area, top).main.height).toBe(6);
  expect(mainViewRects(area, bottom).other.height).toBe(6);
  const left = resizeMainView(side, area, "main", { x: -5, y: 0 });
  const right = resizeMainView(side, area, "main", { x: 500, y: 0 });
  expect(mainViewRects(area, left).main.width).toBe(20);
  expect(mainViewRects(area, right).other.width).toBe(20);
  const narrow = resizeMainView(stacked, area, "list", { x: 0, y: 30 });
  const huge = resizeMainView(stacked, area, "list", { x: 99, y: 30 });
  expect(mainViewRects(area, narrow).list?.width).toBe(12);
  // At most a third of the width, as before.
  expect(mainViewRects(area, huge).list?.width).toBe(33);
});

it("a size saved on a bigger terminal still fits a small one", () => {
  const tall = resizeMainView(stacked, area, "main", { x: 0, y: 33 });
  const small = mainViewRects({ x: 0, y: 0, width: 30, height: 8 }, tall);
  expect(small.main.height + small.other.height).toBe(8);
  expect(small.main.height).toBeGreaterThanOrEqual(0);
  expect(small.other.height).toBeGreaterThanOrEqual(0);
});
