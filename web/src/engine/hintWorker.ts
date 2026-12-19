import type { CanonicalLevel, EngineAction, Move } from './types';
import { ensureEngineReady, hintAfterActions } from './wasmEngine';

interface HintWorkerRequest {
  id: number;
  levelJson: string;
  actionsJson: string;
  budget: number;
}

interface HintWorkerResponse {
  id: number;
  move: Move | null;
  error?: string;
}

// Worker execution context
const isWorkerContext =
  typeof self !== 'undefined' &&
  typeof window === 'undefined' &&
  typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function';

if (isWorkerContext) {
  self.addEventListener('message', async (event: MessageEvent<HintWorkerRequest>) => {
    const { id, levelJson, actionsJson, budget } = event.data;
    try {
      await ensureEngineReady();
      const actions = JSON.parse(actionsJson) as EngineAction[];
      const move = await hintAfterActions(levelJson, actions, budget);
      const reply: HintWorkerResponse = { id, move };
      self.postMessage(reply);
    } catch (err) {
      const reply: HintWorkerResponse = {
        id,
        move: null,
        error: err instanceof Error ? err.message : String(err),
      };
      self.postMessage(reply);
    }
  });
}

let workerInstance: Worker | null = null;
let nextRequestId = 1;
const pendingRequests = new Map<
  number,
  {
    resolve: (move: Move | null) => void;
    reject: (err: Error) => void;
  }
>();

function getOrCreateWorker(): Worker | null {
  if (typeof Worker === 'undefined') {
    return null;
  }
  if (!workerInstance) {
    workerInstance = new Worker(new URL('./hintWorker.ts', import.meta.url), {
      type: 'module',
    });
    workerInstance.addEventListener('message', (event: MessageEvent<HintWorkerResponse>) => {
      const { id, move, error } = event.data;
      const pending = pendingRequests.get(id);
      if (!pending) {
        return;
      }
      pendingRequests.delete(id);
      if (error) {
        pending.reject(new Error(error));
      } else {
        pending.resolve(move);
      }
    });
    workerInstance.addEventListener('error', (event) => {
      const err = new Error(event.message || 'Hint worker error');
      for (const [, pending] of pendingRequests) {
        pending.reject(err);
      }
      pendingRequests.clear();
      workerInstance?.terminate();
      workerInstance = null;
    });
  }
  return workerInstance;
}

/**
 * Computes a hint off the main thread via Web Worker (`hint_after_actions`).
 * Falls back to main-thread async `hintAfterActions` if `Worker` is unavailable.
 */
export async function requestHintInWorker(
  level: CanonicalLevel | string,
  actions: EngineAction[],
  budget = 20000,
): Promise<Move | null> {
  const levelJson = typeof level === 'string' ? level : JSON.stringify(level);
  const worker = getOrCreateWorker();
  if (!worker) {
    return hintAfterActions(levelJson, actions, budget);
  }

  const id = nextRequestId++;
  const actionsJson = JSON.stringify(actions);

  return new Promise<Move | null>((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject });
    const req: HintWorkerRequest = { id, levelJson, actionsJson, budget };
    worker.postMessage(req);
  });
}

export function disposeHintWorker(): void {
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
  pendingRequests.clear();
}
