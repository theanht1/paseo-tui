import type { EditorTerminal } from "../file-links/editor-terminal.js";

/** Where a prompt being edited lives on the daemon host: present on macOS and Linux alike. */
export const PROMPT_DIR = "/tmp";
export function promptFileName(id: string): string {
  return `paseo-tui-prompt-${id}.md`;
}

/**
 * `$1` the file, `$2` the prompt, `$3` the editor command (it may carry arguments).
 * The file is private; an editor that exits with an error leaves none, so nothing is read back.
 */
const SCRIPT =
  'umask 077; printf %s "$2" > "$1" && { eval "$3 \\"\\$1\\"" || rm -f "$1"; }';

/**
 * A terminal on the daemon host that edits `text` in `editor`, for a prompt edited inside
 * a pane. The prompt travels as an argument, so quotes and newlines need no escaping.
 */
export function promptEditorTerminal(
  editor: string,
  path: string,
  text: string,
): EditorTerminal {
  return {
    name: "Prompt",
    command: "sh",
    args: ["-c", SCRIPT, "sh", path, text, editor],
  };
}

/** The prompt after editing: what was saved without trailing newlines, or the original when nothing was. */
export function editedPrompt(original: string, saved: string | null): string {
  return saved === null ? original : saved.replace(/\n+$/, "");
}
