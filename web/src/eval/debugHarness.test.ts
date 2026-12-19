import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameState, PourResult, ShuffleResult, UndoResult } from '../engine/types';
import {
  getDebugInstantMode,
  registerDebugHarness,
  unregisterDebugHarness,
} from './debugHarness';

function makeState(levelId: string, moves = 0): GameState {
  return {
    levelId,
    moves,
    canUndo: moves > 0,
    undoRemaining: 1,
    shuffleRemaining: 3,
    addBottleRemaining: 1,
    won: false,
    stuck: false,
    extraBottlesAdded: 0,
    hasLongBottles: false,
    bottles: [
      {
        index: 0,
        pos: { x: 0, y: 0, z: 0 },
        capacity: 4,
        isExtra: false,
        isLongBottle: false,
        completed: false,
        hidesContents: false,
        cells: [null, null, null, null],
        cellOverlays: [],
        obstacles: [],
        overlay: null,
      },
    ],
  };
}

describe('debugHarness', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  beforeEach(() => {
    (globalThis as unknown as { window?: Record<string, unknown> }).window = {};
  });

  afterEach(() => {
    unregisterDebugHarness('all');
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  });

  it('merges app and play registrations and preserves loadLevel across play unmount', async () => {
    let activeLevel = '';
    const appCleanup = registerDebugHarness({
      loadLevel: (id) => {
        activeLevel = id;
      },
    });

    expect(window.__bottles).toBeDefined();
    expect(window.__bottles?.getState()).toBeNull();
    expect(window.__bottles?.getBottlesLayout()).toEqual([]);

    const pourResult: PourResult = {
      ok: true,
      amount: 1,
      events: [],
      state: makeState('lvl_1', 1),
    };
    const undoResult: UndoResult = {
      ok: true,
      state: makeState('lvl_1', 0),
    };
    const shuffleResult: ShuffleResult = {
      ok: true,
      events: [{ type: 'Shuffled', bottle: 0, color: 1, amount: 1 }],
      state: { ...makeState('lvl_1', 1), canUndo: false, shuffleRemaining: 2 },
    };
    const extraState: GameState = {
      ...makeState('lvl_1', 1),
      canUndo: false,
      extraBottlesAdded: 1,
      addBottleRemaining: 0,
    };

    const setInstantSpy = vi.fn();
    const restartSpy = vi.fn(() => makeState('lvl_1', 0));

    window.__bottles?.setInstantMode(true);
    expect(getDebugInstantMode()).toBe(true);

    const playCleanup = registerDebugHarness({
      getState: () => makeState(activeLevel || 'lvl_1'),
      getBottlesLayout: () => [
        {
          index: 0,
          pos: { x: 0, y: 0, z: 0 },
          screenBounds: { x: 10, y: 20, width: 50, height: 140 },
        },
      ],
      setInstantMode: setInstantSpy,
      applyMove: async () => pourResult,
      shuffle: () => shuffleResult,
      addExtraBottle: () => extraState,
      hasActiveAnimations: () => true,
      undo: () => undoResult,
      restart: restartSpy,
    });

    // instantMode set before board mounted is applied immediately upon registration
    expect(setInstantSpy).toHaveBeenCalledWith(true);
    expect(window.__bottles?.getBottlesLayout()).toHaveLength(1);
    expect(await window.__bottles?.applyMove(0, 1)).toEqual(pourResult);
    expect(window.__bottles?.shuffle(0)).toEqual(shuffleResult);
    expect(window.__bottles?.addExtraBottle()).toEqual(extraState);
    expect(window.__bottles?.hasActiveAnimations()).toBe(true);
    expect(window.__bottles?.undo()).toEqual(undoResult);
    expect(window.__bottles?.restart()).toEqual(makeState('lvl_1', 0));
    expect(restartSpy).toHaveBeenCalledTimes(1);

    // Unregistering play keeps app loadLevel alive
    playCleanup();
    expect(window.__bottles?.getState()).toBeNull();
    expect(window.__bottles?.hasActiveAnimations()).toBe(false);

    const loadPromise = window.__bottles!.loadLevel('lvl_2');
    expect(activeLevel).toBe('lvl_2');
    registerDebugHarness({
      getState: () => makeState('lvl_2'),
      getBottlesLayout: () => [],
    });
    await expect(loadPromise).resolves.toBeUndefined();

    unregisterDebugHarness('play');
    expect(window.__bottles).toBeDefined();

    appCleanup();
    expect(window.__bottles).toBeUndefined();
  });

  it('rejects loadLevel when PlayScreen reports a levelError', async () => {
    registerDebugHarness({
      loadLevel: () => {
        // Trigger async error registration
        queueMicrotask(() => {
          registerDebugHarness({
            levelError: { levelId: 'bad_lvl', message: 'Level not in scope' },
          });
        });
      },
    });

    await expect(window.__bottles!.loadLevel('bad_lvl')).rejects.toThrow(
      'Level not in scope',
    );
  });
});
