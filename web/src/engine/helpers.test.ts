import { describe, expect, it } from 'vitest';
import { hasUsableHelper, isBottleShuffleEligible } from './helpers';
import type { BottleState, GameState } from './types';

function makeBottle(
  index: number,
  colors: Array<number | null>,
  overrides: Partial<BottleState> = {},
): BottleState {
  return {
    index,
    pos: { x: index * 2, y: 0, z: 0 },
    capacity: colors.length,
    isExtra: false,
    isLongBottle: false,
    completed: false,
    hidesContents: false,
    cells: colors.map((color) =>
      color === null ? null : { color, hidden: false, kind: 1 },
    ),
    cellOverlays: [],
    obstacles: [],
    overlay: null,
    ...overrides,
  };
}

function makeState(
  bottles: BottleState[],
  overrides: Partial<GameState> = {},
): GameState {
  return {
    levelId: 'test_level',
    moves: 0,
    canUndo: false,
    undoRemaining: 1,
    shuffleRemaining: 3,
    addBottleRemaining: 1,
    won: false,
    stuck: false,
    extraBottlesAdded: 0,
    hasLongBottles: false,
    bottles,
    ...overrides,
  };
}

describe('isBottleShuffleEligible', () => {
  it('accepts non-completed, unblocked bottles with >= 2 distinct colors', () => {
    expect(isBottleShuffleEligible(makeBottle(0, [1, 2, null, null]))).toBe(true);
    expect(
      isBottleShuffleEligible(
        makeBottle(0, [1, 2, 1, 2], {
          cells: [
            { color: 1, hidden: true, kind: 2 },
            { color: 2, hidden: false, kind: 1 },
            null,
            null,
          ],
        }),
      ),
    ).toBe(true);
  });

  it('rejects empty, single-cell, monochromatic, completed, and obstacle-blocked bottles', () => {
    expect(isBottleShuffleEligible(makeBottle(0, [null, null, null, null]))).toBe(false);
    expect(isBottleShuffleEligible(makeBottle(0, [1, null, null, null]))).toBe(false);
    expect(isBottleShuffleEligible(makeBottle(0, [1, 1, 1, null]))).toBe(false);
    expect(
      isBottleShuffleEligible(makeBottle(0, [1, 2, null, null], { completed: true })),
    ).toBe(false);
    expect(
      isBottleShuffleEligible(
        makeBottle(0, [1, 2, null, null], {
          obstacles: [{ type: 4, kind: 'Curtain', color: 0, state: {} }],
        }),
      ),
    ).toBe(false);
    expect(
      isBottleShuffleEligible(
        makeBottle(0, [1, 2, null, null], {
          obstacles: [{ type: 6, kind: 'Clay', color: -1, state: {} }],
        }),
      ),
    ).toBe(false);
    expect(
      isBottleShuffleEligible(
        makeBottle(0, [1, 2, null, null], {
          obstacles: [{ type: 7, kind: 'Plaster', color: 0, state: {} }],
        }),
      ),
    ).toBe(false);
  });
});

describe('hasUsableHelper', () => {
  it('returns false when won or when all helpers are exhausted/unusable', () => {
    const stuckMonoState = makeState(
      [makeBottle(0, [1, 1, null, null]), makeBottle(1, [2, 2, null, null])],
      {
        stuck: true,
        canUndo: false,
        undoRemaining: 0,
        shuffleRemaining: 3,
        addBottleRemaining: 0,
      },
    );
    expect(hasUsableHelper(stuckMonoState)).toBe(false);

    const wonState = makeState([makeBottle(0, [1, 2, null, null])], { won: true });
    expect(hasUsableHelper(wonState)).toBe(false);
  });

  it('returns true if undo is available and undoRemaining > 0', () => {
    const state = makeState([makeBottle(0, [1, 1, null, null])], {
      canUndo: true,
      undoRemaining: 1,
      shuffleRemaining: 0,
      addBottleRemaining: 0,
    });
    expect(hasUsableHelper(state)).toBe(true);

    // Not usable when canUndo is false (e.g. after shuffle/extra) even if undoRemaining > 0
    expect(hasUsableHelper({ ...state, canUndo: false })).toBe(false);
  });

  it('returns true if addBottleRemaining > 0', () => {
    const state = makeState([makeBottle(0, [1, 1, null, null])], {
      canUndo: false,
      undoRemaining: 0,
      shuffleRemaining: 0,
      addBottleRemaining: 1,
    });
    expect(hasUsableHelper(state)).toBe(true);
  });

  it('returns true if shuffleRemaining > 0 and at least one bottle is shuffle-eligible', () => {
    const state = makeState(
      [makeBottle(0, [1, 1, null, null]), makeBottle(1, [1, 2, null, null])],
      {
        canUndo: false,
        undoRemaining: 0,
        shuffleRemaining: 1,
        addBottleRemaining: 0,
      },
    );
    expect(hasUsableHelper(state)).toBe(true);

    expect(hasUsableHelper({ ...state, shuffleRemaining: 0 })).toBe(false);
  });
});
