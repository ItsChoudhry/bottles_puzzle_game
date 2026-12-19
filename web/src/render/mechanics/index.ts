import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import type { BottleObstacleState, BottleState, EngineEvent, GameState } from '../../engine/types';
import type { BottleDimensions } from '../layout';
import { getPaletteEntry, THEME } from '../theme';
import type { VfxManager } from '../Vfx';

export interface MechanicBottleContext {
  bottle: BottleState;
  gameState: GameState;
  dims: BottleDimensions;
  overlayLayer: Container;
  backgroundLayer: Container;
  colorSymbols: boolean;
  reducedMotion: boolean;
  instantMode: boolean;
}

export interface MechanicEventContext {
  event: EngineEvent;
  gameState: GameState;
  getBottleContainer: (index: number) => Container | undefined;
  getBottleBounds: (index: number) => { x: number; y: number; width: number; height: number } | undefined;
  vfx: VfxManager;
  reducedMotion: boolean;
  instantMode: boolean;
}

export interface MechanicVisualHooks {
  id: string;
  /** Return true if this hook handles rendering the given obstacle (disables baseline fallback for it). */
  handlesObstacle?: (obstacle: BottleObstacleState) => boolean;
  /** Return true if this hook overrides baseline tall-bottle badges/ticks. */
  handlesTallBottle?: (bottle: BottleState) => boolean;
  /** Return true if this hook handles hidden (?) cell reveal/rendering overrides. */
  handlesHiddenCells?: (bottle: BottleState) => boolean;
  /** Render/refresh overlays on a bottle whenever state or layout updates. */
  renderBottleOverlay?: (ctx: MechanicBottleContext) => void;
  /** Handle causal engine events (Revealed, ObstacleBroken, BottleCompleted, etc.). */
  onMechanicEvent?: (ctx: MechanicEventContext) => Promise<void> | void;
  /** Clear/dispose any cached visuals on a bottle or board reset. */
  clearBottle?: (bottleIndex: number) => void;
}

const registeredHooks = new Map<string, MechanicVisualHooks>();
let pluginsDiscovered = false;

export function registerMechanicVisuals(hooks: MechanicVisualHooks): void {
  registeredHooks.set(hooks.id, hooks);
}

/**
 * Automatically discover Phase 3 mechanic visual modules (`hidden.ts`, `tall.ts`, `blockers.ts`)
 * if present, without statically importing files owned by Phase 3 workers.
 */
export function ensureMechanicPluginsLoaded(): void {
  if (pluginsDiscovered) return;
  pluginsDiscovered = true;

  try {
    const modules = import.meta.glob<Record<string, unknown>>(
      ['./hidden.ts', './tall.ts', './blockers.ts'],
      { eager: true },
    );
    for (const mod of Object.values(modules)) {
      const candidate = (mod.default ?? mod.mechanicHooks ?? mod.hooks) as
        | MechanicVisualHooks
        | undefined;
      if (candidate && typeof candidate.id === 'string') {
        registerMechanicVisuals(candidate);
      }
    }
  } catch {
    // Safe no-op in non-Vite environments
  }
}

export function getMechanicHooks(): MechanicVisualHooks[] {
  ensureMechanicPluginsLoaded();
  return Array.from(registeredHooks.values());
}

// ---------------------------------------------------------------------------
// Shared SVG loading & currentColor-aware Texture cache for /art/mechanics/
// ---------------------------------------------------------------------------

export const MECHANIC_SVG_PATHS = {
  mysteryQuestion: '/art/mechanics/mystery-question.svg',
  curtain: '/art/mechanics/blocker-obim-4.svg',
  clay: '/art/mechanics/blocker-obim-6.svg',
  plaster: '/art/mechanics/blocker-obim-7.svg',
} as const;

const svgTextCache = new Map<string, Promise<string | null>>();
const textureCache = new Map<string, Promise<Texture | null>>();
const resolvedTextureMap = new Map<string, Texture>();

async function fetchSvgText(url: string): Promise<string | null> {
  if (typeof fetch !== 'function') return null;
  let pending = svgTextCache.get(url);
  if (!pending) {
    pending = fetch(url)
      .then((res) => (res.ok ? res.text() : null))
      .catch(() => null);
    svgTextCache.set(url, pending);
  }
  return pending;
}

function rasterizeSvgToTexture(svgMarkup: string, width = 128, height = 128): Promise<Texture | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        resolve(Texture.from(canvas));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  });
}

/**
 * Loads a mechanic SVG texture from `/art/mechanics/*.svg`, optionally substituting
 * `currentColor` with `tintHex` (preserving espresso ink & brass strokes untouched).
 */
export async function loadMechanicSvgTexture(
  url: string,
  tintHex?: string,
  width = 128,
  height = width,
): Promise<Texture | null> {
  const key = `${url}::${tintHex ?? 'default'}::${width}x${height}`;
  const ready = resolvedTextureMap.get(key);
  if (ready) return ready;

  let pending = textureCache.get(key);
  if (!pending) {
    pending = (async () => {
      const raw = await fetchSvgText(url);
      if (!raw) return null;
      const colored = tintHex ? raw.replace(/currentColor/g, tintHex) : raw;
      const tex = await rasterizeSvgToTexture(colored, width, height);
      if (tex) {
        resolvedTextureMap.set(key, tex);
      }
      return tex;
    })();
    textureCache.set(key, pending);
  }
  return pending;
}

export function getCachedMechanicTexture(
  url: string,
  tintHex?: string,
  width = 128,
  height = width,
): Texture | null {
  return resolvedTextureMap.get(`${url}::${tintHex ?? 'default'}::${width}x${height}`) ?? null;
}

export async function preloadMechanicSvgs(): Promise<void> {
  await Promise.all([
    loadMechanicSvgTexture(MECHANIC_SVG_PATHS.mysteryQuestion, undefined, 96, 96),
    loadMechanicSvgTexture(MECHANIC_SVG_PATHS.clay, undefined, 176, 192),
    loadMechanicSvgTexture(MECHANIC_SVG_PATHS.plaster, undefined, 176, 392),
  ]);
}

// ---------------------------------------------------------------------------
// Baseline Obstacle Rendering (overridable by Phase 3 hooks)
// ---------------------------------------------------------------------------

export function renderBaselineBottleMechanics(
  ctx: MechanicBottleContext,
  onTextureReady?: () => void,
): void {
  const hooks = getMechanicHooks();

  // Run registered Phase 3 hooks first
  for (const hook of hooks) {
    hook.renderBottleOverlay?.(ctx);
  }

  const { bottle, dims, overlayLayer, colorSymbols } = ctx;
  if (!bottle.obstacles || bottle.obstacles.length === 0) return;

  for (const obs of bottle.obstacles) {
    const handled = hooks.some((h) => h.handlesObstacle?.(obs));
    if (handled) continue;

    if (obs.type === 4 || obs.kind === 'Curtain') {
      renderBaselineCurtain(obs, dims, overlayLayer, colorSymbols, onTextureReady);
    } else if (obs.type === 6 || obs.kind === 'Clay') {
      renderBaselineClay(dims, overlayLayer, onTextureReady);
    } else if (obs.type === 7 || obs.kind === 'Plaster') {
      renderBaselinePlaster(dims, overlayLayer, onTextureReady);
    }
  }
}

function renderBaselineCurtain(
  obs: BottleObstacleState,
  dims: BottleDimensions,
  layer: Container,
  colorSymbols: boolean,
  onTextureReady?: () => void,
): void {
  const targetCi = obs.objectiveColor ?? obs.color;
  const pal = getPaletteEntry(targetCi);
  const w = dims.bodyWidth;
  const h = dims.bodyHeight;
  const wrapX = -w * 0.56;
  const wrapW = w * 1.12;
  const topY = -dims.height - 2;
  const wrapH = dims.height + 6;

  // Procedural veil base wrapping outside glass silhouette
  const g = new Graphics();
  g.roundRect(wrapX, topY, wrapW, wrapH, w * 0.24)
    .fill({ color: pal.primaryNum, alpha: THEME.mechanics.curtainVeilAlpha })
    .stroke({ width: 2.2, color: THEME.lighting.inkColor, alpha: 0.92 });

  // Brass cord at neck
  g.moveTo(-w * 0.42, -h + 2)
    .quadraticCurveTo(0, -h + 8, w * 0.42, -h + 2)
    .stroke({ width: 2.5, color: THEME.ui.brass, cap: 'round' });

  layer.addChild(g);

  const cached = getCachedMechanicTexture(MECHANIC_SVG_PATHS.curtain, pal.primary, 176, 392);
  if (cached) {
    const sprite = new Sprite(cached);
    sprite.anchor.set(0.5, 1.0);
    sprite.width = wrapW;
    sprite.height = wrapH;
    sprite.x = 0;
    sprite.y = 4;
    layer.addChild(sprite);
    g.visible = false;
  } else {
    void loadMechanicSvgTexture(MECHANIC_SVG_PATHS.curtain, pal.primary, 176, 392).then((tex) => {
      if (tex && onTextureReady) onTextureReady();
    });
  }

  // Target colour medallion badge (with optional colour-blind symbol)
  const medY = -h * 0.52;
  const medR = Math.max(8, w * 0.2);
  const badge = new Graphics();
  badge
    .circle(0, medY, medR)
    .fill({ color: pal.primaryNum, alpha: 1 })
    .stroke({ width: 2.2, color: THEME.ui.brass });
  layer.addChild(badge);

  if (cached) {
    badge.visible = false;
  }

  if (colorSymbols && pal.symbolId !== 'none') {
    const ink = pal.darkInkSymbol ? THEME.liquid.symbolDarkInk : THEME.liquid.symbolLightInk;
    const sym = new Graphics();
    drawPaletteSymbol(sym, pal.symbolId, 0, medY, medR * 0.72, ink);
    layer.addChild(sym);
  }
}

function renderBaselineClay(
  dims: BottleDimensions,
  layer: Container,
  onTextureReady?: () => void,
): void {
  const w = dims.bodyWidth;
  const h = dims.bodyHeight;
  const wrapW = w * 1.12;
  const collarH = Math.max(26, h * 0.46);

  const cached = getCachedMechanicTexture(MECHANIC_SVG_PATHS.clay, undefined, 176, 192);
  if (cached) {
    const sprite = new Sprite(cached);
    sprite.anchor.set(0.5, 1.0);
    sprite.width = wrapW;
    sprite.height = Math.max(collarH + 8, dims.height * 0.48);
    sprite.x = 0;
    sprite.y = 4;
    layer.addChild(sprite);
    return;
  }

  const hw = w * 0.56;
  const g = new Graphics();
  g.moveTo(-hw, -collarH)
    .lineTo(-w * 0.25, -collarH * 0.85)
    .lineTo(0, -collarH * 1.04)
    .lineTo(w * 0.28, -collarH * 0.88)
    .lineTo(hw, -collarH)
    .lineTo(hw * 0.98, -w * 0.16)
    .quadraticCurveTo(hw * 0.98, 4, 0, 4)
    .quadraticCurveTo(-hw * 0.98, 4, -hw * 0.98, -w * 0.16)
    .closePath()
    .fill({ color: THEME.mechanics.clayFill, alpha: 0.96 })
    .stroke({ width: 2.2, color: THEME.lighting.inkColor, join: 'round' });
  layer.addChild(g);

  void loadMechanicSvgTexture(MECHANIC_SVG_PATHS.clay, undefined, 176, 192).then((tex) => {
    if (tex && onTextureReady) onTextureReady();
  });
}

function renderBaselinePlaster(
  dims: BottleDimensions,
  layer: Container,
  onTextureReady?: () => void,
): void {
  const w = dims.bodyWidth;
  const h = dims.bodyHeight;
  const wrapX = -w * 0.56;
  const wrapW = w * 1.12;
  const topY = -dims.height - 2;
  const wrapH = dims.height + 6;

  const cached = getCachedMechanicTexture(MECHANIC_SVG_PATHS.plaster, undefined, 176, 392);
  if (cached) {
    const sprite = new Sprite(cached);
    sprite.anchor.set(0.5, 1.0);
    sprite.width = wrapW;
    sprite.height = wrapH;
    sprite.x = 0;
    sprite.y = 4;
    layer.addChild(sprite);
    return;
  }

  const g = new Graphics();
  g.roundRect(wrapX, topY, wrapW, wrapH, w * 0.25)
    .fill({ color: THEME.mechanics.plasterFill, alpha: 0.96 })
    .stroke({ width: 2.2, color: THEME.lighting.inkColor });
  // Horizontal neighbour chevrons
  const midY = -h * 0.5;
  g.moveTo(-w * 0.58, midY - 6)
    .lineTo(-w * 0.68, midY)
    .lineTo(-w * 0.58, midY + 6)
    .moveTo(w * 0.58, midY - 6)
    .lineTo(w * 0.68, midY)
    .lineTo(w * 0.58, midY + 6)
    .stroke({ width: 2.2, color: THEME.ui.brass, cap: 'round', join: 'round' });
  layer.addChild(g);

  void loadMechanicSvgTexture(MECHANIC_SVG_PATHS.plaster, undefined, 176, 392).then((tex) => {
    if (tex && onTextureReady) onTextureReady();
  });
}

/**
 * Draws crisp vector colour-blind symbols matching `docs/contracts/palette.md` §2.
 */
export function drawPaletteSymbol(
  g: Graphics,
  symbolId: string,
  cx: number,
  cy: number,
  r: number,
  inkColor: number,
  haloColor?: number,
): void {
  const drawShape = (color: number, scale: number, strokeBoost: number) => {
    const sr = r * scale;
    switch (symbolId) {
      case 'circle':
        g.circle(cx, cy, sr * 0.88).fill({ color });
        break;
      case 'triangle':
        g.moveTo(cx, cy - sr)
          .lineTo(cx + sr * 0.9, cy + sr * 0.78)
          .lineTo(cx - sr * 0.9, cy + sr * 0.78)
          .closePath()
          .fill({ color });
        break;
      case 'square':
        g.roundRect(cx - sr * 0.78, cy - sr * 0.78, sr * 1.56, sr * 1.56, Math.max(1.5, sr * 0.22)).fill({ color });
        break;
      case 'diamond':
        g.moveTo(cx, cy - sr)
          .lineTo(cx + sr * 0.85, cy)
          .lineTo(cx, cy + sr)
          .lineTo(cx - sr * 0.85, cy)
          .closePath()
          .fill({ color });
        break;
      case 'star': {
        const inner = sr * 0.45;
        for (let i = 0; i < 10; i++) {
          const rad = i % 2 === 0 ? sr : inner;
          const ang = -Math.PI / 2 + (i * Math.PI) / 5;
          const px = cx + Math.cos(ang) * rad;
          const py = cy + Math.sin(ang) * rad;
          if (i === 0) g.moveTo(px, py);
          else g.lineTo(px, py);
        }
        g.closePath().fill({ color });
        break;
      }
      case 'cross': {
        const arm = sr * 0.36;
        g.roundRect(cx - arm, cy - sr * 0.9, arm * 2, sr * 1.8, 1.5).fill({ color });
        g.roundRect(cx - sr * 0.9, cy - arm, sr * 1.8, arm * 2, 1.5).fill({ color });
        break;
      }
      case 'crescent': {
        g.arc(cx, cy, sr * 0.92, 0.55, Math.PI * 2 - 0.55, false)
          .arc(cx + sr * 0.38, cy, sr * 0.7, -0.85, 0.85, true)
          .closePath()
          .fill({ color });
        break;
      }
      case 'ring':
        g.circle(cx, cy, sr * 0.78).stroke({
          width: Math.max(2, sr * 0.38) + strokeBoost,
          color,
        });
        break;
      case 'hourglass':
        g.moveTo(cx - sr * 0.78, cy - sr * 0.88)
          .lineTo(cx + sr * 0.78, cy - sr * 0.88)
          .lineTo(cx, cy)
          .lineTo(cx + sr * 0.78, cy + sr * 0.88)
          .lineTo(cx - sr * 0.78, cy + sr * 0.88)
          .lineTo(cx, cy)
          .closePath()
          .fill({ color });
        break;
      case 'spark':
        g.moveTo(cx, cy - sr)
          .quadraticCurveTo(cx, cy, cx + sr, cy)
          .quadraticCurveTo(cx, cy, cx, cy + sr)
          .quadraticCurveTo(cx, cy, cx - sr, cy)
          .quadraticCurveTo(cx, cy, cx, cy - sr)
          .closePath()
          .fill({ color });
        break;
      case 'petal': {
        const pR = sr * 0.42;
        const off = sr * 0.44;
        g.circle(cx, cy - off, pR).fill({ color });
        g.circle(cx + off, cy, pR).fill({ color });
        g.circle(cx, cy + off, pR).fill({ color });
        g.circle(cx - off, cy, pR).fill({ color });
        break;
      }
      case 'wave': {
        const w = sr * 0.9;
        const sw = Math.max(1.8, sr * 0.28) + strokeBoost;
        g.moveTo(cx - w, cy - sr * 0.32)
          .quadraticCurveTo(cx - w * 0.45, cy - sr * 0.72, cx, cy - sr * 0.32)
          .quadraticCurveTo(cx + w * 0.45, cy + sr * 0.08, cx + w, cy - sr * 0.32)
          .stroke({ width: sw, color, cap: 'round' });
        g.moveTo(cx - w, cy + sr * 0.36)
          .quadraticCurveTo(cx - w * 0.45, cy - sr * 0.04, cx, cy + sr * 0.36)
          .quadraticCurveTo(cx + w * 0.45, cy + sr * 0.76, cx + w, cy + sr * 0.36)
          .stroke({ width: sw, color, cap: 'round' });
        break;
      }
      default:
        g.circle(cx, cy, sr * 0.5).fill({ color });
        break;
    }
  };

  if (haloColor !== undefined) {
    drawShape(haloColor, 1.18, 2.2);
  }
  drawShape(inkColor, 1.0, 0);
}
