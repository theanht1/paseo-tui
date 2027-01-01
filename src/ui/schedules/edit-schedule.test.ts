import { expect, test } from "vitest";
import type {
  ScheduleSummary,
  UpdateScheduleInput,
} from "../../connection/ports.js";
import type { CommandItem, CommandStep } from "../command-center/registry.js";
import { type EditScheduleDeps, editScheduleStep } from "./edit-schedule.js";

const nightly: ScheduleSummary = {
  id: "s1",
  name: "Nightly",
  status: "active",
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
  cadence: {
    type: "cron",
    expression: "0 2 * * *",
    timezone: "Europe/Paris",
  },
  target: {
    type: "new-agent",
    config: {
      provider: "claude",
      cwd: "/repo/one",
      model: "opus",
      modeId: "plan",
      thinkingOptionId: "high",
    },
  },
  prompt: "Run the tests\nFix what fails",
  nextRunAt: null,
  lastRunAt: null,
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
};
const heartbeat: ScheduleSummary = {
  ...nightly,
  cadence: { type: "every", everyMs: 90_000 },
  target: { type: "agent", agentId: "00000000-0000-4000-8000-000000000001" },
};
function setup() {
  const updates: [string, UpdateScheduleInput][] = [];
  const notices: string[] = [];
  const deps: EditScheduleDeps = {
    async update(id, changes) {
      updates.push([id, changes]);
    },
    notify: (text) => notices.push(text),
    newAgents: {
      workspaces: [
        { key: "one", cwd: "/repo/one", label: "one" },
        { key: "two", cwd: "/repo/two", label: "two" },
      ],
      configure: {
        providers: async () => [
          {
            id: "codex",
            label: "Codex",
            available: true,
            error: null,
            defaultModeId: null,
          },
          {
            id: "claude",
            label: "Claude",
            available: true,
            error: null,
            defaultModeId: "ask",
          },
        ],
        models: async (provider) =>
          provider === "claude"
            ? [
                {
                  id: "sonnet",
                  label: "Sonnet",
                  description: null,
                  isDefault: true,
                },
                {
                  id: "opus",
                  label: "Opus",
                  description: null,
                  isDefault: false,
                  thinking: {
                    kind: "options",
                    options: [
                      { id: "low", label: "Low" },
                      { id: "high", label: "High" },
                    ],
                  },
                },
              ]
            : [{ id: "gpt", label: "GPT", description: null, isDefault: true }],
        modes: async (provider) =>
          provider === "claude"
            ? [
                { id: "ask", label: "Ask", description: null },
                { id: "plan", label: "Plan", description: null },
              ]
            : [],
      },
    },
  };
  return { deps, updates, notices };
}
async function rows(step: CommandStep | undefined) {
  if (step?.kind !== "choice") throw Error(`Expected choice: ${step?.kind}`);
  return step.items();
}
function pick(items: readonly CommandItem[], title: string) {
  const found = items.find((entry) => entry.title === title);
  if (!found) throw Error(`No ${title}: ${items.map((i) => i.title)}`);
  return found.run();
}
function field(step: CommandStep | undefined) {
  if (step?.kind !== "input") throw Error(`Expected input: ${step?.kind}`);
  return step;
}
async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("a schedule's fields start with their current values", async () => {
  const items = await rows(editScheduleStep(nightly, setup().deps));
  expect(items.map((row) => [row.title, row.subtitle])).toEqual([
    ["Name", "Nightly"],
    ["Prompt", "Run the tests Fix what fails"],
    ["Cadence", "cron 0 2 * * * (Europe/Paris)"],
    ["Workspace", "/repo/one"],
    ["Agent", "claude · opus · plan · high"],
  ]);
  expect(field(pick(items, "Cadence")).initial).toBe("0 2 * * *");
});

test("only the changed fields are sent, and only after saving", async () => {
  const { deps, updates, notices } = setup();
  let items = await rows(editScheduleStep(nightly, deps));
  items = await rows(field(pick(items, "Name")).submit("Weekly"));
  const cadence = field(pick(items, "Cadence"));
  expect(cadence.validate?.("soon")).toBeTruthy();
  items = await rows(cadence.submit("0 3 * * 1"));
  const prompt = field(pick(items, "Prompt"));
  items = await rows(prompt.submit(prompt.initial ?? ""));
  expect(updates).toEqual([]);
  expect(items[0]).toMatchObject({
    title: "Save changes",
    subtitle: "name, cadence",
  });
  expect(pick(items, "Save changes")).toBeUndefined();
  await flush();
  expect(updates).toEqual([["s1", { name: "Weekly", cron: "0 3 * * 1" }]]);
  expect(notices).toEqual(["Saved Weekly"]);
});

test("editing a multi-line prompt keeps its line breaks", async () => {
  const { deps, updates } = setup();
  const items = await rows(editScheduleStep(nightly, deps));
  const prompt = field(pick(items, "Prompt"));
  expect(prompt.initial).not.toContain("\n");
  pick(await rows(prompt.submit(`${prompt.initial} today`)), "Save changes");
  expect(updates).toEqual([
    ["s1", { prompt: "Run the tests\nFix what fails today" }],
  ]);
});

test("choosing another provider clears settings it does not have", async () => {
  const { deps, updates } = setup();
  const items = await rows(editScheduleStep(nightly, deps));
  const providers = await rows(pick(items, "Agent"));
  expect(providers[0]).toMatchObject({ title: "Claude", subtitle: "current" });
  const models = await rows(pick(providers, "Codex"));
  const modes = await rows(pick(models, "GPT"));
  pick(await rows(pick(modes, "Provider default")), "Save changes");
  expect(updates).toEqual([
    [
      "s1",
      {
        newAgent: {
          provider: "codex",
          model: "gpt",
          modeId: null,
          thinkingOptionId: null,
        },
      },
    ],
  ]);
});

test("the current model, mode and thinking come first, and keeping them changes nothing", async () => {
  let items = await rows(editScheduleStep(nightly, setup().deps));
  items = await rows(pick(items, "Agent"));
  for (const title of ["Claude", "Opus", "Plan", "High"]) {
    expect(items[0]?.title).toBe(title);
    items = await rows(items[0]?.run());
  }
  expect(items[0]?.title).toBe("Name");
});

test("another workspace changes only the directory", async () => {
  const { deps, updates } = setup();
  const items = await rows(editScheduleStep(nightly, deps));
  const workspaces = await rows(pick(items, "Workspace"));
  pick(await rows(pick(workspaces, "two")), "Save changes");
  expect(updates).toEqual([["s1", { newAgent: { cwd: "/repo/two" } }]]);
});

test("a heartbeat edits its cadence only, and an unchanged one is not sent", async () => {
  const { deps, updates, notices } = setup();
  const cadence = field(editScheduleStep(heartbeat, deps));
  expect(cadence.initial).toBe("every 90s");
  expect(cadence.validate?.("every 90s")).toBeNull();
  expect(cadence.submit("every 90s")).toBeUndefined();
  cadence.submit("10m");
  await flush();
  expect(updates).toEqual([["s1", { cron: "*/10 * * * *" }]]);
  expect(notices).toEqual(["Saved Nightly"]);
});

test("a rejected update is reported", async () => {
  const { deps, notices } = setup();
  const step = field(
    editScheduleStep(heartbeat, {
      ...deps,
      update: async () => {
        throw Error("local is offline");
      },
    }),
  );
  step.submit("10m");
  await flush();
  expect(notices).toEqual(["! local is offline"]);
});
