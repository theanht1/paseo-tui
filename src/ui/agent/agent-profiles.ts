import type { PaseoAgent } from "@getpaseo/client";
import type {
  AgentConfigChange,
  AgentOptions,
  AgentProfile,
  ProviderSwitchTarget,
} from "../../connection/ports.js";
import type { CatalogProvider, CreateAgentInput } from "../../state/ports.js";
import type { HostTools } from "./agent-tools.js";
import { newAgentFeatureValues } from "./new-agent-features.js";

type Catalog = Pick<HostTools["catalog"], "models" | "modes">;
const MISSING = "This profile no longer exists";

/** A blank field means "leave it alone", the same as a missing one. */
function text(value: string | undefined): string | null {
  return value?.trim() || null;
}
function optionsOf(profile: AgentProfile): { options?: AgentOptions } {
  const { options } = profile;
  return options && Object.keys(options).length > 0 ? { options } : {};
}
/** The profiles whose provider can run, one per id: the first entry of a repeated id wins. */
export function applicableProfiles(
  profiles: readonly AgentProfile[],
  providers: readonly CatalogProvider[],
): AgentProfile[] {
  const available = new Set(
    providers.filter((entry) => entry.available).map((entry) => entry.id),
  );
  const seen = new Set<string>();
  return profiles.filter((profile) => {
    if (!available.has(profile.provider) || seen.has(profile.id)) return false;
    seen.add(profile.id);
    return true;
  });
}
/** "Claude Code · Opus · Plan · high"; labels the catalog can't give fall back to ids. */
export async function profileSummary(
  profile: AgentProfile,
  providers: readonly CatalogProvider[],
  catalog: Catalog,
): Promise<string> {
  const { provider } = profile;
  const model = text(profile.model);
  const mode = text(profile.modeId);
  const [models, modes] = await Promise.all([
    model ? catalog.models(provider).catch(() => []) : [],
    mode ? catalog.modes(provider).catch(() => []) : [],
  ]);
  const count = Object.keys(profile.options ?? {}).length;
  return [
    providers.find((entry) => entry.id === provider)?.label ?? provider,
    models.find((entry) => entry.id === model)?.label ?? model,
    modes.find((entry) => entry.id === mode)?.label ?? mode,
    text(profile.thinkingOptionId),
    count ? `${count} option${count === 1 ? "" : "s"}` : null,
    text(profile.systemPrompt) ? "system prompt" : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
/** The profile's mode while its provider still has it, else the provider's default. */
async function modeOf(
  profile: AgentProfile,
  fallback: string | null,
  catalog: Catalog,
) {
  const mode = text(profile.modeId);
  if (!mode) return fallback;
  const modes = await catalog.modes(profile.provider);
  return modes.some((entry) => entry.id === mode) ? mode : fallback;
}
/** What a new agent from the profile starts with; unset fields take the provider's defaults. */
export async function profileAgentInput(
  profile: AgentProfile,
  provider: CatalogProvider,
  catalog: Catalog,
): Promise<Omit<CreateAgentInput, "cwd" | "title" | "prompt">> {
  let model = text(profile.model);
  if (!model) {
    const models = await catalog.models(provider.id);
    model = (models.find((entry) => entry.isDefault) ?? models[0])?.id ?? null;
  }
  if (!model) throw Error(`${provider.label} has no models`);
  const thinkingOptionId = text(profile.thinkingOptionId);
  const systemPrompt = text(profile.systemPrompt);
  return {
    provider: provider.id,
    model,
    modeId: await modeOf(profile, provider.defaultModeId, catalog),
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
    ...optionsOf(profile),
    ...(systemPrompt ? { systemPrompt } : {}),
  };
}
/** What applying the profile changes on an agent already on its provider; null for nothing. */
export function profileConfigChange(
  profile: AgentProfile,
  agent: Pick<PaseoAgent, "availableModes">,
): AgentConfigChange | null {
  const model = text(profile.model);
  const modeId = text(profile.modeId);
  const thinkingOptionId = text(profile.thinkingOptionId);
  const change: AgentConfigChange = {
    ...(model ? { model } : {}),
    ...(modeId && agent.availableModes.some((mode) => mode.id === modeId)
      ? { modeId }
      : {}),
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
    ...optionsOf(profile),
  };
  return Object.keys(change).length ? change : null;
}
/** Where a chat moves when the profile names another provider; its system prompt stays behind. */
export async function profileSwitchTarget(
  profile: AgentProfile,
  catalog: Catalog,
): Promise<ProviderSwitchTarget> {
  const thinkingOptionId = text(profile.thinkingOptionId);
  return {
    provider: profile.provider,
    model: text(profile.model),
    modeId: await modeOf(profile, null, catalog),
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
    ...optionsOf(profile),
  };
}
/** Keeps Claude's Fast and Ultracode off after a switch, as on new agents, unless asked for. */
export function switchTarget(
  target: ProviderSwitchTarget,
): ProviderSwitchTarget {
  const options = {
    ...newAgentFeatureValues(target.provider).featureValues,
    ...target.options,
  };
  return Object.keys(options).length ? { ...target, options } : target;
}
export function newProfileId(): string {
  return `agent_profile_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}
/** A profile with the agent's current provider, model, mode, thinking and option controls. */
export function profileFromAgent(
  agent: PaseoAgent,
  id: string,
  name: string,
): AgentProfile {
  const thinkingOptionId =
    agent.thinkingOptionId ?? agent.effectiveThinkingOptionId;
  const options = Object.fromEntries(
    (agent.features ?? []).flatMap(({ id: key, value }) =>
      value === null ? [] : [[key, value]],
    ),
  );
  return {
    id,
    name: name.trim(),
    provider: agent.provider,
    ...(agent.model ? { model: agent.model } : {}),
    ...(agent.currentModeId ? { modeId: agent.currentModeId } : {}),
    ...(thinkingOptionId ? { thinkingOptionId } : {}),
    ...(Object.keys(options).length ? { options } : {}),
  };
}
/** Renames in place, keeping every field other clients set. */
export function renameProfile(
  profiles: readonly AgentProfile[],
  id: string,
  name: string,
): AgentProfile[] {
  const index = profiles.findIndex((profile) => profile.id === id);
  const found = profiles[index];
  if (!found) throw Error(MISSING);
  return profiles.with(index, { ...found, name: name.trim() });
}
/** The same list when the profile is already gone. */
export function removeProfile(
  profiles: readonly AgentProfile[],
  id: string,
): readonly AgentProfile[] {
  return profiles.some((profile) => profile.id === id)
    ? profiles.filter((profile) => profile.id !== id)
    : profiles;
}
