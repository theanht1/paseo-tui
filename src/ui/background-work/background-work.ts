import { countedBackgroundWork } from "@getpaseo/protocol/agent-state-bucket";
import type { AgentBackgroundWorkSummary } from "@getpaseo/protocol/messages";
import type { AgentBackgroundWorkItem } from "../../connection/ports.js";
import type {
  AgentBackgroundWorkState,
  StopEntry,
} from "../../state/background-work.js";

export interface BackgroundWorkPillView {
  count: number;
  text: string;
  active: boolean;
}
export type BackgroundWorkPopupRow =
  | { kind: "status"; key: "waiting"; text: string }
  | { kind: "error"; key: "error"; text: string }
  | { kind: "retry"; key: "retry"; label: string }
  | {
      kind: "item";
      key: string;
      item: AgentBackgroundWorkItem;
      title: string;
      command: string | null;
      kindLabel: string;
      live: boolean;
      canStop: boolean;
      stopStatus: StopEntry["status"] | null;
    };

/** Non-heartbeat background work items, matching Paseo Desktop's BackgroundWorkTrack. */
export function listedBackgroundWork(
  items: readonly AgentBackgroundWorkItem[],
): AgentBackgroundWorkItem[] {
  return items.filter((item) => item.kind !== "heartbeat");
}

export function backgroundWorkCount({
  listed,
  status,
  summary,
}: {
  listed: readonly AgentBackgroundWorkItem[] | null;
  status: AgentBackgroundWorkState["status"] | undefined;
  summary: AgentBackgroundWorkSummary | null | undefined;
}): number {
  if (listed) return listed.length;
  if (status === "error") return summary?.count ?? 0;
  return countedBackgroundWork(summary);
}

function kindLabel(kind: string): string {
  if (kind === "shell") return "Shell";
  if (kind === "monitor") return "Monitor";
  return "Other work";
}

export function backgroundWorkText(item: AgentBackgroundWorkItem): {
  title: string;
  command: string | null;
  kindLabel: string;
} {
  const label = kindLabel(item.kind);
  const title = item.description ?? item.command ?? label;
  return {
    title,
    command: item.command && item.command !== title ? item.command : null,
    kindLabel: label,
  };
}

function combinedItems(state: AgentBackgroundWorkState | undefined): {
  listed: AgentBackgroundWorkItem[] | null;
  items: AgentBackgroundWorkItem[];
} {
  const listed = state?.items ? listedBackgroundWork(state.items) : null;
  const stops = state?.stops ? Object.values(state.stops) : [];
  const orphanStops = stops
    .filter(
      (entry) =>
        !state?.items?.some((item) => item.stopToken === entry.item.stopToken),
    )
    .map((entry) => entry.item);
  return {
    listed,
    items: [...(listed ?? []), ...orphanStops],
  };
}

/** Pill summary above the composer; null when there are no background tasks or pending stops. */
export function backgroundWorkPill(
  state: AgentBackgroundWorkState | undefined,
  summary: AgentBackgroundWorkSummary | null | undefined,
): BackgroundWorkPillView | null {
  const { listed, items } = combinedItems(state);
  const running = backgroundWorkCount({
    listed,
    status: state?.status,
    summary,
  });
  const count = running || items.length;
  if (count === 0) return null;
  return {
    count,
    text: count === 1 ? "1 background task" : `${count} background tasks`,
    active: running > 0,
  };
}

export function backgroundWorkRows(
  state: AgentBackgroundWorkState | undefined,
): BackgroundWorkPopupRow[] {
  const status = state?.status ?? "loading";
  const rows: BackgroundWorkPopupRow[] = [];
  if (status === "loading" || status === "stale") {
    rows.push({
      kind: "status",
      key: "waiting",
      text: "Waiting for background work details",
    });
  } else if (status === "error") {
    rows.push(
      {
        kind: "error",
        key: "error",
        text: "Could not load background work",
      },
      { kind: "retry", key: "retry", label: "Retry" },
    );
  }
  const { items } = combinedItems(state);
  const ready = status === "ready";
  for (const item of items) {
    const live = Boolean(
      state?.items?.some((entry) =>
        item.stopToken
          ? entry.stopToken === item.stopToken
          : entry.id === item.id,
      ),
    );
    const stopStatus =
      (item.stopToken ? state?.stops[item.stopToken]?.status : undefined) ??
      null;
    const text = backgroundWorkText(item);
    rows.push({
      kind: "item",
      key: item.stopToken ?? item.id,
      item,
      title: text.title,
      command: text.command,
      kindLabel: text.kindLabel,
      live,
      canStop: Boolean(item.canStop && ready && live),
      stopStatus,
    });
  }
  return rows;
}

export function formatBackgroundElapsed(
  startedAt: string,
  now = Date.now(),
): string {
  const started = Date.parse(startedAt);
  if (Number.isNaN(started)) return "0s";
  const seconds = Math.floor(Math.max(0, now - started) / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    const rem = String(seconds % 60).padStart(2, "0");
    return `${minutes}m ${rem}s`;
  }
  const hours = Math.floor(minutes / 60);
  const rem = String(minutes % 60).padStart(2, "0");
  return `${hours}h ${rem}m`;
}
