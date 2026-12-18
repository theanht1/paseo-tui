import type { ScheduleSummary } from "../../connection/ports.js";
import { cadenceLabel } from "./cadence.js";

export interface HostScheduleEntry {
  hostId: string;
  schedule: ScheduleSummary;
}
export interface HeartbeatsPillView {
  count: number;
  paused: boolean;
  text: string;
}
export type HeartbeatPopupRow =
  | { kind: "manage"; key: "manage"; label: string }
  | {
      kind: "heartbeat";
      key: string;
      entry: HostScheduleEntry;
      title: string;
      facts: string;
      paused: boolean;
    };

function activeNextRunMs(schedule: ScheduleSummary): number {
  if (schedule.status !== "active" || !schedule.nextRunAt)
    return Number.POSITIVE_INFINITY;
  const at = Date.parse(schedule.nextRunAt);
  return Number.isNaN(at) ? Number.POSITIVE_INFINITY : at;
}

function compareHeartbeats(
  left: HostScheduleEntry,
  right: HostScheduleEntry,
): number {
  const a = activeNextRunMs(left.schedule);
  const b = activeNextRunMs(right.schedule);
  if (a !== b) return a - b;
  return left.schedule.createdAt.localeCompare(right.schedule.createdAt);
}

/** Non-completed schedules targeting one agent, earliest active run first. */
export function selectAgentHeartbeats(
  entries: readonly HostScheduleEntry[],
  agentId: string,
): HostScheduleEntry[] {
  return entries
    .filter(
      ({ schedule }) =>
        schedule.target.type === "agent" &&
        schedule.target.agentId === agentId &&
        schedule.status !== "completed",
    )
    .toSorted(compareHeartbeats);
}

export function summarizeAgentHeartbeats(
  entries: readonly HostScheduleEntry[],
): { count: number; paused: boolean; nextRunAt: string | null } {
  const next = entries.find((entry) =>
    Number.isFinite(activeNextRunMs(entry.schedule)),
  );
  return {
    count: entries.length,
    paused:
      entries.length > 0 &&
      entries.every((e) => e.schedule.status === "paused"),
    nextRunAt: next?.schedule.nextRunAt ?? null,
  };
}

function localCalendarDaysBetween(from: Date, to: Date): number {
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const end = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((end.getTime() - start.getTime()) / 86_400_000);
}

function formatTimeOfDay(date: Date): string {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

export function formatHeartbeatRunTime(date: Date, now = new Date()): string {
  const time = formatTimeOfDay(date);
  const days = localCalendarDaysBetween(now, date);
  if (days <= 0) return time;
  if (days < 7) {
    const weekday = date.toLocaleDateString(undefined, { weekday: "short" });
    return `${weekday} ${time}`;
  }
  const dayMonth = date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
  return `${dayMonth}, ${time}`;
}

function statusDetail(
  paused: boolean,
  nextRunAt: string | null,
  now: Date,
): string | null {
  if (paused) return "Paused";
  if (!nextRunAt) return null;
  const parsed = new Date(nextRunAt);
  if (Number.isNaN(parsed.getTime())) return null;
  return `next ${formatHeartbeatRunTime(parsed, now)}`;
}

/** Pill summary above the composer; null when the agent has no active or paused heartbeats. */
export function heartbeatsPill(
  entries: readonly HostScheduleEntry[],
  now = new Date(),
): HeartbeatsPillView | null {
  if (entries.length === 0) return null;
  const summary = summarizeAgentHeartbeats(entries);
  const base =
    summary.count === 1 ? "1 heartbeat" : `${summary.count} heartbeats`;
  const detail = statusDetail(summary.paused, summary.nextRunAt, now);
  return {
    count: summary.count,
    paused: summary.paused,
    text: detail ? `${base} · ${detail}` : base,
  };
}

function scheduleTitle(schedule: Pick<ScheduleSummary, "name" | "prompt">) {
  const trimmed = schedule.name?.trim();
  return trimmed || schedule.prompt.replace(/\s+/g, " ").trim();
}

export function heartbeatRows(
  entries: readonly HostScheduleEntry[],
  now = new Date(),
): HeartbeatPopupRow[] {
  return [
    { kind: "manage", key: "manage", label: "Manage heartbeats" },
    ...entries.map((entry): HeartbeatPopupRow => {
      const paused = entry.schedule.status === "paused";
      const detail = statusDetail(paused, entry.schedule.nextRunAt, now);
      const facts = [cadenceLabel(entry.schedule.cadence), detail]
        .filter(Boolean)
        .join(" · ");
      return {
        kind: "heartbeat",
        key: `${entry.hostId}:${entry.schedule.id}`,
        entry,
        title: scheduleTitle(entry.schedule),
        facts,
        paused,
      };
    }),
  ];
}
