import { useTerminalDimensions } from "@opentui/react";
import { useContext, useEffect, useState } from "react";
import type { AgentBackgroundWorkItem } from "../../connection/ports.js";
import type { AgentBackgroundWorkState } from "../../state/background-work.js";
import { useKeyOwner } from "../input/key-router.js";
import { listWindow, useListCursor } from "../input/list-keys.js";
import {
  backgroundProp,
  foregroundProp,
  ThemeContext,
} from "../render/theme.js";
import {
  type BackgroundWorkPopupRow,
  backgroundWorkRows,
  formatBackgroundElapsed,
} from "./background-work.js";

function rowHeight(row: BackgroundWorkPopupRow): number {
  if (row.kind !== "item") return 1;
  return 2 + (row.stopStatus === "error" ? 1 : 0);
}

export function BackgroundWorkPopup({
  state,
  onStop,
  onDismiss,
  onRetry,
  onClose,
}: {
  state: AgentBackgroundWorkState | undefined;
  onStop(item: AgentBackgroundWorkItem): void;
  onDismiss(stopToken: string): void;
  onRetry(): void;
  onClose(): void;
}) {
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeContext required");
  const { theme } = context;
  const { width, height } = useTerminalDimensions();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const rows = backgroundWorkRows(state);
  const totalLines = Math.max(
    1,
    rows.reduce((sum, row) => sum + rowHeight(row), 0),
  );
  const boxHeight = Math.min(height, totalLines + 2);
  const visible = Math.max(1, Math.floor((boxHeight - 2) / 2));
  const list = useListCursor(rows.length, visible);
  const cursor = list.cursor;

  function trigger(row: BackgroundWorkPopupRow | undefined) {
    if (!row) return;
    if (row.kind === "retry") {
      onRetry();
      return;
    }
    if (row.kind !== "item") return;
    if (row.canStop && row.stopStatus !== "pending") {
      onStop(row.item);
    } else if (!row.live && row.stopStatus === "error" && row.item.stopToken) {
      onDismiss(row.item.stopToken);
    }
  }

  useKeyOwner(true, (stroke) => {
    if (list.key(stroke)) return true;
    if (stroke.name === "return" || stroke.name === "x") {
      trigger(rows[list.current()]);
    } else if (stroke.name === "r" && state?.status === "error") {
      onRetry();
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

  const boxWidth = Math.min(76, Math.max(28, width - 4));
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
        id="background-work-popup"
        position="absolute"
        left={Math.floor((width - boxWidth) / 2)}
        top={Math.max(0, Math.floor((height - boxHeight) / 2))}
        width={boxWidth}
        height={boxHeight}
        border
        title="Background work · j/k Enter/x Stop r Retry Esc"
        borderColor={foregroundProp(theme.borderFocused)}
        backgroundColor={backgroundProp(theme.codeBg)}
        flexDirection="column"
        onMouseDown={(event) => event.stopPropagation()}
      >
        {rows.length === 0 ? (
          <text height={1} fg={foregroundProp(theme.muted)}>
            {"  No running background tasks"}
          </text>
        ) : (
          rows.slice(start).map((row, offset) => {
            const index = start + offset;
            const selected = index === cursor;
            const bg = selected ? theme.selectionBg : theme.codeBg;
            if (row.kind === "status" || row.kind === "error") {
              return (
                <box
                  key={row.key}
                  id={`background-work-row:${index}`}
                  height={1}
                  backgroundColor={backgroundProp(bg)}
                >
                  <text
                    wrapMode="none"
                    fg={foregroundProp(
                      row.kind === "error" ? theme.error : theme.muted,
                    )}
                  >
                    {selected ? "› " : "  "}
                    {row.text}
                  </text>
                </box>
              );
            }
            if (row.kind === "retry") {
              return (
                <box
                  key={row.key}
                  id={`background-work-row:${index}`}
                  height={1}
                  backgroundColor={backgroundProp(bg)}
                  onMouseDown={(event) => {
                    event.stopPropagation();
                    onRetry();
                  }}
                >
                  <text wrapMode="none" fg={foregroundProp(theme.accent)}>
                    {selected ? "› " : "  "}
                    {row.label}
                  </text>
                </box>
              );
            }
            const statusText = row.live
              ? formatBackgroundElapsed(row.item.startedAt, now)
              : row.stopStatus === "pending"
                ? "Stopping…"
                : "No longer running";
            const actionLabel = row.canStop
              ? row.stopStatus === "pending"
                ? "Stopping…"
                : "Stop"
              : !row.live && row.stopStatus === "error"
                ? "Dismiss"
                : null;
            return (
              <box
                key={row.key}
                id={`background-work-row:${index}`}
                height={rowHeight(row)}
                flexDirection="column"
                backgroundColor={backgroundProp(bg)}
                onMouseDown={(event) => {
                  event.stopPropagation();
                  trigger(row);
                }}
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
                    {row.command ? (
                      <span
                        fg={foregroundProp(theme.muted)}
                      >{`  ${row.command}`}</span>
                    ) : null}
                  </text>
                  {actionLabel ? (
                    <text
                      flexShrink={0}
                      fg={foregroundProp(
                        row.stopStatus === "pending"
                          ? theme.muted
                          : theme.accent,
                      )}
                    >
                      {` [${actionLabel}] `}
                    </text>
                  ) : null}
                </box>
                <text
                  height={1}
                  wrapMode="none"
                  fg={foregroundProp(theme.muted)}
                >
                  {`  ${row.kindLabel} · ${statusText}`}
                </text>
                {row.stopStatus === "error" ? (
                  <text
                    height={1}
                    wrapMode="none"
                    fg={foregroundProp(theme.error)}
                  >
                    {"  Could not confirm stop."}
                  </text>
                ) : null}
              </box>
            );
          })
        )}
      </box>
    </box>
  );
}
