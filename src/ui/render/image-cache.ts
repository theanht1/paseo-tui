import { createContext } from "react";
import type { AgentFilesPort } from "../../connection/ports.js";

export const INLINE_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

export interface ImageCache {
  load(agentId: string, path: string): Promise<Uint8Array>;
}

/** Remembers the last `limit` images, so a block that is rebuilt does not fetch again. */
export function createImageCache(
  files: AgentFilesPort,
  limit = 16,
): ImageCache {
  const entries = new Map<string, Promise<Uint8Array>>();
  return {
    load(agentId, path) {
      const key = `${agentId}\n${path}`;
      const cached = entries.get(key);
      if (cached) {
        entries.delete(key);
        entries.set(key, cached);
        return cached;
      }
      const loading = files
        .read(agentId, path, { maxBytes: INLINE_IMAGE_MAX_BYTES })
        .then((content) => content.bytes);
      entries.set(key, loading);
      loading.catch(() => {
        if (entries.get(key) === loading) entries.delete(key);
      });
      for (const oldest of entries.keys()) {
        if (entries.size <= limit) break;
        entries.delete(oldest);
      }
      return loading;
    },
  };
}

export const ImageCacheContext = createContext<ImageCache | null>(null);
