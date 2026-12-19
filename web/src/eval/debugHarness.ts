import type { GameState, GridPos, PourResult, ShuffleResult, UndoResult } from '../engine/types';

export interface BottleLayoutEntry {
  index: number;
  pos: GridPos;
  screenBounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export interface BottlesDebugHarness {
  getState: () => GameState | null;
  getBottlesLayout: () => BottleLayoutEntry[];
  loadLevel: (id: string) => Promise<void>;
  setInstantMode: (enabled: boolean) => void;
  applyMove: (from: number, to: number) => Promise<PourResult>;
  shuffle: (bottle: number) => ShuffleResult;
  addExtraBottle: () => GameState;
  hasActiveAnimations: () => boolean;
  undo: () => UndoResult | null;
  restart: () => GameState | null;
}

export interface DebugHarnessAdapter {
  getState?: () => GameState | null;
  getBottlesLayout?: () => BottleLayoutEntry[];
  loadLevel?: (id: string) => Promise<void> | void;
  setInstantMode?: (enabled: boolean) => void;
  applyMove?: (from: number, to: number) => Promise<PourResult>;
  shuffle?: (bottle: number) => ShuffleResult;
  addExtraBottle?: () => GameState;
  hasActiveAnimations?: () => boolean;
  undo?: () => UndoResult | null;
  restart?: () => GameState | null;
  levelError?: { levelId: string; message: string } | null;
}

export type DebugHarnessScope = 'app' | 'play' | 'all';

declare global {
  interface Window {
    __bottles?: BottlesDebugHarness;
  }
}

interface PendingLoadWaiter {
  levelId: string;
  resolve: () => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const APP_KEYS = ['loadLevel'] as const;
const PLAY_KEYS = [
  'getState',
  'getBottlesLayout',
  'setInstantMode',
  'applyMove',
  'shuffle',
  'addExtraBottle',
  'hasActiveAnimations',
  'undo',
  'restart',
  'levelError',
] as const;

let currentAdapter: DebugHarnessAdapter = {};
let instantModeEnabled = false;
let pendingWaiters: PendingLoadWaiter[] = [];
let nextToken = 1;
const tokenMap = new Map<number, (keyof DebugHarnessAdapter)[]>();

function settleWaiters(): void {
  if (pendingWaiters.length === 0) return;

  const currentState = currentAdapter.getState?.() ?? null;
  const currentErr = currentAdapter.levelError ?? null;
  const remaining: PendingLoadWaiter[] = [];

  for (const waiter of pendingWaiters) {
    if (currentErr && currentErr.levelId === waiter.levelId) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(currentErr.message));
      continue;
    }
    if (currentState && currentState.levelId === waiter.levelId) {
      clearTimeout(waiter.timer);
      waiter.resolve();
      continue;
    }
    remaining.push(waiter);
  }

  pendingWaiters = remaining;
}

function rejectAllWaiters(reason: string): void {
  for (const waiter of pendingWaiters) {
    clearTimeout(waiter.timer);
    waiter.reject(new Error(reason));
  }
  pendingWaiters = [];
}

function createHarness(): BottlesDebugHarness {
  return {
    getState: () => currentAdapter.getState?.() ?? null,

    getBottlesLayout: () => currentAdapter.getBottlesLayout?.() ?? [],

    loadLevel: async (id: string) => {
      const loader = currentAdapter.loadLevel;
      if (!loader) {
        throw new Error('Debug harness loadLevel adapter is not registered');
      }

      const existing = currentAdapter.getState?.() ?? null;
      if (existing && existing.levelId === id) {
        if (existing.moves > 0 || existing.extraBottlesAdded > 0) {
          currentAdapter.restart?.();
        }
        return;
      }

      const waitPromise = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingWaiters = pendingWaiters.filter((w) => w !== waiter);
          reject(new Error(`Timed out waiting for level "${id}" to load`));
        }, 15000);

        const waiter: PendingLoadWaiter = {
          levelId: id,
          resolve,
          reject,
          timer,
        };
        pendingWaiters.push(waiter);
      });

      try {
        await loader(id);
      } catch (err) {
        pendingWaiters = pendingWaiters.filter((w) => {
          if (w.levelId === id) {
            clearTimeout(w.timer);
            return false;
          }
          return true;
        });
        throw err;
      }

      settleWaiters();
      return waitPromise;
    },

    setInstantMode: (enabled: boolean) => {
      instantModeEnabled = Boolean(enabled);
      currentAdapter.setInstantMode?.(instantModeEnabled);
    },

    applyMove: async (from: number, to: number) => {
      if (!currentAdapter.applyMove) {
        throw new Error('No active board is loaded in debug harness');
      }
      return currentAdapter.applyMove(from, to);
    },

    shuffle: (bottle: number) => {
      if (!currentAdapter.shuffle) {
        throw new Error('No active board is loaded in debug harness');
      }
      return currentAdapter.shuffle(bottle);
    },

    addExtraBottle: () => {
      if (!currentAdapter.addExtraBottle) {
        throw new Error('No active board is loaded in debug harness');
      }
      return currentAdapter.addExtraBottle();
    },

    hasActiveAnimations: () => currentAdapter.hasActiveAnimations?.() ?? false,

    undo: () => currentAdapter.undo?.() ?? null,

    restart: () => currentAdapter.restart?.() ?? null,
  };
}

function attachWindowHarness(): void {
  if (typeof window !== 'undefined') {
    window.__bottles = createHarness();
  }
}

export function getDebugInstantMode(): boolean {
  return instantModeEnabled;
}

/**
 * Registers partial or full debug harness handlers (callable separately from App.tsx and PlayScreen.tsx).
 * Returns an unregister callback that cleans up only the keys provided in this registration call.
 */
export function registerDebugHarness(adapter: DebugHarnessAdapter): () => void {
  const token = nextToken++;
  const keys = (Object.keys(adapter) as Array<keyof DebugHarnessAdapter>).filter(
    (k) => adapter[k] !== undefined,
  );

  for (const key of keys) {
    (currentAdapter as Record<string, unknown>)[key] = adapter[key];
  }
  tokenMap.set(token, keys);

  attachWindowHarness();

  if (adapter.setInstantMode) {
    adapter.setInstantMode(instantModeEnabled);
  }

  settleWaiters();

  return () => {
    const ownedKeys = tokenMap.get(token);
    if (!ownedKeys) return;
    tokenMap.delete(token);

    for (const key of ownedKeys) {
      if (currentAdapter[key] === adapter[key]) {
        delete currentAdapter[key];
      }
    }

    if (Object.keys(currentAdapter).length === 0) {
      rejectAllWaiters('Debug harness unregistered');
      if (typeof window !== 'undefined' && window.__bottles) {
        delete window.__bottles;
      }
    }
  };
}

/**
 * Unregisters debug harness handlers by scope:
 * - 'play' (default): clears board-level handlers while preserving app-level navigation (`loadLevel`)
 * - 'app': clears app-level navigation (`loadLevel`)
 * - 'all': clears everything and removes `window.__bottles`
 */
export function unregisterDebugHarness(scope: DebugHarnessScope = 'play'): void {
  if (scope === 'all') {
    currentAdapter = {};
    tokenMap.clear();
    rejectAllWaiters('Debug harness unregistered');
    if (typeof window !== 'undefined' && window.__bottles) {
      delete window.__bottles;
    }
    return;
  }

  const keysToClear = scope === 'app' ? APP_KEYS : PLAY_KEYS;
  for (const key of keysToClear) {
    delete currentAdapter[key];
  }

  if (Object.keys(currentAdapter).length === 0) {
    tokenMap.clear();
    rejectAllWaiters('Debug harness unregistered');
    if (typeof window !== 'undefined' && window.__bottles) {
      delete window.__bottles;
    }
  }
}
