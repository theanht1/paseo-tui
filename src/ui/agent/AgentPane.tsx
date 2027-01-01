import type { PaseoAgent } from "@getpaseo/client";
import {
  type BaseRenderable,
  type BoxRenderable,
  TextareaRenderable,
} from "@opentui/core";
import {
  type Ref,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CompletionPort } from "../../connection/ports.js";
import {
  type AgentQueue,
  type AgentQueueSnapshot,
  NO_LONGER_QUEUED,
  type QueueResult,
  type TakeResult,
  type Unanswered,
} from "../../state/agent-queue.js";
import type { TimelineStore } from "../../state/timeline-store.js";
import { AttachmentRow } from "../attachments/AttachmentRow.js";
import type { PromptAttachments } from "../attachments/prompt-attachments.js";
import { BackgroundWorkPill } from "../background-work/BackgroundWorkPill.js";
import type { BackgroundWorkPillView } from "../background-work/background-work.js";
import type { CopyEffect } from "../copy/copy-mode.js";
import type { Action, Mode, Stroke } from "../input/keymap.js";
import {
  PermissionPrompt,
  permissionLines,
} from "../permission/PermissionPrompt.js";
import {
  type Focus,
  watchPermissions,
} from "../permission/permission-focus.js";
import { permissionHeight as measurePermissionHeight } from "../permission/permission-layout.js";
import { type PromptControls, PromptInput } from "../prompt/PromptInput.js";
import {
  type DraftChange,
  type PromptDrafts,
  withAppended,
} from "../prompt/prompt-drafts.js";
import { QuestionPrompt } from "../prompt/QuestionPrompt.js";
import { QueuedMessages } from "../prompt/QueuedMessages.js";
import { questionForm } from "../prompt/question-form.js";
import {
  isListed,
  listedSelection,
  moveSelection,
  NO_SELECTION,
  type QueueSelection,
  queueHint,
  queueRows,
  sentSelection,
  targetItem,
} from "../prompt/queue-view.js";
import { ImageCacheContext } from "../render/image-cache.js";
import { MarkdownAssetsContext } from "../render/markdown-assets.js";
import { ThemeContext } from "../render/theme.js";
import { HeartbeatsPill } from "../schedules/HeartbeatsPill.js";
import type { HeartbeatsPillView } from "../schedules/heartbeats.js";
import { SubagentPill } from "../subagents/SubagentPill.js";
import type { PaneSubagents } from "../subagents/subagent-popup.js";
import {
  type TimelineControls,
  TimelineView,
} from "../timeline/TimelineView.js";
import { useStore } from "../use-store.js";
import { ArchivedCallout } from "./ArchivedCallout.js";
import { agentName } from "./agent-display.js";
import { nextMode } from "./agent-modes.js";
import type { ArchivedWorkspace, UnarchiveState } from "./archived-views.js";
import { stopText } from "./working-indicator.js";

function textarea(node: BaseRenderable): TextareaRenderable | undefined {
  if (node instanceof TextareaRenderable) return node;
  for (const child of node.getChildren()) {
    const found = textarea(child);
    if (found) return found;
  }
  return undefined;
}
export function AgentPane({
  store,
  agent,
  focused,
  focus,
  mode,
  setFocus,
  setMode,
  controls,
  height,
  width,
  prefix,
  onSearchStatus,
  drafts,
  attachments,
  completions,
  editPrompt,
  editRequest = 0,
  subagents = null,
  onOpenSubagents = () => {},
  backgroundWork = null,
  onOpenBackgroundWork = () => {},
  heartbeats = null,
  onOpenHeartbeats = () => {},
  onCopy,
  unarchive = IDLE,
  archivedWorkspace,
  onUnarchive = () => {},
  onNotice,
  stopShortcut = "Ctrl-X",
  queue,
  shortcut = NO_SHORTCUT,
  working = false,
}: {
  store: TimelineStore;
  agent: PaseoAgent;
  focused: boolean;
  focus: Focus;
  mode: Mode;
  setFocus: (focus: Focus | ((current: Focus) => Focus)) => void;
  setMode: (mode: Mode) => void;
  controls: Ref<TimelineControls>;
  height: number;
  width: number;
  prefix: Stroke;
  onSearchStatus: (status: string) => void;
  drafts: PromptDrafts;
  attachments: PromptAttachments;
  completions?: CompletionPort;
  editPrompt?(text: string): Promise<string>;
  /** Incremented to open the prompt in the file editor (Command Center action). */
  editRequest?: number;
  /** Subagent pill above the input; null when the agent has no parent or children. */
  subagents?: PaneSubagents | null;
  onOpenSubagents?(): void;
  /** Running background tasks pill above the input; null when none are running. */
  backgroundWork?: BackgroundWorkPillView | null;
  onOpenBackgroundWork?(): void;
  /** Agent heartbeats pill above the input; null when none exist. */
  heartbeats?: HeartbeatsPillView | null;
  onOpenHeartbeats?(): void;
  onCopy(effect: Exclude<CopyEffect, { kind: "none" }>): void;
  /** An archived agent's unarchive progress; its callout replaces the prompt. */
  unarchive?: UnarchiveState;
  /** Set while the archived agent's workspace is archived too. */
  archivedWorkspace?: ArchivedWorkspace | undefined;
  onUnarchive?(): void;
  /** Says in the status bar why a queue request failed. */
  onNotice(text: string): void;
  /** The stop key's label, for the retry hint. */
  stopShortcut?: string;
  /** The agent's messages waiting on its host; absent for view-only panes. */
  queue?: AgentQueue | undefined;
  /** Labels a key binding from the effective table, for the queue's hints. */
  shortcut?(action: Action): string | null;
  /** Additional working state (e.g., running subagent or background task). */
  working?: boolean;
}) {
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeContext required");
  const snapshot = useStore(store),
    timeline = useRef<TimelineControls>(null),
    box = useRef<BoxRenderable>(null);
  const archived = agent.archivedAt != null;
  const images = useContext(ImageCacheContext);
  const assets = useMemo(
    () =>
      images && {
        base: agent.cwd,
        load: (path: string) => images.load(agent.id, path),
      },
    [images, agent.id, agent.cwd],
  );
  const queued = useStore(queue ?? NO_QUEUE);
  const [selection, setSelection] = useState(NO_SELECTION);
  /** Read by keys arriving before React renders the last change. */
  const latestSelection = useRef(selection);
  function select(patch: Partial<QueueSelection>) {
    latestSelection.current = { ...latestSelection.current, ...patch };
    setSelection(latestSelection.current);
  }
  const attached = attachments.forAgent(agent.id);
  const prompt = useRef<PromptControls>(null);
  /** Adds text below any draft; the prompt may have left the screen by then. */
  function restoreDraft(text: string) {
    const append: DraftChange = (draft, measure) =>
      withAppended(draft, text, measure);
    if (prompt.current) prompt.current.change(append);
    else drafts.change(agent.id, append);
  }
  /** Waits for a request, which may take the selected row off the list; a refusal selects it again. */
  async function report<
    R extends QueueResult | TakeResult | Unanswered<TakeResult>,
  >(queue: AgentQueue, request: Promise<R>): Promise<R> {
    const { selectedId } = latestSelection.current;
    const taken =
      selectedId !== null && !isListed(queue.getSnapshot().items, selectedId);
    if (taken) select({ selectedId: null });
    const result = await request;
    if (result.kind !== "failed" && result.kind !== "unanswered") return result;
    onNotice(result.message);
    if (
      taken &&
      latestSelection.current.selectedId === null &&
      isListed(queue.getSnapshot().items, selectedId)
    )
      select({ selectedId });
    return result;
  }
  /** Waits for a request that sends `lastId` and all before it; a selection among them goes too. */
  async function reportSending(
    queue: AgentQueue,
    lastId: string,
    send: () => Promise<QueueResult>,
  ) {
    select(
      sentSelection(queue.getSnapshot().items, latestSelection.current, lastId),
    );
    const { selectedId } = latestSelection.current;
    const result = await report(queue, send());
    // The user may have selected another message, or this one again, since.
    const current = latestSelection.current;
    if (!current.sent || current.selectedId !== selectedId) return;
    select(
      result.kind === "done"
        ? { selectedId: null, sent: false }
        : { sent: false },
    );
  }
  async function resumeQueue() {
    const newest = queue?.getSnapshot().items.at(-1);
    if (queue && newest) await reportSending(queue, newest.id, queue.resume);
  }
  function putBack(message: Extract<TakeResult, { kind: "taken" }>) {
    if (message.attachments) attached.restore(message.attachments);
    if (message.text.trim()) restoreDraft(message.text);
  }
  async function editQueued(queue: AgentQueue, id: string) {
    const result = await drafts.track(agent.id, "take", async () => {
      const result = await report(queue, queue.take(id));
      if (result.kind === "taken") putBack(result);
      return result;
    });
    if (result.kind !== "unanswered") return;
    const late = await result.settled;
    if (late.kind === "taken") putBack(late);
    else onNotice(late.message);
  }
  function queueAction(action: Action) {
    if (!queue) return;
    const { items } = queue.getSnapshot();
    if (action.type === "queue.select") {
      const { selectedId } = latestSelection.current;
      select({
        selectedId: moveSelection(items, selectedId, action.delta),
        confirming: null,
        sent: false,
      });
      return;
    }
    if (action.type === "queue.clear") {
      select({ confirming: null });
      void report(queue, queue.clear());
      return;
    }
    const current = latestSelection.current;
    const listed = listedSelection(items, current);
    if (listed !== current) {
      select({ ...listed, sent: false });
      if (!current.sent || listed.confirming !== current.confirming) {
        onNotice(NO_LONGER_QUEUED);
        return;
      }
    }
    const { selectedId, confirming } = listed;
    const target = targetItem(items, selectedId, action.type === "queue.edit");
    select({ confirming: null });
    if (!target) return;
    switch (action.type) {
      case "queue.send":
        void reportSending(queue, target.id, () =>
          queue.sendNow(target.id, "steer"),
        );
        return;
      case "queue.interrupt":
        void reportSending(queue, target.id, () =>
          queue.sendNow(target.id, "interrupt"),
        );
        return;
      case "queue.edit":
        void editQueued(queue, target.id);
        return;
      case "queue.remove":
        if (
          target.state === "queued" &&
          target.text.includes("\n") &&
          confirming !== target.id
        ) {
          select({ confirming: target.id });
          return;
        }
        void report(queue, queue.remove(target.id));
        return;
    }
  }
  useEffect(() => {
    if (focused && !archived)
      return watchPermissions(store, (transition) => setFocus(transition));
  }, [store, focused, archived, setFocus]);
  useImperativeHandle(controls, () => ({
    restoreDraft,
    act(action: Action) {
      if (action.type === "agent.cycleMode") {
        const id = nextMode(agent);
        if (id) void store.setMode(id);
        return;
      }
      if (action.type === "stop") {
        void store.stop();
        return;
      }
      if (action.type === "prompt.pasteImage") {
        void attached.attachClipboard().then((problem) => {
          if (problem) onNotice(problem);
        });
        return;
      }
      if (action.type.startsWith("queue.")) {
        queueAction(action);
        return;
      }
      if (action.type === "prefix.literal") {
        if (box.current) textarea(box.current)?.insertText(prefix.sequence);
        return;
      }
      timeline.current?.act(action);
    },
  }));
  // View-only: an archived agent's pending requests are not offered for an answer.
  const permission = archived
    ? undefined
    : (snapshot.pendingPermissions.find(
        (r) => focus.pane === "permission" && r.id === focus.requestId,
      ) ?? snapshot.pendingPermissions[0]);
  const question = permission ? questionForm(permission) : null;
  const permissionHeight = permission
    ? measurePermissionHeight(
        height,
        permissionLines(permission).length,
        permission.actions?.length ?? 0,
      )
    : 0;
  return (
    <box ref={box} flexDirection="column" flexGrow={1} minHeight={0}>
      <MarkdownAssetsContext value={assets}>
        <TimelineView
          store={store}
          agent={agent}
          paneFocused={focused}
          focused={
            focused && focus.pane === "timeline" && mode.kind === "normal"
          }
          controls={timeline}
          onSearchStatus={onSearchStatus}
          copying={focused && mode.kind === "copy"}
          onCopy={onCopy}
          hinting={focused && mode.kind === "hint"}
          onHintDone={() => setMode({ kind: "normal", pending: "" })}
          working={working}
          sent={attachments.sent}
        />
      </MarkdownAssetsContext>
      <box height={1} flexShrink={0} />
      {permission && question ? (
        <QuestionPrompt
          key={permission.id}
          request={permission}
          form={question}
          store={store}
          focused={focused && focus.pane === "permission"}
          maxRows={Math.max(4, height - 5)}
          width={width - 4}
        />
      ) : permission ? (
        <PermissionPrompt
          key={permission.id}
          request={permission}
          store={store}
          focused={focused && focus.pane === "permission"}
          height={permissionHeight}
          onDefer={() => setFocus({ pane: "timeline" })}
        />
      ) : null}
      {backgroundWork || heartbeats || subagents ? (
        <box height={1} flexShrink={0} flexDirection="row" gap={2}>
          {backgroundWork ? (
            <BackgroundWorkPill
              view={backgroundWork}
              onOpen={onOpenBackgroundWork}
            />
          ) : null}
          {heartbeats ? (
            <HeartbeatsPill view={heartbeats} onOpen={onOpenHeartbeats} />
          ) : null}
          {subagents ? (
            <SubagentPill view={subagents} onOpen={onOpenSubagents} />
          ) : null}
        </box>
      ) : null}
      {queued.items.length || queued.error || queued.unaccepted ? (
        <QueuedMessages
          {...queueRows(queued.items, selection.selectedId)}
          hint={queueHint(
            queued,
            // The host may have sent it since.
            listedSelection(queued.items, selection).confirming,
            shortcut,
          )}
        />
      ) : null}
      {archived ? null : <AttachmentRow attachments={attached} width={width} />}
      {archived ? (
        <ArchivedCallout
          state={unarchive}
          workspace={archivedWorkspace}
          onUnarchive={onUnarchive}
        />
      ) : (
        <PromptInput
          controls={prompt}
          store={store}
          focused={
            focused &&
            (mode.kind === "insert" ||
              (mode.kind === "prefix" && mode.returnTo === "insert")) &&
            focus.pane === "prompt"
          }
          name={agentName(agent)}
          agentId={agent.id}
          cwd={agent.cwd}
          drafts={drafts}
          attachments={attached}
          completions={completions}
          editPrompt={editPrompt}
          editRequest={editRequest}
          queue={queue}
          queueKey={shortcut({ type: "queue.send" })}
          onNotice={onNotice}
          onResume={resumeQueue}
          onClose={() => {
            setMode({ kind: "normal", pending: "" });
            setFocus((current) =>
              current.pane === "prompt" ? { pane: "timeline" } : current,
            );
          }}
        />
      )}
      {snapshot.turn.kind === "stopping" ? (
        <text height={1}>{stopText(snapshot.turn.phase, stopShortcut)}</text>
      ) : null}
    </box>
  );
}
const IDLE: UnarchiveState = { kind: "idle" };
const NO_QUEUE = {
  subscribe: () => () => {},
  getSnapshot: () => EMPTY_QUEUE,
};
const EMPTY_QUEUE: AgentQueueSnapshot = {
  items: [],
  paused: false,
  error: null,
};
function NO_SHORTCUT() {
  return null;
}
