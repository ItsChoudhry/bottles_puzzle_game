import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createDefaultProfile } from '../persistence/localStorageRepository';
import {
  buildBrowserLevelList,
  buildDailyCatalog,
  findCampaignSlot,
  getCampaignSlots,
  getContinueJourneyTarget,
  getFurthestUnlockedSlot,
  getNextDailySeed,
  getSlotSeedId,
  getSlotVariationIndex,
  matchesMechanicFilter,
  migrateProfileToSlots,
  parseDifficultyFromId,
  recordSlotFail,
  recordSlotWin,
} from './campaign';
import type {
  CampaignOriginalConfig,
  CoverageManifest,
  DailyConfig,
  JourneyEntry,
  LevelMechanicFlags,
  MergedCampaignConfig,
} from './loader';

const SAMPLE_JOURNEY: JourneyEntry[] = [
  {
    number: '1',
    id: 'magicsort_magicsort1_difficulty1-1',
    source: 'campaign',
    isHard: false,
    isSuperHard: false,
    isTutorial: true,
    extra: {},
  },
  {
    number: '2',
    id: 'magicsort_magicsort2_difficulty1-1',
    source: 'campaign',
    isHard: false,
    isSuperHard: false,
    isTutorial: true,
    extra: {},
  },
  {
    number: '59',
    id: 'paywallms_paywallms59_difficulty5-30',
    source: 'campaign',
    isHard: false,
    isSuperHard: true,
    isTutorial: false,
    extra: {},
  },
  {
    number: '59.b',
    id: 'paywallms_paywallms59_difficulty5-28',
    source: 'variant',
    isHard: false,
    isSuperHard: true,
    isTutorial: false,
    extra: {},
  },
  {
    number: '264',
    id: 'paywallms_paywallms59_difficulty5-29',
    source: 'campaign',
    isHard: true,
    isSuperHard: false,
    isTutorial: false,
    extra: {},
  },
];

const SAMPLE_CAMPAIGN: CampaignOriginalConfig = {
  levelConfigModels: [
    {
      levelOrder: 'level_2',
      levelIndex: 2,
      seeds: ['magicsort_magicsort2_difficulty1-1'],
      isHard: false,
      isSuperHard: false,
      isTutorial: true,
    },
    {
      levelOrder: 'level_1',
      levelIndex: 1,
      seeds: [
        'magicsort_magicsort1_difficulty1-1',
        'magicsort_magicsort2_difficulty1-1',
      ],
      isHard: false,
      isSuperHard: false,
      isTutorial: true,
    },
    {
      levelOrder: 'level_59',
      levelIndex: 59,
      seeds: [
        'paywallms_paywallms59_difficulty5-30',
        'paywallms_paywallms59_difficulty5-29',
        'paywallms_paywallms59_difficulty5-28',
      ],
      isHard: false,
      isSuperHard: true,
      isTutorial: false,
    },
    {
      levelOrder: 'level_60',
      levelIndex: 60,
      seeds: ['slot60_seed0', 'slot60_seed1'],
      isHard: false,
      isSuperHard: false,
      isTutorial: false,
    },
    {
      levelOrder: 'level_264',
      levelIndex: 264,
      seeds: [
        'paywallms_paywallms59_difficulty5-30',
        'paywallms_paywallms59_difficulty5-29',
        'paywallms_paywallms59_difficulty5-28',
      ],
      isHard: true,
      isSuperHard: false,
      isTutorial: false,
    },
    {
      levelOrder: 'level_265',
      levelIndex: 265,
      seeds: ['slot265_seed0'],
      isHard: false,
      isSuperHard: false,
      isTutorial: false,
    },
  ],
};

describe('campaign slot helpers & migration', () => {
  it('orders slots ascending by levelIndex and resolves variation seeds', () => {
    const slots = getCampaignSlots(SAMPLE_CAMPAIGN);
    expect(slots.map((s) => s.levelIndex)).toEqual([1, 2, 59, 60, 264, 265]);

    const profile = createDefaultProfile('wife');
    expect(getFurthestUnlockedSlot(slots, profile)).toBe(1);
    expect(getContinueJourneyTarget(slots, profile)?.levelIndex).toBe(1);
    expect(getSlotVariationIndex(slots[0]!, profile)).toBe(0);
    expect(getSlotSeedId(slots[0]!, profile)).toBe('magicsort_magicsort1_difficulty1-1');
    expect(findCampaignSlot(slots, '59')?.isSuperHard).toBe(true);
    expect(findCampaignSlot(slots, '999')).toBeNull();
  });

  it('migrates Release 1 solved LIds using journey.json ownership without shared-seed cross-contamination', () => {
    const r1Profile = {
      ...createDefaultProfile('wife'),
      updatedAt: '2026-05-01T10:00:00.000Z',
      solved: {
        // Owned by slot 1 (not slot 2)
        'magicsort_magicsort1_difficulty1-1': {
          bestMoves: 3,
          solvedAt: '2026-05-01T09:00:00.000Z',
        },
        // Owned by slot 59 (shared in slot 264's seeds too!)
        'paywallms_paywallms59_difficulty5-30': {
          bestMoves: 18,
          solvedAt: '2026-05-01T09:30:00.000Z',
        },
      },
    };

    const migrated = migrateProfileToSlots(r1Profile, SAMPLE_CAMPAIGN, SAMPLE_JOURNEY);
    expect(migrated.schemaVersion).toBe(2);
    expect(migrated.updatedAt).toBe('2026-05-01T10:00:00.000Z');

    // Slot 1 completed variation 0 -> unlocks slot 2, picks variation 1
    expect(migrated.slotProgress?.['1']).toEqual({
      unlocked: true,
      completedCount: 1,
      variationIndex: 1,
      completedVariations: [0],
    });
    expect(migrated.slotProgress?.['2']?.unlocked).toBe(true);
    expect(migrated.slotProgress?.['2']?.completedCount).toBe(0);

    // Slot 59 completed variation 0 -> unlocks slot 60, picks variation 1
    expect(migrated.slotProgress?.['59']).toEqual({
      unlocked: true,
      completedCount: 1,
      variationIndex: 1,
      completedVariations: [0],
    });
    expect(migrated.slotProgress?.['60']?.unlocked).toBe(true);

    // Crucial: slot 264 and 265 MUST NOT be unlocked or marked solved from slot 59!
    expect(migrated.slotProgress?.['264']).toEqual({
      unlocked: false,
      completedCount: 0,
      variationIndex: 0,
      completedVariations: [],
    });
    expect(migrated.slotProgress?.['265']).toEqual({
      unlocked: false,
      completedCount: 0,
      variationIndex: 0,
      completedVariations: [],
    });

    // Idempotent: calling migrateProfileToSlots again returns exact same reference
    const migratedAgain = migrateProfileToSlots(migrated, SAMPLE_CAMPAIGN, SAMPLE_JOURNEY);
    expect(migratedAgain).toBe(migrated);
  });

  it('picks first unlocked uncompleted slot or furthest unlocked slot for Continue Journey', () => {
    const slots = getCampaignSlots(SAMPLE_CAMPAIGN);
    let profile = migrateProfileToSlots(
      createDefaultProfile('wife'),
      SAMPLE_CAMPAIGN,
      SAMPLE_JOURNEY,
    );

    expect(getContinueJourneyTarget(slots, profile)?.levelIndex).toBe(1);
    expect(getFurthestUnlockedSlot(slots, profile)).toBe(1);

    // Win slot 1 -> unlocks slot 2; slot 2 is first unlocked uncompleted
    profile = recordSlotWin(
      profile,
      1,
      0,
      'magicsort_magicsort1_difficulty1-1',
      { moves: 4 },
      299,
      2,
    );
    expect(getContinueJourneyTarget(slots, profile)?.levelIndex).toBe(2);
    expect(getFurthestUnlockedSlot(slots, profile)).toBe(2);

    // Win slot 2 (single seed) -> stays at variation 0, unlocks slot 3 (if present in slots; in sample slots next is 59)
    // Mark all slots in sample unlocked & completed to test fallback to furthest unlocked
    for (const s of slots) {
      profile = recordSlotWin(profile, s.levelIndex, 0, s.seeds[0]!, { moves: 5 }, 265, s.seeds.length);
    }
    expect(getFurthestUnlockedSlot(slots, profile)).toBe(265);
    expect(getContinueJourneyTarget(slots, profile)?.levelIndex).toBe(265);
  });

  it('rotates on win and fail for multi-seed slots and never rotates single-seed slots', () => {
    const slots = getCampaignSlots(SAMPLE_CAMPAIGN);
    const slot2 = slots.find((s) => s.levelIndex === 2)!;
    const slot59 = slots.find((s) => s.levelIndex === 59)!;

    let profile = migrateProfileToSlots(
      createDefaultProfile('wife'),
      SAMPLE_CAMPAIGN,
      SAMPLE_JOURNEY,
    );

    // Fail slot 59 at variation 0 -> rotates to 1
    profile = recordSlotFail(profile, 59, 0, slot59.seeds.length);
    expect(getSlotVariationIndex(slot59, profile)).toBe(1);
    expect(getSlotSeedId(slot59, profile)).toBe('paywallms_paywallms59_difficulty5-29');

    // Win slot 59 at variation 1 -> rotates to 2 and unlocks 60
    profile = recordSlotWin(
      profile,
      59,
      1,
      'paywallms_paywallms59_difficulty5-29',
      { moves: 12 },
      265,
      slot59.seeds.length,
    );
    expect(getSlotVariationIndex(slot59, profile)).toBe(2);
    expect(profile.slotProgress?.['60']?.unlocked).toBe(true);

    // Fail single-seed slot 2 -> stays 0
    profile = recordSlotFail(profile, 2, 0, slot2.seeds.length);
    expect(getSlotVariationIndex(slot2, profile)).toBe(0);
  });
});

describe('difficulty parsing', () => {
  it('parses difficulty tuples from level id', () => {
    expect(parseDifficultyFromId('v3magicsort_v3magicsort9_difficulty1-11')).toEqual([1, 11]);
    expect(parseDifficultyFromId('no_diff')).toBeNull();
  });
});

describe('daily catalog and browser helpers', () => {
  const dailyConfig: DailyConfig = {
    playOnDurationInSeconds: 60,
    tutorial_level: {
      levelDuration: 180,
      seeds: ['daily_daily16_difficulty1-10'],
      emptyBottleCount: 3,
      filledBottleCount: 4,
    },
    currentMonthDailyLevels: [
      {
        dayIndex: 1,
        levelDuration: 130,
        seeds: ['daily_daily34_difficulty4-5', 'daily_daily34_difficulty4-4'],
        emptyBottleCount: 2,
        filledBottleCount: 5,
      },
    ],
    previousMonthDailyLevels: [
      {
        dayIndex: 1,
        levelDuration: 110,
        seeds: ['daily_daily50_difficulty2-1'],
        emptyBottleCount: 2,
        filledBottleCount: 4,
      },
    ],
  };

  const coverage: CoverageManifest = {
    counts: {
      totalExtracted: 9,
      inScope: 9,
      journey: 5,
      journeyMain: 3,
      journeyVariants: 2,
      daily: 4,
      sharedBetweenJourneyAndDaily: 0,
      deferred: 0,
    },
    inScope: {
      'magicsort_magicsort1_difficulty1-1': { mode: 'journey', number: '1', source: 'campaign' },
      'magicsort_magicsort2_difficulty1-1': { mode: 'journey', number: '2', source: 'campaign' },
      'paywallms_paywallms59_difficulty5-30': { mode: 'journey', number: '59', source: 'campaign' },
      'paywallms_paywallms59_difficulty5-28': { mode: 'journey', number: '59.b', source: 'variant' },
      'paywallms_paywallms59_difficulty5-29': { mode: 'journey', number: '264', source: 'campaign' },
      'daily_daily16_difficulty1-10': { mode: 'daily', section: 'tutorial', dayIndex: null },
      'daily_daily34_difficulty4-5': { mode: 'daily', section: 'currentMonth', dayIndex: 1 },
      'daily_daily34_difficulty4-4': { mode: 'daily', section: 'currentMonth', dayIndex: 1 },
      'daily_daily50_difficulty2-1': { mode: 'daily', section: 'previousMonth', dayIndex: 1 },
    },
    deferred: [],
  };

  it('builds daily catalog and advances sequentially', () => {
    const catalog = buildDailyCatalog(dailyConfig, coverage);
    expect(catalog.tutorial?.id).toBe('daily_daily16_difficulty1-10');
    expect(catalog.allSeeds.map((s) => s.id)).toEqual([
      'daily_daily16_difficulty1-10',
      'daily_daily34_difficulty4-5',
      'daily_daily34_difficulty4-4',
      'daily_daily50_difficulty2-1',
    ]);
    expect(getNextDailySeed(catalog, 'daily_daily34_difficulty4-5')?.id).toBe(
      'daily_daily34_difficulty4-4',
    );
  });

  it('builds browser list and matches mechanic filters', () => {
    const catalog = buildDailyCatalog(dailyConfig, coverage);
    const items = buildBrowserLevelList(SAMPLE_JOURNEY, catalog, coverage);
    expect(items).toHaveLength(9);

    const mechMap = new Map<string, LevelMechanicFlags>([
      [
        'paywallms_paywallms59_difficulty5-30',
        { hidden: true, tall: false, curtain: true, clay: false, plaster: false },
      ],
    ]);
    const item59 = items.find((i) => i.id === 'paywallms_paywallms59_difficulty5-30')!;
    const dailyItem = items.find((i) => i.id === 'daily_daily34_difficulty4-5')!;

    expect(matchesMechanicFilter(item59, 'curtain', mechMap)).toBe(true);
    expect(matchesMechanicFilter(item59, 'clay', mechMap)).toBe(false);
    expect(matchesMechanicFilter(dailyItem, 'tall', mechMap)).toBe(true);
  });

  it('validates against generated data/levels JSON if present', () => {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const levelsDir = path.resolve(currentDir, '../../../data/levels');
    if (!fs.existsSync(path.join(levelsDir, 'coverage.json'))) {
      return;
    }
    const realJourney = JSON.parse(
      fs.readFileSync(path.join(levelsDir, 'journey.json'), 'utf8'),
    ) as JourneyEntry[];
    const realDaily = JSON.parse(
      fs.readFileSync(path.join(levelsDir, 'daily.json'), 'utf8'),
    ) as DailyConfig;
    const realCampaign = JSON.parse(
      fs.readFileSync(path.join(levelsDir, 'campaign-original.json'), 'utf8'),
    ) as CampaignOriginalConfig;
    const realCoverage = JSON.parse(
      fs.readFileSync(path.join(levelsDir, 'coverage.json'), 'utf8'),
    ) as CoverageManifest;

    const catalog = buildDailyCatalog(realDaily, realCoverage);
    const browser = buildBrowserLevelList(realJourney, catalog, realCoverage);

    expect(browser.length).toBe(Object.keys(realCoverage.inScope).length);
    expect(realJourney.length).toBe(realCoverage.counts.journey);
    expect(catalog.allSeeds.length).toBe(realCoverage.counts.daily);

    const slots = getCampaignSlots(realCampaign);
    expect(slots.length).toBe(realCampaign.levelConfigModels.length);
    expect(slots[0]?.levelIndex).toBe(1);

    // Real data shared-seed check: solving slot 59 canonical LId must not unlock 264/265
    const r1 = {
      ...createDefaultProfile('real_test'),
      solved: {
        'paywallms_paywallms59_difficulty5-30': {
          bestMoves: 20,
          solvedAt: '2026-05-01T00:00:00.000Z',
        },
      },
    };
    const migrated = migrateProfileToSlots(r1, realCampaign, realJourney);
    expect(migrated.slotProgress?.['59']?.completedCount).toBe(1);
    expect(migrated.slotProgress?.['60']?.unlocked).toBe(true);
    expect(migrated.slotProgress?.['264']?.unlocked).toBe(false);
    expect(migrated.slotProgress?.['265']?.unlocked).toBe(false);

    // Merged campaign (299 campaign + 60 daily = 359 slots)
    const mergedPath = path.join(levelsDir, 'campaign.json');
    if (fs.existsSync(mergedPath)) {
      const realMerged = JSON.parse(
        fs.readFileSync(mergedPath, 'utf8'),
      ) as MergedCampaignConfig;
      const mergedSlots = getCampaignSlots(realMerged);
      expect(mergedSlots).toHaveLength(359);
      expect(mergedSlots.filter((s) => s.source === 'campaign')).toHaveLength(299);
      expect(mergedSlots.filter((s) => s.source === 'daily')).toHaveLength(60);
      expect(mergedSlots[0]?.key).toBe('1');
      expect(mergedSlots[0]?.levelIndex).toBe(1);

      // Completing slot 12 unlocks slot 13 (key "d0", daily tutorial), and completing d0 unlocks "13"
      let mergedProfile = migrateProfileToSlots(
        createDefaultProfile('merged_test'),
        realMerged,
        realJourney,
      );
      expect(mergedProfile.schemaVersion).toBe(3);
      expect(mergedProfile.slotProgress?.['1']?.unlocked).toBe(true);
      expect(mergedProfile.slotProgress?.['d0']?.unlocked).toBe(false);

      const slot12Idx = mergedSlots.findIndex((s) => s.key === '12');
      const slot12 = mergedSlots[slot12Idx]!;
      const after12 = mergedSlots[slot12Idx + 1]!;
      expect(after12.key).toBe('d0');

      // Fail on slot 12 rotates its variation silently without unlocking d0
      mergedProfile = recordSlotFail(mergedProfile, slot12.key, 0, slot12.seeds.length);
      expect(getSlotVariationIndex(slot12, mergedProfile)).toBe(1);
      expect(mergedProfile.slotProgress?.['d0']?.unlocked).toBe(false);

      // Completing any variation of slot 12 unlocks d0 and rotates slot 12
      mergedProfile = recordSlotWin(
        mergedProfile,
        slot12.key,
        1,
        slot12.seeds[1]!,
        { moves: 14 },
        after12.key,
        slot12.seeds.length,
      );
      expect(mergedProfile.slotProgress?.['d0']?.unlocked).toBe(true);
      expect(getSlotVariationIndex(slot12, mergedProfile)).toBe(2);
    }
  });
});
