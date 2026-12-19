import { Container, Graphics, Text } from 'pixi.js';
import type { BottleCellState, BottleState, EngineEvent, GameState, PourResult } from '../engine/types';
import type { BottleView } from './BottleView';
import { getMechanicHooks } from './mechanics/index';
import { getPaletteEntry, THEME } from './theme';
import type { VfxManager } from './Vfx';

export type ExtendedEngineEvent =
  | EngineEvent
  | { type: 'Shuffled'; bottle: number; color: number; amount: number };

export interface ShuffleAnimationResult {
  ok: boolean;
  reason?: string;
  events: readonly ExtendedEngineEvent[];
  state: GameState;
}

export interface PourStreamStartInfo {
  amount: number;
  fillBefore: number;
  fillAfter: number;
  durationMs: number;
  color: number;
}

export interface PourAnimationParams {
  result: PourResult;
  prevState: GameState;
  nextState: GameState;
  getBottleView: (index: number) => BottleView | undefined;
  streamLayer: Container;
  vfx: VfxManager;
  boardWidth: number;
  boardHeight: number;
  reducedMotion: boolean;
  instantMode: boolean;
  onCommitBottle: (bottleIndex: number) => void;
  onReleaseSourceLock: (bottleIndex: number) => void;
  onReleaseTargetLock: (bottleIndex: number) => void;
  onReleaseCausalLock: (bottleIndex: number, event: EngineEvent) => void;
  onPourStreamStart?: (info: PourStreamStartInfo) => void;
  onEventCue?: (event: EngineEvent) => void;
}

export interface ShuffleAnimationParams {
  bottleIndex: number;
  result: ShuffleAnimationResult;
  prevState: GameState;
  getBottleView: (index: number) => BottleView | undefined;
  streamLayer: Container;
  vfx: VfxManager;
  boardWidth: number;
  boardHeight: number;
  reducedMotion: boolean;
  instantMode: boolean;
  onCommitBottle: (bottleIndex: number) => void;
  onReleaseShuffleLock: (bottleIndex: number) => void;
  onReleaseCausalLock: (bottleIndex: number, event: EngineEvent) => void;
  onEventCue?: (event: EngineEvent) => void;
}

interface ActiveSession {
  cancelled: boolean;
  speedMultiplier: number;
  cleanup: () => void;
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function countFilledCells(bottle: BottleState): number {
  let count = 0;
  for (let i = 0; i < bottle.cells.length; i++) {
    if (bottle.cells[i] !== null) count++;
    else break;
  }
  return count;
}

function computeBottomRun(bottle: BottleState): { len: number; cells: BottleCellState[] } {
  const filled = countFilledCells(bottle);
  if (filled === 0) return { len: 0, cells: [] };
  const first = bottle.cells[0];
  if (!first) return { len: 0, cells: [] };
  const isHidden = first.hidden || first.kind === 2;
  let len = 1;
  while (len < filled) {
    const c = bottle.cells[len];
    if (!c) break;
    const cHidden = c.hidden || c.kind === 2;
    if (c.color === first.color && cHidden === isHidden) {
      len++;
    } else {
      break;
    }
  }
  const cells: BottleCellState[] = [];
  for (let i = 0; i < len; i++) {
    const c = bottle.cells[i];
    if (c) cells.push(c);
  }
  return { len, cells };
}

export class PourAnimator {
  private readonly activeSessions = new Set<ActiveSession>();
  private readonly returningSessions = new Map<number, ActiveSession>();

  public hasActiveAnimations(): boolean {
    return this.activeSessions.size > 0;
  }

  public cancel(): void {
    const sessions = Array.from(this.activeSessions);
    for (const session of sessions) {
      session.cancelled = true;
      session.cleanup();
    }
    this.activeSessions.clear();
    this.returningSessions.clear();
  }

  private cancelReturnFor(bottleIndex: number): void {
    const ret = this.returningSessions.get(bottleIndex);
    if (ret) {
      ret.cancelled = true;
      ret.cleanup();
      this.returningSessions.delete(bottleIndex);
    }
  }

  private accelerateReturnFor(bottleIndex: number): void {
    const ret = this.returningSessions.get(bottleIndex);
    if (ret) {
      ret.speedMultiplier = 3.0;
    }
  }

  public async play(params: PourAnimationParams): Promise<void> {
    const {
      result,
      prevState,
      nextState,
      getBottleView,
      streamLayer,
      vfx,
      boardWidth,
      boardHeight,
      reducedMotion,
      instantMode,
      onCommitBottle,
      onReleaseSourceLock,
      onReleaseTargetLock,
      onReleaseCausalLock,
      onPourStreamStart,
      onEventCue,
    } = params;

    const pouredEvt = result.events.find(
      (e): e is Extract<EngineEvent, { type: 'Poured' }> => e.type === 'Poured',
    );
    const causalEvents = result.events.filter((e) => e !== pouredEvt);

    if (instantMode || !pouredEvt) {
      if (pouredEvt) {
        onCommitBottle(pouredEvt.from);
        onCommitBottle(pouredEvt.to);
        onReleaseSourceLock(pouredEvt.from);
        onReleaseTargetLock(pouredEvt.to);
      }
      await this.dispatchCausalEvents(
        causalEvents,
        nextState,
        getBottleView,
        vfx,
        boardWidth,
        boardHeight,
        reducedMotion,
        true,
        onCommitBottle,
        onReleaseCausalLock,
        onEventCue,
      );
      return;
    }

    const fromView = getBottleView(pouredEvt.from);
    const toView = getBottleView(pouredEvt.to);
    const prevFrom = prevState.bottles.find((b) => b.index === pouredEvt.from);
    const prevTo = prevState.bottles.find((b) => b.index === pouredEvt.to);

    if (!fromView || !toView || !fromView.layout || !toView.layout || !prevFrom || !prevTo) {
      onCommitBottle(pouredEvt.from);
      onCommitBottle(pouredEvt.to);
      onReleaseSourceLock(pouredEvt.from);
      onReleaseTargetLock(pouredEvt.to);
      await this.dispatchCausalEvents(
        causalEvents,
        nextState,
        getBottleView,
        vfx,
        boardWidth,
        boardHeight,
        reducedMotion,
        false,
        onCommitBottle,
        onReleaseCausalLock,
        onEventCue,
      );
      return;
    }

    // If `from` was finishing a previous return leg, seamlessly pick up from its current air pose.
    this.cancelReturnFor(pouredEvt.from);
    // If `to` is still returning, accelerate its landing so it rests before stream arrives.
    this.accelerateReturnFor(pouredEvt.to);

    const initialFromLayout = fromView.layout;
    const initialToLayout = toView.layout;
    const fromDims = initialFromLayout.dims;

    onEventCue?.(pouredEvt);

    const filledFromBefore = countFilledCells(prevFrom);
    const filledToBefore = countFilledCells(prevTo);
    const emptyFraction = Math.min(
      1,
      Math.max(0, 1 - filledFromBefore / Math.max(1, prevFrom.capacity)),
    );
    // 62°–74° pour tilt depending on remaining fill height
    const tiltDeg = reducedMotion ? 26 : 62 + emptyFraction * 12;

    // Analytic mouth-to-lip alignment around bottle bottom pivot (0, 0)
    const lipLocalY = -fromDims.height + fromDims.lipHeight * 0.3;
    const computePourTarget = (
      fl: NonNullable<BottleView['layout']>,
      tl: NonNullable<BottleView['layout']>,
      preferredDir: number,
    ) => {
      const fd = fl.dims;
      const td = tl.dims;
      const tryDir = (d: number) => {
        const rad = ((d * tiltDeg) * Math.PI) / 180;
        const desiredLipX = tl.x - d * Math.min(4, td.neckWidth * 0.08);
        const desiredLipY = tl.y - td.height - Math.max(14, fd.width * 0.28);
        const rawX = desiredLipX + lipLocalY * Math.sin(rad);
        const rawY = desiredLipY - lipLocalY * Math.cos(rad);
        return { d, rad, rawX, rawY };
      };
      let pose = tryDir(preferredDir);
      if (
        (preferredDir === 1 && pose.rawX < fd.width * 0.28) ||
        (preferredDir === -1 && pose.rawX > boardWidth - fd.width * 0.28)
      ) {
        const flipped = tryDir(-preferredDir);
        if (flipped.rawX >= fd.width * 0.28 && flipped.rawX <= boardWidth - fd.width * 0.28) {
          pose = flipped;
        }
      }
      return {
        dir: pose.d,
        targetTiltRad: pose.rad,
        targetAnchorX: Math.max(fd.width * 0.22, Math.min(boardWidth - fd.width * 0.22, pose.rawX)),
        targetAnchorY: Math.max(fd.width * 0.4, pose.rawY),
      };
    };

    const preferredDir = initialFromLayout.x <= initialToLayout.x ? 1 : -1;
    const { dir, targetTiltRad, targetAnchorX, targetAnchorY } = computePourTarget(
      initialFromLayout,
      initialToLayout,
      preferredDir,
    );

    const startX = fromView.x || initialFromLayout.x;
    const startY = (fromView.y || initialFromLayout.y) + fromView.bodyContainer.y;
    const startRot = fromView.bodyContainer.rotation;
    const controlX = (startX + targetAnchorX) * 0.5;
    const controlY = Math.min(startY, targetAnchorY) - (reducedMotion ? 10 : 26);

    const moveDist = Math.hypot(targetAnchorX - startX, targetAnchorY - startY);
    const isTall = prevFrom.isLongBottle || prevTo.isLongBottle;

    const moveDurationMs = reducedMotion
      ? 90
      : Math.max(isTall ? 200 : 210, Math.min(255, (moveDist / 70) * 180));
    const streamDurationMs = reducedMotion ? 140 : isTall ? 540 : 480;
    const returnDurationMs = reducedMotion
      ? 90
      : Math.max(isTall ? 260 : 240, Math.min(300, (moveDist / 120) * 200));
    const settleDurationMs = reducedMotion ? 45 : 120;

    // Keep source & stream cleanly above resting bottles
    if (fromView.parent) {
      fromView.parent.addChild(fromView);
    }
    const streamGraphics = new Graphics();
    streamLayer.addChild(streamGraphics);

    fromView.setAnimatingPour(true);
    fromView.bodyContainer.y = 0;
    fromView.x = startX;
    fromView.y = startY;

    const pal = getPaletteEntry(pouredEvt.color);
    let streamStarted = false;
    let rippleSpawned = false;
    let rafId = 0;

    // Keep source pre-pour snapshot pinned on fromView & target pre-pour snapshot pinned on toView
    fromView.setLiquidOverride({ fractionalTopDelta: 0 });
    toView.setLiquidOverride({ fractionalTopDelta: 0 });

    const runStreamPhase = (): Promise<boolean> =>
      new Promise((resolve) => {
        let resolved = false;
        let startTime: number | null = null;
        const tMoveEnd = moveDurationMs;
        const tStreamEnd = tMoveEnd + streamDurationMs;

        const session: ActiveSession = {
          cancelled: false,
          speedMultiplier: 1,
          cleanup: () => {
            if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
              cancelAnimationFrame(rafId);
              rafId = 0;
            }
            streamGraphics.clear();
            if (streamGraphics.parent) streamGraphics.parent.removeChild(streamGraphics);
            if (!streamGraphics.destroyed) streamGraphics.destroy();
            fromView.setAnimatingPour(false);
            const fl = fromView.layout ?? initialFromLayout;
            fromView.x = fl.x;
            fromView.y = fl.y;
            fromView.bodyContainer.rotation = 0;
            fromView.bodyContainer.x = 0;
            fromView.bodyContainer.y = 0;
            this.activeSessions.delete(session);
            if (!resolved) {
              resolved = true;
              resolve(false);
            }
          },
        };
        this.activeSessions.add(session);

        const finishStreamNormally = () => {
          if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
          streamGraphics.clear();
          if (streamGraphics.parent) streamGraphics.parent.removeChild(streamGraphics);
          if (!streamGraphics.destroyed) streamGraphics.destroy();
          this.activeSessions.delete(session);
          if (!resolved) {
            resolved = true;
            resolve(true);
          }
        };

        const step = (now: number) => {
          if (session.cancelled) {
            session.cleanup();
            return;
          }
          if (startTime === null) startTime = now;
          const elapsed = now - startTime;

          const curFromLayout = fromView.layout ?? initialFromLayout;
          const curToLayout = toView.layout ?? initialToLayout;
          const curFromDims = curFromLayout.dims;
          const curToDims = curToLayout.dims;
          const pose =
            curToLayout === initialToLayout && curFromLayout === initialFromLayout
              ? { targetTiltRad, targetAnchorX, targetAnchorY }
              : computePourTarget(curFromLayout, curToLayout, dir);

          if (elapsed < tMoveEnd) {
            // Stage 2: Smooth Bezier glide to above/beside target + start tilting
            const p = easeInOutCubic(elapsed / moveDurationMs);
            const inv = 1 - p;
            fromView.x = inv * inv * startX + 2 * inv * p * controlX + p * p * pose.targetAnchorX;
            fromView.y = inv * inv * startY + 2 * inv * p * controlY + p * p * pose.targetAnchorY;
            fromView.bodyContainer.rotation =
              startRot + (pose.targetTiltRad * 0.45 - startRot) * p;
          } else if (elapsed < tStreamEnd) {
            if (!streamStarted) {
              streamStarted = true;
              onPourStreamStart?.({
                amount: pouredEvt.amount,
                fillBefore: filledToBefore / Math.max(1, prevTo.capacity),
                fillAfter: Math.min(1, (filledToBefore + pouredEvt.amount) / Math.max(1, prevTo.capacity)),
                durationMs: streamDurationMs,
                color: pouredEvt.color,
              });
            }

            const sp = (elapsed - tMoveEnd) / streamDurationMs;
            const tiltIn = Math.min(1, sp / 0.2);
            fromView.x = pose.targetAnchorX;
            fromView.y = pose.targetAnchorY;
            fromView.bodyContainer.rotation =
              pose.targetTiltRad * (0.45 + 0.55 * easeOutCubic(tiltIn));

            // Synced source drain & target rise (20% onset)
            fromView.setLiquidOverride({
              fractionalTopDelta: -pouredEvt.amount * easeInOutCubic(sp),
            });

            const fillProgress = sp < 0.2 ? 0 : Math.min(1, (sp - 0.2) / 0.8);
            toView.setLiquidOverride({
              fractionalTopDelta: pouredEvt.amount * easeOutCubic(fillProgress),
              risingColor: pouredEvt.color,
            });

            // Compute exact rotated mouth coordinates in board space
            const curLipLocalY = -curFromDims.height + curFromDims.lipHeight * 0.3;
            const cosR = Math.cos(fromView.bodyContainer.rotation);
            const sinR = Math.sin(fromView.bodyContainer.rotation);
            const lipWorldX = fromView.x - curLipLocalY * sinR;
            const lipWorldY = fromView.y + curLipLocalY * cosR;

            const toFilledNow =
              filledToBefore + pouredEvt.amount * easeOutCubic(fillProgress);
            const targetSurfaceY =
              curToLayout.y - curToDims.innerBottomOffset - toFilledNow * curToDims.cellHeight;

            if (!rippleSpawned && sp >= 0.2) {
              rippleSpawned = true;
              vfx.spawnPourRipple(curToLayout.x, targetSurfaceY, pouredEvt.color, curToDims.innerWidth);
              toView.triggerSlosh(0.95, dir);
            }

            // Curved colour-matched liquid stream + specular highlight core
            streamGraphics.clear();
            const taper = 1 - (0.25 * Math.max(0, sp - 0.85)) / 0.15;
            const streamW = Math.max(
              3,
              curToDims.neckWidth * THEME.liquid.pourStreamWidthRatio * taper,
            );
            const endY = Math.max(lipWorldY + 6, targetSurfaceY);
            const ctrlX = (lipWorldX + curToLayout.x) * 0.5;
            const ctrlY = lipWorldY + (endY - lipWorldY) * 0.32;

            streamGraphics
              .moveTo(lipWorldX, lipWorldY)
              .quadraticCurveTo(ctrlX, ctrlY, curToLayout.x, endY)
              .stroke({
                width: streamW,
                color: pal.primaryNum,
                alpha: 0.95,
                cap: 'round',
              });
            streamGraphics
              .moveTo(lipWorldX - streamW * 0.18, lipWorldY + 2)
              .quadraticCurveTo(
                ctrlX - streamW * 0.18,
                ctrlY,
                curToLayout.x - streamW * 0.15,
                endY,
              )
              .stroke({
                width: Math.max(1.2, streamW * 0.34),
                color: pal.highlightNum,
                alpha: 0.7,
                cap: 'round',
              });
          } else {
            finishStreamNormally();
            return;
          }

          rafId = requestAnimationFrame(step);
        };

        rafId = requestAnimationFrame(step);
      });

    const completedStream = await runStreamPhase();
    if (!completedStream) {
      return;
    }

    // Stream has ended: commit both source and target immediately so liquid height never lags or snaps.
    onCommitBottle(pouredEvt.from);
    onReleaseSourceLock(pouredEvt.from);
    onCommitBottle(pouredEvt.to);

    // Launch independent return-to-slot leg for source bottle (non-blocking for source re-selection)
    const runReturnPhase = (): Promise<void> =>
      new Promise((resolve) => {
        let resolved = false;
        let lastTime: number | null = null;
        let accumMs = 0;
        let retRaf = 0;
        const retStartX = fromView.x;
        const retStartY = fromView.y;
        const retStartRot = fromView.bodyContainer.rotation;

        const session: ActiveSession = {
          cancelled: false,
          speedMultiplier: 1,
          cleanup: () => {
            if (retRaf !== 0 && typeof cancelAnimationFrame === 'function') {
              cancelAnimationFrame(retRaf);
              retRaf = 0;
            }
            fromView.setAnimatingPour(false);
            const fl = fromView.layout ?? initialFromLayout;
            fromView.x = fl.x;
            fromView.y = fl.y;
            fromView.bodyContainer.rotation = 0;
            fromView.bodyContainer.x = 0;
            fromView.bodyContainer.y = 0;
            this.activeSessions.delete(session);
            if (this.returningSessions.get(pouredEvt.from) === session) {
              this.returningSessions.delete(pouredEvt.from);
            }
            if (!resolved) {
              resolved = true;
              resolve();
            }
          },
        };

        this.activeSessions.add(session);
        this.returningSessions.set(pouredEvt.from, session);

        const step = (now: number) => {
          if (session.cancelled) {
            session.cleanup();
            return;
          }
          if (lastTime === null) lastTime = now;
          const dtMs = Math.min(50, now - lastTime) * session.speedMultiplier;
          lastTime = now;
          accumMs += dtMs;

          const rp = Math.min(1, accumMs / returnDurationMs);
          const eased = easeOutCubic(rp);
          const fl = fromView.layout ?? initialFromLayout;

          fromView.x = retStartX + (fl.x - retStartX) * eased;
          fromView.y = retStartY + (fl.y - retStartY) * eased;
          fromView.bodyContainer.rotation = retStartRot * (1 - eased);

          if (rp >= 1) {
            session.cleanup();
            fromView.triggerSlosh(0.32, -dir);
            return;
          }
          retRaf = requestAnimationFrame(step);
        };

        retRaf = requestAnimationFrame(step);
      });

    // Target settle (~100 ms slosh settle) before unlocking target (keep slosh phase/direction continuous)
    const runTargetSettle = (): Promise<void> =>
      new Promise((resolve) => {
        let resolved = false;
        let startTime: number | null = null;
        let settleRaf = 0;
        toView.triggerSlosh(0.45, dir);

        const session: ActiveSession = {
          cancelled: false,
          speedMultiplier: 1,
          cleanup: () => {
            if (settleRaf !== 0 && typeof cancelAnimationFrame === 'function') {
              cancelAnimationFrame(settleRaf);
              settleRaf = 0;
            }
            this.activeSessions.delete(session);
            if (!resolved) {
              resolved = true;
              resolve();
            }
          },
        };
        this.activeSessions.add(session);

        const step = (now: number) => {
          if (session.cancelled) {
            session.cleanup();
            return;
          }
          if (startTime === null) startTime = now;
          if (now - startTime >= settleDurationMs) {
            session.cleanup();
            onReleaseTargetLock(pouredEvt.to);
            return;
          }
          settleRaf = requestAnimationFrame(step);
        };

        settleRaf = requestAnimationFrame(step);
      });

    await Promise.all([
      runReturnPhase(),
      runTargetSettle(),
      this.dispatchCausalEvents(
        causalEvents,
        nextState,
        getBottleView,
        vfx,
        boardWidth,
        boardHeight,
        reducedMotion,
        false,
        onCommitBottle,
        onReleaseCausalLock,
        onEventCue,
      ),
    ]);
  }

  public async playShuffle(params: ShuffleAnimationParams): Promise<void> {
    const {
      bottleIndex,
      result,
      prevState,
      getBottleView,
      streamLayer,
      vfx,
      boardWidth,
      boardHeight,
      reducedMotion,
      instantMode,
      onCommitBottle,
      onReleaseShuffleLock,
      onReleaseCausalLock,
      onEventCue,
    } = params;

    const prevBottle = prevState.bottles.find((b) => b.index === bottleIndex);
    const view = getBottleView(bottleIndex);
    const causalEvents = result.events.filter(
      (e): e is EngineEvent => e.type !== 'Shuffled',
    );

    const run = prevBottle ? computeBottomRun(prevBottle) : { len: 0, cells: [] };
    const filled = prevBottle ? countFilledCells(prevBottle) : 0;
    const remainingCount = filled - run.len;

    if (
      instantMode ||
      !prevBottle ||
      !view ||
      !view.layout ||
      run.len <= 0 ||
      remainingCount <= 0
    ) {
      onCommitBottle(bottleIndex);
      onReleaseShuffleLock(bottleIndex);
      await this.dispatchCausalEvents(
        causalEvents,
        result.state,
        getBottleView,
        vfx,
        boardWidth,
        boardHeight,
        reducedMotion,
        instantMode,
        onCommitBottle,
        onReleaseCausalLock,
        onEventCue,
      );
      return;
    }

    const layout = view.layout;
    const dims = layout.dims;
    const movingTopCell = run.cells[0];
    const isHidden = movingTopCell.hidden || movingTopCell.kind === 2;
    const pal = getPaletteEntry(movingTopCell.color);
    const blockW = dims.innerWidth;
    const blockH = run.len * dims.cellHeight;

    // Build moving block visual (preserving `?` mist if hidden!)
    const movingContainer = new Container();
    const blockG = new Graphics();
    const hw = blockW * 0.5;
    if (isHidden) {
      blockG
        .roundRect(-hw, -blockH * 0.5, blockW, blockH, 4)
        .fill({ color: THEME.liquid.hiddenFill, alpha: THEME.liquid.hiddenMistAlpha })
        .stroke({ width: 1.6, color: THEME.lighting.inkColor, alpha: 0.5 });
      const qTxt = new Text({
        text: '?',
        style: {
          fontFamily: 'system-ui, sans-serif',
          fontSize: Math.max(11, Math.min(20, Math.round(Math.min(blockW, blockH) * 0.55))),
          fontWeight: '700',
          fill: THEME.liquid.hiddenQuestionInk,
          stroke: { color: THEME.lighting.inkColor, width: 3 },
        },
      });
      qTxt.anchor.set(0.5);
      movingContainer.addChild(blockG, qTxt);
    } else {
      blockG
        .roundRect(-hw, -blockH * 0.5, blockW, blockH, 4)
        .fill({ color: pal.primaryNum, alpha: 0.96 });
      blockG
        .rect(-hw + blockW * 0.08, -blockH * 0.5 + 2, Math.max(2, blockW * 0.14), Math.max(2, blockH - 4))
        .fill({ color: pal.highlightNum, alpha: 0.45 });
      blockG
        .ellipse(0, -blockH * 0.5, hw, Math.min(3.5, dims.cellHeight * 0.2))
        .fill({ color: pal.highlightNum, alpha: 0.92 });
      movingContainer.addChild(blockG);
    }

    const startCenterY =
      layout.y - dims.innerBottomOffset - (run.len * 0.5) * dims.cellHeight;
    const lipHoverY = layout.y - dims.height - blockH * 0.5 - 14;
    const endCenterY =
      layout.y - dims.innerBottomOffset - (remainingCount + run.len * 0.5) * dims.cellHeight;

    movingContainer.x = layout.x;
    movingContainer.y = startCenterY;
    streamLayer.addChild(movingContainer);

    const durationMs = reducedMotion ? 170 : 420;
    let rafId = 0;
    let startTime: number | null = null;

    const completed = await new Promise<boolean>((resolve) => {
      let resolved = false;
      const session: ActiveSession = {
        cancelled: false,
        speedMultiplier: 1,
        cleanup: () => {
          if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
          if (movingContainer.parent) movingContainer.parent.removeChild(movingContainer);
          if (!movingContainer.destroyed) movingContainer.destroy({ children: true });
          this.activeSessions.delete(session);
          if (!resolved) {
            resolved = true;
            resolve(false);
          }
        },
      };
      this.activeSessions.add(session);

      const finish = () => {
        if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        if (movingContainer.parent) movingContainer.parent.removeChild(movingContainer);
        if (!movingContainer.destroyed) movingContainer.destroy({ children: true });
        this.activeSessions.delete(session);
        if (!resolved) {
          resolved = true;
          resolve(true);
        }
      };

      const step = (now: number) => {
        if (session.cancelled) {
          session.cleanup();
          return;
        }
        if (startTime === null) startTime = now;
        const t = Math.min(1, Math.max(0, (now - startTime) / durationMs));
        const curLayout = view.layout ?? layout;
        const curDims = curLayout.dims;

        if (t < 0.34) {
          // Lift bottom run out of bottle while upper layers slide down
          const p = easeOutCubic(t / 0.34);
          view.setLiquidOverride({
            skipBottomCells: run.len,
            verticalShiftSlots: run.len * (1 - p),
          });
          movingContainer.x = curLayout.x;
          movingContainer.y = startCenterY + (lipHoverY - startCenterY) * p;
          movingContainer.scale.set(1 + 0.06 * p, 1 - 0.04 * p);
        } else if (t < 0.66) {
          // Arc smoothly over bottle lip
          const p = (t - 0.34) / 0.32;
          view.setLiquidOverride({
            skipBottomCells: run.len,
            verticalShiftSlots: 0,
          });
          const arcOffset = reducedMotion ? 0 : Math.sin(p * Math.PI) * curDims.bodyWidth * 0.36;
          movingContainer.x = curLayout.x + arcOffset;
          movingContainer.y = lipHoverY - Math.sin(p * Math.PI) * (reducedMotion ? 4 : 16);
          movingContainer.rotation = reducedMotion ? 0 : Math.sin(p * Math.PI) * 0.14;
          movingContainer.scale.set(1.04);
        } else {
          // Drop cleanly onto top of bottle
          const p = easeInOutCubic((t - 0.66) / 0.34);
          view.setLiquidOverride({
            skipBottomCells: run.len,
            verticalShiftSlots: 0,
          });
          movingContainer.x = curLayout.x;
          movingContainer.y = lipHoverY + (endCenterY - lipHoverY) * p;
          movingContainer.rotation = 0;
          movingContainer.scale.set(1.04 - 0.04 * p);
        }

        if (t >= 1) {
          finish();
          return;
        }
        rafId = requestAnimationFrame(step);
      };

      rafId = requestAnimationFrame(step);
    });

    if (!completed) return;

    onCommitBottle(bottleIndex);
    view.triggerSlosh(0.88, 1);
    onReleaseShuffleLock(bottleIndex);

    await this.dispatchCausalEvents(
      causalEvents,
      result.state,
      getBottleView,
      vfx,
      boardWidth,
      boardHeight,
      reducedMotion,
      false,
      onCommitBottle,
      onReleaseCausalLock,
      onEventCue,
    );
  }

  private async dispatchCausalEvents(
    events: readonly EngineEvent[],
    gameState: GameState,
    getBottleView: (index: number) => BottleView | undefined,
    vfx: VfxManager,
    boardWidth: number,
    boardHeight: number,
    reducedMotion: boolean,
    instantMode: boolean,
    onCommitBottle: (bottleIndex: number) => void,
    onReleaseCausalLock: (bottleIndex: number, event: EngineEvent) => void,
    onEventCue?: (event: EngineEvent) => void,
  ): Promise<void> {
    const hooks = getMechanicHooks();

    const tasks = events.map(async (evt) => {
      onEventCue?.(evt);

      if (
        evt.type === 'Revealed' ||
        evt.type === 'ObstacleBroken' ||
        evt.type === 'BottleCompleted'
      ) {
        // Commit underlying bottle state as the break/reveal/cork animation starts
        // so e.g. unzipped/shattered bottles show their revealed contents underneath.
        onCommitBottle(evt.bottle);
      }

      if (!instantMode && evt.type === 'BottleCompleted') {
        const view = getBottleView(evt.bottle);
        if (view?.layout) {
          view.playCorkDrop();
          vfx.spawnCompletionSparkles(
            view.layout.x,
            view.layout.y - view.layout.dims.height,
            evt.color,
            view.layout.dims.width,
          );
        }
      } else if (!instantMode && evt.type === 'Won') {
        vfx.spawnWinCelebration(boardWidth, boardHeight);
      }

      const hookPromises: Array<Promise<void>> = [];
      for (const hook of hooks) {
        if (hook.onMechanicEvent) {
          const maybePromise = hook.onMechanicEvent({
            event: evt,
            gameState,
            getBottleContainer: (idx) => getBottleView(idx),
            getBottleBounds: (idx) => getBottleView(idx)?.layout?.screenBounds,
            vfx,
            reducedMotion,
            instantMode,
          });
          if (maybePromise) {
            hookPromises.push(maybePromise);
          }
        }
      }

      if (!instantMode && evt.type === 'BottleCompleted') {
        hookPromises.push(
          new Promise<void>((resolve) => {
            setTimeout(resolve, reducedMotion ? 100 : 240);
          }),
        );
      }

      if (hookPromises.length > 0) {
        await Promise.all(hookPromises);
      }

      if (
        evt.type === 'Revealed' ||
        evt.type === 'ObstacleBroken' ||
        evt.type === 'ObstacleHit' ||
        evt.type === 'BottleCompleted'
      ) {
        onReleaseCausalLock(evt.bottle, evt);
      }
    });

    await Promise.all(tasks);
  }
}
