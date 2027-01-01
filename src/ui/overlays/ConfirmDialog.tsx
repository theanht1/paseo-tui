import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { type ReactNode, useContext } from "react";
import {
  backgroundProp,
  foregroundProp,
  ThemeContext,
} from "../render/theme.js";

/** A centered popup as tall as its text, over the whole window. */
export function DialogFrame({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  const { width, height } = useTerminalDimensions();
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeContext required");
  const { theme } = context;
  return (
    <box
      position="absolute"
      left={0}
      top={0}
      width={width}
      height={height}
      zIndex={30}
      alignItems="center"
      justifyContent="center"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <box
        id={id}
        width={Math.max(1, Math.min(64, width - 2))}
        minHeight={Math.max(1, Math.min(8, height - 2))}
        maxHeight={Math.max(1, height - 2)}
        border
        borderColor={foregroundProp(theme.accent)}
        backgroundColor={backgroundProp(theme.codeBg)}
        paddingX={1}
        flexDirection="column"
        gap={1}
      >
        <text fg={foregroundProp(theme.fg)} attributes={1} flexShrink={0}>
          {title}
        </text>
        {children}
      </box>
    </box>
  );
}
export function ConfirmDialog({
  id,
  title,
  message,
  details = [],
  onConfirm,
  onCancel,
}: {
  id: string;
  title: string;
  message?: string;
  /** What confirming loses, one line each. */
  details?: readonly string[];
  onConfirm(): void;
  onCancel(): void;
}) {
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeContext required");
  const { theme } = context;
  useKeyboard((event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.sequence === "y") onConfirm();
    else if (event.sequence === "n" || event.name === "escape") onCancel();
  });
  return (
    <DialogFrame id={`${id}-confirmation`} title={title}>
      {message ? <text fg={foregroundProp(theme.fg)}>{message}</text> : null}
      {details.length ? (
        <box flexDirection="column" flexShrink={1} overflow="hidden">
          {details.map((line) => (
            <text key={line} fg={foregroundProp(theme.error)}>
              {line}
            </text>
          ))}
        </box>
      ) : null}
      <box flexDirection="row" gap={3} flexShrink={0}>
        <text
          id={`${id}-confirm`}
          fg={foregroundProp(theme.error)}
          onMouseDown={(event) => {
            event.stopPropagation();
            if (event.button === 0) onConfirm();
          }}
        >
          Confirm [y]
        </text>
        <text
          id={`${id}-cancel`}
          fg={foregroundProp(theme.accent)}
          onMouseDown={(event) => {
            event.stopPropagation();
            if (event.button === 0) onCancel();
          }}
        >
          Cancel [n / Esc]
        </text>
      </box>
    </DialogFrame>
  );
}
