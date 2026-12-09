import { describe, expect, it } from "vitest";
import type {
  AgentFilesPort,
  FileReadOptions,
} from "../../connection/ports.js";
import type { Stroke } from "../input/keymap.js";
import {
  createPreview,
  createPreviewKeys,
  type PreviewTarget,
} from "./preview.js";

function target(
  view: PreviewTarget["view"],
  path = "/repo/docs/README.md",
): PreviewTarget {
  return { agentId: "alpha", link: { path, line: null, col: null }, view };
}

function files(
  result: () => Promise<Uint8Array>,
): AgentFilesPort & { reads: unknown[] } {
  const reads: unknown[] = [];
  return {
    reads,
    async read(agentId: string, path: string, options: FileReadOptions) {
      reads.push({ agentId, path, options });
      return { bytes: await result(), mime: "application/octet-stream" };
    },
  };
}

describe("createPreview", () => {
  it("loads markdown as UTF-8 text with the 2 MB cap", async () => {
    const port = files(async () => new TextEncoder().encode("# Café ✓"));
    const preview = createPreview(port, target("markdown"));
    expect(preview.getSnapshot()).toEqual({ status: "loading" });
    let notified = 0;
    preview.subscribe(() => notified++);
    await preview.load();
    expect(preview.getSnapshot()).toEqual({
      status: "markdown",
      text: "# Café ✓",
    });
    expect(notified).toBe(1);
    expect(port.reads).toEqual([
      {
        agentId: "alpha",
        path: "/repo/docs/README.md",
        options: { maxBytes: 2 * 1024 * 1024 },
      },
    ]);
  });
  it("loads an image's bytes with the 32 MB cap", async () => {
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const port = files(async () => bytes);
    const preview = createPreview(port, target("image", "~/shot.png"));
    await preview.load();
    expect(preview.getSnapshot()).toEqual({ status: "image", bytes });
    expect(port.reads).toEqual([
      {
        agentId: "alpha",
        path: "~/shot.png",
        options: { maxBytes: 32 * 1024 * 1024 },
      },
    ]);
  });
  it("names the size limit when the file is too large", async () => {
    const preview = createPreview(
      files(async () => {
        throw Error("File is too large to display");
      }),
      target("markdown"),
    );
    await preview.load();
    expect(preview.getSnapshot()).toEqual({
      status: "failed",
      message: "README.md is larger than 2 MB",
    });
    const image = createPreview(
      files(async () => {
        throw Error("File is too large to display");
      }),
      target("image", "/repo/big.png"),
    );
    await image.load();
    expect(image.getSnapshot()).toEqual({
      status: "failed",
      message: "big.png is larger than 32 MB",
    });
  });
  it("shows any other read error as is", async () => {
    const preview = createPreview(
      files(async () => {
        throw Error("ENOENT: no such file or directory");
      }),
      target("markdown"),
    );
    await preview.load();
    expect(preview.getSnapshot()).toEqual({
      status: "failed",
      message: "ENOENT: no such file or directory",
    });
  });
  it("ignores a read that finishes after close", async () => {
    let resolve: (bytes: Uint8Array) => void = () => {};
    const preview = createPreview(
      files(
        () =>
          new Promise<Uint8Array>((done) => {
            resolve = done;
          }),
      ),
      target("markdown"),
    );
    let notified = 0;
    preview.subscribe(() => notified++);
    const loading = preview.load();
    preview.close();
    resolve(new TextEncoder().encode("late"));
    await loading;
    expect(preview.getSnapshot()).toEqual({ status: "loading" });
    expect(notified).toBe(0);
  });
  it("reports an image the terminal cannot draw", async () => {
    const preview = createPreview(
      files(async () => new Uint8Array([1, 2, 3])),
      target("image", "/repo/shot.png"),
    );
    await preview.load();
    preview.drawFailed(Error("unknown image format"));
    expect(preview.getSnapshot()).toEqual({
      status: "failed",
      message:
        "Cannot draw shot.png: unknown image format. Press o to open it outside.",
    });
  });
});

function stroke(
  name: string,
  extra: Partial<Stroke> = {},
  sequence = name,
): Stroke {
  return { name, ctrl: false, meta: false, shift: false, sequence, ...extra };
}

describe("createPreviewKeys", () => {
  it("closes, edits and opens outside", () => {
    const keys = createPreviewKeys("markdown");
    expect(keys.key(stroke("q"))).toBe("close");
    expect(keys.key(stroke("escape", {}, "\u001b"))).toBe("close");
    expect(keys.key(stroke("e"))).toBe("edit");
    expect(keys.key(stroke("o"))).toBe("open");
  });
  it("passes e for an image, which has no editor view", () => {
    const keys = createPreviewKeys("image");
    expect(keys.key(stroke("e"))).toBe("pass");
    expect(keys.key(stroke("o"))).toBe("open");
  });
  it("scrolls with vim and paging keys", () => {
    const keys = createPreviewKeys("markdown");
    expect(keys.key(stroke("j"))).toEqual({ scroll: "line", dir: 1 });
    expect(keys.key(stroke("k"))).toEqual({ scroll: "line", dir: -1 });
    expect(keys.key(stroke("down"))).toEqual({ scroll: "line", dir: 1 });
    expect(keys.key(stroke("d", { ctrl: true }, "\u0004"))).toEqual({
      scroll: "half",
      dir: 1,
    });
    expect(keys.key(stroke("u", { ctrl: true }, "\u0015"))).toEqual({
      scroll: "half",
      dir: -1,
    });
    expect(keys.key(stroke("f", { ctrl: true }, "\u0006"))).toEqual({
      scroll: "page",
      dir: 1,
    });
    expect(keys.key(stroke("space", {}, " "))).toEqual({
      scroll: "page",
      dir: 1,
    });
    expect(keys.key(stroke("pageup", {}, ""))).toEqual({
      scroll: "page",
      dir: -1,
    });
    expect(keys.key(stroke("g", { shift: true }, "G"))).toEqual({
      scroll: "edge",
      dir: 1,
    });
    expect(keys.key(stroke("end", {}, ""))).toEqual({
      scroll: "edge",
      dir: 1,
    });
    expect(keys.key(stroke("g"))).toBe("handled");
    expect(keys.key(stroke("g"))).toEqual({ scroll: "edge", dir: -1 });
  });
  it("does not jump to the top for a g followed by another key", () => {
    const keys = createPreviewKeys("markdown");
    expect(keys.key(stroke("g"))).toBe("handled");
    expect(keys.key(stroke("j"))).toEqual({ scroll: "line", dir: 1 });
    expect(keys.key(stroke("g"))).toBe("handled");
  });
  it("passes Cmd and Alt chords and unbound keys", () => {
    const keys = createPreviewKeys("markdown");
    expect(keys.key(stroke("q", { super: true }))).toBe("pass");
    expect(keys.key(stroke("j", { meta: true }))).toBe("pass");
    expect(keys.key(stroke("k", { ctrl: true }, "\u000b"))).toBe("pass");
    expect(keys.key(stroke("i"))).toBe("pass");
  });
});
