import { useTerminalDimensions } from "@opentui/react";
import { useContext } from "react";
import { useKeyOwner } from "../input/key-router.js";
import { listWindow, useListCursor } from "../input/list-keys.js";
import {
  backgroundProp,
  foregroundProp,
  ThemeContext,
} from "../render/theme.js";
import {
  type HeartbeatPopupRow,
  type HostScheduleEntry,
  heartbeatRows,
} from "./heartbeats.js";

function rowHeight(row: HeartbeatPopupRow): number {
  return row.kind === "manage" ? 1 : 2;
}

export function HeartbeatsPopup({
  entries,
  pending,
  onRunNow,
  onTogglePause,
  onManage,
  onClose,
}: {
  entries: readonly HostScheduleEntry[];
  pending: ReadonlySet<string>;
  onRunNow(entry: HostScheduleEntry): void;
  onTogglePause(entry: HostScheduleEntry, paused: boolean): void;
  onManage(): void;
  onClose(): void;
}) {
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeContext required");
  const { theme } = context;
  const { width, height } = useTerminalDimensions();
  const rows = heartbeatRows(entries);
  const totalLines = Math.max(
    1,
    rows.reduce((sum, row) => sum + rowHeight(row), 0),
  );
  const boxHeight = Math.min(height, totalLines + 2);
  const visible = Math.max(1, Math.floor((boxHeight - 2) / 2));
  const list = useListCursor(rows.length, visible);
  const cursor = list.cursor;

  useKeyOwner(true, (stroke) => {
    if (list.key(stroke)) return true;
    const row = rows[list.current()];
    if (stroke.name === "return") {
      if (!row) return true;
      if (row.kind === "manage") onManage();
      else onRunNow(row.entry);
    } else if (stroke.name === "r") {
      if (row?.kind === "heartbeat") onRunNow(row.entry);
    } else if (stroke.name === "p" || stroke.name === "space") {
      if (row?.kind === "heartbeat") onTogglePause(row.entry, row.paused);
    } else if (stroke.name === "m") {
      onManage();
    } else if (
      stroke.name === "escape" ||
      stroke.name === "q" ||
      (stroke.ctrl && stroke.name === "c")
    ) {
      onClose();
    } else {
      return false;
    }
    return true;
  });

  const boxWidth = Math.min(76, Math.max(30, width - 4));
  const start = listWindow(cursor, rows.length, Math.max(1, boxHeight - 2));
  return (
    <box
      position="absolute"
      left={0}
      top={0}
      width={width}
      height={height}
      zIndex={20}
      onMouseDown={onClose}
    >
      <box
        id="heartbeats-popup"
        position="absolute"
        left={Math.floor((width - boxWidth) / 2)}
        top={Math.max(0, Math.floor((height - boxHeight) / 2))}
        width={boxWidth}
        height={boxHeight}
        border
        title="Heartbeats · j/k Enter Run p Pause/Resume m Manage Esc"
        borderColor={foregroundProp(theme.borderFocused)}
        backgroundColor={backgroundProp(theme.codeBg)}
        flexDirection="column"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {rows.slice(start).map((row, offset) => {
          const index = start + offset;
          const selected = index === cursor;
          const bg = selected ? theme.selectionBg : theme.codeBg;
          if (row.kind === "manage") {
            return (
              <box
                key={row.key}
                id={`heartbeat-row:${index}`}
                height={1}
                backgroundColor={backgroundProp(bg)}
                onMouseDown={(event) => {
                  event.stopPropagation();
                  onManage();
                }}
              >
                <text wrapMode="none" fg={foregroundProp(theme.accent)}>
                  {selected ? "› " : "  "}
                  {row.label}
                </text>
              </box>
            );
          }
          const busy = pending.has(row.key);
          const toggleLabel = row.paused ? "Resume" : "Pause";
          return (
            <box
              key={row.key}
              id={`heartbeat-row:${index}`}
              height={2}
              flexDirection="column"
              backgroundColor={backgroundProp(bg)}
            >
              <box height={1} flexDirection="row">
                <text
                  flexGrow={1}
                  minWidth={0}
                  wrapMode="none"
                  fg={foregroundProp(theme.fg)}
                >
                  {selected ? "› " : "  "}
                  {row.title}
                </text>
                <text
                  flexShrink={0}
                  fg={foregroundProp(busy ? theme.muted : theme.accent)}
                  onMouseDown={(event) => {
                    event.stopPropagation();
                    if (!busy) onRunNow(row.entry);
                  }}
                >
                  {" [Run now]"}
                </text>
                <text
                  flexShrink={0}
                  fg={foregroundProp(busy ? theme.muted : theme.accent)}
                  onMouseDown={(event) => {
                    event.stopPropagation();
                    if (!busy) onTogglePause(row.entry, row.paused);
                  }}
                >
                  {` [${toggleLabel}] `}
                </text>
              </box>
              <text height={1} wrapMode="none" fg={foregroundProp(theme.muted)}>
                {`  ${row.facts}`}
              </text>
            </box>
          );
        })}
      </box>
    </box>
  );
}
