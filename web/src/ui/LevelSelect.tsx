import { useEffect, useMemo, useRef, useState } from 'react';
import {
  findCampaignSlot,
  getFurthestUnlockedSlot,
  getSlotSeedId,
  getSlotVariationIndex,
  isSlotCompleted,
  isSlotUnlocked,
  type CampaignSlot,
} from '../levels/campaign';
import { loadLevelById } from '../levels/loader';
import type { ProfilePayload } from '../persistence/types';
import {
  BottleSilhouette,
  extractSilhouetteData,
  type BottleSilhouetteData,
} from './BottleSilhouette';

export interface LevelSelectProps {
  slots: CampaignSlot[];
  profile: ProfilePayload;
  continueSlotIndex: number | null;
  onSelectSlot: (slot: CampaignSlot, variationIndex: number, seedId: string) => void;
  onBack: () => void;
}

const ROW_HEIGHT = 104;
const OVERSCAN_ROWS = 4;

const silhouetteCache = new Map<string, BottleSilhouetteData>();
const inFlightSilhouettes = new Map<string, Promise<void>>();

function LockIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <rect
        x="3"
        y="7.2"
        width="10"
        height="7"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M5.2 7.2V5a2.8 2.8 0 0 1 5.6 0v2.2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function LevelSelect({
  slots,
  profile,
  continueSlotIndex,
  onSelectSlot,
  onBack,
}: LevelSelectProps) {
  const clearedCount = useMemo(
    () => slots.filter((slot) => isSlotCompleted(slot, profile)).length,
    [slots, profile],
  );

  const furthestUnlocked = useMemo(
    () => getFurthestUnlockedSlot(slots, profile),
    [slots, profile],
  );

  const [jumpQuery, setJumpQuery] = useState('');
  const [highlightedSlot, setHighlightedSlot] = useState<number | null>(null);
  const [previewTick, setPreviewTick] = useState(0);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const hasAutoScrolledRef = useRef(false);
  const [viewportHeight, setViewportHeight] = useState(520);
  const [scrollTop, setScrollTop] = useState(0);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) {
      return;
    }
    const updateSize = () => {
      if (el.clientHeight > 0) {
        setViewportHeight(el.clientHeight);
      }
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Auto-scroll to furthest unlocked slot when Journey opens
  useEffect(() => {
    if (hasAutoScrolledRef.current || slots.length === 0) {
      return;
    }
    const el = viewportRef.current;
    if (!el) {
      return;
    }
    hasAutoScrolledRef.current = true;
    const targetIdx = slots.findIndex((s) => s.levelIndex === furthestUnlocked);
    if (targetIdx >= 0) {
      const measuredH = el.clientHeight > 0 ? el.clientHeight : viewportHeight;
      const top = Math.max(
        0,
        targetIdx * ROW_HEIGHT - Math.max(0, (measuredH - ROW_HEIGHT) * 0.4),
      );
      el.scrollTop = top;
      setScrollTop(top);
    }
  }, [slots, furthestUnlocked, viewportHeight]);

  const totalRows = slots.length;
  const totalHeight = totalRows * ROW_HEIGHT;

  const startRow = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN_ROWS);
  const endRow = Math.min(
    totalRows,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN_ROWS,
  );

  const visibleSlots = useMemo(
    () => slots.slice(startRow, endRow),
    [slots, startRow, endRow],
  );

  // Lazy-load bottle silhouettes for visible cards
  useEffect(() => {
    let cancelled = false;
    const neededIds: string[] = [];

    for (const slot of visibleSlots) {
      const seedId = getSlotSeedId(slot, profile) ?? slot.seeds[0];
      if (!seedId) continue;
      if (!silhouetteCache.has(seedId) && !inFlightSilhouettes.has(seedId)) {
        neededIds.push(seedId);
      }
    }

    if (neededIds.length === 0) {
      return;
    }

    for (const seedId of neededIds) {
      const promise = loadLevelById(seedId)
        .then((level) => {
          silhouetteCache.set(seedId, extractSilhouetteData(level));
          if (!cancelled) {
            setPreviewTick((v) => v + 1);
          }
        })
        .catch(() => {
          // Ignore transient fetch errors so card stays cleanly with skeleton
        })
        .finally(() => {
          inFlightSilhouettes.delete(seedId);
        });
      inFlightSilhouettes.set(seedId, promise);
    }

    return () => {
      cancelled = true;
    };
  }, [visibleSlots, profile]);

  function handleJump(e: React.FormEvent) {
    e.preventDefault();
    const match = findCampaignSlot(slots, jumpQuery);
    if (!match) {
      return;
    }
    setHighlightedSlot(match.levelIndex);
    const idx = slots.findIndex((item) => item.levelIndex === match.levelIndex);
    if (idx >= 0 && viewportRef.current) {
      const top = Math.max(0, idx * ROW_HEIGHT - ROW_HEIGHT * 0.5);
      viewportRef.current.scrollTo({
        top,
        behavior: 'smooth',
      });
    }
  }

  return (
    <div className="screen-full">
      <div className="top-bar journey-header">
        <div className="top-bar-left journey-header-left">
          <button
            type="button"
            className="btn btn-ghost journey-back-btn"
            onClick={onBack}
          >
            ← Back
          </button>
          <div className="journey-title-block">
            <h2 className="top-bar-title">Journey</h2>
            <div className="journey-header-sub">
              {clearedCount.toLocaleString()} / {slots.length.toLocaleString()} cleared
            </div>
          </div>
        </div>

        <form className="journey-jump-form" onSubmit={handleJump}>
          <input
            type="text"
            inputMode="numeric"
            className="input journey-jump-input"
            value={jumpQuery}
            onChange={(e) => setJumpQuery(e.target.value)}
            placeholder={`# 1–${slots.length}`}
            aria-label="Jump to level"
          />
          <button type="submit" className="btn btn-secondary journey-jump-btn">
            Jump
          </button>
        </form>
      </div>

      <div
        ref={viewportRef}
        className="virtual-viewport"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        data-testid="journey-virtual-grid"
        data-preview-tick={previewTick}
      >
        <div style={{ position: 'relative', height: totalHeight, width: '100%' }}>
          {visibleSlots.map((slot, offset) => {
            const rowIndex = startRow + offset;
            const unlocked = isSlotUnlocked(slot, profile);
            const completed = isSlotCompleted(slot, profile);
            const varIdx = getSlotVariationIndex(slot, profile);
            const seedId = getSlotSeedId(slot, profile) ?? slot.seeds[0] ?? '';
            const silhouette = seedId ? (silhouetteCache.get(seedId) ?? null) : null;
            const isCurrent = slot.levelIndex === continueSlotIndex;
            const isHighlighted = slot.levelIndex === highlightedSlot;

            const classes = [
              'journey-tile',
              'journey-wide-card',
              completed ? 'solved' : '',
              !unlocked ? 'locked' : '',
              isCurrent ? 'current' : '',
              isHighlighted ? 'highlighted' : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <button
                key={slot.key}
                type="button"
                disabled={!unlocked}
                aria-disabled={!unlocked}
                data-slot-key={slot.key}
                data-slot-index={slot.levelIndex}
                className={classes}
                style={{
                  position: 'absolute',
                  top: rowIndex * ROW_HEIGHT,
                  left: 0,
                  right: 0,
                  height: ROW_HEIGHT - 10,
                }}
                onClick={() => {
                  if (!unlocked || !seedId) return;
                  onSelectSlot(slot, varIdx, seedId);
                }}
              >
                <div className="journey-card-left">
                  <div className="journey-card-title-row">
                    <span className="journey-card-num">Level {slot.levelIndex}</span>
                    {slot.isTutorial ? (
                      <span className="badge badge-tutorial">Tutorial</span>
                    ) : null}
                    {slot.isSuperHard ? (
                      <span className="badge badge-superhard">Super Hard</span>
                    ) : slot.isHard ? (
                      <span className="badge badge-hard">Hard</span>
                    ) : null}
                  </div>
                </div>

                <div className="journey-card-preview">
                  <BottleSilhouette data={silhouette} locked={!unlocked} />
                </div>

                <div className="journey-card-status">
                  {!unlocked ? (
                    <span className="status-pill status-locked" aria-label="Locked">
                      <LockIcon />
                      <span>Locked</span>
                    </span>
                  ) : completed ? (
                    <span className="status-pill status-completed" aria-label="Completed">
                      <span aria-hidden="true">✓</span>
                      <span>Done</span>
                    </span>
                  ) : isCurrent ? (
                    <span className="status-pill status-next">Play</span>
                  ) : (
                    <span className="status-pill status-unlocked">Play</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
