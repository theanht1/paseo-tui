import { useContext } from "react";
import { Spinner } from "../agent/WorkingIndicator.js";
import { foregroundProp, ThemeContext } from "../render/theme.js";
import type { BackgroundWorkPillView } from "./background-work.js";

/** Composer track pill for running background tasks; click or `b` opens the list. */
export function BackgroundWorkPill({
  view,
  onOpen,
}: {
  view: BackgroundWorkPillView;
  onOpen(): void;
}) {
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeContext required");
  const { theme } = context;
  return (
    <box
      id="background-work-pill"
      height={1}
      flexShrink={0}
      flexDirection="row"
      onMouseDown={(event) => {
        if (event.button === 0) onOpen();
      }}
    >
      <text wrapMode="none" fg={foregroundProp(theme.accent)}>
        {view.active ? <Spinner color={theme.status.running} /> : "○"}{" "}
        {view.text}
        <span fg={foregroundProp(theme.faint)}> (b)</span>
      </text>
    </box>
  );
}
