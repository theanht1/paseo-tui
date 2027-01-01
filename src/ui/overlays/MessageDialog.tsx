import { useKeyboard } from "@opentui/react";
import { useContext } from "react";
import { foregroundProp, ThemeContext } from "../render/theme.js";
import { DialogFrame } from "./ConfirmDialog.js";

const CLOSE_KEYS = new Set(["escape", "return", "q"]);
/** Something to read, such as a path, that the one-line status bar would cut. */
export function MessageDialog({
  title,
  lines,
  onClose,
}: {
  title: string;
  lines: readonly string[];
  onClose(): void;
}) {
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeContext required");
  const { theme } = context;
  useKeyboard((event) => {
    event.preventDefault();
    event.stopPropagation();
    if (CLOSE_KEYS.has(event.name)) onClose();
  });
  return (
    <DialogFrame id="message-dialog" title={title}>
      <box flexDirection="column" flexShrink={1} overflow="hidden">
        {lines.map((line) => (
          <text key={line} fg={foregroundProp(theme.fg)}>
            {line}
          </text>
        ))}
      </box>
      <text
        id="message-close"
        flexShrink={0}
        fg={foregroundProp(theme.accent)}
        onMouseDown={(event) => {
          event.stopPropagation();
          if (event.button === 0) onClose();
        }}
      >
        Close [Enter / Esc]
      </text>
    </DialogFrame>
  );
}
