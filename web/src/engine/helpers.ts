import type { BottleState, GameState } from './types';

export function isBottleShuffleEligible(bottle: BottleState): boolean {
  if (bottle.completed || bottle.obstacles.length > 0) {
    return false;
  }

  let firstColor: number | null = null;
  let filledCount = 0;
  let hasMultipleColors = false;

  for (const cell of bottle.cells) {
    if (cell === null) {
      continue;
    }
    filledCount += 1;
    if (firstColor === null) {
      firstColor = cell.color;
    } else if (cell.color !== firstColor) {
      hasMultipleColors = true;
    }
  }

  return filledCount > 1 && hasMultipleColors;
}

export function hasUsableHelper(state: GameState): boolean {
  if (state.won) {
    return false;
  }
  if (state.canUndo && state.undoRemaining > 0) {
    return true;
  }
  if (state.addBottleRemaining > 0) {
    return true;
  }
  if (state.shuffleRemaining > 0 && state.bottles.some(isBottleShuffleEligible)) {
    return true;
  }
  return false;
}
