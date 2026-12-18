import { useContext } from "react";
import { foregroundProp, ThemeContext } from "../render/theme.js";
import type { HeartbeatsPillView } from "./heartbeats.js";

/** Composer track pill for an agent's heartbeats; click or `h` opens the list. */
export function HeartbeatsPill({
  view,
  onOpen,
}: {
  view: HeartbeatsPillView;
  onOpen(): void;
}) {
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeContext required");
  const { theme } = context;
  return (
    <box
      id="heartbeats-pill"
      height={1}
      flexShrink={0}
      flexDirection="row"
      onMouseDown={(event) => {
        if (event.button === 0) onOpen();
      }}
    >
      <text
        wrapMode="none"
        fg={foregroundProp(view.paused ? theme.muted : theme.accent)}
      >
        {view.paused ? "♡" : "♥"} {view.text}
        <span fg={foregroundProp(theme.faint)}> (h)</span>
      </text>
    </box>
  );
}
