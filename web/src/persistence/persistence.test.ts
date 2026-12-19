import { describe, expect, it } from 'vitest';
import {
  fetchRemoteProfile,
  putRemoteProfile,
  syncProfileWithServer,
  type FetchLike,
} from './apiRepository';
import {
  createDefaultProfile,
  loadLocalProfile,
  mergeProfiles,
  normalizeSettings,
  recordLevelAttempt,
  recordLevelSolved,
  recordSlotFail,
  recordSlotWin,
  saveLocalProfile,
  setInProgress,
  STORAGE_KEY,
} from './localStorageRepository';
import type { ProfilePayload } from './types';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe('localStorageRepository', () => {
  it('creates default settings without includeVariants and drops legacy includeVariants', () => {
    const profile = createDefaultProfile();
    expect('includeVariants' in profile.settings).toBe(false);
    expect(profile.settings.dailyTimer).toBe(false);
    expect(profile.settings.colorSymbols).toBe(false);
    expect(profile.settings.sfxEnabled).toBe(true);
    expect(profile.settings.musicEnabled).toBe(true);

    const normalized = normalizeSettings({
      includeVariants: false,
      colorSymbols: true,
    } as Record<string, unknown>);
    expect('includeVariants' in normalized).toBe(false);
    expect(normalized.colorSymbols).toBe(true);

    const storage = createMemoryStorage();
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        name: 'legacy',
        updatedAt: '2026-01-01T00:00:00.000Z',
        solved: {},
        settings: {
          includeVariants: false,
          dailyTimer: true,
          profileName: 'legacy',
        },
      }),
    );
    const loaded = loadLocalProfile(storage);
    expect('includeVariants' in loaded.settings).toBe(false);
    expect(loaded.settings.dailyTimer).toBe(true);
    expect(loaded.schemaVersion).toBe(1);
  });

  it('round-trips profile with inProgress slotIndex, actions, and slotProgress', () => {
    const storage = createMemoryStorage();
    let profile = createDefaultProfile('alice');
    profile.schemaVersion = 2;
    profile.slotProgress = {
      '1': {
        unlocked: true,
        completedCount: 1,
        variationIndex: 1,
        completedVariations: [0],
      },
      '2': {
        unlocked: true,
        completedCount: 0,
        variationIndex: 0,
        completedVariations: [],
      },
    };
    profile = setInProgress(profile, {
      levelId: 'magicsort_magicsort2_difficulty1-1',
      mode: 'journey',
      slotIndex: 2,
      actions: [
        { type: 'pour', from: 0, to: 1 },
        { type: 'extra', capacity: 4 },
        { type: 'shuffle', bottle: 2 } as unknown as ProfilePayload['inProgress'] extends infer T
          ? T extends { actions: Array<infer A> }
            ? A
            : never
          : never,
        { type: 'undo' } as unknown as ProfilePayload['inProgress'] extends infer T
          ? T extends { actions: Array<infer A> }
            ? A
            : never
          : never,
      ],
      startedAt: '2026-02-01T10:00:00Z',
    });
    saveLocalProfile(profile, storage);

    const loaded = loadLocalProfile(storage);
    expect(loaded.name).toBe('alice');
    expect(loaded.schemaVersion).toBe(2);
    expect(loaded.slotProgress?.['1']).toEqual({
      unlocked: true,
      completedCount: 1,
      variationIndex: 1,
      completedVariations: [0],
    });
    expect(loaded.inProgress?.slotIndex).toBe(2);
    expect(loaded.inProgress?.actions).toHaveLength(4);
    expect(loaded.inProgress?.actions[1]).toEqual({ type: 'extra', capacity: 4 });
    expect(loaded.inProgress?.actions[2]).toEqual({ type: 'shuffle', bottle: 2 });
    expect(loaded.inProgress?.actions[3]).toEqual({ type: 'undo' });

    storage.setItem(STORAGE_KEY, '{broken-json');
    const recovered = loadLocalProfile(storage);
    expect(recovered.solved).toEqual({});
  });

  it('records best moves monotonically and clears matching inProgress on win', () => {
    let profile = createDefaultProfile('alice');
    profile = setInProgress(profile, {
      levelId: 'lvl_1',
      mode: 'journey',
      actions: [{ type: 'pour', from: 0, to: 1 }],
      startedAt: '2026-02-01T10:00:00Z',
    });

    profile = recordLevelSolved(profile, 'lvl_1', 12, 45000, '2026-02-01T10:01:00Z');
    expect(profile.solved.lvl_1?.bestMoves).toBe(12);
    expect(profile.solved.lvl_1?.bestTimeMs).toBe(45000);
    expect(profile.inProgress).toBeNull();

    // Worse move count should not overwrite lower bestMoves
    profile = recordLevelSolved(profile, 'lvl_1', 16, 60000, '2026-02-01T10:02:00Z');
    expect(profile.solved.lvl_1?.bestMoves).toBe(12);
    expect(profile.solved.lvl_1?.bestTimeMs).toBe(45000);

    // Better move count updates bestMoves
    profile = recordLevelSolved(profile, 'lvl_1', 9, 30000, '2026-02-01T10:03:00Z');
    expect(profile.solved.lvl_1?.bestMoves).toBe(9);
    expect(profile.solved.lvl_1?.bestTimeMs).toBe(30000);
  });

  it('tracks fails and restarts per slot key', () => {
    let profile = createDefaultProfile();
    profile = recordLevelAttempt(profile, 'slot:5', 'fail');
    profile = recordLevelAttempt(profile, 'slot:5', 'restart');
    profile = recordLevelAttempt(profile, 'slot:5', 'restart');
    expect(profile.slotStats?.['slot:5']).toEqual({ fails: 1, restarts: 2 });
  });

  it('merges local and remote profiles monotonically on solved', () => {
    const local: ProfilePayload = {
      ...createDefaultProfile('nazuko'),
      updatedAt: '2026-02-01T10:00:00Z',
      solved: {
        a: { bestMoves: 10, solvedAt: '2026-02-01T09:00:00Z' },
        b: { bestMoves: 15, solvedAt: '2026-02-01T09:30:00Z' },
      },
      slotStats: { 'slot:1': { fails: 2, restarts: 1 } },
    };

    const remote: ProfilePayload = {
      ...createDefaultProfile('nazuko'),
      updatedAt: '2026-02-01T11:00:00Z',
      solved: {
        b: { bestMoves: 11, solvedAt: '2026-02-01T09:20:00Z' },
        c: { bestMoves: 7, solvedAt: '2026-02-01T10:30:00Z' },
      },
      settings: {
        ...createDefaultProfile().settings,
        profileName: 'nazuko',
        colorSymbols: true,
      },
      slotStats: { 'slot:1': { fails: 1, restarts: 3 } },
    };

    const merged = mergeProfiles(local, remote);
    expect(Object.keys(merged.solved).sort()).toEqual(['a', 'b', 'c']);
    expect(merged.solved.a?.bestMoves).toBe(10);
    expect(merged.solved.b?.bestMoves).toBe(11);
    expect(merged.solved.b?.solvedAt).toBe('2026-02-01T09:20:00Z');
    expect(merged.solved.c?.bestMoves).toBe(7);
    expect(merged.settings.colorSymbols).toBe(true);
    expect(merged.slotStats?.['slot:1']).toEqual({ fails: 2, restarts: 3 });
  });

  it('clears stale local.inProgress when newer remote has inProgress: null', () => {
    const local: ProfilePayload = {
      ...createDefaultProfile('nazuko'),
      updatedAt: '2026-02-01T10:00:00Z',
      inProgress: {
        levelId: 'lvl_1',
        mode: 'journey',
        actions: [{ type: 'pour', from: 0, to: 1 }],
        startedAt: '2026-02-01T09:55:00Z',
      },
    };

    const remote: ProfilePayload = {
      ...createDefaultProfile('nazuko'),
      updatedAt: '2026-02-01T11:00:00Z',
      solved: {
        lvl_1: { bestMoves: 5, solvedAt: '2026-02-01T11:00:00Z' },
      },
      inProgress: null,
    };

    const merged = mergeProfiles(local, remote);
    expect(merged.inProgress).toBeNull();
    expect(merged.updatedAt).toBe('2026-02-01T11:00:00Z');
  });

  it('handles recordSlotWin rotation, permanent unlock, and single-seed invariance', () => {
    let profile = createDefaultProfile('wife');
    profile = setInProgress(profile, {
      levelId: 'slot5_seed0',
      mode: 'journey',
      slotIndex: 5,
      actions: [{ type: 'pour', from: 0, to: 1 }],
      startedAt: '2026-07-01T10:00:00.000Z',
    });

    // Multi-seed win: marks variation 0, increments completedCount, unlocks slot 6, rotates to 1, clears inProgress
    profile = recordSlotWin(
      profile,
      5,
      0,
      'slot5_seed0',
      { moves: 12, elapsedMs: 15000 },
      10,
      5,
      '2026-07-01T10:01:00.000Z',
    );
    expect(profile.schemaVersion).toBe(2);
    expect(profile.inProgress).toBeNull();
    expect(profile.solved.slot5_seed0?.bestMoves).toBe(12);
    expect(profile.slotProgress?.['5']).toEqual({
      unlocked: true,
      completedCount: 1,
      variationIndex: 1,
      completedVariations: [0],
    });
    expect(profile.slotProgress?.['6']).toEqual({
      unlocked: true,
      completedCount: 0,
      variationIndex: 0,
      completedVariations: [],
    });

    // Replay win on last seed wraps around to 0 and keeps slot 6 unlocked
    profile = recordSlotWin(
      profile,
      5,
      4,
      'slot5_seed4',
      { moves: 14 },
      10,
      5,
      '2026-07-01T10:02:00.000Z',
    );
    expect(profile.slotProgress?.['5']).toEqual({
      unlocked: true,
      completedCount: 2,
      variationIndex: 0,
      completedVariations: [0, 4],
    });
    expect(profile.slotProgress?.['6']?.unlocked).toBe(true);

    // Single-seed slot never rotates and final slot doesn't create slot totalSlots+1
    profile = recordSlotWin(
      profile,
      10,
      0,
      'slot10_seed0',
      { moves: 9 },
      10,
      1,
      '2026-07-01T10:03:00.000Z',
    );
    expect(profile.slotProgress?.['10']).toEqual({
      unlocked: true,
      completedCount: 1,
      variationIndex: 0,
      completedVariations: [0],
    });
    expect(profile.slotProgress?.['11']).toBeUndefined();
  });

  it('handles recordSlotFail rotation, stats, and single-seed invariance', () => {
    let profile = createDefaultProfile('wife');
    profile.slotProgress = {
      '2': { unlocked: true, completedCount: 0, variationIndex: 0, completedVariations: [] },
      '5': { unlocked: true, completedCount: 1, variationIndex: 4, completedVariations: [0] },
    };
    profile = setInProgress(profile, {
      levelId: 'slot5_seed4',
      mode: 'journey',
      slotIndex: 5,
      actions: [],
      startedAt: '2026-07-01T10:00:00.000Z',
    });

    // Multi-seed fail rotates variation 4 -> 0, records fail stat, clears inProgress
    profile = recordSlotFail(profile, 5, 4, 5, '2026-07-01T10:01:00.000Z');
    expect(profile.inProgress).toBeNull();
    expect(profile.slotStats?.['slot:5']?.fails).toBe(1);
    expect(profile.slotProgress?.['5']).toEqual({
      unlocked: true,
      completedCount: 1,
      variationIndex: 0,
      completedVariations: [0],
    });

    // Single-seed fail keeps variationIndex at 0
    profile = recordSlotFail(profile, 2, 0, 1, '2026-07-01T10:02:00.000Z');
    expect(profile.slotStats?.['slot:2']?.fails).toBe(1);
    expect(profile.slotProgress?.['2']?.variationIndex).toBe(0);
  });

  it('merges slotProgress and schemaVersion matching Rust merge_profiles', () => {
    const older: ProfilePayload = {
      ...createDefaultProfile('wife'),
      updatedAt: '2026-07-01T10:00:00.000Z',
      schemaVersion: 1,
      slotProgress: {
        '5': {
          unlocked: false,
          completedCount: 1,
          variationIndex: 1,
          completedVariations: [2, 0],
        },
        '6': {
          unlocked: true,
          completedCount: 1,
          variationIndex: 0,
          completedVariations: [0],
        },
      },
    };

    const newer: ProfilePayload = {
      ...createDefaultProfile('wife'),
      updatedAt: '2026-07-01T12:00:00.000Z',
      schemaVersion: 2,
      inProgress: {
        levelId: 'slot8_seed1',
        mode: 'journey',
        slotIndex: 8,
        actions: [],
        startedAt: '2026-07-01T11:59:00.000Z',
      },
      slotProgress: {
        '5': {
          unlocked: true,
          completedCount: 2,
          variationIndex: 4,
          completedVariations: [1, 2],
        },
        '6': {
          unlocked: false,
          completedCount: 5,
          variationIndex: 3,
          completedVariations: [1],
        },
      },
    };

    const mergedA = mergeProfiles(older, newer);
    expect(mergedA.schemaVersion).toBe(2);
    expect(mergedA.inProgress?.slotIndex).toBe(8);
    expect(mergedA.slotProgress?.['5']).toEqual({
      unlocked: true,
      completedCount: 3,
      variationIndex: 4,
      completedVariations: [0, 1, 2],
    });
    expect(mergedA.slotProgress?.['6']).toEqual({
      unlocked: true,
      completedCount: 5,
      variationIndex: 3,
      completedVariations: [0, 1],
    });

    const mergedB = mergeProfiles(newer, older);
    expect(mergedB.schemaVersion).toBe(2);
    expect(mergedB.slotProgress?.['5']?.variationIndex).toBe(4);
    expect(mergedB.slotProgress?.['5']?.completedVariations).toEqual([0, 1, 2]);
    expect(mergedB.slotProgress?.['6']?.unlocked).toBe(true);
    expect(mergedB.slotProgress?.['6']?.variationIndex).toBe(3);
  });
});

describe('apiRepository', () => {
  it('handles 404 on fetchRemoteProfile cleanly', async () => {
    const mockFetch: FetchLike = async () =>
      new Response(null, { status: 404 });
    const res = await fetchRemoteProfile('nazuko', mockFetch);
    expect(res).toEqual({ found: false, payload: null });
  });

  it('syncs union-merged payload via GET then PUT', async () => {
    let storedRemote: ProfilePayload = {
      ...createDefaultProfile('nazuko'),
      updatedAt: '2026-02-01T08:00:00Z',
      solved: {
        remote_only: { bestMoves: 5, solvedAt: '2026-02-01T08:00:00Z' },
      },
    };

    const mockFetch: FetchLike = async (_input, init) => {
      if (init?.method === 'PUT') {
        storedRemote = JSON.parse(String(init.body)) as ProfilePayload;
        return new Response(JSON.stringify(storedRemote), { status: 200 });
      }
      return new Response(JSON.stringify(storedRemote), { status: 200 });
    };

    const local: ProfilePayload = {
      ...createDefaultProfile('nazuko'),
      updatedAt: '2026-02-01T09:00:00Z',
      settings: { ...createDefaultProfile().settings, profileName: 'nazuko' },
      solved: {
        local_only: { bestMoves: 8, solvedAt: '2026-02-01T09:00:00Z' },
      },
    };

    const result = await syncProfileWithServer(local, mockFetch);
    expect(result.status).toBe('synced');
    expect(Object.keys(result.payload.solved).sort()).toEqual([
      'local_only',
      'remote_only',
    ]);
    expect(Object.keys(storedRemote.solved).sort()).toEqual([
      'local_only',
      'remote_only',
    ]);
  });

  it('falls back gracefully to offline on network failure', async () => {
    const failingFetch: FetchLike = async () => {
      throw new TypeError('Failed to fetch');
    };
    const local: ProfilePayload = {
      ...createDefaultProfile('nazuko'),
      settings: { ...createDefaultProfile().settings, profileName: 'nazuko' },
    };

    const result = await syncProfileWithServer(local, failingFetch);
    expect(result.status).toBe('offline');
    expect(result.payload).toEqual(local);

    await expect(putRemoteProfile(local, failingFetch)).rejects.toThrow();
  });
});
