import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, inject, it } from "vitest";
import { connect } from "./connection/connect.js";
import { createSession } from "./session.js";
import { createTimelineCache } from "./state/timeline-cache.js";
import { filePreferenceStorage } from "./ui/agent/thinking-preference.js";
import { toBlocks } from "./ui/timeline/blocks.js";

it("loads the real daemon's agents through a session", async () => {
  const connection = await connect({
    kind: "host",
    connection: inject("daemonHost"),
  });
  const session = createSession(connection);
  try {
    await session.agents.load();
    expect(session.agents.getSnapshot().error).toBeNull();
    await expect
      .poll(
        async () =>
          (await session.agentsPort.providers()).some(
            (provider) => provider.id === "mock" && provider.available,
          ),
        { timeout: 15000 },
      )
      .toBe(true);
  } finally {
    await session.close();
    await connection.close();
  }
});

it("preloads the host's provider catalog at session start and refreshes it", async () => {
  const connection = await connect({
    kind: "host",
    connection: inject("daemonHost"),
  });
  const session = createSession(connection);
  try {
    await Promise.all([session.agents.load(), session.directory.load()]);
    await session.providers.load();
    const snapshot = session.providers.getSnapshot();
    expect(
      snapshot.kind === "ready" &&
        snapshot.entries.some((entry) => entry.provider === "mock"),
    ).toBe(true);
    await session.refreshProviders();
    expect(
      (await session.agentsPort.models("mock")).some(
        (model) => model.id === "ten-second-stream",
      ),
    ).toBe(true);
  } finally {
    await session.close();
    await connection.close();
  }
});

it("replicates the host's label catalog and assigns a label to a workspace", async () => {
  const connection = await connect({
    kind: "host",
    connection: inject("daemonHost"),
  });
  const session = createSession(connection);
  const agent = (
    await connection.api.agents.create({
      cwd: process.cwd(),
      title: "Labels",
      config: { provider: "mock/ten-second-stream" },
    })
  ).current();
  if (!agent) throw Error("Agent created but no snapshot");
  try {
    const labels = session.labels;
    if (!labels) throw Error("the test daemon should have workspaceLabels");
    await expect
      .poll(() => labels.getSnapshot().kind, { timeout: 15000 })
      .toBe("ready");
    const workspaceId = agent.workspaceId;
    if (!workspaceId) throw Error("the agent should have a workspace");
    const name = `it-${Date.now()}`;
    expect(
      await labels.setAssignment({
        workspaceId,
        label: { name, color: "teal" },
        assigned: true,
      }),
    ).toContain(name);
    await expect
      .poll(() => {
        const snapshot = labels.getSnapshot();
        return snapshot.kind === "ready"
          ? snapshot.labels.some((label) => label.name === name)
          : false;
      })
      .toBe(true);
    await session.directory.load();
    await expect
      .poll(
        () =>
          session.directory
            .getSnapshot()
            .workspaces.find((row) => row.id === workspaceId)?.labels ?? [],
        { timeout: 10000 },
      )
      .toContain(name);
    await labels.load();
    expect(labels.getSnapshot()).toMatchObject({ kind: "ready", error: null });
    expect(
      await labels.setAssignment({
        workspaceId,
        label: { name, color: "teal" },
        assigned: false,
      }),
    ).not.toContain(name);
  } finally {
    await connection.api.agents.ref(agent.id).archive();
    await session.close();
    await connection.close();
  }
});

it("reads file bytes through the session and enforces the size cap", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "paseo-file-content-test-"));
  const path = join(workspace, "bytes.bin");
  const bytes = new Uint8Array([0, 255, 128, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const connection = await connect({
    kind: "host",
    connection: inject("daemonHost"),
  });
  const session = createSession(connection);
  try {
    await writeFile(path, bytes);
    const content = await session.fileContent.read(path, { maxBytes: 1024 });
    expect(content.bytes).toEqual(bytes);
    await expect(
      session.fileContent.read(path, { maxBytes: 10 }),
    ).rejects.toThrow("File is too large to display");
  } finally {
    await session.close();
    await connection.close();
    await rm(workspace, { recursive: true, force: true });
  }
});

it("reopens a streaming agent from the cache without repeating text", async () => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-tui-timelines-"));
  const connection = await connect({
    kind: "host",
    connection: inject("daemonHost"),
  });
  const cache = createTimelineCache({ directory, file: filePreferenceStorage });
  const session = createSession(connection, cache);
  const agent = (
    await connection.api.agents.create({
      cwd: process.cwd(),
      title: "Cached timeline",
      config: {
        provider: "mock/ten-second-stream",
        featureValues: {
          mockStreamingAssistantResponse: "A long response ".repeat(20),
          mockStreamingAssistantIntervalMs: 100,
        },
      },
      prompt: "stream a while",
    })
  ).current();
  if (!agent) throw Error("Agent created but no snapshot");
  function text(store: ReturnType<typeof session.openTimeline>) {
    return toBlocks(store.getSnapshot().rows).flatMap((block) =>
      block.kind === "assistant" ? [block.text] : [],
    );
  }
  try {
    const first = session.timelines.acquire(agent);
    await expect
      .poll(() => text(first.store).join("").length, { timeout: 10000 })
      .toBeGreaterThan(0);
    const seen = text(first.store).join("");
    first.release();
    await new Promise((resolve) => setTimeout(resolve, 1000));

    const second = session.timelines.acquire(agent);
    const statuses: string[] = [];
    second.store.subscribe(() => {
      const { status, rows } = second.store.getSnapshot();
      if (rows.length) statuses.push(status);
    });
    await second.store.open();
    expect(statuses[0]).toBe("updating");
    expect(second.store.getSnapshot().status).toBe("ready");
    await expect
      .poll(() => second.store.getSnapshot().turn.kind, { timeout: 30000 })
      .toBe("idle");
    const reopened = text(second.store);
    expect(reopened.join("").length).toBeGreaterThan(seen.length);
    second.release();

    const plain = createSession(connection);
    const fresh = plain.openTimeline(agent);
    await fresh.open();
    expect(reopened).toEqual(text(fresh));
    fresh.close();
    await plain.close();
  } finally {
    await connection.api.agents.ref(agent.id).archive();
    await session.close();
    await cache.flush();
    await connection.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 60000);
