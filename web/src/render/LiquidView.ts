import { Container, Graphics, Sprite, Text } from 'pixi.js';
import type { BottleState } from '../engine/types';
import type { BottleDimensions } from './layout';
import {
  drawPaletteSymbol,
  getCachedMechanicTexture,
  loadMechanicSvgTexture,
  MECHANIC_SVG_PATHS,
} from './mechanics/index';
import { getPaletteEntry, THEME } from './theme';

export interface LiquidRenderOptions {
  colorSymbols: boolean;
  reducedMotion?: boolean;
  /** Optional override for smooth pour drain/fill animation of the topmost run. */
  fractionalTopDelta?: number; // e.g. -0.5 drains half a cell from top; +0.5 adds half a cell
  /** Override colour for animated rising stream into empty/rising bottle. */
  risingColor?: number;
  /** Optional shuffle animation: skip bottom N cells and shift remaining bands vertically in slots. */
  skipBottomCells?: number;
  verticalShiftSlots?: number;
  /** Optional callback when an SVG texture finishes async loading so caller can redraw. */
  onAssetLoaded?: () => void;
}

interface LiquidBand {
  startSlot: number;
  endSlot: number; // exclusive (may be fractional during animation)
  color: number;
  hidden: boolean;
}

interface TopSurfaceSnapshot {
  yTop: number;
  capBottomY: number;
  bandBottomY: number;
  isBottomMost: boolean;
  color: number;
  hidden: boolean;
  innerW: number;
  meniscusH: number;
}

const SLOSH_STOP_EPS = 0.003;

export class LiquidView extends Container {
  private readonly maskGraphics = new Graphics();
  private readonly bandsGraphics = new Graphics();
  private readonly surfaceGraphics = new Graphics();
  private readonly symbolsLayer = new Container();

  private lastBottle: BottleState | null = null;
  private lastDims: BottleDimensions | null = null;
  private lastOpts: LiquidRenderOptions = { colorSymbols: false };

  private topSurface: TopSurfaceSnapshot | null = null;
  private sloshEnergy = 0;
  private sloshPhase = 0;
  private sloshDir = 1;

  constructor() {
    super();
    this.addChild(this.maskGraphics);
    this.addChild(this.bandsGraphics);
    this.addChild(this.surfaceGraphics);
    this.addChild(this.symbolsLayer);
    this.bandsGraphics.mask = this.maskGraphics;
    this.surfaceGraphics.mask = this.maskGraphics;
    this.symbolsLayer.mask = this.maskGraphics;
  }

  public get isSloshing(): boolean {
    return this.sloshEnergy > SLOSH_STOP_EPS;
  }

  public triggerSlosh(intensity = 0.85, direction = 1): void {
    if (!this.topSurface || this.topSurface.hidden) return;
    const wasIdle = this.sloshEnergy <= 0.02;
    this.sloshEnergy = Math.min(1.2, Math.max(this.sloshEnergy, intensity));
    if (wasIdle) {
      // Only reset phase and direction when starting from rest; never flip mid-oscillation
      this.sloshPhase = 0;
      this.sloshDir = direction >= 0 ? 1 : -1;
    }
  }

  public stopSlosh(): void {
    if (this.sloshEnergy === 0) return;
    this.sloshEnergy = 0;
    this.sloshPhase = 0;
    this.drawTopSurface(0, 0);
  }

  /**
   * Advances damped surface wave/slosh ONLY when active; zero work & zero allocations on idle bottles.
   */
  public stepSlosh(dtSeconds: number, reducedMotion: boolean, instantMode: boolean): void {
    if (instantMode) {
      if (this.sloshEnergy > 0) this.stopSlosh();
      return;
    }
    if (this.sloshEnergy <= SLOSH_STOP_EPS || !this.topSurface || this.topSurface.hidden) {
      if (this.sloshEnergy !== 0) {
        this.sloshEnergy = 0;
        this.sloshPhase = 0;
        this.drawTopSurface(0, 0);
      }
      return;
    }

    const freq = reducedMotion ? 9.5 : 14.5;
    const decay = reducedMotion ? 9.5 : 5.8;
    this.sloshPhase += dtSeconds * freq;
    this.sloshEnergy *= Math.exp(-decay * dtSeconds);

    if (this.sloshEnergy <= SLOSH_STOP_EPS) {
      this.sloshEnergy = 0;
      this.sloshPhase = 0;
      this.drawTopSurface(0, 0);
      return;
    }

    const { tiltPx, crestPx } = this.computeSloshOffsets(reducedMotion);
    this.drawTopSurface(tiltPx, crestPx);
  }

  private computeSloshOffsets(reducedMotion: boolean): { tiltPx: number; crestPx: number } {
    if (!this.topSurface || this.sloshEnergy <= SLOSH_STOP_EPS) {
      return { tiltPx: 0, crestPx: 0 };
    }
    const scale = reducedMotion ? 0.3 : 1.0;
    const maxCapDrop = Math.max(0.5, this.topSurface.capBottomY - this.topSurface.yTop - 0.5);
    const maxAmp = Math.min(4.0, this.topSurface.innerW * 0.085, maxCapDrop * 0.72) * scale;
    const tiltPx = Math.sin(this.sloshPhase) * maxAmp * this.sloshEnergy * this.sloshDir;
    const crestPx = Math.cos(this.sloshPhase * 1.35) * maxAmp * 0.3 * this.sloshEnergy;
    return { tiltPx, crestPx };
  }

  public renderBottleLiquid(
    bottle: BottleState,
    dims: BottleDimensions,
    opts: LiquidRenderOptions,
  ): void {
    this.lastBottle = bottle;
    this.lastDims = dims;
    this.lastOpts = opts;

    this.redrawInnerMask(dims);
    this.bandsGraphics.clear();
    this.surfaceGraphics.clear();
    this.clearSymbols();
    this.topSurface = null;

    if (bottle.hidesContents) {
      return;
    }

    const bands = this.buildBands(bottle, opts);
    if (bands.length === 0) {
      return;
    }

    const innerW = dims.innerWidth;
    const halfW = innerW * 0.5;
    const bottomY = -dims.innerBottomOffset;
    const cellH = dims.cellHeight;
    const g = this.bandsGraphics;

    for (let i = 0; i < bands.length; i++) {
      const band = bands[i];
      const heightSlots = band.endSlot - band.startSlot;
      if (heightSlots <= 0.005) continue;

      const yBottom = bottomY - band.startSlot * cellH;
      const yTop = bottomY - band.endSlot * cellH;
      const bandH = yBottom - yTop;
      const isBottomMost = band.startSlot <= 0.001 && i === 0;
      const isTopMost = i === bands.length - 1;

      if (band.hidden) {
        // Frosted violet-slate mist band
        g.rect(-halfW - 1, yTop, innerW + 2, bandH + (isBottomMost ? 8 : 0))
          .fill({ color: THEME.liquid.hiddenFill, alpha: THEME.liquid.hiddenMistAlpha });

        // Subtle left-side swirl sheen
        g.rect(-halfW + 2, yTop + 1, innerW * 0.16, Math.max(1, bandH - 2))
          .fill({ color: THEME.lighting.rimColor, alpha: 0.14 });

        if (!isBottomMost) {
          g.moveTo(-halfW, yBottom)
            .lineTo(halfW, yBottom)
            .stroke({ width: 1.2, color: THEME.lighting.inkColor, alpha: 0.35 });
        }

        if (isTopMost) {
          this.topSurface = {
            yTop,
            capBottomY: yTop,
            bandBottomY: yBottom,
            isBottomMost,
            color: band.color,
            hidden: true,
            innerW,
            meniscusH: Math.min(THEME.liquid.meniscusHeightPx, Math.max(2, cellH * 0.22)),
          };
        }

        this.addQuestionBadge(
          0,
          (yTop + yBottom) * 0.5,
          Math.min(innerW * 0.72, bandH * 0.88),
          opts.onAssetLoaded,
        );
      } else {
        const pal = getPaletteEntry(band.color);
        const meniscusH = Math.min(THEME.liquid.meniscusHeightPx + 0.8, Math.max(2.2, cellH * 0.24));

        // Reserve a thin top cap on the topmost band for the unified dynamic surface/meniscus
        // so sloshing waves never expose flat static rectangle corners behind the tilted edge.
        const capH = isTopMost ? Math.min(bandH, Math.max(6.2, meniscusH + 3.2)) : 0;
        const bodyTopY = yTop + capH;
        const bodyH = Math.max(0, yBottom - bodyTopY);

        if (bodyH > 0.1 || isBottomMost) {
          const drawH = bodyH + (isBottomMost ? 8 : 0);
          // 1. Primary saturated body
          g.rect(-halfW - 1, bodyTopY, innerW + 2, drawH)
            .fill({ color: pal.primaryNum, alpha: 0.97 });

          // 2. Inner right-edge & bottom depth shading
          const rightShadeW = Math.max(3, innerW * 0.18);
          g.rect(halfW - rightShadeW, bodyTopY, rightShadeW + 1, bodyH + (isBottomMost ? 6 : 0))
            .fill({ color: pal.shadowNum, alpha: 0.28 });

          const shadowH = Math.min(bandH * 0.28, 9);
          const shadowTop = Math.max(bodyTopY, yBottom - shadowH);
          const actualShadowH = yBottom - shadowTop;
          if (actualShadowH > 0.5) {
            g.rect(-halfW - 1, shadowTop, innerW + 2, actualShadowH)
              .fill({ color: pal.shadowNum, alpha: 0.42 });
          }

          // 3. Soft warm inner glow on left + crisp glossy specular highlight band
          if (bodyH > 1) {
            g.rect(-halfW + innerW * 0.04, bodyTopY, innerW * 0.22, Math.max(1, bodyH - 1))
              .fill({ color: pal.highlightNum, alpha: 0.2 });

            g.rect(
              -halfW + innerW * 0.08,
              bodyTopY,
              Math.max(2, innerW * 0.13),
              Math.max(1, bodyH - 1.5),
            ).fill({ color: pal.highlightNum, alpha: 0.46 });

            g.rect(
              -halfW + innerW * 0.11,
              bodyTopY,
              Math.max(1, innerW * 0.045),
              Math.max(1, bodyH - 2),
            ).fill({ color: THEME.lighting.keyColor, alpha: 0.24 });
          }
        }

        // 4. Crisp stacked layer boundary seam + subtle upper catchlight
        if (!isBottomMost) {
          g.moveTo(-halfW, yBottom)
            .lineTo(halfW, yBottom)
            .stroke({
              width: 1.3,
              color: THEME.lighting.inkColor,
              alpha: THEME.liquid.layerDividerAlpha,
            });
        }
        if (!isTopMost && bandH >= 6) {
          g.rect(-halfW + 1, yTop, innerW - 2, 1.4)
            .fill({ color: pal.highlightNum, alpha: 0.22 });
        }

        // 5. Capture top surface for unified meniscus + wave/slosh graphics
        if (isTopMost) {
          this.topSurface = {
            yTop,
            capBottomY: bodyTopY,
            bandBottomY: yBottom,
            isBottomMost,
            color: band.color,
            hidden: false,
            innerW,
            meniscusH,
          };
        }

        // 6. Colour-blind symbol overlay (only when revealed & enabled)
        if (opts.colorSymbols && pal.symbolId !== 'none' && bandH >= 10) {
          const symR = Math.max(4.5, Math.min(innerW * 0.28, bandH * 0.34, 11));
          const ink = pal.darkInkSymbol ? THEME.liquid.symbolDarkInk : THEME.liquid.symbolLightInk;
          const halo = pal.darkInkSymbol ? THEME.liquid.symbolLightInk : THEME.liquid.symbolDarkInk;
          const sg = new Graphics();
          drawPaletteSymbol(sg, pal.symbolId, 0, (yTop + yBottom) * 0.5, symR, ink, halo);
          this.symbolsLayer.addChild(sg);
        }
      }
    }

    if (this.topSurface && !this.topSurface.hidden) {
      const { tiltPx, crestPx } = this.computeSloshOffsets(Boolean(opts.reducedMotion));
      this.drawTopSurface(tiltPx, crestPx);
    }
  }

  public refresh(): void {
    if (this.lastBottle && this.lastDims) {
      this.renderBottleLiquid(this.lastBottle, this.lastDims, this.lastOpts);
    }
  }

  /**
   * Unified top liquid cap + glossy meniscus drawing.
   * Smoothly morphs from tilted/rippling wave to calm resting meniscus as tiltPx/crestPx -> 0
   * with zero threshold jump and zero exposed static corners.
   */
  private drawTopSurface(tiltPx: number, crestPx: number): void {
    const sg = this.surfaceGraphics;
    sg.clear();
    if (!this.topSurface || this.topSurface.hidden) return;

    const { yTop, capBottomY, isBottomMost, color, innerW, meniscusH } = this.topSurface;
    const halfW = innerW * 0.5;
    const pal = getPaletteEntry(color);

    const leftY = yTop - tiltPx;
    const rightY = yTop + tiltPx;
    const c1y = leftY + crestPx * 1.15;
    const c2y = rightY - crestPx * 1.15;
    const midY = (leftY + rightY) * 0.5 + crestPx * 0.12;
    const baseFillY = capBottomY + (isBottomMost && capBottomY >= this.topSurface.bandBottomY ? 8 : 0.75);

    // 1. Dynamic top liquid cap body (matches static band shading seamlessly at capBottomY)
    sg.moveTo(-halfW - 1, baseFillY)
      .lineTo(-halfW - 1, leftY)
      .bezierCurveTo(-halfW * 0.35, c1y, halfW * 0.35, c2y, halfW + 1, rightY)
      .lineTo(halfW + 1, baseFillY)
      .closePath()
      .fill({ color: pal.primaryNum, alpha: 0.97 });

    // Seamless inner right-edge depth shading on the cap
    const rightShadeW = Math.max(3, innerW * 0.18);
    const rightCapTop = Math.min(baseFillY, rightY);
    if (baseFillY > rightCapTop + 0.5) {
      sg.rect(halfW - rightShadeW, rightCapTop, rightShadeW + 1, baseFillY - rightCapTop)
        .fill({ color: pal.shadowNum, alpha: 0.28 });
    }

    // Seamless left specular highlight continuation on the cap
    const leftCapTop = Math.min(baseFillY, leftY + 1);
    const leftCapH = baseFillY - leftCapTop;
    if (leftCapH > 0.5) {
      sg.rect(-halfW + innerW * 0.04, leftCapTop, innerW * 0.22, leftCapH)
        .fill({ color: pal.highlightNum, alpha: 0.2 });
      sg.rect(-halfW + innerW * 0.08, leftCapTop, Math.max(2, innerW * 0.13), leftCapH)
        .fill({ color: pal.highlightNum, alpha: 0.46 });
      sg.rect(-halfW + innerW * 0.11, leftCapTop, Math.max(1, innerW * 0.045), leftCapH)
        .fill({ color: THEME.lighting.keyColor, alpha: 0.24 });
    }

    // 2. Subtle underside meniscus shadow arc following the surface curve
    sg.moveTo(-halfW - 0.5, leftY + 1.0)
      .bezierCurveTo(
        -halfW * 0.35,
        c1y + meniscusH * 1.15,
        halfW * 0.35,
        c2y + meniscusH * 1.15,
        halfW + 0.5,
        rightY + 1.0,
      )
      .bezierCurveTo(
        halfW * 0.35,
        c2y + meniscusH * 0.45,
        -halfW * 0.35,
        c1y + meniscusH * 0.45,
        -halfW - 0.5,
        leftY + 1.0,
      )
      .closePath()
      .fill({ color: pal.shadowNum, alpha: 0.28 });

    // 3. Smooth glossy meniscus band (converges smoothly to resting oval meniscus at rest)
    sg.moveTo(-halfW - 0.5, leftY)
      .bezierCurveTo(
        -halfW * 0.35,
        c1y - meniscusH * 0.95,
        halfW * 0.35,
        c2y - meniscusH * 0.95,
        halfW + 0.5,
        rightY,
      )
      .bezierCurveTo(
        halfW * 0.35,
        c2y + meniscusH * 0.95,
        -halfW * 0.35,
        c1y + meniscusH * 0.95,
        -halfW - 0.5,
        leftY,
      )
      .closePath()
      .fill({ color: pal.highlightNum, alpha: 0.95 });

    // 4. Specular surface highlight crescent
    sg.ellipse(-innerW * 0.14, midY - meniscusH * 0.12, innerW * 0.25, meniscusH * 0.5)
      .fill({ color: THEME.lighting.keyColor, alpha: THEME.liquid.meniscusHighlightAlpha + 0.08 });
  }

  private redrawInnerMask(dims: BottleDimensions): void {
    const g = this.maskGraphics;
    g.clear();
    const halfW = dims.innerWidth * 0.5;
    const bottomY = -dims.innerBottomOffset;
    const topY = -dims.height + dims.innerTopOffset;
    const cornerR = Math.min(halfW * 0.85, 16);

    g.moveTo(-halfW, topY)
      .lineTo(halfW, topY)
      .lineTo(halfW, bottomY - cornerR)
      .quadraticCurveTo(halfW, bottomY, halfW - cornerR, bottomY)
      .lineTo(-halfW + cornerR, bottomY)
      .quadraticCurveTo(-halfW, bottomY, -halfW, bottomY - cornerR)
      .closePath()
      .fill({ color: 0xffffff, alpha: 1 });
  }

  private buildBands(bottle: BottleState, opts: LiquidRenderOptions): LiquidBand[] {
    const skip = opts.skipBottomCells ?? 0;
    const shift = opts.verticalShiftSlots ?? 0;
    const filled: Array<{ color: number; hidden: boolean }> = [];
    for (let i = skip; i < bottle.cells.length; i++) {
      const cell = bottle.cells[i];
      if (!cell) break;
      filled.push({ color: cell.color, hidden: cell.hidden });
    }

    const bands: LiquidBand[] = [];
    for (let i = 0; i < filled.length; i++) {
      const c = filled[i];
      const prev = bands[bands.length - 1];
      const start = i + shift;
      const end = i + 1 + shift;
      if (
        prev &&
        prev.color === c.color &&
        prev.hidden === c.hidden &&
        Math.abs(prev.endSlot - start) < 0.001
      ) {
        prev.endSlot = end;
      } else {
        bands.push({
          startSlot: start,
          endSlot: end,
          color: c.color,
          hidden: c.hidden,
        });
      }
    }

    const delta = opts.fractionalTopDelta ?? 0;
    if (delta < -0.001 && bands.length > 0) {
      let remaining = -delta;
      while (remaining > 0.001 && bands.length > 0) {
        const top = bands[bands.length - 1];
        const span = top.endSlot - top.startSlot;
        if (span <= remaining + 0.001) {
          remaining -= span;
          bands.pop();
        } else {
          top.endSlot -= remaining;
          remaining = 0;
        }
      }
    } else if (delta > 0.001 && opts.risingColor !== undefined) {
      const topSlot = bands.length > 0 ? bands[bands.length - 1].endSlot : 0;
      const targetEnd = Math.min(bottle.capacity, topSlot + delta);
      const prev = bands[bands.length - 1];
      if (prev && !prev.hidden && prev.color === opts.risingColor) {
        prev.endSlot = targetEnd;
      } else {
        bands.push({
          startSlot: topSlot,
          endSlot: targetEnd,
          color: opts.risingColor,
          hidden: false,
        });
      }
    }

    return bands;
  }

  private addQuestionBadge(
    cx: number,
    cy: number,
    maxSize: number,
    onAssetLoaded?: () => void,
  ): void {
    const tex = getCachedMechanicTexture(MECHANIC_SVG_PATHS.mysteryQuestion, undefined, 96);
    if (tex) {
      const sprite = new Sprite(tex);
      sprite.anchor.set(0.5);
      const sz = Math.max(12, Math.min(28, maxSize));
      sprite.width = sz;
      sprite.height = sz;
      sprite.x = cx;
      sprite.y = cy;
      this.symbolsLayer.addChild(sprite);
      return;
    }

    const txt = new Text({
      text: '?',
      style: {
        fontFamily: 'system-ui, sans-serif',
        fontSize: Math.max(11, Math.min(20, Math.round(maxSize * 0.72))),
        fontWeight: '700',
        fill: THEME.liquid.hiddenQuestionInk,
        stroke: { color: THEME.lighting.inkColor, width: 3 },
      },
    });
    txt.anchor.set(0.5);
    txt.x = cx;
    txt.y = cy;
    this.symbolsLayer.addChild(txt);

    void loadMechanicSvgTexture(MECHANIC_SVG_PATHS.mysteryQuestion, undefined, 96).then((loaded) => {
      if (loaded && onAssetLoaded) onAssetLoaded();
    });
  }

  private clearSymbols(): void {
    const removed = this.symbolsLayer.removeChildren();
    for (const child of removed) {
      child.destroy();
    }
  }

  public override destroy(options?: Parameters<Container['destroy']>[0]): void {
    this.clearSymbols();
    super.destroy(options);
  }
}
