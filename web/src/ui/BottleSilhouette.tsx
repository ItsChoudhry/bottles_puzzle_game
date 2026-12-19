import type { CanonicalBottle, CanonicalLevel } from '../engine/types';
import { ROW_Y_EPSILON } from '../render/layout';

export interface MiniBottleInfo {
  isTall: boolean;
  hasLiquid: boolean;
  fillRatio: number;
  hasHidden: boolean;
  obstacleType: number | null; // 4 = zip wrap, 6 = clay, 7 = plaster
}

export interface BottleSilhouetteData {
  rows: MiniBottleInfo[][];
  bottleCount: number;
  hasTall: boolean;
}

function summarizeBottle(bottle: CanonicalBottle): MiniBottleInfo {
  let filled = 0;
  let hasHidden = false;
  for (const cell of bottle.cells) {
    if (cell !== null) {
      filled += 1;
      if (cell.hidden || cell.kind === 2) {
        hasHidden = true;
      }
    }
  }
  const capacity = Math.max(1, bottle.capacity || 4);
  const obs = bottle.obstacles[0];
  return {
    isTall: capacity > 4,
    hasLiquid: filled > 0,
    fillRatio: Math.min(1, filled / capacity),
    hasHidden,
    obstacleType: obs ? obs.type : null,
  };
}

export function extractSilhouetteData(level: CanonicalLevel): BottleSilhouetteData {
  const rowGroups: Array<{ refY: number; bottles: CanonicalBottle[] }> = [];
  for (const bottle of level.bottles) {
    const py = bottle.pos?.y ?? 0;
    let group = rowGroups.find((g) => Math.abs(g.refY - py) < ROW_Y_EPSILON);
    if (!group) {
      group = { refY: py, bottles: [] };
      rowGroups.push(group);
    }
    group.bottles.push(bottle);
  }

  // World +Y is UP: largest Y is top row on screen
  rowGroups.sort((a, b) => b.refY - a.refY);
  for (const group of rowGroups) {
    group.bottles.sort((a, b) => {
      const dx = (a.pos?.x ?? 0) - (b.pos?.x ?? 0);
      if (Math.abs(dx) > 1e-4) return dx;
      return a.index - b.index;
    });
  }

  const rows = rowGroups.map((g) => g.bottles.map(summarizeBottle));
  const hasTall = rows.some((r) => r.some((b) => b.isTall));

  return {
    rows,
    bottleCount: level.bottles.length,
    hasTall,
  };
}

export function BottleSilhouette({
  data,
  locked,
}: {
  data: BottleSilhouetteData | null;
  locked: boolean;
}) {
  if (!data) {
    return (
      <div className="silhouette-skeleton" aria-hidden="true">
        <span className="silhouette-skel-bar" />
        <span className="silhouette-skel-bar" />
        <span className="silhouette-skel-bar" />
        <span className="silhouette-skel-bar" />
      </div>
    );
  }

  const rowCount = Math.max(1, data.rows.length);
  const maxCols = Math.max(1, ...data.rows.map((r) => r.length));
  const viewW = 128;
  const viewH = 56;
  const padX = 5;
  const padY = 4;
  const rowGap = rowCount > 1 ? 5 : 0;
  const colGap = 3.5;

  const availH = viewH - padY * 2 - rowGap * (rowCount - 1);
  const maxBottleH = availH / rowCount;
  const stdH = data.hasTall ? maxBottleH * 0.78 : maxBottleH;
  const tallH = maxBottleH;

  const availW = viewW - padX * 2;
  const bottleW = Math.min(
    11,
    Math.max(5.5, (availW - colGap * (maxCols - 1)) / maxCols),
  );

  let cursorY = padY;

  return (
    <svg
      className="silhouette-svg"
      viewBox={`0 0 ${viewW} ${viewH}`}
      width={viewW}
      height={viewH}
      aria-label={`${data.bottleCount} bottles`}
      role="img"
      style={{ opacity: locked ? 0.45 : 0.95 }}
    >
      {data.rows.map((row, rIdx) => {
        const rowHasTall = row.some((b) => b.isTall);
        const rowH = rowHasTall ? tallH : stdH;
        const rowW = row.length * bottleW + Math.max(0, row.length - 1) * colGap;
        const startX = (viewW - rowW) * 0.5;
        const baselineY = cursorY + rowH;
        cursorY = baselineY + rowGap;

        return (
          <g key={rIdx}>
            {row.map((b, cIdx) => {
              const bh = b.isTall ? tallH : stdH;
              const bx = startX + cIdx * (bottleW + colGap);
              const by = baselineY - bh;
              const neckW = bottleW * 0.6;
              const neckX = bx + (bottleW - neckW) * 0.5;
              const neckH = Math.max(2.5, bh * 0.22);
              const bodyY = by + neckH;
              const bodyH = Math.max(4, bh - neckH);
              const fillH = b.hasLiquid ? Math.max(2, (bodyH - 2) * b.fillRatio) : 0;

              return (
                <g key={cIdx}>
                  {/* Neck + Lip */}
                  <rect
                    x={neckX}
                    y={by}
                    width={neckW}
                    height={neckH + 1}
                    rx={1}
                    fill="rgba(247, 239, 226, 0.14)"
                    stroke="rgba(247, 239, 226, 0.55)"
                    strokeWidth={0.8}
                  />
                  {/* Bottle body */}
                  <rect
                    x={bx}
                    y={bodyY}
                    width={bottleW}
                    height={bodyH}
                    rx={2.2}
                    fill={b.hasLiquid ? 'rgba(214, 168, 94, 0.18)' : 'rgba(20, 16, 29, 0.45)'}
                    stroke={b.hasLiquid ? 'rgba(247, 239, 226, 0.68)' : 'rgba(247, 239, 226, 0.45)'}
                    strokeWidth={0.9}
                  />
                  {/* Liquid fill silhouette */}
                  {fillH > 0 ? (
                    <rect
                      x={bx + 1.1}
                      y={baselineY - fillH - 1}
                      width={Math.max(2, bottleW - 2.2)}
                      height={fillH}
                      rx={1.2}
                      fill={b.hasHidden ? 'rgba(176, 158, 210, 0.62)' : 'rgba(214, 168, 94, 0.55)'}
                    />
                  ) : null}

                  {/* Hidden '?' indicator */}
                  {b.hasHidden ? (
                    <text
                      x={bx + bottleW * 0.5}
                      y={bodyY + bodyH * 0.68}
                      textAnchor="middle"
                      fontSize={Math.max(5.5, bottleW * 0.72)}
                      fontWeight="700"
                      fill="#f7efe2"
                    >
                      ?
                    </text>
                  ) : null}

                  {/* Obstacle silhouettes */}
                  {b.obstacleType === 4 ? (
                    /* Zip wrap silhouette */
                    <g>
                      <rect
                        x={bx - 0.5}
                        y={bodyY + 1}
                        width={bottleW + 1}
                        height={bodyH - 1.5}
                        rx={1.8}
                        fill="rgba(128, 86, 146, 0.62)"
                        stroke="rgba(214, 168, 94, 0.8)"
                        strokeWidth={0.75}
                      />
                      <line
                        x1={bx + bottleW * 0.5}
                        y1={bodyY + 1.5}
                        x2={bx + bottleW * 0.5}
                        y2={baselineY - 1}
                        stroke="#ffd584"
                        strokeWidth={0.9}
                        strokeDasharray="1.3 1"
                      />
                    </g>
                  ) : b.obstacleType === 6 ? (
                    /* Clay lower collar silhouette */
                    <rect
                      x={bx - 0.7}
                      y={baselineY - bodyH * 0.44}
                      width={bottleW + 1.4}
                      height={bodyH * 0.44 + 0.6}
                      rx={1.5}
                      fill="rgba(184, 108, 72, 0.85)"
                      stroke="rgba(247, 239, 226, 0.5)"
                      strokeWidth={0.7}
                    />
                  ) : b.obstacleType === 7 ? (
                    /* Plaster full cast silhouette */
                    <g>
                      <rect
                        x={bx - 0.6}
                        y={bodyY}
                        width={bottleW + 1.2}
                        height={bodyH + 0.4}
                        rx={2}
                        fill="rgba(225, 214, 200, 0.76)"
                        stroke="rgba(90, 74, 70, 0.75)"
                        strokeWidth={0.75}
                      />
                      <line
                        x1={bx}
                        y1={bodyY + bodyH * 0.45}
                        x2={bx + bottleW}
                        y2={bodyY + bodyH * 0.58}
                        stroke="rgba(90, 74, 70, 0.6)"
                        strokeWidth={0.7}
                      />
                    </g>
                  ) : null}
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}
