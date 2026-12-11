import type { PaseoAgent } from "@getpaseo/client";
import type { TimelineStore } from "../../state/timeline-store.js";
import type { CommandItem } from "./registry.js";

/**
 * A command per on/off feature the daemon reports for the agent, such as Claude's
 * Fast (`fast_mode`) and Ultracode (`ultracode`).
 */
export function featureCommands(
  agent: PaseoAgent,
  store: Pick<TimelineStore, "setFeature">,
): CommandItem[] {
  return (agent.features ?? []).flatMap((feature) =>
    feature.type === "toggle"
      ? [
          {
            id: `feature:${feature.id}`,
            group: "Agent" as const,
            title: `Turn ${feature.label} ${feature.value ? "off" : "on"}`,
            subtitle: [feature.value ? "On" : "Off", feature.description]
              .filter(Boolean)
              .join(" · "),
            keywords: [...feature.id.split("_"), "toggle"],
            run(): undefined {
              void store.setFeature(feature.id, !feature.value);
            },
          },
        ]
      : [],
  );
}
