import { expect, it } from "vitest";
import type {
  AgentFilesPort,
  FileReadOptions,
} from "../../connection/ports.js";
import { createImageCache, INLINE_IMAGE_MAX_BYTES } from "./image-cache.js";

function fakeFiles(fail: (path: string) => boolean = () => false) {
  const reads: { agentId: string; path: string; options: FileReadOptions }[] =
    [];
  const files: AgentFilesPort = {
    async read(agentId, path, options) {
      reads.push({ agentId, path, options });
      if (fail(path)) throw Error("ENOENT");
      return { bytes: new TextEncoder().encode(path), mime: "image/png" };
    },
  };
  return { files, reads };
}

it("reads a path once for concurrent and later loads, with the 4 MB cap", async () => {
  const { files, reads } = fakeFiles();
  const cache = createImageCache(files);
  const [a, b] = await Promise.all([
    cache.load("alpha", "/repo/a.png"),
    cache.load("alpha", "/repo/a.png"),
  ]);
  await cache.load("alpha", "/repo/a.png");
  expect(new TextDecoder().decode(a)).toBe("/repo/a.png");
  expect(b).toBe(a);
  expect(reads).toEqual([
    {
      agentId: "alpha",
      path: "/repo/a.png",
      options: { maxBytes: INLINE_IMAGE_MAX_BYTES },
    },
  ]);
  expect(INLINE_IMAGE_MAX_BYTES).toBe(4 * 1024 * 1024);
});

it("reads the same path again for another agent", async () => {
  const { files, reads } = fakeFiles();
  const cache = createImageCache(files);
  await cache.load("alpha", "/repo/a.png");
  await cache.load("beta", "/repo/a.png");
  expect(reads.map((read) => read.agentId)).toEqual(["alpha", "beta"]);
});

it("retries a failed load on the next call", async () => {
  let failing = true;
  const { files, reads } = fakeFiles(() => failing);
  const cache = createImageCache(files);
  await expect(cache.load("alpha", "/repo/a.png")).rejects.toThrow("ENOENT");
  failing = false;
  await cache.load("alpha", "/repo/a.png");
  expect(reads).toHaveLength(2);
});

it("forgets the oldest image past the limit", async () => {
  const { files, reads } = fakeFiles();
  const cache = createImageCache(files);
  for (let i = 1; i <= 17; i++) await cache.load("alpha", `/repo/${i}.png`);
  await cache.load("alpha", "/repo/17.png");
  expect(reads).toHaveLength(17);
  await cache.load("alpha", "/repo/1.png");
  expect(reads).toHaveLength(18);
});
