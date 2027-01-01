import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, inject, it } from "vitest";
import { type Connection, connect } from "../../connection/connect.js";
import type { AgentAttachmentsPort } from "../../connection/ports.js";
import { createSession } from "../../session.js";
import { toBlocks } from "../timeline/blocks.js";
import {
  type AgentAttachments,
  createPromptAttachments,
} from "./prompt-attachments.js";

let connection: Connection;
let session: ReturnType<typeof createSession>;
let directory: string;
let attachments: ReturnType<typeof createPromptAttachments>;
const created: string[] = [];
const cleanups: (() => unknown)[] = [];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "paseo-attach-"));
  await writeFile(
    join(directory, "dot.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  await writeFile(join(directory, "notes.txt"), "remember the milk");
  connection = await connect({
    kind: "host",
    connection: inject("daemonHost"),
  });
  session = createSession(connection);
  const port = session.attachments;
  const host: AgentAttachmentsPort = {
    refusal: (_agentId, file) => port.refusal(file),
    upload: (_agentId, file) => port.upload(file),
    searchForge: (_agentId, cwd, query) => port.searchForge(cwd, query),
  };
  attachments = createPromptAttachments(host, {
    read: async () => ({ kind: "none" }),
  });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const id of created.splice(0))
    await connection.api.agents.ref(id).archive();
  await session.close();
  await connection.close();
  await rm(directory, { recursive: true, force: true });
});

/** A mock agent whose turns stream `words` words, 20 a second. */
async function mockAgent(words: number) {
  const handle = await connection.api.agents.create({
    cwd: process.cwd(),
    config: {
      provider: "mock/ten-second-stream",
      featureValues: {
        mockStreamingAssistantResponse: "word ".repeat(words),
        mockStreamingAssistantIntervalMs: 50,
      },
    },
  });
  created.push(handle.id);
  const draft = attachments.forAgent(handle.id);
  for (const name of ["dot.png", "notes.txt"])
    expect(await draft.attachFile(join(directory, name))).toBeNull();
  return { handle, draft };
}
type Handle = Awaited<ReturnType<typeof mockAgent>>["handle"];
/** The user's messages as the timeline shows them. */
async function shown(handle: Handle) {
  const page = await handle.timeline.refetch({
    direction: "tail",
    limit: 200,
    projection: "canonical",
  });
  const rows = page.entries.map(({ seqEnd, item }) => ({ seq: seqEnd, item }));
  return toBlocks(rows, undefined, attachments.sent).flatMap((block) =>
    block.kind === "user" ? [block.text] : [],
  );
}
const prepare = (draft: AgentAttachments) => () =>
  draft.prepare(draft.getSnapshot().items);

it("sends an image and a file, with and without text", async () => {
  const { handle, draft } = await mockAgent(1);
  const snapshot = (await handle.refresh())?.agent;
  if (!snapshot) throw Error("missing agent");
  const store = session.openTimeline(snapshot);
  cleanups.push(store.close);
  await store.send("look", prepare(draft));
  expect(store.getSnapshot().lastActionError).toBeNull();
  const look = "look\n[image dot.png]\n[file notes.txt]";
  await expect.poll(() => shown(handle), { timeout: 10000 }).toEqual([look]);
  await expect
    .poll(async () => (await handle.refresh())?.agent.status, {
      timeout: 10000,
    })
    .toBe("idle");
  await store.send("", prepare(draft));
  expect(store.getSnapshot().lastActionError).toBeNull();
  await expect
    .poll(() => shown(handle), { timeout: 10000 })
    .toEqual([look, "[image dot.png]\n[file notes.txt]"]);
}, 45000);

it("queues attachments behind a turn and takes them back", async () => {
  const { handle, draft } = await mockAgent(2000);
  await handle.send("go");
  await expect
    .poll(async () => (await handle.refresh())?.agent.status, {
      timeout: 10000,
    })
    .toBe("running");
  const queue = session.queues.forAgent(handle.id);
  await new Promise<void>((answered) => {
    cleanups.push(queue.subscribe(answered));
  });
  expect(await queue.enqueue("later", prepare(draft))).toEqual({
    kind: "done",
  });
  await expect
    .poll(() => queue.getSnapshot().items.map((item) => item.text), {
      timeout: 10000,
    })
    .toEqual(["later"]);
  const item = queue.getSnapshot().items[0];
  if (!item) throw Error("missing queued message");
  const taken = await queue.take(item.id);
  expect(taken).toMatchObject({
    kind: "taken",
    text: "later",
    attachments: [
      { type: "uploaded_file", fileName: "dot.png", role: "image" },
      { type: "uploaded_file", fileName: "notes.txt" },
    ],
  });
  const file = taken.kind === "taken" ? taken.attachments?.[1] : undefined;
  if (file?.type !== "uploaded_file") throw Error("missing file");
  // The daemon runs on this machine, so its copy can be read here.
  expect(await readFile(file.path, "utf8")).toBe("remember the milk");
  await handle.cancel();
}, 45000);
