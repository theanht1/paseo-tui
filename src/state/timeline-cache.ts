import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type {
  CachedTimeline,
  TimelineCacheEntry,
  TimelineRow,
} from "./timeline-store.js";

/** Agents' last-seen timelines, on disk so they also show right after a restart. */
export interface TimelineCache {
  forAgent(agentId: string): TimelineCacheEntry;
  /** Resolves once every pending write has finished; never rejects. */
  flush(): Promise<void>;
}
export interface TimelineCacheOptions {
  directory: string;
  /** Atomic access to a file only the user can read. */
  file(path: string): {
    read(): Promise<string | null>;
    write(contents: string): Promise<void>;
  };
  /** Most recently saved agents kept. */
  limit?: number;
}

export function timelineCachePath(
  env: NodeJS.ProcessEnv,
  home: string,
): string {
  return join(
    env.XDG_CACHE_HOME || join(home, ".cache"),
    "paseo-tui",
    "timelines",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isRange(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.startSeq === "number" &&
    typeof value.endSeq === "number"
  );
}
/** Item types are not checked, so ones this version doesn't know still render as such. */
function isRow(value: unknown): value is TimelineRow {
  return (
    isRecord(value) &&
    typeof value.seq === "number" &&
    (value.start === undefined || typeof value.start === "number") &&
    (value.ranges === undefined ||
      (Array.isArray(value.ranges) && value.ranges.every(isRange))) &&
    typeof value.timestamp === "string" &&
    isRecord(value.item) &&
    typeof value.item.type === "string"
  );
}
function parse(text: string | null): CachedTimeline | null {
  if (text === null) return null;
  const value: unknown = JSON.parse(text);
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.epoch !== "string" ||
    typeof value.seq !== "number" ||
    !Number.isInteger(value.seq) ||
    !Array.isArray(value.rows) ||
    !value.rows.every(isRow)
  )
    return null;
  return { epoch: value.epoch, seq: value.seq, rows: value.rows };
}

export function createTimelineCache({
  directory,
  file,
  limit = 50,
}: TimelineCacheOptions): TimelineCache {
  /** Saved timelines whose write has not finished, by agent id. */
  const unsaved = new Map<string, CachedTimeline>();
  let writes = Promise.resolve();
  function open(agentId: string) {
    // Ids come from the daemon: encoded, none can name a path outside the directory.
    return file(join(directory, `${encodeURIComponent(agentId)}.json`));
  }
  async function prune() {
    const names = (await readdir(directory)).filter((name) =>
      name.endsWith(".json"),
    );
    if (names.length <= limit) return;
    const files = await Promise.all(
      names.map(async (name) => {
        const path = join(directory, name);
        return { path, savedAt: (await stat(path)).mtimeMs };
      }),
    );
    files.sort((a, b) => b.savedAt - a.savedAt);
    await Promise.all(
      files.slice(limit).map(({ path }) => rm(path, { force: true })),
    );
  }
  async function write(agentId: string) {
    const timeline = unsaved.get(agentId);
    // An earlier queued write already took the newest timeline.
    if (!timeline) return;
    try {
      await open(agentId).write(JSON.stringify({ version: 1, ...timeline }));
      await prune();
    } catch {
      // Without the file the next open loads the timeline from the daemon.
    } finally {
      if (unsaved.get(agentId) === timeline) unsaved.delete(agentId);
    }
  }
  return {
    forAgent: (agentId) => ({
      async load() {
        const pending = unsaved.get(agentId);
        if (pending) return pending;
        try {
          return parse(await open(agentId).read());
        } catch {
          return null;
        }
      },
      save(timeline) {
        unsaved.set(agentId, timeline);
        writes = writes.then(() => write(agentId));
      },
    }),
    flush: () => writes,
  };
}
