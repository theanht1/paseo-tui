import { createPaseoApi } from "@getpaseo/client";
import { createHostClient } from "@getpaseo/client/node";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";
import { afterEach, beforeEach, expect, inject, it } from "vitest";
import {
  type Connection,
  connect,
  hostClientConfig,
} from "../connection/connect.js";
import { type Block, toBlocks } from "../ui/timeline/blocks.js";
import { createAgentPort } from "./ports.js";
import { type CachedTimeline, createTimelineStore } from "./timeline-store.js";

/** The daemon's row limit for one page. */
const PAGE_ROWS = 200;
let connection: Connection;
/** A client that still gets unbounded pages, for reading the whole history at once. */
let unbounded: ReturnType<typeof createHostClient>;
const created: string[] = [];
const stores: ReturnType<typeof createTimelineStore>[] = [];

beforeEach(async () => {
  const host = inject("daemonHost");
  connection = await connect({ kind: "host", connection: host });
  unbounded = createHostClient(host, {
    ...hostClientConfig({
      connection: host,
      password: null,
      localCredentialHome: null,
    }),
    capabilities: { [CLIENT_CAPS.boundedTimelinePages]: false },
  });
  await unbounded.connect();
});
afterEach(async () => {
  for (const store of stores.splice(0)) store.close();
  for (const id of created.splice(0))
    await connection.api.agents.ref(id).archive();
  await unbounded.close();
  await connection.close();
});

it("stitches a history of many bounded pages into what one unbounded page holds", async () => {
  const agent = (
    await connection.api.agents.create({
      cwd: process.cwd(),
      title: "Bounded pages",
      config: { provider: "mock/ten-second-stream" },
    })
  ).current();
  if (!agent) throw Error("Agent created but no snapshot");
  created.push(agent.id);
  const port = createAgentPort(
    connection.api.agents.ref(agent),
    connection.daemon,
    connection.agentFeatures,
  );
  const pages = { older: 0 };
  function open(cached: CachedTimeline | null = null) {
    const saved: CachedTimeline[] = [];
    const store = createTimelineStore(
      {
        ...port,
        ...(port.history && {
          history: {
            ...port.history,
            fetchBefore: (cursor, limit) => {
              pages.older++;
              return port.history
                ? port.history.fetchBefore(cursor, limit)
                : Promise.reject(Error("No history"));
            },
          },
        }),
      },
      { load: async () => cached, save: (timeline) => saved.push(timeline) },
    );
    stores.push(store);
    return { store, saved };
  }
  const reader = createPaseoApi(unbounded).agents.ref(agent.id);
  const whole = () => reader.timeline.refetch({ direction: "tail", limit: 0 });
  async function idle(prompts: number) {
    await expect
      .poll(
        async () => {
          const { agent, entries } = await whole();
          return (
            agent?.status === "idle" &&
            entries.filter(({ item }) => item.type === "user_message").length
          );
        },
        { timeout: 20000, interval: 100 },
      )
      .toBe(prompts);
  }
  const blocks = (rows: Parameters<typeof toBlocks>[0]): Block[] =>
    toBlocks(rows).map((block) => ({ ...block, key: "" }));
  async function expectWhole(store: ReturnType<typeof createTimelineStore>) {
    while (await store.older?.());
    const { entries } = await whole();
    const { rows } = store.getSnapshot();
    expect(blocks(rows)).toEqual(
      blocks(entries.map(({ seqEnd, item }) => ({ seq: seqEnd, item }))),
    );
  }

  const live = open().store;
  await live.open();
  let prompts = 0;
  async function run(text: string) {
    await live.send(text);
    await idle(++prompts);
  }
  await run("emit 450 tool agent stream updates");
  await run("emit 300 coalesced agent stream updates");
  // Each is cut to 64 KiB, so ten exceed a page's 512 KiB long before its 200 rows.
  for (let index = 0; index < 10; index++)
    await run("emit 200000 byte large file agent stream payload");
  // A command that ends after a message sent while it ran.
  await live.send("hold a running shell tool call for 1500ms");
  await expect
    .poll(async () => (await whole()).entries.at(-1)?.item)
    .toMatchObject({ type: "tool_call", status: "running" });
  await live.steer("meanwhile");
  prompts += 2;
  await idle(prompts);
  const held = (await whole()).entries;
  const command = held.findLast(({ item }) => item.type === "tool_call");
  if (!command) throw Error("The held command left no row");
  expect(command.seqEnd).toBeGreaterThan(command.seqStart + 1);
  // Fill the last page exactly up to the command: it begins on the page before, and ends in this one.
  const after = held.length - 1 - held.indexOf(command);
  await run(`emit ${PAGE_ROWS - after - 2} tool agent stream updates`);

  const fresh = open();
  await fresh.store.open();
  const first = fresh.store.getSnapshot().rows[0];
  expect(first?.start ?? first?.seq).toBeGreaterThan(command.seqStart);
  expect(first?.seq).toBeLessThan(command.seqEnd);
  await expectWhole(fresh.store);
  // 450 and 184 small rows by count, and the large ones by size.
  expect(pages.older).toBeGreaterThanOrEqual(4);
  const count = pages.older;
  expect(await fresh.store.older?.()).toBe(false);
  expect(pages.older).toBe(count);
  await expectWhole(live);

  const jump = open().store;
  await jump.open();
  const firstPrompt = (await jump.prompts?.())?.prompts[0];
  if (!firstPrompt) throw Error("The daemon lists no prompts");
  await jump.reveal?.(firstPrompt.seq);
  expect(
    jump.getSnapshot().rows.find(({ seq }) => seq === firstPrompt.seq)?.item,
  ).toMatchObject({ text: "emit 450 tool agent stream updates" });

  fresh.store.close();
  await run("emit 20 coalesced agent stream updates");
  const cached = fresh.saved[0];
  if (!cached) throw Error("Nothing was cached");
  const reopened = open(JSON.parse(JSON.stringify(cached))).store;
  await reopened.open();
  await expectWhole(reopened);
}, 90000);
