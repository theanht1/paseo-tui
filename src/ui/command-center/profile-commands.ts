import type { PaseoAgent } from "@getpaseo/client";
import type {
  AgentProfile,
  AgentProfilesPort,
} from "../../connection/ports.js";
import { agentName } from "../agent/agent-display.js";
import {
  applicableProfiles,
  newProfileId,
  profileConfigChange,
  profileFromAgent,
  profileSummary,
  profileSwitchTarget,
  removeProfile,
  renameProfile,
} from "../agent/agent-profiles.js";
import type { HostTools } from "../agent/agent-tools.js";
import {
  type AgentToolsContext,
  updateRequired,
  withHost,
} from "./agent-tools-context.js";
import type { CommandItem, CommandStep } from "./registry.js";
import { canSwitch, switchStep } from "./switch-provider.js";

const NONE = "No agent profiles yet. Save one with “Save agent as profile…”";

function profilesOf({ port }: HostTools): AgentProfilesPort {
  if (!port.profiles)
    throw updateRequired("use agent profiles", "agentProfiles");
  return port.profiles;
}
function profileRows(
  host: HostTools,
  list: () => Promise<readonly AgentProfile[]>,
  run: (profile: AgentProfile) => CommandStep | undefined,
) {
  return async (): Promise<CommandItem[]> => {
    const providers = await host.catalog.providers().catch(() => []);
    return Promise.all(
      (await list()).map(async (profile) => ({
        id: `profile:${profile.id}`,
        group: "Agent" as const,
        title: profile.name,
        subtitle: await profileSummary(profile, providers, host.catalog),
        run: () => run(profile),
      })),
    );
  };
}
/** Same provider: the settings change in place. Another one: the chat switches to it. */
function applyStep(
  context: AgentToolsContext,
  host: HostTools,
  agent: PaseoAgent,
  profile: AgentProfile,
): CommandStep | undefined {
  if (profile.provider === agent.provider) {
    context.run(`Applying ${profile.name}…`, async () => {
      const change = profileConfigChange(profile, agent);
      if (!change) return `${profile.name} sets nothing this agent can change`;
      const notice = await profilesOf(host).apply(
        agent.id,
        change,
        agent.provider,
      );
      return notice ?? `Applied ${profile.name}`;
    });
    return undefined;
  }
  return {
    kind: "choice",
    title: `Apply ${profile.name}`,
    async items() {
      if (!canSwitch(host))
        throw updateRequired("switch providers", "providerSwitching");
      const [target, providers] = await Promise.all([
        profileSwitchTarget(profile, host.catalog),
        host.catalog.providers(),
      ]);
      const label =
        providers.find(({ id }) => id === profile.provider)?.label ??
        profile.provider;
      return [
        {
          id: "profile:switch",
          group: "Agent" as const,
          title: `Switch this chat to ${label}`,
          subtitle: await profileSummary(
            { ...profile, systemPrompt: undefined },
            providers,
            host.catalog,
          ),
          run: () => switchStep(context, host, agent, target, label),
        },
      ];
    },
  };
}
function manageStep(
  context: AgentToolsContext,
  host: HostTools,
  profile: AgentProfile,
): CommandStep {
  const { agent, run } = context;
  const port = profilesOf(host);
  const items: CommandItem[] = [
    ...(agent
      ? [
          {
            id: "profile:apply",
            group: "Agent" as const,
            title: `Apply to ${agentName(agent)}`,
            run: () => applyStep(context, host, agent, profile),
          },
        ]
      : []),
    {
      id: "profile:rename",
      group: "Agent",
      title: "Rename…",
      run: () => ({
        kind: "input",
        title: "Profile name",
        placeholder: "Profile name",
        initial: profile.name,
        required: "Name",
        submit(name): undefined {
          run("Renaming profile…", async () => {
            await port.update((list) => renameProfile(list, profile.id, name));
            return `Renamed to ${name.trim()}`;
          });
        },
      }),
    },
    {
      id: "profile:remove",
      group: "Agent",
      title: "Remove…",
      run: () => ({
        kind: "confirm",
        title: `Remove agent profile ${profile.name}?`,
        confirm() {
          run("Removing profile…", async () => {
            await port.update((list) => removeProfile(list, profile.id));
            return `Removed ${profile.name}`;
          });
        },
      }),
    },
  ];
  return { kind: "choice", title: profile.name, items: () => items };
}
/** Apply and save for the focused agent, and the host's list to rename or remove from. */
export function profileCommands(context: AgentToolsContext): CommandItem[] {
  const { agent, workspace, tools, run } = context;
  const items: CommandItem[] = [];
  const keywords = ["profile", "preset", "agent"];
  if (agent) {
    const host = () => tools.forAgent(agent.id);
    items.push(
      {
        id: "apply-profile",
        group: "Agent",
        title: "Apply agent profile…",
        keywords,
        run: () =>
          withHost("Apply agent profile", host, (found) => {
            const port = profilesOf(found);
            return {
              kind: "choice",
              title: "Apply agent profile",
              items: profileRows(
                found,
                async () => {
                  const profiles = await port.list();
                  if (!profiles.length) throw Error(NONE);
                  const usable = applicableProfiles(
                    profiles,
                    await found.catalog.providers(),
                  ).filter(
                    ({ provider }) =>
                      provider === agent.provider || canSwitch(found),
                  );
                  if (!usable.length)
                    throw Error("No profile's provider is available here");
                  return usable;
                },
                (profile) => applyStep(context, found, agent, profile),
              ),
            };
          }),
      },
      {
        id: "save-profile",
        group: "Agent",
        title: "Save agent as profile…",
        subtitle: "Its provider, model, mode, thinking and options",
        keywords: [...keywords, "create", "new"],
        run: () =>
          withHost("Save agent as profile", host, (found) => {
            const port = profilesOf(found);
            return {
              kind: "input",
              title: "Profile name",
              placeholder: "A name for these settings, e.g. Planner",
              required: "Name",
              submit(name): undefined {
                run("Saving profile…", async () => {
                  const profile = profileFromAgent(agent, newProfileId(), name);
                  await port.update((list) => [...list, profile]);
                  return `Saved “${profile.name}”`;
                });
              },
            };
          }),
      },
    );
  }
  const host = agent
    ? () => tools.forAgent(agent.id)
    : workspace && (() => tools.forWorkspace(workspace.key));
  if (host)
    items.push({
      id: "manage-profiles",
      group: "Agents",
      title: "Agent profiles…",
      subtitle: "Apply, rename or remove",
      keywords: [...keywords, "manage", "delete"],
      run: () =>
        withHost("Agent profiles", host, (found) => {
          const port = profilesOf(found);
          return {
            kind: "choice",
            title: "Agent profiles",
            items: profileRows(
              found,
              async () => {
                const profiles = await port.list();
                if (!profiles.length) throw Error(NONE);
                return profiles;
              },
              (profile) => manageStep(context, found, profile),
            ),
          };
        }),
    });
  return items;
}
