import { Container, Graphics } from 'pixi.js';
import { getPaletteEntry, THEME } from './theme';

interface Particle {
  g: Graphics;
  vx: number;
  vy: number;
  gravity: number;
  life: number;
  maxLife: number;
  spin: number;
  scaleStart: number;
  scaleEnd: number;
}

interface RippleRing {
  g: Graphics;
  life: number;
  maxLife: number;
  maxRadius: number;
  color: number;
}

export class VfxManager extends Container {
  private readonly particles: Particle[] = [];
  private readonly rings: RippleRing[] = [];
  private reducedMotion = false;
  private instantMode = false;

  public setOptions(opts: { reducedMotion: boolean; instantMode: boolean }): void {
    this.reducedMotion = opts.reducedMotion;
    this.instantMode = opts.instantMode;
    if (this.instantMode) {
      this.clearAll();
    }
  }

  public spawnCompletionSparkles(x: number, topY: number, colorIndex: number, bottleWidth: number): void {
    if (this.instantMode) return;
    const pal = getPaletteEntry(colorIndex);
    const count = this.reducedMotion ? 5 : 14;

    // Soft cork pop ring at lip
    this.spawnRing(x, topY + 6, Math.max(22, bottleWidth * 0.65), THEME.glass.selectedGlow, 0.34);

    for (let i = 0; i < count; i++) {
      const g = new Graphics();
      const isStar = i % 2 === 0;
      const color = i % 3 === 0 ? pal.highlightNum : THEME.glass.selectedGlow;
      const r = isStar ? 5.5 : 3.2;

      if (isStar) {
        g.moveTo(0, -r)
          .quadraticCurveTo(0, 0, r, 0)
          .quadraticCurveTo(0, 0, 0, r)
          .quadraticCurveTo(0, 0, -r, 0)
          .quadraticCurveTo(0, 0, 0, -r)
          .closePath()
          .fill({ color });
      } else {
        g.circle(0, 0, r).fill({ color });
      }

      const angle = -Math.PI * 0.85 + Math.random() * Math.PI * 0.7;
      const speed = (this.reducedMotion ? 35 : 75) + Math.random() * 85;
      g.x = x + (Math.random() - 0.5) * bottleWidth * 0.6;
      g.y = topY + (Math.random() - 0.5) * 14;
      this.addChild(g);

      this.particles.push({
        g,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 35,
        gravity: 160,
        life: 0,
        maxLife: 0.48 + Math.random() * 0.25,
        spin: (Math.random() - 0.5) * 6,
        scaleStart: 0.8 + Math.random() * 0.45,
        scaleEnd: 0.1,
      });
    }
  }

  public spawnObstacleBreak(
    x: number,
    centerY: number,
    kind: 'Curtain' | 'Clay' | 'Plaster',
    colorIndex?: number,
    bottleWidth = 56,
  ): void {
    if (this.instantMode) return;
    const count = this.reducedMotion ? 5 : 14;
    const baseColor =
      kind === 'Curtain'
        ? getPaletteEntry(colorIndex ?? -1).primaryNum
        : kind === 'Clay'
          ? THEME.mechanics.clayFill
          : THEME.mechanics.plasterFill;
    const accent =
      kind === 'Curtain'
        ? THEME.ui.brass
        : kind === 'Clay'
          ? THEME.mechanics.clayHighlight
          : THEME.mechanics.plasterHighlight;

    this.spawnRing(x, centerY, bottleWidth * 0.85, accent, 0.28);

    for (let i = 0; i < count; i++) {
      const g = new Graphics();
      const color = i % 3 === 0 ? accent : baseColor;
      if (kind === 'Curtain') {
        if (i % 2 === 0) {
          // Brass zipper tooth / sparkle
          g.roundRect(-2.5, -2.5, 5, 5, 1).fill({ color: THEME.ui.brass });
        } else {
          // Soft fabric snippet
          g.roundRect(-4, -2.2, 8, 4.4, 1.5).fill({ color });
        }
      } else {
        const s = 4 + Math.random() * 4;
        g.moveTo(-s * 0.5, -s * 0.4)
          .lineTo(s * 0.6, -s * 0.2)
          .lineTo(s * 0.2, s * 0.6)
          .lineTo(-s * 0.5, s * 0.3)
          .closePath()
          .fill({ color });
      }

      const angle = Math.random() * Math.PI * 2;
      const speed = (this.reducedMotion ? 25 : 65) + Math.random() * 80;
      g.x = x + (Math.random() - 0.5) * bottleWidth * 0.5;
      g.y = centerY + (Math.random() - 0.5) * 30;
      this.addChild(g);

      this.particles.push({
        g,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 40,
        gravity: kind === 'Curtain' ? 40 : 240,
        life: 0,
        maxLife: 0.4 + Math.random() * 0.22,
        spin: (Math.random() - 0.5) * 9,
        scaleStart: 1,
        scaleEnd: 0.15,
      });
    }
  }

  public spawnPourRipple(x: number, y: number, colorIndex: number, innerWidth: number): void {
    if (this.instantMode || this.reducedMotion) return;
    const pal = getPaletteEntry(colorIndex);
    this.spawnRing(x, y, Math.max(10, innerWidth * 0.46), pal.highlightNum, 0.22);
  }

  public spawnWinCelebration(width: number, height: number): void {
    if (this.instantMode) return;

    // Gentle expanding golden shimmer rings across the apothecary bench
    const ringCount = this.reducedMotion ? 1 : 3;
    for (let r = 0; r < ringCount; r++) {
      const rx = width * (0.28 + r * 0.22);
      const ry = height * (0.46 + (r % 2) * 0.12);
      this.spawnRing(
        rx,
        ry,
        Math.min(width, height) * (0.18 + (r % 2) * 0.06),
        r % 2 === 0 ? THEME.glass.selectedGlow : THEME.ui.brass,
        0.48 + r * 0.1,
      );
    }

    const count = this.reducedMotion ? 14 : 40;
    for (let i = 0; i < count; i++) {
      const g = new Graphics();
      const pal = getPaletteEntry(i % 12);
      const isGoldenStar = i % 3 !== 2;
      const color =
        i % 5 === 0
          ? THEME.lighting.keyColor
          : isGoldenStar
            ? i % 2 === 0
              ? THEME.glass.selectedGlow
              : THEME.ui.brass
            : pal.highlightNum;

      if (isGoldenStar) {
        const r = 4.5 + Math.random() * 4;
        g.moveTo(0, -r)
          .quadraticCurveTo(0, 0, r, 0)
          .quadraticCurveTo(0, 0, 0, r)
          .quadraticCurveTo(0, 0, -r, 0)
          .quadraticCurveTo(0, 0, 0, -r)
          .closePath()
          .fill({ color });
      } else {
        // Delicate apothecary petal / glass mote
        const pw = 3.2 + Math.random() * 2.4;
        const ph = 5.2 + Math.random() * 3.2;
        g.ellipse(0, 0, pw, ph).fill({ color });
      }

      g.x = width * (0.12 + Math.random() * 0.76);
      g.y = height * (0.34 + Math.random() * 0.38);
      this.addChild(g);

      this.particles.push({
        g,
        vx: (Math.random() - 0.5) * (this.reducedMotion ? 60 : 155),
        vy: -(this.reducedMotion ? 65 : 130) - Math.random() * (this.reducedMotion ? 50 : 150),
        gravity: this.reducedMotion ? 120 : 200,
        life: 0,
        maxLife: (this.reducedMotion ? 0.55 : 0.85) + Math.random() * 0.45,
        spin: (Math.random() - 0.5) * 8.5,
        scaleStart: 0.95 + Math.random() * 0.25,
        scaleEnd: 0.08,
      });
    }
  }

  private spawnRing(x: number, y: number, maxRadius: number, color: number, maxLife: number): void {
    const g = new Graphics();
    g.x = x;
    g.y = y;
    this.addChild(g);
    this.rings.push({ g, life: 0, maxLife, maxRadius, color });
  }

  public step(dtSeconds: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dtSeconds;
      if (p.life >= p.maxLife) {
        this.removeChild(p.g);
        p.g.destroy();
        this.particles.splice(i, 1);
        continue;
      }
      const t = p.life / p.maxLife;
      p.vy += p.gravity * dtSeconds;
      p.g.x += p.vx * dtSeconds;
      p.g.y += p.vy * dtSeconds;
      p.g.rotation += p.spin * dtSeconds;
      const scale = p.scaleStart + (p.scaleEnd - p.scaleStart) * t;
      p.g.scale.set(scale);
      p.g.alpha = 1 - t * t;
    }

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const ring = this.rings[i];
      ring.life += dtSeconds;
      if (ring.life >= ring.maxLife) {
        this.removeChild(ring.g);
        ring.g.destroy();
        this.rings.splice(i, 1);
        continue;
      }
      const t = ring.life / ring.maxLife;
      const eased = 1 - (1 - t) * (1 - t);
      const rad = Math.max(2, ring.maxRadius * eased);
      ring.g.clear();
      ring.g.ellipse(0, 0, rad, rad * 0.48).stroke({
        width: Math.max(1, 2.6 * (1 - t)),
        color: ring.color,
        alpha: 0.75 * (1 - t),
      });
    }
  }

  public clearAll(): void {
    for (const p of this.particles) {
      this.removeChild(p.g);
      p.g.destroy();
    }
    this.particles.length = 0;
    for (const r of this.rings) {
      this.removeChild(r.g);
      r.g.destroy();
    }
    this.rings.length = 0;
  }

  public override destroy(options?: Parameters<Container['destroy']>[0]): void {
    this.clearAll();
    super.destroy(options);
  }
}
