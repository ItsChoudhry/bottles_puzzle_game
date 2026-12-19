import { Application, Assets, Container, Graphics, Rectangle, Sprite, Texture } from 'pixi.js';
import type { BottleState, EngineEvent, GameState, GridPos, Move, PourResult } from '../engine/types';
import { BottleView } from './BottleView';
import type { BoardLayoutResult } from './layout';
import { computeBoardLayout } from './layout';
import { getMechanicHooks, preloadMechanicSvgs } from './mechanics/index';
import {
  PourAnimator,
  type PourStreamStartInfo,
  type ShuffleAnimationResult,
} from './PourAnimator';
import { THEME } from './theme';
import { VfxManager } from './Vfx';

export interface BoardRendererOptions {
  onPourAttempt: (from: number, to: number) => void;
  onAnimationComplete?: () => void;
  onEventCue?: (event: EngineEvent) => void;
  onInteractionCue?: (cue: 'select' | 'deselect' | 'invalid') => void;
  onPourStreamStart?: (info: PourStreamStartInfo) => void;
  onShuffleAttempt?: (bottle: number) => void;
  onShuffleCancel?: () => void;
}

export interface BoardRenderSettings {
  colorSymbols: boolean;
  reducedMotion: boolean;
  instantMode?: boolean;
  backgroundUrl?: string;
}

export interface BottleLayoutInfo {
  index: number;
  pos: GridPos;
  screenBounds: { x: number; y: number; width: number; height: number };
}

function isBottleEmpty(bottle: BottleState): boolean {
  for (let i = 0; i < bottle.cells.length; i++) {
    if (bottle.cells[i] !== null) return false;
  }
  return true;
}

function isOriginBlocked(bottle: BottleState): boolean {
  return bottle.obstacles.some(
    (o) =>
      o.type === 4 ||
      o.type === 6 ||
      o.type === 7 ||
      o.kind === 'Curtain' ||
      o.kind === 'Clay' ||
      o.kind === 'Plaster',
  );
}

function canAttemptShuffleOnBottle(bottle: BottleState): boolean {
  if (bottle.completed || bottle.obstacles.length > 0) return false;
  let filledCount = 0;
  let hasHidden = false;
  const visibleColors = new Set<number>();
  for (const c of bottle.cells) {
    if (!c) break;
    filledCount++;
    if (c.hidden || c.kind === 2) {
      hasHidden = true;
    } else {
      visibleColors.add(c.color);
    }
  }
  if (filledCount <= 1) return false;
  return hasHidden || visibleColors.size >= 2;
}

export class BoardRenderer {
  private readonly container: HTMLElement;
  private readonly options: BoardRendererOptions;
  private readonly app = new Application();
  private readonly bgLayer = new Container();
  private readonly bgFallback = new Graphics();
  private readonly bgSprite = new Sprite();
  private readonly bgVignette = new Graphics();
  private readonly bottlesLayer = new Container();
  private readonly streamLayer = new Container();
  private readonly hintLayer = new Container();
  private readonly vfx = new VfxManager();
  private readonly pourAnimator = new PourAnimator();

  private readonly bottleViews = new Map<number, BottleView>();
  private readonly bottleLocks = new Map<number, Set<string>>();
  private readonly queuedTapByBottle = new Map<number, number>();

  private settings: Required<Omit<BoardRenderSettings, 'backgroundUrl'>> & {
    backgroundUrl?: string;
  } = {
    colorSymbols: false,
    reducedMotion: false,
    instantMode: false,
    backgroundUrl: undefined,
  };

  private initialized = false;
  private destroyed = false;
  private activeRunCount = 0;
  private runIdCounter = 0;
  private shufflePickMode = false;
  private latestEngineState: GameState | null = null;
  private currentLayout: BoardLayoutResult | null = null;
  private selectedIndex: number | null = null;
  private lastAttempt: { from: number; to: number } | null = null;
  private currentHint: Move | null = null;
  private loadedBgUrl: string | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private resizeRafId: number | null = null;
  private tickerBound: ((ticker: { deltaMS: number }) => void) | null = null;

  constructor(container: HTMLElement, options: BoardRendererOptions) {
    this.container = container;
    this.options = options;

    if (typeof window !== 'undefined' && window.matchMedia) {
      this.settings.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
  }

  public async init(): Promise<void> {
    if (this.initialized || this.destroyed) return;

    const width = Math.max(240, this.container.clientWidth || 360);
    const height = Math.max(240, this.container.clientHeight || 540);

    await this.app.init({
      width,
      height,
      backgroundColor: THEME.ui.backdropFallback,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2),
      powerPreference: 'high-performance',
    });

    if (this.destroyed) {
      this.app.destroy({ removeView: true }, { children: true });
      return;
    }

    this.app.canvas.style.display = 'block';
    this.app.canvas.style.width = '100%';
    this.app.canvas.style.height = '100%';
    this.app.canvas.style.touchAction = 'manipulation';
    this.container.appendChild(this.app.canvas);

    this.bgSprite.anchor.set(0.5);
    this.bgLayer.addChild(this.bgFallback);
    this.bgLayer.addChild(this.bgSprite);
    this.bgLayer.addChild(this.bgVignette);
    this.bgLayer.eventMode = 'static';
    this.bgLayer.on('pointertap', () => {
      if (this.destroyed) return;
      if (this.shufflePickMode) {
        this.shufflePickMode = false;
        this.options.onShuffleCancel?.();
      }
    });

    this.app.stage.addChild(this.bgLayer);
    this.app.stage.addChild(this.bottlesLayer);
    this.app.stage.addChild(this.streamLayer);
    this.app.stage.addChild(this.hintLayer);
    this.app.stage.addChild(this.vfx);

    this.tickerBound = (ticker: { deltaMS: number }) => {
      const dt = Math.min(0.05, ticker.deltaMS / 1000);
      for (const view of this.bottleViews.values()) {
        view.stepAnimation(dt);
      }
      this.vfx.step(dt);
    };
    this.app.ticker.add(this.tickerBound);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.resizeRafId !== null) return;
        this.resizeRafId = requestAnimationFrame(() => {
          this.resizeRafId = null;
          this.resize();
        });
      });
      this.resizeObserver.observe(this.container);
    }

    this.initialized = true;
    this.vfx.setOptions({
      reducedMotion: this.settings.reducedMotion,
      instantMode: this.settings.instantMode,
    });

    this.updateBackdropGeometry(width, height);
    void this.refreshBackgroundTexture(width, height);
    void preloadMechanicSvgs().then(() => {
      if (!this.destroyed && this.latestEngineState) {
        this.renderLatestState(false);
      }
    });

    if (this.latestEngineState) {
      this.renderLatestState(true);
    }
  }

  public hasActiveAnimations(): boolean {
    return this.activeRunCount > 0 || this.pourAnimator.hasActiveAnimations();
  }

  public setShufflePickMode(enabled: boolean): void {
    this.shufflePickMode = enabled;
    if (enabled && this.selectedIndex !== null) {
      this.bottleViews.get(this.selectedIndex)?.setSelected(false, this.settings.instantMode);
      this.selectedIndex = null;
    }
  }

  /**
   * Hard state sync (level start, restart, undo). Cancels active animations and clears locks/queues.
   */
  public setState(state: GameState): void {
    if (this.destroyed) return;
    this.pourAnimator.cancel();
    this.activeRunCount = 0;
    this.bottleLocks.clear();
    this.queuedTapByBottle.clear();
    for (const view of this.bottleViews.values()) {
      view.setQueuedCue(false);
      view.setAnimatingPour(false);
    }
    this.shufflePickMode = false;
    this.selectedIndex = null;
    this.lastAttempt = null;
    this.currentHint = null;
    this.latestEngineState = state;
    this.hintLayer.removeChildren().forEach((c) => c.destroy());

    if (this.initialized) {
      this.renderLatestState(true);
    }
  }

  /**
   * Non-cancelling state update when an extra bottle is added mid-board.
   * Updates layout & idle bottles without aborting or snapping in-flight pours.
   */
  public addExtraBottleState(nextState: GameState): void {
    if (this.destroyed) return;
    this.latestEngineState = nextState;
    if (this.initialized) {
      this.renderLatestState(false);
    }
  }

  public async applyPourResult(result: PourResult, prevState?: GameState): Promise<void> {
    if (this.destroyed) return;

    if (!result.ok) {
      const nudgeTarget = this.lastAttempt?.to ?? this.selectedIndex;
      this.selectedIndex = null;
      this.lastAttempt = null;
      for (const view of this.bottleViews.values()) {
        view.setSelected(false, this.settings.instantMode);
      }
      if (nudgeTarget !== null && nudgeTarget !== undefined) {
        this.bottleViews.get(nudgeTarget)?.playInvalidNudge();
      }
      this.options.onInteractionCue?.('invalid');
      if (result.state && !this.hasActiveAnimations()) {
        this.latestEngineState = result.state;
      }
      return;
    }

    const effectivePrevState = prevState ?? this.latestEngineState ?? result.state;
    this.latestEngineState = result.state;

    this.selectedIndex = null;
    this.lastAttempt = null;
    this.highlightHint(null);

    for (const view of this.bottleViews.values()) {
      view.setSelected(false, this.settings.instantMode);
    }

    if (!this.initialized) {
      return;
    }

    const { width, height } = this.getViewportSize();
    const runId = ++this.runIdCounter;
    const pouredEvt = result.events.find(
      (e): e is Extract<EngineEvent, { type: 'Poured' }> => e.type === 'Poured',
    );
    const runLocks: Array<{ bottle: number; lockId: string }> = [];

    const trackLock = (bottle: number, lockId: string) => {
      this.acquireLock(bottle, lockId);
      runLocks.push({ bottle, lockId });
    };

    // Lock source, target, and any bottle affected by Revealed/ObstacleBroken/BottleCompleted at t=0
    if (!this.settings.instantMode) {
      if (pouredEvt) {
        trackLock(pouredEvt.from, `pour-src-${runId}`);
        trackLock(pouredEvt.to, `pour-dst-${runId}`);
      }
      result.events.forEach((evt, idx) => {
        if (
          evt.type === 'Revealed' ||
          evt.type === 'ObstacleBroken' ||
          evt.type === 'ObstacleHit' ||
          evt.type === 'BottleCompleted'
        ) {
          trackLock(evt.bottle, `causal-${runId}-${idx}-${evt.type}`);
        }
      });
    }

    this.activeRunCount++;
    try {
      await this.pourAnimator.play({
        result,
        prevState: effectivePrevState,
        nextState: result.state,
        getBottleView: (idx) => this.bottleViews.get(idx),
        streamLayer: this.streamLayer,
        vfx: this.vfx,
        boardWidth: width,
        boardHeight: height,
        reducedMotion: this.settings.reducedMotion,
        instantMode: this.settings.instantMode,
        onCommitBottle: (bottleIdx) => this.commitBottleFromLatestState(bottleIdx),
        onReleaseSourceLock: (bottleIdx) => this.releaseLock(bottleIdx, `pour-src-${runId}`),
        onReleaseTargetLock: (bottleIdx) => this.releaseLock(bottleIdx, `pour-dst-${runId}`),
        onReleaseCausalLock: (bottleIdx, evt) => {
          const idx = result.events.indexOf(evt);
          if (idx >= 0) {
            this.releaseLock(bottleIdx, `causal-${runId}-${idx}-${evt.type}`);
          }
        },
        onPourStreamStart: this.options.onPourStreamStart,
        onEventCue: this.options.onEventCue,
      });
    } finally {
      for (const { bottle, lockId } of runLocks) {
        this.releaseLock(bottle, lockId);
      }
      this.activeRunCount = Math.max(0, this.activeRunCount - 1);
      if (!this.hasActiveAnimations()) {
        this.options.onAnimationComplete?.();
      }
    }
  }

  public async applyShuffleResult(
    bottleIdx: number,
    result: ShuffleAnimationResult,
    prevState?: GameState,
  ): Promise<void> {
    if (this.destroyed) return;

    if (!result.ok) {
      this.bottleViews.get(bottleIdx)?.playBusyWiggle();
      this.options.onInteractionCue?.('invalid');
      return;
    }

    const effectivePrevState = prevState ?? this.latestEngineState ?? result.state;
    this.latestEngineState = result.state;
    this.shufflePickMode = false;
    this.selectedIndex = null;
    this.lastAttempt = null;
    this.highlightHint(null);

    for (const view of this.bottleViews.values()) {
      view.setSelected(false, this.settings.instantMode);
    }

    if (!this.initialized) {
      return;
    }

    const { width, height } = this.getViewportSize();
    const runId = ++this.runIdCounter;
    const runLocks: Array<{ bottle: number; lockId: string }> = [];

    const trackLock = (bottle: number, lockId: string) => {
      this.acquireLock(bottle, lockId);
      runLocks.push({ bottle, lockId });
    };

    if (!this.settings.instantMode) {
      trackLock(bottleIdx, `shuffle-${runId}`);
      result.events.forEach((evt, idx) => {
        if (evt.type === 'Revealed') {
          trackLock(evt.bottle, `shuffle-causal-${runId}-${idx}`);
        }
      });
    }

    this.activeRunCount++;
    try {
      await this.pourAnimator.playShuffle({
        bottleIndex: bottleIdx,
        result,
        prevState: effectivePrevState,
        getBottleView: (idx) => this.bottleViews.get(idx),
        streamLayer: this.streamLayer,
        vfx: this.vfx,
        boardWidth: width,
        boardHeight: height,
        reducedMotion: this.settings.reducedMotion,
        instantMode: this.settings.instantMode,
        onCommitBottle: (idx) => this.commitBottleFromLatestState(idx),
        onReleaseShuffleLock: (idx) => this.releaseLock(idx, `shuffle-${runId}`),
        onReleaseCausalLock: (idx, evt) => {
          const evIdx = result.events.indexOf(evt);
          if (evIdx >= 0) {
            this.releaseLock(idx, `shuffle-causal-${runId}-${evIdx}`);
          }
        },
        onEventCue: this.options.onEventCue,
      });
    } finally {
      for (const { bottle, lockId } of runLocks) {
        this.releaseLock(bottle, lockId);
      }
      this.activeRunCount = Math.max(0, this.activeRunCount - 1);
      if (!this.hasActiveAnimations()) {
        this.options.onAnimationComplete?.();
      }
    }
  }

  public highlightHint(move: Move | null): void {
    this.currentHint = move;
    for (const view of this.bottleViews.values()) {
      view.setHinted(move !== null && (view.bottleIndex === move.from || view.bottleIndex === move.to));
    }
    this.redrawHintOverlay();
  }

  public updateSettings(settings: Partial<BoardRenderSettings>): void {
    const prevBg = this.settings.backgroundUrl;
    this.settings = {
      ...this.settings,
      ...settings,
      instantMode: settings.instantMode ?? this.settings.instantMode,
    };

    this.vfx.setOptions({
      reducedMotion: this.settings.reducedMotion,
      instantMode: this.settings.instantMode,
    });

    if (this.initialized) {
      const { width, height } = this.getViewportSize();
      if (this.settings.backgroundUrl !== prevBg) {
        void this.refreshBackgroundTexture(width, height);
      }
      if (this.latestEngineState) {
        this.renderLatestState(false);
      }
    }
  }

  public getBottlesLayout(): BottleLayoutInfo[] {
    if (!this.currentLayout && this.latestEngineState) {
      const { width, height } = this.getViewportSize();
      this.currentLayout = computeBoardLayout(this.latestEngineState.bottles, width, height);
    }
    if (!this.currentLayout) return [];
    return this.currentLayout.bottles.map((b) => ({
      index: b.index,
      pos: { ...b.pos },
      screenBounds: { ...b.screenBounds },
    }));
  }

  public resize(): void {
    if (!this.initialized || this.destroyed) return;
    const { width, height } = this.getViewportSize();
    this.app.renderer.resize(width, height);
    this.updateBackdropGeometry(width, height);
    void this.refreshBackgroundTexture(width, height);
    if (this.latestEngineState) {
      this.renderLatestState(false);
    }
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this.resizeRafId !== null) {
      cancelAnimationFrame(this.resizeRafId);
      this.resizeRafId = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    this.pourAnimator.cancel();
    this.bottleLocks.clear();
    this.queuedTapByBottle.clear();
    this.vfx.clearAll();

    if (this.tickerBound) {
      this.app.ticker.remove(this.tickerBound);
      this.tickerBound = null;
    }

    for (const view of this.bottleViews.values()) {
      view.destroy({ children: true });
    }
    this.bottleViews.clear();

    if (this.initialized) {
      this.app.destroy({ removeView: true }, { children: true });
    }
  }

  private isLocked(bottleIndex: number): boolean {
    if (this.settings.instantMode) return false;
    const locks = this.bottleLocks.get(bottleIndex);
    return locks !== undefined && locks.size > 0;
  }

  private acquireLock(bottleIndex: number, lockId: string): void {
    let set = this.bottleLocks.get(bottleIndex);
    if (!set) {
      set = new Set<string>();
      this.bottleLocks.set(bottleIndex, set);
    }
    set.add(lockId);
  }

  private releaseLock(bottleIndex: number, lockId: string): void {
    const set = this.bottleLocks.get(bottleIndex);
    if (!set || !set.has(lockId)) return;
    set.delete(lockId);
    if (set.size === 0) {
      this.bottleLocks.delete(bottleIndex);
      this.bottleViews.get(bottleIndex)?.setQueuedCue(false);
      if (this.queuedTapByBottle.has(bottleIndex)) {
        this.queuedTapByBottle.delete(bottleIndex);
        queueMicrotask(() => {
          if (!this.destroyed) {
            this.handleBottleTap(bottleIndex);
          }
        });
      }
    }
  }

  private commitBottleFromLatestState(bottleIndex: number): void {
    if (this.destroyed || !this.latestEngineState || !this.initialized) return;
    const bottle = this.latestEngineState.bottles.find((b) => b.index === bottleIndex);
    const view = this.bottleViews.get(bottleIndex);
    if (!bottle || !view) return;

    const layout =
      this.currentLayout?.bottles.find((b) => b.index === bottleIndex) ?? view.layout;
    if (!layout) return;

    view.update(bottle, this.latestEngineState, layout, {
      colorSymbols: this.settings.colorSymbols,
      reducedMotion: this.settings.reducedMotion,
      instantMode: this.settings.instantMode,
    });
  }

  private getViewportSize(): { width: number; height: number } {
    const width = Math.max(240, this.container.clientWidth || this.app.screen?.width || 360);
    const height = Math.max(240, this.container.clientHeight || this.app.screen?.height || 540);
    return { width, height };
  }

  private renderLatestState(forceAll: boolean): void {
    if (!this.latestEngineState || !this.initialized || this.destroyed) return;

    const { width, height } = this.getViewportSize();
    const layout = computeBoardLayout(this.latestEngineState.bottles, width, height);
    this.currentLayout = layout;

    const activeIndices = new Set<number>();
    const hooks = getMechanicHooks();
    const renderOpts = {
      colorSymbols: this.settings.colorSymbols,
      reducedMotion: this.settings.reducedMotion,
      instantMode: this.settings.instantMode,
    };

    for (const bLayout of layout.orderedBottles) {
      activeIndices.add(bLayout.index);
      const bottle = this.latestEngineState.bottles.find((b) => b.index === bLayout.index);
      if (!bottle) continue;

      let view = this.bottleViews.get(bLayout.index);
      const isNew = !view;
      if (!view) {
        view = new BottleView(bLayout.index, (tappedIdx) => this.handleBottleTap(tappedIdx));
        this.bottleViews.set(bLayout.index, view);
        this.bottlesLayer.addChild(view);
      } else if (view.parent === this.bottlesLayer && !view.animatingPour) {
        // Maintain visual top-to-bottom, left-to-right display order for resting bottles
        this.bottlesLayer.addChild(view);
      }

      if (!forceAll && !isNew && (this.isLocked(bLayout.index) || view.animatingPour)) {
        // Keep locked/animating bottle's snapshot untouched; update layout target only
        view.updateLayoutOnly(bLayout, renderOpts);
      } else {
        view.update(bottle, this.latestEngineState, bLayout, renderOpts);
        view.setSelected(this.selectedIndex === bLayout.index, true);
      }

      view.setHinted(
        this.currentHint !== null &&
          (this.currentHint.from === bLayout.index || this.currentHint.to === bLayout.index),
      );
    }

    for (const [idx, view] of this.bottleViews.entries()) {
      if (!activeIndices.has(idx)) {
        for (const hook of hooks) {
          hook.clearBottle?.(idx);
        }
        this.bottlesLayer.removeChild(view);
        view.destroy({ children: true });
        this.bottleViews.delete(idx);
      }
    }

    this.redrawHintOverlay();
  }

  private handleBottleTap(tappedIndex: number): void {
    if (this.destroyed || !this.latestEngineState) return;

    const tappedBottle = this.latestEngineState.bottles.find((b) => b.index === tappedIndex);
    if (!tappedBottle) return;

    if (this.shufflePickMode) {
      if (this.isLocked(tappedIndex)) {
        this.bottleViews.get(tappedIndex)?.playBusyWiggle();
        this.options.onInteractionCue?.('invalid');
        return;
      }
      if (!canAttemptShuffleOnBottle(tappedBottle)) {
        this.bottleViews.get(tappedIndex)?.playInvalidNudge();
        this.options.onInteractionCue?.('invalid');
        return;
      }
      this.options.onShuffleAttempt?.(tappedIndex);
      return;
    }

    // Per-bottle locking: queue <= 1 tap per locked bottle, or play busy wiggle if already queued
    if (this.isLocked(tappedIndex)) {
      if (!this.queuedTapByBottle.has(tappedIndex)) {
        this.queuedTapByBottle.set(tappedIndex, tappedIndex);
        this.bottleViews.get(tappedIndex)?.setQueuedCue(true);
      } else {
        this.bottleViews.get(tappedIndex)?.playBusyWiggle();
        this.options.onInteractionCue?.('invalid');
      }
      return;
    }

    if (this.selectedIndex === null) {
      if (isBottleEmpty(tappedBottle) || tappedBottle.completed || isOriginBlocked(tappedBottle)) {
        this.bottleViews.get(tappedIndex)?.playInvalidNudge();
        this.options.onInteractionCue?.('invalid');
        return;
      }
      this.selectedIndex = tappedIndex;
      this.bottleViews.get(tappedIndex)?.setSelected(true, false);
      this.options.onInteractionCue?.('select');
      return;
    }

    if (this.selectedIndex === tappedIndex) {
      this.selectedIndex = null;
      this.bottleViews.get(tappedIndex)?.setSelected(false, false);
      this.options.onInteractionCue?.('deselect');
      return;
    }

    const from = this.selectedIndex;
    this.lastAttempt = { from, to: tappedIndex };
    this.options.onPourAttempt(from, tappedIndex);
  }

  private redrawHintOverlay(): void {
    this.hintLayer.removeChildren().forEach((c) => c.destroy());
    if (!this.currentHint || !this.currentLayout) return;

    const fromLayout = this.currentLayout.bottles.find((b) => b.index === this.currentHint!.from);
    const toLayout = this.currentLayout.bottles.find((b) => b.index === this.currentHint!.to);
    if (!fromLayout || !toLayout) return;

    const x1 = fromLayout.x;
    const y1 = fromLayout.y - fromLayout.dims.height - 10;
    const x2 = toLayout.x;
    const y2 = toLayout.y - toLayout.dims.height - 10;
    const midX = (x1 + x2) * 0.5;
    const midY = Math.min(y1, y2) - Math.max(26, Math.abs(x2 - x1) * 0.2);

    const g = new Graphics();
    g.moveTo(x1, y1)
      .quadraticCurveTo(midX, midY, x2, y2)
      .stroke({ width: 3.5, color: THEME.glass.hintGlow, alpha: 0.9, cap: 'round' });

    const angle = Math.atan2(y2 - midY, x2 - midX);
    const headLen = 10;
    g.moveTo(x2, y2)
      .lineTo(x2 - Math.cos(angle - 0.5) * headLen, y2 - Math.sin(angle - 0.5) * headLen)
      .moveTo(x2, y2)
      .lineTo(x2 - Math.cos(angle + 0.5) * headLen, y2 - Math.sin(angle + 0.5) * headLen)
      .stroke({ width: 3.5, color: THEME.glass.hintGlow, alpha: 0.95, cap: 'round' });

    this.hintLayer.addChild(g);
  }

  private updateBackdropGeometry(width: number, height: number): void {
    this.bgFallback.clear();
    this.bgFallback.rect(0, 0, width, height).fill({ color: THEME.ui.backdropFallback });

    if (this.bgSprite.texture && this.bgSprite.texture !== Texture.EMPTY) {
      const texW = Math.max(1, this.bgSprite.texture.width);
      const texH = Math.max(1, this.bgSprite.texture.height);
      const scale = Math.max(width / texW, height / texH);
      this.bgSprite.scale.set(scale);
      this.bgSprite.x = width * 0.5;
      this.bgSprite.y = height * 0.5;
    }

    // Calm center readability vignette
    this.bgVignette.clear();
    this.bgVignette.rect(0, 0, width, height).fill({ color: 0x120c1b, alpha: 0.24 });
    this.bgLayer.hitArea = new Rectangle(0, 0, width, height);
  }

  private resolveBackgroundUrl(width: number, height: number): string {
    if (this.settings.backgroundUrl) return this.settings.backgroundUrl;
    const orientation = height >= width ? 'portrait' : 'landscape';
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const scaleTag = dpr > 1.25 ? '@2x' : '@1x';
    return `/art/bg/apothecary-evening-${orientation}${scaleTag}.webp`;
  }

  private async refreshBackgroundTexture(width: number, height: number): Promise<void> {
    const url = this.resolveBackgroundUrl(width, height);
    if (url === this.loadedBgUrl) return;
    this.loadedBgUrl = url;

    try {
      const tex = await Assets.load<Texture>(url);
      if (this.destroyed || this.loadedBgUrl !== url) return;
      this.bgSprite.texture = tex;
      const size = this.getViewportSize();
      this.updateBackdropGeometry(size.width, size.height);
    } catch {
      // Fallback gradient/solid backdrop remains visible if offline or headless without asset
    }
  }
}
