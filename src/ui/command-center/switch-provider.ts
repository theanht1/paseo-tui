import type { PaseoAgent } from "@getpaseo/client";
import {
  type ProviderSwitchTarget,
  UnansweredError,
} from "../../connection/ports.js";
import { switchTarget } from "../agent/agent-profiles.js";
import type { HostTools } from "../agent/agent-tools.js";
import {
  type AgentToolsContext,
  updateRequired,
  withHost,
} from "./agent-tools-context.js";
import { agentConfigurationFlow } from "./create-agent.js";
import type { CommandItem, CommandStep } from "./registry.js";

type SwitchContext = Pick<
  AgentToolsContext,
  "running" | "queued" | "run" | "keepText"
>;

export function canSwitch({ port }: Pick<HostTools, "port">): boolean {
  return port.switchProvider !== null || port.switchWithMessage !== null;
}
/**
 * Moves the chat: at once while the agent is idle, else with a queued message or by
 * interrupting. A daemon without `imperativeProviderSwitch` only switches with a message.
 */
export function switchStep(
  context: SwitchContext,
  { port }: Pick<HostTools, "port">,
  agent: PaseoAgent,
  chosen: ProviderSwitchTarget,
  label: string,
): CommandStep | undefined {
  const { running, queued, run, keepText } = context;
  const target = switchTarget(chosen);
  const { switchProvider, switchWithMessage } = port;
  function now(activeTurn: "reject" | "interrupt"): undefined {
    if (switchProvider)
      run(`Switching to ${label}…`, async () => {
        await switchProvider(agent.id, target, activeTurn);
        return `Switched to ${label}`;
      });
  }
  const message: CommandStep = {
    kind: "input",
    title: "Message",
    placeholder: `The next message, which ${label} answers`,
    required: "Message",
    submit(text): undefined {
      if (switchWithMessage)
        run(
          `Sending to ${label}…`,
          async () => {
            await switchWithMessage(agent.id, target, text).catch(
              (error: unknown) => {
                throw error instanceof UnansweredError
                  ? Error(
                      `${error.message}. The host may have your message; look in the chat before sending it again`,
                    )
                  : error;
              },
            );
            return running
              ? `Will switch to ${label} after this turn`
              : `Switching to ${label} with your message`;
          },
          () => keepText(agent.id, text),
        );
    },
  };
  const waiting = running || queued > 0;
  if (!waiting && switchProvider) return now("reject");
  if (!switchProvider) {
    if (switchWithMessage) return message;
    throw updateRequired("switch providers", "providerSwitching");
  }
  const items: CommandItem[] = [
    ...(switchWithMessage
      ? [
          {
            id: "switch:queue",
            group: "Agent" as const,
            title: "Switch with the next message…",
            subtitle: running
              ? "Queued; this turn finishes first"
              : "Goes after the queued messages",
            run: () => message,
          },
        ]
      : []),
    {
      id: "switch:now",
      group: "Agent",
      title: running ? "Interrupt and switch now" : "Switch now",
      subtitle: running
        ? "Stops the running turn"
        : "Queued messages run on the new provider",
      run: () => now(running ? "interrupt" : "reject"),
    },
  ];
  return { kind: "choice", title: `Switch to ${label}`, items: () => items };
}
/** Provider › Model › Mode › Thinking, as for a new agent, without the provider it runs on. */
export function switchProviderStep(
  context: AgentToolsContext,
  agent: PaseoAgent,
): CommandStep | undefined {
  return withHost(
    "Switch provider",
    () => context.tools.forAgent(agent.id),
    (host) => {
      if (!canSwitch(host))
        throw updateRequired("switch providers", "providerSwitching");
      const { catalog } = host;
      let labels = new Map<string, string>();
      return agentConfigurationFlow(
        {
          async providers() {
            const providers = await catalog.providers();
            labels = new Map(providers.map(({ id, label }) => [id, label]));
            const others = providers.filter(({ id }) => id !== agent.provider);
            if (!others.length)
              throw Error("This host has no other provider to switch to");
            return others;
          },
          models: (provider) => catalog.models(provider),
          modes: (provider) => catalog.modes(provider),
          onProvidersChange: (listener) => catalog.onProvidersChange(listener),
        },
        agent.cwd,
        ({ provider, model, modeId, thinkingOptionId }) =>
          switchStep(
            context,
            host,
            agent,
            {
              provider,
              model,
              modeId,
              ...(thinkingOptionId === undefined ? {} : { thinkingOptionId }),
            },
            labels.get(provider) ?? provider,
          ),
        undefined,
        { settingsOnly: true },
      );
    },
  );
}
