import { describe, expect, it } from 'vitest';
import type { BottleState } from '../engine/types';
import { computeBoardLayout } from './layout';
import { getMechanicHooks } from './mechanics/index';
import { getPaletteEntry, RELEASE_1_PALETTE, THEME } from './theme';

function makeBottle(
  index: number,
  x: number,
  y: number,
  capacity = 4,
  isExtra = false,
): BottleState {
  return {
    index,
    pos: { x, y, z: 0 },
    capacity,
    isExtra,
    isLongBottle: capacity === 12 && !isExtra,
    completed: false,
    hidesContents: false,
    cells: Array.from({ length: capacity }, () => null),
    cellOverlays: [],
    obstacles: [],
    overlay: null,
  };
}

describe('theme palette contract', () => {
  it('defines CI -1 and 0..11 with distinct symbols and valid hex colors', () => {
    const symbolIds = new Set<string>();
    expect(RELEASE_1_PALETTE[-1].symbolId).toBe('none');
    for (let ci = 0; ci <= 11; ci++) {
      const entry = getPaletteEntry(ci);
      expect(entry.ci).toBe(ci);
      expect(entry.primary).toMatch(/^#[0-9A-F]{6}$/i);
      expect(entry.highlight).toMatch(/^#[0-9A-F]{6}$/i);
      expect(entry.shadow).toMatch(/^#[0-9A-F]{6}$/i);
      expect(symbolIds.has(entry.symbolId)).toBe(false);
      symbolIds.add(entry.symbolId);
    }
    expect(getPaletteEntry(3).darkInkSymbol).toBe(true);
    expect(getPaletteEntry(5).darkInkSymbol).toBe(true);
    expect(getPaletteEntry(8).darkInkSymbol).toBe(true);
    expect(THEME.glass.corkColor).toBe(0xc28e5c);
  });
});

describe('board layout', () => {
  it('maps world +Y UP (largest P.y at top row), P.x ascending, and preserves BottleState.index', () => {
    // Intentionally supply bottles out of spatial order
    const bottles = [
      makeBottle(0, 3, -2), // bottom-right
      makeBottle(1, -3, 4), // top-left
      makeBottle(2, -3, -2.02), // bottom-left (within 0.05 epsilon of -2)
      makeBottle(3, 3, 4.03), // top-right (within 0.05 epsilon of 4)
    ];

    const layout = computeBoardLayout(bottles, 400, 600);
    expect(layout.rowCount).toBe(2);
    expect(layout.bottles.map((b) => b.index)).toEqual([0, 1, 2, 3]);

    // Top row: indices 1 (left) and 3 (right)
    // Bottom row: indices 2 (left) and 0 (right)
    expect(layout.orderedBottles.map((b) => b.index)).toEqual([1, 3, 2, 0]);

    const b0 = layout.bottles[0];
    const b1 = layout.bottles[1];
    const b2 = layout.bottles[2];
    const b3 = layout.bottles[3];

    // Top row has smaller screen Y than bottom row
    expect(b1.y).toBeLessThan(b2.y);
    expect(b3.y).toBeLessThan(b0.y);
    expect(b1.y).toBeCloseTo(b3.y, 1);
    expect(b2.y).toBeCloseTo(b0.y, 1);

    // Left bottles have smaller screen X than right bottles
    expect(b1.x).toBeLessThan(b3.x);
    expect(b2.x).toBeLessThan(b0.x);
  });

  it('fits 2 rows of 7 capacity=12 tall bottles cleanly on portrait mobile and landscape desktop', () => {
    const bottles: BottleState[] = [];
    let idx = 0;
    for (const y of [4, -4]) {
      for (let col = 0; col < 7; col++) {
        bottles.push(makeBottle(idx++, (col - 3) * 3, y, 12));
      }
    }

    for (const [vw, vh] of [
      [360, 640],
      [1280, 720],
    ]) {
      const layout = computeBoardLayout(bottles, vw, vh);
      expect(layout.hasTallBottles).toBe(true);
      expect(layout.bottles).toHaveLength(14);

      for (const b of layout.bottles) {
        expect(b.screenBounds.width).toBeGreaterThanOrEqual(24);
        expect(b.screenBounds.height).toBeGreaterThan(b.screenBounds.width * 2.8);
        expect(b.screenBounds.x).toBeGreaterThanOrEqual(0);
        expect(b.screenBounds.x + b.screenBounds.width).toBeLessThanOrEqual(vw);
        expect(b.screenBounds.y).toBeGreaterThanOrEqual(0);
        expect(b.screenBounds.y + b.screenBounds.height).toBeLessThanOrEqual(vh);
      }

      // Check zero vertical overlap between row 0 and row 1
      const topRowBottom = Math.max(
        ...layout.orderedBottles.slice(0, 7).map((b) => b.screenBounds.y + b.screenBounds.height),
      );
      const bottomRowTop = Math.min(
        ...layout.orderedBottles.slice(7, 14).map((b) => b.screenBounds.y),
      );
      expect(bottomRowTop - topRowBottom).toBeGreaterThanOrEqual(16);
    }
  });

  it('places extra bottles cleanly without moving, resizing, or reordering original bottles', () => {
    const base = [
      makeBottle(0, -3, 4),
      makeBottle(1, 0, 4),
      makeBottle(2, 3, 4),
      makeBottle(3, -3, -2),
      makeBottle(4, 0, -2),
      makeBottle(5, 3, -2),
    ];

    // 1. Landscape / wide viewport: extra fits inline to the right of the last original row
    const beforeWide = computeBoardLayout(base, 900, 650);
    const afterWide = computeBoardLayout([...base, makeBottle(6, 0, 0, 4, true)], 900, 650);

    expect(afterWide.bottles).toHaveLength(7);
    expect(afterWide.rowCount).toBe(2);
    expect(afterWide.baseBottleWidth).toBe(beforeWide.baseBottleWidth);
    for (let i = 0; i < 6; i++) {
      expect(afterWide.bottles[i].x).toBeCloseTo(beforeWide.bottles[i].x, 6);
      expect(afterWide.bottles[i].y).toBeCloseTo(beforeWide.bottles[i].y, 6);
      expect(afterWide.bottles[i].dims.width).toBeCloseTo(beforeWide.bottles[i].dims.width, 6);
      expect(afterWide.bottles[i].dims.height).toBeCloseTo(beforeWide.bottles[i].dims.height, 6);
    }
    const extraWide = afterWide.bottles[6];
    expect(extraWide.rowIndex).toBe(1);
    expect(extraWide.x).toBeGreaterThan(afterWide.bottles[5].x);
    expect(extraWide.y).toBeCloseTo(afterWide.bottles[5].y, 6);

    // 2. Wide 6-bottle rows on portrait & landscape: extra cannot fit right, uses dedicated slot without moving originals
    const sixPerRow: BottleState[] = [];
    let idx = 0;
    for (const y of [4, -4]) {
      for (let col = 0; col < 6; col++) {
        sixPerRow.push(makeBottle(idx++, (col - 2.5) * 3, y, 4));
      }
    }
    for (const [vw, vh] of [
      [390, 720],
      [1000, 820],
    ]) {
      const before = computeBoardLayout(sixPerRow, vw, vh);
      const after = computeBoardLayout([...sixPerRow, makeBottle(12, 0, 0, 4, true)], vw, vh);
      expect(after.bottles).toHaveLength(13);
      expect(after.rowCount).toBe(3);
      expect(after.baseBottleWidth).toBe(before.baseBottleWidth);
      for (let i = 0; i < 12; i++) {
        expect(after.bottles[i].x).toBeCloseTo(before.bottles[i].x, 6);
        expect(after.bottles[i].y).toBeCloseTo(before.bottles[i].y, 6);
        expect(after.bottles[i].dims.width).toBeCloseTo(before.bottles[i].dims.width, 6);
      }
      const extra = after.bottles[12];
      expect(extra.screenBounds.x).toBeGreaterThanOrEqual(0);
      expect(extra.screenBounds.x + extra.screenBounds.width).toBeLessThanOrEqual(vw);
      expect(extra.screenBounds.y).toBeGreaterThanOrEqual(0);
      expect(extra.screenBounds.y + extra.screenBounds.height).toBeLessThanOrEqual(vh);
      // Zero overlap with any original bottle
      for (let i = 0; i < 12; i++) {
        const a = after.bottles[i].screenBounds;
        const b = extra.screenBounds;
        const overlapX = a.x < b.x + b.width && a.x + a.width > b.x;
        const overlapY = a.y < b.y + b.height && a.y + a.height > b.y;
        expect(overlapX && overlapY).toBe(false);
      }
    }
  });

  it('grounds portrait bottle rows onto the lower table region', () => {
    const singleRow = [makeBottle(0, -3, 0), makeBottle(1, 0, 0), makeBottle(2, 3, 0)];
    const singleLayout = computeBoardLayout(singleRow, 390, 700);
    expect(singleLayout.rowBaselines[0]).toBeGreaterThanOrEqual(700 * 0.78);
    expect(singleLayout.rowBaselines[0]).toBeLessThanOrEqual(700 - 20);

    const twoRows = [
      makeBottle(0, -3, 4),
      makeBottle(1, 3, 4),
      makeBottle(2, -3, -2),
      makeBottle(3, 3, -2),
    ];
    const twoLayout = computeBoardLayout(twoRows, 390, 700);
    expect(twoLayout.rowBaselines[1]).toBeGreaterThanOrEqual(700 * 0.78);
    expect(twoLayout.rowBaselines[1]).toBeLessThanOrEqual(700 - 20);
  });

  it('keeps 12-unit tall bottle positions invariant when adding a 12-unit extra bottle', () => {
    const tallBoard: BottleState[] = [];
    let idx = 0;
    for (const y of [4, -4]) {
      for (let col = 0; col < 5; col++) {
        tallBoard.push(makeBottle(idx++, (col - 2) * 3, y, 12));
      }
    }
    const before = computeBoardLayout(tallBoard, 900, 720);
    const after = computeBoardLayout([...tallBoard, makeBottle(10, 0, 0, 12, true)], 900, 720);
    expect(after.baseBottleWidth).toBe(before.baseBottleWidth);
    for (let i = 0; i < 10; i++) {
      expect(after.bottles[i].x).toBeCloseTo(before.bottles[i].x, 6);
      expect(after.bottles[i].y).toBeCloseTo(before.bottles[i].y, 6);
      expect(after.bottles[i].dims.height).toBeCloseTo(before.bottles[i].dims.height, 6);
    }
    expect(after.bottles[10].capacity).toBe(12);
    expect(after.bottles[10].screenBounds.y + after.bottles[10].screenBounds.height).toBeLessThanOrEqual(720);
  });

  it('auto-registers Phase 3 mechanic visual hooks (hidden, tall, blockers)', () => {
    const ids = getMechanicHooks().map((h) => h.id);
    expect(ids).toContain('hidden');
    expect(ids).toContain('tall');
    expect(ids).toContain('blockers');
  });
});
