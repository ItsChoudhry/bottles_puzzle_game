import { Container, Graphics, Rectangle } from 'pixi.js';
import type { BottleState, GameState } from '../engine/types';
import type { BottleDimensions, ComputedBottleLayout } from './layout';
import type { LiquidRenderOptions } from './LiquidView';
import { LiquidView } from './LiquidView';
import { renderBaselineBottleMechanics } from './mechanics/index';
import { THEME } from './theme';

export interface BottleViewRenderOptions {
  colorSymbols: boolean;
  reducedMotion: boolean;
  instantMode: boolean;
}

export class BottleView extends Container {
  public readonly bottleIndex: number;

  private readonly shadowGraphics = new Graphics();
  private readonly glowGraphics = new Graphics();
  /** Visual body container that lifts/tilts/nudges while contact shadow stays anchored at base. */
  public readonly bodyContainer = new Container();
  private readonly glassBackGraphics = new Graphics();
  private readonly mechanicBgLayer = new Container();
  public readonly liquidView = new LiquidView();
  private readonly glassFrontGraphics = new Graphics();
  private readonly corkGraphics = new Graphics();
  public readonly mechanicOverlayLayer = new Container();
  private readonly flashGraphics = new Graphics();

  private currentLayout: ComputedBottleLayout | null = null;
  private currentBottle: BottleState | null = null;
  private currentGameState: GameState | null = null;
  private currentRenderOpts: BottleViewRenderOptions = {
    colorSymbols: false,
    reducedMotion: false,
    instantMode: false,
  };

  private selected = false;
  private hinted = false;
  private queuedCue = false;
  private queuedPhase = 0;
  private liftOffset = 0;
  private targetLiftOffset = 0;
  private corkDropOffset = 0;
  private hintPhase = 0;
  private nudgeTimeLeft = 0;
  private nudgeDuration = 0.28;
  private nudgeKind: 'invalid' | 'busy' = 'invalid';
  private isAnimatingPour = false;

  private readonly onTapCallback: (index: number) => void;

  constructor(bottleIndex: number, onTap: (index: number) => void) {
    super();
    this.bottleIndex = bottleIndex;
    this.onTapCallback = onTap;

    this.addChild(this.shadowGraphics);
    this.addChild(this.glowGraphics);
    this.addChild(this.bodyContainer);

    this.bodyContainer.addChild(this.glassBackGraphics);
    this.bodyContainer.addChild(this.mechanicBgLayer);
    this.bodyContainer.addChild(this.liquidView);
    this.bodyContainer.addChild(this.glassFrontGraphics);
    this.bodyContainer.addChild(this.corkGraphics);
    this.bodyContainer.addChild(this.mechanicOverlayLayer);
    this.bodyContainer.addChild(this.flashGraphics);

    this.eventMode = 'static';
    this.cursor = 'pointer';
    this.on('pointertap', (e) => {
      e.stopPropagation();
      this.onTapCallback(this.bottleIndex);
    });
  }

  public get dims(): BottleDimensions | null {
    return this.currentLayout?.dims ?? null;
  }

  public get layout(): ComputedBottleLayout | null {
    return this.currentLayout;
  }

  public get bottleState(): BottleState | null {
    return this.currentBottle;
  }

  public setAnimatingPour(animating: boolean): void {
    this.isAnimatingPour = animating;
  }

  public get animatingPour(): boolean {
    return this.isAnimatingPour;
  }

  public update(
    bottle: BottleState,
    gameState: GameState,
    layout: ComputedBottleLayout,
    opts: BottleViewRenderOptions,
    liquidOpts?: Partial<LiquidRenderOptions>,
  ): void {
    this.currentBottle = bottle;
    this.currentGameState = gameState;
    this.currentLayout = layout;
    this.currentRenderOpts = opts;

    if (!this.isAnimatingPour) {
      this.x = layout.x;
      this.y = layout.y;
      this.bodyContainer.rotation = 0;
      this.bodyContainer.x = 0;
    }

    const dims = layout.dims;
    this.drawContactShadow(dims);
    this.drawGlassBack(bottle, dims);
    this.liquidView.renderBottleLiquid(bottle, dims, {
      colorSymbols: opts.colorSymbols,
      reducedMotion: opts.reducedMotion,
      fractionalTopDelta: liquidOpts?.fractionalTopDelta,
      risingColor: liquidOpts?.risingColor,
      skipBottomCells: liquidOpts?.skipBottomCells,
      verticalShiftSlots: liquidOpts?.verticalShiftSlots,
      onAssetLoaded: () => {
        if (this.currentBottle && this.currentGameState && this.currentLayout) {
          this.liquidView.refresh();
        }
      },
    });
    this.drawGlassFront(bottle, dims);
    this.drawCork(bottle, dims);
    this.applyFullCoverVisibility(bottle);
    this.refreshMechanics();
    this.drawGlow();

    // Ensure at least 44x44 CSS px touch target
    const hitW = Math.max(44, dims.width + 8);
    const hitH = Math.max(44, dims.height + 14);
    this.hitArea = new Rectangle(-hitW * 0.5, -hitH + 6, hitW, hitH);
  }

  /**
   * Updates layout coordinates and visual options (e.g. on resize or addExtraBottle)
   * without overwriting an in-flight bottle's snapshot or snapping an active pour.
   */
  public updateLayoutOnly(layout: ComputedBottleLayout, opts: BottleViewRenderOptions): void {
    this.currentLayout = layout;
    this.currentRenderOpts = opts;
    if (!this.isAnimatingPour) {
      this.x = layout.x;
      this.y = layout.y;
    }
    const dims = layout.dims;
    this.drawContactShadow(dims);
    if (this.currentBottle) {
      this.drawGlassBack(this.currentBottle, dims);
      this.liquidView.renderBottleLiquid(this.currentBottle, dims, {
        colorSymbols: opts.colorSymbols,
        reducedMotion: opts.reducedMotion,
        onAssetLoaded: () => this.liquidView.refresh(),
      });
      this.drawGlassFront(this.currentBottle, dims);
      this.drawCork(this.currentBottle, dims);
      this.applyFullCoverVisibility(this.currentBottle);
      this.refreshMechanics();
    }
    this.drawGlow();
    const hitW = Math.max(44, dims.width + 8);
    const hitH = Math.max(44, dims.height + 14);
    this.hitArea = new Rectangle(-hitW * 0.5, -hitH + 6, hitW, hitH);
  }

  public setLiquidOverride(opts: Partial<LiquidRenderOptions>): void {
    if (!this.currentBottle || !this.currentLayout) return;
    this.liquidView.renderBottleLiquid(this.currentBottle, this.currentLayout.dims, {
      colorSymbols: this.currentRenderOpts.colorSymbols,
      reducedMotion: this.currentRenderOpts.reducedMotion,
      ...opts,
    });
  }

  public triggerSlosh(intensity = 0.85, direction = 1): void {
    if (this.currentRenderOpts.instantMode) return;
    this.liquidView.triggerSlosh(intensity, direction);
  }

  public setSelected(selected: boolean, immediate = false): void {
    const wasSelected = this.selected;
    this.selected = selected;
    this.targetLiftOffset = selected ? -14 : 0;
    if (immediate || this.currentRenderOpts.instantMode || this.currentRenderOpts.reducedMotion) {
      this.liftOffset = this.targetLiftOffset;
      if (!this.isAnimatingPour) {
        this.bodyContainer.y = this.liftOffset;
      }
    } else if (selected !== wasSelected) {
      this.triggerSlosh(selected ? 0.44 : 0.36, selected ? 1 : -1);
    }
    this.drawGlow();
  }

  public setQueuedCue(queued: boolean): void {
    if (this.queuedCue === queued) return;
    this.queuedCue = queued;
    this.queuedPhase = 0;
    this.drawGlow();
  }

  public setHinted(hinted: boolean): void {
    this.hinted = hinted;
    this.hintPhase = 0;
    this.drawGlow();
  }

  public playInvalidNudge(): void {
    if (this.currentRenderOpts.instantMode) return;
    this.nudgeKind = 'invalid';
    this.nudgeDuration = this.currentRenderOpts.reducedMotion ? 0.14 : 0.28;
    this.nudgeTimeLeft = this.nudgeDuration;
    this.drawFlash(1);
  }

  public playBusyWiggle(): void {
    if (this.currentRenderOpts.instantMode) return;
    this.nudgeKind = 'busy';
    this.nudgeDuration = this.currentRenderOpts.reducedMotion ? 0.12 : 0.22;
    this.nudgeTimeLeft = this.nudgeDuration;
    this.triggerSlosh(0.45, 1);
    this.drawFlash(1);
  }

  public playCorkDrop(): void {
    if (!this.currentBottle?.completed) return;
    if (this.currentRenderOpts.instantMode || this.currentRenderOpts.reducedMotion) {
      this.corkDropOffset = 0;
      if (this.currentLayout) this.drawCork(this.currentBottle, this.currentLayout.dims);
      return;
    }
    this.corkDropOffset = -26;
    if (this.currentLayout) this.drawCork(this.currentBottle, this.currentLayout.dims);
  }

  public stepAnimation(dtSeconds: number): void {
    // Lift animation (90 ms snappy ease)
    if (!this.isAnimatingPour && Math.abs(this.liftOffset - this.targetLiftOffset) > 0.2) {
      const rate = Math.min(1, dtSeconds / 0.09);
      const eased = 1 - (1 - rate) * (1 - rate);
      this.liftOffset += (this.targetLiftOffset - this.liftOffset) * eased;
      if (Math.abs(this.liftOffset - this.targetLiftOffset) <= 0.35) {
        this.liftOffset = this.targetLiftOffset;
      }
      this.bodyContainer.y = this.liftOffset;
    }

    // Cork drop-in animation
    if (this.corkDropOffset < -0.2 && this.currentBottle && this.currentLayout) {
      this.corkDropOffset += (0 - this.corkDropOffset) * Math.min(1, dtSeconds * 14);
      if (this.corkDropOffset > -0.3) this.corkDropOffset = 0;
      this.drawCork(this.currentBottle, this.currentLayout.dims);
    }

    // Invalid / busy wiggle + tint fade
    if (this.nudgeTimeLeft > 0) {
      this.nudgeTimeLeft = Math.max(0, this.nudgeTimeLeft - dtSeconds);
      const progress = 1 - this.nudgeTimeLeft / Math.max(0.01, this.nudgeDuration);
      if (!this.currentRenderOpts.reducedMotion && !this.isAnimatingPour) {
        const amp = (this.nudgeKind === 'busy' ? 4.5 : 6) * (1 - progress);
        this.bodyContainer.x = Math.sin(progress * Math.PI * 5) * amp;
      }
      this.drawFlash(1 - progress);
      if (this.nudgeTimeLeft === 0) {
        if (!this.isAnimatingPour) this.bodyContainer.x = 0;
        this.flashGraphics.clear();
      }
    }

    // Queued cue pulse
    if (this.queuedCue && !this.currentRenderOpts.instantMode) {
      this.queuedPhase += dtSeconds * 5.2;
      this.drawGlow();
    }

    // Hint pulse
    if (this.hinted && !this.currentRenderOpts.instantMode) {
      this.hintPhase += dtSeconds * 4.2;
      this.drawGlow();
    }

    // Damped liquid surface wave / slosh (strict no-op when idle)
    this.liquidView.stepSlosh(
      dtSeconds,
      this.currentRenderOpts.reducedMotion,
      this.currentRenderOpts.instantMode,
    );
  }

  public refreshMechanics(): void {
    this.clearContainer(this.mechanicBgLayer);
    this.clearContainer(this.mechanicOverlayLayer);

    if (!this.currentBottle || !this.currentGameState || !this.currentLayout) return;

    renderBaselineBottleMechanics(
      {
        bottle: this.currentBottle,
        gameState: this.currentGameState,
        dims: this.currentLayout.dims,
        overlayLayer: this.mechanicOverlayLayer,
        backgroundLayer: this.mechanicBgLayer,
        colorSymbols: this.currentRenderOpts.colorSymbols,
        reducedMotion: this.currentRenderOpts.reducedMotion,
        instantMode: this.currentRenderOpts.instantMode,
      },
      () => this.refreshMechanics(),
    );
  }

  /**
   * Whole-bottle covers (zip wrap OBIM 4, plaster OBIM 7) must fully hide the bottle:
   * the glass lip/rim and outline are wider than the cover's neck, so they would peek
   * out around the edges. While such a cover is present, hide the glass, liquid and cork;
   * the cover overlay (mechanicOverlayLayer) is drawn on its own. They reappear as soon
   * as the cover is cleared from the bottle state.
   */
  private applyFullCoverVisibility(bottle: BottleState): void {
    const covered = (bottle.obstacles ?? []).some(
      (o) => o.type === 4 || o.type === 7 || o.kind === 'Curtain' || o.kind === 'Plaster',
    );
    this.glassBackGraphics.visible = !covered;
    this.liquidView.visible = !covered;
    this.glassFrontGraphics.visible = !covered;
    this.corkGraphics.visible = !covered;
  }

  private drawContactShadow(dims: BottleDimensions): void {
    const g = this.shadowGraphics;
    g.clear();
    g.ellipse(0, 3, dims.bodyWidth * 0.46, Math.max(4, dims.bodyWidth * 0.11))
      .fill({ color: THEME.lighting.shadowColor, alpha: THEME.lighting.shadowAlpha });
  }

  private drawGlow(): void {
    const g = this.glowGraphics;
    g.clear();
    if (!this.currentLayout) return;
    if (!this.selected && !this.hinted && !this.queuedCue) return;

    const dims = this.currentLayout.dims;
    let color: number = THEME.glass.selectedGlow;
    let alpha = 0.72;
    let pad = 6;
    let width = 4;
    let yOff = this.selected && !this.isAnimatingPour ? -14 : 0;

    if (this.queuedCue && !this.selected) {
      color = THEME.glass.queuedGlow;
      alpha = 0.45 + 0.35 * Math.sin(this.queuedPhase);
      pad = 5 + Math.sin(this.queuedPhase) * 1.5;
      width = 2.8;
      yOff = 0;
    } else if (this.hinted && !this.selected) {
      color = THEME.glass.hintGlow;
      alpha = 0.55 + 0.35 * Math.sin(this.hintPhase);
      pad = 5 + Math.sin(this.hintPhase) * 2;
      width = 3.2;
    }

    g.roundRect(
      -dims.bodyWidth * 0.5 - pad,
      -dims.height - pad * 0.5 + yOff,
      dims.bodyWidth + pad * 2,
      dims.height + pad,
      dims.bodyWidth * 0.32,
    ).stroke({
      width,
      color,
      alpha,
    });
  }

  private drawFlash(alphaFactor: number): void {
    const g = this.flashGraphics;
    g.clear();
    if (!this.currentLayout || alphaFactor <= 0.02) return;
    const dims = this.currentLayout.dims;
    const color =
      this.nudgeKind === 'busy' ? THEME.glass.busyWiggleTint : THEME.glass.invalidNudgeTint;
    g.roundRect(
      -dims.bodyWidth * 0.5,
      -dims.height,
      dims.bodyWidth,
      dims.height,
      dims.bodyWidth * 0.25,
    ).stroke({
      width: 3,
      color,
      alpha: 0.78 * alphaFactor,
    });
  }

  private traceBottlePath(g: Graphics, dims: BottleDimensions): void {
    const hw = dims.bodyWidth * 0.5;
    const nw = dims.neckWidth * 0.5;
    const lw = dims.lipWidth * 0.5;
    const h = dims.height;
    const neckBaseY = -dims.bodyHeight;
    const lipY = -h;
    const lipH = dims.lipHeight;
    const shoulderY = neckBaseY + dims.neckHeight * 0.35;
    const baseR = Math.min(hw * 0.75, 18);

    g.moveTo(-lw, lipY + lipH * 0.45)
      .quadraticCurveTo(-lw, lipY, -nw, lipY)
      .lineTo(nw, lipY)
      .quadraticCurveTo(lw, lipY, lw, lipY + lipH * 0.45)
      .quadraticCurveTo(lw, lipY + lipH, nw, lipY + lipH)
      .lineTo(nw, neckBaseY)
      .bezierCurveTo(nw, shoulderY - 4, hw, shoulderY - 6, hw, shoulderY + 6)
      .lineTo(hw, -baseR)
      .quadraticCurveTo(hw, 0, hw - baseR, 0)
      .lineTo(-hw + baseR, 0)
      .quadraticCurveTo(-hw, 0, -hw, -baseR)
      .lineTo(-hw, shoulderY + 6)
      .bezierCurveTo(-hw, shoulderY - 6, -nw, shoulderY - 4, -nw, neckBaseY)
      .lineTo(-nw, lipY + lipH)
      .quadraticCurveTo(-lw, lipY + lipH, -lw, lipY + lipH * 0.45)
      .closePath();
  }

  private drawGlassBack(bottle: BottleState, dims: BottleDimensions): void {
    const g = this.glassBackGraphics;
    g.clear();
    this.traceBottlePath(g, dims);
    g.fill({
      color: bottle.hidesContents ? THEME.ui.panelBg : THEME.glass.bodyFill,
      alpha: bottle.hidesContents ? 0.72 : THEME.glass.bodyAlpha,
    });
  }

  private drawGlassFront(bottle: BottleState, dims: BottleDimensions): void {
    const g = this.glassFrontGraphics;
    g.clear();

    const hw = dims.bodyWidth * 0.5;
    const baseR = Math.min(hw * 0.75, 18);
    const bodyTop = -dims.bodyHeight + dims.neckHeight * 0.5;

    // Left 18% warm top-left specular highlight strip
    const stripX = -hw + dims.bodyWidth * 0.12;
    const stripW = Math.max(2.5, dims.bodyWidth * 0.13);
    g.roundRect(stripX, bodyTop, stripW, Math.max(12, -bodyTop - baseR), stripW * 0.5)
      .fill({ color: THEME.lighting.keyColor, alpha: THEME.glass.highlightAlpha });

    // Subtle secondary cool moonlight rim on right inner edge
    const rightX = hw - dims.bodyWidth * 0.14;
    g.moveTo(rightX, bodyTop + 6)
      .lineTo(rightX, -baseR - 2)
      .stroke({
        width: Math.max(1.5, dims.bodyWidth * 0.05),
        color: THEME.glass.coolRimStroke,
        alpha: THEME.glass.coolRimAlpha,
        cap: 'round',
      });

    // Tall bottle unit ruler ticks (subtle apothecary graduation marks)
    if (bottle.isLongBottle || bottle.capacity > 4) {
      const bottomY = -dims.innerBottomOffset;
      for (let slot = 1; slot < bottle.capacity; slot++) {
        const y = bottomY - slot * dims.cellHeight;
        const tickLen = slot % 4 === 0 ? dims.bodyWidth * 0.16 : dims.bodyWidth * 0.09;
        g.moveTo(-hw + 3, y)
          .lineTo(-hw + 3 + tickLen, y)
          .stroke({
            width: slot % 4 === 0 ? 1.4 : 0.9,
            color: THEME.glass.rimStroke,
            alpha: slot % 4 === 0 ? 0.36 : 0.18,
          });
      }
    }

    // Subtle outer espresso-ink outline behind bright glass rim for crisp contrast on busy shelves
    this.traceBottlePath(g, dims);
    g.stroke({
      width: THEME.glass.outerInkWidth,
      color: THEME.lighting.inkColor,
      alpha: THEME.glass.outerInkAlpha,
      join: 'round',
    });

    // Main outer glass rim stroke
    this.traceBottlePath(g, dims);
    g.stroke({
      width: THEME.glass.rimWidth,
      color: THEME.glass.rimStroke,
      alpha: THEME.glass.rimAlpha,
      join: 'round',
    });

    // Extra bottle brass tag ring at neck
    if (bottle.isExtra) {
      const tagY = -dims.bodyHeight - dims.neckHeight * 0.25;
      const badgeR = Math.max(5.5, dims.bodyWidth * 0.14);
      g.circle(dims.neckWidth * 0.55, tagY, badgeR)
        .fill({ color: THEME.glass.extraBadgeFill, alpha: 0.95 })
        .stroke({ width: 1.6, color: THEME.glass.extraBadgeStroke });
      const plus = badgeR * 0.48;
      g.moveTo(dims.neckWidth * 0.55 - plus, tagY)
        .lineTo(dims.neckWidth * 0.55 + plus, tagY)
        .moveTo(dims.neckWidth * 0.55, tagY - plus)
        .lineTo(dims.neckWidth * 0.55, tagY + plus)
        .stroke({ width: 1.6, color: THEME.glass.extraBadgeStroke, cap: 'round' });
    }
  }

  private drawCork(bottle: BottleState, dims: BottleDimensions): void {
    const g = this.corkGraphics;
    g.clear();
    if (!bottle.completed) return;

    const nw = dims.neckWidth * 0.44;
    const topW = nw * 1.18;
    const corkH = Math.max(10, dims.neckHeight * 0.72);
    const yBase = -dims.height + dims.lipHeight * 0.55 + this.corkDropOffset;
    const yTop = yBase - corkH * 0.72;

    g.moveTo(-topW, yTop)
      .lineTo(topW, yTop)
      .lineTo(nw, yBase + corkH * 0.35)
      .quadraticCurveTo(0, yBase + corkH * 0.48, -nw, yBase + corkH * 0.35)
      .closePath()
      .fill({ color: THEME.glass.corkColor })
      .stroke({ width: 1.8, color: THEME.glass.corkInk, join: 'round' });

    // Top-left warm cork highlight
    g.moveTo(-topW * 0.78, yTop + 2)
      .lineTo(topW * 0.35, yTop + 2)
      .stroke({ width: 2, color: THEME.glass.corkHighlight, alpha: 0.85, cap: 'round' });
  }

  private clearContainer(c: Container): void {
    const removed = c.removeChildren();
    for (const child of removed) {
      child.destroy({ children: true });
    }
  }
}
