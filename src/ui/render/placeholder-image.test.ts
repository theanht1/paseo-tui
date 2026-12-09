import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createPlaceholderImages } from "./kitty-placeholder.js";
import { fittedCells, showPlaceholderImage } from "./placeholder-image.js";

describe("fittedCells", () => {
  it("fills the box along the tighter side, keeping the picture's shape", () => {
    // 160x160 px is 20x10 cells at 8x16.
    expect(fittedCells({ width: 160, height: 160 }, null, 100, 20)).toEqual({
      width: 40,
      height: 20,
    });
    expect(fittedCells({ width: 160, height: 160 }, null, 30, 40)).toEqual({
      width: 30,
      height: 15,
    });
  });
  it("uses the terminal's cell size when it reports one", () => {
    expect(
      fittedCells({ width: 100, height: 100 }, { width: 10, height: 10 }, 9, 5),
    ).toEqual({ width: 5, height: 5 });
  });
});

describe("showPlaceholderImage", () => {
  async function screenshot() {
    return new Uint8Array(
      await readFile(new URL("../../../docs/screenshot.png", import.meta.url)),
    );
  }
  function recorder() {
    const writes: string[] = [];
    const images = createPlaceholderImages((data) => writes.push(data));
    const key = (name: string) =>
      Number(new RegExp(`[G,]${name}=(\\d+)`).exec(writes[0] ?? "")?.[1]);
    return { images, key };
  }

  it("sends the picture no larger than the cells it will cover", async () => {
    const { images, key } = recorder();
    // 1548x756 into 40x10 cells of 10x20 px: 400x195 px.
    const shown = showPlaceholderImage(
      images,
      await screenshot(),
      () => ({ width: 40, height: 10 }),
      { width: 10, height: 20 },
    );
    expect(shown.text.split("\n")).toHaveLength(10);
    expect([key("c"), key("r")]).toEqual([40, 10]);
    expect([key("s"), key("v")]).toEqual([400, 195]);
  });

  it("sends a picture smaller than its cells as it is", async () => {
    const { images, key } = recorder();
    showPlaceholderImage(
      images,
      await screenshot(),
      () => ({ width: 290, height: 80 }),
      null,
    );
    expect([key("s"), key("v")]).toEqual([1548, 756]);
  });

  it("throws on bytes that are not an image, sending nothing", () => {
    const writes: string[] = [];
    const images = createPlaceholderImages((data) => writes.push(data));
    expect(() =>
      showPlaceholderImage(
        images,
        new Uint8Array([1, 2, 3]),
        () => ({ width: 4, height: 4 }),
        null,
      ),
    ).toThrow();
    expect(writes).toEqual([]);
  });
});
