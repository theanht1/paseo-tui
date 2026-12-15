import { posix } from "node:path";
import type { DirectoryPort } from "../../connection/ports.js";
import { createEmitter } from "../../state/emitter.js";

export type PathStatus = "file" | "missing" | "pending";
const MAX_DIRECTORIES = 500;

/**
 * Verifies paths exist on the daemon host with one cached listing per directory. A file can
 * appear after its directory was listed, so a new mention of a missing path lists it again.
 */
export function createPathVerifier(port: DirectoryPort) {
  const emitter = createEmitter();
  /** File names per listed directory; a re-listing keeps the old one until it lands. */
  const listings = new Map<string, ReadonlySet<string>>();
  const loading = new Set<string>();
  const inflight = new Set<Promise<void>>();
  /** Mention counts per path from each source's latest request. */
  const mentions = new Map<string, ReadonlyMap<string, number>>();
  let version = 0;
  function split(path: string) {
    return { directory: posix.dirname(path), name: posix.basename(path) };
  }
  function store(directory: string, names: ReadonlySet<string>) {
    listings.delete(directory);
    listings.set(directory, names);
    if (listings.size > MAX_DIRECTORIES) {
      const oldest = listings.keys().next().value;
      if (oldest !== undefined) listings.delete(oldest);
    }
  }
  function load(directory: string) {
    loading.add(directory);
    const work: Promise<void> = port.list(directory).then(
      (entries) => {
        store(
          directory,
          new Set(
            entries
              .filter((entry) => entry.kind === "file")
              .map((entry) => entry.name),
          ),
        );
      },
      () => {
        store(directory, new Set());
      },
    );
    const tracked = work.finally(() => {
      loading.delete(directory);
      inflight.delete(tracked);
      version++;
      emitter.notify();
    });
    inflight.add(tracked);
  }
  return {
    subscribe: emitter.subscribe,
    getSnapshot: () => version,
    status(path: string): PathStatus {
      const { directory, name } = split(path);
      const listing = listings.get(directory);
      if (listing === undefined) return "pending";
      return listing.has(name) ? "file" : "missing";
    },
    /** `source` identifies the timeline, so each one's counts reveal its new mentions. */
    request(source: string, paths: readonly string[]) {
      const previous = mentions.get(source);
      const counts = new Map<string, number>();
      for (const path of paths) counts.set(path, (counts.get(path) ?? 0) + 1);
      mentions.set(source, counts);
      for (const [path, count] of counts) {
        const { directory, name } = split(path);
        if (loading.has(directory)) continue;
        const listing = listings.get(directory);
        if (
          listing === undefined ||
          (!listing.has(name) && count > (previous?.get(path) ?? 0))
        )
          load(directory);
      }
    },
    async settled() {
      while (inflight.size) await Promise.all(inflight);
    },
  };
}
export type PathVerifier = ReturnType<typeof createPathVerifier>;
