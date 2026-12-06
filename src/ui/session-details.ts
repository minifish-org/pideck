import type { Commands, Pideck, Selection, SessionUsageItem } from '../shared/api';
import { readableError } from './conversation';

export const maxCompactionInstructions = 2_000;

type CompactionOutcome = Commands['chat:compact'][1];

export type SessionDetailsState = {
  usage?: SessionUsageItem[];
  usageError?: string;
  instructions: string;
  compacting: boolean;
  outcome?: CompactionOutcome;
  compactionError?: string;
};

export function createSessionDetails(api: Pick<Pideck, 'invoke'>, selection: Selection) {
  let state: SessionDetailsState = { instructions: '', compacting: false };
  let active = false;
  let lifecycle = 0;
  let usageRequest = 0;
  const listeners = new Set<() => void>();

  function publish(change: Partial<SessionDetailsState>) {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }

  async function loadUsage() {
    if (!active) return;
    const request = ++usageRequest;
    publish({ usageError: undefined });
    try {
      const usage = await api.invoke('session:usage', selection);
      if (active && request === usageRequest) publish({ usage });
    } catch (error) {
      if (active && request === usageRequest) publish({ usageError: readableError(error) });
    }
  }

  async function compact() {
    if (!active || state.compacting) return;
    const instructions = state.instructions.trim() || undefined;
    if (instructions?.includes('\0')) {
      publish({ compactionError: 'Summary focus cannot contain a null character.', outcome: undefined });
      return;
    }
    const request = lifecycle;
    publish({ compacting: true, outcome: undefined, compactionError: undefined });
    try {
      const outcome = await api.invoke('chat:compact', { ...selection, instructions });
      if (active && request === lifecycle) publish({ outcome });
    } catch (error) {
      if (active && request === lifecycle) publish({ compactionError: readableError(error) });
    } finally {
      publish({ compacting: false });
      if (active) await loadUsage();
    }
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    open() {
      active = true;
      return loadUsage();
    },
    close() {
      active = false;
      lifecycle++;
      usageRequest++;
    },
    loadUsage,
    compact,
    setInstructions(value: string) {
      if (!state.compacting) publish({ instructions: value.slice(0, maxCompactionInstructions) });
    },
  };
}

export type SessionDetailsController = ReturnType<typeof createSessionDetails>;
