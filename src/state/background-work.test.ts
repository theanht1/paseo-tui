import { describe, expect, it } from "vitest";
import type {
  AgentBackgroundWorkItem,
  BackgroundWorkObserver,
  BackgroundWorkPort,
} from "../connection/ports.js";
import { createBackgroundWorkStore } from "./background-work.js";

function job(
  id: string,
  overrides: Partial<AgentBackgroundWorkItem> = {},
): AgentBackgroundWorkItem {
  return {
    id,
    kind: "shell",
    description: `Job ${id}`,
    command: `run ${id}`,
    startedAt: "2026-11-04T00:00:00Z",
    canStop: true,
    stopToken: `tok-${id}`,
    ...overrides,
  };
}

function fakePort() {
  const lists: string[] = [];
  const stops: [string, AgentBackgroundWorkItem][] = [];
  let observer: BackgroundWorkObserver | null = null;
  let observeCount = 0;
  let releaseCount = 0;
  let listImpl: (
    agentId: string,
  ) => Promise<readonly AgentBackgroundWorkItem[]> = async () => [];
  let stopImpl: (
    agentId: string,
    item: AgentBackgroundWorkItem,
  ) => Promise<void> = async () => {};
  const port: BackgroundWorkPort = {
    canStop: true,
    list: async (agentId) => {
      lists.push(agentId);
      return listImpl(agentId);
    },
    observe: (next) => {
      observeCount++;
      observer = next;
      return async () => {
        releaseCount++;
      };
    },
    stop: async (agentId, item) => {
      stops.push([agentId, item]);
      return stopImpl(agentId, item);
    },
  };
  return {
    port,
    lists,
    stops,
    get observer() {
      return observer;
    },
    get observeCount() {
      return observeCount;
    },
    get releaseCount() {
      return releaseCount;
    },
    setList(fn: typeof listImpl) {
      listImpl = fn;
    },
    setStop(fn: typeof stopImpl) {
      stopImpl = fn;
    },
  };
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
}

describe("background work store", () => {
  it("lists items on track and applies live updates", async () => {
    const fake = fakePort();
    const first = job("a");
    fake.setList(async () => [first]);
    const store = createBackgroundWorkStore(fake.port);

    store.track("alpha");
    store.track("alpha");
    expect(store.getSnapshot().get("alpha")).toEqual({
      status: "loading",
      items: null,
      stops: {},
    });
    await flush();
    expect(fake.lists).toEqual(["alpha"]);
    expect(store.getSnapshot().get("alpha")).toEqual({
      status: "ready",
      items: [first],
      stops: {},
    });

    const second = job("b");
    fake.observer?.update("alpha", [first, second]);
    expect(store.getSnapshot().get("alpha")).toEqual({
      status: "ready",
      items: [first, second],
      stops: {},
    });
    await store.close();
    expect(fake.releaseCount).toBe(1);
  });

  it("tracks pending stops, clears on success, records errors, and allows dismiss", async () => {
    const fake = fakePort();
    const first = job("a");
    fake.setList(async () => [first]);
    const store = createBackgroundWorkStore(fake.port);
    store.track("alpha");
    await flush();

    let resolveStop!: () => void;
    fake.setStop(
      () =>
        new Promise<void>((resolve) => {
          resolveStop = resolve;
        }),
    );
    const pending = store.stopItem("alpha", first);
    expect(store.getSnapshot().get("alpha")?.stops).toEqual({
      "tok-a": { status: "pending", item: first },
    });
    // Duplicate stop while pending is ignored.
    void store.stopItem("alpha", first);
    expect(fake.stops).toHaveLength(1);
    resolveStop();
    await pending;
    expect(store.getSnapshot().get("alpha")?.stops).toEqual({});

    fake.setStop(async () => {
      throw Error("failed");
    });
    await store.stopItem("alpha", first);
    expect(store.getSnapshot().get("alpha")?.stops).toEqual({
      "tok-a": { status: "error", item: first },
    });

    store.dismissStop("alpha", "tok-a");
    expect(store.getSnapshot().get("alpha")?.stops).toEqual({});
    await store.close();
  });

  it("marks tracked state stale on disconnect/reconnect and retries errors", async () => {
    const fake = fakePort();
    const first = job("a");
    fake.setList(async () => {
      throw Error("offline");
    });
    const store = createBackgroundWorkStore(fake.port);
    store.track("alpha");
    await flush();
    expect(store.getSnapshot().get("alpha")).toEqual({
      status: "error",
      items: null,
      stops: {},
    });

    fake.setList(async () => [first]);
    store.retry("alpha");
    await flush();
    expect(store.getSnapshot().get("alpha")).toEqual({
      status: "ready",
      items: [first],
      stops: {},
    });

    // Observer failure marks tracked entries errored; retry re-subscribes.
    fake.observer?.error(Error("dropped"));
    expect(store.getSnapshot().get("alpha")).toEqual({
      status: "error",
      items: [first],
      stops: {},
    });
    store.retry("alpha");
    expect(fake.observeCount).toBe(2);
    fake.observer?.snapshot();
    await flush();
    expect(store.getSnapshot().get("alpha")).toEqual({
      status: "ready",
      items: [first],
      stops: {},
    });

    // Pending stop turns into error on disconnect.
    fake.setStop(() => new Promise<void>(() => {}));
    void store.stopItem("alpha", first);
    store.disconnect();
    expect(store.getSnapshot().get("alpha")).toEqual({
      status: "stale",
      items: [first],
      stops: { "tok-a": { status: "error", item: first } },
    });
    await store.close();
  });
});
