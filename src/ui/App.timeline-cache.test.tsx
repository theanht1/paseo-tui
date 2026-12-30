import { expect, it } from "vitest";
import { createTimelineRegistry } from "../state/timeline-registry.js";
import type { TimelineSnapshot } from "../state/timeline-store.js";
import { agents, settle, settleUntil, setup } from "../test/app-harness.js";
import { timelineStore } from "../test/fixtures.js";

it("shows the cached conversation under an updating line", async () => {
  const snapshot: TimelineSnapshot = {
    status: "updating",
    epoch: "epoch",
    error: null,
    rows: [
      {
        seq: 1,
        timestamp: "t",
        item: { type: "user_message", text: "cached question" },
      },
    ],
    turn: { kind: "idle" },
    pendingPermissions: [],
    lastActionError: null,
    lastNotice: null,
  };
  const { app } = await setup(
    agents,
    24,
    false,
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    {
      timelines: createTimelineRegistry(() =>
        timelineStore({ getSnapshot: () => snapshot }),
      ),
    },
  );
  app.stdin.write("\r");
  await settle();
  await settleUntil(app.lastFrame, "cached question");
  expect(app.lastFrame()).toContain("Updating…");
  expect(app.lastFrame()).not.toContain("Loading history…");
});
