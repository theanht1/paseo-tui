import { readFile } from "node:fs/promises";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot, flushSync } from "@opentui/react";
import { expect, it } from "vitest";
import {
  createPlaceholderImages,
  PlaceholderImagesContext,
} from "./kitty-placeholder.js";
import { Markdown } from "./markdown.js";
import {
  type MarkdownAssets,
  MarkdownAssetsContext,
} from "./markdown-assets.js";
import { createSyntaxStyle, createTheme, ThemeContext } from "./theme.js";

it.each(["mermaid", "MeRmAiD title"])(
  "draws a closed %s flowchart and keeps streaming or unsupported blocks as source",
  async (lang) => {
    const test = await createTestRenderer({ width: 70, height: 25 });
    const theme = createTheme({});
    const syntaxStyle = createSyntaxStyle(test.renderer, theme);
    const root = createRoot(test.renderer);
    function render(text: string, streaming = false) {
      flushSync(() =>
        root.render(
          <ThemeContext value={{ theme, syntaxStyle }}>
            <Markdown text={text} streaming={streaming} />
          </ThemeContext>,
        ),
      );
    }
    const source = `\`\`\`${lang}\ngraph TD\nA[Start] --> B[Finish]\n`;
    try {
      render(source, true);
      await test.waitForFrame((frame) => frame.includes("graph TD"));
      expect(test.captureCharFrame()).toContain("-->");
      render(`${source}\`\`\``, true);
      await test.waitForFrame((frame) => /[┌┐└┘─│]/.test(frame));
      const frame = test.captureCharFrame();
      expect(frame).toContain("Start");
      expect(frame).toContain("Finish");
      expect(frame).toMatch(/[┌┐└┘─│]/);
      expect(frame).not.toContain("graph TD");
      expect(frame).not.toContain("-->");
      render('```mermaid\npie\n  "Tea" : 3\n```');
      await test.waitForFrame((frame) => frame.includes("Tea"));
      expect(test.captureCharFrame()).toContain("pie");
    } finally {
      await test.dispose();
      syntaxStyle.destroy();
    }
  },
);

it("renders streaming markdown, highlighted Python, and appended text", async () => {
  const test = await createTestRenderer({ width: 60, height: 20 });
  const theme = createTheme({});
  const syntaxStyle = createSyntaxStyle(test.renderer, theme);
  const root = createRoot(test.renderer);
  const text =
    '# Heading\n\n- **item**\n\n| Name | Value |\n| --- | --- |\n| cell | result |\n\n```python\ndef greet():\n    return "hello"\n```\n';
  function render(content: string) {
    flushSync(() =>
      root.render(
        <ThemeContext value={{ theme, syntaxStyle }}>
          <Markdown text={content} streaming />
        </ThemeContext>,
      ),
    );
  }
  try {
    render(text);
    await test.waitForFrame((frame) => frame.includes("hello"));
    const frame = test.captureCharFrame();
    for (const word of ["Heading", "item", "cell", "result", "python"])
      expect(frame).toContain(word);
    expect(frame).toMatch(/[•●▪-] item/);
    for (const marker of ["#", "**", "`", "| ---"])
      expect(frame).not.toContain(marker);
    const codeLines = test
      .captureSpans()
      .lines.filter((line) =>
        /def |return /.test(line.spans.map((span) => span.text).join("")),
      );
    const colors = new Set(
      codeLines.flatMap((line) =>
        line.spans
          .filter((span) => span.text.trim())
          .map((span) => span.fg.toString()),
      ),
    );
    expect(colors.size).toBeGreaterThanOrEqual(2);
    render(`${text}\nAppended reply`);
    await test.waitForFrame((frame) => frame.includes("Appended reply"));
  } finally {
    await test.dispose();
    syntaxStyle.destroy();
  }
});

async function renderWithAssets(
  text: string,
  assets: MarkdownAssets | null,
  until: (frame: string) => boolean,
) {
  const test = await createTestRenderer({ width: 70, height: 30 });
  const theme = createTheme({});
  const syntaxStyle = createSyntaxStyle(test.renderer, theme);
  flushSync(() =>
    createRoot(test.renderer).render(
      <ThemeContext value={{ theme, syntaxStyle }}>
        <MarkdownAssetsContext value={assets}>
          <Markdown text={text} />
        </MarkdownAssetsContext>
      </ThemeContext>,
    ),
  );
  for (let i = 0; i < 50 && !until(test.captureCharFrame()); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await test.renderOnce();
  }
  return {
    frame: test.captureCharFrame(),
    dispose: async () => {
      await test.dispose();
      syntaxStyle.destroy();
    },
  };
}

function recordingAssets(load: (path: string) => Promise<Uint8Array>) {
  const loads: string[] = [];
  const assets: MarkdownAssets = {
    base: "/repo",
    load: (path) => {
      loads.push(path);
      return load(path);
    },
  };
  return { assets, loads };
}

it("shows a placeholder while a lone local image loads", async () => {
  const { assets, loads } = recordingAssets(() => new Promise(() => {}));
  const view = await renderWithAssets(
    "Before\n\n![chart](out/chart.png)\n\n![home](~/a.png)\n",
    assets,
    (frame) => frame.includes("Before") && frame.includes("[image: home]"),
  );
  try {
    expect(view.frame).toContain("Before");
    expect(view.frame).toContain("[image: chart]");
    expect(view.frame).toContain("[image: home]");
    expect(loads).toEqual(["/repo/out/chart.png", "~/a.png"]);
  } finally {
    await view.dispose();
  }
});

it("says so when an image cannot be loaded", async () => {
  const { assets } = recordingAssets(async () => {
    throw Error("ENOENT");
  });
  const view = await renderWithAssets(
    "![chart](out/chart.png)\n",
    assets,
    (frame) => frame.includes("unavailable"),
  );
  try {
    expect(view.frame).toContain("[image unavailable: chart]");
  } finally {
    await view.dispose();
  }
});

it("never loads an image by URL, and renders alt text without assets", async () => {
  const { assets, loads } = recordingAssets(() => new Promise(() => {}));
  const remote = await renderWithAssets(
    "![remote](https://example.com/a.png)\n",
    assets,
    (frame) => frame.includes("remote"),
  );
  try {
    expect(remote.frame).toContain("remote");
    expect(remote.frame).not.toContain("[image");
    expect(loads).toEqual([]);
  } finally {
    await remote.dispose();
  }
  const plain = await renderWithAssets(
    "![chart](out/chart.png)\n",
    null,
    (frame) => frame.includes("chart"),
  );
  try {
    expect(plain.frame).toContain("chart");
    expect(plain.frame).not.toContain("[image");
  } finally {
    await plain.dispose();
  }
});

it("replaces the placeholder with the decoded image", async () => {
  const bytes = new Uint8Array(
    await readFile(new URL("../../../docs/screenshot.png", import.meta.url)),
  );
  const { assets } = recordingAssets(async () => bytes);
  const view = await renderWithAssets(
    "Above\n\n![shot](docs/screenshot.png)\n\nBelow\n",
    assets,
    (frame) => frame.includes("Below") && !frame.includes("[image"),
  );
  try {
    expect(view.frame).toContain("Above");
    expect(view.frame).toContain("Below");
    expect(view.frame).not.toContain("[image");
    const lines = view.frame.split("\n");
    const above = lines.findIndex((line) => line.includes("Above"));
    const below = lines.findIndex((line) => line.includes("Below"));
    expect(below - above).toBeGreaterThan(3);
  } finally {
    await view.dispose();
  }
});

it("inside tmux, sends the image to the terminal and draws placeholder cells for it", async () => {
  const bytes = new Uint8Array(
    await readFile(new URL("../../../docs/screenshot.png", import.meta.url)),
  );
  const test = await createTestRenderer({ width: 70, height: 30 });
  // The test renderer has no terminal behind it: stand in for Ghostty behind tmux.
  Object.defineProperty(test.renderer, "capabilities", {
    get: () => ({ multiplexer: "tmux", kitty_graphics: true }),
  });
  const writes: string[] = [];
  const theme = createTheme({});
  const syntaxStyle = createSyntaxStyle(test.renderer, theme);
  const root = createRoot(test.renderer);
  const { assets } = recordingAssets(async () => bytes);
  flushSync(() =>
    root.render(
      <ThemeContext value={{ theme, syntaxStyle }}>
        <PlaceholderImagesContext
          value={createPlaceholderImages((data) => writes.push(data))}
        >
          <MarkdownAssetsContext value={assets}>
            <Markdown
              text={"Above\n\n![shot](docs/screenshot.png)\n\nBelow\n"}
            />
          </MarkdownAssetsContext>
        </PlaceholderImagesContext>
      </ThemeContext>,
    ),
  );
  try {
    for (
      let i = 0;
      i < 50 && !test.captureCharFrame().includes("\u{10EEEE}");
      i++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await test.renderOnce();
    }
    const lines = test.captureCharFrame().split("\n");
    const cells = lines.filter((line) => line.includes("\u{10EEEE}"));
    // 1548x756 px at 8x16 px a cell, limited by the 70-column view.
    expect(cells.length).toBeGreaterThan(10);
    expect(cells.length).toBeLessThanOrEqual(24);
    expect(test.captureCharFrame()).not.toContain("[image");
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain("a=T,U=1");
    const id = /i=(\d+)/.exec(writes[0] ?? "")?.[1];
    flushSync(() => root.render(null));
    await test.renderOnce();
    expect(writes[1]).toContain(`a=d,d=I,i=${id}`);
  } finally {
    await test.dispose();
    syntaxStyle.destroy();
  }
});
