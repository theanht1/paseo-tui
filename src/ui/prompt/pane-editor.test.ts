import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import {
  editedPrompt,
  PROMPT_DIR,
  promptEditorTerminal,
  promptFileName,
} from "./pane-editor.js";

const run = promisify(execFile);
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});
/** Runs the terminal's command as the daemon would; returns the file it leaves, or null. */
async function edit(editor: string, text: string) {
  const dir = await mkdtemp(join(tmpdir(), "paseo tui prompt-"));
  dirs.push(dir);
  const path = join(dir, "my prompt.md");
  const terminal = promptEditorTerminal(editor, path, text);
  await run(terminal.command, terminal.args);
  const saved = await readFile(path, "utf8").catch(() => null);
  return { path, saved };
}

it("writes the prompt to the file and keeps what the editor saved", async () => {
  // An editor command with arguments, as the fileEditor setting allows.
  const { saved } = await edit("sed -i.bak s/hello/bye/", "hello world");
  expect(saved).toBe("bye world");
});

it("hands the editor the prompt untouched, whatever it contains", async () => {
  const text = 'it\'s $HOME `date` "quoted"\n-n second line\n\tdone %s';
  expect((await edit("true", text)).saved).toBe(text);
});

it("leaves no file when the editor exits with an error", async () => {
  expect((await edit("false", "draft")).saved).toBeNull();
});

it("keeps the prompt file private to the user", async () => {
  const { path } = await edit("true", "secret");
  expect((await stat(path)).mode & 0o077).toBe(0);
});

it("names the terminal and a unique file under /tmp", () => {
  expect(promptEditorTerminal("vim", "/tmp/x.md", "t").name).toBe("Prompt");
  expect(PROMPT_DIR).toBe("/tmp");
  expect(promptFileName("abc")).toBe("paseo-tui-prompt-abc.md");
});

it("takes the saved text without its trailing newlines, or the original when nothing was saved", () => {
  expect(editedPrompt("old", "new text\n\n")).toBe("new text");
  expect(editedPrompt("old", null)).toBe("old");
  expect(editedPrompt("old", "")).toBe("");
});
