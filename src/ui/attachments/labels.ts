import { getForgeDefinitionOrNeutral } from "@getpaseo/protocol/forge-manifest";
import type {
  AgentAttachment,
  ForgeSearchItem,
} from "../../connection/ports.js";

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = bytes / 1024;
  return kilobytes < 1023.5
    ? `${Math.round(kilobytes)} KB`
    : `${(kilobytes / 1024).toFixed(1)} MB`;
}
/** `#12 Title` (`!12` for a GitLab merge request). */
export function forgeTitle(
  item: Pick<ForgeSearchItem, "kind" | "forge" | "number" | "title">,
): string {
  const forge = getForgeDefinitionOrNeutral(item.forge ?? "github");
  const prefix =
    item.kind === "change_request"
      ? forge.changeRequestNumberPrefix
      : forge.issueNumberPrefix;
  return `${prefix}${item.number} ${item.title.replace(/\s+/g, " ")}`;
}
/** What an attachment is called; `size` only when it is known. */
export function describeAttachment(attachment: AgentAttachment): {
  name: string;
  size: number | null;
} {
  const named = (name: string) => ({ name, size: null });
  switch (attachment.type) {
    case "uploaded_file":
      return {
        name: `${attachment.role === "image" ? "image" : "file"} ${attachment.fileName}`,
        size: attachment.size,
      };
    case "forge_change_request":
    case "github_pr":
      return named(
        forgeTitle({
          kind: "change_request",
          number: attachment.number,
          title: attachment.title,
          ...("forge" in attachment ? { forge: attachment.forge } : {}),
        }),
      );
    case "forge_issue":
    case "github_issue":
      return named(
        forgeTitle({
          kind: "issue",
          number: attachment.number,
          title: attachment.title,
          ...("forge" in attachment ? { forge: attachment.forge } : {}),
        }),
      );
    case "review":
      return named("review");
    case "text":
      return named(
        attachment.externalResource?.title ?? attachment.title ?? "text",
      );
  }
}
