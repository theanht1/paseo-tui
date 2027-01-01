import { type Dirent, statSync } from "node:fs";
import { readdir } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  resolve,
} from "node:path";
import { fileURLToPath } from "node:url";

/** The raster images the Paseo app attaches as images; every other file goes as a file. */
const IMAGE_MIME_TYPES: Partial<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".bmp": "image/bmp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".avif": "image/avif",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
};
export function imageMimeType(path: string): string | null {
  return IMAGE_MIME_TYPES[extname(path).toLowerCase()] ?? null;
}
/** The size of a regular file on this machine; null for anything else. */
export function localFile(path: string): { size: number } | null {
  try {
    const stats = statSync(path);
    return stats.isFile() ? { size: stats.size } : null;
  } catch {
    return null;
  }
}
function expandHome(path: string, home: string): string {
  return path === "~" || path.startsWith("~/") ? home + path.slice(1) : path;
}
/** The absolute paths `text` may stand for: terminals quote or escape a dropped file's path. */
function writtenPaths(text: string, home: string): string[] {
  const written = text.trim();
  if (!written || written.includes("\n")) return [];
  if (written.startsWith("file://")) {
    try {
      return [fileURLToPath(written)];
    } catch {
      return [];
    }
  }
  const quoted = /^(['"])(.*)\1$/.exec(written)?.[2];
  const forms = [
    written,
    ...(quoted === undefined ? [] : [quoted]),
    ...(process.platform === "win32" ? [] : [written.replace(/\\(.)/g, "$1")]),
  ];
  return forms.map((form) => expandHome(form, home)).filter(isAbsolute);
}
function existing(text: string, home: string): string | null {
  return writtenPaths(text, home).find((path) => localFile(path)) ?? null;
}
/** The image file `text` names when it is exactly one path on this machine. */
export function pastedImage(text: string, home: string): string | null {
  const path = existing(text, home);
  return path && imageMimeType(path) ? path : null;
}

export interface LocalEntry {
  name: string;
  kind: "file" | "directory";
  path: string;
}
function entryKind(entry: Dirent, path: string): LocalEntry["kind"] | null {
  if (entry.isDirectory()) return "directory";
  if (entry.isFile()) return "file";
  if (!entry.isSymbolicLink()) return null;
  try {
    return statSync(path).isDirectory() ? "directory" : "file";
  } catch {
    return null;
  }
}
/**
 * What a path typed below `base` leads to: the file it names, else the entries of
 * its directory whose name has its last part in it, names starting with it first.
 */
export async function listLocal(
  base: string,
  query: string,
  home: string,
): Promise<LocalEntry[]> {
  const exact = existing(query, home);
  if (exact) return [{ name: basename(exact), kind: "file", path: exact }];
  const typed = expandHome(query.trim(), home);
  const open = typed === "" || typed === home || /[/\\]$/.test(typed);
  const target = resolve(base, typed);
  const directory = open ? target : dirname(target);
  const part = open ? "" : basename(target).toLowerCase();
  let entries: Dirent[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : null;
    throw code === "ENOENT" || code === "ENOTDIR"
      ? Error(`No such directory: ${directory}`)
      : error;
  }
  return entries
    .flatMap((entry) => {
      const { name } = entry;
      if (name.startsWith(".") && !part.startsWith(".")) return [];
      const at = name.toLowerCase().indexOf(part);
      if (at < 0) return [];
      const path = join(directory, name);
      const kind = entryKind(entry, path);
      return kind ? [{ name, kind, path, leads: at === 0 }] : [];
    })
    .sort(
      (a, b) =>
        Number(b.leads) - Number(a.leads) || a.name.localeCompare(b.name),
    )
    .map(({ name, kind, path }) => ({ name, kind, path }));
}
