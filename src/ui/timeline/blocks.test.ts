import { expect, test } from "vitest";
import { at } from "../../test/at.js";
import {
  blockText,
  isExpandable,
  splitForkHistory,
  toBlocks,
} from "./blocks.js";

function rows(...items: Parameters<typeof toBlocks>[0][number]["item"][]) {
  return items.map((item, seq) => ({ seq: seq + 1, item }));
}
test("merges assistant chunks, preserves boundaries and stable keys", () => {
  const input = rows(
    { type: "assistant_message", text: "hel" },
    { type: "assistant_message", text: "lo" },
  );
  expect(toBlocks(input)).toEqual([
    { kind: "assistant", key: "assistant:1", text: "hello" },
  ]);
  expect(
    toBlocks([
      ...input,
      ...rows(
        { type: "user_message", text: "next" },
        { type: "assistant_message", text: "reply" },
      ),
    ]).map(blockText),
  ).toEqual(["hello", "next", "reply"]);
  expect(at(toBlocks(input.slice(0, 1)), 0).key).toBe(
    at(toBlocks(input), 0).key,
  );
});
test("merges reasoning and leaves wide text to the renderer", () => {
  expect(
    toBlocks(
      rows(
        { type: "reasoning", text: "think" },
        { type: "reasoning", text: " more" },
        { type: "assistant_message", text: "ab界cd界ef" },
      ),
    ),
  ).toEqual([
    { kind: "reasoning", key: "reasoning:1", text: "think more" },
    { kind: "assistant", key: "assistant:3", text: "ab界cd界ef" },
  ]);
});
test("latest tool stays at first position, even across message chunks", () => {
  const a = {
    type: "tool_call",
    callId: "a",
    name: "read",
    status: "running",
    error: null,
    detail: { type: "plain_text", text: "file.ts" },
  } as const;
  const b = { ...a, callId: "b" };
  const latest = { ...a, status: "completed" } as const;
  expect(
    toBlocks(
      rows(a, b, { type: "assistant_message", text: "hel" }, latest, {
        type: "assistant_message",
        text: "lo",
      }),
    ),
  ).toEqual([
    { kind: "tool", key: "tool:a", call: latest },
    { kind: "tool", key: "tool:b", call: b },
    { kind: "assistant", key: "assistant:3", text: "hello" },
  ]);
});
test("unknown types and all other variants remain readable", () => {
  const blocks = toBlocks(
    rows(
      { type: "future_timeline" },
      { type: "future_stream" },
      { type: "todo", items: [{ text: "task", completed: true }] },
      { type: "error", message: "failed" },
      { type: "notification", level: "info", message: "notice" },
      { type: "compaction", status: "completed" },
      {
        type: "plugin",
        id: "p",
        pluginId: "p",
        kind: "x",
        version: 1,
        data: null,
      },
    ),
  );
  expect(blocks.map((b) => b.kind)).toEqual([
    "unknown",
    "unknown",
    "todo",
    "error",
    "notice",
    "notice",
    "notice",
  ]);
  expect(blocks.map(blockText)).toEqual([
    "[future_timeline]",
    "[future_stream]",
    "task",
    "failed",
    "notice",
    "compaction completed",
    "[plugin]",
  ]);
});
test("plans keep their proposal position and show the daemon's outcome", () => {
  const proposal = {
    type: "tool_call",
    callId: "plan-1",
    name: "ExitPlanMode",
    status: "running",
    error: null,
    detail: { type: "plan", text: "# Steps\n1. Edit README" },
  } as const;
  const rejected = {
    ...proposal,
    name: "plan_approval",
    status: "completed",
    metadata: { approved: false },
  } as const;
  // The approval card owns a pending plan; the timeline hides it until it resolves.
  expect(toBlocks(rows(proposal))).toEqual([]);
  const resolved = toBlocks(
    rows(proposal, { type: "user_message", text: "do X instead" }, rejected),
  );
  expect(resolved).toEqual([
    {
      kind: "plan",
      key: "plan:plan-1",
      outcome: "rejected",
      text: "# Steps\n1. Edit README",
    },
    { kind: "user", key: "user:2", text: "do X instead" },
  ]);
  expect(blockText(at(resolved, 0))).toBe(
    "Rejected plan\n# Steps\n1. Edit README",
  );
  expect(
    toBlocks(
      rows(
        { ...rejected, callId: "a", metadata: { approved: true } },
        { ...rejected, callId: "b", status: "canceled", metadata: {} },
        { ...rejected, callId: "c", metadata: {} },
      ),
    ).map((b) => (b.kind === "plan" ? b.outcome : b.kind)),
  ).toEqual(["approved", "canceled", "proposed"]);
});
test("a session switch notice becomes a divider that old history stays above", () => {
  const blocks = toBlocks(
    rows(
      { type: "user_message", text: "before" },
      { type: "assistant_message", text: "answer" },
      {
        type: "assistant_message",
        text: "Claude switched to a new session: old -> new",
      },
      { type: "assistant_message", text: "after" },
    ),
  );
  expect(blocks.map((block) => [block.kind, blockText(block)])).toEqual([
    ["user", "before"],
    ["assistant", "answer"],
    ["notice", "── session cleared ──"],
    ["assistant", "after"],
  ]);
});

const forkHistory = [
  "<chat-history-summary>",
  "Chat history from a previous Paseo agent.",
  "Source agent: Update:",
  "Source directory: /repo",
  "",
  "[User] first ask mentioning </chat-history-summary> literally",
  "[Assistant] reply",
  "</chat-history-summary>",
].join("\n");
test("splits a fork's first message into collapsible history and the prompt", () => {
  const blocks = toBlocks(
    rows({ type: "user_message", text: `${forkHistory}\n\ncarry on` }),
  );
  expect(blocks.map((block) => block.kind)).toEqual(["history", "user"]);
  expect(at(blocks, 0)).toMatchObject({
    key: "history:1",
    source: "Update:",
  });
  expect(blockText(at(blocks, 0))).toContain("[Assistant] reply");
  expect(blockText(at(blocks, 1))).toBe("carry on");
  expect(at(blocks, 1).key).toBe("user:1");
  expect(isExpandable(at(blocks, 0))).toBe(true);
});
test("records the prompt, not the history, as the owner of a fork's message", () => {
  const owners = new Map<number, string>();
  toBlocks(
    rows({ type: "user_message", text: `${forkHistory}\n\ncarry on` }),
    owners,
  );
  expect(owners.get(1)).toBe("user:1");
});
test("leaves a message without a complete history block untouched", () => {
  for (const text of [
    "<chat-history-summary>\nnever closed",
    "plain <chat-history-summary>x</chat-history-summary>",
  ])
    expect(toBlocks(rows({ type: "user_message", text }))).toEqual([
      { kind: "user", key: "user:1", text },
    ]);
});
test("splitForkHistory returns only the fork prompt", () => {
  expect(splitForkHistory(`${forkHistory}\n\ncarry on`)?.prompt).toBe(
    "carry on",
  );
  expect(splitForkHistory("no history")).toBeNull();
});

test("names what a user's message carried, one per line", () => {
  const images = [
    {
      id: "up",
      fileName: "shot.png",
      mimeType: "image/png",
      size: 4,
      path: "/uploads/shot.png",
    },
  ];
  const sent = (id: string) => (id === "mine" ? ["[#12 Fix login]"] : []);
  expect(
    toBlocks(
      rows(
        {
          type: "user_message",
          text: "look",
          messageId: "provider",
          clientMessageId: "mine",
          images,
        },
        { type: "user_message", text: "", messageId: "mine" },
        { type: "user_message", text: "", messageId: "other" },
        { type: "user_message", text: "plain" },
      ),
      undefined,
      sent,
    ).map(blockText),
  ).toEqual([
    "look\n[image shot.png]\n[#12 Fix login]",
    "[#12 Fix login]",
    "[attachment]",
    "plain",
  ]);
});

test("says where a chat switched provider and what it took along", () => {
  const item = {
    type: "provider_switch" as const,
    fromProvider: "claude",
    toProvider: "codex",
    fromModel: "opus",
    toModel: null,
    context: {
      includedItems: 12,
      truncated: true,
      charCount: 79000,
      budgetChars: 80000,
      omittedReasons: ["tail_window_limit", "char_budget", "new_reason"],
    },
  };
  expect(toBlocks(rows(item))).toEqual([
    {
      kind: "notice",
      key: "notice:1",
      text: "── Switched from claude/opus to codex · 12 items transferred (79,000 / 80,000 chars) · Trimmed: older history beyond window, character budget, new_reason",
    },
  ]);
});
