import type { CanonicalLevel } from '../engine/types';

export interface JourneyEntry {
  number: string;
  id: string;
  source: 'campaign' | 'variant';
  isHard: boolean;
  isSuperHard: boolean;
  isTutorial: boolean;
  extra: Record<string, unknown>;
}

export interface DailyConfigLevel {
  dayIndex?: number;
  levelDuration: number;
  seeds: string[];
  emptyBottleCount: number;
  filledBottleCount: number;
}

export interface DailyConfig {
  playOnDurationInSeconds: number;
  tutorial_level: DailyConfigLevel;
  currentMonthDailyLevels: DailyConfigLevel[];
  previousMonthDailyLevels: DailyConfigLevel[];
  sharedWithJourney?: Record<string, string>;
}

export interface CampaignConfigModel {
  levelOrder: string;
  levelIndex: number;
  seeds: string[];
  isHard: boolean;
  isSuperHard: boolean;
  isTutorial: boolean;
  [key: string]: unknown;
}

export interface CampaignOriginalConfig {
  levelConfigModels: CampaignConfigModel[];
}

export interface MergedCampaignSlotConfig {
  key: string;
  number: number;
  source: 'campaign' | 'daily';
  originalIndex?: number;
  dailyLabel?: string;
  seeds: string[];
  isHard: boolean;
  isSuperHard: boolean;
  isTutorial: boolean;
  isDailyTutorial?: boolean;
  size?: number;
  colours?: number;
  difficulty?: number;
}

export interface MergedCampaignConfig {
  description?: string;
  counts?: {
    total: number;
    campaign: number;
    daily: number;
  };
  slots: MergedCampaignSlotConfig[];
}

export interface CoverageEntry {
  mode: 'journey' | 'daily';
  number?: string;
  source?: 'campaign' | 'variant';
  section?: 'tutorial' | 'currentMonth' | 'previousMonth';
  dayIndex?: number | null;
  seedIndex?: number;
  levelDuration?: number;
  emptyBottleCount?: number;
  filledBottleCount?: number;
  sharedJourneyNumber?: string | null;
}

export interface CoverageManifest {
  counts: {
    totalExtracted: number;
    inScope: number;
    journey: number;
    journeyMain: number;
    journeyVariants: number;
    daily: number;
    sharedBetweenJourneyAndDaily: number;
    deferred: number;
  };
  inScope: Record<string, CoverageEntry>;
  deferred: string[];
}

export type MechanicFilter =
  | 'all'
  | 'hidden'
  | 'tall'
  | 'curtain'
  | 'clay'
  | 'plaster';

export interface LevelMechanicFlags {
  hidden: boolean;
  tall: boolean;
  curtain: boolean;
  clay: boolean;
  plaster: boolean;
}

export interface LevelIndexBundle {
  journey: JourneyEntry[];
  daily: DailyConfig;
  campaignOriginal: CampaignOriginalConfig;
  campaign: MergedCampaignConfig;
  coverage: CoverageManifest;
}

let bundlePromise: Promise<LevelIndexBundle> | null = null;
const levelCache = new Map<string, CanonicalLevel>();
const mechanicCache = new Map<string, LevelMechanicFlags>();

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to load ${url} (${res.status})`);
  }
  return (await res.json()) as T;
}

export async function loadLevelIndexBundle(): Promise<LevelIndexBundle> {
  if (!bundlePromise) {
    bundlePromise = Promise.all([
      fetchJson<JourneyEntry[]>('/data/levels/journey.json'),
      fetchJson<DailyConfig>('/data/levels/daily.json'),
      fetchJson<CampaignOriginalConfig>('/data/levels/campaign-original.json'),
      fetchJson<MergedCampaignConfig>('/data/levels/campaign.json'),
      fetchJson<CoverageManifest>('/data/levels/coverage.json'),
    ]).then(([journey, daily, campaignOriginal, campaign, coverage]) => ({
      journey,
      daily,
      campaignOriginal,
      campaign,
      coverage,
    }));
  }
  return bundlePromise;
}

export function extractMechanicsFromLevel(level: CanonicalLevel): LevelMechanicFlags {
  let hidden = false;
  let tall = false;
  let curtain = false;
  let clay = false;
  let plaster = false;

  for (const bottle of level.bottles) {
    if (bottle.capacity === 12) {
      tall = true;
    }
    for (const cell of bottle.cells) {
      if (cell !== null && (cell.hidden || cell.kind === 2)) {
        hidden = true;
      }
    }
    for (const obs of bottle.obstacles) {
      if (obs.type === 4) curtain = true;
      if (obs.type === 6) clay = true;
      if (obs.type === 7) plaster = true;
    }
  }

  return { hidden, tall, curtain, clay, plaster };
}

export function getCachedLevelMechanics(id: string): LevelMechanicFlags | undefined {
  return mechanicCache.get(id);
}

export async function loadLevelById(id: string): Promise<CanonicalLevel> {
  const cached = levelCache.get(id);
  if (cached) {
    return cached;
  }

  const { coverage } = await loadLevelIndexBundle();
  if (!Object.prototype.hasOwnProperty.call(coverage.inScope, id)) {
    throw new Error(`Level "${id}" is not in Release 1 scope.`);
  }

  const level = await fetchJson<CanonicalLevel>(
    `/data/levels/by-id/${encodeURIComponent(id)}.json`,
  );
  levelCache.set(id, level);
  mechanicCache.set(id, extractMechanicsFromLevel(level));
  return level;
}

export function getPoolFromLevelId(id: string): string {
  const idx = id.indexOf('_');
  return idx > 0 ? id.slice(0, idx) : id;
}

export async function scanInScopeMechanics(
  ids: string[],
  onProgress?: (scanned: number, total: number) => void,
  signal?: AbortSignal,
): Promise<Map<string, LevelMechanicFlags>> {
  const total = ids.length;
  let cursor = 0;
  let done = 0;
  const concurrency = 16;

  async function worker(): Promise<void> {
    while (cursor < ids.length) {
      if (signal?.aborted) {
        return;
      }
      const id = ids[cursor++];
      if (!id) {
        continue;
      }
      if (!mechanicCache.has(id)) {
        try {
          await loadLevelById(id);
        } catch {
          // Ignore individual fetch cancellation/failure
        }
      }
      done += 1;
      if (onProgress && (done % 40 === 0 || done === total)) {
        onProgress(done, total);
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, ids.length) }, () =>
    worker(),
  );
  await Promise.all(workers);
  return new Map(mechanicCache);
}

export function clearLevelLoaderCachesForTest(): void {
  bundlePromise = null;
  levelCache.clear();
  mechanicCache.clear();
}
