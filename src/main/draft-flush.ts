import { randomUUID } from "node:crypto";
import type { Commands, HostEvent } from "../shared/api";

type Request = Extract<HostEvent, { type: "desktop:flush-drafts" }>;
type Reply = Commands["desktop:drafts-flushed"][0];

export class DraftFlush {
  private pending?: {
    owner: number;
    requestId: string;
    wait: Promise<void>;
    finish(error?: Error): void;
  };

  waitingFor(owner: number) { return this.pending?.owner === owner; }

  start(owner: number, notify: (event: Request) => void): Promise<void> {
    if (this.pending?.owner === owner) return this.pending.wait;
    this.pending?.finish();
    const requestId = randomUUID();
    const { promise: wait, resolve, reject } = Promise.withResolvers<void>();
    const timer = setTimeout(() => finish(new Error("The desktop did not finish saving drafts. Try again.")), 2_000);
    const finish = (error?: Error) => {
      clearTimeout(timer);
      this.pending = undefined;
      if (error) reject(error);
      else resolve();
    };
    this.pending = { owner, requestId, wait, finish };
    try { notify({ type: "desktop:flush-drafts", requestId }); }
    catch { finish(new Error("The desktop could not be asked to save drafts. Try again.")); }
    return wait;
  }

  acknowledge(owner: number, { requestId, saved }: Reply) {
    if (this.pending?.owner !== owner || this.pending.requestId !== requestId) return;
    this.pending.finish(saved ? undefined : new Error("The desktop could not save its draft changes. Try again."));
  }

  cancel(owner: number) {
    if (this.pending?.owner === owner) this.pending.finish();
  }
}
