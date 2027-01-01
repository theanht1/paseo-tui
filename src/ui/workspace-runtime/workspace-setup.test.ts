import { expect, test } from "vitest";
import type { WorkspaceSetupSnapshot } from "../../connection/ports.js";
import type { CommandStep } from "../command-center/registry.js";
import {
  blockedSetupQuestion,
  type WorkspaceSetupContext,
  workspaceSetupStep,
} from "./workspace-setup.js";

type Command = WorkspaceSetupSnapshot["detail"]["commands"][number];
function command(index: number, patch: Partial<Command> = {}): Command {
  return {
    index,
    command: "npm ci",
    cwd: "/wt/feature",
    log: "",
    status: "completed",
    exitCode: 0,
    durationMs: 65_000,
    ...patch,
  };
}
function snapshot(
  status: WorkspaceSetupSnapshot["status"],
  commands: Command[],
  patch: Partial<WorkspaceSetupSnapshot> = {},
): WorkspaceSetupSnapshot {
  return {
    status,
    detail: {
      type: "worktree_setup",
      worktreePath: "/wt/feature",
      branchName: "feature",
      log: "",
      commands,
    },
    error: null,
    ...patch,
  };
}
const blocked = snapshot("blocked", [], {
  blockedSource: {
    kind: "change_request",
    forge: "github",
    number: 7,
    headRepository: "stranger/repo",
  },
});
function setup(first: WorkspaceSetupSnapshot | null, canRun = true) {
  const observers = new Set<
    Parameters<WorkspaceSetupContext["setup"]["observe"]>[1]
  >();
  const ran: string[] = [];
  const notices: string[] = [];
  const context: WorkspaceSetupContext = {
    workspace: { id: "w1", name: "feature", directory: "/wt/feature" },
    setup: {
      observe(_id, observer) {
        observers.add(observer);
        queueMicrotask(() => observer.update(first));
        return () => {
          observers.delete(observer);
        };
      },
      supported: () => true,
      canRun: () => canRun,
      async runBlocked(id) {
        ran.push(id);
      },
      readConfig: async () =>
        JSON.stringify({
          worktree: {
            setup: ["npm ci", "npm run build"],
            terminals: [{ name: "dev", command: "npm run dev" }],
          },
        }),
    },
    columns: () => 40,
    notify: (text) => notices.push(text),
  };
  return {
    context,
    ran,
    notices,
    observers,
    send(next: WorkspaceSetupSnapshot) {
      for (const observer of observers) observer.update(next);
    },
  };
}
/** Opens a step as the Command Center does: list, subscribe, list again on each change. */
async function open(step: CommandStep | undefined) {
  if (step?.kind !== "choice") throw Error(`Expected choice: ${step?.kind}`);
  const stop = step.subscribe?.(() => {});
  return {
    stop,
    rows: async () => step.items(),
    text: async () =>
      (await step.items()).map((row) => [row.title, row.subtitle]),
  };
}

test("setup progress lists each command with its state and follows changes", async () => {
  const { context, send, observers } = setup(
    snapshot("running", [
      command(1),
      command(2, {
        command: "npm run build",
        status: "running",
        exitCode: null,
        durationMs: undefined,
        log: "compiling\n10%\r50%",
      }),
    ]),
  );
  const view = await open(workspaceSetupStep(context));
  expect(await view.text()).toEqual([
    ["Running", "feature · /wt/feature"],
    ["npm ci", "Completed · 1m 5s"],
    ["npm run build", "Running · 50%"],
  ]);
  send(
    snapshot(
      "failed",
      [
        command(1),
        command(2, {
          command: "npm run build",
          status: "failed",
          exitCode: 1,
          log: "boom",
        }),
      ],
      { error: "Setup command failed: npm run build" },
    ),
  );
  expect(await view.text()).toEqual([
    ["Failed", "Setup command failed: npm run build"],
    ["npm ci", "Completed · 1m 5s"],
    ["npm run build", "Failed · exit 1 · 1m 5s · boom"],
  ]);
  view.stop?.();
  expect(observers.size).toBe(0);
});

test("a command's log is shown without colour codes, wrapped to the view, live", async () => {
  const { context, send } = setup(
    snapshot("running", [
      command(1, { log: `\u001b[32mok\u001b[0m\n${"x".repeat(50)}` }),
    ]),
  );
  const view = await open(workspaceSetupStep(context));
  const log = (await view.rows())[1]?.run();
  if (log?.kind !== "readOnly") throw Error("Expected the log");
  let updates = 0;
  log.subscribe?.(() => {
    updates++;
  });
  expect(log.lines()).toEqual(["ok", "x".repeat(40), "x".repeat(10)]);
  send(snapshot("completed", [command(1, { log: "" })]));
  expect(updates).toBe(1);
  expect(log.lines()).toEqual(["No output"]);
});

test("a workspace without a setup says so", async () => {
  for (const state of [null, snapshot("completed", [])]) {
    const view = await open(workspaceSetupStep(setup(state).context));
    expect((await view.text()).at(-1)?.[0]).toBe(
      "No setup commands ran for this workspace.",
    );
  }
});

test("a blocked setup runs only after a confirmation that lists its commands", async () => {
  const { context, ran } = setup(blocked);
  const view = await open(workspaceSetupStep(context));
  const rows = await view.rows();
  expect(rows.map((row) => row.title)).toEqual([
    "Setup was not run",
    "Run setup…",
  ]);
  expect(rows[0]?.subtitle).toContain("stranger/repo");
  const confirm = rows[1]?.run();
  if (confirm?.kind !== "confirm") throw Error("Expected a confirmation");
  const question = await confirm.prepare?.();
  expect(question).toContain("stranger/repo, a different repository");
  expect(question).toContain("npm ci");
  expect(question).toContain("npm run build");
  expect(question).toContain("npm run dev");
  expect(ran).toEqual([]);
  confirm.confirm();
  expect(ran).toEqual(["w1"]);
});

test("a host that cannot run a blocked setup asks for an update", async () => {
  const view = await open(workspaceSetupStep(setup(blocked, false).context));
  expect((await view.text()).at(-1)).toEqual([
    "Update the Paseo daemon to use Run setup",
    "workspaceSetupRun",
  ]);
});

test("the question never hides what would run", () => {
  const many = JSON.stringify({
    worktree: {
      setup: Array.from({ length: 12 }, (_, index) => `step-${index}`),
    },
  });
  const question = blockedSetupQuestion("stranger/repo", { text: many }, 60);
  expect(question).toContain("step-0");
  expect(question).toMatch(/and \d+ more commands in paseo\.json/);
  expect(
    blockedSetupQuestion(
      "stranger/repo",
      {
        text: JSON.stringify({
          worktree: { setup: `echo hi\u001b[2K${"y".repeat(500)}` },
        }),
      },
      200,
    ),
  ).toMatch(/echo hiy+… \(shortened\)/);
  expect(
    blockedSetupQuestion("stranger/repo", { text: "{ nope" }, 60),
  ).toContain("Its commands could not be read from paseo.json");
  expect(blockedSetupQuestion("stranger/repo", { text: "{}" }, 60)).toContain(
    "no setup commands",
  );
});
