import { expect, it } from "vitest";
import type {
  WorkspaceScript,
  WorkspaceScriptObserver,
  WorkspaceSetupSnapshot,
} from "../connection/ports.js";
import { settle, settleUntil, setup } from "../test/app-harness.js";
import { idleSubscription } from "../test/fixtures.js";
import type { AppProps } from "./App.js";

function terminals(): NonNullable<AppProps["terminals"]> {
  function ref(terminal: string | { id: string }) {
    const id = typeof terminal === "string" ? terminal : terminal.id;
    return {
      id,
      current: () => null,
      refresh: async () => null,
      write: (data: string) => data.length,
      sendKeys: () => 0,
      capture: async () => ({
        terminalId: id,
        requestId: "r",
        lines: [`output of ${id}`],
        totalLines: 1,
      }),
      rename: async () => {},
      subscribe: idleSubscription,
      kill: async () => {},
    };
  }
  return { ref };
}
async function open(extra: Partial<AppProps>) {
  const harness = await setup(
    undefined,
    30,
    true,
    {},
    undefined,
    terminals(),
    undefined,
    undefined,
    extra,
  );
  async function press(...keys: string[]) {
    for (const key of keys) {
      harness.app.stdin.write(key);
      await settle();
    }
  }
  await press("\r");
  return { ...harness, press };
}

it("runs a script and opens its terminal as a tab, and opens a service's URL", async () => {
  const opened: string[] = [];
  let observer: WorkspaceScriptObserver | null = null;
  const stopped: WorkspaceScript = {
    scriptName: "web",
    type: "service",
    hostname: "localhost",
    port: 3000,
    proxyUrl: null,
    lifecycle: "stopped",
    health: null,
    exitCode: null,
    terminalId: null,
  };
  const running: WorkspaceScript = {
    ...stopped,
    lifecycle: "running",
    health: "healthy",
    terminalId: "web-terminal",
  };
  let state = stopped;
  const { app, press, setTerminals } = await open({
    browser: {
      async open(url) {
        opened.push(url);
        return null;
      },
    },
    refresh: async () => {
      setTerminals([
        {
          id: "web-terminal",
          workspaceId: "one",
          cwd: "/repo/one",
          name: "web",
        },
      ]);
    },
    workspaceScripts: {
      list: async () => [state],
      async start() {
        state = running;
        return running;
      },
      stop: async () => stopped,
      observe(_id, next) {
        observer = next;
        return () => {
          observer = null;
        };
      },
      serviceUrl: (_id, port) => `http://localhost:${port}`,
    },
  });
  await press(":", "Workspace scripts", "\r");
  expect(app.lastFrame()).toContain("service · Not running");
  await press("\r", "\r");
  await settleUntil(app.lastFrame, "output of web-terminal");
  await press(":", "Workspace scripts", "\r");
  expect(app.lastFrame()).toContain(
    "service · Running · healthy · localhost:3000",
  );
  observer = observer as WorkspaceScriptObserver | null;
  observer?.scripts([{ ...running, health: "unhealthy" }]);
  await settle();
  expect(app.lastFrame()).toContain("unhealthy");
  await press("\r", "\r");
  expect(opened).toEqual(["http://localhost:3000"]);
});

it("follows a running setup's log at its end until scrolled up", async () => {
  function progress(lines: number): WorkspaceSetupSnapshot {
    return {
      status: "running",
      detail: {
        type: "worktree_setup",
        worktreePath: "/repo/one",
        branchName: "one",
        log: "",
        commands: [
          {
            index: 1,
            command: "npm ci",
            cwd: "/repo/one",
            log: Array.from({ length: lines }, (_, i) => `line ${i}.`).join(
              "\n",
            ),
            status: "running",
            exitCode: null,
          },
        ],
      },
      error: null,
    };
  }
  let send: (setup: WorkspaceSetupSnapshot) => void = () => {};
  const { app, press, updateWorkspace } = await open({
    workspaceSetup: {
      supported: () => true,
      canRun: () => true,
      observe(_id, observer) {
        send = observer.update;
        observer.update(progress(40));
        return () => {};
      },
      runBlocked: async () => {},
      readConfig: async () => "{}",
    },
  });
  await press(":", "Show setup log");
  expect(app.lastFrame()).toContain("No commands match");
  await press("\u001b");
  updateWorkspace("one", { setupStatus: "running" });
  await settle();
  await press(":", "Show setup log", "\r");
  expect(app.lastFrame()).toContain("npm ci");
  await press("npm", "\r");
  expect(app.lastFrame()).toContain("line 39.");
  expect(app.lastFrame()).not.toContain("line 5.");
  send(progress(60));
  await settle();
  expect(app.lastFrame()).toContain("line 59.");
  await press("\u001b[5~", "\u001b[5~", "\u001b[5~", "\u001b[5~");
  expect(app.lastFrame()).toContain("line 0.");
  send(progress(80));
  await settle();
  expect(app.lastFrame()).toContain("line 0.");
});

it("shows what a blocked setup would run before running it", async () => {
  const ran: string[] = [];
  const { app, press, updateWorkspace } = await open({
    workspaceSetup: {
      supported: () => true,
      canRun: () => true,
      observe(_id, observer) {
        observer.update({
          status: "blocked",
          detail: {
            type: "worktree_setup",
            worktreePath: "/repo/one",
            branchName: "one",
            log: "",
            commands: [],
          },
          error: null,
          blockedSource: {
            kind: "change_request",
            forge: "github",
            number: 7,
            headRepository: "stranger/repo",
          },
        });
        return () => {};
      },
      async runBlocked(id) {
        ran.push(id);
      },
      readConfig: async (_id, directory) =>
        JSON.stringify({ worktree: { setup: `npm ci # ${directory}` } }),
    },
  });
  updateWorkspace("one", { setupStatus: "blocked" });
  await settle();
  await press(":", "Show setup log", "\r");
  expect(app.lastFrame()).toContain("Setup was not run");
  await press("Run setup", "\r");
  expect(app.lastFrame()).toContain("$ npm ci # /repo/one");
  expect(ran).toEqual([]);
  await press("y");
  expect(ran).toEqual(["one"]);
});
