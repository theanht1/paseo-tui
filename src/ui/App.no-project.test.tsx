import { expect, it } from "vitest";
import { agents, settle, setup } from "../test/app-harness.js";
import { agent, NO_PROJECT_ACTIONS } from "../test/fixtures.js";

const unexpected = async (): Promise<never> => {
  throw Error("Unexpected");
};
const LOOSE = { projectId: null, projectRootPath: null };

it("groups workspaces outside any project under No project, whose + makes another", async () => {
  const created: string[] = [];
  const { app, test, updateWorkspace } = await setup(
    agents,
    30,
    false,
    {},
    "agents",
    undefined,
    {
      ...NO_PROJECT_ACTIONS,
      baseBranches: unexpected,
      createWorkspace: unexpected,
      createAgent: async () => agent("new"),
      createTerminal: unexpected,
      openFile: unexpected,
      renameWorkspace: unexpected,
      renameTab: unexpected,
      closeTab: unexpected,
      supportsNoProject: () => true,
      createProjectlessWorkspace: async (input) => {
        created.push(`${input.provider}:${input.prompt}`);
        return {
          workspace: {
            ...LOOSE,
            id: "made",
            name: "made",
            activityAt: null,
            statusEnteredAt: null,
            workspaceDirectory: "/managed/made",
          },
          agent: null,
        };
      },
    },
  );
  expect(app.lastFrame()).not.toContain("No project");
  updateWorkspace("one", LOOSE);
  await settle();
  const lines = app.lastFrame().split("\n");
  const at = (text: string) => lines.findIndex((line) => line.includes(text));
  expect(at("Repo")).toBeLessThan(at("/repo/two"));
  expect(at("/repo/two")).toBeLessThan(at("No project"));
  expect(at("No project")).toBeLessThan(at("/repo/one"));
  const add = test.renderer.root.findDescendantById("project-add:no-project");
  if (!add) throw Error("Missing +");
  await test.mockMouse.click(add.x + 1, add.y);
  await settle();
  expect(app.lastFrame()).toContain("Codex");
  for (const key of ["\r", "\r", "\r", "\r"]) {
    app.stdin.write(key);
    await settle();
  }
  app.stdin.write("go");
  await settle();
  app.stdin.write("\r");
  await settle();
  expect(created).toEqual(["codex:go"]);
});

it("opens, reorders and pins a workspace with no project like any other", async () => {
  const { app, updateWorkspace } = await setup(agents, 30);
  updateWorkspace("one", LOOSE);
  updateWorkspace("two", LOOSE);
  await settle();
  const order = () =>
    app
      .lastFrame()
      .split("\n")
      .flatMap((line) => line.match(/\/repo\/(one|two)/)?.[1] ?? [])
      .slice(0, 2);
  expect(order()).toEqual(["one", "two"]);
  app.stdin.write("J");
  await settle();
  expect(order()).toEqual(["two", "one"]);
  app.stdin.write("\r");
  await settle();
  expect(app.lastFrame()).toContain("hello alpha");
  updateWorkspace("one", { pinnedAt: "2026-11-09T00:00:00Z" });
  updateWorkspace("two", { pinnedAt: "2026-11-08T00:00:00Z" });
  await settle();
  expect(app.lastFrame()).toContain("Pinned");
  expect(app.lastFrame()).not.toContain("No project");
});
