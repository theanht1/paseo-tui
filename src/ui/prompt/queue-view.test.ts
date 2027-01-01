import type { PaseoAgentQueueItem } from "@getpaseo/client";
import { describe, expect, it } from "vitest";
import { queueItem } from "../../test/fake-agent-queue.js";
import { BINDINGS } from "../input/bindings.js";
import { shortcutFor } from "../input/keymap.js";
import {
  listedSelection,
  moveSelection,
  NO_SELECTION,
  queueHint,
  queueRows,
  sentSelection,
  targetItem,
} from "./queue-view.js";

const items = ["first", "second\nmore lines", "third", "fourth", "fifth"].map(
  (text, index) => queueItem(`q${index + 1}`, { text }),
);
const fromAgent: PaseoAgentQueueItem["sender"] = {
  kind: "agent_message",
  agentId: "x",
};
function label(
  sender: PaseoAgentQueueItem["sender"],
  text: string,
  overrides: Partial<PaseoAgentQueueItem> = {},
) {
  const item = queueItem("one", { sender, text, ...overrides });
  return queueRows([item], null).rows[0]?.label;
}

describe("queue rows", () => {
  it("lists up to three first lines and counts the rest", () => {
    expect(queueRows(items, null)).toEqual({
      rows: [
        {
          id: "q1",
          label: "⧗ 1. first",
          selected: false,
          sending: false,
        },
        {
          id: "q2",
          label: "⧗ 2. second …",
          selected: false,
          sending: false,
        },
        {
          id: "q3",
          label: "⧗ 3. third",
          selected: false,
          sending: false,
        },
      ],
      more: 2,
    });
  });
  it("scrolls the window to keep the selection visible", () => {
    const view = queueRows(items, "q5");
    expect(view.rows.map((row) => row.id)).toEqual(["q3", "q4", "q5"]);
    expect(view.rows.at(-1)?.selected).toBe(true);
    expect(view.more).toBe(2);
  });
  it.each<[PaseoAgentQueueItem["sender"], string, string]>([
    [{ kind: "user" }, "also update the README", "⧗ 1. also update the README"],
    [
      { kind: "agent_message", agentId: "x", title: "API tests" },
      "all 42 pass",
      '⧗ 1. from "API tests": all 42 pass',
    ],
    [fromAgent, "hi", "⧗ 1. from another agent: hi"],
    [fromAgent, "one\ntwo", "⧗ 1. from another agent: one …"],
    [
      {
        kind: "agent_notification",
        agentId: "x",
        title: "Fix login",
        event: "finished",
      },
      "…",
      '⧗ 1. "Fix login" finished',
    ],
    [
      { kind: "agent_notification", agentId: "x", event: "errored" },
      "…",
      "⧗ 1. another agent failed",
    ],
    [
      {
        kind: "agent_notification",
        agentId: "x",
        title: "Fix login",
        event: "permission-required",
      },
      "…",
      '⧗ 1. "Fix login" needs permission',
    ],
    [
      {
        kind: "agent_notification",
        agentId: "x",
        title: "Fix login",
        event: "closed",
      },
      "…",
      '⧗ 1. "Fix login" closed',
    ],
    [
      {
        kind: "change_request_update",
        url: "https://github.com/o/r/pull/12",
      },
      "…",
      "⧗ 1. PR update: https://github.com/o/r/pull/12",
    ],
  ])("labels a message from %o", (sender, text, expected) => {
    expect(label(sender, text)).toBe(expected);
  });
  it("shows the text of a message from a kind of sender it does not know", () => {
    const sender = JSON.parse('{ "kind": "carrier_pigeon" }');
    expect(label(sender, "coo")).toBe("⧗ 1. coo");
  });
  it("says what a message carries", () => {
    const attachments: PaseoAgentQueueItem["attachments"] = [
      { type: "text", mimeType: "text/plain", text: "log" },
    ];
    expect(label({ kind: "user" }, "", { attachments })).toBe(
      "⧗ 1. (attachments only)",
    );
    expect(label({ kind: "user" }, "see log", { attachments })).toBe(
      "⧗ 1. see log · 1 attachment",
    );
  });
  it("marks a message the host has started sending", () => {
    const { rows } = queueRows(
      [queueItem("one", { state: "dispatching" }), queueItem("two")],
      null,
    );
    expect(rows.map((row) => row.sending)).toEqual([true, false]);
  });
});

describe("queue selection", () => {
  it("starts at the newest going up and the oldest going down, and stops at the ends", () => {
    expect(moveSelection(items, null, -1)).toBe("q5");
    expect(moveSelection(items, null, 1)).toBe("q1");
    expect(moveSelection(items, "q1", -1)).toBe("q1");
    expect(moveSelection(items, "q2", 1)).toBe("q3");
    expect(moveSelection(items, "q5", 1)).toBe("q5");
    expect(moveSelection([], null, 1)).toBeNull();
  });
  const sending = queueItem("sending", { state: "dispatching" });
  const other = queueItem("other", { sender: fromAgent });
  const own = queueItem("own");
  const mixed = [sending, other, own];
  it("acts on the selected message, whatever its state or sender", () => {
    expect(targetItem(mixed, "sending")?.id).toBe("sending");
    expect(targetItem(mixed, "own")?.id).toBe("own");
    expect(targetItem(mixed, "other", true)?.id).toBe("other");
  });
  it("without a selection, acts on the oldest waiting message, or your own to edit", () => {
    expect(targetItem(mixed, null)?.id).toBe("other");
    expect(targetItem(mixed, null, true)?.id).toBe("own");
  });
  it("drops messages that left the queue, and is the same when none did", () => {
    const listed = { selectedId: "own", confirming: "other" };
    expect(listedSelection(mixed, listed)).toBe(listed);
    expect(listedSelection(mixed, NO_SELECTION)).toBe(NO_SELECTION);
    expect(
      listedSelection(mixed, { selectedId: "gone", confirming: "own" }),
    ).toEqual({ selectedId: null, confirming: "own" });
    expect(
      listedSelection(mixed, { selectedId: "own", confirming: "gone" }),
    ).toEqual({ selectedId: "own", confirming: null });
  });
  it("sends the selection along with the message it is at or before", () => {
    const at = (selectedId: string | null) =>
      sentSelection(mixed, { selectedId, confirming: null }, "other").sent;
    expect([at("sending"), at("other")]).toEqual([true, true]);
    expect([at("own"), at("gone"), at(null)]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });
  it("falls back to the oldest when none qualifies, so its refusal is shown", () => {
    expect(targetItem([sending], null)?.id).toBe("sending");
    expect(targetItem([other], null, true)?.id).toBe("other");
    expect(targetItem([], null)).toBeNull();
  });
});

describe("queue hint", () => {
  const label = (action: Parameters<typeof shortcutFor>[0]) =>
    shortcutFor(action, BINDINGS, "Ctrl-B");
  const ready = { paused: false, error: null };
  it("names the queue keys from the effective bindings, or how to resume", () => {
    expect(queueHint(ready, null, label)).toBe(
      "Ctrl-S send now · Ctrl-R edit · Ctrl-O remove · Ctrl-Up Ctrl-Down select",
    );
    expect(queueHint({ ...ready, paused: true }, null, label)).toBe(
      "Queue paused · Enter to resume",
    );
    expect(queueHint(ready, "q2", label)).toBe(
      "Ctrl-O again removes this multi-line message",
    );
  });
  it("says first when a message just sent may not have arrived", () => {
    const old = { paused: true, error: "timed out" };
    expect(queueHint({ ...old, unaccepted: "waiting" }, null, label)).toContain(
      "you can keep typing",
    );
    expect(
      queueHint({ ...old, unaccepted: "unconfirmed" }, null, label),
    ).toContain("Enter tries again");
  });
  it("says when the list may be out of date, even while paused", () => {
    expect(queueHint({ paused: true, error: "timed out" }, null, label)).toBe(
      "Queue not up to date · timed out",
    );
  });
});
