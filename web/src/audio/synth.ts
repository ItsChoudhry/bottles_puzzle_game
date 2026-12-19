import type { EngineEvent } from "../engine/types";

export interface AudioSettings {
  sfxEnabled: boolean;
  sfxVolume: number;   // 0..1
  musicEnabled: boolean;
  musicVolume: number; // 0..1
}

export type PourTierKey =
  | "p_short"
  | "p_mid"
  | "p_long"
  | "n_short"
  | "n_mid"
  | "n_long";

const POUR_CLIP_GROUPS: Record<PourTierKey, readonly string[]> = {
  p_short: [
    "p_short_1.wav",
    "p_short_2.wav",
    "p_short_3.wav",
    "p_short_4.wav",
    "p_short_5.wav",
  ],
  p_mid: [
    "p_mid1.wav",
    "p_mid2.wav",
    "p_mid3.wav",
    "p_mid4.wav",
    "p_mid5.wav",
  ],
  p_long: [
    "p_long1.wav",
    "p_long2.wav",
    "p_long3.wav",
    "p_long4.wav",
    "p_long5.wav",
  ],
  n_short: ["n_short_6.wav", "n_short_7.wav", "n_short_8.wav"],
  n_mid: ["n_mid_6.wav"],
  n_long: ["n_long_6.wav", "n_long_7.wav", "n_long_8.wav"],
};

export type GameplaySfxKey =
  | "select"
  | "deselect"
  | "invalid"
  | "shuffle"
  | "reveal"
  | "bottle_cork"
  | "bottle_filled"
  | "curtain"
  | "clay_break"
  | "plaster_break"
  | "obstacle_hit"
  | "win";

const GAMEPLAY_SFX_CLIPS: Record<GameplaySfxKey, { file: string; gain: number }> = {
  select: { file: "select.wav", gain: 1.6 },
  deselect: { file: "deselect.wav", gain: 1.6 },
  invalid: { file: "invalid.wav", gain: 0.45 },
  obstacle_hit: { file: "obstacle_hit.wav", gain: 0.5 },
  curtain: { file: "curtain.wav", gain: 1.0 },
  bottle_cork: { file: "bottle_cork.wav", gain: 0.95 },
  shuffle: { file: "shuffle.wav", gain: 0.85 },
  clay_break: { file: "clay_break.wav", gain: 0.85 },
  plaster_break: { file: "plaster_break.wav", gain: 0.9 },
  reveal: { file: "reveal.wav", gain: 0.75 },
  bottle_filled: { file: "bottle_filled.wav", gain: 2.2 },
  win: { file: "win.wav", gain: 0.8 },
};

function createEmptyPourPools(): Record<PourTierKey, AudioBuffer[]> {
  return {
    p_short: [],
    p_mid: [],
    p_long: [],
    n_short: [],
    n_mid: [],
    n_long: [],
  };
}

const DEFAULT_SETTINGS: AudioSettings = {
  sfxEnabled: true,
  sfxVolume: 0.75,
  musicEnabled: true,
  musicVolume: 0.35,
};

// Warm C-major / apothecary pentatonic frequencies (Hz)
const PAD_CHORDS: readonly (readonly number[])[] = [
  [130.81, 196.0, 246.94],  // C3 - G3 - B3 (warm maj7)
  [174.61, 220.0, 261.63],  // F3 - A3 - C4 (F major)
  [110.0, 164.81, 246.94],  // A2 - E3 - B3 (Am9)
  [196.0, 246.94, 293.66],  // G3 - B3 - D4 (G major)
];

const PLUCK_SCALE_HZ: readonly number[] = [
  261.63, // C4
  293.66, // D4
  329.63, // E4
  392.0,  // G4
  440.0,  // A4
  523.25, // C5
  587.33, // D5
  659.25, // E5
  783.99, // G5
];

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function perceptualGain(volume: number, maxGain = 1): number {
  const v = clamp01(volume);
  return v * v * maxGain;
}

function cavityFrequencyHz(fillRatio: number): number {
  const f = clamp01(fillRatio);
  // Maps empty -> ~520 Hz up to full -> ~2150 Hz (matches measured bottle cavity sweep)
  return 520 * Math.pow(4.15, f);
}

type AudioContextConstructor = typeof AudioContext;

function getAudioContextConstructor(): AudioContextConstructor | null {
  if (typeof globalThis === "undefined") return null;
  const g = globalThis as typeof globalThis & {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

function isRealtimeAudioContext(ctx: BaseAudioContext): ctx is AudioContext {
  return "close" in ctx && typeof (ctx as AudioContext).close === "function";
}

export class SoundEngine {
  private ctx: BaseAudioContext | null = null;
  private sfxGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private readonly contextFactory?: () => BaseAudioContext;

  private settings: AudioSettings;
  private unlocked = false;
  private destroyed = false;

  // Polyphony tracking for overlapping simultaneous pours
  private activePourEndTimes: number[] = [];
  private pourSequence = 0;

  // Owner-approved runtime pour WAV clip pools (lazily fetched from /audio/pour/)
  private pourPools: Record<PourTierKey, AudioBuffer[]> = createEmptyPourPools();
  private lastPourClipIdx: Partial<Record<PourTierKey, number>> = {};
  private pourBuffersPromise: Promise<void> | null = null;
  private sfxBuffers: Partial<Record<GameplaySfxKey, AudioBuffer>> = {};
  private sfxBuffersPromise: Promise<void> | null = null;
  private pourPreloadTimer: ReturnType<typeof setTimeout> | null = null;

  // Generative music scheduler state
  private musicTimer: ReturnType<typeof setInterval> | null = null;
  private musicStep = 0;
  private nextPadTime = 0;
  private nextPluckTime = 0;
  private activeMusicNodes = new Set<{ stop: (when?: number) => void; disconnect: () => void }>();

  constructor(
    initialSettings?: Partial<AudioSettings>,
    contextFactory?: () => BaseAudioContext,
  ) {
    this.contextFactory = contextFactory;
    this.settings = {
      sfxEnabled: initialSettings?.sfxEnabled ?? DEFAULT_SETTINGS.sfxEnabled,
      sfxVolume: clamp01(initialSettings?.sfxVolume ?? DEFAULT_SETTINGS.sfxVolume),
      musicEnabled: initialSettings?.musicEnabled ?? DEFAULT_SETTINGS.musicEnabled,
      musicVolume: clamp01(initialSettings?.musicVolume ?? DEFAULT_SETTINGS.musicVolume),
    };
  }

  unlock(): void {
    if (this.destroyed) return;

    if (!this.ctx) {
      let ctx: BaseAudioContext | null = null;
      if (this.contextFactory) {
        try {
          ctx = this.contextFactory();
        } catch {
          ctx = null;
        }
      } else {
        const Ctor = getAudioContextConstructor();
        if (!Ctor) return; // Graceful no-op in SSR / headless environments
        try {
          ctx = new Ctor();
        } catch {
          ctx = null;
        }
      }

      if (!ctx) return;

      try {
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -16;
        compressor.knee.value = 18;
        compressor.ratio.value = 4;
        compressor.attack.value = 0.005;
        compressor.release.value = 0.18;
        compressor.connect(ctx.destination);

        const sfxGain = ctx.createGain();
        sfxGain.gain.value = this.computeSfxGain();
        sfxGain.connect(compressor);

        const musicGain = ctx.createGain();
        musicGain.gain.value = this.computeMusicGain();
        musicGain.connect(compressor);

        this.ctx = ctx;
        this.sfxGain = sfxGain;
        this.musicGain = musicGain;
        this.noiseBuffer = this.createNoiseBuffer(ctx);
      } catch {
        this.ctx = null;
        return;
      }
    }

    if (
      this.ctx.state === "suspended" &&
      "resume" in this.ctx &&
      typeof (this.ctx as AudioContext).resume === "function"
    ) {
      try {
        const maybePromise = (this.ctx as AudioContext).resume();
        if (maybePromise && typeof maybePromise.catch === "function") {
          maybePromise.catch(() => {});
        }
      } catch {
        // Ignore autoplay resume errors until next user gesture
      }
    }

    this.unlocked = true;
    this.syncMusicState();
    this.schedulePourPreload();
  }

  private schedulePourPreload(): void {
    if (
      this.destroyed ||
      !this.unlocked ||
      !this.ctx ||
      !this.settings.sfxEnabled ||
      this.pourBuffersPromise !== null ||
      this.pourPreloadTimer !== null ||
      !isRealtimeAudioContext(this.ctx) ||
      typeof fetch !== "function"
    ) {
      return;
    }

    this.pourPreloadTimer = setTimeout(() => {
      this.pourPreloadTimer = null;
      if (
        this.destroyed ||
        !this.unlocked ||
        !this.ctx ||
        !this.settings.sfxEnabled
      ) {
        return;
      }
      void this.loadGameplaySfxBuffers();
      void this.loadPourBuffers();
    }, 800);
  }

  loadGameplaySfxBuffers(): Promise<void> {
    if (this.sfxBuffersPromise) {
      return this.sfxBuffersPromise;
    }
    if (
      this.destroyed ||
      !this.ctx ||
      typeof fetch !== "function" ||
      typeof this.ctx.decodeAudioData !== "function"
    ) {
      return Promise.resolve();
    }

    const ctx = this.ctx;
    const entries = Object.entries(GAMEPLAY_SFX_CLIPS) as Array<
      [GameplaySfxKey, { file: string; gain: number }]
    >;

    const BATCH_SIZE = 3;
    this.sfxBuffersPromise = (async () => {
      for (let i = 0; i < entries.length; i += BATCH_SIZE) {
        if (this.destroyed || this.ctx !== ctx) return;
        const batch = entries.slice(i, i + BATCH_SIZE);
        await Promise.allSettled(
          batch.map(async ([key, meta]) => {
            try {
              const res = await fetch(`/audio/sfx/${meta.file}`);
              if (!res.ok) return;
              const buf = await res.arrayBuffer();
              if (this.destroyed || this.ctx !== ctx) return;
              const decoded = await ctx.decodeAudioData(buf);
              if (this.destroyed || this.ctx !== ctx || !decoded) return;
              this.sfxBuffers[key] = decoded;
            } catch {
              // Silently ignore missing clips / decode errors; synth fallback remains active
            }
          }),
        );
        if (i + BATCH_SIZE < entries.length && !this.destroyed && this.ctx === ctx) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
    })();

    return this.sfxBuffersPromise;
  }

  private playSfxClip(
    ctx: BaseAudioContext,
    dest: AudioNode,
    key: GameplaySfxKey,
    startTime: number,
    gainScale = 1,
  ): boolean {
    const buffer = this.sfxBuffers[key];
    if (!buffer) return false;

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const clipGain = ctx.createGain();
    clipGain.gain.setValueAtTime(GAMEPLAY_SFX_CLIPS[key].gain * gainScale, startTime);
    src.connect(clipGain);
    clipGain.connect(dest);

    src.onended = () => {
      try {
        src.disconnect();
        clipGain.disconnect();
      } catch {
        // ignore
      }
    };

    src.start(startTime);
    return true;
  }

  loadPourBuffers(): Promise<void> {
    if (this.pourBuffersPromise) {
      return this.pourBuffersPromise;
    }
    if (this.pourPreloadTimer !== null) {
      clearTimeout(this.pourPreloadTimer);
      this.pourPreloadTimer = null;
    }
    if (
      this.destroyed ||
      !this.ctx ||
      typeof fetch !== "function" ||
      typeof this.ctx.decodeAudioData !== "function"
    ) {
      return Promise.resolve();
    }

    const ctx = this.ctx;
    const entries: Array<[PourTierKey, string]> = [];

    for (const [tier, files] of Object.entries(POUR_CLIP_GROUPS) as Array<
      [PourTierKey, readonly string[]]
    >) {
      for (const file of files) {
        entries.push([tier, file]);
      }
    }

    const BATCH_SIZE = 2;
    this.pourBuffersPromise = (async () => {
      for (let i = 0; i < entries.length; i += BATCH_SIZE) {
        if (this.destroyed || this.ctx !== ctx) return;
        const batch = entries.slice(i, i + BATCH_SIZE);
        await Promise.allSettled(
          batch.map(async ([tier, file]) => {
            try {
              const res = await fetch(`/audio/pour/${file}`);
              if (!res.ok) return;
              const buf = await res.arrayBuffer();
              if (this.destroyed || this.ctx !== ctx) return;
              const decoded = await ctx.decodeAudioData(buf);
              if (this.destroyed || this.ctx !== ctx || !decoded) return;
              this.pourPools[tier].push(decoded);
            } catch {
              // Silently ignore missing clips / network / decode errors; synth fallback remains active
            }
          }),
        );
        if (i + BATCH_SIZE < entries.length && !this.destroyed && this.ctx === ctx) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
    })();

    return this.pourBuffersPromise;
  }

  updateSettings(settings: AudioSettings): void {
    if (this.destroyed) return;

    this.settings = {
      sfxEnabled: Boolean(settings.sfxEnabled),
      sfxVolume: clamp01(settings.sfxVolume),
      musicEnabled: Boolean(settings.musicEnabled),
      musicVolume: clamp01(settings.musicVolume),
    };

    if (!this.ctx) return;
    const now = this.ctx.currentTime;

    if (this.sfxGain) {
      this.sfxGain.gain.cancelScheduledValues(now);
      this.sfxGain.gain.setTargetAtTime(this.computeSfxGain(), now, 0.025);
    }

    if (this.musicGain) {
      this.musicGain.gain.cancelScheduledValues(now);
      this.musicGain.gain.setTargetAtTime(this.computeMusicGain(), now, 0.08);
    }

    if (this.unlocked) {
      this.syncMusicState();
      this.schedulePourPreload();
    }
  }

  playSelect(): void {
    const out = this.readySfx();
    if (!out) return;
    const { ctx, dest } = out;
    const t = ctx.currentTime;
    if (this.playSfxClip(ctx, dest, "select", t)) return;

    // Soft crystalline glass clink: pure fundamental + delicate high harmonic ping
    this.triggerTone(ctx, dest, {
      type: "sine",
      freqStart: 1180,
      freqEnd: 1165,
      startTime: t,
      attack: 0.003,
      duration: 0.115,
      gain: 0.16,
    });
    this.triggerTone(ctx, dest, {
      type: "sine",
      freqStart: 2740,
      freqEnd: 2720,
      startTime: t,
      attack: 0.002,
      duration: 0.07,
      gain: 0.055,
    });
  }

  playDeselect(): void {
    const out = this.readySfx();
    if (!out) return;
    const { ctx, dest } = out;
    const t = ctx.currentTime;
    if (this.playSfxClip(ctx, dest, "deselect", t)) return;

    // Slightly lower, softer glass set-down tap
    this.triggerTone(ctx, dest, {
      type: "sine",
      freqStart: 920,
      freqEnd: 880,
      startTime: t,
      attack: 0.003,
      duration: 0.085,
      gain: 0.12,
    });
    this.triggerTone(ctx, dest, {
      type: "sine",
      freqStart: 2110,
      freqEnd: 2050,
      startTime: t,
      attack: 0.002,
      duration: 0.05,
      gain: 0.035,
    });
  }

  playInvalid(): void {
    const out = this.readySfx();
    if (!out) return;
    const { ctx, dest } = out;
    const t = ctx.currentTime;
    if (this.playSfxClip(ctx, dest, "invalid", t)) return;

    // Muted low wooden thud
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(340, t);
    filter.frequency.exponentialRampToValueAtTime(140, t + 0.09);
    filter.connect(dest);

    this.triggerTone(ctx, filter, {
      type: "triangle",
      freqStart: 168,
      freqEnd: 84,
      startTime: t,
      attack: 0.004,
      duration: 0.1,
      gain: 0.24,
    });

    this.triggerFilteredNoise(ctx, dest, {
      filterType: "bandpass",
      freqStart: 310,
      freqEnd: 180,
      q: 2.2,
      startTime: t,
      attack: 0.002,
      duration: 0.045,
      gain: 0.09,
    });
  }

  playPour(
    amount: number,
    fillRatioAfter: number,
    fillRatioBefore?: number,
    durationMs?: number,
  ): void {
    const out = this.readySfx();
    if (!out) return;
    const { ctx, dest } = out;
    const t = ctx.currentTime;
    this.triggerPourAt(ctx, dest, t, amount, fillRatioAfter, fillRatioBefore, durationMs);
  }

  playShuffle(): void {
    const out = this.readySfx();
    if (!out) return;
    const { ctx, dest } = out;
    this.scheduleShuffleAt(ctx, dest, ctx.currentTime);
  }

  playReveal(): void {
    const out = this.readySfx();
    if (!out) return;
    const { ctx, dest } = out;
    this.scheduleRevealAt(ctx, dest, ctx.currentTime);
  }

  playBottleComplete(): void {
    const out = this.readySfx();
    if (!out) return;
    const { ctx, dest } = out;
    this.scheduleBottleCompleteAt(ctx, dest, ctx.currentTime);
  }

  playObstacleBreak(kind?: string): void {
    const out = this.readySfx();
    if (!out) return;
    const { ctx, dest } = out;
    this.scheduleObstacleBreakAt(ctx, dest, ctx.currentTime, kind);
  }

  playWin(): void {
    const out = this.readySfx();
    if (!out) return;
    const { ctx, dest } = out;
    this.scheduleWinAt(ctx, dest, ctx.currentTime);
  }

  startMusic(): void {
    if (this.destroyed) return;
    if (!this.ctx || !this.unlocked) {
      this.unlock();
      return;
    }
    this.syncMusicState();
  }

  stopMusic(): void {
    this.stopMusicScheduler();
  }

  playEvents(events: EngineEvent[]): void {
    const out = this.readySfx();
    if (!out || !Array.isArray(events) || events.length === 0) return;
    const { ctx, dest } = out;
    const baseTime = ctx.currentTime;

    const completedBottles = new Set<number>();
    for (const ev of events) {
      if (ev.type === "BottleCompleted") {
        completedBottles.add(ev.bottle);
      }
    }

    let cascadeOffset = 0;

    for (const ev of events) {
      switch (ev.type) {
        case "Poured": {
          const capGuess = ev.toTopAfter > 4 ? 12 : 4;
          const ratioAfter = completedBottles.has(ev.to)
            ? 1
            : clamp01(ev.toTopAfter / capGuess);
          const topBefore = Math.max(0, ev.toTopAfter - ev.amount);
          const ratioBefore = clamp01(topBefore / capGuess);
          this.triggerPourAt(ctx, dest, baseTime, ev.amount, ratioAfter, ratioBefore);
          cascadeOffset = Math.max(cascadeOffset, 0.14);
          break;
        }
        case "Revealed": {
          this.scheduleRevealAt(ctx, dest, baseTime + cascadeOffset);
          cascadeOffset += 0.08;
          break;
        }
        case "BottleCompleted": {
          this.scheduleBottleCompleteAt(ctx, dest, baseTime + cascadeOffset);
          cascadeOffset += 0.1;
          break;
        }
        case "ObstacleHit": {
          // Subtle tactile tap when a multi-hit obstacle takes a hit
          if (!this.playSfxClip(ctx, dest, "obstacle_hit", baseTime + cascadeOffset)) {
            this.triggerTone(ctx, dest, {
              type: "triangle",
              freqStart: 420,
              freqEnd: 290,
              startTime: baseTime + cascadeOffset,
              attack: 0.003,
              duration: 0.075,
              gain: 0.1,
            });
          }
          cascadeOffset += 0.05;
          break;
        }
        case "ObstacleBroken": {
          this.scheduleObstacleBreakAt(ctx, dest, baseTime + cascadeOffset, ev.kind);
          cascadeOffset += 0.1;
          break;
        }
        case "Won": {
          this.scheduleWinAt(ctx, dest, baseTime + Math.max(cascadeOffset, 0.18));
          break;
        }
        case "Stuck":
        case "Unlocked":
        case "Charged":
          // Stuck has no jarring buzzer; Unlocked/Charged reserved for Release 2
          break;
        default: {
          if ((ev as { type: string }).type === "Shuffled") {
            this.scheduleShuffleAt(ctx, dest, baseTime + cascadeOffset);
            cascadeOffset += 0.1;
          }
          break;
        }
      }
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unlocked = false;

    this.stopMusicScheduler();
    if (this.pourPreloadTimer !== null) {
      clearTimeout(this.pourPreloadTimer);
      this.pourPreloadTimer = null;
    }
    this.activePourEndTimes = [];
    this.pourPools = createEmptyPourPools();
    this.lastPourClipIdx = {};
    this.pourBuffersPromise = null;
    this.sfxBuffers = {};
    this.sfxBuffersPromise = null;

    if (this.ctx) {
      const now = this.ctx.currentTime;
      if (this.sfxGain) {
        try {
          this.sfxGain.gain.cancelScheduledValues(now);
          this.sfxGain.gain.setValueAtTime(0, now);
        } catch {
          // ignore
        }
      }
      if (this.musicGain) {
        try {
          this.musicGain.gain.cancelScheduledValues(now);
          this.musicGain.gain.setValueAtTime(0, now);
        } catch {
          // ignore
        }
      }
      if ("close" in this.ctx && typeof (this.ctx as AudioContext).close === "function") {
        try {
          const closePromise = (this.ctx as AudioContext).close();
          if (closePromise && typeof closePromise.catch === "function") {
            closePromise.catch(() => {});
          }
        } catch {
          // ignore
        }
      }
    }

    this.ctx = null;
    this.sfxGain = null;
    this.musicGain = null;
    this.noiseBuffer = null;
  }

  // ---------------------------------------------------------------------------
  // Scheduled SFX Implementations
  // ---------------------------------------------------------------------------

  private selectPourTier(
    amount: number,
    fillAfter: number,
    fillBefore: number,
    durationMs?: number,
  ): PourTierKey {
    const hasDur = durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0;
    const lengthTier: "short" | "mid" | "long" =
      amount >= 3 || (hasDur && durationMs >= 620)
        ? "long"
        : amount === 2 || (hasDur && durationMs >= 500)
          ? "mid"
          : "short";

    const useNarrowNeck = fillAfter >= 0.72 || fillBefore >= 0.55;
    return `${useNarrowNeck ? "n" : "p"}_${lengthTier}` as PourTierKey;
  }

  private triggerPourAt(
    ctx: BaseAudioContext,
    dest: AudioNode,
    startTime: number,
    amount: number,
    fillRatioAfter: number,
    fillRatioBefore?: number,
    durationMs?: number,
  ): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    const clampedAmount = Math.max(1, Math.min(12, amount));
    const fillAfter = clamp01(fillRatioAfter);

    const inferredDelta = Math.min(0.95, Math.max(0.12, clampedAmount / (clampedAmount > 4 ? 12 : 4)));
    const rawBefore =
      fillRatioBefore !== undefined && Number.isFinite(fillRatioBefore)
        ? clamp01(fillRatioBefore)
        : clamp01(fillAfter - inferredDelta);
    const fillBefore = Math.min(fillAfter, rawBefore);

    const tier = this.selectPourTier(clampedAmount, fillAfter, fillBefore, durationMs);
    const pool = this.pourPools[tier];

    if (pool.length > 0) {
      let idx = Math.floor(Math.random() * pool.length);
      const prev = this.lastPourClipIdx[tier];
      if (pool.length > 1 && idx === prev) {
        idx = (idx + 1 + Math.floor(Math.random() * (pool.length - 1))) % pool.length;
      }
      this.lastPourClipIdx[tier] = idx;
      const buffer = pool[idx];

      const clipDur = Math.max(0.15, Math.min(1.2, buffer.duration || 0.6));
      this.activePourEndTimes = this.activePourEndTimes.filter((tEnd) => tEnd > startTime);
      const concurrentCount = this.activePourEndTimes.length + 1;
      this.activePourEndTimes.push(startTime + clipDur);
      const polyScale = 1 / Math.pow(concurrentCount, 0.55);

      const src = ctx.createBufferSource();
      src.buffer = buffer;

      const pourGain = ctx.createGain();
      pourGain.gain.setValueAtTime(1.15 * polyScale, startTime);
      src.connect(pourGain);
      pourGain.connect(dest);

      src.onended = () => {
        try {
          src.disconnect();
          pourGain.disconnect();
        } catch {
          // ignore
        }
      };

      src.start(startTime);
      return;
    }

    this.schedulePourAt(ctx, dest, startTime, amount, fillAfter, fillBefore, durationMs);
  }

  private schedulePourAt(
    ctx: BaseAudioContext,
    dest: AudioNode,
    startTime: number,
    amount: number,
    fillRatioAfter: number,
    fillRatioBefore?: number,
    durationMs?: number,
  ): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    const clampedAmount = Math.max(1, Math.min(12, amount));
    const fillAfter = clamp01(fillRatioAfter);

    const inferredDelta = Math.min(0.95, Math.max(0.12, clampedAmount / (clampedAmount > 4 ? 12 : 4)));
    const rawBefore =
      fillRatioBefore !== undefined && Number.isFinite(fillRatioBefore)
        ? clamp01(fillRatioBefore)
        : clamp01(fillAfter - inferredDelta);
    const fillBefore = Math.min(fillAfter, rawBefore);

    const dur =
      durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0
        ? Math.max(0.08, Math.min(2.5, durationMs / 1000))
        : Math.min(0.62, Math.max(0.4, 0.36 + clampedAmount * 0.055));

    // Track concurrent pours for clean polyphony scaling & slight detune separation
    this.activePourEndTimes = this.activePourEndTimes.filter((tEnd) => tEnd > startTime);
    const concurrentCount = this.activePourEndTimes.length + 1;
    this.activePourEndTimes.push(startTime + dur);

    const polyScale = 1 / Math.pow(concurrentCount, 0.55);
    const seq = this.pourSequence++;
    const detuneFactor = 1 + ((seq % 5) - 2) * 0.022;
    const noiseOffsetSec = ((seq * 0.173) % 0.78);

    // Per-pour independent output gain stage
    const pourOut = ctx.createGain();
    pourOut.gain.setValueAtTime(polyScale, startTime);
    pourOut.connect(dest);

    // 1. Primary rising bottle cavity resonance (mirrors measured air-column pitch rise)
    const cavStart = cavityFrequencyHz(fillBefore) * detuneFactor;
    const cavEnd = cavityFrequencyHz(fillAfter) * 1.15 * detuneFactor;
    this.triggerFilteredNoise(ctx, pourOut, {
      filterType: "bandpass",
      freqStart: cavStart,
      freqEnd: cavEnd,
      q: 3.4,
      startTime,
      attack: Math.min(0.032, dur * 0.14),
      sustainRatio: 0.68,
      duration: dur,
      gain: 0.34,
      noiseOffsetSec,
    });

    // 2. Upper neck harmonic formant (adds glassy mid-high sheen seen in p_mid / n_long)
    this.triggerFilteredNoise(ctx, pourOut, {
      filterType: "bandpass",
      freqStart: Math.min(6200, cavStart * 2.05),
      freqEnd: Math.min(7200, cavEnd * 2.2),
      q: 2.5,
      startTime,
      attack: Math.min(0.036, dur * 0.18),
      sustainRatio: 0.65,
      duration: dur * 0.96,
      gain: 0.22,
      noiseOffsetSec: (noiseOffsetSec + 0.31) % 0.85,
    });

    // 3. Liquid splash / stream air texture (2.5-5 kHz band, rounded tail)
    this.triggerFilteredNoise(ctx, pourOut, {
      filterType: "bandpass",
      freqStart: (2400 + fillBefore * 800) * detuneFactor,
      freqEnd: (3600 + fillAfter * 1100) * detuneFactor,
      q: 1.25,
      startTime,
      attack: Math.min(0.025, dur * 0.12),
      sustainRatio: 0.62,
      duration: dur * 0.92,
      gain: 0.19,
      noiseOffsetSec: (noiseOffsetSec + 0.53) % 0.85,
    });

    // 4. Organic bubble / gurgle droplets (~15-18 Hz cadence, rising continuously with fill)
    const bubbleCount = Math.max(3, Math.min(14, Math.round(dur * 16.5)));
    const activeWindow = Math.max(0.04, dur - 0.065);
    const leadIn = Math.min(0.028, dur * 0.08);

    for (let i = 0; i < bubbleCount; i++) {
      const progress = bubbleCount > 1 ? i / (bubbleCount - 1) : 0.5;
      // Deterministic micro-offset so overlapping pours don't phase-lock droplets
      const jitter = (((seq * 7 + i * 13) % 7) - 3) * 0.0028;
      const bubbleTime = Math.max(
        startTime + 0.01,
        startTime + leadIn + progress * activeWindow + jitter,
      );
      if (bubbleTime >= startTime + dur - 0.015) continue;

      const localFill = fillBefore + (fillAfter - fillBefore) * progress;
      const pitchJitter = 0.92 + ((seq * 5 + i * 11) % 9) * 0.022;
      const bubbleBase = 310 * Math.pow(3.5, localFill) * detuneFactor * pitchJitter;
      const bubbleEnd = bubbleBase * (1.46 + localFill * 0.15);

      // Gentle arch envelope over the pour (strongest in middle of stream, soft at edges)
      const arch = 0.72 + 0.36 * Math.sin(Math.PI * (0.15 + 0.7 * progress));
      const bubbleDur = Math.min(0.06, Math.max(0.036, dur * 0.12));

      this.triggerTone(ctx, pourOut, {
        type: "sine",
        freqStart: bubbleBase,
        freqEnd: bubbleEnd,
        startTime: bubbleTime,
        attack: 0.005,
        duration: bubbleDur,
        gain: 0.065 * arch,
      });
    }
  }

  private scheduleShuffleAt(
    ctx: BaseAudioContext,
    dest: AudioNode,
    startTime: number,
  ): void {
    if (this.playSfxClip(ctx, dest, "shuffle", startTime)) return;

    // 1. Liquid swirl swoosh (warm mid-band rise-and-settle)
    this.triggerFilteredNoise(ctx, dest, {
      filterType: "bandpass",
      freqStart: 460,
      freqEnd: 1280,
      q: 2.2,
      startTime,
      attack: 0.035,
      duration: 0.19,
      gain: 0.13,
      noiseOffsetSec: 0.12,
    });
    this.triggerFilteredNoise(ctx, dest, {
      filterType: "bandpass",
      freqStart: 1240,
      freqEnd: 620,
      q: 2.4,
      startTime: startTime + 0.12,
      attack: 0.02,
      duration: 0.18,
      gain: 0.1,
      noiseOffsetSec: 0.44,
    });

    // 2. Gentle glass rim swirl shimmer
    this.triggerTone(ctx, dest, {
      type: "sine",
      freqStart: 880,
      freqEnd: 1046.5,
      startTime: startTime + 0.015,
      attack: 0.012,
      duration: 0.16,
      gain: 0.075,
    });
    this.triggerTone(ctx, dest, {
      type: "sine",
      freqStart: 1318.51,
      freqEnd: 1567.98,
      startTime: startTime + 0.09,
      attack: 0.012,
      duration: 0.18,
      gain: 0.065,
    });

    // 3. Soft liquid droplets tumbling inside the bottle
    const swirlDrops = [390, 480, 560, 510];
    swirlDrops.forEach((freq, idx) => {
      this.triggerTone(ctx, dest, {
        type: "sine",
        freqStart: freq,
        freqEnd: freq * 1.38,
        startTime: startTime + 0.03 + idx * 0.055,
        attack: 0.005,
        duration: 0.048,
        gain: 0.065,
      });
    });
  }

  private scheduleRevealAt(ctx: BaseAudioContext, dest: AudioNode, startTime: number): void {
    if (this.playSfxClip(ctx, dest, "reveal", startTime)) return;

    // Airy shimmering chime
    const notes = [587.33, 880.0, 1318.51]; // D5, A5, E6
    notes.forEach((freq, idx) => {
      this.triggerTone(ctx, dest, {
        type: idx === 0 ? "triangle" : "sine",
        freqStart: freq,
        freqEnd: freq * 1.003,
        startTime: startTime + idx * 0.045,
        attack: 0.01,
        duration: 0.34 - idx * 0.04,
        gain: 0.11 - idx * 0.02,
      });
    });

    this.triggerFilteredNoise(ctx, dest, {
      filterType: "bandpass",
      freqStart: 2800,
      freqEnd: 4200,
      q: 3.5,
      startTime,
      attack: 0.015,
      duration: 0.24,
      gain: 0.04,
    });
  }

  private scheduleBottleCompleteAt(ctx: BaseAudioContext, dest: AudioNode, startTime: number): void {
    const playedCork = this.playSfxClip(ctx, dest, "bottle_cork", startTime);
    const playedFilled = this.playSfxClip(ctx, dest, "bottle_filled", startTime + 0.04);
    if (playedCork || playedFilled) return;

    // Warm cork pop
    this.triggerTone(ctx, dest, {
      type: "sine",
      freqStart: 185,
      freqEnd: 540,
      startTime,
      attack: 0.002,
      duration: 0.042,
      gain: 0.2,
    });
    this.triggerFilteredNoise(ctx, dest, {
      filterType: "bandpass",
      freqStart: 950,
      freqEnd: 1400,
      q: 2.0,
      startTime: startTime + 0.005,
      attack: 0.002,
      duration: 0.032,
      gain: 0.07,
    });

    // Ascending harmonic triad chime (C5 - E5 - G5 - C6)
    const triad = [523.25, 659.25, 783.99, 1046.5];
    triad.forEach((freq, idx) => {
      const noteStart = startTime + 0.048 + idx * 0.055;
      this.triggerTone(ctx, dest, {
        type: "sine",
        freqStart: freq,
        freqEnd: freq,
        startTime: noteStart,
        attack: 0.006,
        duration: 0.36,
        gain: 0.12,
      });
      // Soft octave/harmonic shimmer
      this.triggerTone(ctx, dest, {
        type: "sine",
        freqStart: freq * 2,
        freqEnd: freq * 2,
        startTime: noteStart,
        attack: 0.006,
        duration: 0.18,
        gain: 0.03,
      });
    });
  }

  private scheduleObstacleBreakAt(
    ctx: BaseAudioContext,
    dest: AudioNode,
    startTime: number,
    kind?: string,
  ): void {
    const normalized = kind?.toLowerCase();

    if (normalized === "curtain" || normalized === "zip") {
      if (this.playSfxClip(ctx, dest, "curtain", startTime)) return;
      // Crisp fabric-zipper slide + cloth whoosh + bright reveal chime
      // 1. Fabric rustle body
      this.triggerFilteredNoise(ctx, dest, {
        filterType: "bandpass",
        freqStart: 1350,
        freqEnd: 680,
        q: 1.4,
        startTime,
        attack: 0.015,
        duration: 0.27,
        gain: 0.12,
        noiseOffsetSec: 0.08,
      });

      // 2. Crisp zipper slide sweep (inspired by curtain.wav 1.3-4.2 kHz zip track)
      this.triggerFilteredNoise(ctx, dest, {
        filterType: "bandpass",
        freqStart: 1900,
        freqEnd: 4300,
        q: 3.6,
        startTime,
        attack: 0.01,
        duration: 0.2,
        gain: 0.11,
        noiseOffsetSec: 0.35,
      });

      // 3. Rapid zipper teeth micro-ticks
      const teethCount = 10;
      for (let i = 0; i < teethCount; i++) {
        const u = i / (teethCount - 1);
        const tickTime = startTime + 0.01 + u * 0.165;
        const tickFreq = 2200 + u * 1850;
        this.triggerTone(ctx, dest, {
          type: "triangle",
          freqStart: tickFreq,
          freqEnd: tickFreq * 0.78,
          startTime: tickTime,
          attack: 0.001,
          duration: 0.013,
          gain: 0.042 * (0.7 + 0.4 * u),
        });
      }

      // 4. Gentle reveal chime as the wrap parts
      this.triggerTone(ctx, dest, {
        type: "sine",
        freqStart: 880,
        freqEnd: 1174.66,
        startTime: startTime + 0.09,
        attack: 0.01,
        duration: 0.26,
        gain: 0.1,
      });
      return;
    }

    if (normalized === "clay") {
      if (this.playSfxClip(ctx, dest, "clay_break", startTime)) return;
      // Ceramic crack: crisp transient + hollow ceramic resonant pings
      this.triggerFilteredNoise(ctx, dest, {
        filterType: "bandpass",
        freqStart: 2400,
        freqEnd: 1350,
        q: 2.8,
        startTime,
        attack: 0.002,
        duration: 0.095,
        gain: 0.19,
      });
      this.triggerTone(ctx, dest, {
        type: "triangle",
        freqStart: 960,
        freqEnd: 740,
        startTime,
        attack: 0.002,
        duration: 0.12,
        gain: 0.14,
      });
      this.triggerTone(ctx, dest, {
        type: "triangle",
        freqStart: 620,
        freqEnd: 460,
        startTime: startTime + 0.032,
        attack: 0.002,
        duration: 0.11,
        gain: 0.12,
      });
      return;
    }

    if (normalized === "plaster") {
      if (this.playSfxClip(ctx, dest, "plaster_break", startTime)) return;
      // Stony crumble: gritty low-mid bursts + falling pebble taps
      this.triggerFilteredNoise(ctx, dest, {
        filterType: "bandpass",
        freqStart: 480,
        freqEnd: 210,
        q: 1.4,
        startTime,
        attack: 0.004,
        duration: 0.22,
        gain: 0.18,
      });
      const pebbles = [340, 245, 175];
      pebbles.forEach((freq, idx) => {
        this.triggerTone(ctx, dest, {
          type: "triangle",
          freqStart: freq,
          freqEnd: freq * 0.72,
          startTime: startTime + idx * 0.055,
          attack: 0.003,
          duration: 0.08,
          gain: 0.13 - idx * 0.02,
        });
      });
      return;
    }

    // Generic warm magical obstacle dissolve
    this.triggerFilteredNoise(ctx, dest, {
      filterType: "bandpass",
      freqStart: 1500,
      freqEnd: 700,
      q: 1.8,
      startTime,
      attack: 0.005,
      duration: 0.16,
      gain: 0.13,
    });
    this.triggerTone(ctx, dest, {
      type: "sine",
      freqStart: 784,
      freqEnd: 1046.5,
      startTime: startTime + 0.02,
      attack: 0.006,
      duration: 0.24,
      gain: 0.12,
    });
  }

  private scheduleWinAt(ctx: BaseAudioContext, dest: AudioNode, startTime: number): void {
    if (this.playSfxClip(ctx, dest, "win", startTime)) return;

    // Warm celesta/harp arpeggio chord (C5 - E5 - G5 - B5 - D6 - G6)
    const arpeggio = [523.25, 659.25, 783.99, 987.77, 1174.66, 1567.98];
    arpeggio.forEach((freq, idx) => {
      const noteTime = startTime + idx * 0.072;
      const dur = idx === arpeggio.length - 1 ? 0.85 : 0.48;

      this.triggerTone(ctx, dest, {
        type: "sine",
        freqStart: freq,
        freqEnd: freq,
        startTime: noteTime,
        attack: 0.008,
        duration: dur,
        gain: 0.125,
      });
      this.triggerTone(ctx, dest, {
        type: "triangle",
        freqStart: freq * 2,
        freqEnd: freq * 2,
        startTime: noteTime,
        attack: 0.008,
        duration: dur * 0.45,
        gain: 0.026,
      });
    });

    // Warm supporting fifth underneath
    this.triggerTone(ctx, dest, {
      type: "sine",
      freqStart: 261.63,
      freqEnd: 261.63,
      startTime,
      attack: 0.04,
      duration: 1.15,
      gain: 0.09,
    });
    this.triggerTone(ctx, dest, {
      type: "sine",
      freqStart: 392.0,
      freqEnd: 392.0,
      startTime: startTime + 0.06,
      attack: 0.04,
      duration: 1.1,
      gain: 0.07,
    });
  }

  // ---------------------------------------------------------------------------
  // Calm Generative Apothecary Music
  // ---------------------------------------------------------------------------

  private syncMusicState(): void {
    const shouldPlay =
      !this.destroyed &&
      this.unlocked &&
      this.ctx !== null &&
      isRealtimeAudioContext(this.ctx) &&
      this.musicGain !== null &&
      this.settings.musicEnabled &&
      this.settings.musicVolume > 0;

    if (shouldPlay) {
      if (this.musicTimer === null && this.ctx) {
        const now = this.ctx.currentTime;
        this.nextPadTime = now + 0.08;
        this.nextPluckTime = now + 0.45;
        this.scheduleMusicAhead();
        this.musicTimer = setInterval(() => this.scheduleMusicAhead(), 450);
      }
    } else {
      this.stopMusicScheduler();
    }
  }

  private stopMusicScheduler(): void {
    if (this.musicTimer !== null) {
      clearInterval(this.musicTimer);
      this.musicTimer = null;
    }

    const now = this.ctx?.currentTime ?? 0;
    for (const node of this.activeMusicNodes) {
      try {
        node.stop(now + 0.08);
      } catch {
        // already stopped
      }
    }
    this.activeMusicNodes.clear();
  }

  private scheduleMusicAhead(): void {
    if (
      this.destroyed ||
      !this.unlocked ||
      !this.ctx ||
      !isRealtimeAudioContext(this.ctx) ||
      !this.musicGain ||
      !this.settings.musicEnabled ||
      this.settings.musicVolume <= 0
    ) {
      return;
    }

    const ctx = this.ctx;
    const dest = this.musicGain;
    const horizon = ctx.currentTime + 0.9;

    while (this.nextPadTime < horizon) {
      const chord = PAD_CHORDS[this.musicStep % PAD_CHORDS.length];
      this.scheduleAmbientPad(ctx, dest, this.nextPadTime, chord, 6.2);
      this.nextPadTime += 5.8;
      this.musicStep++;
    }

    while (this.nextPluckTime < horizon) {
      // Deterministic gentle pseudo-random pentatonic pattern
      const idx = (this.musicStep * 3 + Math.floor(this.nextPluckTime * 7)) % PLUCK_SCALE_HZ.length;
      const freq = PLUCK_SCALE_HZ[idx];
      this.scheduleSoftPluck(ctx, dest, this.nextPluckTime, freq);
      const spacing = 1.35 + ((idx % 4) * 0.42);
      this.nextPluckTime += spacing;
    }
  }

  private scheduleAmbientPad(
    ctx: BaseAudioContext,
    dest: AudioNode,
    startTime: number,
    freqs: readonly number[],
    duration: number,
  ): void {
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(520, startTime);
    filter.connect(dest);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(0.16, startTime + duration * 0.35);
    env.gain.linearRampToValueAtTime(0.0001, startTime + duration);
    env.connect(filter);

    let remaining = freqs.length;
    for (const freq of freqs) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, startTime);
      osc.connect(env);

      const handle = {
        stop: (when?: number) => osc.stop(when),
        disconnect: () => osc.disconnect(),
      };
      this.activeMusicNodes.add(handle);
      osc.onended = () => {
        this.activeMusicNodes.delete(handle);
        remaining--;
        try {
          osc.disconnect();
          if (remaining <= 0) {
            env.disconnect();
            filter.disconnect();
          }
        } catch {
          // ignore
        }
      };

      osc.start(startTime);
      osc.stop(startTime + duration + 0.05);
    }
  }

  private scheduleSoftPluck(
    ctx: BaseAudioContext,
    dest: AudioNode,
    startTime: number,
    freq: number,
  ): void {
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, startTime);
    env.gain.linearRampToValueAtTime(0.12, startTime + 0.025);
    env.gain.exponentialRampToValueAtTime(0.0001, startTime + 1.6);
    env.connect(dest);

    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, startTime);
    osc.connect(env);

    const handle = {
      stop: (when?: number) => osc.stop(when),
      disconnect: () => osc.disconnect(),
    };
    this.activeMusicNodes.add(handle);
    osc.onended = () => {
      this.activeMusicNodes.delete(handle);
      try {
        osc.disconnect();
        env.disconnect();
      } catch {
        // ignore
      }
    };

    osc.start(startTime);
    osc.stop(startTime + 1.65);
  }

  // ---------------------------------------------------------------------------
  // Low-Level Web Audio Helpers
  // ---------------------------------------------------------------------------

  private readySfx(): { ctx: BaseAudioContext; dest: AudioNode } | null {
    if (this.destroyed || !this.settings.sfxEnabled || this.settings.sfxVolume <= 0) {
      return null;
    }
    if (!this.ctx || !this.unlocked) {
      this.unlock();
    }
    if (!this.ctx || !this.sfxGain) return null;
    return { ctx: this.ctx, dest: this.sfxGain };
  }

  private computeSfxGain(): number {
    if (!this.settings.sfxEnabled) return 0;
    return perceptualGain(this.settings.sfxVolume, 0.9);
  }

  private computeMusicGain(): number {
    if (!this.settings.musicEnabled) return 0;
    return perceptualGain(this.settings.musicVolume, 0.35);
  }

  private createNoiseBuffer(ctx: BaseAudioContext): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 1.0));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Deterministic gentle pink-weighted white noise (no harsh digital hiss)
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let seed = 0x13579bdf;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const white = (seed / 0xffffffff) * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.1848) * 0.2));
    }
    return buffer;
  }

  private triggerTone(
    ctx: BaseAudioContext,
    dest: AudioNode,
    opts: {
      type: OscillatorType;
      freqStart: number;
      freqEnd: number;
      startTime: number;
      attack: number;
      duration: number;
      gain: number;
    },
  ): void {
    const osc = ctx.createOscillator();
    osc.type = opts.type;
    osc.frequency.setValueAtTime(Math.max(20, opts.freqStart), opts.startTime);
    if (opts.freqEnd !== opts.freqStart) {
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(20, opts.freqEnd),
        opts.startTime + opts.duration,
      );
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, opts.startTime);
    env.gain.linearRampToValueAtTime(
      Math.max(0.0002, opts.gain),
      opts.startTime + Math.max(0.001, opts.attack),
    );
    env.gain.exponentialRampToValueAtTime(0.0001, opts.startTime + opts.duration);

    osc.connect(env);
    env.connect(dest);

    osc.onended = () => {
      try {
        osc.disconnect();
        env.disconnect();
      } catch {
        // ignore
      }
    };

    osc.start(opts.startTime);
    osc.stop(opts.startTime + opts.duration + 0.02);
  }

  private triggerFilteredNoise(
    ctx: BaseAudioContext,
    dest: AudioNode,
    opts: {
      filterType: BiquadFilterType;
      freqStart: number;
      freqEnd: number;
      q: number;
      startTime: number;
      attack: number;
      sustainRatio?: number;
      duration: number;
      gain: number;
      noiseOffsetSec?: number;
    },
  ): void {
    if (!this.noiseBuffer) return;

    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = opts.filterType;
    filter.Q.value = opts.q;
    filter.frequency.setValueAtTime(Math.max(40, opts.freqStart), opts.startTime);
    if (opts.freqEnd !== opts.freqStart) {
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(40, opts.freqEnd),
        opts.startTime + opts.duration,
      );
    }

    const peakGain = Math.max(0.0002, opts.gain);
    const attackEnd = opts.startTime + Math.max(0.001, opts.attack);
    const sustainRatio = opts.sustainRatio ? Math.max(0, Math.min(0.95, opts.sustainRatio)) : 0;
    const sustainEnd = opts.startTime + opts.duration * sustainRatio;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, opts.startTime);
    env.gain.linearRampToValueAtTime(peakGain, attackEnd);
    if (sustainEnd > attackEnd + 0.002) {
      env.gain.linearRampToValueAtTime(peakGain * 0.9, sustainEnd);
    }
    env.gain.exponentialRampToValueAtTime(0.0001, opts.startTime + opts.duration);

    src.connect(filter);
    filter.connect(env);
    env.connect(dest);

    src.onended = () => {
      try {
        src.disconnect();
        filter.disconnect();
        env.disconnect();
      } catch {
        // ignore
      }
    };

    const offset = opts.noiseOffsetSec
      ? Math.max(0, Math.min(this.noiseBuffer.duration - 0.01, opts.noiseOffsetSec))
      : 0;
    src.start(opts.startTime, offset);
    src.stop(opts.startTime + opts.duration + 0.02);
  }
}
