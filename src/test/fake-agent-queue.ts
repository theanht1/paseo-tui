import type {
  PaseoAgentQueueItem,
  PaseoAgentQueuePromoteResult,
  PaseoAgentQueueState,
  PaseoAgentQueueWithdrawResult,
} from "@getpaseo/client";
import type { AgentQueuePort, MessageExtras } from "../connection/ports.js";

/** A user's waiting message whose text is its id. */
export function queueItem(
  id: string,
  overrides: Partial<PaseoAgentQueueItem> = {},
): PaseoAgentQueueItem {
  return {
    id,
    seq: 1,
    enqueuedAt: "2026-11-01T00:00:00Z",
    text: id,
    sender: { kind: "user" },
    held: false,
    state: "queued",
    ...overrides,
  };
}
/** A hand-driven AgentQueuePort: requests are only recorded, so tests push the next state. */
export class FakeAgentQueuePort implements AgentQueuePort {
  enqueued: [agentId: string, text: string][] = [];
  /** What each enqueued message carried besides its text. */
  enqueuedExtras: MessageExtras[] = [];
  /** What a withdrawn message carried. */
  withdrawnAttachments: PaseoAgentQueueItem["attachments"];
  /** The id of each `enqueued` message. */
  enqueuedIds: string[] = [];
  /** Where `find` sees any message. */
  found: "queued" | "sent" | "missing" = "missing";
  withdrawn: [agentId: string, id: string][] = [];
  promoted: [agentId: string, id: string, behavior: "steer" | "interrupt"][] =
    [];
  /** Requests reject with it. */
  error: Error | null = null;
  /** Requests wait for it. */
  gate: Promise<void> | null = null;
  /** Withdrawing and promoting miss for this reason. */
  miss: "not_found" | "already_dispatching" | null = null;
  /** `observe` throws it, as a disconnected host does. */
  observeError: Error | null = null;
  private observers = new Map<
    string,
    Parameters<AgentQueuePort["observe"]>[1]
  >();
  get observing(): readonly string[] {
    return [...this.observers.keys()];
  }
  observe(agentId: string, observer: Parameters<AgentQueuePort["observe"]>[1]) {
    if (this.observeError) throw this.observeError;
    this.observers.set(agentId, observer);
    return () => {
      this.observers.delete(agentId);
    };
  }
  push(agentId: string, state: PaseoAgentQueueState) {
    this.observers.get(agentId)?.update(state);
  }
  failReading(agentId: string, error: unknown) {
    this.observers.get(agentId)?.error(error);
  }
  async enqueue(agentId: string, text: string, extras: MessageExtras) {
    this.enqueued.push([agentId, text]);
    this.enqueuedExtras.push(extras);
    this.enqueuedIds.push(extras.messageId);
    await this.answer();
  }
  async find() {
    await this.answer();
    return this.found;
  }
  async withdraw(
    agentId: string,
    id: string,
  ): Promise<PaseoAgentQueueWithdrawResult> {
    this.withdrawn.push([agentId, id]);
    await this.answer();
    return this.miss
      ? { withdrawn: false, reason: this.miss }
      : {
          withdrawn: true,
          item: queueItem(
            id,
            this.withdrawnAttachments && {
              attachments: this.withdrawnAttachments,
            },
          ),
        };
  }
  async promote(
    agentId: string,
    id: string,
    behavior: "steer" | "interrupt",
  ): Promise<PaseoAgentQueuePromoteResult> {
    this.promoted.push([agentId, id, behavior]);
    await this.answer();
    return this.miss
      ? { promoted: false, reason: this.miss }
      : { promoted: true };
  }
  private async answer() {
    await this.gate;
    if (this.error) throw this.error;
  }
}
