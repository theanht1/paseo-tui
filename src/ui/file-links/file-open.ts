import { posix } from "node:path";

/** What the preview overlay draws: rendered markdown, or a decoded image. */
export type PreviewView = "markdown" | "image";
/** How a chat file link opens: in the terminal editor, the preview overlay, or with the OS opener of this machine. */
export type FileOpen =
  | { kind: "editor" }
  | { kind: "preview"; view: PreviewView }
  | { kind: "system"; path: string; fetch: boolean };

/** Previewed in the terminal; images are the formats OpenTUI decodes. */
const PREVIEW = new Map<string, PreviewView>([
  ["md", "markdown"],
  ["markdown", "markdown"],
  ...(["png", "jpg", "jpeg", "webp", "gif"] as const).map(
    (extension) => [extension, "image"] as const,
  ),
]);

/** Rendered or played by another program: web pages, images, video, audio, PDFs, office documents and fonts. */
const OUTSIDE = new Set([
  ...["html", "htm", "svg"],
  ...["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "ico"],
  ...["heic", "heif", "avif", "psd", "raw"],
  ...["mp4", "m4v", "mov", "avi", "mkv", "webm", "wmv", "flv", "mpg", "mpeg"],
  ...["mp3", "wav", "flac", "aac", "ogg", "oga", "opus", "m4a", "aiff"],
  ...["pdf", "epub", "doc", "docx", "xls", "xlsx", "ppt", "pptx"],
  ...["odt", "ods", "odp", "key", "pages", "numbers"],
  ...["ttf", "otf", "woff", "woff2"],
]);

function extensionOf(path: string) {
  return posix.extname(path).slice(1).toLowerCase();
}

/** Opens a host path locally, fetching a copy when the host is remote. */
export function systemOpen(
  path: string,
  where: { remote: boolean; home: string },
): Extract<FileOpen, { kind: "system" }> {
  return {
    kind: "system",
    path:
      !where.remote && path.startsWith("~/")
        ? posix.join(where.home, path.slice(2))
        : path,
    fetch: where.remote,
  };
}

/**
 * Markdown and images open in the preview when one can load them (from any host); other text
 * opens in the host's terminal editor; rendered files use the local OS opener.
 */
export function fileOpen(
  path: string,
  where: { remote: boolean; home: string; preview: boolean },
): FileOpen {
  const extension = extensionOf(path);
  const view = PREVIEW.get(extension);
  if (where.preview && view) return { kind: "preview", view };
  return OUTSIDE.has(extension) ? systemOpen(path, where) : { kind: "editor" };
}
