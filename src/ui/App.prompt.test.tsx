import { describe, expect, it } from "vitest";
import { createCompletionAdapter } from "../connection/daemon-adapter.js";
import {
  type CommandListSource,
  UnansweredError,
} from "../connection/ports.js";
import { agents, settle, settleUntil, setup } from "../test/app-harness.js";
import { deferred } from "../test/fake-agent-port.js";
import { promptEditing } from "../test/prompt-editing.js";
import type { AppProps } from "./App.js";

describe("prompt drafts", () => {
  /** Presses each key in turn; a lone Escape needs the parser's timeout to pass. */
  async function type(
    app: Awaited<ReturnType<typeof setup>>["app"],
    ...keys: string[]
  ) {
    for (const key of keys) {
      app.stdin.write(key);
      if (key === "\u001b")
        await new Promise((resolve) => setTimeout(resolve, 40));
      await settle();
    }
  }
  it("keeps the typed message across switching agent tabs", async () => {
    const { app } = await setup();
    await type(app, "\r", "i", ..."half a thought", "\u001b", "g", "t");
    expect(app.lastFrame()).toContain("hello beta");
    expect(app.lastFrame()).not.toContain("half a thought");
    await type(app, "g", "T");
    expect(app.lastFrame()).toContain("half a thought");
  });
  it("keeps the cursor where it was", async () => {
    const { app, ports } = await setup();
    await type(
      app,
      "\r",
      "i",
      "a",
      "d",
      "\u001b[D",
      "\u001b",
      "g",
      "t",
      "g",
      "T",
      "i",
      "b",
      "\r",
    );
    expect(ports.get("alpha")?.sent).toEqual(["abd"]);
  });
  it("forgets the message once it is sent", async () => {
    const { app, ports } = await setup();
    await type(app, "\r", "i", ..."done", "\r");
    expect(ports.get("alpha")?.sent).toEqual(["done"]);
    await type(app, "g", "t", "g", "T");
    expect(app.lastFrame()).toContain("Press i or a to message Alpha agent");
  });
  it("keeps a message that fails to send after its tab was left, and says so", async () => {
    const { app, ports, test } = await setup();
    async function open(tab: string) {
      const found = test.renderer.root.findDescendantById(`tab:agent:${tab}`);
      if (!found) throw Error(`Missing ${tab}`);
      await test.mockMouse.click(found.x + 2, found.y);
      await settle();
    }
    await type(app, "\r", "i", ..."first");
    const alpha = ports.get("alpha");
    if (!alpha) throw Error("alpha timeline was not opened");
    const gate = deferred<void>();
    alpha.sendGate = gate.promise;
    await type(app, "\r");
    await open("beta");
    alpha.sendError = Error("host refused");
    gate.resolve();
    await settle();
    expect(app.lastFrame()).toContain("hello beta");
    expect(app.lastFrame()).toContain("Not sent to Alpha agent: host refused");
    await open("alpha");
    expect(app.lastFrame()).toContain("first");
  });
  it("sends the same prompt under its first id when the answer was lost", async () => {
    const { app, ports } = await setup();
    await type(app, "\r", "i", ..."first");
    const alpha = ports.get("alpha");
    if (!alpha) throw Error("alpha timeline was not opened");
    alpha.sendError = new UnansweredError("Connection lost");
    await type(app, "\r");
    expect(app.lastFrame()).toContain("The host may not have it");
    alpha.sendError = null;
    await type(app, "\r");
    expect(alpha.sent).toEqual(["first", "first"]);
    const [first, second] = alpha.sentExtras;
    expect(first?.messageId).toBeTruthy();
    expect(second).toEqual(first);
  });
  it("sends a prompt changed after a lost answer as a new one", async () => {
    const { app, ports } = await setup();
    await type(app, "\r", "i", ..."first");
    const alpha = ports.get("alpha");
    if (!alpha) throw Error("alpha timeline was not opened");
    alpha.sendError = new UnansweredError("Connection lost");
    await type(app, "\r", "!", "\r");
    const [first, second] = alpha.sentExtras;
    expect(second?.messageId).not.toBe(first?.messageId);
  });
  /** Alpha with "first" sent and its answer lost; the text is still in the prompt. */
  async function lostAnswer() {
    const window = await setup();
    await type(window.app, "\r", "i", ..."first");
    const alpha = window.ports.get("alpha");
    if (!alpha) throw Error("alpha timeline was not opened");
    alpha.sendError = new UnansweredError("Connection lost");
    await type(window.app, "\r");
    alpha.sendError = null;
    const sentId = (index: number) => alpha.sentExtras[index]?.messageId;
    return { ...window, alpha, sentId };
  }
  const ERASE = Array<string>(5).fill("\u007f");
  it("sends the same words as a new prompt once the unsure one was erased", async () => {
    const { app, alpha, sentId } = await lostAnswer();
    await type(app, ...ERASE, ..."first", "\r");
    expect(alpha.sent).toEqual(["first", "first"]);
    expect(sentId(1)).not.toBe(sentId(0));
  });
  it("sends the same words as a new prompt once another was sent instead", async () => {
    const { app, alpha, sentId } = await lostAnswer();
    await type(app, "!", "\r");
    expect(alpha.sent).toEqual(["first", "first!"]);
    await type(app, "i", ..."first", "\r");
    expect(alpha.sent).toEqual(["first", "first!", "first"]);
    expect(sentId(2)).not.toBe(sentId(0));
  });
  it("keeps the id through a retry that the host refused", async () => {
    const { app, alpha, sentId } = await lostAnswer();
    alpha.sendError = Error("Still starting");
    await type(app, "\r");
    alpha.sendError = null;
    await type(app, "\r");
    expect(alpha.sent).toHaveLength(3);
    expect([sentId(1), sentId(2)]).toEqual([sentId(0), sentId(0)]);
  });
  it("asks the host for an unsure prompt when a turn runs without showing it", async () => {
    const { app, alpha, queuePort } = await lostAnswer();
    alpha.startTurn();
    await settle();
    queuePort.error = Error("Connection lost");
    await type(app, "\r");
    expect(app.lastFrame()).toContain("Could not check for your prompt");
    expect(app.lastFrame()).toContain("first");
    queuePort.error = null;
    queuePort.found = "sent";
    await type(app, "\r");
    expect(app.lastFrame()).toContain("Alpha agent already has that prompt");
    expect(alpha.sent).toEqual(["first"]);
    expect(queuePort.enqueued).toEqual([]);
  });
  it("queues an unsure prompt the host does not have while a turn runs", async () => {
    const { app, alpha, queuePort } = await lostAnswer();
    alpha.startTurn();
    await settle();
    await type(app, "\r");
    expect(alpha.sent).toEqual(["first"]);
    expect(queuePort.enqueued).toEqual([["alpha", "first"]]);
  });
  it("clears a prompt the chat already shows instead of sending it again", async () => {
    const { app, ports } = await setup();
    await type(app, "\r", "i", ..."first");
    const alpha = ports.get("alpha");
    if (!alpha) throw Error("alpha timeline was not opened");
    alpha.sendError = new UnansweredError("Connection lost");
    await type(app, "\r");
    alpha.pushItem(alpha.items.length + 1, {
      type: "user_message",
      text: "first",
      clientMessageId: alpha.sentExtras[0]?.messageId ?? "",
    });
    alpha.startTurn();
    await settle();
    await type(app, "\r");
    expect(alpha.sent).toEqual(["first"]);
    expect(app.lastFrame()).toContain("Alpha agent already has that prompt");
    expect(app.lastFrame()).not.toContain("The host may not have it");
  });
  it("leaves the keyboard with the prompt the user moved on to", async () => {
    const { app, ports, test } = await setup();
    await type(app, "\r", "i", ..."first");
    const alpha = ports.get("alpha");
    if (!alpha) throw Error("alpha timeline was not opened");
    const gate = deferred<void>();
    alpha.sendGate = gate.promise;
    await type(app, "\r");
    const beta = test.renderer.root.findDescendantById("tab:agent:beta");
    if (!beta) throw Error("Missing beta");
    await test.mockMouse.click(beta.x + 2, beta.y);
    await settle();
    await type(app, "i", ..."hel");
    gate.resolve();
    await settle();
    await type(app, ..."lo");
    expect(app.lastFrame()).toContain("hello");
    await type(app, "\r");
    expect(ports.get("beta")?.sent).toEqual(["hello"]);
  });
});

describe("prompt history", () => {
  async function history(newest = "newer") {
    const harness = await setup(
      agents,
      24,
      false,
      {},
      undefined,
      undefined,
      undefined,
      undefined,
      {},
      (id) => [
        { type: "user_message", text: `older ${id}` },
        { type: "assistant_message", text: "ok" },
        { type: "user_message", text: `${newest} ${id}` },
      ],
    );
    const type = async (...keys: string[]) => {
      for (const key of keys) {
        harness.app.stdin.write(key);
        await settle();
      }
    };
    await type("\r", "i");
    return { ...harness, type };
  }
  it("recalls older prompts with Up or Ctrl-P and newer ones with Down or Ctrl-N", async () => {
    const { ports, type } = await history();
    await type("\u001b[A", "\u0010", "\u001b[B", "\r");
    await type("i", "\u0010", "\u001b[A", "\u000e", "\r");
    expect(ports.get("alpha")?.sent).toEqual(["newer alpha", "newer alpha"]);
  });
  it.each(["你好", "✅ 👩‍💻"])(
    "puts the cursor after %s in a recalled prompt",
    async (wide) => {
      const { ports, type } = await history(wide);
      await type("\u001b[A", ..."!?", "\r");
      expect(ports.get("alpha")?.sent).toEqual([`${wide} alpha!?`]);
    },
  );
  it("goes back to an empty input past the newest prompt", async () => {
    const { ports, type } = await history();
    await type("\u001b[A", "\u001b[B", ..."fresh", "\r");
    expect(ports.get("alpha")?.sent).toEqual(["fresh"]);
  });
  it("leaves the keys alone once the input has the user's own changes", async () => {
    const { ports, type } = await history();
    await type(..."draft", "\u0010", "\u001b[A", "\r");
    await type("i", "\u001b[A", "!", "\u001b[A", "\u000e", "\r");
    expect(ports.get("alpha")?.sent).toEqual(["draft", "newer alpha!"]);
  });
});

describe("prompt completions and the prompt editor", () => {
  const completions = {
    fileQueries: [] as string[],
    async commands(source: CommandListSource) {
      expect(source).toEqual({ kind: "agent", agentId: "alpha" });
      return [
        {
          name: "compact",
          description: "Compact context",
          argumentHint: "",
          kind: "command" as const,
        },
        {
          name: "review",
          description: "Review code",
          argumentHint: "[pr]",
          kind: "skill" as const,
        },
      ];
    },
    async files(cwd: string, query: string) {
      expect(cwd).toBe("/repo/one");
      this.fileQueries.push(query);
      return [{ path: "src/app.ts", kind: "file" as const }];
    },
  };
  async function open(extra: Partial<AppProps>) {
    const result = await setup(
      agents,
      24,
      false,
      {},
      undefined,
      undefined,
      undefined,
      undefined,
      extra,
    );
    for (const key of ["\r", "i"]) {
      result.app.stdin.write(key);
      await settle();
    }
    return result;
  }
  it("lists slash commands, filters, moves with Ctrl-N and accepts with Tab", async () => {
    const { app, ports } = await open({ completions });
    app.stdin.write("/");
    await settle();
    expect(app.lastFrame()).toContain("/compact");
    expect(app.lastFrame()).toContain("/review");
    app.stdin.write("\u000e");
    await settle();
    expect(app.lastFrame()).not.toContain("New tab ›");
    app.stdin.write("\t");
    await settle();
    expect(app.lastFrame()).toContain("/review ");
    expect(app.lastFrame()).not.toContain("Compact context");
    app.stdin.write("\r");
    await settle();
    expect(ports.get("alpha")?.sent).toEqual(["/review"]);
  });
  it("dismisses with Esc and accepts with a click", async () => {
    const { app, test } = await open({ completions });
    app.stdin.write("/");
    await settle();
    app.stdin.write("\u001b");
    await new Promise((resolve) => setTimeout(resolve, 40));
    await settle();
    expect(app.lastFrame()).not.toContain("Compact context");
    expect(app.lastFrame()).toContain("INSERT");
    app.stdin.write("\u007f");
    await settle();
    app.stdin.write("/");
    await settle();
    const item = test.renderer.root.findDescendantById("completion:1");
    if (!item) throw Error("Missing completion row");
    await test.mockMouse.click(item.x + 1, item.y);
    await settle();
    expect(app.lastFrame()).toContain("/review ");
  });
  it("searches workspace files after @ and inserts @relative/path", async () => {
    const { app } = await open({ completions });
    for (const key of ["@", "a", "p"]) app.stdin.write(key);
    await new Promise((resolve) => setTimeout(resolve, 250));
    await settle();
    expect(completions.fileQueries).toEqual(["ap"]);
    expect(app.lastFrame()).toContain("src/app.ts");
    app.stdin.write("\r");
    await settle();
    expect(app.lastFrame()).toContain("@src/app.ts ");
  });
  it.each([
    ["/", "/compact"],
    ["@", "@src/app.ts"],
  ])("completes %s after and before wide text", async (trigger, completed) => {
    const skill = {
      name: "compact",
      description: "",
      argumentHint: "",
      kind: "skill" as const,
    };
    const { app, ports, test } = await open({
      completions: { ...completions, commands: async () => [skill] },
    });
    await test.mockInput.pasteBracketedText("你好 ✅ 好的");
    for (const key of ["\u001b[D", "\u001b[D", " ", "\u001b[D", trigger]) {
      app.stdin.write(key);
      await settle();
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    await settle();
    for (const key of ["\t", "!", "?", "\r"]) {
      app.stdin.write(key);
      await settle();
    }
    expect(ports.get("alpha")?.sent).toEqual([`你好 ✅ ${completed}!? 好的`]);
  });
  /** Workspace one open in the normal layout, on a host that can run a prompt editor. */
  async function openEditable(keys: string[] = ["\r", "i"]) {
    const fake = promptEditing();
    const result = await setup(
      agents,
      24,
      false,
      {},
      undefined,
      fake.terminals,
      fake.management,
    );
    fake.attach(result);
    for (const key of keys) {
      result.app.stdin.write(key);
      await settle();
    }
    return { ...result, fake };
  }
  it("Ctrl-G edits the prompt in the file editor inside the pane, beside the sidebar", async () => {
    const { app, test, fake, exitTerminal } = await openEditable();
    for (const key of ["h", "i", "\u0007"]) app.stdin.write(key);
    await settleUntil(app.lastFrame, "editing prompt");
    expect(app.lastFrame()).toContain("editing prompt");
    expect(fake.opened[0]?.args.slice(4)).toEqual(["hi", "vim"]);
    // Only the pane is taken: the sidebar and the tab strip stay on screen.
    expect(app.lastFrame()).toContain("/repo/two");
    expect(
      test.renderer.root.findDescendantById("tab:agent:alpha"),
    ).toBeTruthy();
    expect(
      test.renderer.root.findDescendantById("tab:terminal:ed"),
    ).toBeFalsy();
    expect(app.lastFrame()).toContain("Terminal input");
    fake.host.exited = true;
    exitTerminal("ed");
    await settleUntil(app.lastFrame, "edited text");
    expect(app.lastFrame()).toContain("edited text");
    expect(app.lastFrame()).not.toContain("editing prompt");
    expect(fake.removed).toEqual([fake.opened[0]?.args[3]]);
  });
  it("puts the cursor after wide text saved in the editor", async () => {
    const { app, fake, ports, exitTerminal } = await openEditable();
    for (const key of ["h", "i", "\u0007"]) app.stdin.write(key);
    await settleUntil(app.lastFrame, "editing prompt");
    fake.host.saved = "你好 ✅\n👩‍💻 done\n";
    fake.host.exited = true;
    exitTerminal("ed");
    await settleUntil(app.lastFrame, "done");
    for (const key of ["!", "?", "\r"]) {
      app.stdin.write(key);
      await settle();
    }
    expect(ports.get("alpha")?.sent).toEqual(["你好 ✅\n👩‍💻 done!?"]);
  });
  it("Ctrl-G in a split opens the editor in that pane only", async () => {
    // alpha | beta, beta's pane focused.
    const { app, test, fake } = await openEditable([
      "\r",
      "\u0002",
      "%",
      "g",
      "t",
      "i",
    ]);
    for (const key of ["h", "i", "\u0007"]) app.stdin.write(key);
    await settleUntil(app.lastFrame, "editing prompt");
    expect(fake.opened).toHaveLength(1);
    function region(id: string) {
      const found = test.renderer.root.findDescendantById(id);
      if (!found) throw Error(`Missing ${id}`);
      return test
        .captureCharFrame()
        .split("\n")
        .slice(found.y, found.y + found.height)
        .map((line) => line.slice(found.x, found.x + found.width))
        .join("\n");
    }
    expect(region("pane:1")).toContain("editing prompt");
    expect(region("pane:0")).toContain("hello alpha");
    expect(region("pane:0")).not.toContain("editing prompt");
  });
  it("lists the open agent's commands through the daemon adapter", async () => {
    const requests: unknown[] = [];
    const { app } = await open({
      completions: createCompletionAdapter({
        async listCommands(options) {
          requests.push(options);
          return {
            agentId: options.agentId,
            requestId: "r",
            error: null,
            commands: [
              {
                name: "compact",
                description: "Compact context",
                argumentHint: "",
              },
            ],
          };
        },
        async getDirectorySuggestions() {
          return { requestId: "r", error: null, entries: [] };
        },
      }),
    });
    app.stdin.write("/");
    await settle();
    expect(app.lastFrame()).toContain("/compact");
    expect(requests).toEqual([{ agentId: "alpha" }]);
  });
  it("completes / commands and @ files in the new-workspace prompt from the draft config", async () => {
    const sources: CommandListSource[] = [];
    const fileRoots: string[] = [];
    const { app } = await setup(
      agents,
      24,
      false,
      {},
      "agents",
      undefined,
      undefined,
      undefined,
      {
        completions: {
          async commands(source) {
            sources.push(source);
            return [
              {
                name: "compact",
                description: "Compact context",
                argumentHint: "",
                kind: "command",
              },
            ];
          },
          async files(cwd) {
            fileRoots.push(cwd);
            return [{ path: "src/app.ts", kind: "file" }];
          },
        },
      },
    );
    for (const key of ["W", "\r", "\r", "\r", "\r", "\r", "Title", "\r"]) {
      app.stdin.write(key);
      await settle();
    }
    expect(app.lastFrame()).toContain("First prompt");
    app.stdin.write("/");
    await settle();
    expect(app.lastFrame()).toContain("/compact");
    expect(sources).toEqual([
      {
        kind: "draft",
        config: {
          provider: "codex",
          cwd: "/repo",
          model: "best",
          modeId: "ask",
        },
      },
    ]);
    app.stdin.write("\t");
    await settle();
    expect(app.lastFrame()).toContain("/compact ");
    for (const key of ["@", "a", "p"]) app.stdin.write(key);
    await new Promise((resolve) => setTimeout(resolve, 250));
    await settle();
    expect(app.lastFrame()).toContain("src/app.ts");
    expect(fileRoots.at(-1)).toBe("/repo");
    app.stdin.write("\r");
    await settle();
    expect(app.lastFrame()).toContain("/compact @src/app.ts");
    expect(app.lastFrame()).toContain("First prompt");
  });
  it("runs the prompt editor and copy mode from Command Center Actions", async () => {
    const { app, test, fake, exitTerminal } = await openEditable();
    async function pressEscape() {
      test.mockInput.pressEscape();
      await new Promise((resolve) => setTimeout(resolve, 40));
      await settle();
    }
    await pressEscape();
    app.stdin.write(":");
    await settle();
    for (const key of [..."edit prompt", "\r"]) app.stdin.write(key);
    await settleUntil(app.lastFrame, "editing prompt");
    expect(app.lastFrame()).toContain("editing prompt");
    expect(fake.opened[0]?.args.slice(4)).toEqual(["", "vim"]);
    fake.host.exited = true;
    exitTerminal("ed");
    await settleUntil(app.lastFrame, "edited text");
    expect(app.lastFrame()).toContain("edited text");
    expect(app.lastFrame()).toContain("INSERT");
    await pressEscape();
    app.stdin.write(":");
    await settle();
    for (const key of [..."copy mode", "\r"]) app.stdin.write(key);
    await settle();
    expect(app.lastFrame()).toContain("COPY");
  });
});
