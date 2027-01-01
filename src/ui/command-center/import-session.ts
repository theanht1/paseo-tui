import type {
  ProviderSession,
  SessionImportPort,
} from "../../connection/ports.js";
import { agentAge, shortPath } from "../agent/agent-display.js";
import type { HostTools } from "../agent/agent-tools.js";
import {
  type AgentToolsContext,
  updateRequired,
  withHost,
} from "./agent-tools-context.js";
import type { WorkspaceTarget } from "./create-agent.js";
import type { CommandItem, CommandStep } from "./registry.js";

type ImportContext = Pick<
  AgentToolsContext,
  "tools" | "now" | "run" | "opened"
>;
function sessionTitle(session: ProviderSession): string {
  return (
    session.title?.trim() ||
    session.firstPromptPreview?.trim() ||
    "Untitled session"
  );
}
function samePath(left: string, right: string) {
  const trim = (path: string) => path.replace(/(?<=.)\/+$/, "");
  return trim(left) === trim(right);
}
/**
 * Sessions no agent holds yet. The workspace's own directory first; "Show all" lists the
 * host's, where one from another directory joins the workspace open there, or a new one.
 */
function sessionsStep(
  context: ImportContext,
  host: HostTools,
  port: SessionImportPort,
  workspace: WorkspaceTarget,
  scoped: boolean,
): CommandStep {
  const { now, run, opened } = context;
  const step: CommandStep = {
    kind: "search",
    title: scoped ? "Import session" : `Import session from ${host.label}`,
    placeholder: "Search sessions…",
    tall: true,
    async search(query) {
      const page = await port.list(scoped ? workspace.cwd : null, query);
      const status = (id: string, title: string): CommandItem => ({
        id: `import-status:${id}`,
        group: "Agents",
        title,
        run: () => step,
      });
      const rows = page.entries.map((session): CommandItem => {
        const title = sessionTitle(session);
        const here = scoped || samePath(session.cwd, workspace.cwd);
        return {
          id: `import:${session.providerId}:${session.providerHandleId}`,
          group: "Agents",
          title,
          subtitle: [
            session.providerLabel,
            agentAge(session.lastActivityAt, now()),
            shortPath(session.cwd),
            here ? null : "opens in its own workspace",
          ]
            .filter(Boolean)
            .join(" · "),
          run(): undefined {
            run(`Importing ${title}…`, async () => {
              await opened(
                await port.import(session, here ? workspace.key : null),
              );
              return `Imported ${title}`;
            });
          },
        };
      });
      const empty = query.trim()
        ? "No sessions match"
        : page.alreadyImported
          ? "All recent sessions are already imported."
          : "No recent sessions to import.";
      return [
        ...rows,
        ...(rows.length ? [] : [status("none", empty)]),
        ...page.providerErrors.map(({ provider, message }) =>
          status(
            `error:${provider}`,
            `! Could not load ${provider} sessions: ${message}`,
          ),
        ),
        ...(scoped
          ? [
              {
                id: "import:all",
                group: "Agents" as const,
                title: `Show all sessions on ${host.label}…`,
                subtitle: "From every directory",
                run: () => sessionsStep(context, host, port, workspace, false),
              },
            ]
          : []),
      ];
    },
  };
  return step;
}
export function importSessionCommand(
  context: ImportContext & { workspace: WorkspaceTarget },
): CommandItem {
  const { workspace, tools } = context;
  return {
    id: "import-session",
    group: "Agents",
    title: "Import session…",
    subtitle: `Continue a provider's own session in ${workspace.label}`,
    keywords: ["resume", "session", "history", "claude", "codex"],
    run: () =>
      withHost(
        "Import session",
        () => tools.forWorkspace(workspace.key),
        (host) => {
          const { sessions } = host.port;
          if (!sessions)
            throw updateRequired("import sessions", "importSessionSearch");
          return sessionsStep(context, host, sessions, workspace, true);
        },
      ),
  };
}
