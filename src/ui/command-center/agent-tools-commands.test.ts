import { describe, expect, it } from "vitest";
import type { ProviderSession } from "../../connection/ports.js";
import { UnansweredError } from "../../connection/ports.js";
import { at } from "../../test/at.js";
import { FakeAgentTools } from "../../test/fake-agent-tools.js";
import { agent } from "../../test/fixtures.js";
import { paneSubagents } from "../subagents/subagent-popup.js";
import type { SubagentEntry } from "../subagents/subagents.js";
import { agentToolsCommands } from "./agent-tools-commands.js";
import type { AgentToolsContext } from "./agent-tools-context.js";
import type { CommandItem, CommandStep } from "./registry.js";

type Result = CommandStep | undefined;
function setup(overrides: Partial<AgentToolsContext> = {}) {
  const tools = new FakeAgentTools();
  const shown: string[] = [];
  const opened: string[] = [];
  const recovered: string[] = [];
  const kept: string[][] = [];
  let work: Promise<void> = Promise.resolve();
  const context: AgentToolsContext = {
    tools,
    agent: agent("a", { provider: "codex", cwd: "/repo" }),
    running: false,
    queued: 0,
    workspace: { key: "one", cwd: "/repo", label: "Repo" },
    subagents: null,
    openSubagent: null,
    now: () => Date.parse("2026-11-03T02:00:00Z"),
    run(_message, start, failed) {
      work = start().then(
        (text) => {
          shown.push(text);
        },
        (error: Error) => {
          failed?.();
          shown.push(`! ${error.message}`);
        },
      );
    },
    keepText: (id, text) => kept.push([id, text]),
    recover: (id) => recovered.push(id),
    async opened({ id }) {
      opened.push(id);
    },
    ...overrides,
  };
  function command(id: string): CommandItem {
    const found = agentToolsCommands(context).find((item) => item.id === id);
    if (!found) throw Error(`No command ${id}`);
    return found;
  }
  return {
    tools,
    shown,
    opened,
    recovered,
    kept,
    command,
    ids: () => agentToolsCommands(context).map(({ id }) => id),
    done: () => work,
  };
}
async function rows(step: Result): Promise<readonly CommandItem[]> {
  if (step?.kind === "choice") return step.items();
  if (step?.kind === "search") return step.search("");
  throw Error(`Expected a list, got ${step?.kind}`);
}
async function pick(step: Result, title: string): Promise<Result> {
  const items = await rows(step);
  const found = items.find((item) => item.title === title);
  if (!found) throw Error(`No ${title} in ${items.map((i) => i.title)}`);
  return found.run();
}
function type(step: Result, text: string): Result {
  if (step?.kind !== "input") throw Error(`Expected input, got ${step?.kind}`);
  return step.submit(text);
}
function message(step: Result) {
  if (step?.kind !== "readOnly")
    throw Error(`Expected a message, got ${step?.kind}`);
  return step.lines().join("\n");
}
async function chooseClaude(step: Result) {
  return pick(await pick(await pick(step, "Claude Code"), "Sonnet"), "Plan");
}
const CLAUDE = {
  provider: "claude",
  model: "sonnet",
  modeId: "plan",
  options: { fast_mode: false, ultracode: false },
};

describe("Switch provider…", () => {
  it("offers the other providers and switches an idle agent at once", async () => {
    const { command, tools, shown, done } = setup();
    const step = command("switch-provider").run();
    expect((await rows(step)).map(({ title }) => title)).toEqual([
      "Claude Code",
    ]);
    expect(await chooseClaude(step)).toBeUndefined();
    await done();
    expect(tools.calls).toEqual([["switch", "a", CLAUDE, "reject"]]);
    expect(shown).toEqual(["Switched to Claude Code"]);
  });
  it("queues the switch with a message, or interrupts, while a turn runs", async () => {
    const { command, tools, shown, done } = setup({ running: true });
    const choice = await chooseClaude(command("switch-provider").run());
    type(await pick(choice, "Switch with the next message…"), "go on");
    await done();
    await pick(choice, "Interrupt and switch now");
    await done();
    expect(tools.calls).toEqual([
      ["switchWithMessage", "a", CLAUDE, "go on"],
      ["switch", "a", CLAUDE, "interrupt"],
    ]);
    expect(shown[0]).toBe("Will switch to Claude Code after this turn");
  });
  it("needs a message on a daemon that can't switch without one", async () => {
    const { command, tools, done } = setup();
    tools.port.switchProvider = null;
    type(await chooseClaude(command("switch-provider").run()), "go on");
    await done();
    expect(tools.calls).toEqual([["switchWithMessage", "a", CLAUDE, "go on"]]);
  });
  it("keeps the message of a switch that failed", async () => {
    const { command, tools, kept, done } = setup();
    tools.port.switchProvider = null;
    tools.error = Error("Connection lost");
    type(await chooseClaude(command("switch-provider").run()), "go on");
    await done();
    expect(kept).toEqual([["a", "go on"]]);
  });
  it("warns that a switch without an answer may have arrived", async () => {
    const { command, tools, shown, done } = setup({ running: true });
    tools.error = new UnansweredError("Connection lost");
    const choice = await chooseClaude(command("switch-provider").run());
    type(await pick(choice, "Switch with the next message…"), "go on");
    await done();
    expect(shown[0]).toContain("The host may have your message");
  });
  it("says what stops it: an old daemon, an offline host, a refusal", async () => {
    const { command, tools, shown, done } = setup();
    tools.error = Error("A permission is waiting");
    await chooseClaude(command("switch-provider").run());
    await done();
    expect(shown).toEqual(["! A permission is waiting"]);
    tools.port.switchProvider = null;
    tools.port.switchWithMessage = null;
    expect(message(command("switch-provider").run())).toBe(
      "Update the Paseo daemon to switch providers (providerSwitching)",
    );
    tools.offline = "build is offline";
    expect(message(command("switch-provider").run())).toBe("build is offline");
  });
});

describe("Reload agent", () => {
  it("reloads an idle agent and loads its chat again", async () => {
    const { command, tools, recovered, done } = setup();
    expect(command("reload-agent").run()).toBeUndefined();
    await done();
    expect(tools.calls).toEqual([["reload", "a"]]);
    expect(recovered).toEqual(["a"]);
  });
  it("asks before it interrupts a turn, and leaves the chat alone when it fails", async () => {
    const { command, tools, recovered, shown, done } = setup({ running: true });
    tools.error = Error("spawn failed");
    const step = command("reload-agent").run();
    expect(tools.calls).toEqual([]);
    if (step?.kind !== "confirm") throw Error("Expected a question");
    step.confirm();
    await done();
    expect(shown).toEqual(["! spawn failed"]);
    expect(recovered).toEqual([]);
  });
});

describe("agent profiles", () => {
  const fast = {
    id: "f",
    name: "Fast",
    provider: "codex",
    model: "best",
    notes: "For small fixes",
  };
  const planner = {
    id: "p",
    name: "Planner",
    provider: "claude",
    model: "sonnet",
    modeId: "plan",
    systemPrompt: "Plan first.",
  };
  it("changes the settings in place on the same provider", async () => {
    const { command, tools, shown, done } = setup();
    tools.stored = [fast, planner];
    await pick(command("apply-profile").run(), "Fast");
    await done();
    expect(tools.calls).toEqual([["apply", "a", { model: "best" }, "codex"]]);
    expect(shown).toEqual(["Applied Fast"]);
  });
  it("switches the chat for a profile of another provider, when the host can", async () => {
    const { command, tools, done } = setup();
    tools.stored = [fast, planner];
    const step = await pick(command("apply-profile").run(), "Planner");
    expect((await rows(step)).map(({ subtitle }) => subtitle)).toEqual([
      "Claude Code · Sonnet · Plan",
    ]);
    await pick(step, "Switch this chat to Claude Code");
    await done();
    expect(tools.calls).toEqual([["switch", "a", CLAUDE, "reject"]]);
    tools.port.switchProvider = null;
    tools.port.switchWithMessage = null;
    expect(
      (await rows(command("apply-profile").run())).map(({ title }) => title),
    ).toEqual(["Fast"]);
  });
  it("saves, renames and removes, keeping what other clients set", async () => {
    const { command, tools, shown, done } = setup();
    tools.stored = [fast];
    type(command("save-profile").run(), "Mine");
    await done();
    const manage = () => command("manage-profiles").run();
    type(await pick(await pick(manage(), "Fast"), "Rename…"), "Quick");
    await done();
    expect(tools.stored).toMatchObject([
      { ...fast, name: "Quick" },
      { name: "Mine", provider: "codex" },
    ]);
    const question = await pick(await pick(manage(), "Quick"), "Remove…");
    if (question?.kind !== "confirm") throw Error("Expected a question");
    question.confirm();
    await done();
    expect(tools.stored.map(({ name }) => name)).toEqual(["Mine"]);
    expect(shown).toEqual([
      "Saved “Mine”",
      "Renamed to Quick",
      "Removed Quick",
    ]);
  });
  it("lists a host's profiles without a focused agent, and says when there are none", async () => {
    const { ids, command, tools } = setup({ agent: undefined });
    expect(ids()).toEqual(["manage-profiles", "import-session"]);
    await expect(rows(command("manage-profiles").run())).rejects.toThrow(
      "No agent profiles yet",
    );
    tools.port.profiles = null;
    expect(message(command("manage-profiles").run())).toBe(
      "Update the Paseo daemon to use agent profiles (agentProfiles)",
    );
  });
});

describe("Import session…", () => {
  function session(id: string, cwd: string): ProviderSession {
    return {
      providerId: "claude",
      providerLabel: "Claude Code",
      providerHandleId: id,
      cwd,
      title: id === "untitled" ? null : id,
      firstPromptPreview: null,
      lastPromptPreview: null,
      lastActivityAt: "2026-11-03T00:00:00Z",
    };
  }
  it("imports a session of the workspace's directory into it and opens its tab", async () => {
    const { command, tools, opened, shown, done } = setup();
    tools.sessions = [
      session("Fix login", "/repo"),
      session("untitled", "/repo"),
    ];
    tools.providerErrors = [{ provider: "codex", message: "not signed in" }];
    const step = command("import-session").run();
    expect(
      (await rows(step)).map(({ title, subtitle }) => [title, subtitle]),
    ).toEqual([
      ["Fix login", "Claude Code · 2h · /repo"],
      ["Untitled session", "Claude Code · 2h · /repo"],
      ["! Could not load codex sessions: not signed in", undefined],
      ["Show all sessions on build…", "From every directory"],
    ]);
    await pick(step, "Fix login");
    await done();
    expect(tools.calls.slice(-1)).toEqual([["import", "Fix login", "one"]]);
    expect([opened, shown]).toEqual([["imported"], ["Imported Fix login"]]);
  });
  it("leaves a session of another directory to its own workspace", async () => {
    const { command, tools, done } = setup();
    tools.sessions = [session("here", "/repo/"), session("there", "/other")];
    const all = await pick(
      command("import-session").run(),
      "Show all sessions on build…",
    );
    await pick(all, "here");
    await done();
    await pick(all, "there");
    await done();
    expect(tools.calls.filter(([name]) => name === "import")).toEqual([
      ["import", "here", "one"],
      ["import", "there", null],
    ]);
    expect(tools.calls.at(1)).toEqual(["sessions", null, ""]);
  });
  it("tells an empty list from one already imported, and an old daemon", async () => {
    const { command, tools } = setup();
    const step = command("import-session").run();
    expect(at(await rows(step), 0).title).toBe("No recent sessions to import.");
    tools.alreadyImported = 3;
    expect(at(await rows(step), 0).title).toBe(
      "All recent sessions are already imported.",
    );
    tools.port.sessions = null;
    expect(message(command("import-session").run())).toBe(
      "Update the Paseo daemon to import sessions (importSessionSearch)",
    );
  });
});

describe("archiving subagents", () => {
  const parent = agent("a");
  const child = (id: string, overrides = {}) =>
    agent(id, { labels: { "paseo.parent-agent-id": "a" }, ...overrides });
  const provided = (id: string, status: "running" | "completed") => ({
    id,
    parentAgentId: "a",
    provider: "claude",
    title: id,
    description: null,
    status,
    createdAt: "2026-11-04T00:00:00Z",
    updatedAt: "2026-11-04T00:00:00Z",
    toolCallId: null,
  });
  const subagents = paneSubagents(
    parent,
    null,
    [
      parent,
      child("idle"),
      child("busy", { status: "running" }),
      child("waiting", { backgroundWork: { count: 1 } }),
    ],
    [
      provided("done", "completed"),
      provided("working", "running"),
      { ...provided("gone", "completed"), archivedAt: "2026-11-04T01:00:00Z" },
    ],
  );
  it("archives every finished one and leaves the rest", async () => {
    const { command, tools, shown, done } = setup({ subagents });
    expect(command("archive-finished-subagents").subtitle).toBe("2 finished");
    command("archive-finished-subagents").run();
    await done();
    expect(tools.calls).toEqual([
      ["archiveAgent", "idle"],
      ["archiveSubagents", "a", ["done"]],
    ]);
    expect(shown).toEqual(["Archived 2 subagents"]);
  });
  it("still archives child agents on a daemon that can't archive provider subagents", async () => {
    const { command, tools, shown, done } = setup({ subagents });
    tools.port.archiveSubagents = null;
    command("archive-finished-subagents").run();
    await done();
    expect(tools.calls).toEqual([["archiveAgent", "idle"]]);
    expect(shown).toEqual([
      "! Archived 1 subagent; 1 failed: Update the Paseo daemon to archive subagents (providerSubagentArchive)",
    ]);
  });
  it("picks one from the list: a child agent asks first, a running provider one can't go", async () => {
    const { command, tools, done } = setup({ subagents });
    const step = command("archive-subagent").run();
    const question = await pick(step, "busy");
    if (question?.kind !== "confirm") throw Error("Expected a question");
    expect(question.title).toContain("still running");
    question.confirm();
    await done();
    expect(message(await pick(step, "working"))).toContain("still running");
    await pick(step, "done");
    await done();
    expect(tools.calls).toEqual([
      ["archiveAgent", "busy"],
      ["archiveSubagents", "a", ["done"]],
    ]);
  });
  it("archives the open subagent, unless it started again", async () => {
    const openSubagent: SubagentEntry = {
      kind: "provider",
      descriptor: provided("done", "completed"),
    };
    const { command, tools, shown, done } = setup({ subagents, openSubagent });
    tools.skipped = ["done"];
    expect(command("archive-subagent").subtitle).toBe("done");
    command("archive-subagent").run();
    await done();
    expect(shown).toEqual(["! done is still running"]);
  });
});
