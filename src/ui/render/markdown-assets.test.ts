import { Lexer } from "marked";
import { describe, expect, it } from "vitest";
import { inlineImageSize, loneImage } from "./markdown-assets.js";

function paragraph(markdown: string) {
  const [token] = Lexer.lex(markdown);
  if (!token) throw Error(`no token for ${markdown}`);
  return token;
}

describe("loneImage", () => {
  it("finds a local image that is a paragraph of its own", () => {
    expect(loneImage(paragraph("![chart](out/chart.png)"))).toEqual({
      path: "out/chart.png",
      alt: "chart",
    });
    expect(loneImage(paragraph("  ![shot](~/a.JPEG)  \n"))).toEqual({
      path: "~/a.JPEG",
      alt: "shot",
    });
  });

  it("percent-decodes the path", () => {
    expect(loneImage(paragraph("![c](out/my%20chart.png)"))?.path).toBe(
      "out/my chart.png",
    );
  });

  it.each([
    "See ![chart](out/chart.png) here",
    "![a](a.png) ![b](b.png)",
    "![x](https://example.com/a.png)",
    "![x](data:image/png;base64,AAAA)",
    "![x](file:///a.png)",
    "![x](diagram.svg)",
    "![x](out/chart)",
    "plain text",
  ])("ignores %j", (markdown) => {
    expect(loneImage(paragraph(markdown))).toBeNull();
  });
});

describe("inlineImageSize", () => {
  const cell = { width: 10, height: 20 };

  it("limits a wide image by the column cap", () => {
    expect(inlineImageSize({ width: 2000, height: 200 }, cell, 80, 24)).toEqual(
      { width: 80, height: 4 },
    );
  });

  it("limits a tall image by the row cap", () => {
    expect(inlineImageSize({ width: 200, height: 2000 }, cell, 80, 24)).toEqual(
      { width: 5, height: 24 },
    );
  });

  it("does not enlarge a tiny image", () => {
    expect(inlineImageSize({ width: 30, height: 40 }, cell, 80, 24)).toEqual({
      width: 3,
      height: 2,
    });
  });

  it("assumes 8x16 cells when the cell size is unknown", () => {
    expect(inlineImageSize({ width: 320, height: 160 }, null, 80, 24)).toEqual({
      width: 40,
      height: 10,
    });
  });
});
