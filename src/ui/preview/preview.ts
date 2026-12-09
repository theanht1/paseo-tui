import { posix } from "node:path";
import type { AgentFilesPort } from "../../connection/ports.js";
import { createEmitter } from "../../state/emitter.js";
import type { PreviewView } from "../file-links/file-open.js";
import type { FileLink } from "../file-links/links.js";
import type { Stroke } from "../input/keymap.js";
import type { ShortcutScroll } from "../overlays/scroll.js";
import type { ExternalStore } from "../use-store.js";

/** A file shown in the preview overlay, read from the host of the agent that mentioned it. */
export interface PreviewTarget {
  agentId: string;
  link: Pick<FileLink, "path" | "line" | "col">;
  view: PreviewView;
}
export type PreviewState =
  | { status: "loading" }
  | { status: "markdown"; text: string }
  | { status: "image"; bytes: Uint8Array }
  | { status: "failed"; message: string };
export const PREVIEW_MAX_BYTES: Record<PreviewView, number> = {
  markdown: 2 * 1024 * 1024,
  image: 32 * 1024 * 1024,
};
const TOO_LARGE = "File is too large to display";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Loads the target once; `close` makes a late result a no-op. */
export function createPreview(
  files: AgentFilesPort,
  target: PreviewTarget,
): ExternalStore<PreviewState> & {
  load(): Promise<void>;
  /** The image's bytes did not decode: the overlay says so and points to opening it outside. */
  drawFailed(error: unknown): void;
  close(): void;
} {
  const emitter = createEmitter();
  const name = posix.basename(target.link.path);
  let state: PreviewState = { status: "loading" };
  let closed = false;
  function set(next: PreviewState) {
    if (closed) return;
    state = next;
    emitter.notify();
  }
  async function read(): Promise<PreviewState> {
    const { view } = target;
    try {
      const { bytes } = await files.read(target.agentId, target.link.path, {
        maxBytes: PREVIEW_MAX_BYTES[view],
      });
      return view === "markdown"
        ? { status: "markdown", text: new TextDecoder().decode(bytes) }
        : { status: "image", bytes };
    } catch (error) {
      const text = message(error);
      return {
        status: "failed",
        message:
          text === TOO_LARGE
            ? `${name} is larger than ${PREVIEW_MAX_BYTES[view] / 1024 / 1024} MB`
            : text,
      };
    }
  }
  return {
    subscribe: emitter.subscribe,
    getSnapshot: () => state,
    async load() {
      set(await read());
    },
    drawFailed(error) {
      set({
        status: "failed",
        message: `Cannot draw ${name}: ${message(error)}. Press o to open it outside.`,
      });
    },
    close() {
      closed = true;
      emitter.clear();
    },
  };
}

/** `handled`: the key was the overlay's but needs no action (the first `g` of `g g`). */
export type PreviewKey =
  | "close"
  | "edit"
  | "open"
  | "handled"
  | ShortcutScroll
  | "pass";
const CTRL_SCROLL = new Map<string, ShortcutScroll>([
  ["d", { scroll: "half", dir: 1 }],
  ["u", { scroll: "half", dir: -1 }],
  ["f", { scroll: "page", dir: 1 }],
  ["b", { scroll: "page", dir: -1 }],
  ["n", { scroll: "line", dir: 1 }],
  ["p", { scroll: "line", dir: -1 }],
  ["e", { scroll: "line", dir: 1 }],
  ["y", { scroll: "line", dir: -1 }],
]);
const NAMED_SCROLL = new Map<string, ShortcutScroll>([
  ["down", { scroll: "line", dir: 1 }],
  ["up", { scroll: "line", dir: -1 }],
  ["pagedown", { scroll: "page", dir: 1 }],
  ["pageup", { scroll: "page", dir: -1 }],
  ["space", { scroll: "page", dir: 1 }],
  ["home", { scroll: "edge", dir: -1 }],
  ["end", { scroll: "edge", dir: 1 }],
]);

/** The overlay's keys, the help popup's list keys plus close, edit and open outside. */
export function createPreviewKeys(view: PreviewView): {
  key(stroke: Stroke): PreviewKey;
} {
  let pendingG = false;
  function key(stroke: Stroke): PreviewKey {
    const g = pendingG;
    pendingG = false;
    if (stroke.ctrl) return CTRL_SCROLL.get(stroke.name) ?? "pass";
    if (stroke.meta || stroke.super) return "pass";
    if (stroke.name === "escape") return "close";
    const named = NAMED_SCROLL.get(stroke.name);
    if (named) return named;
    switch (stroke.sequence) {
      case "q":
        return "close";
      case "e":
        return view === "markdown" ? "edit" : "pass";
      case "o":
        return "open";
      case "j":
        return { scroll: "line", dir: 1 };
      case "k":
        return { scroll: "line", dir: -1 };
      case "G":
        return { scroll: "edge", dir: 1 };
      case "g":
        if (g) return { scroll: "edge", dir: -1 };
        pendingG = true;
        return "handled";
    }
    return "pass";
  }
  return { key };
}
