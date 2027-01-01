import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { UnansweredError } from "../connection/ports.js";
import {
  FakeHistory,
  settle,
  settleUntil,
  setup,
} from "../test/app-harness.js";
import { deferred } from "../test/fake-agent-port.js";
import { queueItem } from "../test/fake-agent-queue.js";
import { FakeAttachments, forgeItem } from "../test/fake-attachments.js";
import { agent } from "../test/fixtures.js";
import type { AppProps } from "./App.js";
import type { ClipboardImage } from "./attachments/clipboard-image.js";

const ENTER = "\r";
const PASTE_IMAGE = "\u0016";
const EDIT = "\u0012";
const PALETTE = "\u000b";
const BACKSPACE = "\u007f";
const EMPTY_PROMPT = "Message Alpha agent…";
const PNG: ClipboardImage = {
  kind: "image",
  mimeType: "image/png",
  bytes: new Uint8Array(2048),
};

let directory: string;
let host: FakeAttachments;
let clipboard: () => Promise<ClipboardImage>;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "paseo-attach-"));
  await writeFile(join(directory, "my shot.png"), "png!");
  host = new FakeAttachments();
  clipboard = async () => PNG;
});
afterEach(() => rm(directory, { recursive: true, force: true }));

/** Alpha's prompt has the cursor. */
async function typing({
  status = "idle" as "idle" | "running",
  extra = {} as Partial<AppProps>,
} = {}) {
  const result = await setup(
    [
      agent("alpha", { status, title: "Alpha agent" }),
      agent("beta", { title: "Beta agent" }),
    ],
    30,
    false,
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    {
      attachmentHost: host,
      clipboardImages: { read: () => clipboard() },
      ...extra,
    },
  );
  async function press(...keys: string[]) {
    for (const key of keys) {
      result.app.stdin.write(key);
      await settle();
    }
  }
  async function paste(text: string) {
    await result.test.mockInput.pasteBracketedText(text);
    await settle();
  }
  /** Runs a Command Center entry found by typing `query`. */
  async function command(query: string) {
    await press(PALETTE);
    await paste(query);
    await press(ENTER);
  }
  await press(ENTER, "i");
  const port = result.ports.get("alpha");
  if (!port) throw Error("alpha timeline was not opened");
  return { ...result, port, press, paste, command };
}

it("sends a clipboard image with the prompt, and clears both once accepted", async () => {
  const { app, port, press } = await typing();
  await press("look", PASTE_IMAGE);
  expect(app.lastFrame()).toContain("Attached: image clipboard.png 2 KB");
  await press(ENTER);
  expect(port.sent).toEqual(["look"]);
  expect(port.sentExtras).toMatchObject([
    { attachments: [{ type: "uploaded_file", role: "image" }] },
  ]);
  expect(app.lastFrame()).not.toContain("Attached:");
});

it("says when the clipboard has no image", async () => {
  clipboard = async () => ({ kind: "none" });
  const { app, press } = await typing();
  await press(PASTE_IMAGE);
  expect(app.lastFrame()).toContain("No image in the clipboard");
  await press("x");
  expect(app.lastFrame()).toContain("INSERT");
});

it("waits for an image still being read instead of sending without it", async () => {
  const read = deferred<ClipboardImage>();
  clipboard = () => read.promise;
  const { app, port, press } = await typing();
  await press("look", PASTE_IMAGE);
  expect(app.lastFrame()).toContain("Attaching…");
  await press(ENTER);
  expect(port.sent).toEqual([]);
  read.resolve(PNG);
  await settle();
  await press(ENTER);
  expect(port.sentExtras).toMatchObject([{ attachments: [{}] }]);
});

it("sends attachments without text, and keeps them when sending fails", async () => {
  const { app, port, press } = await typing();
  await press(PASTE_IMAGE);
  host.uploadError = Error("disk full");
  await press(ENTER);
  expect(port.sent).toEqual([]);
  expect(app.lastFrame()).toContain("disk full");
  expect(app.lastFrame()).toContain("Attached: image clipboard.png");
  host.uploadError = null;
  await press(ENTER);
  expect(port.sent).toEqual([""]);
  expect(app.lastFrame()).not.toContain("Attached:");
});

it("attaches a pasted or dropped image path, and inserts any other paste", async () => {
  const { app, paste } = await typing();
  await paste(join(directory, "my shot.png").replaceAll(" ", "\\ "));
  await settleUntil(app.lastFrame, "my shot.png 4 B");
  expect(app.lastFrame()).toContain("Attached: image my shot.png 4 B");
  expect(app.lastFrame()).toContain(EMPTY_PROMPT);
  await paste("/no/such.png");
  expect(app.lastFrame()).toContain("/no/such.png");
});

it("keeps a pasted path as text when its image cannot be attached", async () => {
  host.refused = "my shot.png is too large (max 50 MB)";
  const { app, paste } = await typing();
  await paste(join(directory, "my shot.png"));
  await settleUntil(app.lastFrame, "is too large");
  expect(app.lastFrame()).toContain("is too large");
  expect(app.lastFrame()).not.toContain(EMPTY_PROMPT);
});

it("removes the last attachment with Backspace once the prompt is empty", async () => {
  const { app, press } = await typing();
  await press("x", PASTE_IMAGE, BACKSPACE);
  expect(app.lastFrame()).toContain("Attached:");
  await press(BACKSPACE);
  expect(app.lastFrame()).not.toContain("Attached:");
});

it("queues attachments behind a running turn and takes them back to edit", async () => {
  const { app, queuePort, press } = await typing({ status: "running" });
  await press("look", PASTE_IMAGE, ENTER);
  expect(queuePort.enqueued).toEqual([["alpha", "look"]]);
  const attachments = queuePort.enqueuedExtras[0]?.attachments;
  expect(attachments).toHaveLength(1);
  expect(app.lastFrame()).not.toContain("Attached:");
  queuePort.push("alpha", {
    held: false,
    items: [queueItem("queued", { attachments: attachments ?? [] })],
  });
  await settle();
  expect(app.lastFrame()).toContain("queued · 1 attachment");
  queuePort.withdrawnAttachments = attachments;
  await press(EDIT);
  expect(app.lastFrame()).toContain("Attached: image clipboard.png 2 KB");
  expect(app.lastFrame()).not.toContain("⧗");
});

it("keeps an image the host may have taken, and Enter sends the same message again", async () => {
  const { app, queuePort, queues, press } = await typing({ status: "running" });
  await press(PASTE_IMAGE);
  queuePort.error = new UnansweredError("Connection lost");
  await press(ENTER, "more");
  expect(app.lastFrame()).toContain("Attached: image clipboard.png");
  queuePort.error = null;
  queues.resync();
  await settle();
  await press(ENTER);
  expect(queuePort.enqueued).toEqual([
    ["alpha", ""],
    ["alpha", ""],
  ]);
  expect(queuePort.enqueuedExtras[1]).toEqual(queuePort.enqueuedExtras[0]);
  expect(app.lastFrame()).not.toContain("Attached:");
  expect(app.lastFrame()).toContain("more");
});

it("puts a message's image back after a reconnect when Ctrl-R was not answered", async () => {
  const { app, queuePort, queues, press } = await typing({ status: "running" });
  await press("look", PASTE_IMAGE, ENTER);
  const attachments = queuePort.enqueuedExtras[0]?.attachments ?? [];
  queuePort.push("alpha", {
    held: false,
    items: [queueItem("queued", { attachments })],
  });
  await settle();
  queuePort.error = new UnansweredError("Connection lost");
  await press(EDIT);
  expect(app.lastFrame()).not.toContain("Attached:");
  queuePort.error = null;
  queuePort.miss = "not_found";
  queues.resync();
  await settle();
  expect(app.lastFrame()).toContain("Attached: image clipboard.png 2 KB");
});

it("keeps each agent's attachments while another one is shown", async () => {
  const { app, press } = await typing();
  await press(PASTE_IMAGE, "\u001b");
  await new Promise((resolve) => setTimeout(resolve, 40));
  await settle();
  await press("g", "t");
  await settleUntil(app.lastFrame, "hello beta");
  expect(app.lastFrame()).not.toContain("Attached:");
  await press("g", "T");
  await settleUntil(app.lastFrame, "hello alpha");
  expect(app.lastFrame()).toContain("Attached: image clipboard.png");
});

it("attaches a PR from the Command Center and returns to the prompt", async () => {
  host.found = [forgeItem(12, { title: "Fix login" })];
  const { app, press, paste, command } = await typing();
  await command("attach github");
  await settleUntil(app.lastFrame, "#12 Fix login");
  // The listed PR answered another search, so Enter must not attach it.
  host.found = [forgeItem(7, { title: "Add logout" })];
  await paste("logout");
  await press(ENTER);
  expect(app.lastFrame()).not.toContain("Attached:");
  await settleUntil(app.lastFrame, "#7 Add logout");
  await press(ENTER);
  expect(app.lastFrame()).toContain("Attached: #7 Add logout");
  expect(app.lastFrame()).toContain("INSERT");
});

it("offers no attaching for an archived agent", async () => {
  const archived = agent("old", {
    title: "Old agent",
    archivedAt: "2026-11-01T00:00:00Z",
  });
  const { app, press, paste } = await typing({
    extra: {
      history: new FakeHistory([
        { agent: archived, projectName: "Repo", workspaceName: null },
      ]),
    },
  });
  await press(PALETTE);
  await paste("attach");
  expect(app.lastFrame()).toContain("Attach file…");
  await press("\u001b");
  await new Promise((resolve) => setTimeout(resolve, 40));
  await press(PALETTE);
  await paste("history");
  await press(ENTER);
  await settleUntil(app.lastFrame, "Old agent");
  await press(ENTER);
  await settleUntil(app.lastFrame, "This agent is archived");
  await press(PALETTE);
  await paste("attach file");
  expect(app.lastFrame()).not.toContain("Attach file…");
});
