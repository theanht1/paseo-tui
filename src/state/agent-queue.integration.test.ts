import {
  createConnection,
  createServer,
  type Server,
  type Socket,
} from "node:net";
import { afterEach, beforeEach, expect, inject, it } from "vitest";
import { type Connection, connect } from "../connection/connect.js";
import { createSession } from "../session.js";

let connection: Connection;
let session: ReturnType<typeof createSession>;
const created: string[] = [];
const cleanups: (() => unknown)[] = [];

async function open(host: string) {
  const opened = await connect({ kind: "host", connection: host });
  const hostSession = createSession(opened);
  return {
    connection: opened,
    session: hostSession,
    async close() {
      await hostSession.close();
      await opened.close();
    },
  };
}

beforeEach(async () => {
  ({ connection, session } = await open(inject("daemonHost")));
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const id of created.splice(0))
    await connection.api.agents.ref(id).archive();
  await session.close();
  await connection.close();
});

/** A mock agent mid-turn on "go"; each of its turns streams `words` words, 20 a second. */
async function busyAgent(words = 200) {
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
  await handle.send("go");
  await expect
    .poll(async () => (await handle.refresh())?.agent.status, {
      timeout: 10000,
    })
    .toBe("running");
  return handle;
}
type Handle = Awaited<ReturnType<typeof busyAgent>>;

async function prompts(handle: Handle) {
  const page = await handle.timeline.refetch({
    direction: "tail",
    limit: 200,
    projection: "canonical",
  });
  return page.entries.flatMap((entry) =>
    entry.item.type === "user_message" ? [entry.item.text] : [],
  );
}

/** The agent's queue, read for as long as the test runs. */
async function watch(queues: typeof session.queues, agentId: string) {
  const queue = queues.forAgent(agentId);
  await new Promise<void>((answered) => {
    cleanups.push(queue.subscribe(answered));
  });
  return {
    queue,
    texts: () => queue.getSnapshot().items.map((item) => item.text),
  };
}

it("sends messages queued behind a turn when it ends", async () => {
  const handle = await busyAgent();
  const { queue, texts } = await watch(session.queues, handle.id);
  expect(await queue.enqueue("one")).toEqual({ kind: "done" });
  expect(await queue.enqueue("two")).toEqual({ kind: "done" });
  await expect.poll(texts, { timeout: 10000 }).toEqual(["one", "two"]);
  await expect
    .poll(() => prompts(handle), { timeout: 20000 })
    .toEqual(["go", "one", "two"]);
  await expect.poll(texts, { timeout: 10000 }).toEqual([]);
}, 45000);

it("holds the queue after a stop until it is resumed", async () => {
  const handle = await busyAgent();
  const { queue, texts } = await watch(session.queues, handle.id);
  expect(await queue.enqueue("one")).toEqual({ kind: "done" });
  expect(await queue.enqueue("two")).toEqual({ kind: "done" });
  await expect.poll(texts, { timeout: 10000 }).toEqual(["one", "two"]);
  await handle.cancel();
  await expect
    .poll(() => queue.getSnapshot().paused, { timeout: 10000 })
    .toBe(true);
  expect(await prompts(handle)).toEqual(["go"]);
  expect(texts()).toEqual(["one", "two"]);
  expect(await queue.resume()).toEqual({ kind: "done" });
  await expect
    .poll(() => prompts(handle), { timeout: 20000 })
    .toEqual(["go", "one", "two"]);
  await expect.poll(() => queue.getSnapshot().paused).toBe(false);
  await expect.poll(texts, { timeout: 10000 }).toEqual([]);
}, 45000);

it("takes a queued message back off the host", async () => {
  const handle = await busyAgent(2000);
  const { queue, texts } = await watch(session.queues, handle.id);
  expect(await queue.enqueue("one")).toEqual({ kind: "done" });
  const other = await open(inject("daemonHost"));
  cleanups.push(other.close);
  const remote = await watch(other.session.queues, handle.id);
  await expect.poll(texts, { timeout: 10000 }).toEqual(["one"]);
  await expect.poll(remote.texts, { timeout: 10000 }).toEqual(["one"]);
  const item = queue.getSnapshot().items[0];
  if (!item) throw new Error("missing queued message");
  expect(await queue.take(item.id)).toEqual({ kind: "taken", text: "one" });
  await expect.poll(remote.texts, { timeout: 10000 }).toEqual([]);
}, 45000);

/** A TCP forwarder to the daemon that can be cut and brought back on its port. */
async function startProxy(target: string) {
  const [host, targetPort] = target.split(":");
  const sockets = new Set<Socket>();
  let answers: "pass" | "drop" | { batchMs: number } = "pass";
  let server: Server | null = null;
  let port = 0;
  async function start() {
    const next = createServer((client) => {
      const upstream = createConnection(Number(targetPort), host);
      const batch: Buffer[] = [];
      upstream.on("data", (chunk: Buffer) => {
        if (answers === "pass") client.write(chunk);
        else if (answers !== "drop" && batch.push(chunk) === 1)
          setTimeout(
            () => client.write(Buffer.concat(batch.splice(0))),
            answers.batchMs,
          );
      });
      client.pipe(upstream);
      for (const [from, to] of [
        [client, upstream],
        [upstream, client],
      ] as const) {
        sockets.add(from);
        from.on("error", () => from.destroy());
        from.on("close", () => {
          sockets.delete(from);
          to.destroy();
        });
      }
    });
    await new Promise<void>((ok, fail) =>
      next.once("error", fail).listen(port, "127.0.0.1", ok),
    );
    const address = next.address();
    if (!address || typeof address === "string")
      throw new Error("No TCP port assigned");
    port = address.port;
    server = next;
  }
  async function cut() {
    const current = server;
    if (!current) return;
    server = null;
    const closed = new Promise<void>((ok) => current.close(() => ok()));
    for (const socket of sockets) socket.destroy();
    await closed;
  }
  await start();
  return {
    host: `127.0.0.1:${port}`,
    start,
    cut,
    /** What becomes of the daemon's answers; requests always pass. */
    answer(next: typeof answers) {
      answers = next;
    },
  };
}

it("reads the queue again after the host reconnects", async () => {
  const handle = await busyAgent(2000);
  const proxy = await startProxy(inject("daemonHost"));
  cleanups.push(proxy.cut);
  const proxied = await open(proxy.host);
  cleanups.push(proxied.close);
  await proxy.cut();
  await expect
    .poll(() => proxied.session.status.getSnapshot().status, { timeout: 10000 })
    .not.toBe("connected");
  const { queue, texts } = await watch(proxied.session.queues, handle.id);
  expect(queue.getSnapshot().error).not.toBeNull();
  const direct = session.queues.forAgent(handle.id);
  expect(await direct.enqueue("meanwhile")).toEqual({ kind: "done" });
  await proxy.start();
  await expect.poll(texts, { timeout: 40000 }).toEqual(["meanwhile"]);
  expect(queue.getSnapshot().error).toBeNull();
}, 60000);

it("takes a message once however often it is sent, and finds it until it is history", async () => {
  const handle = await busyAgent();
  const port = connection.queue;
  if (!port) throw new Error("missing queue");
  const extras = { messageId: "m1", attachments: [] };
  expect(await port.find(handle.id, "m1")).toBe("missing");
  await port.enqueue(handle.id, "one", extras);
  await port.enqueue(handle.id, "one", extras);
  expect(await port.find(handle.id, "m1")).toBe("queued");
  await expect
    .poll(() => port.find(handle.id, "m1"), { timeout: 20000 })
    .toBe("sent");
  await port.enqueue(handle.id, "one", extras);
  expect(await prompts(handle)).toEqual(["go", "one"]);
}, 45000);

it("lists a message queued right behind the first read of the queue", async () => {
  const handle = await busyAgent(2000);
  const proxy = await startProxy(inject("daemonHost"));
  cleanups.push(proxy.cut);
  const proxied = await open(proxy.host);
  cleanups.push(proxied.close);
  // The answer and the change behind it arrive together, which makes the client drop the change.
  proxy.answer({ batchMs: 50 });
  const queue = proxied.session.queues.forAgent(handle.id);
  cleanups.push(queue.subscribe(() => {}));
  expect(await queue.enqueue("one")).toEqual({ kind: "done" });
  await expect
    .poll(() => queue.getSnapshot().items.map((item) => item.text), {
      timeout: 5000,
    })
    .toEqual(["one"]);
}, 45000);

/** A queue read through a proxy, and the same one read directly. */
async function watchThroughProxy(handle: Handle) {
  const proxy = await startProxy(inject("daemonHost"));
  cleanups.push(proxy.cut);
  const proxied = await open(proxy.host);
  cleanups.push(proxied.close);
  const through = await watch(proxied.session.queues, handle.id);
  const direct = await watch(session.queues, handle.id);
  return {
    ...through,
    direct,
    /** Makes a request that leaves `left` queued, and loses the connection before its answer. */
    async loseAnswer<T>(request: () => Promise<T>, left: string[]) {
      proxy.answer("drop");
      const asked = request();
      await expect.poll(direct.texts, { timeout: 10000 }).toEqual(left);
      await proxy.cut();
      const result = await asked;
      proxy.answer("pass");
      await proxy.start();
      return result;
    },
  };
}

it("learns after a reconnect that the host took a message", async () => {
  const handle = await busyAgent(2000);
  const { queue, texts, loseAnswer } = await watchThroughProxy(handle);
  const result = await loseAnswer(() => queue.enqueue("one"), ["one"]);
  if (result.kind !== "unanswered") throw new Error(result.kind);
  expect(await result.settled).toEqual({ kind: "done" });
  await expect.poll(texts, { timeout: 40000 }).toEqual(["one"]);
}, 60000);

it("returns a message after a reconnect that the host had already given back", async () => {
  const handle = await busyAgent(2000);
  const { queue, texts, direct, loseAnswer } = await watchThroughProxy(handle);
  await direct.queue.enqueue("one");
  await expect.poll(texts, { timeout: 10000 }).toEqual(["one"]);
  const id = queue.getSnapshot().items[0]?.id ?? "";
  const result = await loseAnswer(() => queue.take(id), []);
  if (result.kind !== "unanswered") throw new Error(result.kind);
  expect(await result.settled).toEqual({ kind: "taken", text: "one" });
  await expect.poll(texts, { timeout: 40000 }).toEqual([]);
  expect(direct.texts()).toEqual([]);
}, 60000);
