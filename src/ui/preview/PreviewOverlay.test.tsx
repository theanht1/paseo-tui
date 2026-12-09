import { readFile } from "node:fs/promises";
import { createTestRenderer } from "@opentui/core/testing";
import { createRoot, flushSync } from "@opentui/react";
import { expect, it } from "vitest";
import type { AgentFilesPort } from "../../connection/ports.js";
import { createImageCache, ImageCacheContext } from "../render/image-cache.js";
import {
  createPlaceholderImages,
  PlaceholderImagesContext,
} from "../render/kitty-placeholder.js";
import {
  createSyntaxStyle,
  createTheme,
  ThemeContext,
} from "../render/theme.js";
import { PreviewOverlay } from "./PreviewOverlay.js";
import type { PreviewTarget } from "./preview.js";

async function mount(
  target: PreviewTarget,
  read: AgentFilesPort["read"],
  until: string,
  /** Stands in for Ghostty behind tmux and records what is sent to it. */
  tmux?: string[],
) {
  const test = await createTestRenderer({ width: 70, height: 20 });
  if (tmux)
    Object.defineProperty(test.renderer, "capabilities", {
      get: () => ({ multiplexer: "tmux", kitty_graphics: true }),
    });
  const theme = createTheme({});
  const syntaxStyle = createSyntaxStyle(test.renderer, theme);
  const events: string[] = [];
  flushSync(() =>
    createRoot(test.renderer).render(
      <ThemeContext value={{ theme, syntaxStyle }}>
        <PlaceholderImagesContext
          value={
            tmux ? createPlaceholderImages((data) => tmux.push(data)) : null
          }
        >
          <PreviewOverlay
            target={target}
            files={{ read }}
            onClose={() => events.push("close")}
            onEdit={() => events.push("edit")}
            onOpen={() => events.push("open")}
          />
        </PlaceholderImagesContext>
      </ThemeContext>,
    ),
  );
  // Highlighted blocks such as headings appear after an asynchronous parse.
  for (let i = 0; i < 50 && !test.captureCharFrame().includes(until); i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await test.renderOnce();
  }
  const frame = test.captureCharFrame();
  return {
    test,
    frame,
    events,
    dispose: async () => {
      await test.dispose();
      syntaxStyle.destroy();
    },
  };
}

const markdown: PreviewTarget = {
  agentId: "alpha",
  link: { path: "/repo/README.md", line: null, col: null },
  view: "markdown",
};
const text =
  "# Release notes\n\n| Name | Value |\n| --- | --- |\n| cell | result |\n";

it("renders a markdown file's heading and table", async () => {
  const view = await mount(
    markdown,
    async () => ({ bytes: new TextEncoder().encode(text), mime: "text/md" }),
    "Release notes",
  );
  try {
    for (const word of ["/repo/README.md", "Release notes", "cell", "Name"])
      expect(view.frame).toContain(word);
    expect(view.frame).toContain("e edit");
    expect(view.frame).not.toContain("# Release");
    expect(view.frame).not.toContain("| ---");
  } finally {
    await view.dispose();
  }
});

it("shows why a read failed", async () => {
  const view = await mount(
    markdown,
    async () => {
      throw Error("ENOENT: no such file or directory");
    },
    "ENOENT",
  );
  try {
    expect(view.frame).toContain("ENOENT: no such file or directory");
  } finally {
    await view.dispose();
  }
});

it("closes on q, edits on e and opens outside on o", async () => {
  const view = await mount(
    markdown,
    async () => ({ bytes: new TextEncoder().encode(text), mime: "text/md" }),
    "result",
  );
  try {
    for (const key of ["q", "e", "o"]) {
      view.test.mockInput.pressKey(key);
      await view.test.renderOnce();
    }
    expect(view.events).toEqual(["close", "edit", "open"]);
  } finally {
    await view.dispose();
  }
});

it("says so when an image cannot be drawn", async () => {
  const view = await mount(
    {
      agentId: "alpha",
      link: { path: "/repo/shot.png", line: null, col: null },
      view: "image",
    },
    async () => ({ bytes: new Uint8Array([1, 2, 3, 4]), mime: "image/png" }),
    "Cannot draw",
  );
  try {
    expect(view.frame).toContain("Cannot draw shot.png");
    expect(view.frame).not.toContain("e edit");
    view.test.mockInput.pressKey("e");
    view.test.mockInput.pressKey("o");
    await view.test.renderOnce();
    expect(view.events).toEqual(["open"]);
  } finally {
    await view.dispose();
  }
});

it("loads an image in the markdown relative to the file, for the target's agent", async () => {
  const reads: [string, string][] = [];
  const read: AgentFilesPort["read"] = async (agentId, path) => {
    reads.push([agentId, path]);
    if (path === "/repo/docs/notes.md")
      return {
        bytes: new TextEncoder().encode("Notes\n\n![chart](out/chart.png)\n"),
        mime: "text/markdown",
      };
    return new Promise(() => {});
  };
  const test = await createTestRenderer({ width: 70, height: 20 });
  const theme = createTheme({});
  const syntaxStyle = createSyntaxStyle(test.renderer, theme);
  flushSync(() =>
    createRoot(test.renderer).render(
      <ThemeContext value={{ theme, syntaxStyle }}>
        <ImageCacheContext value={createImageCache({ read })}>
          <PreviewOverlay
            target={{
              agentId: "beta",
              link: { path: "/repo/docs/notes.md", line: null, col: null },
              view: "markdown",
            }}
            files={{ read }}
            onClose={() => {}}
            onEdit={() => {}}
            onOpen={() => {}}
          />
        </ImageCacheContext>
      </ThemeContext>,
    ),
  );
  try {
    for (
      let i = 0;
      i < 50 && !test.captureCharFrame().includes("[image: chart]");
      i++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await test.renderOnce();
    }
    expect(test.captureCharFrame()).toContain("[image: chart]");
    expect(reads).toEqual([
      ["beta", "/repo/docs/notes.md"],
      ["beta", "/repo/docs/out/chart.png"],
    ]);
  } finally {
    await test.dispose();
    syntaxStyle.destroy();
  }
});

it("inside tmux, fills the overlay with placeholder cells for the image", async () => {
  const bytes = new Uint8Array(
    await readFile(new URL("../../../docs/screenshot.png", import.meta.url)),
  );
  const sent: string[] = [];
  const view = await mount(
    {
      agentId: "alpha",
      link: { path: "/repo/shot.png", line: null, col: null },
      view: "image",
    },
    async () => ({ bytes, mime: "image/png" }),
    "\u{10EEEE}",
    sent,
  );
  try {
    const rows = view.frame
      .split("\n")
      .filter((line) => line.includes("\u{10EEEE}"));
    // A 68x17 box; 1548x756 px at 8x16 px a cell is about 4:1 in cells.
    expect(rows).toHaveLength(17);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/c=\d+,r=17/);
  } finally {
    await view.dispose();
  }
});
