import { spawn } from "node:child_process";
import type { ClipboardCommand } from "../copy/clipboard.js";

export type ClipboardImage =
  | { kind: "image"; mimeType: string; bytes: Uint8Array }
  /** A file copied in the file manager. */
  | { kind: "file"; path: string }
  | { kind: "none" }
  | { kind: "failed"; message: string };
/** The clipboard of the machine running the TUI. */
export interface ClipboardImages {
  read(): Promise<ClipboardImage>;
}
export type ReadResult =
  | { kind: "ok"; output: Buffer }
  | { kind: "missing" }
  | { kind: "failed"; message: string };
export interface ClipboardReadRunner {
  run(command: ClipboardCommand): Promise<ReadResult>;
}

/** Both scripts print `png:<base64>`, or nothing when the clipboard holds no image. */
const MAC_SCRIPT = `
ObjC.import("AppKit");
const board = $.NSPasteboard.generalPasteboard;
const file = board.stringForType("public.file-url");
let png = board.dataForType("public.png");
if (png.isNil()) {
  const tiff = board.dataForType("public.tiff");
  if (!tiff.isNil())
    png = $.NSBitmapImageRep.imageRepWithData(tiff)
      .representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
}
// A copied file also offers its icon as an image, so the file comes first.
!file.isNil()
  ? "file:" + ObjC.unwrap($.NSURL.URLWithString(file).path)
  : png.isNil()
    ? ""
    : "png:" + ObjC.unwrap(png.base64EncodedStringWithOptions(0));
`;
const WINDOWS_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$image = [System.Windows.Forms.Clipboard]::GetImage()
if ($image) {
  $stream = New-Object System.IO.MemoryStream
  $image.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
  [Console]::Out.Write("png:" + [Convert]::ToBase64String($stream.ToArray()))
}
`;
const NONE: ClipboardImage = { kind: "none" };
function parseScript(output: string): ClipboardImage {
  const text = output.replace(/\r?\n$/, "");
  if (text.startsWith("file:")) return { kind: "file", path: text.slice(5) };
  if (!text.startsWith("png:")) return NONE;
  return {
    kind: "image",
    mimeType: "image/png",
    bytes: Buffer.from(text.slice(4), "base64"),
  };
}
const SCRIPTS: Partial<Record<NodeJS.Platform, ClipboardCommand>> = {
  darwin: {
    command: "osascript",
    args: ["-l", "JavaScript", "-e", MAC_SCRIPT],
  },
  win32: {
    command: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-STA", "-Command", WINDOWS_SCRIPT],
  },
};

const IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/tiff",
];
/** What the Linux tools say when nothing is copied. */
const NOTHING_COPIED = /nothing is copied|no selection|not available/i;
interface LinuxTool {
  list: ClipboardCommand;
  read(type: string): ClipboardCommand;
}
const WAYLAND: LinuxTool = {
  list: { command: "wl-paste", args: ["--list-types"] },
  read: (type) => ({
    command: "wl-paste",
    args: ["--no-newline", "--type", type],
  }),
};
function xclip(type: string): ClipboardCommand {
  return {
    command: "xclip",
    args: ["-selection", "clipboard", "-t", type, "-o"],
  };
}
const X11: LinuxTool = { list: xclip("TARGETS"), read: xclip };

export function systemClipboardImage(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  runner: ClipboardReadRunner,
): ClipboardImages {
  async function readLinux(): Promise<ClipboardImage> {
    for (const tool of env.WAYLAND_DISPLAY ? [WAYLAND, X11] : [X11]) {
      const listed = await runner.run(tool.list);
      if (listed.kind === "missing") continue;
      if (listed.kind === "failed")
        return NOTHING_COPIED.test(listed.message) ? NONE : listed;
      const offered = new Set(listed.output.toString().split(/\s+/));
      const mimeType = IMAGE_TYPES.find((type) => offered.has(type));
      if (!mimeType) return NONE;
      const image = await runner.run(tool.read(mimeType));
      if (image.kind === "ok")
        return { kind: "image", mimeType, bytes: image.output };
      if (image.kind === "failed") return image;
    }
    return {
      kind: "failed",
      message: "no clipboard tool found: install wl-clipboard or xclip",
    };
  }
  return {
    async read() {
      const script = SCRIPTS[platform];
      if (!script) return readLinux();
      const result = await runner.run(script);
      if (result.kind === "ok") return parseScript(result.output.toString());
      return result.kind === "failed"
        ? result
        : { kind: "failed", message: `${script.command} is missing` };
    },
  };
}

const READ_TIMEOUT_MS = 10_000;
/** Runs the tool without a shell and collects what it prints. */
export const nodeClipboardReadRunner: ClipboardReadRunner = {
  run({ command, args }) {
    return new Promise((resolve) => {
      const child = spawn(command, args, {
        stdio: ["ignore", "pipe", "pipe"],
        // The prompt can't be sent while an image is being read.
        timeout: READ_TIMEOUT_MS,
      });
      const output: Buffer[] = [];
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      child.once("error", (error: NodeJS.ErrnoException) =>
        resolve(
          error.code === "ENOENT"
            ? { kind: "missing" }
            : { kind: "failed", message: `${command}: ${error.message}` },
        ),
      );
      child.once("close", (code) =>
        resolve(
          code === 0
            ? { kind: "ok", output: Buffer.concat(output) }
            : {
                kind: "failed",
                message:
                  stderr.trim() ||
                  `${command} exited with ${code ?? "a signal"}`,
              },
        ),
      );
    });
  },
};
