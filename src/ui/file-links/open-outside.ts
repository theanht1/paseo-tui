import { posix } from "node:path";
import type { AgentFilesPort } from "../../connection/ports.js";
import type { Browser } from "./browser.js";
import type { FileOpen } from "./file-open.js";
import type { LocalCopies } from "./local-copy.js";

export const OPEN_MAX_BYTES = 64 * 1024 * 1024;
export interface OutsideDeps {
  browser: Browser | undefined;
  files: AgentFilesPort | undefined;
  copies: LocalCopies | undefined;
  notify(text: string): void;
}

/** Opens locally, fetching a private copy first when needed. Resolves to an error or null. */
export async function openOutside(
  agentId: string,
  how: Extract<FileOpen, { kind: "system" }>,
  deps: OutsideDeps,
): Promise<string | null> {
  if (!deps.browser) return `No opener for ${how.path}`;
  let path = how.path;
  if (how.fetch) {
    const name = posix.basename(path);
    if (!deps.files || !deps.copies)
      return `${name} is not a text file and lives on another machine`;
    deps.notify(`Fetching ${name}…`);
    try {
      const { bytes } = await deps.files.read(agentId, path, {
        maxBytes: OPEN_MAX_BYTES,
        timeoutMs: 0,
      });
      path = await deps.copies.save(name, bytes);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return message === "File is too large to display"
        ? `${name} is larger than 64 MB`
        : `${name}: ${message}`;
    }
  }
  return deps.browser.open(path);
}
