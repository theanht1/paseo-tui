import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { decodePasteBytes, type TextareaRenderable } from "@opentui/core";
import {
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CompletionPort, MessageExtras } from "../../connection/ports.js";
import type { AgentQueue } from "../../state/agent-queue.js";
import type { TimelineStore } from "../../state/timeline-store.js";
import { pastedImage } from "../attachments/local-files.js";
import type { AgentAttachments } from "../attachments/prompt-attachments.js";
import { useKeyOwner } from "../input/key-router.js";
import {
  backgroundProp,
  foregroundProp,
  ThemeContext,
} from "../render/theme.js";
import { useStore } from "../use-store.js";
import { fitInput } from "./input-rows.js";
import {
  CLOSED_COMPLETIONS,
  createCompletionStore,
} from "./prompt-completion.js";
import {
  type DraftChange,
  type PromptDrafts,
  withEdited,
} from "./prompt-drafts.js";
import {
  type RecallState,
  recall,
  START,
  sentPrompts,
} from "./prompt-history.js";

const VISIBLE_ITEMS = 8;
const MAX_INPUT_ROWS = 6;

export interface PromptControls {
  /** Changes the text, or the agent's draft should the prompt have just left. */
  change(edit: DraftChange): void;
}
interface PromptInputProps {
  controls?: Ref<PromptControls>;
  store: TimelineStore;
  focused: boolean;
  name: string;
  agentId: string;
  cwd: string;
  drafts: PromptDrafts;
  attachments: AgentAttachments;
  completions?: CompletionPort;
  editPrompt?(text: string): Promise<string>;
  editRequest?: number;
  /** Takes what is sent while a turn runs; without it, Enter always sends. */
  queue?: AgentQueue | undefined;
  /** The send-now key's label, for the placeholder while a turn runs. */
  queueKey?: string | null;
  /** Says in the status bar why the queue refused a request. */
  onNotice(text: string): void;
  /** Sends every message of the paused queue. */
  onResume(): Promise<void>;
  onClose(): void;
}
export function PromptInput({
  controls,
  store,
  focused,
  name,
  agentId,
  cwd,
  drafts,
  attachments,
  completions,
  editPrompt,
  editRequest = 0,
  queue,
  queueKey = null,
  onNotice,
  onResume,
  onClose,
}: PromptInputProps) {
  const editor = useRef<TextareaRenderable>(null);
  const focusedRef = useRef(focused);
  focusedRef.current = focused;
  const [restored] = useState(() => drafts.get(agentId));
  const recalled = useRef<RecallState>(START);
  const [sending, setSending] = useState(false);
  const [editing, setEditing] = useState(false);
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeContext required");
  const { theme } = context;
  const completion = useMemo(
    () =>
      completions
        ? createCompletionStore(completions, {
            source: { kind: "agent", agentId },
            cwd,
          })
        : null,
    [completions, agentId, cwd],
  );
  useEffect(() => () => completion?.close(), [completion]);
  const popup = useStore(completion ?? CLOSED_COMPLETIONS);
  const [wrappedRows, setWrappedRows] = useState(1);
  // A focused prompt always keeps two rows, even when empty.
  const inputHeight = Math.max(wrappedRows, focused ? 2 : 1);
  function measure() {
    const current = editor.current;
    if (current) setWrappedRows(fitInput(current, MAX_INPUT_ROWS));
  }
  function sync() {
    measure();
    const current = editor.current;
    if (!current) return;
    drafts.record(agentId, {
      text: current.plainText,
      cursor: current.cursorOffset,
    });
    completion?.update(
      current.plainText,
      current.getTextRange(0, current.cursorOffset).length,
    );
  }
  useEffect(() => {
    if (restored && editor.current)
      editor.current.cursorOffset = restored.cursor;
  }, [restored]);
  function replace(text: string, cursor: number) {
    const current = editor.current;
    if (!current) return;
    current.replaceText(text);
    current.cursorOffset = cursor;
    sync();
  }
  /** Replaces the text and puts the cursor after `before`, its start. */
  function replaceAfter(text: string, before: string) {
    const current = editor.current;
    if (current) replace(text, current.editBuffer.measureText(before));
  }
  /** Changes that wait for the file editor, whose text replaces the prompt. */
  const held = useRef<DraftChange[] | null>(null);
  /** Changes the text here, or wherever the agent's prompt is once this one is gone. */
  function change(edit: DraftChange) {
    if (held.current) {
      held.current.push(edit);
      return;
    }
    const current = editor.current;
    if (!current) {
      drafts.change(agentId, edit);
      return;
    }
    const draft = { text: current.plainText, cursor: current.cursorOffset };
    const next = edit(draft, (text) => current.editBuffer.measureText(text));
    if (next !== draft) replace(next.text, next.cursor);
  }
  const changeRef = useRef(change);
  changeRef.current = change;
  const apply = useCallback((edit: DraftChange) => changeRef.current(edit), []);
  useLayoutEffect(
    () => drafts.attach(agentId, apply),
    [drafts, agentId, apply],
  );
  useImperativeHandle(controls, () => ({ change }));
  function accept(index?: number) {
    const result = completion?.accept(index);
    if (result) replaceAfter(result.text, result.text.slice(0, result.cursor));
  }
  async function openEditor() {
    const current = editor.current;
    // The editor must not open on text that is being sent.
    if (!current || !editPrompt || drafts.pending(agentId, "submit")) return;
    setEditing(true);
    const original = current.plainText;
    const waiting: DraftChange[] = [];
    held.current = waiting;
    try {
      const text = await editPrompt(original);
      waiting.unshift((draft, measure) =>
        withEdited(draft, original, text, measure),
      );
    } finally {
      held.current = null;
      for (const edit of waiting) change(edit);
      setEditing(false);
    }
  }
  const handledEdit = useRef(editRequest);
  const openEditorRef = useRef(openEditor);
  openEditorRef.current = openEditor;
  useEffect(() => {
    if (!focused || editRequest <= handledEdit.current) return;
    handledEdit.current = editRequest;
    void openEditorRef.current();
  }, [focused, editRequest]);
  /** Up/Ctrl-P and Down/Ctrl-N step through sent prompts until the user edits the input. */
  function recallPrompt(key: {
    name: string;
    ctrl: boolean;
    meta: boolean;
    shift: boolean;
  }): boolean {
    if (key.meta || key.shift) return false;
    const direction =
      (key.name === "up" && !key.ctrl) || (key.ctrl && key.name === "p")
        ? "older"
        : (key.name === "down" && !key.ctrl) || (key.ctrl && key.name === "n")
          ? "newer"
          : null;
    const current = editor.current;
    if (!direction || !current) return false;
    const step = recall(
      sentPrompts(store.getSnapshot().rows),
      recalled.current,
      current.plainText,
      direction,
    );
    if (!step) return false;
    recalled.current = step.state;
    replaceAfter(step.text, step.text);
    return true;
  }
  async function attachPasted(path: string, text: string) {
    const problem = await attachments.attachFile(path);
    if (!problem) return;
    onNotice(problem);
    editor.current?.insertText(text);
  }
  useKeyOwner(focused && !sending, (key) => {
    if (key.name === "backspace" && editor.current?.plainText === "")
      return attachments.removeLast();
    if (key.ctrl && key.name === "g" && editPrompt) {
      void openEditor();
      return true;
    }
    if (popup.kind !== "open" || !completion) return recallPrompt(key);
    if (key.name === "down" || (key.ctrl && key.name === "n")) {
      completion.move(1);
      return true;
    }
    if (key.name === "up" || (key.ctrl && key.name === "p")) {
      completion.move(-1);
      return true;
    }
    if (key.name === "escape") {
      completion.dismiss();
      return true;
    }
    if (
      (key.name === "tab" || key.name === "return") &&
      !key.shift &&
      popup.items.length
    ) {
      accept();
      return true;
    }
    return false;
  });
  const turn = useStore(store).turn.kind;
  const busy = turn === "running" || turn === "stopping";
  async function send() {
    const text = editor.current?.plainText ?? "";
    if (drafts.pending(agentId)) return;
    const { items, attaching } = attachments.getSnapshot();
    const unconfirmed = queue?.unconfirmed(text, items, drafts.texts(agentId));
    if (unconfirmed) {
      const result = await drafts.track(agentId, "submit", unconfirmed.retry);
      if (result.kind === "failed")
        onNotice(`Still not confirmed: ${result.message}`);
      return;
    }
    if (attaching) {
      onNotice("Still attaching; press Enter again once it is done");
      return;
    }
    const turnKind = store.getSnapshot().turn.kind;
    const queueing =
      queue && (turnKind === "running" || turnKind === "stopping")
        ? queue
        : null;
    const again = drafts.unsure(agentId, text, items);
    if (again) {
      const { extras, since } = again;
      let arrived = store.arrived(extras.messageId);
      if (!arrived && queueing) {
        // The turn may be this very prompt's, whose row is not loaded.
        const found = await drafts.track(agentId, "submit", () =>
          queueing.has(extras.messageId, since),
        );
        if (found.kind === "failed") {
          onNotice(`Could not check for your prompt: ${found.message}`);
          return;
        }
        arrived = found.has;
      }
      if (arrived) {
        drafts.removeUnsure(agentId, again);
        drafts.accepted(agentId, text, apply);
        attachments.remove(items);
        store.clearActionError();
        onNotice(`${name} already has that prompt`);
        return;
      }
    }
    const prepare = items.length ? () => attachments.prepare(items) : undefined;
    if (!text.trim() && !prepare) {
      const waiting = queue?.getSnapshot();
      if (!queue || !waiting?.paused || waiting.error || !waiting.items.length)
        return;
      await drafts.track(agentId, "submit", onResume);
      return;
    }
    if (queueing) {
      // Typing goes on while the host accepts the message; only Enter waits.
      let result = await drafts.track(agentId, "submit", () =>
        queueing.enqueue(text, prepare, items),
      );
      if (result.kind === "unanswered") {
        onNotice(result.message);
        result = await result.settled;
        if (result.kind === "done")
          onNotice("The host has your message after all");
      }
      if (result.kind === "failed") onNotice(`Not queued: ${result.message}`);
      else {
        drafts.accepted(agentId, text, apply);
        attachments.remove(items);
      }
      return;
    }
    setSending(true);
    let extras: MessageExtras | null = again?.extras ?? null;
    const since =
      again?.since ??
      store.getSnapshot().rows.at(-1)?.timestamp ??
      new Date(0).toISOString();
    const failure = await drafts
      .track(agentId, "submit", () =>
        store.send(text, async () => {
          extras ??= (await prepare?.()) ?? {
            messageId: randomUUID(),
            attachments: [],
          };
          return extras;
        }),
      )
      .finally(() => setSending(false));
    if (failure?.unanswered && extras)
      drafts.addUnsure(agentId, { text, attached: items, extras, since });
    if (failure === null) {
      if (again) drafts.removeUnsure(agentId, again);
      drafts.accepted(agentId, text, apply);
      attachments.remove(items);
      // By now the user may be typing somewhere else.
      if (editor.current && focusedRef.current) onClose();
    } else if (
      // The timeline that would show it has left the screen, or was replaced.
      !editor.current ||
      store.getSnapshot().lastActionError !== failure.message
    )
      onNotice(
        failure.unanswered || again
          ? `Sending to ${name}: ${failure.message}`
          : `Not sent to ${name}: ${failure.message}`,
      );
  }
  const open = focused && popup.kind === "open" ? popup : null;
  const first = open
    ? Math.max(
        0,
        Math.min(
          open.index - VISIBLE_ITEMS + 1,
          open.items.length - VISIBLE_ITEMS,
        ),
      )
    : 0;
  const shown = open ? open.items.slice(first, first + VISIBLE_ITEMS) : [];
  const status = open
    ? open.error
      ? `! ${open.error}`
      : open.items.length
        ? null
        : open.loading
          ? "Loading…"
          : open.trigger.kind === "slash"
            ? "No matching commands"
            : "No matching files"
    : null;
  const popupHeight = open ? shown.length + (status ? 1 : 0) + 2 : 0;
  return (
    <box
      flexDirection="column"
      flexShrink={0}
      height={inputHeight + (focused ? 1 : 0) + popupHeight}
    >
      {open ? (
        <box
          id="prompt-completions"
          height={popupHeight}
          flexShrink={0}
          flexDirection="column"
          border
          borderColor={foregroundProp(theme.accent)}
          backgroundColor={backgroundProp(theme.codeBg)}
          title={
            open.trigger.kind === "slash"
              ? "Commands · ↑↓ Tab/Enter Esc"
              : "Files · ↑↓ Tab/Enter Esc"
          }
        >
          {shown.map((item, offset) => {
            const index = first + offset;
            const selected = index === open.index;
            return (
              <text
                key={item.value}
                id={`completion:${index}`}
                height={1}
                wrapMode="none"
                fg={foregroundProp(selected ? theme.accent : theme.fg)}
                bg={backgroundProp(selected ? theme.selectionBg : theme.codeBg)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  accept(index);
                }}
              >
                {selected ? "› " : "  "}
                {item.label}
                {item.detail ? (
                  <span fg={foregroundProp(theme.muted)}>
                    {`  ${item.detail}`}
                  </span>
                ) : null}
              </text>
            );
          })}
          {status ? (
            <text
              height={1}
              fg={foregroundProp(open.error ? theme.error : theme.muted)}
            >
              {status}
            </text>
          ) : null}
        </box>
      ) : null}
      {sending ? <text fg={foregroundProp(theme.fg)}>Sending…</text> : null}
      {editing ? (
        <text fg={foregroundProp(theme.muted)}>
          Editing in the file editor…
        </text>
      ) : null}
      <textarea
        ref={editor}
        initialValue={restored?.text ?? ""}
        height={inputHeight}
        focused={focused && !sending && !editing}
        onSizeChange={measure}
        placeholder={
          focused && busy && queue?.supported
            ? `Message ${name}…  (Enter queues${queueKey ? ` · ${queueKey} send now` : ""})`
            : focused
              ? `Message ${name}…  (/ commands · @ files · Ctrl-G editor)`
              : `Press i or a to message ${name}…  (/ commands · @ files · Ctrl-G editor)`
        }
        textColor={foregroundProp(theme.fg)}
        focusedTextColor={foregroundProp(theme.fg)}
        focusedBackgroundColor={backgroundProp(theme.codeBg)}
        placeholderColor={foregroundProp(theme.muted)}
        backgroundColor={backgroundProp(theme.codeBg)}
        keyBindings={[
          { name: "return", action: "submit" },
          { name: "return", shift: true, action: "newline" },
          { name: "j", ctrl: true, action: "newline" },
        ]}
        onContentChange={sync}
        onCursorChange={sync}
        onSubmit={() => void send()}
        onPaste={(event) => {
          const text = decodePasteBytes(event.bytes);
          const path = pastedImage(text, homedir());
          if (!path) return;
          event.preventDefault();
          void attachPasted(path, text);
        }}
      />
    </box>
  );
}
