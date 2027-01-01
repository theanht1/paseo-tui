import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { FakeAttachments, forgeItem } from "../../test/fake-attachments.js";
import type { CommandItem, CommandStep } from "../command-center/registry.js";
import { attachCommands } from "./attach-commands.js";
import {
  type AgentAttachments,
  createPromptAttachments,
} from "./prompt-attachments.js";

let base: string;
let host: FakeAttachments;
let draft: AgentAttachments;
let notices: string[];
let prompts: number;
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "paseo-attach-"));
  await mkdir(join(base, "shots"));
  await writeFile(join(base, "notes.txt"), "notes");
  await writeFile(join(base, "shots", "one.png"), "png!");
  host = new FakeAttachments();
  draft = createPromptAttachments(host, {
    read: async () => ({ kind: "none" }),
  }).forAgent("a");
  notices = [];
  prompts = 0;
});
afterEach(() => rm(base, { recursive: true, force: true }));

function commands() {
  return attachCommands({
    attachments: draft,
    cwd: "/repo",
    base,
    home: "/nowhere",
    notify: (text) => notices.push(text),
    prompt: () => prompts++,
  });
}
function step(items: readonly CommandItem[], title: string): CommandStep {
  const next = items.find((item) => item.title === title)?.run();
  if (!next) throw Error(`No step for ${title}`);
  return next;
}
async function search(from: CommandStep, query: string) {
  if (from.kind !== "search") throw Error("Expected a search");
  return from.search(query);
}
const attached = () => draft.getSnapshot().items.length;

it("attaches a file found by browsing from where the TUI runs", async () => {
  const files = step(commands(), "Attach file…");
  expect((await search(files, "")).map((item) => item.title)).toEqual([
    "notes.txt",
    "shots/",
  ]);
  const inside = step(await search(files, "sho"), "shots/");
  const [image] = await search(inside, "one");
  expect(image?.title).toBe("one.png");
  expect(image?.run()).toBeUndefined();
  expect(prompts).toBe(1);
  await expect.poll(attached).toBe(1);
  expect(notices).toEqual([]);
});

it("says why a file could not be attached", async () => {
  host.refused = "too large";
  const [file] = await search(step(commands(), "Attach file…"), "notes");
  file?.run();
  await expect.poll(() => notices).toEqual(["too large"]);
  expect(attached()).toBe(0);
});

it("attaches issues and PRs the host finds for the agent's directory", async () => {
  host.found = [
    forgeItem(12, { title: "Fix login", state: "open" }),
    forgeItem(9, { kind: "issue", title: "Login broken", state: "closed" }),
    forgeItem(3, { forge: "gitlab", title: "Merge me", state: "merged" }),
  ];
  const forge = step(commands(), "Attach GitHub issue or PR…");
  const found = await search(forge, "login");
  expect(host.searches).toEqual([["a", "/repo", "login"]]);
  expect(found.map((item) => [item.title, item.subtitle])).toEqual([
    ["#12 Fix login", "PR · open"],
    ["#9 Login broken", "Issue · closed"],
    ["!3 Merge me", "MR · merged"],
  ]);
  found[0]?.run();
  expect([attached(), prompts, notices]).toEqual([1, 1, []]);
  found[0]?.run();
  expect([attached(), notices]).toEqual([1, ["#12 Fix login is attached"]]);
});

it("offers removing once something is attached", async () => {
  expect(commands().map((item) => item.title)).not.toContain(
    "Remove attachment…",
  );
  draft.attachForge(forgeItem(1));
  draft.attachForge(forgeItem(2));
  const remove = step(commands(), "Remove attachment…");
  if (remove.kind !== "choice") throw Error("Expected a choice");
  const items = await remove.items();
  expect(items.map((item) => item.title)).toEqual(["#1 Item 1", "#2 Item 2"]);
  items[0]?.run();
  expect(draft.getSnapshot().items).toMatchObject([
    { attachment: { number: 2 } },
  ]);
});
