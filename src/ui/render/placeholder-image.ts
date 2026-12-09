import { type CliRenderer, NativeImage } from "@opentui/core";
import {
  PLACEHOLDER_LIMIT,
  type PlaceholderImages,
  type ShownImage,
} from "./kitty-placeholder.js";

export interface Size {
  width: number;
  height: number;
}
/** Pixel size of a cell when the terminal does not report one. */
export const DEFAULT_CELL: Size = { width: 8, height: 16 };
/** When the cell size is unknown, enough pixels are sent for a HiDPI screen. */
const UNKNOWN_CELL_PIXELS: Size = { width: 16, height: 32 };

/** The terminal's pixels per cell, or null when it does not report its resolution. */
export function cellSize(renderer: CliRenderer): Size | null {
  const { resolution, terminalWidth, terminalHeight } = renderer;
  if (!resolution || terminalWidth <= 0 || terminalHeight <= 0) return null;
  return {
    width: resolution.width / terminalWidth,
    height: resolution.height / terminalHeight,
  };
}

/** The largest cell box inside `maxCols` x `maxRows` with the picture's shape; a small picture is enlarged. */
export function fittedCells(
  source: Size,
  cell: Size | null,
  maxCols: number,
  maxRows: number,
): Size {
  const { width: cellWidth, height: cellHeight } = cell ?? DEFAULT_CELL;
  const cols = source.width / cellWidth;
  const rows = source.height / cellHeight;
  const scale = Math.min(maxCols / cols, maxRows / rows);
  return {
    width: Math.max(1, Math.min(maxCols, Math.round(cols * scale))),
    height: Math.max(1, Math.min(maxRows, Math.round(rows * scale))),
  };
}

/**
 * Decodes the bytes and sends them to the terminal for the cells `cellsFor` picks, scaled down first
 * when the picture has more pixels than those cells show. Throws when the bytes do not decode.
 */
export function showPlaceholderImage(
  images: PlaceholderImages,
  bytes: Uint8Array,
  cellsFor: (source: Size) => Size,
  cell: Size | null,
): ShownImage {
  const image = NativeImage.decode(bytes);
  try {
    const cells = cellsFor({ width: image.width, height: image.height });
    const cols = Math.min(PLACEHOLDER_LIMIT, cells.width);
    const rows = Math.min(PLACEHOLDER_LIMIT, cells.height);
    const pixel = cell ?? UNKNOWN_CELL_PIXELS;
    const scale = Math.min(
      1,
      (cols * pixel.width) / image.width,
      (rows * pixel.height) / image.height,
    );
    const sized =
      scale < 1
        ? image.resize({
            width: Math.max(1, Math.round(image.width * scale)),
            height: Math.max(1, Math.round(image.height * scale)),
          })
        : image;
    try {
      const { width, height } = sized;
      const data = new Uint8Array(width * height * 4);
      sized.copyTo(data, { stride: width * 4, format: "rgba8" });
      return images.show({ data, width, height }, cols, rows);
    } finally {
      if (sized !== image) sized.dispose();
    }
  } finally {
    image.dispose();
  }
}
