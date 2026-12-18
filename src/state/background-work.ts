import type {
  AgentBackgroundWorkItem,
  BackgroundWorkPort,
} from "../connection/ports.js";
import { createEmitter } from "./emitter.js";

export interface StopEntry {
  status: "pending" | "error";
  item: AgentBackgroundWorkItem;
}
export type AgentBackgroundWorkState =
  | {
      status: "loading" | "stale" | "error";
      items: readonly AgentBackgroundWorkItem[] | null;
      stops: Readonly<Record<string, StopEntry>>;
    }
  | {
      status: "ready";
      items: readonly AgentBackgroundWorkItem[];
      stops: Readonly<Record<string, StopEntry>>;
    };

/** Per-host store of agents' running background work, kept live via `agent.background_work.update`. */
export function createBackgroundWorkStore(port: BackgroundWorkPort) {
  const emitter = createEmitter();
  const states = new Map<string, AgentBackgroundWorkState>();
  const generations = new Map<string, number>();
  let connectionEpoch = 0;
  let observerFailed = false;
  let release: (() => Promise<void>) | null = null;
  let snapshot: ReadonlyMap<string, AgentBackgroundWorkState> = new Map();

  function publish() {
    snapshot = new Map(states);
    emitter.notify();
  }
  function bump(agentId: string): number {
    const next = (generations.get(agentId) ?? 0) + 1;
    generations.set(agentId, next);
    return next;
  }
  function setEntry(agentId: string, state: AgentBackgroundWorkState) {
    states.set(agentId, state);
    publish();
  }
  async function listAgent(agentId: string) {
    const gen = bump(agentId);
    const current = states.get(agentId);
    const items = current?.items ?? null;
    const stops = current?.stops ?? {};
    setEntry(agentId, {
      status: items === null ? "loading" : "stale",
      items,
      stops,
    });
    try {
      const listed = await port.list(agentId);
      if (generations.get(agentId) !== gen) return;
      const latest = states.get(agentId);
      setEntry(agentId, {
        status: "ready",
        items: listed,
        stops: latest?.stops ?? {},
      });
    } catch {
      if (generations.get(agentId) !== gen) return;
      const latest = states.get(agentId);
      setEntry(agentId, {
        status: "error",
        items: latest?.items ?? null,
        stops: latest?.stops ?? {},
      });
    }
  }
  function subscribeObserver() {
    observerFailed = false;
    release = port.observe({
      snapshot() {
        for (const agentId of states.keys()) void listAgent(agentId);
      },
      update(agentId, items) {
        bump(agentId);
        const latest = states.get(agentId);
        setEntry(agentId, {
          status: "ready",
          items,
          stops: latest?.stops ?? {},
        });
      },
      error() {
        observerFailed = true;
        for (const [agentId, current] of states) {
          bump(agentId);
          states.set(agentId, {
            status: "error",
            items: current.items,
            stops: current.stops,
          });
        }
        publish();
      },
    });
  }
  subscribeObserver();

  return {
    getSnapshot: () => snapshot,
    subscribe: emitter.subscribe,
    track(agentId: string) {
      if (states.has(agentId)) return;
      void listAgent(agentId);
    },
    disconnect() {
      connectionEpoch++;
      let changed = false;
      for (const [agentId, current] of states) {
        bump(agentId);
        const stops = Object.fromEntries(
          Object.entries(current.stops).map(([token, entry]) => [
            token,
            { ...entry, status: "error" as const },
          ]),
        );
        states.set(agentId, {
          status: current.items === null ? "loading" : "stale",
          items: current.items,
          stops,
        });
        changed = true;
      }
      if (changed) publish();
    },
    async stopItem(agentId: string, item: AgentBackgroundWorkItem) {
      const token = item.stopToken;
      if (!port.canStop || !token) return;
      const current = states.get(agentId);
      if (!current) return;
      if (current.stops[token]?.status === "pending") return;
      if (!current.items?.some((entry) => entry.stopToken === token)) return;
      const epoch = connectionEpoch;
      setEntry(agentId, {
        ...current,
        stops: { ...current.stops, [token]: { status: "pending", item } },
      });
      try {
        await port.stop(agentId, item);
        if (epoch !== connectionEpoch) return;
        const latest = states.get(agentId);
        if (!latest) return;
        const stops = { ...latest.stops };
        delete stops[token];
        setEntry(agentId, { ...latest, stops });
      } catch {
        if (epoch !== connectionEpoch) return;
        const latest = states.get(agentId);
        if (!latest) return;
        setEntry(agentId, {
          ...latest,
          stops: { ...latest.stops, [token]: { status: "error", item } },
        });
      }
    },
    dismissStop(agentId: string, stopToken: string) {
      const current = states.get(agentId);
      if (!current || !(stopToken in current.stops)) return;
      const stops = { ...current.stops };
      delete stops[stopToken];
      setEntry(agentId, { ...current, stops });
    },
    retry(agentId: string) {
      if (observerFailed) {
        const prev = release;
        release = null;
        void prev?.().catch(() => {});
        for (const [id, current] of states) {
          states.set(id, {
            status: current.items === null ? "loading" : "stale",
            items: current.items,
            stops: current.stops,
          });
        }
        publish();
        subscribeObserver();
        return;
      }
      void listAgent(agentId);
    },
    async close() {
      const prev = release;
      release = null;
      await prev?.().catch(() => {});
    },
  };
}
export type BackgroundWorkStore = ReturnType<typeof createBackgroundWorkStore>;
