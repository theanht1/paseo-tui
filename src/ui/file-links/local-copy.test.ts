import { posix } from "node:path";
import { describe, expect, it } from "vitest";
import { type CopyFiles, createLocalCopies } from "./local-copy.js";

function copyFiles() {
  const data = new Map<string, { bytes: Uint8Array; mode: number }>();
  const roots: string[] = [];
  const directories: string[] = [];
  const removed: string[] = [];
  const files: CopyFiles = {
    async mkdtemp(prefix) {
      const root = `${prefix}private`;
      roots.push(root);
      return root;
    },
    async mkdir(path) {
      directories.push(path);
    },
    async writeFile(path, bytes, options) {
      data.set(path, { bytes, mode: options.mode });
    },
    async rm(path, options) {
      expect(options).toEqual({ recursive: true, force: true });
      removed.push(path);
      for (const key of data.keys())
        if (key.startsWith(`${path}/`)) data.delete(key);
    },
  };
  return { files, data, roots, directories, removed };
}

describe("local copies", () => {
  it("keeps concurrent saves with the same name separate under one private root", async () => {
    const fake = copyFiles();
    const copies = createLocalCopies(fake.files, "/tmp");
    const bytes = new Uint8Array([1, 2]);
    const paths = await Promise.all([
      copies.save("report.html", bytes),
      copies.save("report.html", bytes),
    ]);
    expect(new Set(paths).size).toBe(2);
    expect(fake.roots).toEqual(["/tmp/paseo-tui-private"]);
    for (const path of paths) {
      expect(posix.basename(path)).toBe("report.html");
      expect(posix.dirname(posix.dirname(path))).toBe(fake.roots[0]);
      expect(fake.directories).toContain(posix.dirname(path));
      expect(fake.data.get(path)).toEqual({ bytes, mode: 0o600 });
    }
    await copies.clear();
    expect(fake.removed).toEqual(fake.roots);
    expect(fake.data.size).toBe(0);
    await copies.clear();
    expect(fake.removed).toHaveLength(1);
  });
  it("drops directory traversal from the supplied name", async () => {
    const fake = copyFiles();
    const path = await createLocalCopies(fake.files, "/tmp").save(
      "../../etc/passwd",
      new Uint8Array(),
    );
    expect(path).toBe("/tmp/paseo-tui-private/1/passwd");
  });
  it("does not create or remove a root when unused", async () => {
    const fake = copyFiles();
    await createLocalCopies(fake.files, "/tmp").clear();
    expect(fake.roots).toEqual([]);
    expect(fake.removed).toEqual([]);
  });

  it("tries to create the root again after a failed attempt", async () => {
    const fake = copyFiles();
    let failures = 1;
    const copies = createLocalCopies(
      {
        ...fake.files,
        async mkdtemp(prefix) {
          if (failures-- > 0) throw new Error("ENOSPC");
          return fake.files.mkdtemp(prefix);
        },
      },
      "/tmp",
    );
    await expect(copies.save("a.html", new Uint8Array())).rejects.toThrow(
      "ENOSPC",
    );
    await copies.clear();
    expect(fake.removed).toEqual([]);
    const path = await copies.save("a.html", new Uint8Array());
    expect(path.startsWith(`${fake.roots[0]}/`)).toBe(true);
  });
});
