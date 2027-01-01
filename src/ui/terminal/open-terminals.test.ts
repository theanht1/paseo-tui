import { expect, test } from "vitest";
import type { CommandStep } from "../command-center/registry.js";
import type { WorkspaceTab } from "../workspace/workspaces.js";
import {
  type OpenTerminalsContext,
  openTerminalsCommand,
  openTerminalsStep,
  terminalUse,
} from "./open-terminals.js";

function use(title: string | undefined, name = "Terminal 1") {
  return terminalUse({ name, title }, ["nvim", "code -w"]);
}

test.each([
  ["nvim -- plan.md", "nvim"],
  // A `~/` file or an editor with arguments runs through sh; the daemon shortens the path.
  ["sh -c exec nvim -- plan.md'", "nvim"],
  ["sh -c nvim .", "nvim"],
  ["sh -c exec code -w plan.md", "code"],
  ["/opt/homebrew/bin/hx src", "hx"],
  ["sudo EDITOR=x vim /etc/hosts", "vim"],
  ["cd apps/api && nvim .", "nvim"],
  // nvim and vim with their `title` option on.
  ["app.ts (~/repo/src) - NVIM", "nvim"],
  ["app.ts + (~/repo/src) - VIM", "vim"],
])("%s is an editor", (title, program) => {
  expect(use(title)).toMatchObject({ kind: "editor", program });
});

test("an editor tab keeps its kind when the title says nothing about it", () => {
  expect(use("my notes", "nvim")).toMatchObject({
    kind: "editor",
    program: "nvim",
  });
});

test.each([
  undefined,
  "zsh",
  "-zsh",
  "/bin/zsh",
  "anh@Mac:~/projects/nvim",
  "~/projects/nvim",
  "/Users/anh/my projects",
])("%s is an idle shell", (title) => {
  expect(use(title)).toEqual({ kind: "shell" });
});

test.each([
  ["yarn turbo dev --filter=api", "yarn turbo dev --filter=api"],
  ["sh -c lazygit", "lazygit"],
  ["git log nvim", "git log nvim"],
  ["ssh anh@build", "ssh anh@build"],
])("%s is a running command", (title, command) => {
  expect(use(title)).toEqual({ kind: "running", command });
});

function terminal(id: string, workspaceId: string, name: string, title = "") {
  return { id, workspaceId, cwd: "/repo", name, title };
}
function context(
  terminals: ReturnType<typeof terminal>[],
  opened: WorkspaceTab[] = [],
): OpenTerminalsContext {
  return {
    terminals: () => terminals,
    workspace: (id) =>
      id === "gone" ? null : { name: id, place: ["app", "build"] },
    editors: ["nvim"],
    subscribe: () => () => {},
    open: (tab) => {
      opened.push(tab);
    },
  };
}
async function rows(step: CommandStep) {
  if (step.kind !== "choice") throw Error("Expected a choice");
  return step.items();
}

test("lists terminals of every workspace by what they run", async () => {
  const step = openTerminalsStep(
    context([
      terminal("a", "one", "plan.md", "nvim -- plan.md"),
      terminal("b", "two", "Terminal 1", "yarn dev"),
      terminal("c", "two", "Terminal 2", "~/repo"),
      terminal("d", "two", "Terminal 3", "nvim src/app.ts"),
      terminal("e", "gone", "Terminal 1", "nvim ."),
    ]),
  );
  expect(step.title).toBe("Open terminals · 2 editors");
  expect(
    (await rows(step)).map(({ group, title, subtitle }) => [
      group,
      title,
      subtitle,
    ]),
  ).toEqual([
    ["Editors", "plan.md", "nvim · one · app · build"],
    ["Running", "yarn dev", "Terminal 1 · two · app · build"],
    ["Shells", "Terminal 2", "two · app · build"],
    ["Editors", "Terminal 3", "nvim src/app.ts · two · app · build"],
  ]);
});

test("selecting a row opens that terminal's tab", async () => {
  const opened: WorkspaceTab[] = [];
  const row = terminal("a", "one", "plan.md", "nvim -- plan.md");
  const [item] = await rows(openTerminalsStep(context([row], opened)));
  expect(item?.run()).toBeUndefined();
  expect(opened).toEqual([
    { kind: "terminal", key: "terminal:a", terminal: row },
  ]);
});

test("the command shows the counts and the title follows the list", () => {
  const terminals = [
    terminal("a", "one", "plan.md", "nvim -- plan.md"),
    terminal("b", "one", "Terminal 1"),
  ];
  const deps = context(terminals);
  expect(openTerminalsCommand(deps).subtitle).toBe("2 open · 1 editor");
  const step = openTerminalsStep(deps);
  terminals.shift();
  expect(step.title).toBe("Open terminals");
  expect(openTerminalsCommand(deps).subtitle).toBe("1 open");
});
