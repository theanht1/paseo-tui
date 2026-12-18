import { describe, expect, it } from "vitest";
import type { AgentBackgroundWorkItem } from "../../connection/ports.js";
import type { AgentBackgroundWorkState } from "../../state/background-work.js";
import {
  backgroundWorkCount,
  backgroundWorkPill,
  backgroundWorkRows,
  backgroundWorkText,
  formatBackgroundElapsed,
  listedBackgroundWork,
} from "./background-work.js";

function item(
  id: string,
  overrides: Partial<AgentBackgroundWorkItem> = {},
): AgentBackgroundWorkItem {
  return {
    id,
    kind: "shell",
    description: null,
    command: "npm test",
    startedAt: "2026-11-04T00:00:00Z",
    canStop: true,
    stopToken: `tok-${id}`,
    ...overrides,
  };
}

describe("background work view logic", () => {
  it("excludes heartbeat items and computes count like Paseo Desktop", () => {
    const items = [
      item("s1", { kind: "shell" }),
      item("h1", { kind: "heartbeat" }),
      item("m1", { kind: "monitor" }),
    ];
    expect(listedBackgroundWork(items).map((entry) => entry.id)).toEqual([
      "s1",
      "m1",
    ]);
    expect(
      backgroundWorkCount({
        listed: listedBackgroundWork(items),
        status: "ready",
        summary: { count: 3, runningCount: 2, heartbeatCount: 1 },
      }),
    ).toBe(2);
    expect(
      backgroundWorkCount({
        listed: null,
        status: "loading",
        summary: { count: 3, runningCount: 2, heartbeatCount: 1 },
      }),
    ).toBe(2);
    expect(
      backgroundWorkCount({
        listed: null,
        status: "error",
        summary: { count: 3, runningCount: 2, heartbeatCount: 1 },
      }),
    ).toBe(3);
  });

  it("formats pill copy and hides when nothing is active", () => {
    expect(backgroundWorkPill(undefined, null)).toBeNull();
    expect(
      backgroundWorkPill(undefined, { count: 1, runningCount: 0 }),
    ).toBeNull();
    expect(
      backgroundWorkPill(undefined, { count: 2, runningCount: 1 }),
    ).toEqual({
      count: 1,
      text: "1 background task",
      active: true,
    });
    const readyTwo: AgentBackgroundWorkState = {
      status: "ready",
      items: [item("a"), item("b", { kind: "monitor" })],
      stops: {},
    };
    expect(backgroundWorkPill(readyTwo, null)).toEqual({
      count: 2,
      text: "2 background tasks",
      active: true,
    });
    // Keeps pill visible for an orphan failed stop so user can dismiss it.
    const orphanStop: AgentBackgroundWorkState = {
      status: "ready",
      items: [],
      stops: { "tok-a": { status: "error", item: item("a") } },
    };
    expect(backgroundWorkPill(orphanStop, null)).toEqual({
      count: 1,
      text: "1 background task",
      active: false,
    });
  });

  it("resolves title, distinct command, kind labels, and popup rows", () => {
    expect(
      backgroundWorkText(
        item("a", { description: "Run vitest", command: "npm test" }),
      ),
    ).toEqual({ title: "Run vitest", command: "npm test", kindLabel: "Shell" });
    expect(
      backgroundWorkText(
        item("b", {
          kind: "monitor",
          description: null,
          command: "watch logs",
        }),
      ),
    ).toEqual({ title: "watch logs", command: null, kindLabel: "Monitor" });
    expect(
      backgroundWorkText(
        item("c", { kind: "custom", description: null, command: undefined }),
      ),
    ).toEqual({ title: "Other work", command: null, kindLabel: "Other work" });

    const errorState: AgentBackgroundWorkState = {
      status: "error",
      items: null,
      stops: {},
    };
    expect(backgroundWorkRows(errorState)).toEqual([
      { kind: "error", key: "error", text: "Could not load background work" },
      { kind: "retry", key: "retry", label: "Retry" },
    ]);

    const loadingState: AgentBackgroundWorkState = {
      status: "loading",
      items: null,
      stops: {},
    };
    expect(backgroundWorkRows(loadingState)).toEqual([
      {
        kind: "status",
        key: "waiting",
        text: "Waiting for background work details",
      },
    ]);
  });

  it("formats live elapsed time concisely", () => {
    const start = "2026-11-04T00:00:00Z";
    expect(formatBackgroundElapsed(start, Date.parse(start) + 9_000)).toBe(
      "9s",
    );
    expect(formatBackgroundElapsed(start, Date.parse(start) + 125_000)).toBe(
      "2m 05s",
    );
    expect(formatBackgroundElapsed(start, Date.parse(start) + 3_720_000)).toBe(
      "1h 02m",
    );
  });
});
