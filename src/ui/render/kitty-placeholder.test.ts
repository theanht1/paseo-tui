import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  createPlaceholderImages,
  PLACEHOLDER_LIMIT,
  placeholderText,
  usesPlaceholders,
} from "./kitty-placeholder.js";

const ESC = "\u001b";

/** The kitty commands inside tmux passthrough wrappers, as control keys and payload. */
function commands(written: string) {
  const out: { keys: Record<string, string>; payload: string }[] = [];
  for (const part of written.split(`${ESC}Ptmux;`).slice(1)) {
    expect(part.endsWith(`${ESC}\\`)).toBe(true);
    const inner = part.slice(0, -2).replaceAll(ESC + ESC, ESC);
    expect(inner.startsWith(`${ESC}_G`)).toBe(true);
    expect(inner.endsWith(`${ESC}\\`)).toBe(true);
    const [control = "", payload = ""] = inner.slice(3, -2).split(";");
    out.push({
      keys: Object.fromEntries(
        control.split(",").map((pair) => pair.split("=") as [string, string]),
      ),
      payload,
    });
  }
  return out;
}

describe("placeholderText", () => {
  it("gives every cell its own row and column mark", () => {
    const lines = placeholderText(3, 2).split("\n");
    expect(lines).toHaveLength(2);
    const cells = (line: string) =>
      [...line].map((char) => char.codePointAt(0)?.toString(16));
    expect(cells(lines[0] ?? "")).toEqual([
      "10eeee",
      "305",
      "305",
      "10eeee",
      "305",
      "30d",
      "10eeee",
      "305",
      "30e",
    ]);
    expect(cells(lines[1] ?? "").slice(0, 3)).toEqual(["10eeee", "30d", "305"]);
  });

  it("stops at the number of marks the protocol has", () => {
    const lines = placeholderText(400, 400).split("\n");
    expect(lines).toHaveLength(PLACEHOLDER_LIMIT);
    expect([...(lines[0] ?? "")]).toHaveLength(PLACEHOLDER_LIMIT * 3);
  });
});

describe("usesPlaceholders", () => {
  const tmux = { multiplexer: "tmux", kitty_graphics: false } as const;
  it("wants tmux with a terminal behind it that answered or was detected", () => {
    expect(usesPlaceholders(tmux, true)).toBe(true);
    expect(usesPlaceholders({ ...tmux, kitty_graphics: true }, false)).toBe(
      true,
    );
    expect(usesPlaceholders(tmux, false)).toBe(false);
    expect(usesPlaceholders({ ...tmux, multiplexer: "none" }, true)).toBe(
      false,
    );
    expect(usesPlaceholders(null, true)).toBe(false);
  });
  it("lets a forced protocol overrule detection either way", () => {
    expect(usesPlaceholders({ ...tmux, image_protocol: "kitty" }, false)).toBe(
      true,
    );
    expect(usesPlaceholders({ ...tmux, image_protocol: "blocks" }, true)).toBe(
      false,
    );
  });
});

describe("the graphics query", () => {
  it("asks through tmux and believes only an OK for its own image", () => {
    let written = "";
    const images = createPlaceholderImages((data) => {
      written += data;
    });
    images.ask();
    const [query] = commands(written);
    expect(query?.keys).toMatchObject({ a: "q", s: "1", v: "1" });
    const id = query?.keys.i;
    expect(images.answered).toBe(false);
    // Keys, another program's answer, and a refusal leave it unanswered.
    expect(images.reply("x")).toBe(false);
    expect(images.reply(`${ESC}_Gi=31337;OK${ESC}\\`)).toBe(false);
    expect(images.reply(`${ESC}_Gi=${id};ENOTSUPPORTED${ESC}\\`)).toBe(true);
    expect(images.answered).toBe(false);
    expect(images.reply(`${ESC}_Gi=${id};OK${ESC}\\`)).toBe(true);
    expect(images.answered).toBe(true);
  });
});

describe("createPlaceholderImages", () => {
  const pixels = {
    data: Uint8Array.from({ length: 4 * 4 * 4 }, (_, index) => index),
    width: 4,
    height: 4,
  };

  it("sends compressed pixels as a virtual placement through tmux", () => {
    let written = "";
    const images = createPlaceholderImages((data) => {
      written += data;
    });
    const shown = images.show(pixels, 10, 5);
    const sent = commands(written);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.keys).toEqual({
      a: "T",
      U: "1",
      q: "2",
      f: "32",
      o: "z",
      s: "4",
      v: "4",
      c: "10",
      r: "5",
      i: "1",
      m: "0",
    });
    expect(
      new Uint8Array(
        inflateSync(Buffer.from(sent[0]?.payload ?? "", "base64")),
      ),
    ).toEqual(pixels.data);
    expect(shown.colorIndex).toBe(1);
    expect(shown.text).toBe(placeholderText(10, 5));
  });

  it("splits a large image into chunks of at most 4096 payload bytes", () => {
    let written = "";
    const images = createPlaceholderImages((data) => {
      written += data;
    });
    // Random bytes do not compress, so the payload needs several chunks.
    const data = Uint8Array.from({ length: 100 * 100 * 4 }, () =>
      Math.floor(Math.random() * 256),
    );
    images.show({ data, width: 100, height: 100 }, 20, 10);
    const sent = commands(written);
    expect(sent.length).toBeGreaterThan(2);
    expect(sent.every((command) => command.payload.length <= 4096)).toBe(true);
    expect(sent.map((command) => command.keys.m)).toEqual([
      ...sent.slice(1).map(() => "1"),
      "0",
    ]);
    expect(sent[1]?.keys).toEqual({ m: sent.length > 2 ? "1" : "0" });
    expect(
      new Uint8Array(
        inflateSync(
          Buffer.from(
            sent.map((command) => command.payload).join(""),
            "base64",
          ),
        ),
      ),
    ).toEqual(data);
  });

  it("gives each image its own id and deletes it on release, once", () => {
    const writes: string[] = [];
    const images = createPlaceholderImages((data) => writes.push(data));
    const first = images.show(pixels, 2, 2);
    const second = images.show(pixels, 2, 2);
    expect(second.colorIndex).toBe(2);
    writes.length = 0;
    first.release();
    first.release();
    expect(commands(writes.join("")).map((command) => command.keys)).toEqual([
      { a: "d", d: "I", i: "1", q: "2" },
    ]);
  });

  it("reuses palette ids after 255 images", () => {
    const images = createPlaceholderImages(() => {});
    const ids = Array.from(
      { length: 256 },
      () => images.show(pixels, 1, 1).colorIndex,
    );
    expect(ids[254]).toBe(255);
    expect(ids[255]).toBe(1);
  });
});
