import { useContext } from "react";
import { foregroundProp, ThemeContext } from "../render/theme.js";
import { useStore } from "../use-store.js";
import { type AgentAttachments, attachmentRow } from "./prompt-attachments.js";

/** What the unsent prompt carries, on one line above it. */
export function AttachmentRow({
  attachments,
  width,
}: {
  attachments: AgentAttachments;
  width: number;
}) {
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeContext required");
  const row = attachmentRow(useStore(attachments), width);
  return row ? (
    <text
      id="prompt-attachments"
      height={1}
      flexShrink={0}
      wrapMode="none"
      truncate
      fg={foregroundProp(context.theme.accent)}
    >
      {row}
    </text>
  ) : null;
}
