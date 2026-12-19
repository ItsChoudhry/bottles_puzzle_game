import {
  normalizeCompletedVariations,
  recordSlotFail,
  recordSlotWin,
  sanitizeSlotProgress,
  type SlotWinStats,
} from '../persistence/localStorageRepository';
import type { ProfilePayload, SlotProgress } from '../persistence/types';
import type {
  CampaignOriginalConfig,
  CoverageManifest,
  DailyConfig,
  JourneyEntry,
  LevelIndexBundle,
  LevelMechanicFlags,
  MechanicFilter,
  MergedCampaignConfig,
} from './loader';
import { getPoolFromLevelId } from './loader';

export { recordSlotFail, recordSlotWin, type SlotWinStats };

export interface CampaignSlot {
  key: string;
  levelOrder: string;
  levelIndex: number;
  source: 'campaign' | 'daily';
  originalIndex?: number;
  dailyLabel?: string;
  seeds: string[];
  isHard: boolean;
  isSuperHard: boolean;
  isTutorial: boolean;
  isDailyTutorial?: boolean;
}

export interface DailySeedItem {
  id: string;
  section: 'tutorial' | 'currentMonth' | 'previousMonth';
  dayIndex: number | null;
  seedIndex: number;
  levelDuration: number;
  emptyBottleCount: number;
  filledBottleCount: number;
  sharedJourneyNumber: string | null;
  label: string;
}

export interface DailyDayGroup {
  dayIndex: number;
  levelDuration: number;
  emptyBottleCount: number;
  filledBottleCount: number;
  seeds: DailySeedItem[];
}

export interface DailyCatalog {
  tutorial: DailySeedItem | null;
  currentMonth: DailyDayGroup[];
  previousMonth: DailyDayGroup[];
  allSeeds: DailySeedItem[];
}

export interface BrowserLevelItem {
  id: string;
  mode: 'journey' | 'daily';
  journeyNumber: string | null;
  isVariant: boolean;
  isHard: boolean;
  isSuperHard: boolean;
  isTutorial: boolean;
  dailyLabel: string | null;
  pool: string;
}

export function parseJourneySlotNumber(numberStr: string): number {
  const dot = numberStr.indexOf('.');
  const head = dot >= 0 ? numberStr.slice(0, dot) : numberStr;
  const parsed = Number.parseInt(head, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isLevelIndexBundle(
  input: LevelIndexBundle | MergedCampaignConfig | CampaignOriginalConfig,
): input is LevelIndexBundle {
  return 'campaignOriginal' in input;
}

function isMergedCampaignConfig(
  input: LevelIndexBundle | MergedCampaignConfig | CampaignOriginalConfig,
): input is MergedCampaignConfig {
  return 'slots' in input && Array.isArray((input as MergedCampaignConfig).slots);
}

export function getCampaignSlots(
  input: LevelIndexBundle | MergedCampaignConfig | CampaignOriginalConfig,
): CampaignSlot[] {
  if (isLevelIndexBundle(input) && input.campaign && Array.isArray(input.campaign.slots) && input.campaign.slots.length > 0) {
    return getCampaignSlots(input.campaign);
  }
  if (isMergedCampaignConfig(input)) {
    return [...input.slots]
      .sort((a, b) => a.number - b.number)
      .map((s) => ({
        key: s.key,
        levelOrder: s.source === 'daily' ? `daily_${s.key}` : `level_${s.originalIndex ?? s.key}`,
        levelIndex: s.number,
        source: s.source,
        originalIndex: s.originalIndex,
        dailyLabel: s.dailyLabel,
        seeds: [...s.seeds],
        isHard: Boolean(s.isHard),
        isSuperHard: Boolean(s.isSuperHard),
        isTutorial: Boolean(s.isTutorial || s.isDailyTutorial),
        isDailyTutorial: Boolean(s.isDailyTutorial),
      }));
  }
  const campaignOriginal = isLevelIndexBundle(input)
    ? input.campaignOriginal
    : input;
  const models = campaignOriginal.levelConfigModels ?? [];
  return [...models]
    .sort((a, b) => a.levelIndex - b.levelIndex)
    .map((m) => ({
      key: String(m.levelIndex),
      levelOrder: m.levelOrder,
      levelIndex: m.levelIndex,
      source: 'campaign' as const,
      originalIndex: m.levelIndex,
      seeds: [...m.seeds],
      isHard: Boolean(m.isHard),
      isSuperHard: Boolean(m.isSuperHard),
      isTutorial: Boolean(m.isTutorial),
    }));
}

function resolveSlotKey(slotOrKey: CampaignSlot | string | number): string {
  if (typeof slotOrKey === 'object' && slotOrKey !== null) {
    return slotOrKey.key;
  }
  return String(slotOrKey);
}

function isInitialSlot(slotOrKey: CampaignSlot | string | number): boolean {
  if (typeof slotOrKey === 'object' && slotOrKey !== null) {
    return slotOrKey.levelIndex === 1 || slotOrKey.key === '1';
  }
  return slotOrKey === 1 || slotOrKey === '1';
}

export function getSlotProgress(
  slotOrKey: CampaignSlot | string | number,
  profile: ProfilePayload,
): SlotProgress {
  const key = resolveSlotKey(slotOrKey);
  const existing = profile.slotProgress?.[key];
  if (existing) {
    return existing;
  }
  return {
    unlocked: isInitialSlot(slotOrKey),
    completedCount: 0,
    variationIndex: 0,
    completedVariations: [],
  };
}

export function isSlotUnlocked(
  slotOrKey: CampaignSlot | string | number,
  profile: ProfilePayload,
): boolean {
  const key = resolveSlotKey(slotOrKey);
  const existing = profile.slotProgress?.[key];
  if (existing) {
    return Boolean(existing.unlocked) || isInitialSlot(slotOrKey);
  }
  return isInitialSlot(slotOrKey);
}

export function isSlotCompleted(
  slotOrKey: CampaignSlot | string | number,
  profile: ProfilePayload,
): boolean {
  const key = resolveSlotKey(slotOrKey);
  const existing = profile.slotProgress?.[key];
  if (!existing) {
    return false;
  }
  return existing.completedCount > 0 || existing.completedVariations.length > 0;
}

export function getSlotVariationIndex(
  slot: CampaignSlot,
  profile: ProfilePayload,
): number {
  if (slot.seeds.length <= 1) {
    return 0;
  }
  const raw = profile.slotProgress?.[slot.key]?.variationIndex ?? 0;
  if (!Number.isFinite(raw)) {
    return 0;
  }
  const idx = Math.floor(raw);
  return ((idx % slot.seeds.length) + slot.seeds.length) % slot.seeds.length;
}

export function getSlotSeedId(
  slot: CampaignSlot,
  profile: ProfilePayload,
): string | null {
  if (slot.seeds.length === 0) {
    return null;
  }
  const varIdx = getSlotVariationIndex(slot, profile);
  return slot.seeds[varIdx] ?? slot.seeds[0] ?? null;
}

export function findCampaignSlot(
  slots: CampaignSlot[],
  rawQuery: string,
): CampaignSlot | null {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return null;
  }
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(num)) {
    return null;
  }
  return slots.find((s) => s.levelIndex === num) ?? null;
}

export function getFurthestUnlockedSlot(
  slots: CampaignSlot[],
  profile: ProfilePayload,
): number {
  if (slots.length === 0) {
    return 0;
  }
  let highest = slots[0]!.levelIndex;
  for (const slot of slots) {
    if (isSlotUnlocked(slot, profile) && slot.levelIndex > highest) {
      highest = slot.levelIndex;
    }
  }
  return highest;
}

export function getContinueJourneyTarget(
  slots: CampaignSlot[],
  profile: ProfilePayload,
): CampaignSlot | null {
  if (slots.length === 0) {
    return null;
  }
  const firstUnlockedUncompleted = slots.find(
    (slot) =>
      isSlotUnlocked(slot, profile) &&
      !isSlotCompleted(slot, profile),
  );
  if (firstUnlockedUncompleted) {
    return firstUnlockedUncompleted;
  }
  const furthestIdx = getFurthestUnlockedSlot(slots, profile);
  return (
    slots.find((slot) => slot.levelIndex === furthestIdx) ??
    slots[slots.length - 1] ??
    null
  );
}

export function migrateProfileToSlots(
  profile: ProfilePayload,
  campaignConfig: LevelIndexBundle | MergedCampaignConfig | CampaignOriginalConfig,
  journeyEntries: JourneyEntry[],
): ProfilePayload {
  const slots = getCampaignSlots(campaignConfig);
  const hasDailySlots = slots.some((s) => s.source === 'daily');
  const targetSchemaVersion = hasDailySlots ? 3 : 2;

  if (slots.length === 0) {
    if ((profile.schemaVersion ?? 1) >= targetSchemaVersion && profile.slotProgress) {
      return profile;
    }
    return {
      ...profile,
      schemaVersion: Math.max(profile.schemaVersion ?? 1, targetSchemaVersion),
      slotProgress: sanitizeSlotProgress(profile.slotProgress),
    };
  }

  const firstSlotKey = slots[0]!.key;
  const hasAllSlots =
    Boolean(profile.slotProgress) &&
    slots.every((s) => Boolean(profile.slotProgress?.[s.key]));

  if ((profile.schemaVersion ?? 1) >= targetSchemaVersion && hasAllSlots) {
    return profile;
  }

  const needsSolvedAttribution =
    (profile.schemaVersion ?? 1) < targetSchemaVersion ||
    !profile.slotProgress ||
    !profile.slotProgress[firstSlotKey] ||
    !hasAllSlots;

  const hadPriorEntry = new Set(Object.keys(profile.slotProgress ?? {}));
  const nextSlotProgress = sanitizeSlotProgress(profile.slotProgress);

  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i]!;
    const key = slot.key;
    const existing = nextSlotProgress[key];
    const isFirst = i === 0 || slot.levelIndex === 1;
    if (!existing) {
      nextSlotProgress[key] = {
        unlocked: isFirst,
        completedCount: 0,
        variationIndex: 0,
        completedVariations: [],
      };
    } else if (isFirst && !existing.unlocked) {
      nextSlotProgress[key] = {
        ...existing,
        unlocked: true,
      };
    }
  }

  if (needsSolvedAttribution) {
    const canonicalCampaignKeyByLevelId = new Map<string, string>();
    for (const entry of journeyEntries) {
      const slotNum = parseJourneySlotNumber(entry.number);
      if (slotNum > 0 && !canonicalCampaignKeyByLevelId.has(entry.id)) {
        canonicalCampaignKeyByLevelId.set(entry.id, String(slotNum));
      }
    }

    const slotByKey = new Map<string, CampaignSlot>(
      slots.map((s) => [s.key, s]),
    );
    const attributedBySlotKey = new Map<string, number[]>();

    for (const levelId of Object.keys(profile.solved ?? {})) {
      let targetSlotKey = canonicalCampaignKeyByLevelId.get(levelId);
      if (targetSlotKey === undefined) {
        const fallback = slots.find((s) => s.seeds.includes(levelId));
        targetSlotKey = fallback?.key;
      }
      if (targetSlotKey === undefined) {
        continue;
      }
      const slot = slotByKey.get(targetSlotKey);
      if (!slot) {
        continue;
      }
      const seedIdx = slot.seeds.indexOf(levelId);
      if (seedIdx < 0) {
        continue;
      }
      const list = attributedBySlotKey.get(targetSlotKey);
      if (list) {
        list.push(seedIdx);
      } else {
        attributedBySlotKey.set(targetSlotKey, [seedIdx]);
      }
    }

    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i]!;
      const key = slot.key;
      const attributed = attributedBySlotKey.get(key);
      if (attributed && attributed.length > 0) {
        const cur = nextSlotProgress[key]!;
        const mergedVariations = normalizeCompletedVariations([
          ...cur.completedVariations,
          ...attributed,
        ]);

        let nextVariationIndex = cur.variationIndex;
        if (slot.seeds.length <= 1) {
          nextVariationIndex = 0;
        } else if (!hadPriorEntry.has(key)) {
          const uncompleted = slot.seeds.findIndex(
            (_seed, idx) => !mergedVariations.includes(idx),
          );
          if (uncompleted >= 0) {
            nextVariationIndex = uncompleted;
          } else {
            const lastCompleted =
              mergedVariations[mergedVariations.length - 1] ?? 0;
            nextVariationIndex = (lastCompleted + 1) % slot.seeds.length;
          }
        }

        nextSlotProgress[key] = {
          unlocked: true,
          completedCount: Math.max(cur.completedCount, mergedVariations.length),
          variationIndex: nextVariationIndex,
          completedVariations: mergedVariations,
        };
      }

      const finalSlot = nextSlotProgress[key]!;
      const isCompleted =
        finalSlot.completedCount > 0 || finalSlot.completedVariations.length > 0;
      if (isCompleted) {
        const nextSlot = slots[i + 1];
        if (nextSlot) {
          const nextCur = nextSlotProgress[nextSlot.key]!;
          nextSlotProgress[nextSlot.key] = {
            ...nextCur,
            unlocked: true,
          };
        }
      }
    }
  }

  return {
    ...profile,
    schemaVersion: Math.max(profile.schemaVersion ?? 1, targetSchemaVersion),
    slotProgress: nextSlotProgress,
  };
}

export function buildDailyCatalog(
  dailyConfig: DailyConfig,
  coverage?: CoverageManifest,
): DailyCatalog {
  const sharedMap = dailyConfig.sharedWithJourney ?? {};
  const seenIds = new Set<string>();
  const allSeeds: DailySeedItem[] = [];

  function resolveSharedJourney(id: string): string | null {
    const fromCov = coverage?.inScope[id]?.sharedJourneyNumber ?? null;
    return fromCov ?? sharedMap[id] ?? null;
  }

  let tutorial: DailySeedItem | null = null;
  const tut = dailyConfig.tutorial_level;
  if (tut && Array.isArray(tut.seeds) && tut.seeds.length > 0) {
    const id = tut.seeds[0]!;
    tutorial = {
      id,
      section: 'tutorial',
      dayIndex: null,
      seedIndex: 0,
      levelDuration: tut.levelDuration,
      emptyBottleCount: tut.emptyBottleCount,
      filledBottleCount: tut.filledBottleCount,
      sharedJourneyNumber: resolveSharedJourney(id),
      label: 'Daily Tutorial',
    };
    seenIds.add(id);
    allSeeds.push(tutorial);
  }

  function mapMonth(
    levels: DailyConfig['currentMonthDailyLevels'],
    section: 'currentMonth' | 'previousMonth',
  ): DailyDayGroup[] {
    const monthPrefix = section === 'currentMonth' ? 'Day' : 'Prev Day';
    return levels.map((day, idx) => {
      const dayIndex = day.dayIndex ?? idx + 1;
      const seeds: DailySeedItem[] = day.seeds.map((id, seedIndex) => {
        const item: DailySeedItem = {
          id,
          section,
          dayIndex,
          seedIndex,
          levelDuration: day.levelDuration,
          emptyBottleCount: day.emptyBottleCount,
          filledBottleCount: day.filledBottleCount,
          sharedJourneyNumber: resolveSharedJourney(id),
          label: `${monthPrefix} ${dayIndex}${day.seeds.length > 1 ? ` · #${seedIndex + 1}` : ''}`,
        };
        if (!seenIds.has(id)) {
          seenIds.add(id);
          allSeeds.push(item);
        }
        return item;
      });

      return {
        dayIndex,
        levelDuration: day.levelDuration,
        emptyBottleCount: day.emptyBottleCount,
        filledBottleCount: day.filledBottleCount,
        seeds,
      };
    });
  }

  const currentMonth = mapMonth(
    dailyConfig.currentMonthDailyLevels ?? [],
    'currentMonth',
  );
  const previousMonth = mapMonth(
    dailyConfig.previousMonthDailyLevels ?? [],
    'previousMonth',
  );

  return { tutorial, currentMonth, previousMonth, allSeeds };
}

export function getNextDailySeed(
  catalog: DailyCatalog,
  currentId: string,
): DailySeedItem | null {
  const idx = catalog.allSeeds.findIndex((s) => s.id === currentId);
  if (idx < 0 || idx + 1 >= catalog.allSeeds.length) {
    return null;
  }
  return catalog.allSeeds[idx + 1] ?? null;
}

export function parseDifficultyFromId(id: string): [number, number] | null {
  const match = /difficulty(\d+)-(\d+)$/.exec(id);
  if (!match) {
    return null;
  }
  return [Number.parseInt(match[1]!, 10), Number.parseInt(match[2]!, 10)];
}

/**
 * Returns the lowest-difficulty seed for the campaign slot containing `currentLevelId`,
 * or null if no easier alternative exists.
 */
export function getEasierSeedForLevel(
  campaignOriginal: CampaignOriginalConfig,
  journeyEntries: JourneyEntry[],
  currentLevelId: string,
  inScopeIds?: Record<string, unknown>,
): string | null {
  let slotModel = campaignOriginal.levelConfigModels.find((m) =>
    m.seeds.includes(currentLevelId),
  );

  if (!slotModel) {
    const journeyMatch = journeyEntries.find((e) => e.id === currentLevelId);
    if (journeyMatch) {
      const slotNum = parseJourneySlotNumber(journeyMatch.number);
      slotModel = campaignOriginal.levelConfigModels.find(
        (m) => m.levelIndex === slotNum,
      );
    }
  }

  if (!slotModel || slotModel.seeds.length <= 1) {
    return null;
  }

  const candidates = inScopeIds
    ? slotModel.seeds.filter((seed) =>
        Object.prototype.hasOwnProperty.call(inScopeIds, seed),
      )
    : slotModel.seeds;

  if (candidates.length <= 1) {
    return null;
  }

  let bestSeed = candidates[candidates.length - 1]!;
  let bestDiff = parseDifficultyFromId(bestSeed);

  for (let i = candidates.length - 2; i >= 0; i -= 1) {
    const candidate = candidates[i]!;
    const diff = parseDifficultyFromId(candidate);
    if (!bestDiff && diff) {
      bestDiff = diff;
      bestSeed = candidate;
      continue;
    }
    if (diff && bestDiff) {
      if (
        diff[0] < bestDiff[0] ||
        (diff[0] === bestDiff[0] && diff[1] < bestDiff[1])
      ) {
        bestDiff = diff;
        bestSeed = candidate;
      }
    }
  }

  return bestSeed !== currentLevelId ? bestSeed : null;
}

export function buildBrowserLevelList(
  journeyEntries: JourneyEntry[],
  dailyCatalog: DailyCatalog,
  coverage: CoverageManifest,
): BrowserLevelItem[] {
  const journeyById = new Map<string, JourneyEntry>();
  for (const entry of journeyEntries) {
    journeyById.set(entry.id, entry);
  }

  const dailyById = new Map<string, DailySeedItem>();
  for (const seed of dailyCatalog.allSeeds) {
    dailyById.set(seed.id, seed);
  }

  const items: BrowserLevelItem[] = [];
  for (const [id, cov] of Object.entries(coverage.inScope)) {
    const jEntry = journeyById.get(id);
    const dEntry = dailyById.get(id);
    items.push({
      id,
      mode: cov.mode,
      journeyNumber: jEntry?.number ?? cov.number ?? null,
      isVariant: jEntry?.source === 'variant' || cov.source === 'variant',
      isHard: jEntry?.isHard ?? false,
      isSuperHard: jEntry?.isSuperHard ?? false,
      isTutorial: jEntry?.isTutorial ?? false,
      dailyLabel: dEntry?.label ?? null,
      pool: getPoolFromLevelId(id),
    });
  }

  return items;
}

export function matchesMechanicFilter(
  item: BrowserLevelItem,
  filter: MechanicFilter,
  mechanicsMap: ReadonlyMap<string, LevelMechanicFlags>,
): boolean {
  if (filter === 'all') {
    return true;
  }
  const flags = mechanicsMap.get(item.id);
  if (flags) {
    return flags[filter];
  }
  // While full scan is still warming up, tall bottles is known for daily capacity=12
  if (filter === 'tall' && item.mode === 'daily') {
    return true;
  }
  return false;
}
