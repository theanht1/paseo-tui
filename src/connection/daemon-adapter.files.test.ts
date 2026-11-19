import { expect, test } from "vitest";
import {
  createHostFilesAdapter,
  type HostFilesDaemon,
} from "./daemon-adapter.js";

function fake(features: { fsEntryOps?: boolean } | undefined) {
  const files = new Map([["/tmp/prompt.md", "edited text\n"]]);
  const daemon: HostFilesDaemon = {
    async readFile(cwd, path) {
      const text = files.get(`${cwd}/${path}`);
      if (text === undefined)
        throw Error(`ENOENT: no such file or directory, open '${cwd}/${path}'`);
      return { bytes: new TextEncoder().encode(text) };
    },
    async deleteFileEntry({ cwd, path }) {
      return files.delete(`${cwd}/${path}`)
        ? { success: true, error: null }
        : { success: false, error: "File or folder no longer exists" };
    },
    getLastServerInfoMessage: () => (features ? { features } : null),
  };
  return { files, port: createHostFilesAdapter(daemon) };
}

test("reads a host file as text", async () => {
  const { port } = fake({ fsEntryOps: true });
  expect(await port?.read("/tmp", "prompt.md")).toBe("edited text\n");
});

test("a file that does not exist reads as null", async () => {
  const { port } = fake({ fsEntryOps: true });
  expect(await port?.read("/tmp", "gone.md")).toBeNull();
});

test("removes a host file, and says why when the daemon could not", async () => {
  const { files, port } = fake({ fsEntryOps: true });
  await port?.remove("/tmp", "prompt.md");
  expect(files.size).toBe(0);
  await expect(port?.remove("/tmp", "prompt.md")).rejects.toThrow(
    "File or folder no longer exists",
  );
});

test("has no host files without fsEntryOps", () => {
  expect(fake({}).port).toBeNull();
  expect(fake(undefined).port).toBeNull();
});
