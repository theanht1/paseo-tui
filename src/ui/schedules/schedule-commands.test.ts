import type { PaseoAgent } from "@getpaseo/client";
import { describe, expect, it, test } from "vitest";
import type {
  CreateScheduleInput,
  SchedulePort,
  ScheduleRun,
  ScheduleSummary,
  StoredSchedule,
  UpdateScheduleInput,
} from "../../connection/ports.js";
import { agent } from "../../test/fixtures.js";
import type { CommandItem, CommandStep } from "../command-center/registry.js";
import { type ScheduleDeps, scheduleCommands } from "./schedule-commands.js";

const NOW = Date.parse("2026-11-04T12:00:00Z");
const AGENT_ID = "00000000-0000-4000-8000-000000000001";
const nightly: ScheduleSummary = {
  id: "s1",
  name: "Nightly tests",
  status: "active",
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
  cadence: { type: "every", everyMs: 300_000 },
  target: { type: "agent", agentId: AGENT_ID },
  prompt: "Run the tests",
  nextRunAt: "2026-11-04T12:03:00Z",
  lastRunAt: "2026-11-04T11:58:00Z",
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
};
const paused: ScheduleSummary = {
  ...nightly,
  id: "s2",
  name: null,
  status: "paused",
  prompt: "Summarize open PRs",
  cadence: { type: "cron", expression: "0 9 * * 1-5" },
  target: {
    type: "new-agent",
    config: { provider: "claude", cwd: "/repo/one" },
  },
  nextRunAt: null,
};
const run: ScheduleRun = {
  id: "r1",
  scheduledFor: "2026-11-04T10:00:00Z",
  startedAt: "2026-11-04T10:00:00Z",
  endedAt: "2026-11-04T10:00:12Z",
  status: "failed",
  agentId: AGENT_ID,
  output: null,
  error: "Agent crashed\nstack…",
};
class FakeSchedules implements SchedulePort {
  calls: unknown[][] = [];
  failure: Error | null = null;
  async list() {
    this.calls.push(["list"]);
    return [nightly, paused];
  }
  async inspect(id: string): Promise<StoredSchedule> {
    this.calls.push(["inspect", id]);
    return { ...nightly, runs: [run] };
  }
  async logs(id: string) {
    this.calls.push(["logs", id]);
    return [run];
  }
  async mutate(name: string, id: string) {
    this.calls.push([name, id]);
    if (this.failure) throw this.failure;
  }
  pause = (id: string) => this.mutate("pause", id);
  resume = (id: string) => this.mutate("resume", id);
  runOnce = (id: string) => this.mutate("runOnce", id);
  remove = (id: string) => this.mutate("remove", id);
  async update(id: string, changes: UpdateScheduleInput) {
    this.calls.push(["update", id, changes]);
  }
  async create(input: CreateScheduleInput) {
    this.calls.push(["create", input]);
    return nightly;
  }
}
function deps(overrides: Partial<ScheduleDeps> = {}) {
  const port = new FakeSchedules();
  const notices: string[] = [];
  const opened: string[] = [];
  const alpha: PaseoAgent = agent(AGENT_ID, { title: "Alpha agent" });
  const value: ScheduleDeps = {
    hosts: [{ id: "local", label: "local", port, unavailable: () => null }],
    notify: (text) => notices.push(text),
    agents: [alpha],
    focusedAgent: alpha,
    open: (target) => opened.push(target.id),
    workspaces: [{ key: "one", cwd: "/repo/one", label: "one" }],
    configure: {
      providers: async () => [
        {
          id: "claude",
          label: "Claude",
          available: true,
          error: null,
          defaultModeId: null,
        },
      ],
      models: async () => [
        { id: "opus", label: "Opus", description: null, isDefault: true },
      ],
      modes: async () => [],
    },
    now: () => NOW,
    ...overrides,
  };
  return { value, port, notices, opened };
}
function item(items: readonly CommandItem[], title: string): CommandItem {
  const found = items.find((entry) => entry.title === title);
  if (!found)
    throw Error(
      `No "${title}" in ${items.map((entry) => entry.title).join(", ")}`,
    );
  return found;
}
async function choices(step: CommandStep | undefined) {
  if (step?.kind !== "choice")
    throw Error(`Expected choice, got ${step?.kind}`);
  return step.items();
}
function input(step: CommandStep | undefined, text: string) {
  if (step?.kind !== "input") throw Error(`Expected input, got ${step?.kind}`);
  return step.submit(text);
}
async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("the Command Center offers schedules and a new schedule", () => {
  const titles = scheduleCommands(deps().value).map((entry) => entry.title);
  expect(titles).toEqual(["Schedules…", "New schedule…"]);
});

test("schedules list name, cadence, target, next run and paused state", async () => {
  const { value } = deps();
  const rows = await choices(item(scheduleCommands(value), "Schedules…").run());
  expect(rows.map((row) => [row.title, row.subtitle])).toEqual([
    ["Status: Active", "Show ended schedules"],
    ["New schedule…", "Prompt an agent on a cadence"],
    ["Nightly tests", "every 5m · → Alpha agent · next in 3m"],
    [
      "Summarize open PRs",
      "paused · cron 0 9 * * 1-5 · → new claude agent in /repo/one",
    ],
  ]);
});

async function actions(value: ScheduleDeps, title: string) {
  const rows = await choices(item(scheduleCommands(value), "Schedules…").run());
  return choices(item(rows, title).run());
}

test("an active schedule offers inspect, logs, pause, run now and delete", async () => {
  const titles = (await actions(deps().value, "Nightly tests")).map(
    (row) => row.title,
  );
  expect(titles).toEqual([
    "Inspect",
    "Recent runs",
    "Edit…",
    "Pause…",
    "Run now…",
    "Delete…",
  ]);
  const resumable = (await actions(deps().value, "Summarize open PRs")).map(
    (row) => row.title,
  );
  expect(resumable).toContain("Resume…");
});

test("mutations wait for confirmation and report the outcome", async () => {
  const { value, port, notices } = deps();
  const rows = await actions(value, "Nightly tests");
  for (const [title, call] of [
    ["Pause…", "pause"],
    ["Run now…", "runOnce"],
    ["Delete…", "remove"],
  ] as const) {
    const step = item(rows, title).run();
    expect(step?.kind).toBe("confirm");
    expect(port.calls.some(([name]) => name === call)).toBe(false);
    if (step?.kind === "confirm") step.confirm();
    await flush();
    expect(port.calls.at(-1)).toEqual([call, "s1"]);
  }
  expect(notices).toEqual([
    "Paused Nightly tests",
    "Started Nightly tests",
    "Deleted Nightly tests",
  ]);
});

test("editing goes to the schedule's host, and fails at once while it is offline", async () => {
  const { value, port, notices } = deps();
  const rows = await actions(value, "Nightly tests");
  input(item(rows, "Edit…").run(), "10m");
  await flush();
  expect(port.calls.at(-1)).toEqual(["update", "s1", { cron: "*/10 * * * *" }]);
  let offline: string | null = null;
  const away = await actions(
    {
      ...value,
      hosts: [
        { id: "local", label: "local", port, unavailable: () => offline },
      ],
    },
    "Nightly tests",
  );
  offline = "local is offline";
  input(item(away, "Edit…").run(), "20m");
  await flush();
  expect(port.calls.at(-1)).not.toContainEqual({ cron: "*/20 * * * *" });
  expect(notices).toEqual(["Saved Nightly tests", "! local is offline"]);
});

test("a failed mutation shows the daemon's error", async () => {
  const { value, port, notices } = deps();
  port.failure = Error("Schedule not found");
  const step = item(
    await actions(value, "Summarize open PRs"),
    "Resume…",
  ).run();
  if (step?.kind === "confirm") step.confirm();
  await flush();
  expect(notices).toEqual(["! Schedule not found"]);
});

test("inspect shows the full schedule and recent runs open their agent", async () => {
  const { value, opened } = deps();
  const rows = await actions(value, "Nightly tests");
  const details = await choices(item(rows, "Inspect").run());
  expect(details.map((row) => row.title)).toEqual([
    "Prompt: Run the tests",
    "Cadence: every 5m",
    "Target: Alpha agent",
    "Status: active",
    "Next run: in 3m",
    "Last run: 2m ago",
    "Created: 2026-11-01T00:00:00Z",
    "Runs: 1",
  ]);
  const runs = await choices(item(rows, "Recent runs").run());
  expect(runs.map((row) => [row.title, row.subtitle])).toEqual([
    ["failed · 2h ago · took 12s", "Agent crashed"],
  ]);
  expect(runs[0]?.run()).toBeUndefined();
  expect(opened).toEqual([AGENT_ID]);
});

test("a new schedule for the focused agent asks cadence, prompt and name, then confirms", async () => {
  const { value, port } = deps();
  const cadence = item(scheduleCommands(value), "New schedule…").run();
  const invalid = input(cadence, "7m");
  expect(invalid?.title).toContain("doesn't divide evenly");
  const targets = await choices(input(invalid, "5m"));
  const prompt = item(targets, "Send to Alpha agent").run();
  const name = input(prompt, "Check CI");
  const confirm = input(name, "  ");
  expect(confirm?.kind).toBe("confirm");
  expect(confirm?.title).toBe(
    "Create schedule */5 * * * * → Alpha agent: “Check CI”?",
  );
  expect(port.calls).toEqual([]);
  if (confirm?.kind === "confirm") confirm.confirm();
  await flush();
  expect(port.calls).toEqual([
    [
      "create",
      {
        name: null,
        prompt: "Check CI",
        cron: "*/5 * * * *",
        target: { type: "agent", agentId: AGENT_ID },
      },
    ],
  ]);
});

test("a new schedule can start a configured agent in a workspace", async () => {
  const { value, port, notices } = deps();
  const cadence = item(scheduleCommands(value), "New schedule…").run();
  const targets = await choices(input(cadence, "0 9 * * 1-5"));
  const providers = await choices(item(targets, "New agent in one").run());
  const models = await choices(item(providers, "Claude").run());
  const modes = await choices(item(models, "Opus").run());
  const title = item(modes, "Provider default").run();
  const prompt = input(title, "");
  expect(prompt?.title).toBe("Prompt");
  const emptyPrompt = input(prompt, " ");
  expect(emptyPrompt?.title).toBe("Prompt");
  const name = input(emptyPrompt, "Triage issues");
  const confirm = input(name, "Morning triage");
  if (confirm?.kind === "confirm") confirm.confirm();
  await flush();
  expect(port.calls).toEqual([
    [
      "create",
      {
        name: "Morning triage",
        prompt: "Triage issues",
        cron: "0 9 * * 1-5",
        target: {
          type: "new-agent",
          config: {
            provider: "claude",
            cwd: "/repo/one",
            model: "opus",
            featureValues: { fast_mode: false, ultracode: false },
          },
        },
      },
    ],
  ]);
  expect(notices).toEqual(["Created schedule Nightly tests"]);
});

const finished: ScheduleSummary = {
  ...nightly,
  id: "s3",
  name: "Release notes",
  status: "completed",
  createdAt: "2026-11-02T00:00:00Z",
  nextRunAt: null,
};
const expired: ScheduleSummary = {
  ...nightly,
  id: "s4",
  name: "Old digest",
  createdAt: "2026-11-03T00:00:00Z",
  expiresAt: "2026-11-04T11:00:00Z",
};
function titles(rows: readonly CommandItem[]) {
  return rows.map((row) => row.title);
}

test("schedules switch between active and ended ones, newest first", async () => {
  const { value, port } = deps();
  port.list = async () => [nightly, paused, finished, expired];
  const active = await choices(
    item(scheduleCommands(value), "Schedules…").run(),
  );
  expect(titles(active)).toEqual([
    "Status: Active",
    "New schedule…",
    "Nightly tests",
    "Summarize open PRs",
  ]);
  const ended = await choices(item(active, "Status: Active").run());
  expect(ended.map((row) => [row.title, row.subtitle])).toEqual([
    ["Status: Ended", "Show active schedules"],
    ["New schedule…", "Prompt an agent on a cadence"],
    ["Old digest", "every 5m · → Alpha agent · next in 3m"],
    ["Release notes", "completed · every 5m · → Alpha agent"],
  ]);
  expect(titles(await choices(item(ended, "Status: Ended").run()))).toContain(
    "Nightly tests",
  );
});

test("says so when no schedule matches the status", async () => {
  const { value, port } = deps();
  port.list = async () => [nightly];
  const active = await choices(
    item(scheduleCommands(value), "Schedules…").run(),
  );
  expect(titles(await choices(item(active, "Status: Active").run()))).toEqual([
    "Status: Ended",
    "New schedule…",
    "No ended schedules",
  ]);
});

describe("several hosts", () => {
  function twoHosts() {
    const setup = deps();
    const remote = new FakeSchedules();
    remote.list = async () => [
      {
        ...nightly,
        id: "r1",
        name: "Remote sweep",
        createdAt: "2026-11-03T00:00:00Z",
      },
    ];
    const value: ScheduleDeps = {
      ...setup.value,
      hosts: [
        ...setup.value.hosts,
        { id: "build", label: "build", port: remote, unavailable: () => null },
      ],
    };
    return { value, local: setup.port, remote };
  }
  it("lists every host's schedules with their host until one is chosen", async () => {
    const { value } = twoHosts();
    const all = await choices(
      item(scheduleCommands(value), "Schedules…").run(),
    );
    expect(all.map((row) => [row.title, row.subtitle])).toEqual([
      ["Status: Active", "Show ended schedules"],
      ["Host: All hosts", "Choose a host"],
      ["New schedule…", "Prompt an agent on a cadence"],
      ["Remote sweep", "build · every 5m · → Alpha agent · next in 3m"],
      ["Nightly tests", "local · every 5m · → Alpha agent · next in 3m"],
      [
        "Summarize open PRs",
        "local · paused · cron 0 9 * * 1-5 · → new claude agent in /repo/one",
      ],
    ]);
    const hosts = await choices(item(all, "Host: All hosts").run());
    expect(hosts.map((row) => [row.title, row.subtitle])).toEqual([
      ["All hosts", "current"],
      ["local", undefined],
      ["build", undefined],
    ]);
    const build = await choices(item(hosts, "build").run());
    expect(build.map((row) => [row.title, row.subtitle])).toEqual([
      ["Status: Active", "Show ended schedules"],
      ["Host: build", "Choose a host"],
      ["New schedule…", "Prompt an agent on a cadence"],
      ["Remote sweep", "every 5m · → Alpha agent · next in 3m"],
    ]);
    const ended = await choices(item(build, "Status: Active").run());
    expect(titles(ended)).toContain("Host: build");
  });
  it("sends a schedule's actions to its own host", async () => {
    const { value, local, remote } = twoHosts();
    const all = await choices(
      item(scheduleCommands(value), "Schedules…").run(),
    );
    const step = item(
      await choices(item(all, "Remote sweep").run()),
      "Run now…",
    ).run();
    if (step?.kind === "confirm") step.confirm();
    await flush();
    expect(remote.calls.at(-1)).toEqual(["runOnce", "r1"]);
    expect(local.calls).toEqual([["list"]]);
  });
  it("shows an offline host without asking it, and the rest as usual", async () => {
    const { value, remote } = twoHosts();
    remote.list = async () => {
      throw Error("Transport not connected");
    };
    const offline: ScheduleDeps = {
      ...value,
      hosts: value.hosts.map((host) =>
        host.id === "build"
          ? { ...host, unavailable: () => "build is offline, reconnecting…" }
          : host,
      ),
    };
    const rows = await choices(
      item(scheduleCommands(offline), "Schedules…").run(),
    );
    expect(titles(rows)).toEqual([
      "Status: Active",
      "Host: All hosts",
      "New schedule…",
      "build is offline, reconnecting…",
      "Nightly tests",
      "Summarize open PRs",
    ]);
  });
});

test("shows schedules as unavailable without asking an offline daemon", async () => {
  const { value, port } = deps({
    hosts: [
      {
        id: "local",
        label: "local",
        port: new FakeSchedules(),
        unavailable: () => "Unavailable · local is offline, reconnecting…",
      },
    ],
  });
  port.list = async () => {
    throw Error("Transport not connected");
  };
  const step = item(scheduleCommands(value), "Schedules…").run();
  expect((await choices(step)).map((entry) => entry.title)).toEqual([
    "Status: Active",
    "New schedule…",
    "Unavailable · local is offline, reconnecting…",
  ]);
});
