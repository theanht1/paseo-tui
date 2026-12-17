import { join } from "node:path";
import type { PreferenceStorage } from "../agent/thinking-preference.js";
import { type MainView, NO_MAIN_VIEW, sameMainView } from "./main-view.js";
import {
  assign,
  EMPTY_PANE,
  type Layout,
  type LayoutNode,
  type PaneContent,
  panes,
  sameContent,
} from "./split-tree.js";

/** Split trees, pane contents, zoom, the selected tab and main view, per workspace, and the open workspace, across restarts. */
export interface LayoutMemory {
  /** The workspace that was open last, to reopen at startup. */
  openWorkspace(): string | null;
  /** Remembers the open workspace; the write is debounced. */
  recordOpen(workspaceId: string): void;
  /** The last selected tab key of each remembered workspace. */
  tabs(): ReadonlyMap<string, string>;
  /** The remembered main view of each workspace that has one. */
  mainViews(): ReadonlyMap<string, MainView>;
  /** Remembers a workspace's split layout, tab and main view; the write is debounced. */
  record(
    workspaceId: string,
    layout: Layout,
    tab: string | null,
    main: MainView,
  ): void;
  /** The workspace's remembered layout without vanished agents or terminals, showing `tabContent`. */
  restore(
    workspaceId: string,
    context: {
      agentIds: ReadonlySet<string>;
      terminalIds?: ReadonlySet<string>;
      tabContent: PaneContent | null;
    },
  ): Layout | null;
  /** Writes any pending change now. */
  flush(): Promise<void>;
}
interface Saved {
  layout: Layout;
  tab: string | null;
  main: MainView;
}
export type Schedule = (run: () => void, ms: number) => () => void;
export interface LayoutMemoryOptions {
  schedule: Schedule;
  delayMs?: number;
  /** Most recently used workspaces kept in the file. */
  limit?: number;
}

export function layoutsPath(env: NodeJS.ProcessEnv, home: string): string {
  return join(
    env.XDG_STATE_HOME || join(home, ".local", "state"),
    "paseo-tui",
    "layouts.json",
  );
}

export const timerSchedule: Schedule = (run, ms) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parseContent(value: unknown): PaneContent | null {
  if (!isRecord(value)) return null;
  if (value.kind === "empty") return EMPTY_PANE;
  if (value.kind === "agent" && typeof value.agentId === "string")
    return { kind: "agent", agentId: value.agentId };
  if (value.kind === "terminal" && typeof value.terminalId === "string")
    return { kind: "terminal", terminalId: value.terminalId };
  return null;
}
function parseNode(value: unknown): LayoutNode | null {
  if (!isRecord(value)) return null;
  if (value.kind === "pane" && typeof value.id === "string") {
    const content = parseContent(value.content);
    if (content) return { kind: "pane", id: value.id, content };
    // Older state files stored only `{ kind: "pane", id, agentId }`.
    if (value.agentId === null || typeof value.agentId === "string")
      return {
        kind: "pane",
        id: value.id,
        content:
          value.agentId === null
            ? EMPTY_PANE
            : { kind: "agent", agentId: value.agentId },
      };
    return null;
  }
  if (
    value.kind === "split" &&
    (value.direction === "row" || value.direction === "column") &&
    Array.isArray(value.children) &&
    value.children.length > 0
  ) {
    const children = value.children.map(parseNode);
    return children.every((child) => child !== null)
      ? { kind: "split", direction: value.direction, children }
      : null;
  }
  return null;
}
/** A saved main view; anything else (older files have none) reads as off. */
function parseMain(value: unknown): MainView {
  if (
    !isRecord(value) ||
    typeof value.on !== "boolean" ||
    !(value.mainAgentId === null || typeof value.mainAgentId === "string") ||
    !(value.other === null || typeof value.other === "string") ||
    typeof value.listShown !== "boolean"
  )
    return NO_MAIN_VIEW;
  // Arrangement and sizes came later: a missing or unusable one reads as its default.
  const share = (saved: unknown, fallback: number) =>
    typeof saved === "number" && saved > 0 && saved < 1 ? saved : fallback;
  return {
    on: value.on,
    mainAgentId: value.mainAgentId,
    other: value.other,
    listShown: value.listShown,
    arrangement:
      value.arrangement === "side" || value.arrangement === "stacked"
        ? value.arrangement
        : NO_MAIN_VIEW.arrangement,
    stackedShare: share(value.stackedShare, NO_MAIN_VIEW.stackedShare),
    sideShare: share(value.sideShare, NO_MAIN_VIEW.sideShare),
    listWidth:
      typeof value.listWidth === "number" &&
      Number.isInteger(value.listWidth) &&
      value.listWidth > 0
        ? value.listWidth
        : NO_MAIN_VIEW.listWidth,
  };
}
function parseSaved(value: unknown): Saved | null {
  if (!isRecord(value) || !isRecord(value.layout)) return null;
  const { layout, tab } = value;
  const root = parseNode(layout.root);
  if (
    !root ||
    typeof layout.focusedId !== "string" ||
    !(layout.zoomedId === null || typeof layout.zoomedId === "string") ||
    typeof layout.nextId !== "number" ||
    !Number.isInteger(layout.nextId) ||
    !(tab === null || typeof tab === "string")
  )
    return null;
  const ids = leafIds(root);
  if (new Set(ids).size !== ids.length) return null;
  const numeric = ids.map(Number).filter(Number.isInteger);
  return {
    layout: fix({
      root,
      focusedId: layout.focusedId,
      zoomedId: layout.zoomedId,
      nextId: Math.max(layout.nextId, ...numeric.map((n) => n + 1)),
    }),
    tab,
    main: parseMain(value.main),
  };
}
function parseFile(text: string | null): {
  saved: Map<string, Saved>;
  open: string | null;
} {
  const saved = new Map<string, Saved>();
  const none = { saved, open: null };
  if (text === null) return none;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return none;
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.workspaces))
    return none;
  for (const [id, entry] of Object.entries(parsed.workspaces)) {
    const value = parseSaved(entry);
    if (value) saved.set(id, value);
  }
  // Files written before the open workspace was kept have none.
  return { saved, open: typeof parsed.open === "string" ? parsed.open : null };
}

function leafIds(node: LayoutNode): string[] {
  return node.kind === "pane" ? [node.id] : node.children.flatMap(leafIds);
}
/** Keeps focus and zoom on existing panes. */
function fix(layout: Layout): Layout {
  const ids = leafIds(layout.root);
  return {
    ...layout,
    focusedId: ids.includes(layout.focusedId)
      ? layout.focusedId
      : (ids[0] ?? layout.focusedId),
    zoomedId:
      layout.zoomedId && ids.includes(layout.zoomedId) ? layout.zoomedId : null,
  };
}

/** Removes panes showing agents or terminals outside the live sets, collapsing single-child splits. */
export function pruneLayout(
  layout: Layout,
  agentIds: ReadonlySet<string>,
  terminalIds: ReadonlySet<string> = new Set(),
): Layout {
  function visit(node: LayoutNode): LayoutNode | null {
    if (node.kind === "pane") {
      switch (node.content.kind) {
        case "empty":
          return node;
        case "agent":
          return agentIds.has(node.content.agentId) ? node : null;
        case "terminal":
          return terminalIds.has(node.content.terminalId) ? node : null;
      }
    }
    const children = node.children.map(visit).filter((child) => child !== null);
    if (children.length === 0) return null;
    if (children.length === 1) return children[0] ?? null;
    return { ...node, children };
  }
  const root = visit(layout.root);
  if (root) return fix({ ...layout, root });
  const id = String(layout.nextId);
  return {
    root: { kind: "pane", id, content: EMPTY_PANE },
    focusedId: id,
    zoomedId: null,
    nextId: layout.nextId + 1,
  };
}

export async function loadLayoutMemory(
  storage: PreferenceStorage,
  { schedule, delayMs = 500, limit = 100 }: LayoutMemoryOptions,
): Promise<LayoutMemory> {
  const file = parseFile(await storage.read());
  const { saved } = file;
  let open = file.open;
  let cancel: (() => void) | null = null;
  let pending = Promise.resolve();
  function write() {
    cancel = null;
    const contents = `${JSON.stringify({
      version: 1,
      workspaces: Object.fromEntries(saved),
      open,
    })}\n`;
    pending = pending.catch(() => {}).then(() => storage.write(contents));
    void pending.catch(() => {});
  }
  return {
    openWorkspace: () => open,
    recordOpen(workspaceId) {
      if (workspaceId === open) return;
      open = workspaceId;
      if (!cancel) cancel = schedule(write, delayMs);
    },
    tabs: () =>
      new Map(
        [...saved].flatMap(([id, { tab }]): [string, string][] =>
          tab === null ? [] : [[id, tab]],
        ),
      ),
    mainViews: () =>
      new Map(
        [...saved].flatMap(([id, { main }]): [string, MainView][] =>
          sameMainView(main, NO_MAIN_VIEW) ? [] : [[id, main]],
        ),
      ),
    record(workspaceId, layout, tab, main) {
      const next = { layout, tab, main };
      const previous = saved.get(workspaceId);
      if (previous && JSON.stringify(previous) === JSON.stringify(next)) return;
      saved.delete(workspaceId);
      saved.set(workspaceId, next);
      for (const id of [...saved.keys()].slice(0, -limit)) saved.delete(id);
      if (!cancel) cancel = schedule(write, delayMs);
    },
    restore(workspaceId, { agentIds, terminalIds = new Set(), tabContent }) {
      const entry = saved.get(workspaceId);
      if (!entry) return null;
      const layout = pruneLayout(entry.layout, agentIds, terminalIds);
      if (tabContent === null || tabContent.kind === "empty") return layout;
      const showing = panes(layout).find((pane) =>
        sameContent(pane.content, tabContent),
      );
      if (!showing) return assign(layout, tabContent);
      return showing.id === layout.focusedId
        ? layout
        : { ...layout, focusedId: showing.id, zoomedId: null };
    },
    async flush() {
      if (cancel) {
        cancel();
        write();
      }
      await pending;
    },
  };
}
