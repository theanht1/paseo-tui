import {
  EMPTY_PANE,
  initialLayout,
  type Layout,
  type PaneContent,
  panes,
  type Rect,
  sameContent,
} from "./split-tree.js";

export const MAIN_PANE = "main";
export const OTHER_PANE = "other";

/** Main above the rest with the others list, or main beside the selected other with no list. */
export type MainArrangement = "stacked" | "side";
/** What a workspace remembers about main view; kept while it is off. */
export interface MainView {
  on: boolean;
  mainAgentId: string | null;
  /** Tab key of the selected row in the others list. */
  other: string | null;
  /** Whether the others list shows; only the stacked arrangement has room for it. */
  listShown: boolean;
  arrangement: MainArrangement;
  /** Main's share of the rows when stacked. */
  stackedShare: number;
  /** Main's share of the columns when side by side. */
  sideShare: number;
  /** Columns of the others list. */
  listWidth: number;
}
export const NO_MAIN_VIEW: MainView = {
  on: false,
  mainAgentId: null,
  other: null,
  listShown: true,
  arrangement: "stacked",
  stackedShare: 0.6,
  sideShare: 0.5,
  listWidth: 28,
};
export function sameMainView(a: MainView, b: MainView): boolean {
  return (
    a.on === b.on &&
    a.mainAgentId === b.mainAgentId &&
    a.other === b.other &&
    a.listShown === b.listShown &&
    a.arrangement === b.arrangement &&
    a.stackedShare === b.stackedShare &&
    a.sideShare === b.sideShare &&
    a.listWidth === b.listWidth
  );
}
/** Whether the others list is on screen. */
export function listVisible(
  view: Pick<MainView, "arrangement" | "listShown">,
): boolean {
  return view.arrangement === "stacked" && view.listShown;
}
export function nextArrangement(arrangement: MainArrangement): MainArrangement {
  return arrangement === "stacked" ? "side" : "stacked";
}

export interface MainViewRects {
  main: Rect;
  list: Rect | null;
  other: Rect;
  /** Where a drag resizes: main's border toward the rest, and the list's right border. */
  handles: { main: Rect; list: Rect | null };
}
/** The smallest a pane is dragged to: a tab strip, borders and a few lines. */
const MIN_PANE_ROWS = 6;
const MIN_PANE_COLUMNS = 20;
const MIN_LIST_WIDTH = 12;
/** Main's rows or columns out of `total`, leaving both panes `min`; an area too small for that is just shared. */
function mainSpan(wanted: number, total: number, min: number): number {
  if (total < 2 * min) return Math.max(0, Math.min(total, wanted));
  return Math.min(total - min, Math.max(min, wanted));
}
/** The list's columns: at most a third of the width. */
function listSpan(wanted: number, total: number): number {
  const most = Math.floor(total / 3);
  return most < MIN_LIST_WIDTH
    ? Math.max(0, Math.min(most, wanted))
    : Math.min(most, Math.max(MIN_LIST_WIDTH, wanted));
}
/**
 * Stacked: main on top; below it the others list (when shown) beside the other pane.
 * Side by side: main left of the other pane.
 */
export function mainViewRects(area: Rect, view: MainView): MainViewRects {
  if (view.arrangement === "side") {
    const mainWidth = mainSpan(
      Math.round(area.width * view.sideShare),
      area.width,
      MIN_PANE_COLUMNS,
    );
    return {
      main: { x: area.x, y: area.y, width: mainWidth, height: area.height },
      list: null,
      other: {
        x: area.x + mainWidth,
        y: area.y,
        width: area.width - mainWidth,
        height: area.height,
      },
      handles: {
        // Below the tab strip, whose last cells are the new-tab button.
        main: {
          x: area.x + Math.max(0, mainWidth - 1),
          y: area.y + 1,
          width: 1,
          height: Math.max(0, area.height - 1),
        },
        list: null,
      },
    };
  }
  const mainHeight = mainSpan(
    Math.round(area.height * view.stackedShare),
    area.height,
    MIN_PANE_ROWS,
  );
  const y = area.y + mainHeight;
  const height = area.height - mainHeight;
  const listWidth = view.listShown ? listSpan(view.listWidth, area.width) : 0;
  return {
    main: { x: area.x, y: area.y, width: area.width, height: mainHeight },
    list: view.listShown ? { x: area.x, y, width: listWidth, height } : null,
    other: {
      x: area.x + listWidth,
      y,
      width: area.width - listWidth,
      height,
    },
    handles: {
      main: {
        x: area.x,
        y: area.y + Math.max(0, mainHeight - 1),
        width: area.width,
        height: 1,
      },
      list: view.listShown
        ? { x: area.x + Math.max(0, listWidth - 1), y, width: 1, height }
        : null,
    },
  };
}
/** Moves a dragged border to the pointer (in the area's coordinates); returns `view` itself when nothing moves. */
export function resizeMainView(
  view: MainView,
  area: Rect,
  handle: "main" | "list",
  pointer: { x: number; y: number },
): MainView {
  if (area.width <= 0 || area.height <= 0) return view;
  const column = pointer.x - area.x + 1;
  if (handle === "list") {
    const listWidth = listSpan(column, area.width);
    return listWidth === view.listWidth ? view : { ...view, listWidth };
  }
  if (view.arrangement === "side") {
    const sideShare =
      mainSpan(column, area.width, MIN_PANE_COLUMNS) / area.width;
    return sideShare === view.sideShare ? view : { ...view, sideShare };
  }
  const stackedShare =
    mainSpan(pointer.y - area.y + 1, area.height, MIN_PANE_ROWS) / area.height;
  return stackedShare === view.stackedShare ? view : { ...view, stackedShare };
}

export type MainRegion = "main" | "other" | "list";
/** Directional focus. Stacked: main sits above both, the list left of the other pane. Side by side: main is left of the other pane. */
export function moveMainFocus(
  from: MainRegion,
  dir: "left" | "right" | "up" | "down",
  arrangement: MainArrangement,
): MainRegion {
  if (arrangement === "side") {
    if (from === "main") return dir === "right" ? "other" : "main";
    return dir === "left" ? "main" : "other";
  }
  if (dir === "up") return "main";
  if (from === "main") return dir === "down" ? "other" : "main";
  if (from === "other") return dir === "left" ? "list" : "other";
  return dir === "right" ? "other" : "list";
}
/** Next region in order: main, the other pane, then the list when it is on screen. */
export function cycleMainFocus(
  from: MainRegion,
  listShown: boolean,
): MainRegion {
  if (from === "main") return "other";
  return from === "other" && listShown ? "list" : "main";
}

/** Whether `layout` is the two-pane layout main view draws. */
export function isMainViewLayout(layout: Layout): boolean {
  const ids = panes(layout).map((pane) => pane.id);
  return ids.length === 2 && ids[0] === MAIN_PANE && ids[1] === OTHER_PANE;
}
/**
 * Column split of pane `main` over pane `other`; keeps `previous`'s focus and zoom,
 * and returns `previous` itself when nothing differs.
 */
export function mainViewPanes(
  mainAgentId: string | null,
  other: PaneContent,
  previous: Layout | null,
): Layout {
  const mainContent: PaneContent =
    mainAgentId !== null ? { kind: "agent", agentId: mainAgentId } : EMPTY_PANE;
  const kept = previous && isMainViewLayout(previous) ? previous : null;
  if (kept) {
    const [main, otherPane] = panes(kept);
    if (
      main &&
      otherPane &&
      sameContent(main.content, mainContent) &&
      sameContent(otherPane.content, other)
    )
      return kept;
  }
  return {
    root: {
      kind: "split",
      direction: "column",
      children: [
        { kind: "pane", id: MAIN_PANE, content: mainContent },
        { kind: "pane", id: OTHER_PANE, content: other },
      ],
    },
    focusedId: kept?.focusedId ?? MAIN_PANE,
    zoomedId: kept?.zoomedId ?? null,
    nextId: 0,
  };
}

/**
 * The layout to show when main view goes off: the parked splits. With nothing parked, a
 * layout that is not main view's own is the user's and is kept.
 */
export function leaveMainLayout(layout: Layout, parked: Layout | null): Layout {
  return parked ?? (isMainViewLayout(layout) ? initialLayout() : layout);
}
/** How the screen must change so that main view's two panes show exactly while it is on. */
export function settleMainLayout(
  on: boolean,
  layout: Layout,
): "keep" | "enter" | "leave" {
  if (on === isMainViewLayout(layout)) return "keep";
  return on ? "enter" : "leave";
}
