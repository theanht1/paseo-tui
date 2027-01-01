import type {
  WorkspaceScript,
  WorkspaceScriptPort,
} from "../../connection/ports.js";
import type { CommandItem, CommandStep } from "../command-center/registry.js";

/** Every host's workspace scripts; each request goes to the workspace's host. */
export interface WorkspaceScripts extends WorkspaceScriptPort {
  /** Where this machine reaches a service listening on `port` of the workspace's host. */
  serviceUrl(workspaceId: string, port: number): string;
}
export interface WorkspaceScriptsContext {
  workspace: { id: string; name: string };
  scripts: WorkspaceScripts;
  /** The terminal still exists, so its output can be shown. */
  terminalOpen(id: string): boolean;
  openTerminal(id: string): void;
  openUrl(url: string): void;
  copy(text: string): void;
  /** Shows a short status-bar notice; failures start with `!`. */
  notify(text: string): void;
}

const LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\])$/;
/** A directly reachable host serves at its own address; anything else is this machine's. */
export function serviceUrl(hostId: string, port: number): string {
  const direct = /^host:(?:tcp|wss?):\/\/(\[[^\]]+\]|[^:/]+)/.exec(hostId)?.[1];
  return `http://${direct && !LOOPBACK.test(direct) ? direct : "localhost"}:${port}`;
}

/** `Workspace scripts…`: the open workspace's `paseo.json` scripts and services. */
export function workspaceScriptsCommand(
  context: WorkspaceScriptsContext,
): CommandItem {
  return {
    id: "workspace-scripts",
    group: "Workspaces",
    title: "Workspace scripts…",
    subtitle: "Run, stop and open the scripts and services of paseo.json",
    keywords: ["service", "run", "start", "stop", "restart", "port", "paseo"],
    run: () => workspaceScriptsStep(context),
  };
}

export function workspaceScriptsStep(
  context: WorkspaceScriptsContext,
): CommandStep {
  const { workspace, scripts } = context;
  /** The host's last list; null while it must be asked (again). */
  let known: readonly WorkspaceScript[] | null = null;
  let changes = 0;
  const busy = new Map<string, string>();
  const listeners = new Set<() => void>();
  function changed() {
    for (const listener of listeners) listener();
  }
  function subscribe(listener: () => void) {
    const stop = scripts.observe(workspace.id, {
      scripts(next) {
        changes++;
        known = next;
        listener();
      },
      stale() {
        changes++;
        known = null;
        listener();
      },
    });
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      stop();
      known = null;
    };
  }
  async function current() {
    if (known) return known;
    const before = changes;
    const listed = await scripts.list(workspace.id);
    // A change that arrived meanwhile is newer than this answer.
    if (changes === before) known = listed;
    return known ?? listed;
  }
  function serviceAddress(script: WorkspaceScript): string | null {
    return script.type === "service" &&
      script.lifecycle === "running" &&
      script.port !== null
      ? scripts.serviceUrl(workspace.id, script.port)
      : null;
  }
  function status(script: WorkspaceScript): string {
    const pending = busy.get(script.scriptName);
    if (pending) return pending;
    if (script.lifecycle === "running")
      return ["Running", script.health].filter(Boolean).join(" · ");
    return script.exitCode === null ? "Not running" : `exit ${script.exitCode}`;
  }
  function describe(script: WorkspaceScript): string {
    const url = serviceAddress(script);
    return [script.type, status(script), url?.replace(/^http:\/\//, "")]
      .filter(Boolean)
      .join(" · ");
  }
  /** One request per script at a time; the open view shows `label` meanwhile. */
  function work(name: string, label: string, request: () => Promise<void>) {
    if (busy.has(name)) return;
    busy.set(name, label);
    changed();
    request()
      .catch((error: unknown) => {
        context.notify(
          `! ${name}: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        busy.delete(name);
        changed();
      });
  }
  async function start(name: string) {
    const { terminalId } = await scripts.start(workspace.id, name);
    if (terminalId) context.openTerminal(terminalId);
  }
  function actions(script: WorkspaceScript, step: CommandStep): CommandItem[] {
    const { scriptName: name, terminalId } = script;
    const item = (
      title: string,
      subtitle: string,
      run: CommandItem["run"],
    ): CommandItem => ({
      id: `script:${name}:${title}`,
      group: "Workspaces",
      title,
      subtitle,
      run,
    });
    const url = serviceAddress(script);
    const items: CommandItem[] = [];
    if (url)
      items.push(
        item("View service", url, () => {
          context.openUrl(url);
          return undefined;
        }),
        item("Copy URL", url, () => {
          context.copy(url);
          return undefined;
        }),
      );
    if (terminalId && context.terminalOpen(terminalId))
      items.push(
        item("View terminal", "Open its output as a tab", () => {
          context.openTerminal(terminalId);
          return undefined;
        }),
      );
    if (script.lifecycle === "running")
      items.push(
        item("Restart", status(script), () => {
          work(name, "Restarting…", async () => {
            await scripts.stop(workspace.id, name);
            await start(name);
          });
          return undefined;
        }),
        item("Stop", status(script), () => {
          work(name, "Stopping…", async () => {
            await scripts.stop(workspace.id, name);
          });
          return step;
        }),
      );
    else
      items.push(
        item("Run", status(script), () => {
          work(name, "Starting…", () => start(name));
          return undefined;
        }),
      );
    return items;
  }
  function scriptStep(name: string): CommandStep {
    const step: CommandStep = {
      kind: "choice",
      title: name,
      subscribe,
      async items() {
        const script = (await current()).find(
          (entry) => entry.scriptName === name,
        );
        if (!script) throw Error(`${name} is no longer in paseo.json`);
        return actions(script, step);
      },
    };
    return step;
  }
  const list: CommandStep = {
    kind: "choice",
    title: `Scripts in ${workspace.name}`,
    loading: "Loading scripts…",
    subscribe,
    async items() {
      const entries = await current();
      if (!entries.length)
        return [
          {
            id: "scripts:none",
            group: "Workspaces",
            title: "No scripts in paseo.json",
            subtitle: "Add them under “scripts” in the workspace's paseo.json",
            run: () => list,
          },
        ];
      return entries.map((script) => ({
        id: `script:${script.scriptName}`,
        group: "Workspaces",
        title: script.scriptName,
        subtitle: describe(script),
        run: () => scriptStep(script.scriptName),
      }));
    },
  };
  return list;
}
