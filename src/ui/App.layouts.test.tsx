import { expect, it } from "vitest";
import { agents, settle, setup } from "../test/app-harness.js";
import { idleSubscription } from "../test/fixtures.js";
import { BINDINGS } from "./input/bindings.js";
import { applyKeyOverrides } from "./input/key-overrides.js";
import { loadLayoutMemory } from "./layout/layout-memory.js";

function memoryFile(initial: string | null = null) {
  let contents = initial;
  return {
    get contents() {
      return contents;
    },
    async read() {
      return contents;
    },
    async write(next: string) {
      contents = next;
    },
  };
}
const manual = { schedule: () => () => {} };

async function press(
  app: { stdin: { write(input: string): void } },
  keys: string[],
) {
  for (const key of keys) {
    app.stdin.write(key);
    await settle();
  }
}

it("keeps each workspace's split, and restores it after a restart", async () => {
  const file = memoryFile();
  const layouts = await loadLayoutMemory(file, manual);
  const { app } = await setup(
    agents,
    24,
    false,
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    { layouts },
  );
  // Open workspace one, split right, show beta in the new pane: alpha | beta.
  await press(app, ["\r", "\u0002", "%", "g", "t"]);
  expect(app.lastFrame()).toContain("hello alpha");
  expect(app.lastFrame()).toContain("hello beta");
  // Workspace two shows gamma; zoom it there.
  await press(app, ["]", "\u0002", "z"]);
  expect(app.lastFrame()).toContain("hello gamma");
  expect(app.lastFrame()).not.toContain("hello alpha");
  // Back in one, its unzoomed split returns.
  await press(app, ["["]);
  expect(app.lastFrame()).toContain("hello alpha");
  expect(app.lastFrame()).toContain("hello beta");
  // And two is still zoomed.
  await press(app, ["]"]);
  expect(app.lastFrame()).toContain("hello gamma");
  expect(app.lastFrame()).not.toContain("hello alpha");
  await press(app, ["["]);
  await layouts.flush();

  const restarted = await loadLayoutMemory(memoryFile(file.contents), manual);
  const second = await setup(
    agents,
    24,
    false,
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    { layouts: restarted },
  );
  await press(second.app, ["\r"]);
  expect(second.app.lastFrame()).toContain("hello alpha");
  expect(second.app.lastFrame()).toContain("hello beta");
});

it("drops restored panes whose agents no longer exist", async () => {
  const file = memoryFile();
  const layouts = await loadLayoutMemory(file, manual);
  const { app } = await setup(
    agents,
    24,
    false,
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    { layouts },
  );
  await press(app, ["\r", "\u0002", "%", "g", "t"]);
  await layouts.flush();
  const restarted = await loadLayoutMemory(memoryFile(file.contents), manual);
  const second = await setup(
    agents.filter((agent) => agent.id !== "beta"),
    24,
    false,
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    { layouts: restarted },
  );
  await press(second.app, ["\r"]);
  expect(second.app.lastFrame()).toContain("hello alpha");
  expect(second.app.lastFrame()).not.toContain("hello beta");
});

it("runs rebound keys and shows them in the shortcut help", async () => {
  const { bindings, errors } = applyKeyOverrides(
    BINDINGS,
    new Map([
      ["sidebar.toggle", ["|"]],
      ["help", ["F1"]],
    ]),
  );
  expect(errors).toEqual([]);
  const { app } = await setup(
    agents,
    40,
    false,
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    { bindings },
  );
  await press(app, ["\\"]);
  expect(app.lastFrame()).toContain("/repo/one");
  await press(app, ["|"]);
  expect(app.lastFrame()).not.toContain("/repo/one");
  await press(app, ["|", "\u001bOP"]);
  expect(app.lastFrame()).toContain("Keyboard shortcuts");
  expect(app.lastFrame()).toContain(" | ");
});

it("separates sidebar workspaces with a rule and keeps a blank row above the prompt", async () => {
  const { app } = await setup(agents, 30);
  await press(app, ["\r"]);
  const rows = app.lastFrame().split("\n");
  const one = rows.findIndex((row) => row.includes("/repo/one"));
  const two = rows.findIndex((row) => row.includes("/repo/two"));
  expect(two - one).toBe(2);
  expect(rows[one + 1]?.slice(1, 33)).toMatch(/^ *─+ *$/);
  const prompt = rows.findIndex((row) => row.includes("Press i or a"));
  expect(rows[prompt - 1]?.slice(36)).toMatch(/^│ +│ *$/);
});

it("separates sidebar sections with a full-width rule", async () => {
  const harness = await setup(agents, 30);
  harness.updateWorkspace("two", { pinnedAt: "2026-11-06T00:00:10Z" });
  await settle();
  const rows = harness.app.lastFrame().split("\n");
  const project = rows.findIndex((row) => row.startsWith("│Repo"));
  expect(rows.findIndex((row) => row.startsWith("│Pinned"))).toBeLessThan(
    project,
  );
  expect(rows[project - 1]?.slice(1, 33)).toMatch(/^─{32}$/);
});

it("reopens the workspace that was open when the app last closed", async () => {
  const file = memoryFile();
  const layouts = await loadLayoutMemory(file, manual);
  const { app } = await setup(
    agents,
    24,
    false,
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    { layouts },
  );
  // Open workspace two, and show gamma there.
  await press(app, ["j", "\r"]);
  expect(app.lastFrame()).toContain("hello gamma");
  await layouts.flush();

  const restarted = await loadLayoutMemory(memoryFile(file.contents), manual);
  const second = await setup(
    agents,
    24,
    false,
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    { layouts: restarted },
  );
  await settle();
  expect(second.app.lastFrame()).toContain("hello gamma");
  expect(second.app.lastFrame()).not.toContain("hello alpha");
});

it("opens nothing at startup when the remembered workspace is gone", async () => {
  const layouts = await loadLayoutMemory(
    memoryFile(JSON.stringify({ version: 1, workspaces: {}, open: "gone" })),
    manual,
  );
  const { app } = await setup(
    agents,
    24,
    false,
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    { layouts },
  );
  await settle();
  expect(app.lastFrame()).not.toContain("hello alpha");
  await press(app, ["\r"]);
  expect(app.lastFrame()).toContain("hello alpha");
});

function shellApi(): NonNullable<Parameters<typeof setup>[5]> {
  const terminal = {
    id: "shell",
    current: () => null,
    refresh: async () => null,
    write: (data: string) => data.length,
    sendKeys: () => 0,
    capture: async () => ({
      terminalId: "shell",
      requestId: "r",
      lines: ["shell ready"],
      totalLines: 1,
    }),
    rename: async () => {},
    subscribe: idleSubscription,
    kill: async () => {},
  };
  return { ref: () => terminal };
}
async function restartWith(
  keys: string[],
  terminals?: NonNullable<Parameters<typeof setup>[5]>,
) {
  const file = memoryFile();
  const layouts = await loadLayoutMemory(file, manual);
  const first = await setup(
    agents,
    24,
    false,
    {},
    undefined,
    terminals,
    undefined,
    undefined,
    { layouts },
  );
  await press(first.app, keys);
  const before = first.app.lastFrame();
  await layouts.flush();
  const restarted = await loadLayoutMemory(memoryFile(file.contents), manual);
  const second = await setup(
    agents,
    24,
    false,
    {},
    undefined,
    terminals,
    undefined,
    undefined,
    { layouts: restarted },
  );
  await settle();
  return { before, second };
}

it("reopens the agent tab that was selected in the open workspace", async () => {
  const { before, second } = await restartWith(["\r", "g", "t"]);
  expect(before).toContain("hello beta");
  expect(before).not.toContain("hello alpha");
  expect(second.app.lastFrame()).toContain("hello beta");
  expect(second.app.lastFrame()).not.toContain("hello alpha");
});

it("reopens the terminal tab that was selected in the open workspace", async () => {
  const { before, second } = await restartWith(
    ["\r", "g", "t", "g", "t"],
    shellApi(),
  );
  expect(before).toContain("shell ready");
  await settle();
  expect(second.app.lastFrame()).toContain("shell ready");
  expect(second.app.lastFrame()).not.toContain("hello alpha");
});

it("waits for the remembered agent tab when the workspace's terminals list before its agents", async () => {
  const layouts = await loadLayoutMemory(
    memoryFile(
      JSON.stringify({
        version: 1,
        workspaces: {
          one: {
            layout: {
              root: { kind: "pane", id: "0", agentId: "beta" },
              focusedId: "0",
              zoomedId: null,
              nextId: 1,
            },
            tab: "agent:beta",
          },
        },
        open: "one",
      }),
    ),
    manual,
  );
  const [alpha, beta, gamma] = agents;
  if (!alpha || !beta || !gamma) throw Error("missing fixtures");
  const harness = await setup(
    [gamma],
    24,
    false,
    {},
    undefined,
    shellApi(),
    undefined,
    undefined,
    { layouts },
  );
  harness.addWorkspace({
    id: "one",
    projectId: "repo",
    projectRootPath: "/repo",
    activityAt: null,
    statusEnteredAt: null,
    pinnedAt: null,
    workspaceDirectory: "/repo/one",
    name: "/repo/one",
  });
  harness.setTerminals([
    { id: "shell", workspaceId: "one", cwd: "/repo/one", name: "Shell" },
  ]);
  await settle();
  expect(harness.app.lastFrame()).not.toContain("shell ready");
  for (const agent of [alpha, beta])
    harness.agentsPort.handler?.({ kind: "upsert", agent });
  await settle();
  expect(harness.app.lastFrame()).toContain("hello beta");
  expect(harness.app.lastFrame()).not.toContain("shell ready");
});
