import type { PaseoAgent } from "@getpaseo/client";
import type {
  SchedulePort,
  ScheduleRun,
  ScheduleSummary,
  ScheduleTargetInput,
} from "../../connection/ports.js";
import { agentName, shortPath } from "../agent/agent-display.js";
import { newAgentFeatureValues } from "../agent/new-agent-features.js";
import {
  agentConfigurationFlow,
  type ConfigurationDeps,
} from "../command-center/create-agent.js";
import type {
  CommandGroup,
  CommandItem,
  CommandStep,
} from "../command-center/registry.js";
import { relativeDuration } from "../usage/usage-meters.js";
import { cadenceLabel, parseCadence } from "./cadence.js";
import { editScheduleStep, type ScheduleNewAgents } from "./edit-schedule.js";

/** One host's schedules. */
export interface ScheduleHost {
  id: string;
  label: string;
  port: SchedulePort;
  /** Why the host's schedules can't be read now (it is offline); null when they can. */
  unavailable(): string | null;
  /** This host's providers and workspaces, for editing what a schedule starts. */
  newAgents?(): ScheduleNewAgents;
}
export interface ScheduleDeps {
  /** Hosts the Schedules view lists; new schedules go to the first (the startup host). */
  hosts: readonly ScheduleHost[];
  /** Shows a short status-bar notice; failures start with `!`. */
  notify(text: string): void;
  /** Known agents, for target names and opening a run's agent. */
  agents: readonly PaseoAgent[];
  focusedAgent: PaseoAgent | undefined;
  open(agent: PaseoAgent): void;
  /** Workspaces a new-agent schedule can start in. */
  workspaces: readonly { key: string; cwd: string; label: string }[];
  /** Provider/model/mode catalog; without it only existing agents can be targeted. */
  configure?: ConfigurationDeps;
  now(): number;
}
/** The desktop app's Schedules filter: Active runs or can resume, Ended never runs again. */
type ScheduleBucket = "active" | "ended";
interface ScheduleView {
  bucket: ScheduleBucket;
  /** The chosen host; null lists every host. */
  hostId: string | null;
}
const BUCKET_LABELS: Record<ScheduleBucket, string> = {
  active: "Active",
  ended: "Ended",
};
function scheduleBucket(
  schedule: ScheduleSummary,
  now: number,
): ScheduleBucket {
  if (schedule.status === "completed") return "ended";
  const expires = schedule.expiresAt ? Date.parse(schedule.expiresAt) : NaN;
  return expires <= now ? "ended" : "active";
}

const GROUP: CommandGroup = "Schedules";
function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
function oneLine(text: string) {
  return text.replace(/\s+/g, " ").trim();
}
function scheduleTitle(schedule: Pick<ScheduleSummary, "name" | "prompt">) {
  return schedule.name?.trim() || oneLine(schedule.prompt);
}
function when(iso: string | null, now: number): string {
  if (!iso) return "—";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  return at >= now
    ? `in ${relativeDuration(at - now)}`
    : `${relativeDuration(now - at)} ago`;
}
function targetLabel(
  target: ScheduleSummary["target"] | ScheduleTargetInput,
  agents: readonly PaseoAgent[],
): string {
  if (target.type === "agent") {
    const known = agents.find((agent) => agent.id === target.agentId);
    return known ? agentName(known) : `agent ${target.agentId.slice(0, 8)}`;
  }
  return `new ${target.config.provider} agent in ${shortPath(target.config.cwd)}`;
}
function summaryLine(schedule: ScheduleSummary, deps: ScheduleDeps): string {
  return [
    schedule.status === "active" ? null : schedule.status,
    cadenceLabel(schedule.cadence),
    `→ ${targetLabel(schedule.target, deps.agents)}`,
    schedule.nextRunAt ? `next ${when(schedule.nextRunAt, deps.now())}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Command Center entries: browse schedules and create one. */
export function scheduleCommands(deps: ScheduleDeps): CommandItem[] {
  return [
    {
      id: "schedules",
      group: GROUP,
      title: "Schedules…",
      keywords: ["cron", "recurring", "automation"],
      run: () => schedulesStep(deps),
    },
    newScheduleItem(deps, "new-schedule"),
  ];
}
function newScheduleItem(deps: ScheduleDeps, id: string): CommandItem {
  return {
    id,
    group: GROUP,
    title: "New schedule…",
    subtitle: "Prompt an agent on a cadence",
    keywords: ["create", "cron", "recurring"],
    run: () => cadenceStep(deps),
  };
}

export function schedulesStep(
  deps: ScheduleDeps,
  view: ScheduleView = { bucket: "active", hostId: null },
): CommandStep {
  return {
    kind: "choice",
    title: "Schedules",
    items: () => listed(deps, view),
  };
}
function statusItem(deps: ScheduleDeps, view: ScheduleView): CommandItem {
  const other = view.bucket === "active" ? "ended" : "active";
  return {
    id: "schedules:status",
    group: GROUP,
    title: `Status: ${BUCKET_LABELS[view.bucket]}`,
    subtitle: `Show ${other} schedules`,
    keywords: ["filter", "active", "ended"],
    run: () => schedulesStep(deps, { ...view, bucket: other }),
  };
}
function hostItem(
  deps: ScheduleDeps,
  view: ScheduleView,
  chosen: ScheduleHost | undefined,
): CommandItem {
  const options = [
    { id: null, label: "All hosts" },
    ...deps.hosts.map((host) => ({ id: host.id, label: host.label })),
  ];
  return {
    id: "schedules:host",
    group: GROUP,
    title: `Host: ${chosen?.label ?? "All hosts"}`,
    subtitle: "Choose a host",
    keywords: ["filter", "host", "server"],
    run: () => ({
      kind: "choice",
      title: "Host",
      items: () =>
        options.map((option) => ({
          id: `schedules:host:${option.id ?? "all"}`,
          group: GROUP,
          title: option.label,
          ...(option.id === (chosen?.id ?? null)
            ? { subtitle: "current" }
            : {}),
          run: () => schedulesStep(deps, { ...view, hostId: option.id }),
        })),
    }),
  };
}
async function listed(
  deps: ScheduleDeps,
  view: ScheduleView,
): Promise<CommandItem[]> {
  const several = deps.hosts.length > 1;
  const chosen = deps.hosts.find((host) => host.id === view.hostId);
  const shown = chosen ? [chosen] : deps.hosts;
  const now = deps.now();
  const results = await Promise.all(
    shown.map(async (host) => {
      const reason = host.unavailable();
      if (reason) return { host, reason, schedules: [] };
      try {
        return { host, reason: null, schedules: await host.port.list() };
      } catch (error) {
        if (!several) throw error;
        return {
          host,
          reason: `${host.label}: ${message(error)}`,
          schedules: [],
        };
      }
    }),
  );
  const rows = results
    .flatMap(({ host, schedules }) =>
      schedules
        .filter((schedule) => scheduleBucket(schedule, now) === view.bucket)
        .map((schedule) => ({ host, schedule })),
    )
    .sort(
      (a, b) =>
        Date.parse(b.schedule.createdAt) - Date.parse(a.schedule.createdAt),
    )
    .map(
      ({ host, schedule }): CommandItem => ({
        id: `schedule:${host.id}:${schedule.id}`,
        group: GROUP,
        title: scheduleTitle(schedule),
        subtitle: [
          several && !chosen ? host.label : null,
          summaryLine(schedule, deps),
        ]
          .filter(Boolean)
          .join(" · "),
        run: () => actionsStep(schedule, host, deps),
      }),
    );
  const unavailable = results.flatMap(({ host, reason }) =>
    reason
      ? [
          {
            id: `schedules:unavailable:${host.id}`,
            group: GROUP,
            title: reason,
            run: () => schedulesStep(deps, view),
          },
        ]
      : [],
  );
  return [
    statusItem(deps, view),
    ...(several ? [hostItem(deps, view, chosen)] : []),
    newScheduleItem(deps, "schedules:new"),
    ...unavailable,
    ...rows,
    ...(rows.length || unavailable.length
      ? []
      : [
          {
            id: "schedules:empty",
            group: GROUP,
            title: `No ${view.bucket} schedules`,
            run: () => schedulesStep(deps, view),
          },
        ]),
  ];
}

function mutation(
  deps: ScheduleDeps,
  action: () => Promise<void>,
  done: string,
): void {
  action().then(
    () => deps.notify(done),
    (error: unknown) => deps.notify(`! ${message(error)}`),
  );
}
function confirmItem(
  id: string,
  title: string,
  question: string,
  confirm: () => void,
): CommandItem {
  return {
    id,
    group: GROUP,
    title,
    run: () => ({ kind: "confirm", title: question, confirm }),
  };
}
function actionsStep(
  schedule: ScheduleSummary,
  host: ScheduleHost,
  deps: ScheduleDeps,
): CommandStep {
  const { port } = host;
  const name = scheduleTitle(schedule);
  const items: CommandItem[] = [
    {
      id: "schedule:inspect",
      group: GROUP,
      title: "Inspect",
      run: () => inspectStep(schedule.id, port, deps),
    },
    {
      id: "schedule:logs",
      group: GROUP,
      title: "Recent runs",
      run: () => runsStep(schedule.id, port, deps),
    },
    {
      id: "schedule:edit",
      group: GROUP,
      title: "Edit…",
      run: () =>
        editScheduleStep(schedule, {
          async update(id, changes) {
            const offline = host.unavailable();
            if (offline) throw Error(offline);
            await port.update(id, changes);
          },
          notify: deps.notify,
          ...(host.newAgents ? { newAgents: host.newAgents() } : {}),
        }),
    },
  ];
  if (schedule.status === "active")
    items.push(
      confirmItem("schedule:pause", "Pause…", `Pause ${name}?`, () =>
        mutation(deps, () => port.pause(schedule.id), `Paused ${name}`),
      ),
    );
  if (schedule.status === "paused")
    items.push(
      confirmItem("schedule:resume", "Resume…", `Resume ${name}?`, () =>
        mutation(deps, () => port.resume(schedule.id), `Resumed ${name}`),
      ),
    );
  items.push(
    confirmItem("schedule:run", "Run now…", `Run ${name} once now?`, () =>
      mutation(deps, () => port.runOnce(schedule.id), `Started ${name}`),
    ),
    confirmItem("schedule:delete", "Delete…", `Delete ${name}?`, () =>
      mutation(deps, () => port.remove(schedule.id), `Deleted ${name}`),
    ),
  );
  return { kind: "choice", title: name, items: () => items };
}

/** Read-only rows: selecting one keeps the view open. */
function infoStep(
  title: string,
  rows: () => Promise<{ title: string; subtitle?: string; run?: () => void }[]>,
): CommandStep {
  const step: CommandStep = {
    kind: "choice",
    title,
    items: async () =>
      (await rows()).map((row, index) => ({
        id: `info:${index}`,
        group: GROUP,
        title: row.title,
        ...(row.subtitle !== undefined ? { subtitle: row.subtitle } : {}),
        run: () => {
          if (!row.run) return step;
          row.run();
          return undefined;
        },
      })),
  };
  return step;
}
function inspectStep(
  id: string,
  port: SchedulePort,
  deps: ScheduleDeps,
): CommandStep {
  return infoStep("Inspect", async () => {
    const schedule = await port.inspect(id);
    const now = deps.now();
    return [
      `Prompt: ${oneLine(schedule.prompt)}`,
      `Cadence: ${cadenceLabel(schedule.cadence)}`,
      `Target: ${targetLabel(schedule.target, deps.agents)}`,
      `Status: ${schedule.status}`,
      `Next run: ${when(schedule.nextRunAt, now)}`,
      `Last run: ${when(schedule.lastRunAt, now)}`,
      `Created: ${schedule.createdAt}`,
      schedule.maxRuns === null ? null : `Max runs: ${schedule.maxRuns}`,
      schedule.expiresAt === null ? null : `Expires: ${schedule.expiresAt}`,
      `Runs: ${schedule.runs.length}`,
    ].flatMap((title) => (title === null ? [] : [{ title }]));
  });
}
function runTitle(run: ScheduleRun, now: number): string {
  const started = Date.parse(run.startedAt);
  const ended = run.endedAt ? Date.parse(run.endedAt) : null;
  const took =
    ended !== null && !Number.isNaN(ended) && !Number.isNaN(started)
      ? ` · took ${Math.max(0, Math.round((ended - started) / 1000))}s`
      : "";
  return `${run.status} · ${when(run.startedAt, now)}${took}`;
}
function runsStep(
  id: string,
  port: SchedulePort,
  deps: ScheduleDeps,
): CommandStep {
  return infoStep("Recent runs", async () => {
    const now = deps.now();
    return (await port.logs(id))
      .toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map((run) => {
        const target = deps.agents.find((agent) => agent.id === run.agentId);
        return {
          title: runTitle(run, now),
          subtitle: (run.error ?? run.output ?? "").split("\n")[0] ?? "",
          ...(target ? { run: () => deps.open(target) } : {}),
        };
      });
  });
}

function cadenceStep(deps: ScheduleDeps, error?: string): CommandStep {
  return {
    kind: "input",
    title: error ? `Cadence · ! ${error}` : "Cadence",
    placeholder: "5m, 1h, 1d or cron like 0 9 * * 1-5",
    submit(text) {
      const parsed = parseCadence(text);
      return parsed.kind === "ok"
        ? targetStep(deps, parsed.cron)
        : cadenceStep(deps, parsed.message);
    },
  };
}
function targetStep(deps: ScheduleDeps, cron: string): CommandStep {
  return {
    kind: "choice",
    title: "Target",
    items: () => {
      const items: CommandItem[] = [];
      const focused = deps.focusedAgent;
      if (focused)
        items.push({
          id: "target:focused",
          group: GROUP,
          title: `Send to ${agentName(focused)}`,
          subtitle: "Prompt the focused agent each run",
          run: () =>
            promptStep(deps, cron, { type: "agent", agentId: focused.id }),
        });
      items.push(
        ...deps.agents
          .filter((agent) => agent.id !== focused?.id && !agent.archivedAt)
          .map((agent) => ({
            id: `target:agent:${agent.id}`,
            group: GROUP,
            title: `Send to ${agentName(agent)}`,
            subtitle: `${agent.provider} · ${shortPath(agent.cwd)}`,
            run: () =>
              promptStep(deps, cron, { type: "agent", agentId: agent.id }),
          })),
      );
      const configure = deps.configure;
      if (configure)
        items.push(
          ...deps.workspaces.map((workspace) => ({
            id: `target:workspace:${workspace.key}`,
            group: GROUP,
            title: `New agent in ${workspace.label}`,
            subtitle: `Start a fresh agent each run · ${shortPath(workspace.cwd)}`,
            run: () =>
              agentConfigurationFlow(
                configure,
                workspace.cwd,
                (input) => {
                  const target: ScheduleTargetInput = {
                    type: "new-agent",
                    config: {
                      provider: input.provider,
                      cwd: input.cwd,
                      model: input.model,
                      ...(input.modeId ? { modeId: input.modeId } : {}),
                      ...(input.thinkingOptionId !== undefined
                        ? { thinkingOptionId: input.thinkingOptionId }
                        : {}),
                      ...(input.title ? { title: input.title } : {}),
                      ...newAgentFeatureValues(input.provider),
                    },
                  };
                  return input.prompt
                    ? nameStep(deps, cron, target, input.prompt)
                    : promptStep(deps, cron, target);
                },
                { title: "Prompt", placeholder: "Prompt sent on each run" },
              ),
          })),
        );
      return items;
    },
  };
}
function promptStep(
  deps: ScheduleDeps,
  cron: string,
  target: ScheduleTargetInput,
): CommandStep {
  return {
    kind: "input",
    title: "Prompt",
    placeholder: "Prompt sent on each run (required)",
    submit: (text) =>
      text.trim()
        ? nameStep(deps, cron, target, text)
        : promptStep(deps, cron, target),
  };
}
function nameStep(
  deps: ScheduleDeps,
  cron: string,
  target: ScheduleTargetInput,
  prompt: string,
): CommandStep {
  return {
    kind: "input",
    title: "Name",
    placeholder: "Schedule name (optional)",
    submit(text) {
      const name = text.trim() || null;
      return {
        kind: "confirm",
        title: `Create schedule ${name ? `${name} · ` : ""}${cron} → ${targetLabel(target, deps.agents)}: “${oneLine(prompt)}”?`,
        confirm() {
          const startup = deps.hosts[0];
          if (!startup) {
            deps.notify("! No host is connected");
            return;
          }
          startup.port.create({ name, prompt, cron, target }).then(
            (created) =>
              deps.notify(`Created schedule ${scheduleTitle(created)}`),
            (error: unknown) => deps.notify(`! ${message(error)}`),
          );
        },
      };
    },
  };
}
