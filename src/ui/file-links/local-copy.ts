import * as files from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

/** Private temp copies of files fetched from another machine, for the OS opener. */
export interface LocalCopies {
  save(name: string, bytes: Uint8Array): Promise<string>;
  clear(): Promise<void>;
}
export interface CopyFiles {
  mkdtemp(prefix: string): Promise<string>;
  mkdir(path: string): Promise<unknown>;
  writeFile(
    path: string,
    data: Uint8Array,
    options: { mode: number },
  ): Promise<void>;
  rm(path: string, options: { recursive: true; force: true }): Promise<void>;
}

export function createLocalCopies(files: CopyFiles, tmp: string): LocalCopies {
  let root: Promise<string> | undefined;
  let count = 0;
  return {
    async save(name, bytes) {
      if (!root) {
        const made = files.mkdtemp(join(tmp, "paseo-tui-"));
        root = made;
        // A failed attempt is not remembered, so the next save tries again.
        made.catch(() => {
          if (root === made) root = undefined;
        });
      }
      const directory = join(await root, String(++count));
      await files.mkdir(directory);
      const path = join(directory, basename(name));
      await files.writeFile(path, bytes, { mode: 0o600 });
      return path;
    },
    async clear() {
      if (!root) return;
      const path = await root;
      await files.rm(path, { recursive: true, force: true });
      root = undefined;
    },
  };
}

export const nodeLocalCopies: LocalCopies = createLocalCopies(files, tmpdir());
