import { Container, Graphics, Sprite } from 'pixi.js';
import type { BottleObstacleState } from '../../engine/types';
import type { BottleDimensions } from '../layout';
import { getPaletteEntry, THEME } from '../theme';
import {
  drawPaletteSymbol,
  getCachedMechanicTexture,
  loadMechanicSvgTexture,
  MECHANIC_SVG_PATHS,
  type MechanicBottleContext,
  type MechanicEventContext,
  type MechanicVisualHooks,
} from './index';

const bottleRenderGenerations = new Map<number, number>();
const activeBreakCleanups = new Map<number, () => void>();

function bumpBottleGeneration(bottleIndex: number): number {
  const next = (bottleRenderGenerations.get(bottleIndex) ?? 0) + 1;
  bottleRenderGenerations.set(bottleIndex, next);
  return next;
}

function cancelActiveBreak(bottleIndex: number): void {
  const cleanup = activeBreakCleanups.get(bottleIndex);
  if (cleanup) {
    activeBreakCleanups.delete(bottleIndex);
    cleanup();
  }
}

function isBlockerObstacle(obs: BottleObstacleState): boolean {
  return (
    obs.type === 4 ||
    obs.type === 6 ||
    obs.type === 7 ||
    obs.kind === 'Curtain' ||
    obs.kind === 'Clay' ||
    obs.kind === 'Plaster'
  );
}

/**
 * OBIM 4: Stitched leather/fabric Zip Wrap tinted to `Obj.CI`, with brass top collar,
 * front vertical zipper teeth track, brass pull tab, and target colour medallion.
 */
function renderZipWrapOverlay(
  obs: BottleObstacleState,
  dims: BottleDimensions,
  layer: Container,
  bottleIndex: number,
  gen: number,
  colorSymbols: boolean,
): void {
  const targetCi = obs.objectiveColor ?? obs.color;
  const pal = getPaletteEntry(targetCi);
  const w = dims.bodyWidth;
  const h = dims.bodyHeight;
  const totalH = dims.height;
  const topY = -totalH - 2;

  const group = new Container();
  layer.addChild(group);

  // Procedural zip-wrap fallback matching blocker-obim-4.svg
  const fallback = new Graphics();
  fallback
    .roundRect(-w * 0.56, topY, w * 1.12, totalH + 6, w * 0.24)
    .fill({ color: pal.primaryNum, alpha: THEME.mechanics.curtainVeilAlpha })
    .stroke({ width: 2.2, color: THEME.lighting.inkColor, alpha: 0.92 });

  // Stitched side seam lines
  fallback
    .moveTo(-w * 0.4, -h * 0.82)
    .lineTo(-w * 0.42, -6)
    .moveTo(w * 0.4, -h * 0.82)
    .lineTo(w * 0.42, -6)
    .stroke({ width: 1.2, color: THEME.lighting.keyColor, alpha: 0.35, cap: 'round' });

  // Brass top collar
  const collarY = -h + 2;
  fallback
    .roundRect(-w * 0.42, collarY - 5, w * 0.84, 8, 3)
    .fill({ color: THEME.ui.brass, alpha: 0.95 })
    .stroke({ width: 1.6, color: THEME.lighting.inkColor });

  // Vertical zipper seam & teeth track
  fallback
    .moveTo(0, collarY + 3)
    .lineTo(0, 1)
    .stroke({ width: 2.4, color: THEME.lighting.inkColor, cap: 'round' });

  for (let y = collarY + 8; y < -4; y += 6) {
    fallback
      .moveTo(-3, y)
      .lineTo(0, y)
      .moveTo(0, y + 3)
      .lineTo(3, y + 3)
      .stroke({ width: 1.4, color: THEME.ui.brass, cap: 'round' });
  }

  // Brass zipper pull tab
  fallback
    .roundRect(-4.5, collarY + 6, 9, 8, 2)
    .fill({ color: THEME.ui.brass })
    .stroke({ width: 1.4, color: THEME.lighting.inkColor });

  group.addChild(fallback);

  // Centred brass-rimmed target colour medallion aligned with blocker-obim-4.svg (cx=44, cy=116 in 88x196)
  const spriteHeight = totalH * 1.07;
  const medY = 4 - spriteHeight * (1 - 116 / 196);
  const medR = Math.max(8, w * 0.2);
  const badge = new Graphics();
  badge
    .circle(0, medY, medR)
    .fill({ color: pal.primaryNum, alpha: 1 })
    .stroke({ width: 2.2, color: THEME.ui.brass });
  group.addChild(badge);

  let sym: Graphics | null = null;
  if (colorSymbols && pal.symbolId !== 'none') {
    const ink = pal.darkInkSymbol ? THEME.liquid.symbolDarkInk : THEME.liquid.symbolLightInk;
    sym = new Graphics();
    drawPaletteSymbol(sym, pal.symbolId, 0, medY, medR * 0.72, ink);
    group.addChild(sym);
  }

  const attachZipWrapSprite = (tex: NonNullable<ReturnType<typeof getCachedMechanicTexture>>) => {
    const sprite = new Sprite(tex);
    sprite.anchor.set(0.5, 1.0);
    sprite.width = w * 1.18;
    sprite.height = spriteHeight;
    sprite.x = 0;
    sprite.y = 4;
    group.addChildAt(sprite, 0);
    fallback.visible = false;
    badge.visible = false;
    if (sym) {
      group.addChild(sym);
    }
  };

  const cached = getCachedMechanicTexture(MECHANIC_SVG_PATHS.curtain, pal.primary, 176, 392);
  if (cached) {
    attachZipWrapSprite(cached);
  } else {
    void loadMechanicSvgTexture(MECHANIC_SVG_PATHS.curtain, pal.primary, 176, 392).then((tex) => {
      if (tex && bottleRenderGenerations.get(bottleIndex) === gen && !group.destroyed) {
        attachZipWrapSprite(tex);
      }
    });
  }
}

/**
 * OBIM 6: Chunky sculpted faceted terracotta collar wrapping the lower ~45% of the bottle.
 */
function renderClayOverlay(
  dims: BottleDimensions,
  layer: Container,
  bottleIndex: number,
  gen: number,
): void {
  const w = dims.bodyWidth;
  const h = dims.bodyHeight;
  const collarH = Math.max(28, h * 0.46);

  const group = new Container();
  layer.addChild(group);

  // Faceted terracotta rock collar fallback matching blocker-obim-6.svg
  const fallback = new Graphics();
  fallback
    .moveTo(-w * 0.56, -collarH * 0.94)
    .lineTo(-w * 0.42, -collarH * 0.72)
    .lineTo(-w * 0.28, -collarH * 0.96)
    .lineTo(-w * 0.14, -collarH * 0.76)
    .lineTo(0, -collarH * 1.04)
    .lineTo(w * 0.18, -collarH * 0.82)
    .lineTo(w * 0.34, -collarH * 1.02)
    .lineTo(w * 0.56, -collarH * 0.86)
    .lineTo(w * 0.56, -w * 0.16)
    .quadraticCurveTo(w * 0.56, 4, 0, 4)
    .quadraticCurveTo(-w * 0.56, 4, -w * 0.56, -w * 0.16)
    .closePath()
    .fill({ color: THEME.mechanics.clayFill, alpha: 0.97 })
    .stroke({ width: 2.2, color: THEME.lighting.inkColor, join: 'round' });

  // Facet highlight & shadow planes
  fallback
    .moveTo(-w * 0.52, -collarH * 0.86)
    .lineTo(-w * 0.28, -collarH * 0.92)
    .lineTo(-w * 0.22, -4)
    .lineTo(-w * 0.52, -w * 0.14)
    .closePath()
    .fill({ color: THEME.mechanics.clayHighlight, alpha: 0.45 });

  fallback
    .moveTo(w * 0.18, -collarH * 0.78)
    .lineTo(w * 0.52, -collarH * 0.82)
    .lineTo(w * 0.52, -w * 0.14)
    .lineTo(w * 0.12, 1)
    .closePath()
    .fill({ color: THEME.mechanics.clayShadow, alpha: 0.4 });

  // Stone facet seams & fracture lines
  fallback
    .moveTo(-w * 0.28, -collarH * 0.94)
    .lineTo(-w * 0.2, -collarH * 0.35)
    .lineTo(-w * 0.26, -6)
    .moveTo(w * 0.18, -collarH * 0.8)
    .lineTo(w * 0.15, -collarH * 0.3)
    .lineTo(w * 0.24, -4)
    .stroke({ width: 1.5, color: THEME.lighting.inkColor, alpha: 0.65, cap: 'round' });

  group.addChild(fallback);

  const attachClaySprite = (tex: NonNullable<ReturnType<typeof getCachedMechanicTexture>>) => {
    const sprite = new Sprite(tex);
    sprite.anchor.set(0.5, 1.0);
    sprite.width = w * 1.15;
    sprite.height = Math.max(28, h * 0.49);
    sprite.x = 0;
    sprite.y = 4;
    group.addChild(sprite);
    fallback.visible = false;
  };

  const cached = getCachedMechanicTexture(MECHANIC_SVG_PATHS.clay, undefined, 176, 192);
  if (cached) {
    attachClaySprite(cached);
  } else {
    void loadMechanicSvgTexture(MECHANIC_SVG_PATHS.clay, undefined, 176, 192).then((tex) => {
      if (tex && bottleRenderGenerations.get(bottleIndex) === gen && !group.destroyed) {
        attachClaySprite(tex);
      }
    });
  }
}

/**
 * OBIM 7: Thick matte chalky plaster cast enveloping bottle exterior with bandage ridges,
 * hairline cracks, and horizontal-neighbour brass link chevrons.
 */
function renderPlasterOverlay(
  dims: BottleDimensions,
  layer: Container,
  bottleIndex: number,
  gen: number,
): void {
  const w = dims.bodyWidth;
  const h = dims.bodyHeight;
  const totalH = dims.height;
  const topY = -totalH + dims.lipHeight * 0.5;

  const group = new Container();
  layer.addChild(group);

  const fallback = new Graphics();
  // Chipped top collar + matte warm gypsum cast
  fallback
    .moveTo(-w * 0.36, topY)
    .lineTo(-w * 0.14, topY + 5)
    .lineTo(0, topY - 1)
    .lineTo(w * 0.18, topY + 5)
    .lineTo(w * 0.36, topY)
    .lineTo(w * 0.42, -h + 4)
    .quadraticCurveTo(w * 0.56, -h + 14, w * 0.56, -h * 0.72)
    .lineTo(w * 0.56, -w * 0.16)
    .quadraticCurveTo(w * 0.56, 4, 0, 4)
    .quadraticCurveTo(-w * 0.56, 4, -w * 0.56, -w * 0.16)
    .lineTo(-w * 0.56, -h * 0.72)
    .quadraticCurveTo(-w * 0.56, -h + 14, -w * 0.42, -h + 4)
    .closePath()
    .fill({ color: 0xdcd0bc, alpha: 0.98 })
    .stroke({ width: 2.2, color: THEME.lighting.inkColor, join: 'round' });

  // Layered diagonal gauze bandage wraps with drop shadow
  fallback
    .moveTo(-w * 0.53, -h * 0.64)
    .lineTo(w * 0.53, -h * 0.75)
    .moveTo(-w * 0.53, -h * 0.34)
    .lineTo(w * 0.53, -h * 0.24)
    .moveTo(-w * 0.53, -h * 0.13)
    .lineTo(w * 0.53, -h * 0.2)
    .stroke({ width: 4.2, color: 0x7a6c5b, alpha: 0.32, cap: 'round' });

  fallback
    .moveTo(-w * 0.53, -h * 0.67)
    .lineTo(w * 0.53, -h * 0.78)
    .moveTo(-w * 0.53, -h * 0.37)
    .lineTo(w * 0.53, -h * 0.27)
    .stroke({ width: 2.4, color: 0xfaf3e7, alpha: 0.72, cap: 'round' });

  // Recessed darker crack fissures
  fallback
    .moveTo(-w * 0.14, -h * 0.66)
    .lineTo(w * 0.04, -h * 0.5)
    .lineTo(-w * 0.1, -h * 0.36)
    .moveTo(w * 0.16, -h * 0.26)
    .lineTo(0, -h * 0.12)
    .stroke({ width: 1.9, color: THEME.lighting.inkColor, alpha: 0.8, cap: 'round', join: 'round' });

  const midY = -h * 0.5;
  fallback
    .moveTo(-w * 0.58, midY - 6)
    .lineTo(-w * 0.68, midY)
    .lineTo(-w * 0.58, midY + 6)
    .moveTo(w * 0.58, midY - 6)
    .lineTo(w * 0.68, midY)
    .lineTo(w * 0.58, midY + 6)
    .stroke({ width: 2.2, color: THEME.ui.brass, cap: 'round', join: 'round' });

  group.addChild(fallback);

  const attachPlasterSprite = (tex: NonNullable<ReturnType<typeof getCachedMechanicTexture>>) => {
    const sprite = new Sprite(tex);
    sprite.anchor.set(0.5, 1.0);
    sprite.width = w * 1.24;
    sprite.height = totalH * 1.05;
    sprite.x = 0;
    sprite.y = 4;
    group.addChild(sprite);
    fallback.visible = false;
  };

  const cached = getCachedMechanicTexture(MECHANIC_SVG_PATHS.plaster, undefined, 176, 392);
  if (cached) {
    attachPlasterSprite(cached);
  } else {
    void loadMechanicSvgTexture(MECHANIC_SVG_PATHS.plaster, undefined, 176, 392).then((tex) => {
      if (tex && bottleRenderGenerations.get(bottleIndex) === gen && !group.destroyed) {
        attachPlasterSprite(tex);
      }
    });
  }
}

function getBottleAnchorAndDims(ctx: MechanicEventContext, bottleIndex: number): {
  cx: number;
  baseY: number;
  dims: BottleDimensions;
} | null {
  const container = ctx.getBottleContainer(bottleIndex) as
    | (Container & { dims?: BottleDimensions })
    | undefined;
  const bounds = ctx.getBottleBounds(bottleIndex);
  if (container && container.dims) {
    return {
      cx: container.x,
      baseY: container.y,
      dims: container.dims,
    };
  }
  if (bounds) {
    const w = bounds.width;
    return {
      cx: bounds.x + w * 0.5,
      baseY: bounds.y + bounds.height,
      dims: {
        width: w,
        height: bounds.height,
        bodyWidth: w,
        bodyHeight: bounds.height * 0.85,
        neckWidth: w * 0.62,
        neckHeight: bounds.height * 0.15,
        lipWidth: w * 0.78,
        lipHeight: Math.max(5, w * 0.11),
        cellHeight: bounds.height * 0.18,
        innerWidth: w * 0.8,
        innerHeight: bounds.height * 0.75,
        innerTopOffset: bounds.height * 0.18,
        innerBottomOffset: bounds.height * 0.07,
      },
    };
  }
  return null;
}

/**
 * Unzip-and-fall animation (~400 ms normal; ~180 ms reducedMotion):
 * 1) Brass zipper pull slides down the front track as the center seam opens
 * 2) Left & right wrap halves part outward, tilt, and drop away with fade
 */
function animateZipWrapBreak(
  ctx: MechanicEventContext,
  bottleIndex: number,
  colorIndex: number | undefined,
): Promise<void> {
  const info = getBottleAnchorAndDims(ctx, bottleIndex);
  if (!info) return Promise.resolve();

  const { cx, baseY, dims } = info;
  const w = dims.bodyWidth;
  const h = dims.height;
  const pal = getPaletteEntry(colorIndex ?? -1);

  ctx.vfx.spawnObstacleBreak(cx, baseY - h * 0.5, 'Curtain', colorIndex, w);

  if (typeof requestAnimationFrame !== 'function') {
    return Promise.resolve();
  }

  cancelActiveBreak(bottleIndex);

  const root = new Container();
  root.x = cx;
  root.y = baseY;
  ctx.vfx.addChild(root);

  const leftHalf = new Graphics();
  const rightHalf = new Graphics();
  const pullTab = new Graphics();
  const seamFlash = new Graphics();

  const hw = w * 0.55;
  const topY = -h - 2;
  const totalH = h + 5;

  // Left wrap half
  leftHalf
    .roundRect(-hw, topY, hw, totalH, w * 0.18)
    .fill({ color: pal.primaryNum, alpha: 0.94 })
    .stroke({ width: 2, color: THEME.lighting.inkColor });
  leftHalf
    .rect(-hw + 3, -dims.bodyHeight - 3, hw - 3, 7)
    .fill({ color: THEME.ui.brass, alpha: 0.92 });

  // Right wrap half
  rightHalf
    .roundRect(0, topY, hw, totalH, w * 0.18)
    .fill({ color: pal.primaryNum, alpha: 0.94 })
    .stroke({ width: 2, color: THEME.lighting.inkColor });
  rightHalf
    .rect(0, -dims.bodyHeight - 3, hw - 3, 7)
    .fill({ color: THEME.ui.brass, alpha: 0.92 });

  // Brass zipper pull tab
  pullTab
    .roundRect(-5, -5, 10, 12, 2.5)
    .fill({ color: THEME.ui.brass })
    .stroke({ width: 1.6, color: THEME.lighting.inkColor });

  root.addChild(leftHalf, rightHalf, seamFlash, pullTab);

  const durationMs = ctx.reducedMotion ? 180 : 400;
  let startTime: number | null = null;
  let rafId = 0;
  let disposed = false;

  return new Promise<void>((resolve) => {
    const cleanup = () => {
      if (disposed) return;
      disposed = true;
      if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      if (root.parent) root.parent.removeChild(root);
      if (!root.destroyed) root.destroy({ children: true });
      if (activeBreakCleanups.get(bottleIndex) === cleanup) {
        activeBreakCleanups.delete(bottleIndex);
      }
      resolve();
    };

    activeBreakCleanups.set(bottleIndex, cleanup);

    const step = (now: number) => {
      if (disposed || root.destroyed || !root.parent || !ctx.vfx.parent) {
        cleanup();
        return;
      }
      if (startTime === null) startTime = now;
      const t = Math.min(1, Math.max(0, (now - startTime) / durationMs));

      if (ctx.reducedMotion) {
        const sep = w * 0.22 * t;
        leftHalf.x = -sep;
        rightHalf.x = sep;
        root.alpha = 1 - t * t;
        pullTab.visible = false;
      } else if (t < 0.42) {
        // Phase 1: Zipper pull slides rapidly down the front seam
        const zp = t / 0.42;
        const zipEase = zp * zp * (3 - 2 * zp);
        const startZipY = -dims.bodyHeight + 6;
        const endZipY = -4;
        const zipY = startZipY + (endZipY - startZipY) * zipEase;
        pullTab.y = zipY;

        // Slight V-parting from top down as zipper opens
        const split = zipEase * w * 0.14;
        leftHalf.x = -split;
        leftHalf.rotation = -zipEase * 0.08;
        rightHalf.x = split;
        rightHalf.rotation = zipEase * 0.08;

        seamFlash.clear();
        seamFlash
          .moveTo(0, startZipY)
          .lineTo(0, zipY)
          .stroke({ width: 2.5, color: THEME.glass.selectedGlow, alpha: 0.75 * (1 - zp * 0.5) });
      } else {
        // Phase 2: Halves part outward and fall away with fade
        const fp = (t - 0.42) / 0.58;
        const easeOut = 1 - (1 - fp) * (1 - fp);
        const partX = w * (0.14 + 0.42 * easeOut);
        const dropY = fp * fp * (h * 0.36);

        pullTab.visible = false;
        seamFlash.clear();

        leftHalf.x = -partX;
        leftHalf.y = dropY;
        leftHalf.rotation = -0.08 - easeOut * 0.22;

        rightHalf.x = partX;
        rightHalf.y = dropY;
        rightHalf.rotation = 0.08 + easeOut * 0.22;

        root.alpha = Math.max(0, 1 - fp * fp);
      }

      if (t >= 1) {
        cleanup();
        return;
      }
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
  });
}

/**
 * Crack-flash + outward falling shard break animation for Clay (OBIM 6) and Plaster (OBIM 7).
 */
function animateShellShatter(
  ctx: MechanicEventContext,
  bottleIndex: number,
  kind: 'Clay' | 'Plaster',
  hitOnly = false,
): Promise<void> {
  const info = getBottleAnchorAndDims(ctx, bottleIndex);
  if (!info) return Promise.resolve();

  const { cx, baseY, dims } = info;
  const w = dims.bodyWidth;
  const h = dims.height;
  const cy = kind === 'Clay' ? baseY - dims.bodyHeight * 0.24 : baseY - h * 0.5;

  if (!hitOnly) {
    ctx.vfx.spawnObstacleBreak(cx, cy, kind, undefined, w);
  }

  if (typeof requestAnimationFrame !== 'function') {
    return Promise.resolve();
  }

  cancelActiveBreak(bottleIndex);

  const root = new Container();
  root.x = cx;
  root.y = baseY;
  ctx.vfx.addChild(root);

  const flashG = new Graphics();
  root.addChild(flashG);

  const fillCol = kind === 'Clay' ? THEME.mechanics.clayFill : THEME.mechanics.plasterFill;
  const hiCol = kind === 'Clay' ? THEME.mechanics.clayHighlight : THEME.mechanics.plasterHighlight;
  const shardCount = hitOnly ? 0 : ctx.reducedMotion ? 4 : 8;

  interface Shard {
    g: Graphics;
    vx: number;
    vy: number;
    rot: number;
  }
  const shards: Shard[] = [];

  for (let i = 0; i < shardCount; i++) {
    const sg = new Graphics();
    const s = Math.max(6, w * (0.14 + (i % 3) * 0.05));
    sg.moveTo(-s * 0.6, -s * 0.4)
      .lineTo(s * 0.5, -s * 0.5)
      .lineTo(s * 0.7, s * 0.4)
      .lineTo(-s * 0.3, s * 0.6)
      .closePath()
      .fill({ color: i % 2 === 0 ? fillCol : hiCol })
      .stroke({ width: 1.5, color: THEME.lighting.inkColor });

    const side = i % 2 === 0 ? -1 : 1;
    const bandY =
      kind === 'Clay'
        ? -dims.bodyHeight * (0.1 + (i % 4) * 0.09)
        : -h * (0.18 + (i / shardCount) * 0.68);
    sg.x = side * w * (0.12 + (i % 3) * 0.12);
    sg.y = bandY;
    root.addChild(sg);

    shards.push({
      g: sg,
      vx: side * (36 + (i % 3) * 24),
      vy: -55 - (i % 4) * 22,
      rot: side * (2.8 + (i % 3) * 1.4),
    });
  }

  const durationMs = ctx.reducedMotion ? 160 : hitOnly ? 200 : 360;
  let startTime: number | null = null;
  let lastTime: number | null = null;
  let rafId = 0;
  let disposed = false;

  return new Promise<void>((resolve) => {
    const cleanup = () => {
      if (disposed) return;
      disposed = true;
      if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      if (root.parent) root.parent.removeChild(root);
      if (!root.destroyed) root.destroy({ children: true });
      if (activeBreakCleanups.get(bottleIndex) === cleanup) {
        activeBreakCleanups.delete(bottleIndex);
      }
      resolve();
    };

    activeBreakCleanups.set(bottleIndex, cleanup);

    const step = (now: number) => {
      if (disposed || root.destroyed || !root.parent || !ctx.vfx.parent) {
        cleanup();
        return;
      }
      if (startTime === null) startTime = now;
      const dt = lastTime === null ? 0.016 : Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      const t = Math.min(1, Math.max(0, (now - startTime) / durationMs));

      // Crack-flash along fracture lines in first 45%
      flashG.clear();
      if (t < 0.45) {
        const fa = Math.sin((t / 0.45) * Math.PI);
        const topCrack = kind === 'Clay' ? -dims.bodyHeight * 0.42 : -h * 0.85;
        const botCrack = kind === 'Clay' ? -4 : -h * 0.12;
        const midCrack = (topCrack + botCrack) * 0.5;
        flashG
          .moveTo(-w * 0.24, topCrack)
          .lineTo(w * 0.06, midCrack)
          .lineTo(-w * 0.14, botCrack)
          .moveTo(w * 0.22, topCrack + 8)
          .lineTo(-w * 0.04, midCrack + 10)
          .lineTo(w * 0.18, botCrack)
          .stroke({ width: 2.8, color: hiCol, alpha: 0.9 * fa, cap: 'round', join: 'round' });
      }

      for (const s of shards) {
        s.vy += 320 * dt;
        s.g.x += s.vx * dt;
        s.g.y += s.vy * dt;
        s.g.rotation += s.rot * dt;
        s.g.alpha = Math.max(0, 1 - t * t);
      }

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
  id: 'blockers',

  handlesObstacle(obstacle: BottleObstacleState): boolean {
    return isBlockerObstacle(obstacle);
  },

  renderBottleOverlay(ctx: MechanicBottleContext): void {
    const { bottle, dims, overlayLayer, colorSymbols } = ctx;
    const gen = bumpBottleGeneration(bottle.index);

    if (!bottle.obstacles || bottle.obstacles.length === 0) {
      return;
    }

    for (const obs of bottle.obstacles) {
      if (obs.type === 4 || obs.kind === 'Curtain') {
        renderZipWrapOverlay(obs, dims, overlayLayer, bottle.index, gen, colorSymbols);
      } else if (obs.type === 6 || obs.kind === 'Clay') {
        renderClayOverlay(dims, overlayLayer, bottle.index, gen);
      } else if (obs.type === 7 || obs.kind === 'Plaster') {
        renderPlasterOverlay(dims, overlayLayer, bottle.index, gen);
      }
    }
  },

  onMechanicEvent(ctx: MechanicEventContext): Promise<void> | void {
    if (ctx.instantMode) return;

    if (ctx.event.type === 'ObstacleHit') {
      if (ctx.event.kind === 'Clay' || ctx.event.kind === 'Plaster') {
        return animateShellShatter(ctx, ctx.event.bottle, ctx.event.kind, true);
      }
      return;
    }

    if (ctx.event.type !== 'ObstacleBroken') return;

    if (ctx.event.kind === 'Curtain') {
      return animateZipWrapBreak(ctx, ctx.event.bottle, ctx.event.color);
    }
    if (ctx.event.kind === 'Clay' || ctx.event.kind === 'Plaster') {
      return animateShellShatter(ctx, ctx.event.bottle, ctx.event.kind, false);
    }
  },

  clearBottle(bottleIndex: number): void {
    bumpBottleGeneration(bottleIndex);
    cancelActiveBreak(bottleIndex);
  },
};

export default mechanicHooks;
