import initWasm, {
  add_extra_bottle,
  free_game,
  hint as wasmHint,
  hint_after_actions,
  legal_moves,
  new_game,
  replay_game,
  restart as wasmRestart,
  shuffle as wasmShuffle,
  solve as wasmSolve,
  state as wasmState,
  try_pour,
  undo as wasmUndo,
  validate as wasmValidate,
} from '../wasm-pkg/sort_engine';
import type {
  CanonicalLevel,
  EngineAction,
  GameState,
  Issue,
  Move,
  PourResult,
  ShuffleResult,
  SolveReport,
  UndoResult,
} from './types';

export interface StructuredEngineError {
  code: string;
  message: string;
}

export class EngineError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
  }
}

function toEngineError(err: unknown): EngineError {
  if (err instanceof EngineError) {
    return err;
  }
  if (typeof err === 'string') {
    try {
      const parsed = JSON.parse(err) as Partial<StructuredEngineError>;
      if (parsed && typeof parsed.message === 'string') {
        return new EngineError(parsed.code ?? 'ENGINE_ERROR', parsed.message);
      }
    } catch {
      // plain string error
    }
    return new EngineError('ENGINE_ERROR', err);
  }
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if (typeof rec.message === 'string') {
      try {
        const parsed = JSON.parse(rec.message) as Partial<StructuredEngineError>;
        if (parsed && typeof parsed.message === 'string') {
          return new EngineError(parsed.code ?? 'ENGINE_ERROR', parsed.message);
        }
      } catch {
        // use rec.message directly
      }
      return new EngineError(
        typeof rec.code === 'string' ? rec.code : 'ENGINE_ERROR',
        rec.message,
      );
    }
  }
  return new EngineError('ENGINE_ERROR', String(err));
}

let initPromise: Promise<void> | null = null;

export async function ensureEngineReady(): Promise<void> {
  if (!initPromise) {
    initPromise = initWasm().then(() => undefined);
  }
  return initPromise;
}

function serializeLevel(level: CanonicalLevel | string): string {
  return typeof level === 'string' ? level : JSON.stringify(level);
}

export async function newGame(level: CanonicalLevel | string): Promise<number> {
  await ensureEngineReady();
  try {
    return new_game(serializeLevel(level));
  } catch (err) {
    throw toEngineError(err);
  }
}

export async function replayGame(
  level: CanonicalLevel | string,
  actions: EngineAction[],
): Promise<number> {
  await ensureEngineReady();
  try {
    return replay_game(serializeLevel(level), JSON.stringify(actions));
  } catch (err) {
    throw toEngineError(err);
  }
}

export function freeGame(handle: number): void {
  try {
    free_game(handle);
  } catch {
    // ignore double-free / invalid handle on cleanup
  }
}

export function getState(handle: number): GameState {
  try {
    return JSON.parse(wasmState(handle)) as GameState;
  } catch (err) {
    throw toEngineError(err);
  }
}

export function legalMoves(handle: number): Move[] {
  try {
    return JSON.parse(legal_moves(handle)) as Move[];
  } catch (err) {
    throw toEngineError(err);
  }
}

export function tryPour(handle: number, from: number, to: number): PourResult {
  try {
    return JSON.parse(try_pour(handle, from, to)) as PourResult;
  } catch (err) {
    throw toEngineError(err);
  }
}

export function shuffle(handle: number, bottle: number): ShuffleResult {
  try {
    return JSON.parse(wasmShuffle(handle, bottle)) as ShuffleResult;
  } catch (err) {
    throw toEngineError(err);
  }
}

export function undo(handle: number): UndoResult {
  try {
    return JSON.parse(wasmUndo(handle)) as UndoResult;
  } catch (err) {
    throw toEngineError(err);
  }
}

export function restart(handle: number): GameState {
  try {
    return JSON.parse(wasmRestart(handle)) as GameState;
  } catch (err) {
    throw toEngineError(err);
  }
}

export function addExtraBottle(handle: number, capacity = 4): GameState {
  try {
    return JSON.parse(add_extra_bottle(handle, capacity)) as GameState;
  } catch (err) {
    throw toEngineError(err);
  }
}

export function hint(handle: number, budget = 15000): Move | null {
  try {
    return JSON.parse(wasmHint(handle, budget)) as Move | null;
  } catch (err) {
    throw toEngineError(err);
  }
}

export async function hintAfterActions(
  level: CanonicalLevel | string,
  actions: EngineAction[],
  budget = 15000,
): Promise<Move | null> {
  await ensureEngineReady();
  try {
    return JSON.parse(
      hint_after_actions(serializeLevel(level), JSON.stringify(actions), budget),
    ) as Move | null;
  } catch (err) {
    throw toEngineError(err);
  }
}

export async function solve(
  level: CanonicalLevel | string,
  budget = 50000,
): Promise<SolveReport> {
  await ensureEngineReady();
  try {
    return JSON.parse(wasmSolve(serializeLevel(level), budget)) as SolveReport;
  } catch (err) {
    throw toEngineError(err);
  }
}

export async function validate(level: CanonicalLevel | string): Promise<Issue[]> {
  await ensureEngineReady();
  try {
    return JSON.parse(wasmValidate(serializeLevel(level))) as Issue[];
  } catch (err) {
    throw toEngineError(err);
  }
}
