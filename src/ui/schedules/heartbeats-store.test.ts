import { describe, expect, it } from "vitest";
import type { SchedulePort, ScheduleSummary } from "../../connection/ports.js";
import { createHeartbeatsStore } from "./heartbeats-store.js";
import type { ScheduleHost } from "./schedule-commands.js";

function summary(
  id: string,
  overrides: Partial<ScheduleSummary> = {},
): ScheduleSummary {
  return {
    id,
    name: `Beat ${id}`,
    prompt: `Run ${id}`,
    status: "active",
    cadence: { type: "every", everyMs: 60_000 },
    target: { type: "agent", agentId: "alpha" },
    createdAt: "2026-11-04T00:00:00Z",
    updatedAt: "2026-11-04T00:00:00Z",
    nextRunAt: "2026-11-04T14:30:00Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: null,
    ...overrides,
  };
}

function fakeHost(initial: ScheduleSummary[]) {
  let items = [...initial];
  const calls: unknown[] = [];
  let failPause = false;
  let listCount = 0;
  const port: SchedulePort = {
    async list() {
      listCount++;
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
      if (failPause) throw Error("pause failed");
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
    id: "h1",
    label: "local",
    port,
    unavailable: () => null,
  };
  return {
    host,
    calls,
    get listCount() {
      return listCount;
    },
    setFailPause(value: boolean) {
      failPause = value;
    },
  };
}

describe("heartbeats store", () => {
  it("loads schedules and applies optimistic pause/resume with rollback on error", async () => {
    const fake = fakeHost([summary("s1")]);
    const errors: string[] = [];
    const store = createHeartbeatsStore(
      { hosts: () => [fake.host] },
      (message) => errors.push(message),
    );
    await store.refresh();
    expect(store.getSnapshot().items.map((e) => e.schedule.status)).toEqual([
      "active",
    ]);

    // Pause succeeds optimistically and refetches.
    const pausing = store.togglePause("h1", "s1", false);
    expect(store.getSnapshot().items[0]?.schedule.status).toBe("paused");
    await pausing;
    expect(fake.calls).toContainEqual(["pause", "s1"]);
    expect(store.getSnapshot().items[0]?.schedule.status).toBe("paused");

    // Resume succeeds.
    await store.togglePause("h1", "s1", true);
    expect(fake.calls).toContainEqual(["resume", "s1"]);
    expect(store.getSnapshot().items[0]?.schedule.status).toBe("active");

    // Failed pause rolls back and reports error.
    fake.setFailPause(true);
    await store.togglePause("h1", "s1", false);
    expect(store.getSnapshot().items[0]?.schedule.status).toBe("active");
    expect(errors).toEqual(["! pause failed"]);

    // Run once calls port and refreshes.
    const before = fake.listCount;
    await store.runOnce("h1", "s1");
    expect(fake.calls).toContainEqual(["runOnce", "s1"]);
    expect(fake.listCount).toBeGreaterThan(before);
  });
});
