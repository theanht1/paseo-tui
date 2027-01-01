import { expect, it } from "vitest";
import {
  type ClipboardReadRunner,
  type ReadResult,
  systemClipboardImage,
} from "./clipboard-image.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const ok = (output: string | Buffer): ReadResult => ({
  kind: "ok",
  output: Buffer.from(output),
});
/** Answers each tool by its name and arguments; other commands are missing. */
function runner(answers: Record<string, ReadResult>): ClipboardReadRunner {
  return {
    async run({ command, args }) {
      const line = [command, ...args].join(" ");
      const found = Object.entries(answers).find(([start]) =>
        line.startsWith(start),
      );
      return found?.[1] ?? { kind: "missing" };
    },
  };
}
const read = (
  platform: NodeJS.Platform,
  answers: Record<string, ReadResult>,
  env: NodeJS.ProcessEnv = {},
) => systemClipboardImage(platform, env, runner(answers)).read();

it.each([
  ["darwin", "osascript"],
  ["win32", "powershell.exe"],
] as const)("reads the image the %s script prints", async (platform, tool) => {
  expect(
    await read(platform, { [tool]: ok(`png:${PNG.toString("base64")}\n`) }),
  ).toEqual({ kind: "image", mimeType: "image/png", bytes: PNG });
  expect(await read(platform, { [tool]: ok("\n") })).toEqual({ kind: "none" });
});

it("gives the path of a file copied in Finder instead of its icon", async () => {
  expect(
    await read("darwin", { osascript: ok("file:/tmp/my shot.png\n") }),
  ).toEqual({ kind: "file", path: "/tmp/my shot.png" });
});

it("asks Wayland and X11 tools for an offered image type, PNG first", async () => {
  expect(
    await read(
      "linux",
      {
        "wl-paste --list-types": ok("text/html\nimage/jpeg\nimage/png\n"),
        "wl-paste --no-newline --type image/png": ok(PNG),
      },
      { WAYLAND_DISPLAY: "wayland-0" },
    ),
  ).toEqual({ kind: "image", mimeType: "image/png", bytes: PNG });
  expect(
    await read("linux", {
      "xclip -selection clipboard -t TARGETS -o": ok("TARGETS\nimage/jpeg\n"),
      "xclip -selection clipboard -t image/jpeg -o": ok(PNG),
    }),
  ).toEqual({ kind: "image", mimeType: "image/jpeg", bytes: PNG });
});

it("tells an empty clipboard from a broken or missing tool", async () => {
  const list = "xclip -selection clipboard -t TARGETS -o";
  expect(await read("linux", { [list]: ok("UTF8_STRING\n") })).toEqual({
    kind: "none",
  });
  expect(
    await read("linux", {
      [list]: {
        kind: "failed",
        message: "Error: target TARGETS not available",
      },
    }),
  ).toEqual({ kind: "none" });
  expect(
    await read("linux", {
      [list]: { kind: "failed", message: "Error: Can't open display: (null)" },
    }),
  ).toEqual({ kind: "failed", message: "Error: Can't open display: (null)" });
  expect(await read("linux", {})).toMatchObject({
    kind: "failed",
    message: expect.stringContaining("install"),
  });
});
