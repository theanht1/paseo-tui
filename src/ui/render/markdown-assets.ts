import type { MarkdownOptions } from "@opentui/core";
import { createContext } from "react";

type Token = Parameters<NonNullable<MarkdownOptions["renderNode"]>>[0];

/** Where a markdown view finds the local images it mentions. */
export interface MarkdownAssets {
  /** Directory that relative paths resolve against. */
  base: string;
  load(path: string): Promise<Uint8Array>;
}
export const MarkdownAssetsContext = createContext<MarkdownAssets | null>(null);

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/** The formats OpenTUI decodes. */
const IMAGE_FILE = /\.(png|jpe?g|webp|gif)$/i;

function decodePath(href: string): string {
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

/** The local image a paragraph consists of, or null. */
export function loneImage(token: Token): { path: string; alt: string } | null {
  if (token.type !== "paragraph") return null;
  const parts = (token.tokens ?? []).filter(
    (part) => !(part.type === "text" && part.raw.trim() === ""),
  );
  const [image] = parts;
  if (parts.length !== 1 || image?.type !== "image") return null;
  if (URL_SCHEME.test(image.href)) return null;
  const path = decodePath(image.href);
  return IMAGE_FILE.test(path) ? { path, alt: image.text } : null;
}

/** Pixel size of a cell when the terminal does not report one. */
const DEFAULT_CELL = { width: 8, height: 16 };

/** Cell size for an inline image: fitted into `maxCols` x `maxRows`, never larger than the source. */
export function inlineImageSize(
  source: { width: number; height: number },
  cell: { width: number; height: number } | null,
  maxCols: number,
  maxRows: number,
): { width: number; height: number } {
  const { width: cellWidth, height: cellHeight } = cell ?? DEFAULT_CELL;
  const cols = source.width / cellWidth;
  const rows = source.height / cellHeight;
  const scale = Math.min(1, maxCols / cols, maxRows / rows);
  return {
    width: Math.max(1, Math.min(maxCols, Math.round(cols * scale))),
    height: Math.max(1, Math.min(maxRows, Math.round(rows * scale))),
  };
}
