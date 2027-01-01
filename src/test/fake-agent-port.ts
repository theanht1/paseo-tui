import type { PaseoAgent, PaseoAgentTimelineEvent } from "@getpaseo/client";
import type { AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import type { MessageExtras, TimelineCursor } from "../connection/ports.js";
import type { AgentPort, TimelinePage } from "../state/ports.js";
import { agent, page } from "./fixtures.js";

export function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
/** A hand-driven AgentPort: tests set its pages and push its events. */
export class FakeAgent implements AgentPort {
  handler: ((event: PaseoAgentTimelineEvent) => void) | null = null;
  ready: Promise<void> = Promise.resolve();
  tail: TimelinePage = page([1, 2]);
  tailResult: Promise<TimelinePage> | null = null;
  afterPages: (TimelinePage | Promise<TimelinePage>)[] = [];
  afterCalls: TimelineCursor[] = [];
  tailCalls: number[] = [];
  current: PaseoAgent | null = agent("a");
  sent: string[] = [];
  /** What each sent prompt carried besides its text. */
  sentExtras: (MessageExtras | undefined)[] = [];
  sendError: Error | null = null;
  responded: string[] = [];
  responseResult: Promise<void> = Promise.resolve();
  modeError: Error | null = null;
  notice: string | null = null;
  modes: string[] = [];
  models: string[] = [];
  names: string[] = [];
  archives = 0;
  async setMode(id: string) {
    this.modes.push(id);
    if (this.modeError) throw this.modeError;
    return this.notice;
  }
  async setModel(id: string) {
    this.models.push(id);
  }
  features: [string, boolean][] = [];
  featureError: Error | null = null;
  async setFeature(id: string, value: boolean) {
    this.features.push([id, value]);
    if (this.featureError) throw this.featureError;
  }
  async rename(name: string) {
    this.names.push(name);
  }
  async archive() {
    this.archives++;
  }
  cancels = 0;
  released = 0;
  subscribe(handler: (event: PaseoAgentTimelineEvent) => void) {
    this.handler = handler;
    return Object.assign(
      () => {
        this.released++;
        this.handler = null;
      },
      { ready: this.ready },
    );
  }
  async fetchTail(limit: number) {
    this.tailCalls.push(limit);
    return this.tailResult ?? this.tail;
  }
  async fetchAfter(cursor: TimelineCursor) {
    this.afterCalls.push(cursor);
    const next = this.afterPages.shift();
    if (!next) throw new Error("No catch-up page");
    return next;
  }
  async send(text: string, extras?: MessageExtras) {
    if (this.sendError) throw this.sendError;
    this.sent.push(text);
    this.sentExtras.push(extras);
  }
  steered: string[] = [];
  async steer(text: string) {
    if (this.sendError) throw this.sendError;
    this.steered.push(text);
  }
  interrupted: string[] = [];
  async interrupt(text: string) {
    this.interrupted.push(text);
  }
  async respondToPermission(id: string, _response: AgentPermissionResponse) {
    await this.responseResult;
    this.responded.push(id);
  }
  cancelResult: Promise<void> = Promise.resolve();
  async cancel() {
    this.cancels++;
    await this.cancelResult;
  }
  snapshot() {
    return this.current;
  }
  push(event: PaseoAgentTimelineEvent) {
    this.handler?.(event);
  }
  timeline(seq: number, epoch = "epoch") {
    this.push({
      agentId: "a",
      epoch,
      seq,
      timestamp: "2026-11-03T00:00:00Z",
      event: {
        type: "timeline",
        provider: "codex",
        item: { type: "assistant_message", text: String(seq) },
      },
    });
  }
}
export async function settle() {
  await new Promise<void>((resolve) => setImmediate(resolve));
}
