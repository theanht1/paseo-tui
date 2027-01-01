import { describe, expect, it } from "vitest";
import type { SchedulePort, ScheduleSummary } from "../connection/ports.js";
import {
  agents,
  rowText,
  settle,
  settleUntil,
  setup,
} from "../test/app-harness.js";
import { BINDINGS } from "./input/bindings.js";
import type { ScheduleHost } from "./schedules/schedule-commands.js";

function heartbeatSchedule(
  id: string,
  overrides: Partial<ScheduleSummary> = {},
): ScheduleSummary {
  return {
    id,
    name: `Check ${id}`,
    prompt: `Run check ${id}`,
    status: "active",
    cadence: { type: "every", everyMs: 300_000 },
    target: { type: "agent", agentId: "alpha" },
    createdAt: "2026-11-03T00:00:00Z",
    updatedAt: "2026-11-03T00:00:00Z",
    nextRunAt: "2026-11-03T14:30:00Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    ...overrides,
  };
}

function fakeSchedules(initial: ScheduleSummary[]) {
  let items = [...initial];
  const calls: unknown[] = [];
  const port: SchedulePort = {
    async list() {
      return [...items];
    },
    async inspect() {
      throw Error("unused");
    },
    async logs() {
      return [];
    },
    async pause(id) {
      calls.push(["pause", id]);
      items = items.map((s) =>
        s.id === id ? { ...s, status: "paused" as const } : s,
      );
    },
    async resume(id) {
      calls.push(["resume", id]);
      items = items.map((s) =>
        s.id === id ? { ...s, status: "active" as const } : s,
      );
    },
    async runOnce(id) {
      calls.push(["runOnce", id]);
    },
    async remove(id) {
      calls.push(["remove", id]);
      items = items.filter((s) => s.id !== id);
    },
    async create() {
      throw Error("unused");
    },
    async update() {
      throw Error("unused");
    },
  };
  const host: ScheduleHost = {
    id: "local",
    label: "local",
    port,
    unavailable: () => null,
  };
  return { hosts: { hosts: () => [host] }, calls };
}

describe("heartbeats pill and popup", () => {
  it("shows the heartbeats pill, opens the popup, and supports pause/resume, run now, and manage", async () => {
    const schedules = fakeSchedules([
      heartbeatSchedule("hb-1", { name: "CI watcher" }),
      heartbeatSchedule("hb-done", {
        name: "Finished beat",
        status: "completed",
      }),
      heartbeatSchedule("other-sched", {
        name: "Daily report",
        target: {
          type: "new-agent",
          config: { provider: "claude", cwd: "/repo/one" },
        },
      }),
    ]);
    const { app, test } = await setup(
      agents,
      24,
      false,
      {},
      undefined,
      undefined,
      undefined,
      undefined,
      { schedules: schedules.hosts },
    );
    app.stdin.write("\r");
    await settleUntil(() => app.lastFrame(), "1 heartbeat");
    expect(rowText(test, "heartbeats-pill")).toContain("1 heartbeat");
    expect(app.lastFrame()).not.toContain("Finished beat");

    // Open via `h` shortcut.
    app.stdin.write("h");
    await settle();
    expect(app.lastFrame()).toContain("Heartbeats");
    expect(app.lastFrame()).toContain("Manage heartbeats");
    expect(app.lastFrame()).toContain("CI watcher");
    expect(app.lastFrame()).toContain("every 5m");

    // Move to heartbeat row, pause with `p`, resume with `p`, run now with Enter.
    app.stdin.write("j");
    await settle();
    app.stdin.write("p");
    await settleUntil(() => app.lastFrame(), "Paused");
    expect(schedules.calls).toContainEqual(["pause", "hb-1"]);
    expect(app.lastFrame()).toContain("Resume");

    app.stdin.write("p");
    await settleUntil(() => app.lastFrame(), "Pause");
    expect(schedules.calls).toContainEqual(["resume", "hb-1"]);

    app.stdin.write("\r");
    await settle();
    expect(schedules.calls).toContainEqual(["runOnce", "hb-1"]);

    // Press `m` to open Schedules in the Command Center.
    app.stdin.write("m");
    await settleUntil(() => app.lastFrame(), "Schedules");
    expect(app.lastFrame()).toContain("Schedules");
  });

  it("opens heartbeats popup by clicking the pill and binds h in pane normal mode", async () => {
    const schedules = fakeSchedules([
      heartbeatSchedule("hb-1", { name: "Status ping", status: "paused" }),
    ]);
    const { app, test } = await setup(
      agents,
      24,
      false,
      {},
      undefined,
      undefined,
      undefined,
      undefined,
      { schedules: schedules.hosts },
    );
    app.stdin.write("\r");
    await settleUntil(() => app.lastFrame(), "1 heartbeat · Paused");
    const pill = test.renderer.root.findDescendantById("heartbeats-pill");
    if (!pill) throw Error("Missing heartbeats-pill");
    await test.mockMouse.click(pill.x + 1, pill.y);
    await settle();
    expect(app.lastFrame()).toContain("Status ping");
    expect(
      BINDINGS.some(
        (b) => b.keys === "h" && b.action.type === "heartbeats.open",
      ),
    ).toBe(true);
  });
});
