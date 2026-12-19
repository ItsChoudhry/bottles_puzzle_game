import { afterEach, describe, expect, it, vi } from "vitest";
import { SoundEngine } from "./synth";

interface ScheduledGainEvent {
  method: string;
  value: number;
  time: number;
}

class MockAudioParam {
  value = 0;
  events: ScheduledGainEvent[] = [];

  setValueAtTime(value: number, time: number): void {
    this.value = value;
    this.events.push({ method: "setValueAtTime", value, time });
  }

  linearRampToValueAtTime(value: number, time: number): void {
    this.value = value;
    this.events.push({ method: "linearRampToValueAtTime", value, time });
  }

  exponentialRampToValueAtTime(value: number, time: number): void {
    this.value = value;
    this.events.push({ method: "exponentialRampToValueAtTime", value, time });
  }

  setTargetAtTime(value: number, time: number): void {
    this.value = value;
    this.events.push({ method: "setTargetAtTime", value, time });
  }

  cancelScheduledValues(): void {
    // no-op
  }
}

function createMockContext(opts?: {
  realtime?: boolean;
  decodeTagFromBytes?: boolean;
}) {
  const filters: Array<{
    type: BiquadFilterType;
    Q: MockAudioParam;
    frequency: MockAudioParam;
  }> = [];
  const oscillators: Array<{
    type: OscillatorType;
    frequency: MockAudioParam;
    startedAt: number | null;
    stoppedAt: number | null;
  }> = [];
  const bufferSources: Array<{
    buffer: (AudioBuffer & { tag?: string }) | null;
    startedAt: number | null;
    stoppedAt: number | null;
  }> = [];
  const gains: Array<{ gain: MockAudioParam }> = [];

  const ctx: Record<string, unknown> = {
    sampleRate: 44100,
    currentTime: 0,
    state: "suspended" as AudioContextState,
    destination: {} as AudioDestinationNode,
    createDynamicsCompressor() {
      return {
        threshold: new MockAudioParam(),
        knee: new MockAudioParam(),
        ratio: new MockAudioParam(),
        attack: new MockAudioParam(),
        release: new MockAudioParam(),
        connect() {},
      };
    },
    createGain() {
      const node = { gain: new MockAudioParam(), connect() {}, disconnect() {} };
      gains.push(node);
      return node;
    },
    createBiquadFilter() {
      const node = {
        type: "lowpass" as BiquadFilterType,
        Q: new MockAudioParam(),
        frequency: new MockAudioParam(),
        connect() {},
        disconnect() {},
      };
      filters.push(node);
      return node;
    },
    createOscillator() {
      const node = {
        type: "sine" as OscillatorType,
        frequency: new MockAudioParam(),
        onended: null as (() => void) | null,
        startedAt: null as number | null,
        stoppedAt: null as number | null,
        connect() {},
        disconnect() {},
        start(when = 0) {
          node.startedAt = when;
        },
        stop(when = 0) {
          node.stoppedAt = when;
        },
      };
      oscillators.push(node);
      return node;
    },
    createBufferSource() {
      const node = {
        buffer: null as (AudioBuffer & { tag?: string }) | null,
        loop: false,
        onended: null as (() => void) | null,
        startedAt: null as number | null,
        stoppedAt: null as number | null,
        connect() {},
        disconnect() {},
        start(when = 0) {
          node.startedAt = when;
        },
        stop(when = 0) {
          node.stoppedAt = when;
        },
      };
      bufferSources.push(node);
      return node;
    },
    createBuffer(channels: number, length: number, sampleRate: number) {
      const data = new Float32Array(length);
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: () => data,
      };
    },
  };

  if (opts?.realtime) {
    ctx.resume = () => Promise.resolve();
    ctx.close = () => Promise.resolve();
    ctx.decodeAudioData = async (ab: ArrayBuffer) => {
      const tag = opts.decodeTagFromBytes ? new TextDecoder().decode(ab) : "decoded";
      return {
        numberOfChannels: 2,
        length: 22050,
        sampleRate: 44100,
        duration: 0.5,
        getChannelData: () => new Float32Array(22050),
        tag,
      } as unknown as AudioBuffer;
    };
  }

  return {
    ctx: ctx as unknown as BaseAudioContext,
    setTime(t: number) {
      ctx.currentTime = t;
    },
    filters,
    oscillators,
    bufferSources,
    gains,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("SoundEngine", () => {
  it("supports OfflineAudioContext injection without resume/close", () => {
    const mock = createMockContext({ realtime: false });
    const engine = new SoundEngine(
      { sfxEnabled: true, sfxVolume: 0.8, musicEnabled: true, musicVolume: 0.4 },
      () => mock.ctx,
    );

    engine.unlock();
    engine.playSelect();
    expect(mock.oscillators.length).toBeGreaterThan(0);

    // Must not throw when context lacks .close()
    expect(() => engine.destroy()).not.toThrow();
  });

  it("matches durationMs and sweeps cavity filter upward from fillRatioBefore to fillRatioAfter in synth fallback", () => {
    const mock = createMockContext({ realtime: false });
    const engine = new SoundEngine(
      { sfxEnabled: true, sfxVolume: 0.8, musicEnabled: false, musicVolume: 0 },
      () => mock.ctx,
    );
    engine.unlock();

    // 4-arg form
    engine.playPour(2, 0.75, 0.25, 520);

    // Primary cavity bandpass filter should sweep upward
    const cavityFilter = mock.filters[0];
    expect(cavityFilter.type).toBe("bandpass");
    const startEvt = cavityFilter.frequency.events.find((e) => e.method === "setValueAtTime");
    const endEvt = cavityFilter.frequency.events.find(
      (e) => e.method === "exponentialRampToValueAtTime",
    );
    expect(startEvt).toBeDefined();
    expect(endEvt).toBeDefined();
    expect(endEvt!.value).toBeGreaterThan(startEvt!.value);
    expect(endEvt!.time).toBeCloseTo(0.52, 2);

    // 2-arg backwards-compatible form must also work cleanly
    mock.setTime(1.0);
    const beforeCount = mock.bufferSources.length;
    engine.playPour(1, 0.5);
    expect(mock.bufferSources.length).toBeGreaterThan(beforeCount);
    engine.destroy();
  });

  it("layers overlapping pours with polyphony gain scaling", () => {
    const mock = createMockContext({ realtime: false });
    const engine = new SoundEngine(
      { sfxEnabled: true, sfxVolume: 0.8, musicEnabled: false, musicVolume: 0 },
      () => mock.ctx,
    );
    engine.unlock();

    engine.playPour(2, 0.5, 0.0, 500);
    mock.setTime(0.12);
    engine.playPour(2, 0.75, 0.25, 500);
    mock.setTime(0.24);
    engine.playPour(2, 1.0, 0.5, 500);

    // Per-pour output gains (sfxGain + musicGain are index 0,1; first pourOut at index 2)
    const pourOutEvents = mock.gains
      .map((g) => g.gain.events.find((e) => e.method === "setValueAtTime" && e.value > 0.3 && e.value <= 1))
      .filter((e): e is ScheduledGainEvent => Boolean(e));

    expect(pourOutEvents.length).toBeGreaterThanOrEqual(3);
    expect(pourOutEvents[0].value).toBeCloseTo(1.0, 3);
    expect(pourOutEvents[1].value).toBeLessThan(1.0);
    expect(pourOutEvents[2].value).toBeLessThan(pourOutEvents[1].value);
    engine.destroy();
  });

  it("routes pour tiers to loaded WAV buffers, avoids immediate repeat, and overlaps cleanly", async () => {
    const fetchedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        fetchedUrls.push(url);
        const bytes = new TextEncoder().encode(url);
        return {
          ok: true,
          arrayBuffer: async () => bytes.buffer,
        } as unknown as Response;
      }),
    );

    const mock = createMockContext({ realtime: true, decodeTagFromBytes: true });
    const engine = new SoundEngine(
      { sfxEnabled: true, sfxVolume: 0.9, musicEnabled: false, musicVolume: 0 },
      () => mock.ctx,
    );

    engine.unlock();
    await engine.loadPourBuffers();

    expect(fetchedUrls.length).toBe(22);

    // p_short
    engine.playPour(1, 0.25, 0.0, 440);
    const firstShortTag = mock.bufferSources.at(-1)?.buffer?.tag;
    expect(firstShortTag).toMatch(/^\/audio\/pour\/p_short_\d\.wav$/);

    // Calling p_short again should pick a different variation when pool size > 1
    mock.setTime(1.0);
    engine.playPour(1, 0.25, 0.0, 440);
    const secondShortTag = mock.bufferSources.at(-1)?.buffer?.tag;
    expect(secondShortTag).toMatch(/^\/audio\/pour\/p_short_\d\.wav$/);
    expect(secondShortTag).not.toBe(firstShortTag);

    // p_mid
    engine.playPour(2, 0.5, 0.25, 480);
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toMatch(/^\/audio\/pour\/p_mid\d\.wav$/);

    // p_long
    engine.playPour(3, 0.65, 0.1, 480);
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toMatch(/^\/audio\/pour\/p_long\d\.wav$/);

    // n_short (high fill)
    engine.playPour(1, 0.75, 0.5, 440);
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toMatch(/^\/audio\/pour\/n_short_\d\.wav$/);

    // n_mid (high fill)
    engine.playPour(2, 1.0, 0.5, 520);
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toBe("/audio/pour/n_mid_6.wav");

    // n_long (fillBefore >= 0.55)
    engine.playPour(3, 1.0, 0.6, 620);
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toMatch(/^\/audio\/pour\/n_long_\d\.wav$/);

    // Overlapping buffer pours scale gain downward cleanly
    const srcsBeforeOverlap = mock.bufferSources.length;
    mock.setTime(5.0);
    engine.playPour(2, 0.5, 0.0, 480);
    mock.setTime(5.1);
    engine.playPour(2, 0.5, 0.0, 480);
    expect(mock.bufferSources.length - srcsBeforeOverlap).toBe(2);

    const lastTwoGainVals = mock.gains
      .slice(-2)
      .map((g) => g.gain.events[0]?.value ?? 0);
    expect(lastTwoGainVals[0]).toBeCloseTo(1.15, 2);
    expect(lastTwoGainVals[1]).toBeLessThan(lastTwoGainVals[0]);

    engine.destroy();
  });

  it("falls back seamlessly to Web Audio synth when pour WAV fetches return 404", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 404 }) as Response),
    );

    const mock = createMockContext({ realtime: true });
    const engine = new SoundEngine(
      { sfxEnabled: true, sfxVolume: 0.8, musicEnabled: false, musicVolume: 0 },
      () => mock.ctx,
    );

    engine.unlock();
    await engine.loadPourBuffers();

    const filtersBefore = mock.filters.length;
    const oscBefore = mock.oscillators.length;
    engine.playPour(2, 0.75, 0.25, 500);

    // Synth fallback creates bandpass cavity filters and bubble oscillators
    expect(mock.filters.length).toBeGreaterThan(filtersBefore);
    expect(mock.oscillators.length).toBeGreaterThan(oscBefore);
    engine.destroy();
  });

  it("plays shuffle, zip/curtain break, and Shuffled EngineEvent", () => {
    const mock = createMockContext({ realtime: false });
    const engine = new SoundEngine(
      { sfxEnabled: true, sfxVolume: 0.8, musicEnabled: false, musicVolume: 0 },
      () => mock.ctx,
    );
    engine.unlock();

    engine.playShuffle();
    const afterShuffleOsc = mock.oscillators.length;
    expect(afterShuffleOsc).toBeGreaterThan(0);

    engine.playObstacleBreak("zip");
    const afterZipOsc = mock.oscillators.length;
    expect(afterZipOsc).toBeGreaterThan(afterShuffleOsc);

    // Runtime Shuffled event handling (safe before/after M1 updates types.ts)
    engine.playEvents([{ type: "Shuffled", bottle: 0, color: 1, amount: 2 } as never]);
    expect(mock.oscillators.length).toBeGreaterThan(afterZipOsc);
    engine.destroy();
  });

  it("defers pour buffer preload from unlock() and cancels on destroy()", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => ({ ok: false, status: 404 }) as Response);
    vi.stubGlobal("fetch", fetchMock);

    const mock = createMockContext({ realtime: true });
    const engine = new SoundEngine(
      { sfxEnabled: false, sfxVolume: 0.8, musicEnabled: false, musicVolume: 0 },
      () => mock.ctx,
    );

    engine.unlock();
    // Should not fetch when sfxEnabled is false or immediately on unlock
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).not.toHaveBeenCalled();

    // Enabling SFX while unlocked schedules deferred preload (800 ms)
    engine.updateSettings({
      sfxEnabled: true,
      sfxVolume: 0.8,
      musicEnabled: false,
      musicVolume: 0,
    });
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(799);
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(50);
    expect(fetchMock).toHaveBeenCalled();

    // Destroy clears pending preload timer cleanly
    const mock2 = createMockContext({ realtime: true });
    const fetchMock2 = vi.fn(async () => ({ ok: false, status: 404 }) as Response);
    vi.stubGlobal("fetch", fetchMock2);
    const engine2 = new SoundEngine(
      { sfxEnabled: true, sfxVolume: 0.8, musicEnabled: false, musicVolume: 0 },
      () => mock2.ctx,
    );
    engine2.unlock();
    engine2.destroy();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock2).not.toHaveBeenCalled();

    engine.destroy();
  });

  it("loads and plays gameplay SFX WAV clips with synth fallback", async () => {
    const fetchedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = String(input);
        fetchedUrls.push(url);
        const bytes = new TextEncoder().encode(url);
        return {
          ok: true,
          arrayBuffer: async () => bytes.buffer,
        } as unknown as Response;
      }),
    );

    const mock = createMockContext({ realtime: true, decodeTagFromBytes: true });
    const engine = new SoundEngine(
      { sfxEnabled: true, sfxVolume: 0.9, musicEnabled: false, musicVolume: 0 },
      () => mock.ctx,
    );

    engine.unlock();
    await engine.loadGameplaySfxBuffers();

    expect(fetchedUrls.length).toBe(12);

    engine.playSelect();
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toBe("/audio/sfx/select.wav");

    engine.playDeselect();
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toBe("/audio/sfx/deselect.wav");

    engine.playInvalid();
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toBe("/audio/sfx/invalid.wav");

    engine.playShuffle();
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toBe("/audio/sfx/shuffle.wav");

    engine.playReveal();
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toBe("/audio/sfx/reveal.wav");

    engine.playBottleComplete();
    expect(mock.bufferSources.slice(-2).map((s) => s.buffer?.tag)).toEqual([
      "/audio/sfx/bottle_cork.wav",
      "/audio/sfx/bottle_filled.wav",
    ]);

    engine.playObstacleBreak("zip");
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toBe("/audio/sfx/curtain.wav");

    engine.playObstacleBreak("clay");
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toBe("/audio/sfx/clay_break.wav");

    engine.playObstacleBreak("plaster");
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toBe("/audio/sfx/plaster_break.wav");

    engine.playEvents([{ type: "ObstacleHit", bottle: 0, obstacleType: 6, kind: "Clay", remaining: 1 }]);
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toBe("/audio/sfx/obstacle_hit.wav");

    engine.playWin();
    expect(mock.bufferSources.at(-1)?.buffer?.tag).toBe("/audio/sfx/win.wav");

    engine.destroy();
  });
});
