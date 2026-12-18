import { describe, expect, it } from "vitest";
import type { ScheduleSummary } from "../../connection/ports.js";
import {
  formatHeartbeatRunTime,
  heartbeatRows,
  heartbeatsPill,
  selectAgentHeartbeats,
  summarizeAgentHeartbeats,
} from "./heartbeats.js";

function schedule(
  id: string,
  overrides: Partial<ScheduleSummary> = {},
): ScheduleSummary {
  return {
    id,
    name: `Heartbeat ${id}`,
    prompt: `Check ${id}`,
    status: "active",
    cadence: { type: "every", everyMs: 15 * 60_000 },
    target: { type: "agent", agentId: "alpha" },
    createdAt: "2026-11-04T00:00:00Z",
    updatedAt: "2026-11-04T00:00:00Z",
    nextRunAt: "2026-11-04T14:30:00",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    ...overrides,
  };
}

describe("heartbeats view logic", () => {
  it("selects non-completed schedules targeting an agent sorted by earliest active nextRunAt", () => {
    const items = [
      {
        hostId: "h1",
        schedule: schedule("paused", {
          status: "paused",
          nextRunAt: "2026-11-04T10:00:00",
          createdAt: "2026-11-04T00:00:01Z",
        }),
      },
      { hostId: "h1", schedule: schedule("done", { status: "completed" }) },
      {
        hostId: "h1",
        schedule: schedule("other-agent", {
          target: { type: "agent", agentId: "beta" },
        }),
      },
      {
        hostId: "h1",
        schedule: schedule("new-agent", {
          target: {
            type: "new-agent",
            config: { provider: "claude", cwd: "/repo" },
          },
        }),
      },
      {
        hostId: "h1",
        schedule: schedule("later", { nextRunAt: "2026-11-04T16:00:00" }),
      },
      {
        hostId: "h1",
        schedule: schedule("sooner", { nextRunAt: "2026-11-04T12:00:00" }),
      },
    ];
    expect(
      selectAgentHeartbeats(items, "alpha").map((entry) => entry.schedule.id),
    ).toEqual(["sooner", "later", "paused"]);
  });

  it("summarizes count, paused state, and nextRunAt", () => {
    const active = {
      hostId: "h1",
      schedule: schedule("a", { nextRunAt: "2026-11-04T14:30:00" }),
    };
    const paused = {
      hostId: "h1",
      schedule: schedule("b", { status: "paused", nextRunAt: null }),
    };
    expect(summarizeAgentHeartbeats([active, paused])).toEqual({
      count: 2,
      paused: false,
      nextRunAt: "2026-11-04T14:30:00",
    });
    expect(summarizeAgentHeartbeats([paused])).toEqual({
      count: 1,
      paused: true,
      nextRunAt: null,
    });
  });

  it("formats heartbeat run times for same day, same week, and later dates", () => {
    const now = new Date(2026, 10, 4, 10, 0, 0); // Wed Nov 4, 2026
    expect(formatHeartbeatRunTime(new Date(2026, 10, 4, 14, 30, 0), now)).toBe(
      "14:30",
    );
    expect(formatHeartbeatRunTime(new Date(2026, 10, 6, 9, 5, 0), now)).toMatch(
      /09:05$/,
    );
    expect(
      formatHeartbeatRunTime(new Date(2026, 10, 6, 9, 5, 0), now).length,
    ).toBeGreaterThan(5);
    expect(
      formatHeartbeatRunTime(new Date(2026, 10, 20, 8, 15, 0), now),
    ).toMatch(/08:15$/);
  });

  it("formats the pill and popup rows like Paseo Desktop", () => {
    const now = new Date(2026, 10, 4, 10, 0, 0);
    expect(heartbeatsPill([], now)).toBeNull();
    const active = {
      hostId: "h1",
      schedule: schedule("a", {
        name: null,
        prompt: "Check CI status",
        nextRunAt: new Date(2026, 10, 4, 14, 30, 0).toISOString(),
      }),
    };
    const paused = {
      hostId: "h1",
      schedule: schedule("b", {
        name: "Nightly review",
        status: "paused",
        nextRunAt: null,
      }),
    };
    expect(heartbeatsPill([active], now)).toEqual({
      count: 1,
      paused: false,
      text: "1 heartbeat · next 14:30",
    });
    expect(heartbeatsPill([paused, paused], now)).toEqual({
      count: 2,
      paused: true,
      text: "2 heartbeats · Paused",
    });

    const rows = heartbeatRows([active, paused], now);
    expect(rows).toEqual([
      { kind: "manage", key: "manage", label: "Manage heartbeats" },
      {
        kind: "heartbeat",
        key: "h1:a",
        entry: active,
        title: "Check CI status",
        facts: "every 15m · next 14:30",
        paused: false,
      },
      {
        kind: "heartbeat",
        key: "h1:b",
        entry: paused,
        title: "Nightly review",
        facts: "every 15m · Paused",
        paused: true,
      },
    ]);
  });
});
