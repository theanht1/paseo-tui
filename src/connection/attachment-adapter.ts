import type { createHostClient } from "@getpaseo/client/node";
import { ForgeSearchItemSchema } from "@getpaseo/protocol/messages";
import type { AttachmentPort } from "./ports.js";

const MB = 1024 * 1024;
/** The Paseo app's limit for uploads that cross a relay; other connections have none. */
const RELAY_MAX_BYTES = 50 * MB;
/** The host reads no larger uploaded image. */
const IMAGE_MAX_BYTES = 50 * MB;
const SEARCH_LIMIT = 20;

type Client = ReturnType<typeof createHostClient>;
export interface AttachmentDaemon
  extends Pick<Client, "isRelayed" | "uploadFile" | "searchForge"> {
  getLastServerInfoMessage(): {
    features?: { uploadedImageAttachments?: boolean; forgeSearch?: boolean };
  } | null;
}
/** Why a search without results could not have had any; null when it simply found nothing. */
function searchProblem(authState: unknown): string | null {
  switch (authState) {
    case "unauthenticated":
      return "The agent's host is not signed in to this repository's forge (for GitHub: gh auth login)";
    case "cli_missing":
      return "The agent's host lacks the forge's command line tool (for GitHub: gh)";
    case "no_remote":
      return "This workspace has no GitHub repository";
    default:
      return null;
  }
}
/** Uploading is a baseline request; images need `uploadedImageAttachments`, issues and PRs `forgeSearch`. */
export function createAttachmentAdapter(
  daemon: AttachmentDaemon,
): AttachmentPort {
  const features = daemon.getLastServerInfoMessage()?.features;
  return {
    refusal({ fileName, size, image }) {
      if (image && features?.uploadedImageAttachments !== true)
        return "Update the Paseo daemon to use image attachments (uploadedImageAttachments)";
      if (daemon.isRelayed && size > RELAY_MAX_BYTES)
        return `${fileName} is over the 50MB relay upload limit. Use a direct or Tailscale connection for larger uploads.`;
      if (image && size > IMAGE_MAX_BYTES)
        return `${fileName} is too large (max 50MB)`;
      return null;
    },
    async upload({ fileName, mimeType, bytes, image }) {
      const { file, error } = await daemon.uploadFile({
        fileName,
        mimeType,
        bytes,
      });
      if (error || !file) throw Error(error ?? "Upload failed.");
      return image ? { ...file, role: "image" } : file;
    },
    async searchForge(cwd, query) {
      if (features?.forgeSearch !== true)
        throw Error(
          "Update the Paseo daemon to use issue and PR attachments (forgeSearch)",
        );
      const result = await daemon.searchForge({
        cwd,
        query: query.trim(),
        limit: SEARCH_LIMIT,
      });
      if (result.error) throw Error(result.error);
      const items = result.items.flatMap((item) => {
        const parsed = ForgeSearchItemSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      });
      const problem = items.length ? null : searchProblem(result.authState);
      if (problem) throw Error(problem);
      return items;
    },
  };
}
