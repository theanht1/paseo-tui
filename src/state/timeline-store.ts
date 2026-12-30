import type { PaseoAgent, PaseoAgentTimelineEvent } from "@getpaseo/client";
import type {
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentTimelineItem,
} from "@getpaseo/protocol/agent-types";
import type {
  ForkAttachment,
  RewindMode,
  TimelineCursor,
} from "../connection/ports.js";
import { createEmitter } from "./emitter.js";
import type { AgentHistoryPort, AgentPort, TimelinePage } from "./ports.js";
import { lastRows } from "./timeline-rows.js";

export interface TimelineRow {
  seq: number;
  timestamp: string;
  item: AgentTimelineItem;
  turnId?: string | undefined;
  /** The first sequence of a row joined from several chunks; `seq` is the last. */
  start?: number;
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
  const rows = page.entries.map((entry) => ({
    seq: entry.seqEnd,
    timestamp: entry.timestamp,
    item: entry.item,
    turnId: entry.turnId,
  }));
  return rows.sort((a, b) => a.seq - b.seq);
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
/**
 * The rows without the parts of streamed messages the page returns whole: the daemon
 * folds a message's chunks into one row. (Tool call updates merge by call id when shown.)
 */
function withoutRefetched(
  rows: readonly TimelineRow[],
  page: TimelinePage,
): readonly TimelineRow[] {
  const ranges = page.entries
    .filter(
      ({ item }) =>
        item.type === "assistant_message" || item.type === "reasoning",
    )
    .flatMap((entry) => entry.sourceSeqRanges);
  return rows.filter(
    ({ seq }) =>
      !ranges.some((range) => seq >= range.startSeq && seq <= range.endSeq),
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
  /** Oldest sequence paged in by `reveal`; rows from it on survive the live-row cap. */
  let floor: number | null = null;
  /** Older history has all been paged in since the last tail fetch. */
  let complete = false;
  function cap(rows: readonly TimelineRow[]) {
    const start = floor;
    return start === null
      ? lastRows(rows, MAX_LIVE_ROWS)
      : rows.filter((row) => row.seq >= start);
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
    floor = null;
    complete = false;
    const rows = cap(pageRows(page));
    cursor = {
      epoch: page.epoch,
      seq: page.endCursor?.seq ?? page.window.maxSeq,
    };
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
    const lastSeq = cursor?.seq ?? 0;
    const rows = pageRows(page).filter((row) => row.seq > lastSeq);
    const seq = page.endCursor?.seq ?? lastSeq;
    cursor = { epoch: page.epoch, seq };
    publish({
      ...snapshot,
      ...seedAgent(page),
      status: "ready",
      epoch: page.epoch,
      rows: cap([...withoutRefetched(snapshot.rows, page), ...rows]),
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
      rows: cap([...snapshot.rows, row]),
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
    publish({
      ...snapshot,
      status: "updating",
      epoch: cached.epoch,
      rows: cached.rows,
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
  async function action(operation: () => Promise<void>) {
    if (!isActive()) return;
    publish({ ...snapshot, lastNotice: null });
    try {
      await operation();
      if (isActive()) publish({ ...snapshot, lastActionError: null });
    } catch (error) {
      if (isActive())
        publish({ ...snapshot, lastActionError: errorMessage(error) });
    }
  }
  async function send(text: string) {
    const prompt = text.trim();
    if (prompt.length === 0) return;
    await action(() => port.send(prompt));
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
  /** Pages older rows in until `seq` is loaded; serialized with live updates. */
  function reveal(history: AgentHistoryPort, seq: number): Promise<void> {
    const run = queue.then(async () => {
      while (isActive()) {
        const first = snapshot.rows[0];
        const epoch = snapshot.epoch;
        if (!first || epoch === null || first.seq <= seq) return;
        const page = await history.fetchBefore(
          { epoch, seq: first.seq },
          OLDER_PAGE,
        );
        if (!isActive()) return;
        if (page.error) throw Error(page.error);
        if (page.epoch !== epoch) throw Error("History changed; search again");
        const older = pageRows(page).filter((row) => row.seq < first.seq);
        const oldest = older[0];
        if (!oldest) throw Error(GONE);
        floor = oldest.seq;
        publish({ ...snapshot, rows: [...older, ...snapshot.rows] });
        if (!page.hasOlder && oldest.seq > seq) throw Error(GONE);
      }
    });
    queue = run.catch(() => {});
    return run;
  }
  /** Pages the next older page in; resolves whether more history remains before it. */
  function older(history: AgentHistoryPort): Promise<boolean> {
    const run = queue.then(async () => {
      const first = snapshot.rows[0];
      const epoch = snapshot.epoch;
      if (!isActive() || complete || !first || epoch === null) return false;
      const page = await history.fetchBefore(
        { epoch, seq: first.seq },
        OLDER_PAGE,
      );
      if (!isActive() || page.epoch !== epoch) return !complete;
      if (page.error) throw Error(page.error);
      const rows = pageRows(page).filter((row) => row.seq < first.seq);
      const oldest = rows[0];
      if (!page.hasOlder || !oldest) complete = true;
      if (oldest) {
        floor = oldest.seq;
        publish({ ...snapshot, rows: [...rows, ...snapshot.rows] });
      }
      return !complete;
    });
    queue = run.then(
      () => {},
      () => {},
    );
    return run;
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
