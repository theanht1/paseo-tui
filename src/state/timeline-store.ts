import type { PaseoAgent, PaseoAgentTimelineEvent } from "@getpaseo/client";
import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentTimelineItem,
} from "@getpaseo/protocol/agent-types";
import {
  type ForkAttachment,
  type PrepareExtras,
  type RewindMode,
  type TimelineCursor,
  UnansweredError,
} from "../connection/ports.js";
import { createEmitter } from "./emitter.js";
import type { AgentHistoryPort, AgentPort, TimelinePage } from "./ports.js";
import {
  anchor,
  holds,
  lastRows,
  mergePage,
  type SeqRange,
  wholeRow,
} from "./timeline-rows.js";

export interface TimelineRow {
  seq: number;
  timestamp: string;
  item: AgentTimelineItem;
  turnId?: string | undefined;
  /** Where a row made of several sequences is placed: its first one. `seq` is the last. */
  start?: number;
  /** The sequences in the row when they are not simply all from `start` to `seq`. */
  ranges?: readonly SeqRange[];
}
export interface SendFailure {
  message: string;
  /** The host may have the prompt all the same. */
  unanswered: boolean;
}
export type TurnState =
  | { kind: "idle" }
  | { kind: "running"; turnId?: string }
  /**
   * Stop pressed: `requested` until the daemon takes the cancel, `acknowledged` until
   * the turn ends, `stalled` once that takes long enough that a retry is offered.
   */
  | {
      kind: "stopping";
      turnId?: string;
      phase: "requested" | "acknowledged" | "stalled";
    }
  | { kind: "failed"; message: string };
interface TimelineContents {
  rows: readonly TimelineRow[];
  turn: TurnState;
  pendingPermissions: readonly AgentPermissionRequest[];
  lastActionError: string | null;
  lastNotice: string | null;
}
export type TimelineSnapshot = TimelineContents &
  (
    | { status: "loading"; epoch: null; error: null }
    /** Showing the cached rows while the latest ones are fetched. */
    | { status: "updating"; epoch: string; error: null }
    | { status: "ready"; epoch: string; error: null }
    | { status: "error"; epoch: string | null; error: string }
    | { status: "closed"; epoch: string | null; error: string | null }
  );

/** What is kept of a timeline between openings. */
export interface CachedTimeline {
  epoch: string;
  /** The last sequence `rows` cover. */
  seq: number;
  rows: readonly TimelineRow[];
}
/** One agent's saved timeline. Neither operation rejects or throws. */
export interface TimelineCacheEntry {
  load(): Promise<CachedTimeline | null>;
  save(timeline: CachedTimeline): void;
}

function snapshotTurn(agent: PaseoAgent | null): TurnState {
  if (agent?.status === "running")
    return { kind: "running", turnId: agent.activeTurn?.turnId };
  if (agent?.status === "error")
    return { kind: "failed", message: agent.lastError ?? "Agent failed" };
  return { kind: "idle" };
}
function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
function pageRows(page: TimelinePage): TimelineRow[] {
  return page.entries.map(wholeRow).sort((a, b) => anchor(a) - anchor(b));
}
/** Where the page's rows begin: every row placed from there on is in it. */
function pageStart(page: TimelinePage, rows: readonly TimelineRow[]) {
  const first = rows[0];
  const starts = [
    ...(page.startCursor ? [page.startCursor.seq] : []),
    ...(first ? [anchor(first)] : []),
  ];
  return starts.length ? Math.min(...starts) : null;
}
/** The rows held can't be extended by this page: history was reset, or a rewind retired some. */
function needsTail(page: TimelinePage, epoch: string): boolean {
  return (
    page.reset ||
    page.staleCursor ||
    page.gap ||
    page.epoch !== epoch ||
    (page.retirements?.length ?? 0) > 0
  );
}

const MAX_LIVE_ROWS = 500;
/** Rows fetched per page when opening or catching up, and kept in the cache. */
const PAGE = 200;
/** How long an acknowledged stop may take before the pane offers a retry. */
const STOP_STALL_MS = 5000;
const OLDER_PAGE = 200;
const GONE = "That message is no longer in the history";
export interface ForkSeed {
  /** The chosen prompt's full text. */
  text: string;
  /** Chat history before the prompt; null when forking from the first prompt. */
  attachment: ForkAttachment | null;
}

export type TimelineStore = ReturnType<typeof createTimelineStore>;
/** With a `cache`, the last-seen rows show at once and only newer ones are fetched. */
export function createTimelineStore(
  port: AgentPort,
  cache?: TimelineCacheEntry,
) {
  const emitter = createEmitter();
  const agent = port.snapshot();
  let snapshot: TimelineSnapshot = {
    status: "loading",
    epoch: null,
    rows: [],
    turn: snapshotTurn(agent),
    pendingPermissions: agent?.pendingPermissions ?? [],
    lastActionError: null,
    lastNotice: null,
    error: null,
  };
  let phase: "new" | "opening" | "ready" | "error" | "closed" = "new";
  let cursor: TimelineCursor | null = null;
  let release: (() => void) | null = null;
  let buffered: PaseoAgentTimelineEvent[] | null = [];
  let queue = Promise.resolve();
  let opening: Promise<void> | null = null;
  /** Settled once the cached rows, if any, show. */
  let shown: Promise<void> = Promise.resolve();
  /**
   * Where the loaded history begins: every row placed from here on is held, and older
   * pages end before it. A page can cut a turn anywhere, so a row placed earlier may
   * still have been updated since.
   */
  let from = 0;
  /** Older pages were loaded since the last tail fetch, so the live-row cap is off. */
  let expanded = false;
  /** Older history has all been paged in since the last tail fetch. */
  let complete = false;
  function cap(rows: readonly TimelineRow[]) {
    if (expanded) return rows;
    const kept = lastRows(rows, MAX_LIVE_ROWS);
    const first = kept[0];
    if (first && rows[0] && anchor(first) > anchor(rows[0])) {
      from = anchor(first);
      complete = false;
    }
    return kept;
  }

  function isActive() {
    return phase !== "closed" && phase !== "error";
  }
  function publish(next: TimelineSnapshot) {
    snapshot = next;
    emitter.notify();
  }
  function stopSubscription() {
    release?.();
    release = null;
  }
  function fail(error: unknown) {
    if (!isActive()) return;
    phase = "error";
    buffered = null;
    stopSubscription();
    publish({ ...snapshot, status: "error", error: errorMessage(error) });
  }
  function seedAgent(
    page: TimelinePage,
  ): Pick<TimelineContents, "turn" | "pendingPermissions"> {
    if (page.agent) {
      const turn = snapshotTurn(page.agent);
      // The listing still says running until the daemon finishes the stop.
      const stopping =
        snapshot.turn.kind === "stopping" && turn.kind === "running";
      return {
        turn: stopping ? snapshot.turn : turn,
        pendingPermissions: page.agent.pendingPermissions,
      };
    }
    return {
      turn: snapshot.turn,
      pendingPermissions: snapshot.pendingPermissions,
    };
  }
  async function refetchTail() {
    const page = await port.fetchTail(PAGE);
    if (!isActive()) return;
    if (page.error) throw new Error(page.error);
    expanded = false;
    complete = false;
    cursor = {
      epoch: page.epoch,
      seq: page.endCursor?.seq ?? page.window.maxSeq,
    };
    const held = pageRows(page);
    from = pageStart(page, held) ?? cursor.seq + 1;
    const rows = cap(held);
    publish({
      ...snapshot,
      ...seedAgent(page),
      status: "ready",
      epoch: page.epoch,
      rows,
      error: null,
    });
  }
  function appendPage(page: TimelinePage) {
    const seq = page.endCursor?.seq ?? cursor?.seq ?? 0;
    cursor = { epoch: page.epoch, seq };
    publish({
      ...snapshot,
      ...seedAgent(page),
      status: "ready",
      epoch: page.epoch,
      rows: cap(mergePage(snapshot.rows, pageRows(page), from)),
      error: null,
    });
  }
  async function catchUp() {
    while (isActive() && cursor) {
      const before = cursor;
      const page = await port.fetchAfter(before, PAGE);
      if (!isActive()) return;
      if (page.error) throw new Error(page.error);
      if (needsTail(page, before.epoch)) {
        await refetchTail();
        return;
      }
      appendPage(page);
      if (!page.hasNewer) return;
      if (cursor.seq <= before.seq)
        throw new Error("Timeline catch-up did not advance");
    }
  }
  async function timeline(
    payload: Extract<PaseoAgentTimelineEvent, { timestamp: string }>,
  ) {
    if (payload.event.type !== "timeline") return;
    const { epoch, seq } = payload;
    if (epoch === undefined || seq === undefined)
      throw new Error("Timeline event has no epoch or sequence");
    if (epoch !== cursor?.epoch) await refetchTail();
    if (!isActive() || !cursor || cursor.epoch !== epoch) return;
    if (seq <= cursor.seq) return;
    if (seq > cursor.seq + 1) await catchUp();
    if (!isActive() || !cursor || cursor.epoch !== epoch) return;
    if (seq <= cursor.seq) return;
    if (seq !== cursor.seq + 1)
      throw new Error("Timeline catch-up left a sequence gap");
    const row: TimelineRow = {
      seq,
      timestamp: payload.timestamp,
      item: payload.event.item,
      turnId: payload.event.turnId,
    };
    cursor = { epoch, seq };
    publish({
      ...snapshot,
      status: "ready",
      epoch,
      error: null,
      // A page can be ahead of the live events, already holding what this one adds.
      rows: holds(snapshot.rows, seq)
        ? snapshot.rows
        : cap([...snapshot.rows, row]),
    });
  }
  function removePermission(requestId: string) {
    const pendingPermissions = snapshot.pendingPermissions.filter(
      (request) => request.id !== requestId,
    );
    publish({ ...snapshot, pendingPermissions });
  }
  async function process(payload: PaseoAgentTimelineEvent) {
    if (!isActive()) return;
    const event = payload.event;
    switch (event.type) {
      case "timeline":
        if ("timestamp" in payload) await timeline(payload);
        return;
      case "replacement":
      case "rewind":
        await refetchTail();
        return;
      case "subscription_restored":
        await catchUp();
        return;
      case "error":
        fail(event.error);
        return;
      case "turn_started":
        publish({
          ...snapshot,
          turn: { kind: "running", turnId: event.turnId },
        });
        return;
      case "turn_completed":
      case "turn_canceled":
        publish({ ...snapshot, turn: { kind: "idle" } });
        return;
      case "turn_failed":
        publish({
          ...snapshot,
          turn: { kind: "failed", message: event.error },
        });
        return;
      case "attention_required": {
        if (event.reason === "permission") return;
        const preserveFailure =
          event.reason === "error" && snapshot.turn.kind === "failed";
        if (preserveFailure) return;
        const turn: TurnState =
          event.reason === "error"
            ? { kind: "failed", message: "Agent requires attention" }
            : { kind: "idle" };
        publish({ ...snapshot, turn });
        return;
      }
      case "permission_requested": {
        const permissions = snapshot.pendingPermissions.filter(
          (request) => request.id !== event.request.id,
        );
        publish({
          ...snapshot,
          pendingPermissions: [...permissions, event.request],
        });
        return;
      }
      case "permission_resolved":
        removePermission(event.requestId);
        return;
      default:
        return;
    }
  }
  function receive(payload: PaseoAgentTimelineEvent) {
    if (!isActive()) return;
    if (payload.event.type === "error") {
      const { error } = payload.event;
      // A host that fails first must not hide the cached rows.
      if (buffered) void shown.then(() => fail(error));
      else fail(error);
      return;
    }
    if (buffered) {
      buffered.push(payload);
      return;
    }
    queue = queue.then(() => process(payload)).catch(fail);
  }
  async function showCached() {
    const cached = await cache?.load();
    if (!cached || !isActive()) return;
    cursor = { epoch: cached.epoch, seq: cached.seq };
    // Earlier versions kept no starts and ordered rows by their last sequence.
    const rows = cached.rows.toSorted((a, b) => anchor(a) - anchor(b));
    from = rows[0] ? anchor(rows[0]) : cached.seq + 1;
    publish({
      ...snapshot,
      status: "updating",
      epoch: cached.epoch,
      rows,
      error: null,
    });
  }
  /** Brings cached rows up to date; far behind, the newest page replaces them. */
  async function refresh(from: TimelineCursor) {
    const page = await port.fetchAfter(from, PAGE);
    if (!isActive()) return;
    if (page.error) throw new Error(page.error);
    if (page.hasNewer || needsTail(page, from.epoch)) await refetchTail();
    else appendPage(page);
  }
  async function bootstrap() {
    shown = showCached();
    try {
      const subscription = port.subscribe(receive);
      release = subscription;
      if (!isActive()) {
        stopSubscription();
        return;
      }
      await Promise.all([subscription.ready, shown]);
      if (!isActive()) return;
      if (cursor) await refresh(cursor);
      else await refetchTail();
      while (isActive() && buffered && buffered.length > 0) {
        const payload = buffered.shift();
        if (payload) await process(payload);
      }
      if (isActive()) {
        buffered = null;
        phase = "ready";
      }
    } catch (error) {
      await shown;
      fail(error);
    }
  }
  function open(): Promise<void> {
    if (opening) return opening;
    if (phase !== "new") return Promise.resolve();
    phase = "opening";
    opening = bootstrap();
    // Paging older rows in waits, as the update may replace every row.
    queue = opening;
    return opening;
  }
  /** Why it failed, which a store closed meanwhile no longer shows; null when it did not. */
  async function attempt(
    operation: () => Promise<void>,
  ): Promise<SendFailure | null> {
    if (!isActive())
      return {
        message: snapshot.error ?? "Agent unavailable",
        unanswered: false,
      };
    publish({ ...snapshot, lastNotice: null });
    try {
      await operation();
      if (isActive()) publish({ ...snapshot, lastActionError: null });
      return null;
    } catch (error) {
      const unanswered = error instanceof UnansweredError;
      const message = unanswered
        ? `The host may not have it: ${error.message}`
        : errorMessage(error);
      if (isActive()) publish({ ...snapshot, lastActionError: message });
      return { message, unanswered };
    }
  }
  async function action(operation: () => Promise<void>) {
    await attempt(operation);
  }
  /**
   * Returns why the prompt was not sent, or null. `prepare` gets its attachments ready;
   * with them the text may be blank.
   */
  async function send(
    text: string,
    prepare?: PrepareExtras,
  ): Promise<SendFailure | null> {
    const prompt = text.trim();
    if (prompt.length === 0 && !prepare) return null;
    return attempt(async () => port.send(prompt, await prepare?.()));
  }
  /** Whether the chat shows the prompt of this id. Its lost answer is then no error any more. */
  function arrived(messageId: string): boolean {
    const shown = snapshot.rows.some(
      ({ item }) =>
        item.type === "user_message" && item.clientMessageId === messageId,
    );
    if (shown) publish({ ...snapshot, lastActionError: null });
    return shown;
  }
  /** Answer pending permissions with a message; the daemon resolves them. */
  async function steer(text: string) {
    const prompt = text.trim();
    if (prompt.length === 0) return;
    await action(() => port.steer(prompt));
  }
  /** Interrupts the running turn with a new message. */
  async function interrupt(text: string) {
    const prompt = text.trim();
    if (prompt.length === 0) return;
    await action(() => port.interrupt(prompt));
  }
  async function respond(requestId: string, response: AgentPermissionResponse) {
    await action(async () => {
      await port.respondToPermission(requestId, response);
      if (isActive()) removePermission(requestId);
    });
  }
  async function cancel() {
    await action(() => port.cancel());
  }
  let stall: ReturnType<typeof setTimeout> | null = null;
  function clearStall() {
    if (stall) clearTimeout(stall);
    stall = null;
  }
  /** Stops the running turn, showing `stopping` at once; repeats only retry a stalled stop. */
  async function stop() {
    const turn = snapshot.turn;
    const retry = turn.kind === "stopping" && turn.phase === "stalled";
    if (!isActive() || (turn.kind !== "running" && !retry)) return;
    const turnId = turn.turnId;
    clearStall();
    publish({
      ...snapshot,
      lastNotice: null,
      turn: { kind: "stopping", turnId, phase: "requested" },
    });
    try {
      await port.cancel();
    } catch (error) {
      if (!isActive()) return;
      publish({
        ...snapshot,
        lastActionError: errorMessage(error),
        turn:
          snapshot.turn.kind === "stopping"
            ? { kind: "running", turnId }
            : snapshot.turn,
      });
      return;
    }
    if (!isActive()) return;
    if (snapshot.turn.kind !== "stopping") {
      publish({ ...snapshot, lastActionError: null });
      return;
    }
    publish({
      ...snapshot,
      lastActionError: null,
      turn: { ...snapshot.turn, phase: "acknowledged" },
    });
    stall = setTimeout(() => {
      stall = null;
      const current = snapshot.turn;
      if (
        isActive() &&
        current.kind === "stopping" &&
        current.phase === "acknowledged"
      )
        publish({ ...snapshot, turn: { ...current, phase: "stalled" } });
    }, STOP_STALL_MS);
  }
  async function setMode(modeId: string) {
    await action(async () => {
      const notice = await port.setMode(modeId);
      if (isActive()) publish({ ...snapshot, lastNotice: notice });
    });
  }
  async function setModel(modelId: string) {
    await action(() => port.setModel(modelId));
  }
  async function setFeature(featureId: string, value: boolean) {
    await action(() => port.setFeature(featureId, value));
  }
  async function rename(name: string) {
    await action(() => port.rename(name));
  }
  async function archive() {
    await action(() => port.archive());
  }
  /** Loads the page before `from`, and on until one has rows to show or the start is reached. */
  async function pageBack(history: AgentHistoryPort) {
    const held = snapshot.rows.length;
    while (isActive() && !complete && snapshot.rows.length <= held) {
      const epoch = snapshot.epoch;
      if (epoch === null) return;
      const page = await history.fetchBefore({ epoch, seq: from }, OLDER_PAGE);
      if (!isActive()) return;
      if (page.error) throw Error(page.error);
      if (page.epoch !== epoch) throw Error("History changed; search again");
      const rows = pageRows(page);
      const start = pageStart(page, rows);
      if (start === null || start >= from) {
        complete = true;
        return;
      }
      from = start;
      expanded = true;
      complete = !page.hasOlder;
      publish({ ...snapshot, rows: mergePage(snapshot.rows, rows, from) });
    }
  }
  /** Runs after every update so far, and holds later ones back until it is done. */
  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = queue.then(operation);
    queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }
  /** Pages older rows in until `seq` is loaded. */
  function reveal(history: AgentHistoryPort, seq: number): Promise<void> {
    return enqueue(async () => {
      while (isActive() && snapshot.epoch !== null && from > seq) {
        if (complete) throw Error(GONE);
        await pageBack(history);
      }
    });
  }
  /** Pages the next older page in; resolves whether more history remains before it. */
  function older(history: AgentHistoryPort): Promise<boolean> {
    return enqueue(async () => {
      await pageBack(history);
      return isActive() && snapshot.epoch !== null && !complete;
    });
  }
  /** The user prompt at `prompt.seq`, read straight from the daemon. */
  async function promptItem(prompt: TimelineCursor) {
    const page = await port.fetchAfter(
      { epoch: prompt.epoch, seq: prompt.seq - 1 },
      1,
    );
    if (page.error) throw Error(page.error);
    const entry = page.entries.find((entry) => entry.seqEnd === prompt.seq);
    if (page.epoch !== prompt.epoch || entry?.item.type !== "user_message")
      throw Error(GONE);
    return entry.item;
  }
  const history = port.history;
  const searchHistory = history?.search;
  const listPrompts = history?.prompts;
  const rewindTo = history?.rewind;
  const forkContext = history?.forkContext;
  const setThinkingOption = history?.setThinking;
  const revealSeq = history ? (seq: number) => reveal(history, seq) : null;
  const search =
    revealSeq && searchHistory
      ? { find: searchHistory, reveal: revealSeq }
      : null;
  const rewind = rewindTo
    ? /** The rewound prompt's full text; null when the rewind failed. */
      async (
        prompt: TimelineCursor,
        mode: RewindMode,
      ): Promise<string | null> => {
        let rewound: string | null = null;
        await action(async () => {
          const item = await promptItem(prompt);
          if (!item.messageId)
            throw Error("That prompt has no message id to rewind to");
          await rewindTo(item.messageId, mode);
          rewound = item.text;
        });
        return rewound;
      }
    : null;
  /** `withHistory` false forks from the first prompt, which has nothing before it. */
  const fork = forkContext
    ? async (
        prompt: TimelineCursor,
        withHistory: boolean,
      ): Promise<ForkSeed> => {
        const item = await promptItem(prompt);
        const attachment = withHistory
          ? await forkContext({ epoch: prompt.epoch, seq: prompt.seq - 1 })
          : null;
        return { text: item.text, attachment };
      }
    : null;
  const setThinking = setThinkingOption
    ? (optionId: string) =>
        action(async () => {
          const notice = await setThinkingOption(optionId);
          if (isActive()) publish({ ...snapshot, lastNotice: notice });
        })
    : null;
  function close() {
    if (phase === "closed") return;
    clearStall();
    if (cursor) cache?.save({ ...cursor, rows: lastRows(snapshot.rows, PAGE) });
    phase = "closed";
    buffered = null;
    stopSubscription();
    snapshot = { ...snapshot, status: "closed" };
    emitter.clear();
  }
  function getSnapshot() {
    return snapshot;
  }
  return {
    getSnapshot,
    subscribe: emitter.subscribe,
    open,
    close,
    send,
    arrived,
    steer,
    interrupt,
    respond,
    cancel,
    stop,
    setMode,
    setModel,
    setFeature,
    rename,
    archive,
    /** Pages older history in (copy mode reaching the top); null without a history port. */
    older: history ? () => older(history) : null,
    /** Pages older history in until `seq` is loaded; null without a history port. */
    reveal: revealSeq,
    /** Full-history search (`agentHistorySearch`) and paging to a match. */
    search,
    prompts: listPrompts ?? null,
    rewind,
    fork,
    setThinking,
  };
}
