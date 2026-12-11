import { describe, expect, it } from "vitest";
import { agent, timelineStore } from "../../test/fixtures.js";
import { featureCommands } from "./agent-features.js";

const fast = {
  type: "toggle" as const,
  id: "fast_mode",
  label: "Fast",
  description: "Lower latency responses at higher token cost",
  value: false,
};
const ultracode = {
  type: "toggle" as const,
  id: "ultracode",
  label: "Ultracode",
  description: "Let Claude plan workflows for substantive tasks",
  value: true,
};
const speed = {
  type: "select" as const,
  id: "service_tier",
  label: "Speed",
  value: "default",
  options: [{ id: "default", label: "Normal" }],
};

describe("feature commands", () => {
  it("turns each toggle the agent reports on or off", () => {
    const calls: [string, boolean][] = [];
    const store = timelineStore({
      setFeature: async (id: string, value: boolean) => {
        calls.push([id, value]);
      },
    });
    const items = featureCommands(
      agent("a", { features: [fast, ultracode, speed] }),
      store,
    );
    expect(items.map((item) => [item.id, item.title, item.subtitle])).toEqual([
      [
        "feature:fast_mode",
        "Turn Fast on",
        "Off · Lower latency responses at higher token cost",
      ],
      [
        "feature:ultracode",
        "Turn Ultracode off",
        "On · Let Claude plan workflows for substantive tasks",
      ],
    ]);
    for (const item of items) item.run();
    expect(calls).toEqual([
      ["fast_mode", true],
      ["ultracode", false],
    ]);
  });
  it("finds a toggle by its id", () => {
    const [item] = featureCommands(
      agent("a", { features: [fast] }),
      timelineStore(),
    );
    expect(item?.keywords).toEqual(["fast", "mode", "toggle"]);
  });
  it("offers nothing when the agent reports no toggles", () => {
    expect(featureCommands(agent("a"), timelineStore())).toEqual([]);
  });
});
