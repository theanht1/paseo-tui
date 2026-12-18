import { createEmitter } from "../../state/emitter.js";
import type { HostScheduleEntry } from "./heartbeats.js";
import type { ScheduleHosts } from "./schedule-deps.js";

export interface HeartbeatsSnapshot {
  items: readonly HostScheduleEntry[];
  pending: ReadonlySet<string>;
}
const EMPTY: HeartbeatsSnapshot = { items: [], pending: new Set() };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Cached host schedules for the composer Heartbeats pill, with optimistic pause/resume. */
export function createHeartbeatsStore(
  schedules: ScheduleHosts,
  notify: (text: string) => void = () => {},
) {
  const emitter = createEmitter();
  let snapshot: HeartbeatsSnapshot = EMPTY;
  let generation = 0;

  function publish(next: HeartbeatsSnapshot) {
    snapshot = next;
    emitter.notify();
  }
  function setPending(key: string, active: boolean) {
    const pending = new Set(snapshot.pending);
    if (active) pending.add(key);
    else pending.delete(key);
    publish({ ...snapshot, pending });
  }
  async function refresh() {
    const gen = ++generation;
    const hosts = schedules.hosts();
    const collected: HostScheduleEntry[] = [];
    await Promise.all(
      hosts.map(async (host) => {
        if (host.unavailable()) return;
        try {
          const list = await host.port.list();
          for (const schedule of list)
            collected.push({ hostId: host.id, schedule });
        } catch {
          // Offline or transient failure: keep other hosts' schedules visible.
        }
      }),
    );
    if (gen !== generation) return;
    publish({ ...snapshot, items: collected });
  }
  function findHost(hostId: string) {
    return schedules.hosts().find((host) => host.id === hostId) ?? null;
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: emitter.subscribe,
    refresh,
    async togglePause(hostId: string, id: string, currentlyPaused: boolean) {
      const host = findHost(hostId);
      if (!host) return;
      const key = `${hostId}:${id}`;
      if (snapshot.pending.has(key)) return;
      const previous = snapshot.items;
      const nextStatus = currentlyPaused ? "active" : "paused";
      const pausedAt = currentlyPaused ? null : new Date().toISOString();
      const pending = new Set(snapshot.pending).add(key);
      publish({
        items: previous.map((entry) =>
          entry.hostId === hostId && entry.schedule.id === id
            ? {
                ...entry,
                schedule: { ...entry.schedule, status: nextStatus, pausedAt },
              }
            : entry,
        ),
        pending,
      });
      try {
        if (currentlyPaused) await host.port.resume(id);
        else await host.port.pause(id);
      } catch (error) {
        publish({ ...snapshot, items: previous });
        notify(`! ${errorMessage(error)}`);
      } finally {
        setPending(key, false);
        await refresh();
      }
    },
    async runOnce(hostId: string, id: string) {
      const host = findHost(hostId);
      if (!host) return;
      const key = `${hostId}:${id}`;
      if (snapshot.pending.has(key)) return;
      setPending(key, true);
      try {
        await host.port.runOnce(id);
      } catch (error) {
        notify(`! ${errorMessage(error)}`);
      } finally {
        setPending(key, false);
        await refresh();
      }
    },
  };
}
export type HeartbeatsStore = ReturnType<typeof createHeartbeatsStore>;
