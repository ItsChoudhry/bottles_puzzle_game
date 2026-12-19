import type { BottleState, GridPos } from '../engine/types';

export const ROW_Y_EPSILON = 0.05;

export interface BottleDimensions {
  width: number;
  height: number;
  bodyWidth: number;
  bodyHeight: number;
  neckWidth: number;
  neckHeight: number;
  lipWidth: number;
  lipHeight: number;
  cellHeight: number;
  innerWidth: number;
  innerHeight: number;
  innerTopOffset: number;
  innerBottomOffset: number;
}

export interface ComputedBottleLayout {
  index: number;
  pos: GridPos;
  isExtra: boolean;
  isLongBottle: boolean;
  capacity: number;
  rowIndex: number;
  colIndex: number;
  /** Anchor X (horizontal center of bottle) in canvas CSS px. */
  x: number;
  /** Anchor Y (bottom center of bottle base) in canvas CSS px. */
  y: number;
  dims: BottleDimensions;
  screenBounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export interface BoardLayoutResult {
  width: number;
  height: number;
  baseBottleWidth: number;
  rowCount: number;
  hasTallBottles: boolean;
  /** Sorted by BottleState.index ascending. */
  bottles: ComputedBottleLayout[];
  /** Visual order (top-to-bottom, left-to-right). */
  orderedBottles: ComputedBottleLayout[];
  /** Row Y baselines (bottom of bottles) in screen px, top row first. */
  rowBaselines: number[];
}

interface RowGroup {
  refY: number;
  bottles: BottleState[];
}

/**
 * Group original (`!b.isExtra`) bottles by `pos.y` within ROW_Y_EPSILON,
 * sort rows P.y descending (world +Y is UP, so largest P.y is top row on screen),
 * and sort each row P.x ascending.
 */
function groupOriginalBottlesIntoRows(originals: readonly BottleState[]): RowGroup[] {
  const rows: RowGroup[] = [];
  for (const bottle of originals) {
    const py = bottle.pos?.y ?? 0;
    let targetRow: RowGroup | undefined;
    for (const row of rows) {
      if (Math.abs(row.refY - py) < ROW_Y_EPSILON) {
        targetRow = row;
        break;
      }
    }
    if (targetRow) {
      targetRow.bottles.push(bottle);
    } else {
      rows.push({ refY: py, bottles: [bottle] });
    }
  }

  // World +Y is UP: sort rows P.y descending (top-to-bottom on screen)
  rows.sort((a, b) => b.refY - a.refY);

  // Within each row, sort P.x ascending (left-to-right); break ties by index
  for (const row of rows) {
    row.bottles.sort((a, b) => {
      const dx = (a.pos?.x ?? 0) - (b.pos?.x ?? 0);
      if (Math.abs(dx) > 1e-4) return dx;
      return a.index - b.index;
    });
  }

  return rows;
}

/**
 * Public helper for grouping bottles into rows (non-extra rows first, extra appended).
 */
export function groupBottlesIntoRows(bottles: readonly BottleState[]): RowGroup[] {
  const originals: BottleState[] = [];
  const extras: BottleState[] = [];
  for (const b of bottles) {
    if (b.isExtra) extras.push(b);
    else originals.push(b);
  }
  const rows = groupOriginalBottlesIntoRows(originals);
  if (extras.length > 0) {
    extras.sort((a, b) => a.index - b.index);
    rows.push({
      refY: rows.length > 0 ? rows[rows.length - 1].refY - 4 : 0,
      bottles: extras,
    });
  }
  return rows;
}

function computeRowSlots(row: RowGroup): number[] {
  const n = row.bottles.length;
  if (n <= 1) return [0];

  let minDx = Infinity;
  for (let i = 0; i < n - 1; i++) {
    const dx = (row.bottles[i + 1].pos?.x ?? 0) - (row.bottles[i].pos?.x ?? 0);
    if (dx > 0.01 && dx < minDx) {
      minDx = dx;
    }
  }
  if (!Number.isFinite(minDx) || minDx <= 0.01) {
    const slots: number[] = [];
    for (let i = 0; i < n; i++) slots.push(i);
    return slots;
  }

  const slots: number[] = [0];
  for (let i = 1; i < n; i++) {
    const rawStep = ((row.bottles[i].pos?.x ?? 0) - (row.bottles[i - 1].pos?.x ?? 0)) / minDx;
    // Preserve mild split gaps (e.g. 1.33x) while guaranteeing >= 1.0 separation
    const clampedStep = rawStep > 0.01 ? Math.min(1.65, Math.max(1.0, rawStep)) : 1.0;
    slots.push(slots[i - 1] + clampedStep);
  }
  return slots;
}

export function computeBottleDimensions(
  bottleWidth: number,
  capacity: number,
  tallHeightRatio: number,
): BottleDimensions {
  const isTall = capacity > 4;
  const heightRatio = isTall
    ? tallHeightRatio
    : capacity <= 1
      ? 2.05
      : 2.75;

  const width = bottleWidth;
  const height = width * heightRatio;
  const bodyWidth = width;
  const neckWidth = width * 0.62;
  const lipWidth = width * 0.78;
  const lipHeight = Math.max(5, width * 0.11);
  const neckHeight = isTall ? Math.max(14, width * 0.34) : Math.max(12, width * 0.32);
  const bodyHeight = Math.max(24, height - neckHeight);

  const wallPadX = Math.max(3, width * 0.10);
  const innerWidth = Math.max(10, bodyWidth - wallPadX * 2);
  const innerTopOffset = neckHeight + Math.max(4, width * 0.08);
  const innerBottomOffset = Math.max(5, width * 0.11);
  const innerHeight = Math.max(16, height - innerTopOffset - innerBottomOffset);
  const cellHeight = innerHeight / Math.max(1, capacity);

  return {
    width,
    height,
    bodyWidth,
    bodyHeight,
    neckWidth,
    neckHeight,
    lipWidth,
    lipHeight,
    cellHeight,
    innerWidth,
    innerHeight,
    innerTopOffset,
    innerBottomOffset,
  };
}

function makeLayoutEntry(
  bottle: BottleState,
  rowIndex: number,
  colIndex: number,
  centerX: number,
  baselineY: number,
  dims: BottleDimensions,
): ComputedBottleLayout {
  const topY = baselineY - dims.height;
  return {
    index: bottle.index,
    pos: bottle.pos,
    isExtra: bottle.isExtra,
    isLongBottle: bottle.isLongBottle,
    capacity: bottle.capacity,
    rowIndex,
    colIndex,
    x: centerX,
    y: baselineY,
    dims,
    screenBounds: {
      x: centerX - dims.width * 0.5,
      y: topY,
      width: dims.width,
      height: dims.height,
    },
  };
}

export function computeBoardLayout(
  bottles: readonly BottleState[],
  viewportWidth: number,
  viewportHeight: number,
): BoardLayoutResult {
  const width = Math.max(240, viewportWidth);
  const height = Math.max(240, viewportHeight);

  if (bottles.length === 0) {
    return {
      width,
      height,
      baseBottleWidth: 64,
      rowCount: 0,
      hasTallBottles: false,
      bottles: [],
      orderedBottles: [],
      rowBaselines: [],
    };
  }

  const originals = bottles.filter((b) => !b.isExtra);
  const extras = bottles.filter((b) => b.isExtra).sort((a, b) => a.index - b.index);

  // Strictly compute sizing & original positions from non-extra bottles when present
  const sizingPool = originals.length > 0 ? originals : extras;
  const rows = groupOriginalBottlesIntoRows(sizingPool);
  const rowSlots = rows.map(computeRowSlots);
  const maxRowSpanSlots = Math.max(
    1,
    ...rowSlots.map((s) => (s.length > 0 ? s[s.length - 1] - s[0] + 1 : 1)),
  );

  const hasTallBottles = sizingPool.some((b) => b.isLongBottle || b.capacity > 4);
  const isPortrait = height >= width;

  // Horizontal budget
  const sidePadding = Math.max(14, Math.min(48, width * 0.045));
  const usableWidth = Math.max(180, width - sidePadding * 2);
  const colGapRatio = maxRowSpanSlots >= 6.5 ? 0.22 : 0.28;
  const widthFactor = 1 + (maxRowSpanSlots - 1) * (1 + colGapRatio);
  const maxBwFromWidth = usableWidth / widthFactor;

  // Vertical budget (must comfortably fit 2 rows of capacity=12 tall bottles on portrait & landscape)
  const topPadding = Math.max(30, height * 0.075);
  const bottomPadding = isPortrait ? Math.max(20, height * 0.055) : Math.max(18, height * 0.045);
  const usableHeight = Math.max(160, height - topPadding - bottomPadding);

  const rowHasTall = rows.map((r) => r.bottles.some((b) => b.isLongBottle || b.capacity > 4));
  const idealTallRatio = isPortrait ? 3.85 : 3.65;
  const minTallRatio = 3.15;

  const solveBwFromHeight = (tallRatio: number): number => {
    const rowHeightFactors = rowHasTall.map((tall) => (tall ? tallRatio : 2.75));
    const sumHeights = rowHeightFactors.reduce((acc, f) => acc + f, 0);
    const gapCount = Math.max(0, rows.length - 1);
    const rowGapFactor = gapCount * (hasTallBottles ? 0.56 : 0.54);
    const liftHeadroomFactor = Math.max(...rowHeightFactors) * 0.16;
    const totalHeightFactor = sumHeights + rowGapFactor + liftHeadroomFactor;
    return usableHeight / Math.max(1, totalHeightFactor);
  };

  let tallRatio = idealTallRatio;
  let maxBwFromHeight = solveBwFromHeight(tallRatio);

  if (hasTallBottles && maxBwFromHeight < maxBwFromWidth * 0.85) {
    const relaxedBw = solveBwFromHeight(minTallRatio);
    if (relaxedBw > maxBwFromHeight) {
      const t = Math.min(
        1,
        Math.max(0, (maxBwFromWidth * 0.85 - maxBwFromHeight) / Math.max(1, relaxedBw - maxBwFromHeight)),
      );
      tallRatio = idealTallRatio - (idealTallRatio - minTallRatio) * t;
      maxBwFromHeight = solveBwFromHeight(tallRatio);
    }
  }

  const maxCapBw = isPortrait ? 86 : 94;
  const minCapBw = 26;
  const baseBottleWidth = Math.max(
    minCapBw,
    Math.min(maxCapBw, maxBwFromWidth, maxBwFromHeight),
  );

  const stepX = baseBottleWidth * (1 + colGapRatio);
  const rowHeights = rowHasTall.map((tall) =>
    tall ? baseBottleWidth * tallRatio : baseBottleWidth * 2.75,
  );
  const rowGap =
    rows.length > 1 ? Math.max(24, baseBottleWidth * (hasTallBottles ? 0.56 : 0.54)) : 0;

  const totalBoardHeight =
    rowHeights.reduce((acc, h) => acc + h, 0) + Math.max(0, rows.length - 1) * rowGap;

  // Ground bottles onto the wooden table surface (stronger downward anchor in portrait mode)
  const freeY = Math.max(0, usableHeight - totalBoardHeight);
  const verticalBias = isPortrait
    ? rows.length === 1
      ? 0.88
      : 0.82
    : rows.length === 1
      ? 0.68
      : 0.62;
  let cursorTop = topPadding + freeY * verticalBias;

  const orderedBottles: ComputedBottleLayout[] = [];
  const rowBaselines: number[] = [];
  const rowLayouts: ComputedBottleLayout[][] = [];

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const slots = rowSlots[r];
    const rHeight = rowHeights[r];
    const baselineY = cursorTop + rHeight;
    rowBaselines.push(baselineY);

    const minSlot = slots[0];
    const maxSlot = slots[slots.length - 1];
    const rowPixelWidth = (maxSlot - minSlot) * stepX + baseBottleWidth;
    const rowLeftX = (width - rowPixelWidth) * 0.5 + baseBottleWidth * 0.5;

    const entries: ComputedBottleLayout[] = [];
    for (let c = 0; c < row.bottles.length; c++) {
      const bottle = row.bottles[c];
      const dims = computeBottleDimensions(baseBottleWidth, bottle.capacity, tallRatio);
      const centerX = rowLeftX + (slots[c] - minSlot) * stepX;
      const entry = makeLayoutEntry(bottle, r, c, centerX, baselineY, dims);
      orderedBottles.push(entry);
      entries.push(entry);
    }
    rowLayouts.push(entries);

    cursorTop = baselineY + rowGap;
  }

  // Place extra bottles without ever moving or resizing any original bottle!
  let totalRowCount = rows.length;
  if (originals.length > 0 && extras.length > 0) {
    const lastOrigRowIdx = rowLayouts.length - 1;
    const lastOrigRow = rowLayouts[lastOrigRowIdx];
    const lastOrigBaseline = rowBaselines[lastOrigRowIdx];
    const rightmostOrig = lastOrigRow[lastOrigRow.length - 1];

    const remainingExtras: BottleState[] = [];
    let inlineCursorX = rightmostOrig.x;
    let inlineColIndex = lastOrigRow.length;

    // Try placing extra bottle(s) immediately to the right of the last original row
    // if they fit within [sidePadding, width - sidePadding] without overlapping.
    for (const extra of extras) {
      const candidateX = inlineCursorX + stepX;
      const extraDims = computeBottleDimensions(baseBottleWidth, extra.capacity, tallRatio);
      const fitsRight = candidateX + extraDims.width * 0.5 <= width - sidePadding;
      if (fitsRight && remainingExtras.length === 0) {
        const entry = makeLayoutEntry(
          extra,
          lastOrigRowIdx,
          inlineColIndex++,
          candidateX,
          lastOrigBaseline,
          extraDims,
        );
        orderedBottles.push(entry);
        inlineCursorX = candidateX;
      } else {
        remainingExtras.push(extra);
      }
    }

    // Any extra bottle that didn't fit on the right goes into a dedicated extended row below
    // (or scaled / fallback slot if vertical space below lastOrigBaseline is tight).
    if (remainingExtras.length > 0) {
      const minGap = 12;
      const desiredRowGap = Math.max(18, baseBottleWidth * (hasTallBottles ? 0.56 : 0.54));
      const maxBelowSpace = height - 6 - lastOrigBaseline;
      const sampleCap = remainingExtras[0].capacity;
      const sampleRatio = sampleCap > 4 ? tallRatio : sampleCap <= 1 ? 2.05 : 2.75;
      const fullExtraH = baseBottleWidth * sampleRatio;

      let extraBw = baseBottleWidth;
      let dedicatedBaseline = lastOrigBaseline + desiredRowGap + fullExtraH;
      let placeDedicatedAbove = false;

      if (desiredRowGap + fullExtraH <= maxBelowSpace) {
        // Fits below at full size
        dedicatedBaseline = lastOrigBaseline + desiredRowGap + fullExtraH;
      } else if (minGap + minCapBw * sampleRatio <= maxBelowSpace) {
        // Gently scale extra bottle width to fit cleanly below last row inside viewport
        extraBw = Math.max(
          minCapBw,
          Math.min(baseBottleWidth, (maxBelowSpace - minGap) / sampleRatio),
        );
        dedicatedBaseline = lastOrigBaseline + minGap + extraBw * sampleRatio;
      } else {
        // Portrait bottom-table case where very little space exists below last row:
        // check if an earlier original row has space on the right, otherwise check headroom above row 0.
        const stillUnplaced: BottleState[] = [];
        for (const extra of remainingExtras) {
          let placedInEarlierRow = false;
          for (let r = 0; r < lastOrigRowIdx; r++) {
            const rowEntries = rowLayouts[r];
            const rightEntry = rowEntries[rowEntries.length - 1];
            const candidateX = rightEntry.x + stepX;
            const dims = computeBottleDimensions(baseBottleWidth, extra.capacity, tallRatio);
            if (candidateX + dims.width * 0.5 <= width - sidePadding) {
              const entry = makeLayoutEntry(
                extra,
                r,
                rowEntries.length,
                candidateX,
                rowBaselines[r],
                dims,
              );
              rowEntries.push(entry);
              orderedBottles.push(entry);
              placedInEarlierRow = true;
              break;
            }
          }
          if (!placedInEarlierRow) {
            stillUnplaced.push(extra);
          }
        }
        remainingExtras.length = 0;
        remainingExtras.push(...stillUnplaced);

        if (remainingExtras.length > 0) {
          const firstRowTop = rowBaselines[0] - rowHeights[0];
          const availAbove = firstRowTop - 8;
          if (availAbove >= minGap + minCapBw * sampleRatio) {
            placeDedicatedAbove = true;
            extraBw = Math.max(
              minCapBw,
              Math.min(baseBottleWidth, (availAbove - minGap) / sampleRatio),
            );
            dedicatedBaseline = firstRowTop - minGap;
          }
        }
      }

      if (remainingExtras.length > 0) {
        const extraStepX = extraBw * (1 + colGapRatio);
        const totalExtraWidth =
          (remainingExtras.length - 1) * extraStepX + extraBw;
        const startX = (width - totalExtraWidth) * 0.5 + extraBw * 0.5;
        const extraRowIndex = totalRowCount++;
        rowBaselines.push(dedicatedBaseline);

        for (let c = 0; c < remainingExtras.length; c++) {
          const extra = remainingExtras[c];
          const extraDims = computeBottleDimensions(extraBw, extra.capacity, tallRatio);
          const cx = startX + c * extraStepX;
          const entry = makeLayoutEntry(
            extra,
            extraRowIndex,
            c,
            cx,
            dedicatedBaseline,
            extraDims,
          );
          if (placeDedicatedAbove) {
            orderedBottles.unshift(entry);
          } else {
            orderedBottles.push(entry);
          }
        }
      }
    }
  }

  // Restore original BottleState.index ordering for getBottlesLayout()
  const byIndex = [...orderedBottles].sort((a, b) => a.index - b.index);

  return {
    width,
    height,
    baseBottleWidth,
    rowCount: totalRowCount,
    hasTallBottles: hasTallBottles || extras.some((b) => b.isLongBottle || b.capacity > 4),
    bottles: byIndex,
    orderedBottles,
    rowBaselines,
  };
}
