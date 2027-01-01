import { expect, it } from "vitest";
import type { AgentProfile } from "../../connection/ports.js";
import { FakeAgentTools } from "../../test/fake-agent-tools.js";
import { agent } from "../../test/fixtures.js";
import {
  applicableProfiles,
  profileAgentInput,
  profileConfigChange,
  profileFromAgent,
  profileSummary,
  profileSwitchTarget,
  removeProfile,
  renameProfile,
  switchTarget,
} from "./agent-profiles.js";

const { catalog } = new FakeAgentTools().forAgent();
const claude = {
  id: "claude",
  label: "Claude Code",
  available: true,
  error: null,
  defaultModeId: "ask",
};
const planner: AgentProfile = {
  id: "p",
  name: "Planner",
  provider: "claude",
  model: "opus",
  modeId: "plan",
  thinkingOptionId: "high",
  options: { fast_mode: true },
  systemPrompt: "Plan first.",
};

it("lists the profiles whose provider runs, the first of a repeated id", () => {
  const codex = { ...claude, id: "codex", available: false };
  expect(
    applicableProfiles(
      [
        planner,
        { ...planner, name: "Copy" },
        { id: "c", name: "Codex", provider: "codex" },
        { id: "g", name: "Gone", provider: "gone" },
      ],
      [claude, codex],
    ).map(({ name }) => name),
  ).toEqual(["Planner"]);
});
it("summarizes with catalog labels, falling back to ids", async () => {
  await expect(profileSummary(planner, [claude], catalog)).resolves.toBe(
    "Claude Code · Opus · Plan · high · 1 option · system prompt",
  );
  await expect(
    profileSummary({ ...planner, model: "old", modeId: " " }, [], {
      ...catalog,
      models: async () => {
        throw Error("offline");
      },
    }),
  ).resolves.toBe("claude · old · high · 1 option · system prompt");
});
it("starts a new agent with the profile, and the provider's defaults for the rest", async () => {
  await expect(profileAgentInput(planner, claude, catalog)).resolves.toEqual({
    provider: "claude",
    model: "opus",
    modeId: "plan",
    thinkingOptionId: "high",
    options: { fast_mode: true },
    systemPrompt: "Plan first.",
  });
  await expect(
    profileAgentInput(
      { id: "x", name: "X", provider: "claude", modeId: "gone" },
      claude,
      catalog,
    ),
  ).resolves.toEqual({ provider: "claude", model: "sonnet", modeId: "ask" });
});
it("changes only what the profile names and the agent has", () => {
  const modes = { availableModes: [{ id: "ask", label: "Ask" }] };
  expect(profileConfigChange(planner, modes)).toEqual({
    model: "opus",
    thinkingOptionId: "high",
    options: { fast_mode: true },
  });
  expect(
    profileConfigChange({ id: "e", name: "E", provider: "claude" }, modes),
  ).toBeNull();
});
it("switches to the profile's settings with Claude's Fast and Ultracode off unless set", async () => {
  await expect(
    profileSwitchTarget({ ...planner, modeId: "gone" }, catalog),
  ).resolves.toEqual({
    provider: "claude",
    model: "opus",
    modeId: null,
    thinkingOptionId: "high",
    options: { fast_mode: true },
  });
  const target = { provider: "claude", model: null, modeId: null };
  expect(switchTarget({ ...target, options: { fast_mode: true } })).toEqual({
    ...target,
    options: { fast_mode: true, ultracode: false },
  });
  const codex = { ...target, provider: "codex" };
  expect(switchTarget(codex)).toBe(codex);
});
it("saves what the agent runs with", () => {
  expect(
    profileFromAgent(
      agent("a", {
        provider: "claude",
        model: "opus",
        currentModeId: "plan",
        effectiveThinkingOptionId: "high",
        features: [
          { type: "toggle", id: "fast_mode", label: "Fast", value: true },
          {
            type: "select",
            id: "tier",
            label: "Tier",
            value: null,
            options: [],
          },
        ],
      }),
      "new",
      " Mine ",
    ),
  ).toEqual({
    id: "new",
    name: "Mine",
    provider: "claude",
    model: "opus",
    modeId: "plan",
    thinkingOptionId: "high",
    options: { fast_mode: true },
  });
});
it("renames without losing fields, and removes by id", () => {
  const list = [planner, { ...planner, id: "q" }];
  expect(renameProfile(list, "p", "Architect ")).toEqual([
    { ...planner, name: "Architect" },
    { ...planner, id: "q" },
  ]);
  expect(() => renameProfile(list, "gone", "X")).toThrow("no longer exists");
  expect(removeProfile(list, "p")).toEqual([{ ...planner, id: "q" }]);
  expect(removeProfile(list, "gone")).toBe(list);
});
