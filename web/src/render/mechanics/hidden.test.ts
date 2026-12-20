import fs from 'node:fs';
import path from 'node:path';
import { Container, Graphics } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BottleState, GameState } from '../../engine/types';
import { BottleView } from '../BottleView';
import { computeBoardLayout } from '../layout';
import { PourAnimator } from '../PourAnimator';
import { VfxManager } from '../Vfx';
import hiddenHooks from './hidden';

function makeBottle(
  index: number,
  x: number,
  y: number,
  capacity: number,
  cells: Array<{ color: number; hidden: boolean } | null>,
): BottleState {
  const padded = Array.from({ length: capacity }, (_, i) => {
    const c = cells[i];
    if (!c) return null;
    return {
      color: c.color,
      kind: c.hidden ? 2 : 0,
      hidden: c.hidden,
    };
  });
  return {
    index,
    pos: { x, y, z: 0 },
    capacity,
    isExtra: false,
    isLongBottle: capacity === 12,
    completed: false,
    hidesContents: false,
    cells: padded,
    cellOverlays: [],
    obstacles: [],
    overlay: null,
  };
}

function makeGameState(bottles: BottleState[]): GameState {
  return {
    levelId: 'test-level',
    bottles,
    moves: 0,
    won: false,
    stuck: false,
    extraBottlesAdded: 0,
    canUndo: false,
    undoRemaining: 5,
    shuffleRemaining: 3,
    addBottleRemaining: 1,
    hasLongBottles: bottles.some((b) => b.isLongBottle),
  };
}

/**
 * Transform a local point `(lx, ly)` inside `bottleView.bodyContainer` to stage/board space,
 * matching Pixi's container transform (`bottleView` translation + `bodyContainer` translation & rotation).
 */
function bodyLocalToStage(
  bottleView: BottleView,
  lx: number,
  ly: number,
): { x: number; y: number } {
  const rot = bottleView.bodyContainer.rotation;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const bx = bottleView.bodyContainer.x + lx * cos - ly * sin;
  const by = bottleView.bodyContainer.y + lx * sin + ly * cos;
  return {
    x: bottleView.x + bx,
    y: bottleView.y + by,
  };
}

/**
 * Computes the stage-space center of a Pixi Graphics object by transforming its local bounds
 * through its actual parent chain up to `stage`.
 */
function getGraphicsStageCenter(g: Graphics, stage: Container): { x: number; y: number; rotation: number } {
  const local = g.getLocalBounds();
  let x = (local.minX + local.maxX) * 0.5;
  let y = (local.minY + local.maxY) * 0.5;
  let totalRot = g.rotation;

  let cur: Container | null = g;
  while (cur && cur !== stage) {
    const rot = cur.rotation;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const nx = cur.x + x * cos - y * sin;
    const ny = cur.y + x * sin + y * cos;
    x = nx;
    y = ny;
    if (cur !== g) totalRot += rot;
    cur = cur.parent;
  }

  return { x, y, rotation: totalRot };
}

class FakeRafController {
  private nextId = 1;
  private now = 0;
  private callbacks = new Map<number, FrameRequestCallback>();
  private origRaf: typeof globalThis.requestAnimationFrame | undefined;
  private origCaf: typeof globalThis.cancelAnimationFrame | undefined;

  install(): void {
    this.origRaf = globalThis.requestAnimationFrame;
    this.origCaf = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback): number => {
      const id = this.nextId++;
      this.callbacks.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = (id: number): void => {
      this.callbacks.delete(id);
    };
  }

  step(deltaMs: number): void {
    this.now += deltaMs;
    const batch = Array.from(this.callbacks.entries());
    this.callbacks.clear();
    for (const [, cb] of batch) {
      cb(this.now);
    }
  }

  restore(): void {
    this.callbacks.clear();
    if (this.origRaf !== undefined) {
      globalThis.requestAnimationFrame = this.origRaf;
    } else {
      delete (globalThis as Partial<typeof globalThis>).requestAnimationFrame;
    }
    if (this.origCaf !== undefined) {
      globalThis.cancelAnimationFrame = this.origCaf;
    } else {
      delete (globalThis as Partial<typeof globalThis>).cancelAnimationFrame;
    }
  }
}

describe('hidden reveal shimmer positioning', () => {
  const raf = new FakeRafController();

  afterEach(() => {
    raf.restore();
    for (let i = 0; i < 20; i++) {
      hiddenHooks.clearBottle?.(i);
    }
    vi.restoreAllMocks();
  });

  it('locks reveal shimmer and ripple to the tilted/returning bottle body (clockwise & counter-clockwise)', async () => {
    raf.install();

    for (const tiltRad of [1.05, -1.05]) {
      const stage = new Container();
      const bottlesLayer = new Container();
      const vfx = new VfxManager();
      stage.addChild(bottlesLayer);
      stage.addChild(vfx);

      // Reproduce Level 40: 4 tall 12-unit bottles in a row on portrait mobile (390x700)
      const bottles = [
        makeBottle(0, -4.5, 0, 12, [
          { color: 0, hidden: true },
          { color: 0, hidden: true },
          { color: 8, hidden: false },
          { color: 0, hidden: true },
          { color: 0, hidden: true },
          { color: 8, hidden: false },
          { color: 8, hidden: false }, // newly revealed 2-unit band (slots 6..7)
          { color: 8, hidden: false },
        ]),
        makeBottle(1, -1.5, 0, 12, [{ color: 2, hidden: false }]),
        makeBottle(2, 1.5, 0, 12, [{ color: 2, hidden: false }]),
        makeBottle(3, 4.5, 0, 12, [{ color: 4, hidden: false }]),
      ];
      const state = makeGameState(bottles);
      const layout = computeBoardLayout(bottles, 390, 700);
      const bLayout = layout.bottles[0];

      const view = new BottleView(0, () => {});
      bottlesLayer.addChild(view);
      view.update(bottles[0], state, bLayout, {
        colorSymbols: false,
        reducedMotion: false,
        instantMode: false,
      });

      const initialBodyChildren = view.bodyContainer.children.length;

      // Put BottleView in its displaced & tilted pour-end pose (exact condition from Level 40 video)
      view.setAnimatingPour(true);
      const pourX = tiltRad > 0 ? 18 : 340;
      const pourY = 390;
      view.x = pourX;
      view.y = pourY;
      view.bodyContainer.rotation = tiltRad;

      const revealedSlots = [6, 7];
      const promise = hiddenHooks.onMechanicEvent?.({
        event: { type: 'Revealed', bottle: 0, cells: revealedSlots, color: 8 },
        gameState: state,
        getBottleContainer: (idx) => (idx === 0 ? view : undefined),
        getBottleBounds: (idx) => (idx === 0 ? bLayout.screenBounds : undefined),
        vfx,
        reducedMotion: false,
        instantMode: false,
      });

      // Must NOT spawn detached world-space shimmer or ripple children onto vfx
      expect(vfx.children.length).toBe(0);

      // Must attach the reveal shimmer directly inside bottleView.bodyContainer
      const addedChildren = view.bodyContainer.children.slice(initialBodyChildren);
      expect(addedChildren.length).toBe(1);
      const shimmerG = addedChildren[0] as Graphics;
      expect(shimmerG).toBeInstanceOf(Graphics);

      const dims = view.dims!;
      const localMidY =
        -dims.innerBottomOffset - ((Math.min(...revealedSlots) + Math.max(...revealedSlots) + 1) / 2) * dims.cellHeight;

      // Step through frames while animating return-to-slot (x, y, rotation changing every frame)
      const samples = [
        { dt: 0, frac: 0 },
        { dt: 60, frac: 0.25 },
        { dt: 60, frac: 0.55 },
        { dt: 60, frac: 0.85 },
      ];

      for (const s of samples) {
        view.x = pourX + (bLayout.x - pourX) * s.frac;
        view.y = pourY + (bLayout.y - pourY) * s.frac;
        view.bodyContainer.rotation = tiltRad * (1 - s.frac);

        raf.step(s.dt);

        const expectedWorld = bodyLocalToStage(view, 0, localMidY);
        const actualWorld = getGraphicsStageCenter(shimmerG, stage);

        // Shimmer center in stage space must stay locked to the rotated liquid band center
        // (allow small vertical offset due to sweeping bar/ripple inside the band)
        const dist = Math.hypot(actualWorld.x - expectedWorld.x, actualWorld.y - expectedWorld.y);
        expect(dist).toBeLessThan(dims.cellHeight * 0.65);
        expect(actualWorld.rotation).toBeCloseTo(view.bodyContainer.rotation, 5);
        expect(vfx.children.length).toBe(0);
      }

      // Finish animation cleanly — no leaked children left on bodyContainer
      raf.step(200);
      await promise;
      expect(view.bodyContainer.children.length).toBe(initialBodyChildren);
      expect(vfx.children.length).toBe(0);
    }
  });

  it('tracks bottle dims if layout resizes mid-reveal and cleans up cleanly on cancel or reducedMotion', async () => {
    raf.install();

    const stage = new Container();
    const bottlesLayer = new Container();
    const vfx = new VfxManager();
    stage.addChild(bottlesLayer);
    stage.addChild(vfx);

    const bottles = [
      makeBottle(0, -3, 0, 4, [
        { color: 1, hidden: false },
        { color: 2, hidden: false },
      ]),
      makeBottle(1, 3, 0, 4, []),
    ];
    const state = makeGameState(bottles);
    const layoutSmall = computeBoardLayout(bottles, 390, 700);
    const layoutWide = computeBoardLayout(bottles, 1280, 720);

    const view = new BottleView(0, () => {});
    bottlesLayer.addChild(view);
    view.update(bottles[0], state, layoutSmall.bottles[0], {
      colorSymbols: false,
      reducedMotion: true,
      instantMode: false,
    });

    const initialCount = view.bodyContainer.children.length;
    view.bodyContainer.rotation = 0.7;

    const p = hiddenHooks.onMechanicEvent?.({
      event: { type: 'Revealed', bottle: 0, cells: [1], color: 2 },
      gameState: state,
      getBottleContainer: () => view,
      getBottleBounds: () => view.layout?.screenBounds,
      vfx,
      reducedMotion: true,
      instantMode: false,
    });

    expect(vfx.children.length).toBe(0);
    expect(view.bodyContainer.children.length).toBe(initialCount + 1);
    const shimmerG = view.bodyContainer.children[initialCount] as Graphics;

    // Mid-reveal viewport resize updates dims
    raf.step(40);
    view.updateLayoutOnly(layoutWide.bottles[0], {
      colorSymbols: false,
      reducedMotion: true,
      instantMode: false,
    });
    raf.step(40);

    const newDims = view.dims!;
    const expectedCenter = bodyLocalToStage(
      view,
      0,
      -newDims.innerBottomOffset - 1.5 * newDims.cellHeight,
    );
    const actual = getGraphicsStageCenter(shimmerG, stage);
    expect(Math.hypot(actual.x - expectedCenter.x, actual.y - expectedCenter.y)).toBeLessThan(2);

    // Explicit cancellation cleans up immediately
    hiddenHooks.clearBottle?.(0);
    await p;
    expect(view.bodyContainer.children.length).toBe(initialCount);
  });

  it('keeps reveal shimmer locked to the returning source bottle during a real PourAnimator.play() on Level 40 geometry', async () => {
    raf.install();

    const stage = new Container();
    const bottlesLayer = new Container();
    const streamLayer = new Container();
    const vfx = new VfxManager();
    stage.addChild(bottlesLayer);
    stage.addChild(streamLayer);
    stage.addChild(vfx);

    const prevBottles = [
      makeBottle(0, -4.5, 0, 12, [
        { color: 0, hidden: true },
        { color: 0, hidden: true },
        { color: 8, hidden: false },
        { color: 0, hidden: true },
        { color: 0, hidden: true },
        { color: 8, hidden: false },
        { color: 8, hidden: true },
        { color: 8, hidden: true },
        { color: 2, hidden: false },
        { color: 2, hidden: false },
      ]),
      makeBottle(1, -1.5, 0, 12, [{ color: 2, hidden: false }]),
      makeBottle(2, 1.5, 0, 12, [
        { color: 0, hidden: true },
        { color: 0, hidden: true },
        { color: 4, hidden: false },
        { color: 0, hidden: true },
        { color: 0, hidden: true },
        { color: 8, hidden: false },
        { color: 0, hidden: true },
        { color: 2, hidden: false },
      ]),
      makeBottle(3, 4.5, 0, 12, [{ color: 4, hidden: false }]),
    ];

    const nextBottles = prevBottles.map((b) => ({
      ...b,
      cells: b.cells.map((c) => (c ? { ...c } : null)),
    }));
    // Bottle 0 pours 2 green (color 2) into Bottle 2, revealing slots 6..7 (color 8)
    nextBottles[0].cells[8] = null;
    nextBottles[0].cells[9] = null;
    nextBottles[0].cells[6] = { color: 8, kind: 0, hidden: false };
    nextBottles[0].cells[7] = { color: 8, kind: 0, hidden: false };
    nextBottles[2].cells[8] = { color: 2, kind: 0, hidden: false };
    nextBottles[2].cells[9] = { color: 2, kind: 0, hidden: false };

    const prevState = makeGameState(prevBottles);
    const nextState = makeGameState(nextBottles);
    const layout = computeBoardLayout(prevBottles, 390, 700);

    const views = new Map<number, BottleView>();
    for (const b of prevBottles) {
      const view = new BottleView(b.index, () => {});
      bottlesLayer.addChild(view);
      view.update(b, prevState, layout.bottles[b.index], {
        colorSymbols: false,
        reducedMotion: false,
        instantMode: false,
      });
      views.set(b.index, view);
    }

    const fromView = views.get(0)!;
    const baseBodyChildren = fromView.bodyContainer.children.length;

    const animator = new PourAnimator();
    const playPromise = animator.play({
      result: {
        ok: true,
        amount: 2,
        state: nextState,
        events: [
          {
            type: 'Poured',
            from: 0,
            to: 2,
            color: 2,
            amount: 2,
            fromTopAfter: 8,
            toTopAfter: 10,
          },
          { type: 'Revealed', bottle: 0, cells: [6, 7], color: 8 },
        ],
      },
      prevState,
      nextState,
      getBottleView: (idx) => views.get(idx),
      streamLayer,
      vfx,
      boardWidth: 390,
      boardHeight: 700,
      reducedMotion: false,
      instantMode: false,
      onCommitBottle: (idx) => {
        const v = views.get(idx);
        const nb = nextState.bottles[idx];
        if (v && nb) {
          v.update(nb, nextState, layout.bottles[idx], {
            colorSymbols: false,
            reducedMotion: false,
            instantMode: false,
          });
        }
      },
      onReleaseSourceLock: () => {},
      onReleaseTargetLock: () => {},
      onReleaseCausalLock: () => {},
    });

    // Step through move + stream phase until return + reveal phase starts
    let sawTiltedReveal = false;
    for (let stepIdx = 0; stepIdx < 80; stepIdx++) {
      raf.step(20);
      vfx.step(0.02);
      // Let microtasks (Promise.then after stream finishes) settle
      await Promise.resolve();
      await Promise.resolve();

      const added = fromView.bodyContainer.children.slice(baseBodyChildren);
      if (added.length > 0 && Math.abs(fromView.bodyContainer.rotation) > 0.15) {
        const shimmerG = added[0] as Graphics;
        const dims = fromView.dims!;
        const localMidY = -dims.innerBottomOffset - 7 * dims.cellHeight;
        const expected = bodyLocalToStage(fromView, 0, localMidY);
        const actual = getGraphicsStageCenter(shimmerG, stage);
        const bounds = shimmerG.getLocalBounds();
        if (bounds.maxX > bounds.minX) {
          sawTiltedReveal = true;
          expect(Math.hypot(actual.x - expected.x, actual.y - expected.y)).toBeLessThan(
            dims.cellHeight * 0.65,
          );
          expect(actual.rotation).toBeCloseTo(fromView.bodyContainer.rotation, 5);
        }
      }
    }

    await playPromise;
    expect(sawTiltedReveal).toBe(true);
    expect(fromView.bodyContainer.children.length).toBe(baseBodyChildren);
  });

  it('falls back cleanly when only getBottleBounds is available (no BottleView container)', async () => {
    raf.install();

    const stage = new Container();
    const vfx = new VfxManager();
    stage.addChild(vfx);

    const bottles = [makeBottle(0, 0, 0, 4, [{ color: 3, hidden: false }])];
    const state = makeGameState(bottles);

    const p = hiddenHooks.onMechanicEvent?.({
      event: { type: 'Revealed', bottle: 0, cells: [0], color: 3 },
      gameState: state,
      getBottleContainer: () => undefined,
      getBottleBounds: () => ({ x: 100, y: 200, width: 60, height: 180 }),
      vfx,
      reducedMotion: false,
      instantMode: false,
    });

    // Fallback spawns ripple + shimmer onto vfx and cleans up shimmer after completion
    expect(vfx.children.length).toBe(2);
    raf.step(0);
    raf.step(125);
    raf.step(200);
    await p;
    vfx.step(1);
    expect(vfx.children.length).toBe(0);
  });

  it('verifies reveal shimmer stays locked to every tilted hidden bottle across all 1,390 levels', async () => {
    raf.install();

    const repoRoot = path.resolve(process.cwd(), '..');
    const coveragePath = path.join(repoRoot, 'data/levels/coverage.json');
    const byIdDir = path.join(repoRoot, 'data/levels/by-id');
    const coverage = JSON.parse(fs.readFileSync(coveragePath, 'utf8')) as {
      inScope: Record<string, unknown>;
    };
    const levelIds = Object.keys(coverage.inScope);
    expect(levelIds.length).toBe(1390);

    let verifiedHiddenLevels = 0;
    let verifiedHiddenBottles = 0;

    const stage = new Container();
    const bottlesLayer = new Container();
    const vfx = new VfxManager();
    stage.addChild(bottlesLayer);
    stage.addChild(vfx);

    const viewports: Array<[number, number]> = [
      [390, 700],
      [1280, 720],
    ];

    for (const id of levelIds) {
      const raw = JSON.parse(fs.readFileSync(path.join(byIdDir, `${id}.json`), 'utf8')) as {
        id: string;
        bottles: Array<{
          index: number;
          pos: { x: number; y: number; z: number };
          capacity: number;
          cells: Array<{ color: number; kind?: number; hidden?: boolean } | null>;
          obstacles?: Array<{ type: number; kind?: string; color?: number }>;
        }>;
      };

      const bottles: BottleState[] = raw.bottles.map((b, i) => ({
        index: b.index ?? i,
        pos: b.pos,
        capacity: b.capacity,
        isExtra: false,
        isLongBottle: b.capacity === 12,
        completed: false,
        hidesContents: false,
        cells: Array.from({ length: b.capacity }, (_, slot) => {
          const c = b.cells?.[slot];
          if (!c) return null;
          return {
            color: c.color,
            kind: c.kind ?? (c.hidden ? 2 : 0),
            hidden: Boolean(c.hidden || c.kind === 2),
          };
        }),
        cellOverlays: [],
        obstacles: [],
        overlay: null,
      }));

      const hiddenBottles = bottles.filter((b) =>
        b.cells.some((c) => c !== null && (c.hidden || c.kind === 2)),
      );
      if (hiddenBottles.length === 0) continue;
      verifiedHiddenLevels++;

      const state = makeGameState(bottles);
      // Alternate portrait & landscape across levels so both viewports are thoroughly covered
      const [vw, vh] = viewports[verifiedHiddenLevels % viewports.length];
      const layout = computeBoardLayout(bottles, vw, vh);

      for (const hiddenBottle of hiddenBottles) {
        const hiddenSlots: number[] = [];
        for (let s = hiddenBottle.cells.length - 1; s >= 0; s--) {
          const c = hiddenBottle.cells[s];
          if (c && (c.hidden || c.kind === 2)) {
            hiddenSlots.push(s);
            // Collect contiguous top hidden run
            const col = c.color;
            for (let k = s - 1; k >= 0; k--) {
              const below = hiddenBottle.cells[k];
              if (below && (below.hidden || below.kind === 2) && below.color === col) {
                hiddenSlots.push(k);
              } else {
                break;
              }
            }
            break;
          }
        }
        const revealColor = hiddenBottle.cells[hiddenSlots[0]]!.color;
        const bLayout = layout.bottles[hiddenBottle.index];

        const view = new BottleView(hiddenBottle.index, () => {});
        bottlesLayer.addChild(view);
        view.update(hiddenBottle, state, bLayout, {
          colorSymbols: false,
          reducedMotion: false,
          instantMode: false,
        });

        // Place bottle in tilted pour-return pose (alternate CW / CCW)
        const tiltRad = verifiedHiddenBottles % 2 === 0 ? 1.02 : -1.02;
        view.setAnimatingPour(true);
        view.x = bLayout.x + (tiltRad > 0 ? -90 : 90);
        view.y = Math.max(40, bLayout.y - 120);
        view.bodyContainer.rotation = tiltRad;

        const baseChildren = view.bodyContainer.children.length;
        const p = hiddenHooks.onMechanicEvent?.({
          event: {
            type: 'Revealed',
            bottle: hiddenBottle.index,
            cells: hiddenSlots,
            color: revealColor,
          },
          gameState: state,
          getBottleContainer: (idx) => (idx === hiddenBottle.index ? view : undefined),
          getBottleBounds: (idx) => (idx === hiddenBottle.index ? bLayout.screenBounds : undefined),
          vfx,
          reducedMotion: false,
          instantMode: false,
        });

        expect(vfx.children.length).toBe(0);
        expect(view.bodyContainer.children.length).toBe(baseChildren + 1);
        const shimmerG = view.bodyContainer.children[baseChildren] as Graphics;

        // Advance to t=0.4 mid-reveal while still tilted
        raf.step(0);
        raf.step(100);

        const dims = view.dims!;
        const minSlot = Math.min(...hiddenSlots);
        const maxSlot = Math.max(...hiddenSlots);
        const localMidY = -dims.innerBottomOffset - ((minSlot + maxSlot + 1) / 2) * dims.cellHeight;
        const expected = bodyLocalToStage(view, 0, localMidY);
        const actual = getGraphicsStageCenter(shimmerG, stage);

        expect(Math.hypot(actual.x - expected.x, actual.y - expected.y)).toBeLessThan(
          dims.cellHeight * 0.65,
        );
        expect(actual.rotation).toBeCloseTo(tiltRad, 5);
        expect(vfx.children.length).toBe(0);

        hiddenHooks.clearBottle?.(hiddenBottle.index);
        await p;
        bottlesLayer.removeChild(view);
        view.destroy({ children: true });
        verifiedHiddenBottles++;
      }
    }

    expect(verifiedHiddenLevels).toBe(1250);
    expect(verifiedHiddenBottles).toBeGreaterThan(5000);
  });
});
