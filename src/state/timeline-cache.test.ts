import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { deferred } from "../test/fake-agent-port.js";
import { filePreferenceStorage } from "../ui/agent/thinking-preference.js";
import { createTimelineCache, timelineCachePath } from "./timeline-cache.js";
import type { CachedTimeline } from "./timeline-store.js";

let root: string;
let directory: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "paseo-tui-cache-"));
  directory = join(root, "timelines");
});
afterEach(() => rm(root, { recursive: true, force: true }));

function timeline(text: string): CachedTimeline {
  return {
    epoch: "epoch",
    seq: 7,
    rows: [{ seq: 7, timestamp: "t", item: { type: "user_message", text } }],
  };
}
function open(limit?: number) {
  return createTimelineCache({ directory, file: filePreferenceStorage, limit });
}

it("lives in the XDG cache directory, else ~/.cache", () => {
  expect(timelineCachePath({ XDG_CACHE_HOME: "/x" }, "/home/me")).toBe(
    "/x/paseo-tui/timelines",
  );
  expect(timelineCachePath({}, "/home/me")).toBe(
    "/home/me/.cache/paseo-tui/timelines",
  );
});
it("keeps a timeline across restarts, readable only by the user", async () => {
  const cache = open();
  cache.forAgent("a").save(timeline("hello"));
  await cache.flush();
  expect(await open().forAgent("a").load()).toEqual(timeline("hello"));
  expect(await open().forAgent("b").load()).toBeNull();
  expect((await stat(directory)).mode & 0o777).toBe(0o700);
  expect((await stat(join(directory, "a.json"))).mode & 0o777).toBe(0o600);
});
it("loads a timeline whose write has not finished", async () => {
  const cache = open();
  cache.forAgent("a").save(timeline("old"));
  await cache.flush();
  const held = deferred<void>();
  const slow = createTimelineCache({
    directory,
    file: (path) => ({
      ...filePreferenceStorage(path),
      write: () => held.promise,
    }),
  });
  slow.forAgent("a").save(timeline("new"));
  expect(await slow.forAgent("a").load()).toEqual(timeline("new"));
  held.resolve();
  await slow.flush();
});
it("leaves the last of several saves on disk", async () => {
  const cache = open();
  cache.forAgent("a").save(timeline("first"));
  cache.forAgent("a").save(timeline("second"));
  await cache.flush();
  expect(await open().forAgent("a").load()).toEqual(timeline("second"));
});
it("drops the timelines saved longest ago beyond the limit", async () => {
  const cache = open(2);
  for (const id of ["a", "b", "c"]) {
    cache.forAgent(id).save(timeline(id));
    await cache.flush();
  }
  expect((await readdir(directory)).sort()).toEqual(["b.json", "c.json"]);
});
it.each([
  ["truncated JSON", '{"version":1,"epo'],
  ["another version", JSON.stringify({ version: 2, ...timeline("x") })],
  [
    "a row without a sequence",
    JSON.stringify({
      version: 1,
      ...timeline("x"),
      rows: [{ timestamp: "t", item: { type: "user_message", text: "x" } }],
    }),
  ],
])("reads %s as nothing saved", async (_, contents) => {
  const cache = open();
  cache.forAgent("a").save(timeline("x"));
  await cache.flush();
  await writeFile(join(directory, "a.json"), contents);
  expect(await open().forAgent("a").load()).toBeNull();
});
it("works as an empty cache when the disk fails", async () => {
  const cache = createTimelineCache({
    directory,
    file: () => ({
      read: () => Promise.reject(Error("unreadable")),
      write: () => Promise.reject(Error("disk full")),
    }),
  });
  cache.forAgent("a").save(timeline("x"));
  await cache.flush();
  expect(await cache.forAgent("a").load()).toBeNull();
});
it("keeps files inside its directory whatever the agent id", async () => {
  const cache = open();
  cache.forAgent("../../escape").save(timeline("x"));
  await cache.flush();
  expect(await readdir(root)).toEqual(["timelines"]);
  expect(await readdir(directory)).toHaveLength(1);
  expect(await open().forAgent("../../escape").load()).toEqual(timeline("x"));
});
