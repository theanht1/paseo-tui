import type { PaseoAgentQueueItem } from "@getpaseo/client";
import { expect, it } from "vitest";
import { UnansweredError } from "../connection/ports.js";
import { createAgentQueues } from "../state/agent-queue.js";
import {
  FakeHistory,
  settle,
  settleUntil,
  setup,
} from "../test/app-harness.js";
import { at } from "../test/at.js";
import { deferred } from "../test/fake-agent-port.js";
import { queueItem } from "../test/fake-agent-queue.js";
import { agent, NO_PROJECT_ACTIONS } from "../test/fixtures.js";
import { promptEditing } from "../test/prompt-editing.js";
import type { AppProps } from "./App.js";

const ESCAPE = "\u001b";
const EDIT = "\u0012";
const SEND = "\u0013";
const REMOVE = "\u000f";
const PALETTE = "\u000b";
const EDITOR = "\u0007";
const PREFIX = "\u0002";
const GONE = "That message is no longer queued";
const EMPTY_PROMPT = "Message Alpha agent…";

const running = [
  agent("alpha", { status: "running", title: "Alpha agent" }),
  agent("beta", { title: "Beta agent" }),
];

/** Alpha's turn is running and its prompt has the cursor. */
async function typing({
  extra = {},
  management,
  terminals,
}: {
  extra?: Partial<AppProps>;
  terminals?: AppProps["terminals"];
  management?: AppProps["management"];
} = {}) {
  const result = await setup(
    running,
    30,
    false,
    {},
    undefined,
    terminals,
    management,
    undefined,
    extra,
  );
  const { app, queuePort } = result;
  async function press(...keys: string[]) {
    for (const key of keys) {
      app.stdin.write(key);
      if (key === ESCAPE)
        await new Promise((resolve) => setTimeout(resolve, 40));
      await settle();
    }
  }
  async function paste(text: string) {
    await result.test.mockInput.pasteBracketedText(text);
    await settle();
  }
  await press("\r", "i");
  const port = result.ports.get("alpha");
  if (!port) throw Error("alpha timeline was not opened");
  /** Delivers the host's list of alpha's waiting messages. */
  async function waiting(items: PaseoAgentQueueItem[], held = false) {
    queuePort.push("alpha", { held, items });
    await settle();
  }
  /** Makes the host's next answers wait; returns how to let them through. */
  function hold() {
    const gate = deferred<void>();
    queuePort.gate = gate.promise;
    return async () => {
      gate.resolve();
      await settle();
    };
  }
  /** Moves the selection down, from none to the oldest first. */
  async function selectDown(times: number) {
    for (let i = 0; i < times; i++)
      result.test.mockInput.pressArrow("down", { ctrl: true });
    await settle();
  }
  return { ...result, port, press, paste, waiting, hold, selectDown };
}

it("queues Enter on the host while the agent works, and clears the prompt once accepted", async () => {
  const { app, port, queuePort, press } = await typing();
  await press("next step", "\r");
  expect(queuePort.enqueued).toEqual([["alpha", "next step"]]);
  expect(port.sent).toEqual([]);
  expect(app.lastFrame()).not.toContain("next step");
  expect(app.lastFrame()).toContain(EMPTY_PROMPT);
  expect(app.lastFrame()).toContain("INSERT");
});

it("does not queue a blank message", async () => {
  const { queuePort, press } = await typing();
  await press(" ", "\r");
  expect(queuePort.enqueued).toEqual([]);
});

it("keeps the draft and says why when the host refuses", async () => {
  const { app, queuePort, press } = await typing();
  queuePort.error = Error("Queue is full");
  await press("next step", "\r");
  expect(app.lastFrame()).toContain("next step");
  expect(app.lastFrame()).toContain("Not queued: Queue is full");
  queuePort.error = null;
  await press("\r");
  expect(queuePort.enqueued).toHaveLength(2);
  expect(app.lastFrame()).toContain(EMPTY_PROMPT);
});

it("keeps what was typed while the host was accepting the message", async () => {
  const { app, queuePort, press, hold } = await typing();
  const release = hold();
  await press("first", "\r", "\r", " more");
  expect(app.lastFrame()).toContain("first more");
  await release();
  expect(app.lastFrame()).toContain("more");
  expect(app.lastFrame()).not.toContain("first");
  await press("!", "\r");
  expect(queuePort.enqueued).toEqual([
    ["alpha", "first"],
    ["alpha", "more!"],
  ]);
});

it.each(["你好你好", "ok ✅ done", "你好\n\t✅"])(
  "types on where the cursor was once the host accepted %j",
  async (sent) => {
    const { queuePort, press, paste, hold } = await typing();
    const release = hold();
    await paste(sent);
    await press("\r", ..." abc");
    await release();
    await press("X", "Y", "\r");
    expect(queuePort.enqueued).toEqual([
      ["alpha", sent],
      ["alpha", "abcXY"],
    ]);
  },
);

it("takes an accepted message out of the draft after its pane showed another agent", async () => {
  const { app, press, hold } = await typing();
  const release = hold();
  await press("first", "\r", " more", ESCAPE, "g", "t");
  expect(app.lastFrame()).toContain("hello beta");
  await release();
  await press("g", "T");
  expect(app.lastFrame()).toContain("more");
  expect(app.lastFrame()).not.toContain("first");
});

it("queues a message once when its pane is reopened before the host accepts it", async () => {
  const { app, queuePort, press, hold } = await typing();
  const release = hold();
  await press("first", "\r", ESCAPE, "g", "t", "g", "T", "i", "\r");
  await release();
  expect(queuePort.enqueued).toEqual([["alpha", "first"]]);
  expect(app.lastFrame()).toContain(EMPTY_PROMPT);
  await press("second", "\r");
  expect(queuePort.enqueued).toHaveLength(2);
});

it("accepts Enter again after a refusal that its pane did not wait for", async () => {
  const { queuePort, press, hold } = await typing();
  const release = hold();
  await press("first", "\r", ESCAPE, "g", "t");
  queuePort.error = Error("Queue is full");
  await release();
  queuePort.error = null;
  await press("g", "T", "i", "\r");
  expect(queuePort.enqueued).toEqual([
    ["alpha", "first"],
    ["alpha", "first"],
  ]);
});

it("sends to another agent while the host is accepting a message", async () => {
  const { ports, press, hold } = await typing();
  hold();
  await press("first", "\r", ESCAPE, "g", "t", "i", "hi", "\r");
  expect(ports.get("beta")?.sent).toEqual(["hi"]);
});

it("empties the draft when the split that sent it closes before the host accepts it", async () => {
  const { app, test, queuePort, press, hold } = await typing();
  const release = hold();
  await press(ESCAPE, PREFIX, "%", "i", "first", "\r");
  expect(queuePort.enqueued).toEqual([["alpha", "first"]]);
  await press(ESCAPE, PREFIX, "x");
  expect(test.renderer.root.findDescendantById("pane:1")).toBeFalsy();
  await release();
  await press("g", "t");
  expect(app.lastFrame()).toContain("hello beta");
  await press("g", "T", "i");
  expect(app.lastFrame()).not.toContain("first");
  expect(app.lastFrame()).toContain(EMPTY_PROMPT);
});

it("sends the selected message and those before it with Ctrl-S", async () => {
  const { queuePort, press, waiting, selectDown } = await typing();
  await waiting([queueItem("one"), queueItem("two"), queueItem("three")]);
  await selectDown(2);
  await press(SEND);
  expect(queuePort.promoted).toEqual([["alpha", "two", "steer"]]);
});

it("interrupts from the Command Center", async () => {
  const { queuePort, press, waiting } = await typing();
  await waiting([queueItem("one"), queueItem("two")]);
  await press(PALETTE, "interrupt and send", "\r");
  expect(queuePort.promoted).toEqual([["alpha", "one", "interrupt"]]);
});

it("clears only your own messages from the Command Center", async () => {
  const { app, queuePort, press, waiting } = await typing();
  const sender = { kind: "agent_message", agentId: "beta" } as const;
  await waiting([queueItem("one"), queueItem("theirs", { sender })]);
  await press(PALETTE, "clear message queue", "\r");
  expect(queuePort.withdrawn).toEqual([["alpha", "one"]]);
  expect(app.lastFrame()).toContain("⧗ 1. from another agent: theirs");
});

it("resumes a paused queue with Enter on an empty prompt", async () => {
  const { app, queuePort, press, waiting, hold } = await typing();
  await waiting([queueItem("one"), queueItem("two")], true);
  expect(app.lastFrame()).toContain("Queue paused · Enter to resume");
  const release = hold();
  await press("\r", "\r");
  expect(queuePort.promoted).toEqual([["alpha", "two", "steer"]]);
  queuePort.miss = "already_dispatching";
  await release();
  expect(app.lastFrame()).toContain("That message is already being sent");
});

it("does not resume a paused queue while its list is out of date", async () => {
  const { queuePort, press, waiting } = await typing();
  const items = [queueItem("one")];
  await waiting(items, true);
  queuePort.failReading("alpha", Error("timed out"));
  await press("\r");
  expect(queuePort.promoted).toEqual([]);
  await waiting(items, true);
  await press("\r");
  expect(queuePort.promoted).toEqual([["alpha", "one", "steer"]]);
});

it("does not resume the rest of a paused queue while Ctrl-R is taking a message", async () => {
  const { queuePort, press, waiting, hold } = await typing();
  await waiting([queueItem("one"), queueItem("two")], true);
  const release = hold();
  await press(EDIT, "\r");
  await release();
  expect(queuePort.promoted).toEqual([]);
  await press("\r");
  expect(queuePort.enqueued).toEqual([["alpha", "one"]]);
});

it("moves your message into the prompt with Ctrl-R, after the draft", async () => {
  const { app, queuePort, press, waiting } = await typing();
  const sender = { kind: "agent_message", agentId: "beta" } as const;
  await waiting([queueItem("theirs", { sender }), queueItem("one")]);
  await press("draft", EDIT);
  expect(queuePort.withdrawn).toEqual([["alpha", "one"]]);
  expect(app.lastFrame()).not.toContain("⧗ 2.");
  await press("\r");
  expect(queuePort.enqueued).toEqual([["alpha", "draft\none"]]);
});

it("puts the cursor after wide text moved into the prompt with Ctrl-R", async () => {
  const { queuePort, press, waiting } = await typing();
  await waiting([queueItem("你好吗")]);
  await press(EDIT, "Y", "\r");
  expect(queuePort.enqueued).toEqual([["alpha", "你好吗Y"]]);
});

it("puts the cursor after wide text saved while another agent was on screen", async () => {
  const { queuePort, press, waiting, hold } = await typing();
  await waiting([queueItem("你好吗")]);
  const release = hold();
  await press(EDIT, ESCAPE, "g", "t");
  await release();
  await press("g", "T", "i", "Y", "\r");
  expect(queuePort.enqueued).toEqual([["alpha", "你好吗Y"]]);
});

it("saves the text as a draft when the pane closes before Ctrl-R is answered", async () => {
  const history = new FakeHistory([
    { agent: at(running, 0), projectName: "Repo", workspaceName: null },
  ]);
  function unexpected(): never {
    throw Error("Unexpected workspace action");
  }
  const { app, test, queuePort, press, waiting, hold } = await typing({
    extra: { history },
    management: {
      ...NO_PROJECT_ACTIONS,
      baseBranches: unexpected,
      createWorkspace: unexpected,
      createAgent: unexpected,
      createTerminal: unexpected,
      openFile: unexpected,
      renameWorkspace: unexpected,
      renameTab: unexpected,
      archiveWorkspace: unexpected,
      closeTab: async () => {},
    },
  });
  await waiting([queueItem("one")]);
  const release = hold();
  await press(EDIT, ESCAPE, "Z", "Q", "y");
  expect(test.renderer.root.findDescendantById("tab:agent:alpha")).toBeFalsy();
  await release();
  await press("H");
  // The close notice in the status bar names the agent too; wait for the list's row.
  await settleUntil(
    () => app.lastFrame().trimEnd().split("\n").slice(0, -1).join("\n"),
    "Alpha agent",
  );
  await press("\r");
  await settleUntil(app.lastFrame, "hello alpha");
  await press("i", "!", "\r");
  expect(queuePort.enqueued).toEqual([["alpha", "one!"]]);
});

it("shows the text in a prompt that was reopened before Ctrl-R was answered", async () => {
  const { queuePort, press, waiting, hold } = await typing();
  await waiting([queueItem("one")]);
  const release = hold();
  await press(EDIT, ESCAPE, "g", "t", "g", "T");
  await release();
  await press("i", "!", "\r");
  expect(queuePort.enqueued).toEqual([["alpha", "one!"]]);
});

it("keeps the text when Ctrl-R is answered while a prompt is being sent", async () => {
  const { port, press, waiting, hold } = await typing();
  port.endTurn();
  await waiting([queueItem("one")], true);
  const sending = deferred<void>();
  port.sendGate = sending.promise;
  const release = hold();
  await press("draft", "\r", EDIT);
  expect(port.sent).toEqual(["draft"]);
  await release();
  sending.resolve();
  await settle();
  await press("i", "\r");
  expect(port.sent).toEqual(["draft", "one"]);
});

it("adds the text below the file editor's when Ctrl-R is answered while it is open", async () => {
  const fake = promptEditing();
  const result = await typing({
    management: fake.management,
    terminals: fake.terminals,
  });
  fake.attach(result);
  const { app, queuePort, press, waiting, hold } = result;
  await waiting([queueItem("one")]);
  const release = hold();
  await press(EDIT, "hi", EDITOR);
  await settleUntil(app.lastFrame, "editing prompt");
  await release();
  fake.host.exited = true;
  result.exitTerminal("ed");
  await settleUntil(app.lastFrame, "edited text");
  await press("\r");
  expect(queuePort.enqueued).toEqual([["alpha", "edited text\none"]]);
});

it("keeps the text when Ctrl-R is answered after the tab was left with the file editor open", async () => {
  const fake = promptEditing();
  const result = await typing({
    management: fake.management,
    terminals: fake.terminals,
  });
  fake.attach(result);
  const { app, queuePort, press, waiting, hold } = result;
  await waiting([queueItem("one")]);
  const release = hold();
  await press(EDIT, "hi", EDITOR);
  await settleUntil(app.lastFrame, "editing prompt");
  await press("\u001d", "g", "t");
  expect(app.lastFrame()).toContain("hello beta");
  await release();
  await press("g", "T");
  await settleUntil(app.lastFrame, "editing prompt");
  fake.host.exited = true;
  result.exitTerminal("ed");
  await settleUntil(app.lastFrame, "edited text");
  expect(app.lastFrame()).toContain("one");
  await press(ESCAPE, "g", "t", "g", "T", "i", "\r");
  expect(queuePort.enqueued).toEqual([["alpha", "edited text\none"]]);
});

it("keeps the other pane's text when the pane that opened the file editor is closed", async () => {
  const fake = promptEditing();
  const result = await typing({
    management: fake.management,
    terminals: fake.terminals,
  });
  fake.attach(result);
  const { app, queuePort, press } = result;
  await press(ESCAPE, PREFIX, "%", "i", "zzz");
  await press(ESCAPE, PREFIX, "h", "i", "bbb");
  await press(ESCAPE, PREFIX, "l", "i", EDITOR);
  await settleUntil(app.lastFrame, "editing prompt");
  await press("\u001d", PREFIX, "x");
  fake.host.exited = true;
  result.exitTerminal("ed");
  await settleUntil(app.lastFrame, "edited text");
  await press("i", "\r");
  expect(queuePort.enqueued).toEqual([["alpha", "edited text\nbbb"]]);
});

it("keeps the text when Ctrl-R is answered after the pane that opened the file editor is closed", async () => {
  const fake = promptEditing();
  const result = await typing({
    management: fake.management,
    terminals: fake.terminals,
  });
  fake.attach(result);
  const { app, queuePort, press, waiting, hold } = result;
  await waiting([queueItem("one")]);
  const release = hold();
  await press(ESCAPE, PREFIX, "%", "i", "hi", EDIT, EDITOR);
  await settleUntil(app.lastFrame, "editing prompt");
  await press("\u001d", PREFIX, "x");
  await release();
  fake.host.exited = true;
  result.exitTerminal("ed");
  await settleUntil(app.lastFrame, "edited text");
  await press("i", "\r");
  expect(queuePort.enqueued).toEqual([["alpha", "edited text\none"]]);
});

it("removes another agent's message with Ctrl-O", async () => {
  const { app, queuePort, press, waiting } = await typing();
  const sender = { kind: "agent_message", agentId: "beta" } as const;
  await waiting([queueItem("one", { sender })]);
  expect(app.lastFrame()).toContain("⧗ 1. from another agent: one");
  await press(REMOVE);
  expect(queuePort.withdrawn).toEqual([["alpha", "one"]]);
  expect(app.lastFrame()).not.toContain("⧗ 1.");
});

it("removes two messages when Ctrl-O is pressed twice before the host answers", async () => {
  const { app, queuePort, press, waiting, hold } = await typing();
  await waiting([queueItem("one"), queueItem("two"), queueItem("three")]);
  const release = hold();
  app.stdin.write(REMOVE);
  app.stdin.write(REMOVE);
  await settle();
  expect(queuePort.withdrawn).toEqual([
    ["alpha", "one"],
    ["alpha", "two"],
  ]);
  await release();
  await press();
  expect(app.lastFrame()).toContain("⧗ 1. three");
});

it("removes the selected message, then the oldest, when Ctrl-O is pressed twice", async () => {
  const { app, queuePort, press, waiting, selectDown } = await typing();
  await waiting([queueItem("one"), queueItem("two"), queueItem("three")]);
  await selectDown(2);
  await press(REMOVE, REMOVE);
  expect(queuePort.withdrawn).toEqual([
    ["alpha", "two"],
    ["alpha", "one"],
  ]);
  expect(app.lastFrame()).not.toContain(GONE);
});

it("keeps a message selected when the host refuses to remove it", async () => {
  const { queuePort, press, waiting, selectDown } = await typing();
  await waiting([queueItem("one"), queueItem("two")]);
  await selectDown(2);
  queuePort.error = Error("timed out");
  await press(REMOVE);
  queuePort.error = null;
  await press(REMOVE);
  expect(queuePort.withdrawn).toEqual([
    ["alpha", "two"],
    ["alpha", "two"],
  ]);
});

it.each([
  ["Ctrl-S", SEND],
  ["Enter on a paused queue", "\r"],
])("forgets the selected message once %s has sent it", async (_, key) => {
  const { app, queuePort, press, waiting, selectDown } = await typing();
  await waiting([queueItem("one"), queueItem("two")], true);
  await selectDown(2);
  await press(key);
  expect(queuePort.promoted).toEqual([["alpha", "two", "steer"]]);
  await waiting([queueItem("three")]);
  await press(REMOVE);
  expect(queuePort.withdrawn).toEqual([["alpha", "three"]]);
  expect(app.lastFrame()).not.toContain(GONE);
});

it.each([
  ["Ctrl-S", SEND],
  ["Ctrl-O", REMOVE],
  ["Ctrl-R", EDIT],
])(
  "does nothing on %s but say so once the selected message is gone",
  async (_, key) => {
    const { app, queuePort, press, waiting, selectDown } = await typing();
    await waiting([queueItem("one"), queueItem("two"), queueItem("three")]);
    await selectDown(3);
    await waiting([queueItem("one"), queueItem("two")]);
    await press(key);
    expect(app.lastFrame()).toContain(GONE);
    expect([queuePort.promoted, queuePort.withdrawn]).toEqual([[], []]);
    await press(key);
    expect(
      [...queuePort.promoted, ...queuePort.withdrawn].map(([, id]) => id),
    ).toEqual(["one"]);
  },
);

it("does not turn to the next message when one awaiting its second Ctrl-O is gone", async () => {
  const { app, queuePort, press, waiting } = await typing();
  const two = queueItem("two", { text: "two\nlines" });
  await waiting([queueItem("one", { text: "one\nline" }), two]);
  await press(REMOVE);
  await waiting([two]);
  await press(REMOVE);
  expect(app.lastFrame()).toContain(GONE);
  expect(app.lastFrame()).not.toContain("Ctrl-O again removes");
  await press(REMOVE);
  expect(app.lastFrame()).toContain("Ctrl-O again removes");
  expect(queuePort.withdrawn).toEqual([]);
});

it("asks for a second Ctrl-O before removing a multi-line message", async () => {
  const { app, queuePort, press, waiting } = await typing();
  await waiting([queueItem("one", { text: "line one\nline two" })]);
  expect(app.lastFrame()).toContain("⧗ 1. line one …");
  await press(REMOVE);
  expect(queuePort.withdrawn).toEqual([]);
  expect(app.lastFrame()).toContain(
    "Ctrl-O again removes this multi-line message",
  );
  await press(REMOVE);
  expect(queuePort.withdrawn).toEqual([["alpha", "one"]]);
  expect(app.lastFrame()).not.toContain("⧗ 1.");
});

it("drops the second-press hint once the host has sent the message", async () => {
  const { app, press, waiting } = await typing();
  const one = queueItem("one", { text: "line one\nline two" });
  await waiting([one, queueItem("two")]);
  await press(REMOVE);
  await waiting([queueItem("two")]);
  expect(app.lastFrame()).toContain("⧗ 1. two");
  expect(app.lastFrame()).not.toContain("Ctrl-O again removes");
});

it("says a message is already being sent", async () => {
  const { app, queuePort, press, waiting, selectDown } = await typing();
  await waiting([
    queueItem("one", { state: "dispatching", text: "line one\nline two" }),
    queueItem("two"),
  ]);
  await selectDown(1);
  await press(EDIT);
  expect(queuePort.withdrawn).toEqual([]);
  expect(app.lastFrame()).toContain("That message is already being sent");
  queuePort.miss = "already_dispatching";
  await press(REMOVE);
  expect(app.lastFrame()).not.toContain("Ctrl-O again removes");
  expect(app.lastFrame()).toContain("That message is already being sent");
  expect(app.lastFrame()).toContain("⧗ 1. line one …");
});

it("keeps the draft and asks for an update on an older host", async () => {
  const { app, port, press } = await typing({
    extra: { queues: createAgentQueues(null) },
  });
  await press("next step", "\r");
  expect(app.lastFrame()).toContain("next step");
  expect(app.lastFrame()).toContain(
    "Not queued: Update this agent's host to queue messages",
  );
  expect(port.sent).toEqual([]);
});

it("offers to queue in the empty prompt only on a host that can", async () => {
  const { app } = await typing();
  expect(app.lastFrame()).toContain("Enter queues · Ctrl-S send now");
  const older = await typing({ extra: { queues: createAgentQueues(null) } });
  expect(older.app.lastFrame()).toContain(`${EMPTY_PROMPT}  (/ commands`);
});

it("says when the queue could not be read", async () => {
  const { app, queuePort, waiting } = await typing();
  queuePort.failReading("alpha", Error("timed out"));
  await settle();
  expect(app.lastFrame()).toContain("Queue not up to date · timed out");
  await waiting([]);
  expect(app.lastFrame()).not.toContain("Queue not up to date");
});

it("quits at once with messages queued", async () => {
  let exits = 0;
  const { press, waiting } = await typing({ extra: { onExit: () => exits++ } });
  await press("unsent", "\r");
  await waiting([queueItem("unsent")]);
  await press(PALETTE, "quit", "\r");
  expect(exits).toBe(1);
});

/** Presses `keys` just as the connection drops, so their request is never answered. */
async function pressWhileDropping(
  { queuePort, press }: Awaited<ReturnType<typeof typing>>,
  ...keys: string[]
) {
  queuePort.error = new UnansweredError("Connection lost");
  await press(...keys);
}
async function reconnect({
  queuePort,
  queues,
}: Awaited<ReturnType<typeof typing>>) {
  queuePort.error = null;
  queues.resync();
  await settle();
}

it("moves the message into the prompt after a reconnect when Ctrl-R was not answered", async () => {
  const pane = await typing();
  const { app, queuePort, press, waiting } = pane;
  await waiting([queueItem("one")]);
  await pressWhileDropping(pane, EDIT);
  expect(app.lastFrame()).toContain("⧗ 1. one");
  queuePort.miss = "not_found";
  await reconnect(pane);
  await waiting([]);
  await press("!", "\r");
  expect(queuePort.enqueued).toEqual([["alpha", "one!"]]);
});

it("moves the message into the draft of an agent left before the reconnect", async () => {
  const pane = await typing();
  const { queuePort, press, waiting } = pane;
  await waiting([queueItem("one")]);
  await press("draft");
  await pressWhileDropping(pane, EDIT, ESCAPE, "g", "t");
  queuePort.miss = "not_found";
  await reconnect(pane);
  await press("g", "T", "i", "\r");
  expect(queuePort.enqueued).toEqual([["alpha", "draft\none"]]);
});

it("does not put a message in the prompt that was sent before Ctrl-R reached the host", async () => {
  const pane = await typing();
  const { app, queuePort, waiting } = pane;
  await waiting([queueItem("one")]);
  await pressWhileDropping(pane, EDIT);
  queuePort.miss = "not_found";
  queuePort.found = "sent";
  await reconnect(pane);
  await waiting([]);
  expect(app.lastFrame()).toContain(EMPTY_PROMPT);
  expect(app.lastFrame()).toContain("That message was already sent");
});

it.each(["queued", "sent"] as const)(
  "clears the draft after a reconnect when the host has it %s, keeping what was added",
  async (found) => {
    const pane = await typing();
    const { app, queuePort, press } = pane;
    await pressWhileDropping(pane, "first", "\r", " more");
    expect(app.lastFrame()).toContain("first more");
    queuePort.found = found;
    await reconnect(pane);
    await press("!", "\r");
    expect(queuePort.enqueued).toEqual([
      ["alpha", "first"],
      ["alpha", "more!"],
    ]);
  },
);

it("clears the draft as soon as the host lists the message", async () => {
  const pane = await typing();
  const { app, queuePort, waiting } = pane;
  await pressWhileDropping(pane, "first", "\r");
  await waiting([queueItem(queuePort.enqueuedIds[0] ?? "", { text: "first" })]);
  expect(app.lastFrame()).toContain("⧗ 1. first");
  expect(app.lastFrame()).toContain(EMPTY_PROMPT);
  expect(app.lastFrame()).toContain("The host has your message after all");
});

it("keeps a draft the host may have taken, and Enter sends the same message again", async () => {
  const pane = await typing();
  const { app, port, queuePort, press } = pane;
  await pressWhileDropping(pane, "first", "\r", " more");
  await reconnect(pane);
  expect(app.lastFrame()).toContain("first more");
  expect(app.lastFrame()).toContain("Enter tries again, never twice");
  port.endTurn();
  await press("\r");
  const [id] = queuePort.enqueuedIds;
  expect(queuePort.enqueuedIds).toEqual([id, id]);
  expect(port.sent).toEqual([]);
  expect(app.lastFrame()).not.toContain("first");
  expect(app.lastFrame()).not.toContain("Enter tries again");
  await press("\r");
  expect(port.sent).toEqual(["more"]);
});

it("sends a rewritten draft as a new message", async () => {
  const pane = await typing();
  const { app, queuePort, press } = pane;
  await pressWhileDropping(pane, "a", "\r");
  await reconnect(pane);
  await press("\u007f", "b", "\r");
  expect(queuePort.enqueued).toEqual([
    ["alpha", "a"],
    ["alpha", "b"],
  ]);
  expect(new Set(queuePort.enqueuedIds).size).toBe(2);
  expect(app.lastFrame()).not.toContain("Enter tries again");
});

it("turns to the oldest message after Ctrl-S, even before the host answered it", async () => {
  const { app, queuePort, press, waiting, selectDown, hold } = await typing();
  await waiting([queueItem("one"), queueItem("two"), queueItem("three")]);
  await selectDown(2);
  const release = hold();
  await press(SEND);
  await waiting([queueItem("three")]);
  await press(REMOVE);
  await release();
  expect(app.lastFrame()).not.toContain(GONE);
  expect(queuePort.withdrawn).toEqual([["alpha", "three"]]);
});

it("sends the next message when Ctrl-S is pressed again before the list changed", async () => {
  const { app, queuePort, press, waiting } = await typing();
  await waiting([queueItem("one"), queueItem("two")]);
  await press(SEND, SEND);
  expect(queuePort.promoted.map(([, id]) => id)).toEqual(["one", "two"]);
  queuePort.miss = "not_found";
  await press(SEND);
  expect(app.lastFrame()).not.toContain(GONE);
});

it("keeps a message selected while a paused queue was resuming", async () => {
  const { queuePort, press, waiting, selectDown, hold } = await typing();
  const items = [queueItem("one"), queueItem("two")];
  await waiting(items, true);
  const release = hold();
  await press("\r");
  await waiting([...items, queueItem("three")], true);
  await selectDown(3);
  await release();
  await press(REMOVE);
  expect(queuePort.withdrawn).toEqual([["alpha", "three"]]);
});

it.each([
  ["Ctrl-S", SEND],
  ["Enter on a paused queue", "\r"],
])(
  "says so when a message selected after %s was among those sent",
  async (_, key) => {
    const { app, queuePort, press, waiting, selectDown, hold } = await typing();
    await waiting([queueItem("one")], true);
    const release = hold();
    await press(key);
    await selectDown(1);
    await release();
    await waiting([queueItem("two")]);
    await press(REMOVE);
    expect(app.lastFrame()).toContain(GONE);
    expect(queuePort.withdrawn).toEqual([]);
  },
);
