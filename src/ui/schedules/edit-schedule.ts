import type {
  ScheduleSummary,
  UpdateScheduleInput,
} from "../../connection/ports.js";
import { shortPath } from "../agent/agent-display.js";
import {
  agentConfigurationFlow,
  type ConfigurationDeps,
} from "../command-center/create-agent.js";
import type {
  CommandGroup,
  CommandItem,
  CommandStep,
} from "../command-center/registry.js";
import { cadenceLabel, parseCadence } from "./cadence.js";

/** What the schedule's own host offers the agents a schedule starts. */
export interface ScheduleNewAgents {
  configure: ConfigurationDeps;
  workspaces: readonly { key: string; cwd: string; label: string }[];
}
export interface EditScheduleDeps {
  update(id: string, changes: UpdateScheduleInput): Promise<void>;
  /** Shows a short status-bar notice; failures start with `!`. */
  notify(text: string): void;
  newAgents?: ScheduleNewAgents;
}
interface AgentSettings {
  provider: string;
  model: string | null;
  modeId: string | null;
  thinkingOptionId: string | null;
}
type Target =
  | { kind: "agent" }
  | { kind: "new-agent"; cwd: string; settings: AgentSettings };
interface Draft {
  name: string;
  prompt: string;
  cadence: string;
  target: Target;
}

const GROUP: CommandGroup = "Schedules";
/** Stands for a line break in the one-line prompt field, which drops real ones. */
const NEWLINE = "⏎";

function cadenceText({ cadence }: ScheduleSummary): string {
  return cadence.type === "cron" ? cadence.expression : cadenceLabel(cadence);
}
function draftOf(schedule: ScheduleSummary): Draft {
  const { target } = schedule;
  return {
    name: schedule.name ?? "",
    prompt: schedule.prompt,
    cadence: cadenceText(schedule),
    target:
      target.type === "agent"
        ? { kind: "agent" }
        : {
            kind: "new-agent",
            cwd: target.config.cwd,
            settings: {
              provider: target.config.provider,
              model: target.config.model ?? null,
              modeId: target.config.modeId ?? null,
              thinkingOptionId: target.config.thinkingOptionId ?? null,
            },
          },
  };
}
function sameSettings(a: AgentSettings, b: AgentSettings) {
  return (
    a.provider === b.provider &&
    a.model === b.model &&
    a.modeId === b.modeId &&
    a.thinkingOptionId === b.thinkingOptionId
  );
}
/** The draft's differences from the schedule, with the names of the changed fields. */
function changesOf(original: Draft, draft: Draft) {
  const changes: UpdateScheduleInput = {};
  const fields: string[] = [];
  const name = draft.name.trim();
  if (name !== original.name.trim()) {
    changes.name = name || null;
    fields.push("name");
  }
  if (draft.prompt !== original.prompt) {
    changes.prompt = draft.prompt;
    fields.push("prompt");
  }
  if (draft.cadence !== original.cadence) {
    const parsed = parseCadence(draft.cadence);
    if (parsed.kind === "ok") {
      changes.cron = parsed.cron;
      fields.push("cadence");
    }
  }
  if (
    original.target.kind === "new-agent" &&
    draft.target.kind === "new-agent"
  ) {
    const moved = draft.target.cwd !== original.target.cwd;
    const configured = !sameSettings(
      draft.target.settings,
      original.target.settings,
    );
    if (moved || configured)
      changes.newAgent = {
        ...(moved ? { cwd: draft.target.cwd } : {}),
        ...(configured ? draft.target.settings : {}),
      };
    if (moved) fields.push("workspace");
    if (configured) fields.push("agent");
  }
  return { changes, fields };
}

/**
 * Edits a schedule field by field, then saves only what changed. A heartbeat (it prompts
 * an existing agent) has just its cadence to change, as in the desktop app.
 */
export function editScheduleStep(
  schedule: ScheduleSummary,
  deps: EditScheduleDeps,
): CommandStep {
  const original = draftOf(schedule);
  return original.target.kind === "agent"
    ? cadenceField(original, (cadence) =>
        save(schedule, original, { ...original, cadence }, deps),
      )
    : fieldsStep(schedule, original, original, deps);
}
function save(
  schedule: ScheduleSummary,
  original: Draft,
  draft: Draft,
  deps: EditScheduleDeps,
): undefined {
  const { changes, fields } = changesOf(original, draft);
  if (!fields.length) return;
  const title = draft.name.trim() || draft.prompt.replace(/\s+/g, " ").trim();
  deps.update(schedule.id, changes).then(
    () => deps.notify(`Saved ${title}`),
    (error: unknown) =>
      deps.notify(
        `! ${error instanceof Error ? error.message : String(error)}`,
      ),
  );
}
function cadenceField(
  draft: Draft,
  submit: (cadence: string) => undefined | CommandStep,
): CommandStep {
  return {
    kind: "input",
    title: "Cadence",
    placeholder: "5m, 1h, 1d or cron like 0 9 * * 1-5",
    initial: draft.cadence,
    required: "Cadence",
    validate(text) {
      if (text.trim() === draft.cadence) return null;
      const parsed = parseCadence(text);
      return parsed.kind === "error" ? parsed.message : null;
    },
    submit: (text) => submit(text.trim()),
  };
}
function fieldsStep(
  schedule: ScheduleSummary,
  original: Draft,
  draft: Draft,
  deps: EditScheduleDeps,
): CommandStep {
  const next = (patch: Partial<Draft>) =>
    fieldsStep(schedule, original, { ...draft, ...patch }, deps);
  const { fields } = changesOf(original, draft);
  const items: CommandItem[] = [
    {
      id: "edit:name",
      group: GROUP,
      title: "Name",
      subtitle: draft.name.trim() || "No name",
      run: () => ({
        kind: "input",
        title: "Name",
        placeholder: "Schedule name (optional)",
        initial: draft.name,
        submit: (name) => next({ name }),
      }),
    },
    {
      id: "edit:prompt",
      group: GROUP,
      title: "Prompt",
      subtitle: draft.prompt.replace(/\s+/g, " ").trim(),
      run: () => promptField(draft, (prompt) => next({ prompt })),
    },
    {
      id: "edit:cadence",
      group: GROUP,
      title: "Cadence",
      subtitle:
        draft.cadence === original.cadence
          ? cadenceLabel(schedule.cadence)
          : draft.cadence,
      run: () => cadenceField(draft, (cadence) => next({ cadence })),
    },
  ];
  if (draft.target.kind === "new-agent" && deps.newAgents)
    items.push(
      ...targetItems(draft.target, deps.newAgents, (target) =>
        next({ target }),
      ),
    );
  if (fields.length)
    items.unshift({
      id: "edit:save",
      group: GROUP,
      title: "Save changes",
      subtitle: fields.join(", "),
      run: () => save(schedule, original, draft, deps),
    });
  return { kind: "choice", title: "Edit", items: () => items };
}
function promptField(
  draft: Draft,
  submit: (prompt: string) => CommandStep,
): CommandStep {
  const lines = /\r?\n/g;
  const several = lines.test(draft.prompt);
  const initial = draft.prompt.replace(lines, NEWLINE);
  return {
    kind: "input",
    title: several ? `Prompt (${NEWLINE} is a line break)` : "Prompt",
    placeholder: "Prompt sent on each run (required)",
    initial,
    required: "Prompt",
    submit: (text) =>
      submit(text === initial ? draft.prompt : text.replaceAll(NEWLINE, "\n")),
  };
}
function targetItems(
  target: Extract<Target, { kind: "new-agent" }>,
  { configure, workspaces }: ScheduleNewAgents,
  next: (target: Target) => CommandStep,
): CommandItem[] {
  const { settings } = target;
  return [
    {
      id: "edit:workspace",
      group: GROUP,
      title: "Workspace",
      subtitle: shortPath(target.cwd),
      run: () => ({
        kind: "choice",
        title: "Workspace",
        items: () =>
          workspaces
            .toSorted(
              (a, b) =>
                Number(b.cwd === target.cwd) - Number(a.cwd === target.cwd),
            )
            .map((workspace) => ({
              id: `edit:workspace:${workspace.key}`,
              group: GROUP,
              title: workspace.label,
              subtitle: [
                shortPath(workspace.cwd),
                workspace.cwd === target.cwd ? "current" : null,
              ]
                .filter(Boolean)
                .join(" · "),
              run: () => next({ ...target, cwd: workspace.cwd }),
            })),
      }),
    },
    {
      id: "edit:agent",
      group: GROUP,
      title: "Agent",
      subtitle: [
        settings.provider,
        settings.model,
        settings.modeId,
        settings.thinkingOptionId,
      ]
        .filter(Boolean)
        .join(" · "),
      keywords: ["provider", "model", "mode", "thinking"],
      run: () =>
        agentConfigurationFlow(
          configure,
          target.cwd,
          (input) =>
            next({
              ...target,
              settings: {
                provider: input.provider,
                model: input.model,
                modeId: input.modeId,
                thinkingOptionId: input.thinkingOptionId ?? null,
              },
            }),
          undefined,
          {
            settingsOnly: true,
            last: { ...settings, model: settings.model ?? "" },
            lastLabel: "current",
          },
        ),
    },
  ];
}
