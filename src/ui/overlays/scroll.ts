import type { ScrollBoxRenderable } from "@opentui/core";

/** A scroll an overlay's keys ask for: by a line, half a page, a page, or to an edge. */
export type ShortcutScroll = {
  scroll: "line" | "half" | "page" | "edge";
  dir: 1 | -1;
};

export function applyScroll(
  box: ScrollBoxRenderable,
  scroll: ShortcutScroll,
): void {
  if (scroll.scroll === "edge") {
    box.scrollTo(scroll.dir > 0 ? Number.POSITIVE_INFINITY : 0);
    return;
  }
  const step =
    scroll.scroll === "line"
      ? 1
      : scroll.scroll === "half"
        ? Math.max(1, Math.floor(box.height / 2))
        : Math.max(1, box.height - 1);
  box.scrollBy(scroll.dir * step);
}
