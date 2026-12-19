// Canonical Level Format & sort-engine WASM API Types
// Sources: docs/contracts/level-format.md, docs/contracts/engine-api.md

export interface GridPos {
  x: number;
  y: number;
  z?: number;
}

export interface CanonicalCell {
  color: number;
  hidden: boolean;
  kind: number;
}

export interface CellOverlay {
  slot: number;
  data: Record<string, unknown>;
}

export interface BottleObstacle {
  type: number;
  color: number;
  params: Record<string, unknown>;
}

export interface BottleOverlay {
  type: number;
  params: Record<string, unknown>;
}

export interface CanonicalBottle {
  index: number;
  pos: GridPos;
  capacity: number;
  cells: Array<CanonicalCell | null>;
  cellOverlays: CellOverlay[];
  obstacles: BottleObstacle[];
  overlay: BottleOverlay | null;
}

export interface CanonicalLevel {
  id: string;
  pool: string;
  family: number | null;
  difficulty: [number, number] | null;
  colorCount: number;
  hiddenColorCount: number;
  muc: number | null;
  bottles: CanonicalBottle[];
  raw?: Record<string, unknown>;
}

export interface Move {
  from: number;
  to: number;
  amount: number;
}

export type EngineAction =
  | { type: 'pour'; from: number; to: number }
  | { type: 'shuffle'; bottle: number }
  | { type: 'extra'; capacity?: number }
  | { type: 'undo' };

export type BlockerKind = 'Curtain' | 'Clay' | 'Plaster';

export interface BottleObstacleState {
  type: number;
  kind: BlockerKind;
  color: number;
  objectiveColor?: number;
  hp?: number;
  state: Record<string, unknown>;
}

export interface BottleCellState {
  color: number;
  hidden: boolean;
  kind: number;
}

export interface BottleState {
  index: number;
  pos: GridPos;
  capacity: number;
  isExtra: boolean;
  isLongBottle: boolean;
  completed: boolean;
  hidesContents: boolean;
  cells: Array<BottleCellState | null>;
  cellOverlays: Array<{ slot: number; kind: string; state: Record<string, unknown> }>;
  obstacles: BottleObstacleState[];
  overlay: { type: number; state: Record<string, unknown> } | null;
}

export interface GameState {
  levelId: string;
  moves: number;
  canUndo: boolean;
  undoRemaining: number;
  shuffleRemaining: number;
  addBottleRemaining: number;
  won: boolean;
  stuck: boolean;
  extraBottlesAdded: number;
  hasLongBottles: boolean;
  bottles: BottleState[];
}

export interface UndoResult {
  ok: boolean;
  state: GameState;
}

export type EngineEvent =
  | {
      type: 'Poured';
      from: number;
      to: number;
      color: number;
      amount: number;
      fromTopAfter: number;
      toTopAfter: number;
    }
  | { type: 'Shuffled'; bottle: number; color: number; amount: number }
  | { type: 'Revealed'; bottle: number; cells: number[]; color: number }
  | { type: 'BottleCompleted'; bottle: number; color: number }
  | {
      type: 'ObstacleHit';
      bottle: number;
      obstacleType: number;
      kind: BlockerKind;
      remaining?: number;
    }
  | {
      type: 'ObstacleBroken';
      bottle: number;
      obstacleType: number;
      kind: BlockerKind;
      color?: number;
    }
  | { type: 'Unlocked'; bottle: number; keyType?: number }
  | { type: 'Charged'; bottle: number; current: number; target: number; triggered: boolean }
  | { type: 'Won'; moves: number }
  | { type: 'Stuck' };

export interface PourResult {
  ok: boolean;
  reason?: string;
  amount: number;
  events: EngineEvent[];
  state: GameState;
}

export interface ShuffleResult {
  ok: boolean;
  reason?: string;
  events: EngineEvent[];
  state: GameState;
}

export interface SolveReport {
  solved: boolean;
  moves: Move[];
  nodesExplored: number;
  timedOut: boolean;
  reason?: string;
}

export interface Issue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  bottle?: number;
}
