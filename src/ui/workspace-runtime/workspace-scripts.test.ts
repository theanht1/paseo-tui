import { expect, test } from "vitest";
import type {
  WorkspaceScript,
  WorkspaceScriptObserver,
} from "../../connection/ports.js";
import type { CommandItem, CommandStep } from "../command-center/registry.js";
import {
  serviceUrl,
  type WorkspaceScriptsContext,
  workspaceScriptsStep,
} from "./workspace-scripts.js";

function script(
  scriptName: string,
  overrides: Partial<WorkspaceScript> = {},
): WorkspaceScript {
  return {
    scriptName,
    type: "script",
    hostname: "localhost",
    port: null,
    proxyUrl: null,
    lifecycle: "stopped",
    health: null,
    exitCode: null,
    terminalId: null,
    ...overrides,
  };
}
const web = script("web", {
  type: "service",
  port: 3000,
  lifecycle: "running",
  health: "healthy",
  terminalId: "t-web",
});
const broken = script("lint", { exitCode: 2, terminalId: "t-gone" });
const fresh = script("build");

/** A host's scripts: start and stop change them and tell the observer. */
function setup(initial: WorkspaceScript[] = [web, broken, fresh]) {
  let scripts = initial;
  const calls: string[] = [];
  const notices: string[] = [];
  const observers = new Set<WorkspaceScriptObserver>();
  let failure: Error | null = null;
  function change(name: string, patch: Partial<WorkspaceScript>) {
    scripts = scripts.map((entry) =>
      entry.scriptName === name ? { ...entry, ...patch } : entry,
    );
    for (const observer of observers) observer.scripts(scripts);
    const changed = scripts.find((entry) => entry.scriptName === name);
    if (!changed) throw Error("No such script");
    return changed;
  }
  const context: WorkspaceScriptsContext = {
    workspace: { id: "w1", name: "feature" },
    scripts: {
      async list() {
        calls.push("list");
        return scripts;
      },
      async start(_id, name) {
        calls.push(`start ${name}`);
        if (failure) throw failure;
        return change(name, {
          lifecycle: "running",
          terminalId: `t-${name}-new`,
        });
      },
      async stop(_id, name) {
        calls.push(`stop ${name}`);
        return change(name, {
          lifecycle: "stopped",
          health: null,
          terminalId: null,
        });
      },
      observe(_id, observer) {
        observers.add(observer);
        return () => {
          observers.delete(observer);
        };
      },
      serviceUrl: (_id, port) => `http://localhost:${port}`,
    },
    terminalOpen: (id) => id === "t-web",
    openTerminal: (id) => calls.push(`terminal ${id}`),
    openUrl: (url) => calls.push(`open ${url}`),
    copy: (text) => calls.push(`copy ${text}`),
    notify: (text) => notices.push(text),
  };
  return {
    context,
    calls,
    notices,
    observers,
    change,
    fail(error: Error) {
      failure = error;
    },
  };
}
function live(step: CommandStep | undefined) {
  if (step?.kind !== "choice") throw Error(`Expected choice: ${step?.kind}`);
  let listed = 0;
  const stop = step.subscribe?.(() => {
    listed++;
  });
  return {
    step,
    rows: async () => step.items(),
    titles: async () => (await step.items()).map((row) => row.title),
    updates: () => listed,
    stop: () => stop?.(),
  };
}
function pick(items: readonly CommandItem[], title: string) {
  const found = items.find((entry) => entry.title === title);
  if (!found) throw Error(`No ${title}: ${items.map((i) => i.title)}`);
  return found.run();
}
async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("scripts list their status, exit code and service address", async () => {
  const list = live(workspaceScriptsStep(setup().context));
  expect((await list.rows()).map((row) => [row.title, row.subtitle])).toEqual([
    ["web", "service · Running · healthy · localhost:3000"],
    ["lint", "script · exit 2"],
    ["build", "script · Not running"],
  ]);
});

test("the open list follows the host and stops with the view", async () => {
  const { context, change, observers, calls } = setup();
  const list = live(workspaceScriptsStep(context));
  await list.rows();
  change("web", { health: "unhealthy" });
  expect(list.updates()).toBe(1);
  expect((await list.rows())[0]?.subtitle).toContain("unhealthy");
  expect(calls).toEqual(["list"]);
  for (const observer of observers) observer.stale();
  await list.rows();
  expect(calls).toEqual(["list", "list"]);
  list.stop();
  expect(observers.size).toBe(0);
});

test("a running service can be viewed, copied, restarted and stopped", async () => {
  const { context, calls } = setup();
  const list = live(workspaceScriptsStep(context));
  const service = live(pick(await list.rows(), "web"));
  expect(await service.titles()).toEqual([
    "View service",
    "Copy URL",
    "View terminal",
    "Restart",
    "Stop",
  ]);
  calls.length = 0;
  const rows = await service.rows();
  pick(rows, "View service");
  pick(rows, "Copy URL");
  pick(rows, "View terminal");
  expect(calls).toEqual([
    "open http://localhost:3000",
    "copy http://localhost:3000",
    "terminal t-web",
  ]);
  calls.length = 0;
  expect(pick(rows, "Stop")).toBe(service.step);
  await flush();
  expect(calls).toEqual(["stop web"]);
  expect(await service.titles()).toEqual(["Run"]);
});

test("a stopped script runs and opens its terminal; a dead terminal is not offered", async () => {
  const { context, calls } = setup();
  const list = live(workspaceScriptsStep(context));
  const lint = live(pick(await list.rows(), "lint"));
  const rows = await lint.rows();
  expect(rows.map((row) => row.title)).toEqual(["Run"]);
  expect(pick(rows, "Run")).toBeUndefined();
  await flush();
  expect(calls.slice(-2)).toEqual(["start lint", "terminal t-lint-new"]);
});

test("restart stops, then starts", async () => {
  const { context, calls } = setup();
  const list = live(workspaceScriptsStep(context));
  const service = live(pick(await list.rows(), "web"));
  pick(await service.rows(), "Restart");
  await flush();
  expect(calls.slice(-3)).toEqual([
    "stop web",
    "start web",
    "terminal t-web-new",
  ]);
});

test("a failed start is reported and the script can be run again", async () => {
  const { context, notices, fail } = setup();
  const list = live(workspaceScriptsStep(context));
  const build = live(pick(await list.rows(), "build"));
  fail(Error("port 3000 is taken"));
  pick(await build.rows(), "Run");
  await flush();
  expect(notices.at(-1)).toBe("! build: port 3000 is taken");
  expect(await build.titles()).toEqual(["Run"]);
});

test("a workspace without scripts says where they come from", async () => {
  const list = live(workspaceScriptsStep(setup([]).context));
  expect(await list.titles()).toEqual(["No scripts in paseo.json"]);
});

test("a service is reached at its host's address", () => {
  expect(serviceUrl("home:/Users/me/.paseo", 3000)).toBe(
    "http://localhost:3000",
  );
  expect(serviceUrl("host:tcp://127.0.0.1:6767", 3000)).toBe(
    "http://localhost:3000",
  );
  expect(serviceUrl("host:tcp://build.local:6767", 3000)).toBe(
    "http://build.local:3000",
  );
  expect(serviceUrl("host:tcp://[fd00::1]:6767", 3000)).toBe(
    "http://[fd00::1]:3000",
  );
  expect(serviceUrl("host:wss://build.example.com", 8080)).toBe(
    "http://build.example.com:8080",
  );
  expect(serviceUrl("host:ssh://build (daemon port 6767)", 3000)).toBe(
    "http://localhost:3000",
  );
});
