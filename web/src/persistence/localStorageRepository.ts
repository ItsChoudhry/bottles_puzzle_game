import type { EngineAction } from '../engine/types';
import type {
  InProgressState,
  LevelAttemptStats,
  PlayMode,
  ProfilePayload,
  Settings,
  SlotProgress,
  SolvedEntry,
} from './types';

export interface SlotWinStats {
  moves: number;
  elapsedMs?: number;
}

export const STORAGE_KEY = 'bottles.profile.v1';

export function detectDefaultReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function detectTouchDevice(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return (
    'ontouchstart' in window ||
    (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0)
  );
}

export function createDefaultSettings(): Settings {
  return {
    sfxEnabled: true,
    sfxVolume: 0.75,
    musicEnabled: true,
    musicVolume: 0.35,
    dailyTimer: false,
    colorSymbols: false,
    reducedMotion: detectDefaultReducedMotion(),
    haptics: detectTouchDevice(),
    profileName: '',
  };
}

export function createDefaultProfile(name = ''): ProfilePayload {
  return {
    name,
    updatedAt: new Date(0).toISOString(),
    solved: {},
    settings: createDefaultSettings(),
    inProgress: null,
    slotStats: {},
    slotProgress: {},
    schemaVersion: 1,
  };
}

function getStorage(customStorage?: Storage): Storage | null {
  if (customStorage) {
    return customStorage;
  }
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function normalizeSettings(
  raw: (Partial<Settings> & Record<string, unknown>) | undefined,
): Settings {
  const defaults = createDefaultSettings();
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }
  return {
    sfxEnabled: typeof raw.sfxEnabled === 'boolean' ? raw.sfxEnabled : defaults.sfxEnabled,
    sfxVolume:
      typeof raw.sfxVolume === 'number' && Number.isFinite(raw.sfxVolume)
        ? Math.min(1, Math.max(0, raw.sfxVolume))
        : defaults.sfxVolume,
    musicEnabled:
      typeof raw.musicEnabled === 'boolean' ? raw.musicEnabled : defaults.musicEnabled,
    musicVolume:
      typeof raw.musicVolume === 'number' && Number.isFinite(raw.musicVolume)
        ? Math.min(1, Math.max(0, raw.musicVolume))
        : defaults.musicVolume,
    dailyTimer: typeof raw.dailyTimer === 'boolean' ? raw.dailyTimer : defaults.dailyTimer,
    colorSymbols:
      typeof raw.colorSymbols === 'boolean' ? raw.colorSymbols : defaults.colorSymbols,
    reducedMotion:
      typeof raw.reducedMotion === 'boolean' ? raw.reducedMotion : defaults.reducedMotion,
    haptics: typeof raw.haptics === 'boolean' ? raw.haptics : defaults.haptics,
    profileName: typeof raw.profileName === 'string' ? raw.profileName : defaults.profileName,
  };
}

function sanitizeSolved(raw: unknown): Record<string, SolvedEntry> {
  if (!raw || typeof raw !== 'object') {
    return {};
  }
  const out: Record<string, SolvedEntry> = {};
  for (const [id, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const bestMoves =
      typeof rec.bestMoves === 'number' && Number.isFinite(rec.bestMoves)
        ? Math.max(0, Math.floor(rec.bestMoves))
        : null;
    if (bestMoves === null) {
      continue;
    }
    const solvedAt =
      typeof rec.solvedAt === 'string' && rec.solvedAt.length > 0
        ? rec.solvedAt
        : new Date().toISOString();
    const cleaned: SolvedEntry = { bestMoves, solvedAt };
    if (typeof rec.bestTimeMs === 'number' && Number.isFinite(rec.bestTimeMs)) {
      cleaned.bestTimeMs = Math.max(0, Math.floor(rec.bestTimeMs));
    }
    out[id] = cleaned;
  }
  return out;
}

function sanitizeSlotStats(raw: unknown): Record<string, LevelAttemptStats> {
  if (!raw || typeof raw !== 'object') {
    return {};
  }
  const out: Record<string, LevelAttemptStats> = {};
  for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const fails =
      typeof rec.fails === 'number' && Number.isFinite(rec.fails)
        ? Math.max(0, Math.floor(rec.fails))
        : 0;
    const restarts =
      typeof rec.restarts === 'number' && Number.isFinite(rec.restarts)
        ? Math.max(0, Math.floor(rec.restarts))
        : 0;
    out[key] = { fails, restarts };
  }
  return out;
}

export function normalizeCompletedVariations(raw: unknown): number[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const unique = new Set<number>();
  for (const item of raw) {
    if (typeof item === 'number' && Number.isFinite(item) && item >= 0) {
      unique.add(Math.floor(item));
    }
  }
  return Array.from(unique).sort((a, b) => a - b);
}

export function sanitizeSlotProgress(raw: unknown): Record<string, SlotProgress> {
  if (!raw || typeof raw !== 'object') {
    return {};
  }
  const out: Record<string, SlotProgress> = {};
  for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const completedVariations = normalizeCompletedVariations(rec.completedVariations);
    const rawCount =
      typeof rec.completedCount === 'number' && Number.isFinite(rec.completedCount)
        ? Math.max(0, Math.floor(rec.completedCount))
        : 0;
    const variationIndex =
      typeof rec.variationIndex === 'number' && Number.isFinite(rec.variationIndex)
        ? Math.max(0, Math.floor(rec.variationIndex))
        : 0;
    out[key] = {
      unlocked: Boolean(rec.unlocked),
      completedCount: Math.max(rawCount, completedVariations.length),
      variationIndex,
      completedVariations,
    };
  }
  return out;
}

function isValidPlayMode(mode: unknown): mode is PlayMode {
  return mode === 'journey' || mode === 'daily' || mode === 'browser';
}

function sanitizeEngineActions(raw: unknown): EngineAction[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const actions: EngineAction[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const rec = item as Record<string, unknown>;
    if (
      rec.type === 'pour' &&
      typeof rec.from === 'number' &&
      Number.isFinite(rec.from) &&
      typeof rec.to === 'number' &&
      Number.isFinite(rec.to)
    ) {
      actions.push({
        type: 'pour',
        from: Math.max(0, Math.floor(rec.from)),
        to: Math.max(0, Math.floor(rec.to)),
      });
    } else if (rec.type === 'extra') {
      if (typeof rec.capacity === 'number' && Number.isFinite(rec.capacity)) {
        actions.push({ type: 'extra', capacity: Math.max(0, Math.floor(rec.capacity)) });
      } else {
        actions.push({ type: 'extra' });
      }
    } else if (
      rec.type === 'shuffle' &&
      typeof rec.bottle === 'number' &&
      Number.isFinite(rec.bottle)
    ) {
      actions.push({
        type: 'shuffle',
        bottle: Math.max(0, Math.floor(rec.bottle)),
      } as unknown as EngineAction);
    } else if (rec.type === 'undo') {
      actions.push({ type: 'undo' } as unknown as EngineAction);
    }
  }
  return actions;
}

export function sanitizeInProgress(raw: unknown): InProgressState | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  if (typeof rec.levelId !== 'string' || !rec.levelId || !isValidPlayMode(rec.mode)) {
    return null;
  }
  const startedAt =
    typeof rec.startedAt === 'string' && rec.startedAt.length > 0
      ? rec.startedAt
      : new Date().toISOString();
  const state: InProgressState = {
    levelId: rec.levelId,
    mode: rec.mode,
    actions: sanitizeEngineActions(rec.actions),
    startedAt,
  };
  if (typeof rec.slotKey === 'string' && rec.slotKey.length > 0) {
    state.slotKey = rec.slotKey;
  }
  if (typeof rec.slotIndex === 'number' && Number.isFinite(rec.slotIndex) && rec.slotIndex >= 1) {
    state.slotIndex = Math.floor(rec.slotIndex);
  }
  if (typeof rec.elapsedMs === 'number' && Number.isFinite(rec.elapsedMs)) {
    state.elapsedMs = Math.max(0, Math.floor(rec.elapsedMs));
  }
  return state;
}

export function loadLocalProfile(customStorage?: Storage): ProfilePayload {
  const storage = getStorage(customStorage);
  if (!storage) {
    return createDefaultProfile();
  }
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) {
      return createDefaultProfile();
    }
    const parsed = JSON.parse(raw) as Partial<ProfilePayload> & Record<string, unknown>;
    const settings = normalizeSettings(
      parsed.settings as (Partial<Settings> & Record<string, unknown>) | undefined,
    );
    const name =
      typeof parsed.name === 'string' ? parsed.name : settings.profileName || '';
    const schemaVersion =
      typeof parsed.schemaVersion === 'number' && Number.isFinite(parsed.schemaVersion)
        ? Math.max(1, Math.floor(parsed.schemaVersion))
        : 1;
    return {
      name,
      updatedAt:
        typeof parsed.updatedAt === 'string'
          ? parsed.updatedAt
          : new Date().toISOString(),
      solved: sanitizeSolved(parsed.solved),
      settings: {
        ...settings,
        profileName: settings.profileName || name,
      },
      inProgress: sanitizeInProgress(parsed.inProgress),
      slotStats: sanitizeSlotStats(parsed.slotStats),
      slotProgress: sanitizeSlotProgress(parsed.slotProgress),
      schemaVersion,
    };
  } catch {
    return createDefaultProfile();
  }
}

export function saveLocalProfile(
  profile: ProfilePayload,
  customStorage?: Storage,
): ProfilePayload {
  const next: ProfilePayload = {
    ...profile,
    name: profile.settings.profileName.trim() || profile.name.trim(),
    updatedAt: profile.updatedAt || new Date().toISOString(),
  };
  const storage = getStorage(customStorage);
  if (storage) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota / private-mode storage errors
    }
  }
  return next;
}

export function recordLevelSolved(
  profile: ProfilePayload,
  levelId: string,
  moves: number,
  elapsedMs?: number,
  now = new Date().toISOString(),
): ProfilePayload {
  const prev = profile.solved[levelId];
  const bestMoves = prev ? Math.min(prev.bestMoves, moves) : moves;
  let bestTimeMs = prev?.bestTimeMs;
  if (typeof elapsedMs === 'number' && Number.isFinite(elapsedMs)) {
    bestTimeMs =
      bestTimeMs !== undefined ? Math.min(bestTimeMs, elapsedMs) : Math.max(0, elapsedMs);
  }
  const entry: SolvedEntry = {
    bestMoves,
    solvedAt: prev?.solvedAt ?? now,
    ...(bestTimeMs !== undefined ? { bestTimeMs } : {}),
  };

  return {
    ...profile,
    updatedAt: now,
    solved: {
      ...profile.solved,
      [levelId]: entry,
    },
    inProgress:
      profile.inProgress?.levelId === levelId ? null : (profile.inProgress ?? null),
  };
}

export function recordLevelAttempt(
  profile: ProfilePayload,
  slotKey: string,
  kind: 'fail' | 'restart',
  now = new Date().toISOString(),
): ProfilePayload {
  const current = profile.slotStats?.[slotKey] ?? { fails: 0, restarts: 0 };
  const updated: LevelAttemptStats = {
    fails: current.fails + (kind === 'fail' ? 1 : 0),
    restarts: current.restarts + (kind === 'restart' ? 1 : 0),
  };
  return {
    ...profile,
    updatedAt: now,
    slotStats: {
      ...(profile.slotStats ?? {}),
      [slotKey]: updated,
    },
  };
}

export function setInProgress(
  profile: ProfilePayload,
  inProgress: InProgressState | null,
  now = new Date().toISOString(),
): ProfilePayload {
  return {
    ...profile,
    updatedAt: now,
    inProgress,
  };
}

export function recordSlotWin(
  profile: ProfilePayload,
  slotKeyOrIndex: string | number,
  variationIndex: number,
  levelId: string,
  stats: SlotWinStats,
  totalSlotsOrNextKey: number | string | null,
  seedCount: number,
  now = new Date().toISOString(),
): ProfilePayload {
  const solvedProfile = recordLevelSolved(
    profile,
    levelId,
    stats.moves,
    stats.elapsedMs,
    now,
  );
  const safeSeedCount = Math.max(1, Math.floor(seedCount));
  const safeVarIdx =
    ((Math.floor(variationIndex) % safeSeedCount) + safeSeedCount) % safeSeedCount;
  const nextVarIdx = safeSeedCount > 1 ? (safeVarIdx + 1) % safeSeedCount : 0;

  const slotKey = String(slotKeyOrIndex);
  const prevSlot = profile.slotProgress?.[slotKey] ?? {
    unlocked: true,
    completedCount: 0,
    variationIndex: 0,
    completedVariations: [],
  };
  const completedVariations = normalizeCompletedVariations([
    ...prevSlot.completedVariations,
    safeVarIdx,
  ]);

  const nextSlotProgress: Record<string, SlotProgress> = {
    ...(profile.slotProgress ?? {}),
    [slotKey]: {
      unlocked: true,
      completedCount: Math.max(prevSlot.completedCount + 1, completedVariations.length),
      variationIndex: nextVarIdx,
      completedVariations,
    },
  };

  let nextKey: string | null = null;
  if (typeof totalSlotsOrNextKey === 'string') {
    nextKey = totalSlotsOrNextKey || null;
  } else if (typeof totalSlotsOrNextKey === 'number' && typeof slotKeyOrIndex === 'number') {
    const nextSlotIndex = slotKeyOrIndex + 1;
    if (nextSlotIndex <= totalSlotsOrNextKey) {
      nextKey = String(nextSlotIndex);
    }
  }

  if (nextKey) {
    const prevNext = nextSlotProgress[nextKey];
    nextSlotProgress[nextKey] = prevNext
      ? { ...prevNext, unlocked: true }
      : {
          unlocked: true,
          completedCount: 0,
          variationIndex: 0,
          completedVariations: [],
        };
  }

  return {
    ...solvedProfile,
    updatedAt: now,
    inProgress: null,
    slotProgress: nextSlotProgress,
    schemaVersion: Math.max(profile.schemaVersion ?? 1, 2),
  };
}

export function recordSlotFail(
  profile: ProfilePayload,
  slotKeyOrIndex: string | number,
  variationIndex: number,
  seedCount: number,
  now = new Date().toISOString(),
): ProfilePayload {
  const slotKey = String(slotKeyOrIndex);
  const attemptedProfile = recordLevelAttempt(
    profile,
    `slot:${slotKey}`,
    'fail',
    now,
  );
  const safeSeedCount = Math.max(1, Math.floor(seedCount));
  const safeVarIdx =
    ((Math.floor(variationIndex) % safeSeedCount) + safeSeedCount) % safeSeedCount;
  const nextVarIdx = safeSeedCount > 1 ? (safeVarIdx + 1) % safeSeedCount : 0;

  const prevSlot = profile.slotProgress?.[slotKey] ?? {
    unlocked: true,
    completedCount: 0,
    variationIndex: 0,
    completedVariations: [],
  };
  const completedVariations = normalizeCompletedVariations(prevSlot.completedVariations);

  return {
    ...attemptedProfile,
    updatedAt: now,
    inProgress: null,
    slotProgress: {
      ...(profile.slotProgress ?? {}),
      [slotKey]: {
        unlocked: true,
        completedCount: Math.max(prevSlot.completedCount, completedVariations.length),
        variationIndex: nextVarIdx,
        completedVariations,
      },
    },
    schemaVersion: Math.max(profile.schemaVersion ?? 1, 2),
  };
}

/**
 * Monotonic union merge for solved levels & slotProgress + newest-wins for settings/inProgress/variationIndex.
 */
export function mergeProfiles(
  local: ProfilePayload,
  remote: ProfilePayload | null,
): ProfilePayload {
  if (!remote) {
    return local;
  }

  const mergedSolved: Record<string, SolvedEntry> = { ...local.solved };
  for (const [id, remoteEntry] of Object.entries(remote.solved ?? {})) {
    const localEntry = mergedSolved[id];
    if (!localEntry) {
      mergedSolved[id] = remoteEntry;
      continue;
    }
    const bestMoves = Math.min(localEntry.bestMoves, remoteEntry.bestMoves);
    const bestTimeMs =
      localEntry.bestTimeMs !== undefined && remoteEntry.bestTimeMs !== undefined
        ? Math.min(localEntry.bestTimeMs, remoteEntry.bestTimeMs)
        : (localEntry.bestTimeMs ?? remoteEntry.bestTimeMs);
    const solvedAt =
      localEntry.solvedAt <= remoteEntry.solvedAt
        ? localEntry.solvedAt
        : remoteEntry.solvedAt;
    mergedSolved[id] = {
      bestMoves,
      solvedAt,
      ...(bestTimeMs !== undefined ? { bestTimeMs } : {}),
    };
  }

  const mergedStats: Record<string, LevelAttemptStats> = {
    ...(local.slotStats ?? {}),
  };
  for (const [key, rStat] of Object.entries(remote.slotStats ?? {})) {
    const lStat = mergedStats[key];
    mergedStats[key] = lStat
      ? {
          fails: Math.max(lStat.fails, rStat.fails),
          restarts: Math.max(lStat.restarts, rStat.restarts),
        }
      : rStat;
  }

  const localTime = Date.parse(local.updatedAt || '') || 0;
  const remoteTime = Date.parse(remote.updatedAt || '') || 0;
  const newerIsRemote = remoteTime > localTime;

  const localSlotProgress = sanitizeSlotProgress(local.slotProgress);
  const remoteSlotProgress = sanitizeSlotProgress(remote.slotProgress);
  const mergedSlotProgress: Record<string, SlotProgress> = {};
  const allSlotKeys = new Set([
    ...Object.keys(localSlotProgress),
    ...Object.keys(remoteSlotProgress),
  ]);
  for (const key of allSlotKeys) {
    const lSlot = localSlotProgress[key];
    const rSlot = remoteSlotProgress[key];
    if (lSlot && rSlot) {
      const completedVariations = normalizeCompletedVariations([
        ...lSlot.completedVariations,
        ...rSlot.completedVariations,
      ]);
      mergedSlotProgress[key] = {
        unlocked: Boolean(lSlot.unlocked || rSlot.unlocked),
        completedCount: Math.max(
          lSlot.completedCount,
          rSlot.completedCount,
          completedVariations.length,
        ),
        variationIndex: newerIsRemote ? rSlot.variationIndex : lSlot.variationIndex,
        completedVariations,
      };
    } else {
      const only = (lSlot ?? rSlot)!;
      mergedSlotProgress[key] = {
        unlocked: Boolean(only.unlocked),
        completedCount: Math.max(only.completedCount, only.completedVariations.length),
        variationIndex: only.variationIndex,
        completedVariations: [...only.completedVariations],
      };
    }
  }

  const mergedSchemaVersion = Math.max(
    local.schemaVersion ?? 1,
    remote.schemaVersion ?? 1,
  );

  let combinedFromOlder = false;
  if (newerIsRemote) {
    if ((local.schemaVersion ?? 1) > (remote.schemaVersion ?? 1)) {
      combinedFromOlder = true;
    }
    for (const [id, lEntry] of Object.entries(local.solved ?? {})) {
      const rEntry = remote.solved?.[id];
      if (
        !rEntry ||
        lEntry.bestMoves < rEntry.bestMoves ||
        (lEntry.bestTimeMs !== undefined &&
          (rEntry.bestTimeMs === undefined || lEntry.bestTimeMs < rEntry.bestTimeMs))
      ) {
        combinedFromOlder = true;
        break;
      }
    }
    if (!combinedFromOlder) {
      for (const [key, lStat] of Object.entries(local.slotStats ?? {})) {
        const rStat = remote.slotStats?.[key];
        if (!rStat || lStat.fails > rStat.fails || lStat.restarts > rStat.restarts) {
          combinedFromOlder = true;
          break;
        }
      }
    }
    if (!combinedFromOlder) {
      for (const [key, lSlot] of Object.entries(localSlotProgress)) {
        const rSlot = remoteSlotProgress[key];
        if (
          !rSlot ||
          (lSlot.unlocked && !rSlot.unlocked) ||
          lSlot.completedCount > rSlot.completedCount ||
          lSlot.completedVariations.some((v) => !rSlot.completedVariations.includes(v))
        ) {
          combinedFromOlder = true;
          break;
        }
      }
    }
  } else {
    if ((remote.schemaVersion ?? 1) > (local.schemaVersion ?? 1)) {
      combinedFromOlder = true;
    }
    for (const [id, rEntry] of Object.entries(remote.solved ?? {})) {
      const lEntry = local.solved?.[id];
      if (
        !lEntry ||
        rEntry.bestMoves < lEntry.bestMoves ||
        (rEntry.bestTimeMs !== undefined &&
          (lEntry.bestTimeMs === undefined || rEntry.bestTimeMs < lEntry.bestTimeMs))
      ) {
        combinedFromOlder = true;
        break;
      }
    }
    if (!combinedFromOlder) {
      for (const [key, rStat] of Object.entries(remote.slotStats ?? {})) {
        const lStat = local.slotStats?.[key];
        if (!lStat || rStat.fails > lStat.fails || rStat.restarts > lStat.restarts) {
          combinedFromOlder = true;
          break;
        }
      }
    }
    if (!combinedFromOlder) {
      for (const [key, rSlot] of Object.entries(remoteSlotProgress)) {
        const lSlot = localSlotProgress[key];
        if (
          !lSlot ||
          (rSlot.unlocked && !lSlot.unlocked) ||
          rSlot.completedCount > lSlot.completedCount ||
          rSlot.completedVariations.some((v) => !lSlot.completedVariations.includes(v))
        ) {
          combinedFromOlder = true;
          break;
        }
      }
    }
  }

  const settings = normalizeSettings(
    (newerIsRemote ? remote.settings : local.settings) as Partial<Settings> &
      Record<string, unknown>,
  );
  const name =
    local.name.trim() || remote.name.trim() || settings.profileName.trim();

  const preservedUpdatedAt = newerIsRemote ? remote.updatedAt : local.updatedAt;
  const updatedAt = combinedFromOlder
    ? new Date(Math.max(localTime, remoteTime, Date.now())).toISOString()
    : (preservedUpdatedAt || new Date(Math.max(localTime, remoteTime)).toISOString());

  return {
    name,
    updatedAt,
    solved: mergedSolved,
    settings: {
      ...settings,
      profileName: settings.profileName || name,
    },
    inProgress: newerIsRemote
      ? sanitizeInProgress(remote.inProgress)
      : sanitizeInProgress(local.inProgress),
    slotStats: mergedStats,
    slotProgress: mergedSlotProgress,
    schemaVersion: mergedSchemaVersion,
  };
}
