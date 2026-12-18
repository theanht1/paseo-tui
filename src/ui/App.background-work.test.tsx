import { describe, expect, it } from "vitest";
import type {
  AgentBackgroundWorkItem,
  BackgroundWorkObserver,
} from "../connection/ports.js";
import { createBackgroundWorkStore } from "../state/background-work.js";
import {
  agents,
  rowText,
  settle,
  settleUntil,
  setup,
} from "../test/app-harness.js";
import { agent } from "../test/fixtures.js";
import { BINDINGS } from "./input/bindings.js";

describe("background work pill and popup", () => {
  function workStore(initial: readonly AgentBackgroundWorkItem[]) {
    const stopped: string[] = [];
    let stopError: Error | null = null;
    let listError: Error | null = null;
    let items = [...initial];
    let observer: BackgroundWorkObserver | null = null;
    const store = createBackgroundWorkStore({
      canStop: true,
      async list(agentId) {
        if (listError) throw listError;
        return agentId === "alpha" ? items : [];
      },
      observe(next) {
        observer = next;
        return async () => {};
      },
      async stop(agentId, item) {
        stopped.push(`${agentId}:${item.id}`);
        if (stopError) throw stopError;
        items = items.filter((entry) => entry.id !== item.id);
        observer?.update(agentId, items);
      },
    });
    return {
      store,
      stopped,
      setStopError(error: Error | null) {
        stopError = error;
      },
      setListError(error: Error | null) {
        listError = error;
      },
      push(agentId: string, next: readonly AgentBackgroundWorkItem[]) {
        items = [...next];
        observer?.update(agentId, items);
      },
    };
  }

  const withWork = [
    agent("alpha", {
      title: "Alpha",
      cwd: "/repo/one",
      workspaceId: "one",
      backgroundWork: { count: 2, runningCount: 1, heartbeatCount: 1 },
    }),
    ...agents.slice(1),
  ];

  it("shows the background tasks pill excluding heartbeats, opens the popup, and stops tasks", async () => {
    const work = workStore([
      {
        id: "job-1",
        kind: "shell",
        description: "Run test suite",
        command: "npm test",
        startedAt: "2026-11-03T00:00:00Z",
        canStop: true,
        stopToken: "tok-1",
      },
      {
        id: "hb-1",
        kind: "heartbeat",
        description: "Periodic check",
        startedAt: "2026-11-03T00:00:00Z",
      },
    ]);
    const { app, test } = await setup(
      withWork,
      24,
      false,
      {},
      undefined,
      undefined,
      undefined,
      undefined,
      { backgroundWork: work.store },
    );
    app.stdin.write("\r");
    await settleUntil(() => app.lastFrame(), "1 background task");
    expect(rowText(test, "background-work-pill")).toContain(
      "1 background task",
    );
    expect(app.lastFrame()).not.toContain("Periodic check");

    app.stdin.write("b");
    await settle();
    expect(app.lastFrame()).toContain("Background work");
    expect(app.lastFrame()).toContain("Run test suite");
    expect(app.lastFrame()).toContain("npm test");
    expect(app.lastFrame()).toContain("Shell");
    expect(app.lastFrame()).toContain("Stop");

    // Stop the selected task with Enter.
    app.stdin.write("\r");
    await settle();
    expect(work.stopped).toEqual(["alpha:job-1"]);
    app.stdin.write("\x1b");
    await settle();
    expect(
      test.renderer.root.findDescendantById("background-work-pill"),
    ).toBeFalsy();
  });

  it("shows stop errors with dismiss and retries load failures", async () => {
    const job: AgentBackgroundWorkItem = {
      id: "job-1",
      kind: "monitor",
      description: "Watch CI",
      startedAt: "2026-11-03T00:00:00Z",
      canStop: true,
      stopToken: "tok-1",
    };
    const work = workStore([job]);
    work.setListError(Error("network down"));
    const { app, test } = await setup(
      withWork,
      24,
      false,
      {},
      undefined,
      undefined,
      undefined,
      undefined,
      { backgroundWork: work.store },
    );
    app.stdin.write("\r");
    await settleUntil(() => app.lastFrame(), "background task");
    const pill = test.renderer.root.findDescendantById("background-work-pill");
    if (!pill) throw Error("Missing background-work-pill");
    await test.mockMouse.click(pill.x + 1, pill.y);
    await settle();
    expect(app.lastFrame()).toContain("Could not load background work");
    expect(app.lastFrame()).toContain("Retry");

    work.setListError(null);
    app.stdin.write("r");
    await settleUntil(() => app.lastFrame(), "Watch CI");
    expect(app.lastFrame()).toContain("Monitor");

    // Stop failure keeps the error message visible; dismissing clears it after item exits.
    work.setStopError(Error("cannot stop"));
    app.stdin.write("\r");
    await settleUntil(() => app.lastFrame(), "Could not confirm stop.");
    work.push("alpha", []);
    await settle();
    expect(app.lastFrame()).toContain("No longer running");
    expect(app.lastFrame()).toContain("Dismiss");
    app.stdin.write("\r");
    await settle();
    expect(app.lastFrame()).not.toContain("Watch CI");
  });

  it("binds b in pane normal mode for Background work", () => {
    expect(
      BINDINGS.some(
        (b) => b.keys === "b" && b.action.type === "backgroundWork.open",
      ),
    ).toBe(true);
  });
});
