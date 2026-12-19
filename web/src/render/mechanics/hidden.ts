import { Container, Graphics } from 'pixi.js';
import type { BottleDimensions } from '../layout';
import { getPaletteEntry, THEME } from '../theme';
import {
  getCachedMechanicTexture,
  loadMechanicSvgTexture,
  MECHANIC_SVG_PATHS,
  type MechanicBottleContext,
  type MechanicEventContext,
  type MechanicVisualHooks,
} from './index';

const REVEAL_DURATION_MS = 250;
const REDUCED_MOTION_DURATION_MS = 160;

const activeRevealCleanups = new Map<number, () => void>();

function cancelActiveReveal(bottleIndex: number): void {
  const cleanup = activeRevealCleanups.get(bottleIndex);
  if (cleanup) {
    activeRevealCleanups.delete(bottleIndex);
    cleanup();
  }
}

function triggerRevealShimmer(ctx: MechanicEventContext): Promise<void> {
  if (ctx.event.type !== 'Revealed' || ctx.instantMode) return Promise.resolve();
  const { bottle: bottleIndex, cells, color } = ctx.event;

  cancelActiveReveal(bottleIndex);

  const container = ctx.getBottleContainer(bottleIndex) as
    | (Container & { dims?: BottleDimensions })
    | undefined;
  const bounds = ctx.getBottleBounds(bottleIndex);
  const bottleState = ctx.gameState.bottles.find((b) => b.index === bottleIndex);
  const dims = container?.dims;

  const minSlot = cells.length > 0 ? Math.min(...cells) : 0;
  const maxSlot = cells.length > 0 ? Math.max(...cells) : 0;

  let centerX: number;
  let bandTopY: number;
  let bandBottomY: number;
  let bandWidth: number;

  if (container && dims) {
    centerX = container.x;
    const bottomY = container.y - dims.innerBottomOffset;
    bandTopY = bottomY - (maxSlot + 1) * dims.cellHeight;
    bandBottomY = bottomY - minSlot * dims.cellHeight;
    bandWidth = dims.innerWidth;
  } else if (bounds) {
    const cap = Math.max(1, bottleState?.capacity ?? 4);
    const innerTop = bounds.y + bounds.height * 0.16;
    const innerBottom = bounds.y + bounds.height * 0.94;
    const cellH = (innerBottom - innerTop) / cap;
    centerX = bounds.x + bounds.width * 0.5;
    bandTopY = innerBottom - (maxSlot + 1) * cellH;
    bandBottomY = innerBottom - minSlot * cellH;
    bandWidth = bounds.width * 0.8;
  } else {
    return Promise.resolve();
  }

  const bandHeight = Math.max(6, bandBottomY - bandTopY);
  const halfW = bandWidth * 0.5;
  const pal = getPaletteEntry(color);

  ctx.vfx.spawnPourRipple(centerX, bandTopY, color, bandWidth);

  if (typeof requestAnimationFrame !== 'function') {
    return Promise.resolve();
  }

  const g = new Graphics();
  ctx.vfx.addChild(g);

  const durationMs = ctx.reducedMotion ? REDUCED_MOTION_DURATION_MS : REVEAL_DURATION_MS;
  let startTime: number | null = null;
  let rafId = 0;
  let disposed = false;

  return new Promise<void>((resolve) => {
    const cleanup = () => {
      if (disposed) return;
      disposed = true;
      if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (g.parent) {
        g.parent.removeChild(g);
      }
      if (!g.destroyed) {
        g.destroy();
      }
      if (activeRevealCleanups.get(bottleIndex) === cleanup) {
        activeRevealCleanups.delete(bottleIndex);
      }
      resolve();
    };

    activeRevealCleanups.set(bottleIndex, cleanup);

    const drawFrame = (t: number) => {
      if (disposed || g.destroyed || !g.parent || !ctx.vfx.parent) {
        cleanup();
        return;
      }

      const pulse = Math.sin(t * Math.PI);
      const dissolve = 1 - t;
      g.clear();

      if (ctx.reducedMotion) {
        g.roundRect(centerX - halfW, bandTopY, bandWidth, bandHeight, 4)
          .fill({ color: pal.highlightNum, alpha: 0.34 * pulse })
          .stroke({ width: 2, color: THEME.lighting.keyColor, alpha: 0.55 * pulse });
        return;
      }

      // Crisp frosted-to-revealed shimmer pulse across the newly uncovered cells
      const fillColor = t < 0.32 ? THEME.liquid.hiddenFill : pal.highlightNum;
      g.roundRect(centerX - halfW, bandTopY, bandWidth, bandHeight, 4).fill({
        color: fillColor,
        alpha: 0.45 * dissolve + 0.25 * pulse,
      });

      // Sweeping horizontal light band across the revealed layer
      const sweepH = Math.max(4, bandHeight * 0.32);
      const sweepY = bandBottomY - sweepH - (bandHeight - sweepH) * t;
      g.rect(centerX - halfW + 1, sweepY, Math.max(2, bandWidth - 2), sweepH).fill({
        color: THEME.lighting.keyColor,
        alpha: 0.6 * pulse,
      });

      // Expanding outer halo around the revealed layer
      const pad = t * 7;
      g.roundRect(
        centerX - halfW - pad,
        bandTopY - pad * 0.6,
        bandWidth + pad * 2,
        bandHeight + pad * 1.2,
        5 + pad * 0.4,
      ).stroke({
        width: Math.max(1.2, 2.6 * dissolve),
        color: t < 0.5 ? THEME.lighting.keyColor : pal.highlightNum,
        alpha: 0.85 * dissolve,
      });
    };

    const step = (now: number) => {
      if (disposed || g.destroyed || !g.parent || !ctx.vfx.parent) {
        cleanup();
        return;
      }
      if (startTime === null) startTime = now;
      const elapsed = now - startTime;
      const t = Math.min(1, Math.max(0, elapsed / durationMs));
      drawFrame(t);
      if (t >= 1) {
        cleanup();
        return;
      }
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
  });
}

export const mechanicHooks: MechanicVisualHooks = {
  id: 'hidden',

  renderBottleOverlay(ctx: MechanicBottleContext): void {
    const hasHidden = ctx.bottle.cells.some((c) => c !== null && (c.hidden || c.kind === 2));
    if (hasHidden && !getCachedMechanicTexture(MECHANIC_SVG_PATHS.mysteryQuestion, undefined, 96)) {
      void loadMechanicSvgTexture(MECHANIC_SVG_PATHS.mysteryQuestion, undefined, 96);
    }
  },

  onMechanicEvent(ctx: MechanicEventContext): Promise<void> | void {
    if (ctx.event.type === 'Revealed') {
      return triggerRevealShimmer(ctx);
    }
  },

  clearBottle(bottleIndex: number): void {
    cancelActiveReveal(bottleIndex);
  },
};

export default mechanicHooks;
