import type { ScrollBoxRenderable } from "@opentui/core";
import { useContext, useEffect, useRef } from "react";
import type { Indicator } from "../agent/attention.js";
import { StatusGlyph } from "../agent/WorkingIndicator.js";
import type { Rect } from "../layout/split-tree.js";
import {
  backgroundProp,
  foregroundProp,
  scrollbarOptions,
  ThemeContext,
} from "../render/theme.js";
import { fitToWidth, tabKindIcon } from "./tab-layout.js";
import { tabName, type WorkspaceTab } from "./workspaces.js";

/** Columns a row spends on its marker, status glyph, kind icon and spacing. */
const ROW_CHROME = 5;
export interface OthersListProps {
  rect: Rect;
  /** Every tab of the workspace except the main agent's. */
  tabs: readonly WorkspaceTab[];
  /** Keyed by tab key, as for the tab strip. */
  indicators: ReadonlyMap<string, Indicator>;
  selected: string | null;
  focused: boolean;
  onSelect(tab: WorkspaceTab): void;
  onContext(tab: WorkspaceTab, x: number, y: number): void;
}
/** Main view's list of the workspace's other tabs; the selected one shows in the other pane. */
export function OthersList({
  rect,
  tabs,
  indicators,
  selected,
  focused,
  onSelect,
  onContext,
}: OthersListProps) {
  const scroll = useRef<ScrollBoxRenderable>(null);
  useEffect(() => {
    if (selected) scroll.current?.scrollChildIntoView(`other:${selected}`);
  }, [selected]);
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeContext required");
  const { theme } = context;
  const nameWidth = Math.max(0, rect.width - 2 - ROW_CHROME);
  return (
    <box
      id="others-list"
      title="Others"
      position="absolute"
      left={rect.x}
      top={rect.y}
      width={rect.width}
      height={rect.height}
      border
      borderColor={foregroundProp(focused ? theme.accent : theme.faint)}
    >
      <scrollbox
        ref={scroll}
        flexGrow={1}
        scrollX={false}
        scrollbarOptions={scrollbarOptions(theme)}
      >
        {tabs.map((tab) => {
          const active = tab.key === selected;
          return (
            <box
              key={tab.key}
              id={`other:${tab.key}`}
              height={1}
              flexShrink={0}
              backgroundColor={
                active ? backgroundProp(theme.selectionBg) : undefined
              }
              onMouseDown={(event) => {
                event.stopPropagation();
                if (event.button === 2) onContext(tab, event.x, event.y);
                else if (event.button === 0) onSelect(tab);
              }}
            >
              <text
                attributes={active ? 1 : 0}
                wrapMode="none"
                fg={foregroundProp(active ? theme.fg : theme.muted)}
              >
                <span fg={foregroundProp(theme.accent)}>
                  {active ? "▎" : " "}
                </span>
                <StatusGlyph
                  indicator={indicators.get(tab.key) ?? { kind: "none" }}
                  idle=" "
                />
                {` ${tabKindIcon(tab.kind)} ${fitToWidth(tabName(tab), nameWidth)}`}
              </text>
            </box>
          );
        })}
      </scrollbox>
    </box>
  );
}
