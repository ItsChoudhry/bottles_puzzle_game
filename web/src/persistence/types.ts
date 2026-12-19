import type { EngineAction } from '../engine/types';

export interface SolvedEntry {
  bestMoves: number;
  solvedAt: string;
  bestTimeMs?: number;
}

export interface LevelAttemptStats {
  fails: number;
  restarts: number;
}

export interface SlotProgress {
  unlocked: boolean;
  completedCount: number;
  variationIndex: number;
  completedVariations: number[];
}

export interface Settings {
  sfxEnabled: boolean;
  sfxVolume: number;
  musicEnabled: boolean;
  musicVolume: number;
  dailyTimer: boolean;
  colorSymbols: boolean;
  reducedMotion: boolean;
  haptics: boolean;
  profileName: string;
}

export type PlayMode = 'journey' | 'daily' | 'browser';

export interface InProgressState {
  levelId: string;
  mode: PlayMode;
  slotKey?: string;
  slotIndex?: number;
  actions: EngineAction[];
  startedAt: string;
  elapsedMs?: number;
}

export interface ProfilePayload {
  name: string;
  updatedAt: string;
  solved: Record<string, SolvedEntry>;
  settings: Settings;
  inProgress?: InProgressState | null;
  slotStats?: Record<string, LevelAttemptStats>;
  slotProgress?: Record<string, SlotProgress>;
  schemaVersion?: number;
}

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'offline' | 'error';
