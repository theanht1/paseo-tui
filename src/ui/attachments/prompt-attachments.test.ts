import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { AgentAttachment } from "../../connection/ports.js";
import { at } from "../../test/at.js";
import { deferred } from "../../test/fake-agent-port.js";
import { FakeAttachments, forgeItem } from "../../test/fake-attachments.js";
import type { ClipboardImage } from "./clipboard-image.js";
import {
  attachmentRow,
  createPromptAttachments,
  type PromptAttachments,
} from "./prompt-attachments.js";

let directory: string;
let host: FakeAttachments;
let clipboard: ClipboardImage;
let attachments: PromptAttachments;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "paseo-attach-"));
  await writeFile(join(directory, "shot.png"), "png!");
  await writeFile(join(directory, "notes.txt"), "notes");
  host = new FakeAttachments();
  clipboard = { kind: "none" };
  attachments = createPromptAttachments(host, { read: async () => clipboard });
});
afterEach(() => rm(directory, { recursive: true, force: true }));

const names = (agentId = "a") =>
  attachments
    .forAgent(agentId)
    .getSnapshot()
    .items.map((item) =>
      item.kind === "local" ? item.fileName : item.attachment.type,
    );

it("attaches files of this machine to one agent's prompt", async () => {
  const draft = attachments.forAgent("a");
  let changes = 0;
  draft.subscribe(() => changes++);
  expect(await draft.attachFile(join(directory, "shot.png"))).toBeNull();
  expect(await draft.attachFile(join(directory, "notes.txt"))).toBeNull();
  expect(draft.getSnapshot()).toMatchObject({
    attaching: 0,
    items: [
      { kind: "local", image: true, mimeType: "image/png" },
      { kind: "local", image: false, mimeType: "application/octet-stream" },
    ],
  });
  expect(changes).toBeGreaterThan(0);
  expect(names("b")).toEqual([]);
  expect(host.uploads).toEqual([]);
});

it("refuses what is not a file or what the host would not take", async () => {
  const draft = attachments.forAgent("a");
  expect(await draft.attachFile(directory)).toBe(`Not a file: ${directory}`);
  host.refused = "too large";
  expect(await draft.attachFile(join(directory, "shot.png"))).toBe("too large");
  expect(host.checked).toEqual([
    ["a", { fileName: "shot.png", size: 4, image: true }],
  ]);
  expect(names()).toEqual([]);
});

it("attaches the clipboard's image, or a copied image file", async () => {
  const draft = attachments.forAgent("a");
  expect(await draft.attachClipboard()).toBe("No image in the clipboard");
  clipboard = {
    kind: "image",
    mimeType: "image/jpeg",
    bytes: new Uint8Array([1]),
  };
  expect(await draft.attachClipboard()).toBeNull();
  clipboard = { kind: "file", path: join(directory, "shot.png") };
  expect(await draft.attachClipboard()).toBeNull();
  clipboard = { kind: "file", path: join(directory, "notes.txt") };
  expect(await draft.attachClipboard()).toBe("No image in the clipboard");
  clipboard = { kind: "failed", message: "xclip: no display" };
  expect(await draft.attachClipboard()).toBe(
    "Could not read the clipboard: xclip: no display",
  );
  expect(names()).toEqual(["clipboard.jpeg", "shot.png"]);
});

it("shows that an attachment is on its way", async () => {
  const read = deferred<ClipboardImage>();
  attachments = createPromptAttachments(host, { read: () => read.promise });
  const draft = attachments.forAgent("a");
  const done = draft.attachClipboard();
  expect(draft.getSnapshot().attaching).toBe(1);
  read.resolve({ kind: "none" });
  await done;
  expect(draft.getSnapshot().attaching).toBe(0);
});

it("uploads the files and sends forge items as the app does", async () => {
  const draft = attachments.forAgent("a");
  await draft.attachFile(join(directory, "shot.png"));
  await draft.attachFile(join(directory, "notes.txt"));
  expect(draft.attachForge(forgeItem(12))).toBe(true);
  expect(draft.attachForge(forgeItem(12))).toBe(false);
  draft.attachForge(forgeItem(12, { kind: "issue", body: "Steps" }));
  const { items } = draft.getSnapshot();
  const extras = await draft.prepare(items);
  expect(
    host.uploads.map(([agentId, file]) => [agentId, file.fileName]),
  ).toEqual([
    ["a", "shot.png"],
    ["a", "notes.txt"],
  ]);
  expect(extras.attachments).toMatchObject([
    { type: "uploaded_file", fileName: "shot.png", role: "image" },
    { type: "uploaded_file", fileName: "notes.txt" },
    {
      type: "forge_change_request",
      mimeType: "application/paseo-forge-change-request",
      forge: "github",
      number: 12,
      title: "Item 12",
      headRefName: "feature",
    },
    { type: "forge_issue", number: 12, body: "Steps" },
  ]);
  expect(at(extras.attachments, 3)).not.toHaveProperty("headRefName");
  // The host lists sent images itself.
  expect(attachments.sent(extras.messageId)).toEqual([
    "[file notes.txt]",
    "[#12 Item 12]",
    "[#12 Item 12]",
  ]);
  expect(attachments.sent("other")).toEqual([]);
});

it("drops only what was sent once the host accepted it", async () => {
  const draft = attachments.forAgent("a");
  await draft.attachFile(join(directory, "shot.png"));
  const sent = draft.getSnapshot().items;
  await draft.attachFile(join(directory, "notes.txt"));
  draft.remove(sent);
  expect(names()).toEqual(["notes.txt"]);
  expect(draft.removeLast()).toBe(true);
  expect(draft.removeLast()).toBe(false);
});

it("sends an attachment taken back from the queue without uploading it again", async () => {
  const draft = attachments.forAgent("a");
  const taken: AgentAttachment = {
    type: "uploaded_file",
    id: "up",
    fileName: "old.png",
    mimeType: "image/png",
    size: 2048,
    path: "/uploads/old.png",
    role: "image",
  };
  draft.restore([taken]);
  const { items } = draft.getSnapshot();
  expect(attachmentRow(draft.getSnapshot(), 80)).toBe(
    "Attached: image old.png 2 KB",
  );
  expect((await draft.prepare(items)).attachments).toEqual([taken]);
  expect(host.uploads).toEqual([]);
});

it("fits the row to the pane, counting what it leaves out", () => {
  const draft = attachments.forAgent("a");
  for (const number of [1, 2, 3]) draft.attachForge(forgeItem(number));
  const snapshot = draft.getSnapshot();
  expect(attachmentRow(snapshot, 80)).toBe(
    "Attached: #1 Item 1 · #2 Item 2 · #3 Item 3",
  );
  expect(attachmentRow(snapshot, 36)).toBe("Attached: #1 Item 1 · +2 more");
  expect(attachmentRow(snapshot, 5)).toBe("Attached: #1 Item 1 · +2 more");
  expect(attachmentRow({ ...snapshot, uploading: true }, 20)).toBe(
    "Uploading: #1 Item 1 · +2 more",
  );
  const empty = { items: [], attaching: 0, uploading: false };
  expect(attachmentRow({ ...empty, attaching: 1 }, 80)).toBe("Attaching…");
  expect(attachmentRow(empty, 80)).toBeNull();
});
