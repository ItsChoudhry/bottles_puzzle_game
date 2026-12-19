import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SoundEngine } from '../audio/synth';
import { hasUsableHelper } from '../engine/helpers';
import type {
  CanonicalLevel,
  EngineAction,
  GameState,
  PourResult,
  ShuffleResult,
  UndoResult,
} from '../engine/types';
import {
  addExtraBottle,
  freeGame,
  getState,
  newGame,
  replayGame,
  restart,
  shuffle,
  tryPour,
  undo,
} from '../engine/wasmEngine';
import {
  getDebugInstantMode,
  registerDebugHarness,
  unregisterDebugHarness,
} from '../eval/debugHarness';
import { loadLevelById } from '../levels/loader';
import type { InProgressState, PlayMode, Settings } from '../persistence/types';
import { BoardRenderer } from '../render/BoardRenderer';
import { ControlDock } from './ControlDock';
import { Hud } from './Hud';
import { OutcomeModal } from './OutcomeModal';

export interface PlayScreenProps {
  levelId: string;
  mode: PlayMode;
  slotIndex?: number;
  progressSlotKey?: string;
  isTallDaily?: boolean;
  attemptSeq?: number;
  levelTitle: string;
  badge?: 'hard' | 'superhard' | 'tutorial' | null;
  slotKey: string;
  hasNextLevel: boolean;
  nextLevelLabel?: string;
  settings: Settings;
  initialInProgress: InProgressState | null;
  soundEngine: SoundEngine;
  onUpdateInProgress: (inProgress: InProgressState | null) => void;
  onRecordAttempt: (slotKey: string, kind: 'fail' | 'restart') => void;
  onLevelWon: (levelId: string, moves: number, elapsedMs?: number) => void;
  onNextLevel: () => void;
  onReplayAfterWin: () => void;
  onFailTryAgain: () => void;
  onFailGiveUp: () => void;
  onToggleMute: () => void;
  onOpenSettings: () => void;
  onBack: () => void;
}

const SCENE_ROTATION = [
  'apothecary-evening',
  'herb-cellar',
  'moonlit-conservatory',
  'dawn-attic',
] as const;

type SceneSlug = (typeof SCENE_ROTATION)[number];

function resolveSceneForLevel(
  mode: PlayMode,
  levelId: string,
  slotKey: string,
  isTallDaily = false,
): SceneSlug {
  if (isTallDaily || mode === 'daily') {
    return 'moonlit-conservatory';
  }
  if (slotKey.startsWith('slot:')) {
    const slotNum = Number.parseInt(slotKey.slice('slot:'.length), 10);
    if (Number.isFinite(slotNum) && slotNum >= 1) {
      const chapterIdx = Math.floor((slotNum - 1) / 15) % SCENE_ROTATION.length;
      return SCENE_ROTATION[chapterIdx] ?? 'apothecary-evening';
    }
  }
  let hash = 0;
  for (let i = 0; i < levelId.length; i += 1) {
    hash = (hash * 31 + levelId.charCodeAt(i)) >>> 0;
  }
  return SCENE_ROTATION[hash % SCENE_ROTATION.length] ?? 'apothecary-evening';
}

function resolveBackgroundUrl(scene: SceneSlug): string {
  if (typeof window === 'undefined') {
    return `/art/bg/${scene}-portrait@1x.webp`;
  }
  const orientation = window.innerWidth >= window.innerHeight ? 'landscape' : 'portrait';
  const scale = window.devicePixelRatio > 1.25 ? '2x' : '1x';
  return `/art/bg/${scene}-${orientation}@${scale}.webp`;
}

export function PlayScreen({
  levelId,
  mode,
  slotIndex,
  progressSlotKey,
  isTallDaily = false,
  attemptSeq = 0,
  levelTitle,
  badge,
  slotKey,
  hasNextLevel,
  nextLevelLabel,
  settings,
  initialInProgress,
  soundEngine,
  onUpdateInProgress,
  onRecordAttempt,
  onLevelWon,
  onNextLevel,
  onReplayAfterWin,
  onFailTryAgain,
  onFailGiveUp,
  onToggleMute,
  onOpenSettings,
  onBack,
}: PlayScreenProps) {
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<BoardRenderer | null>(null);
  const handleRef = useRef<number | null>(null);
  const levelRef = useRef<CanonicalLevel | null>(null);
  const gameStateRef = useRef<GameState | null>(null);
  const actionsRef = useRef<EngineAction[]>([]);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const useDailyTimer = isTallDaily || mode === 'daily';

  const sceneSlug = useMemo(
    () => resolveSceneForLevel(mode, levelId, slotKey, isTallDaily),
    [mode, levelId, slotKey, isTallDaily],
  );

  const [gameState, setGameState] = useState<GameState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [shufflePickMode, setShufflePickMode] = useState(false);
  const [showWinModal, setShowWinModal] = useState(false);
  const [showFailModal, setShowFailModal] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [backgroundUrl, setBackgroundUrl] = useState<string>(() =>
    resolveBackgroundUrl(sceneSlug),
  );
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const startedAtRef = useRef<string>(new Date().toISOString());
  const wonReportedRef = useRef(false);

  // Track responsive orientation background URL for current scene
  useEffect(() => {
    const updateBg = () => {
      const nextUrl = resolveBackgroundUrl(sceneSlug);
      setBackgroundUrl(nextUrl);
      rendererRef.current?.resize();
      rendererRef.current?.updateSettings({ backgroundUrl: nextUrl });
    };
    updateBg();
    window.addEventListener('resize', updateBg);
    return () => window.removeEventListener('resize', updateBg);
  }, [sceneSlug]);

  // Sync visual settings to BoardRenderer
  useEffect(() => {
    rendererRef.current?.updateSettings({
      colorSymbols: settings.colorSymbols,
      reducedMotion: settings.reducedMotion,
      backgroundUrl,
    });
  }, [settings.colorSymbols, settings.reducedMotion, backgroundUrl]);

  // Daily timer tick (only active on tall-flask / daily levels when settings.dailyTimer is enabled)
  useEffect(() => {
    if (!useDailyTimer || !settings.dailyTimer || !gameState || gameState.won) {
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [useDailyTimer, settings.dailyTimer, gameState?.won, gameState !== null]);

  const persistProgress = useCallback(
    (actions: EngineAction[]) => {
      if (actions.length === 0) {
        onUpdateInProgress(null);
        return;
      }
      onUpdateInProgress({
        levelId,
        mode,
        ...(mode === 'journey' && progressSlotKey ? { slotKey: progressSlotKey } : {}),
        ...(mode === 'journey' && slotIndex !== undefined ? { slotIndex } : {}),
        actions: [...actions],
        startedAt: startedAtRef.current,
        elapsedMs: elapsedSeconds * 1000,
      });
    },
    [levelId, mode, progressSlotKey, slotIndex, elapsedSeconds, onUpdateInProgress],
  );

  const evaluateTerminalState = useCallback(() => {
    const handle = handleRef.current;
    const renderer = rendererRef.current;
    if (handle === null || (renderer && renderer.hasActiveAnimations())) {
      return;
    }

    const latest = getState(handle);
    gameStateRef.current = latest;
    setGameState(latest);

    if (latest.won) {
      setShowFailModal(false);
      if (!wonReportedRef.current) {
        wonReportedRef.current = true;
        if (
          settingsRef.current.haptics &&
          typeof navigator !== 'undefined' &&
          typeof navigator.vibrate === 'function'
        ) {
          navigator.vibrate([12, 40, 18]);
        }
        onLevelWon(
          levelId,
          latest.moves,
          useDailyTimer && settingsRef.current.dailyTimer
            ? elapsedSeconds * 1000
            : undefined,
        );
      }
      setShowWinModal(true);
    } else if (latest.stuck && !hasUsableHelper(latest)) {
      setShowFailModal(true);
    } else {
      setShowFailModal(false);
    }
  }, [elapsedSeconds, levelId, mode, onLevelWon]);

  const evaluateTerminalStateRef = useRef(evaluateTerminalState);
  evaluateTerminalStateRef.current = evaluateTerminalState;

  const handlePourAttempt = useCallback(
    async (from: number, to: number): Promise<PourResult> => {
      const handle = handleRef.current;
      const renderer = rendererRef.current;
      if (handle === null || !renderer) {
        throw new Error('Board is not ready');
      }

      soundEngine.unlock();
      setNotice(null);

      try {
        const prevState = gameStateRef.current ?? getState(handle);
        const result: PourResult = tryPour(handle, from, to);
        if (!result.ok) {
          soundEngine.playInvalid();
          await renderer.applyPourResult(result, prevState);
          return result;
        }

        gameStateRef.current = result.state;
        setGameState(result.state);
        actionsRef.current = [...actionsRef.current, { type: 'pour', from, to }];

        if (
          settingsRef.current.haptics &&
          typeof navigator !== 'undefined' &&
          typeof navigator.vibrate === 'function'
        ) {
          navigator.vibrate(10);
        }

        if (result.state.won) {
          onUpdateInProgress(null);
        } else {
          persistProgress(actionsRef.current);
        }

        await renderer.applyPourResult(result, prevState);
        if (!renderer.hasActiveAnimations()) {
          evaluateTerminalStateRef.current();
        }
        return result;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Pour failed';
        setNotice(message);
        throw err instanceof Error ? err : new Error(message);
      }
    },
    [onUpdateInProgress, persistProgress, soundEngine],
  );

  const handleShuffleAttempt = useCallback(
    (bottleIdx: number): ShuffleResult => {
      const handle = handleRef.current;
      const renderer = rendererRef.current;
      if (handle === null || !renderer) {
        throw new Error('Board is not ready');
      }

      soundEngine.unlock();
      setNotice(null);

      const prevState = gameStateRef.current ?? getState(handle);
      const res = shuffle(handle, bottleIdx);
      if (!res.ok) {
        soundEngine.playInvalid();
        void renderer.applyShuffleResult(bottleIdx, res, prevState);
        return res;
      }

      setShufflePickMode(false);
      renderer.setShufflePickMode(false);
      gameStateRef.current = res.state;
      setGameState(res.state);
      actionsRef.current = [...actionsRef.current, { type: 'shuffle', bottle: bottleIdx }];

      if (res.state.won) {
        onUpdateInProgress(null);
      } else {
        persistProgress(actionsRef.current);
      }

      soundEngine.playShuffle();
      void renderer.applyShuffleResult(bottleIdx, res, prevState).then(() => {
        if (!renderer.hasActiveAnimations()) {
          evaluateTerminalStateRef.current();
        }
      });
      if (!renderer.hasActiveAnimations()) {
        evaluateTerminalStateRef.current();
      }
      return res;
    },
    [onUpdateInProgress, persistProgress, soundEngine],
  );

  const handleExtraBottle = useCallback((): GameState => {
    const handle = handleRef.current;
    const renderer = rendererRef.current;
    if (handle === null || !renderer) {
      throw new Error('Board is not ready');
    }

    soundEngine.unlock();
    const prevState = gameStateRef.current ?? getState(handle);
    if (prevState.won || prevState.addBottleRemaining === 0) {
      return prevState;
    }

    const capacity = levelRef.current?.bottles.find((b) => b.capacity > 0)?.capacity ?? 4;
    const nextState = addExtraBottle(handle, capacity);
    if (nextState.extraBottlesAdded === prevState.extraBottlesAdded) {
      gameStateRef.current = nextState;
      setGameState(nextState);
      return nextState;
    }

    setShufflePickMode(false);
    renderer.setShufflePickMode(false);
    gameStateRef.current = nextState;
    setGameState(nextState);
    setShowFailModal(false);
    setNotice(null);

    actionsRef.current = [...actionsRef.current, { type: 'extra', capacity }];
    persistProgress(actionsRef.current);
    renderer.addExtraBottleState(nextState);
    return nextState;
  }, [persistProgress, soundEngine]);

  const handleUndo = useCallback((): UndoResult | null => {
    const handle = handleRef.current;
    const renderer = rendererRef.current;
    if (handle === null || !renderer) {
      return null;
    }
    soundEngine.unlock();
    const result = undo(handle);
    if (!result.ok) {
      return result;
    }
    setShufflePickMode(false);
    setShowFailModal(false);
    gameStateRef.current = result.state;
    setGameState(result.state);
    actionsRef.current = [...actionsRef.current, { type: 'undo' }];
    persistProgress(actionsRef.current);
    renderer.setState(result.state);
    setNotice(null);
    return result;
  }, [persistProgress, soundEngine]);

  const handleRestart = useCallback((): GameState | null => {
    const handle = handleRef.current;
    const renderer = rendererRef.current;
    if (handle === null || !renderer) {
      return null;
    }
    soundEngine.unlock();
    const prev = gameStateRef.current;
    const currentMoves = prev?.moves ?? 0;
    const wasWon = prev?.won ?? false;

    const nextState = restart(handle);
    actionsRef.current = [];
    onUpdateInProgress(null);
    setShufflePickMode(false);
    setShowWinModal(false);
    setShowFailModal(false);
    wonReportedRef.current = false;
    setElapsedSeconds(0);
    startedAtRef.current = new Date().toISOString();
    setNotice(null);

    gameStateRef.current = nextState;
    setGameState(nextState);
    renderer.setState(nextState);

    if (!wasWon && currentMoves > 0) {
      onRecordAttempt(slotKey, 'restart');
    }
    return nextState;
  }, [onRecordAttempt, onUpdateInProgress, slotKey, soundEngine]);

  const handleToggleShuffle = useCallback(() => {
    const renderer = rendererRef.current;
    const curState = gameStateRef.current;
    if (!renderer || !curState || curState.shuffleRemaining === 0 || curState.won) {
      return;
    }
    soundEngine.unlock();
    setShufflePickMode((prev) => {
      const next = !prev;
      renderer.setShufflePickMode(next);
      return next;
    });
  }, [soundEngine]);

  const handlePourAttemptRef = useRef(handlePourAttempt);
  handlePourAttemptRef.current = handlePourAttempt;
  const handleShuffleAttemptRef = useRef(handleShuffleAttempt);
  handleShuffleAttemptRef.current = handleShuffleAttempt;
  const handleExtraBottleRef = useRef(handleExtraBottle);
  handleExtraBottleRef.current = handleExtraBottle;
  const handleUndoRef = useRef(handleUndo);
  handleUndoRef.current = handleUndo;
  const handleRestartRef = useRef(handleRestart);
  handleRestartRef.current = handleRestart;

  // Load level, WASM handle, and PixiJS BoardRenderer
  useEffect(() => {
    let cancelled = false;
    let localHandle: number | null = null;
    let localRenderer: BoardRenderer | null = null;

    setLoading(true);
    setError(null);
    setGameState(null);
    gameStateRef.current = null;
    setShufflePickMode(false);
    setShowWinModal(false);
    setShowFailModal(false);
    setNotice(null);
    wonReportedRef.current = false;

    const resumingSameLevel =
      initialInProgress &&
      initialInProgress.levelId === levelId &&
      initialInProgress.actions.length > 0 &&
      (mode !== 'journey' ||
        (progressSlotKey && initialInProgress.slotKey
          ? initialInProgress.slotKey === progressSlotKey
          : slotIndex === undefined ||
            initialInProgress.slotIndex === undefined ||
            initialInProgress.slotIndex === slotIndex));

    startedAtRef.current = resumingSameLevel
      ? initialInProgress.startedAt
      : new Date().toISOString();
    setElapsedSeconds(
      resumingSameLevel && initialInProgress.elapsedMs
        ? Math.floor(initialInProgress.elapsedMs / 1000)
        : 0,
    );

    async function setup() {
      const level = await loadLevelById(levelId);
      if (cancelled) {
        return;
      }
      levelRef.current = level;

      if (resumingSameLevel && initialInProgress) {
        localHandle = await replayGame(level, initialInProgress.actions);
        actionsRef.current = [...initialInProgress.actions];
      } else {
        localHandle = await newGame(level);
        actionsRef.current = [];
      }

      if (cancelled) {
        if (localHandle !== null) freeGame(localHandle);
        return;
      }

      handleRef.current = localHandle;
      const initialState = getState(localHandle);
      gameStateRef.current = initialState;
      setGameState(initialState);

      const host = canvasHostRef.current;
      if (!host) {
        return;
      }

      localRenderer = new BoardRenderer(host, {
        onPourAttempt: (from, to) => {
          void handlePourAttemptRef.current(from, to).catch(() => undefined);
        },
        onAnimationComplete: () => {
          evaluateTerminalStateRef.current();
        },
        onPourStreamStart: (info) => {
          soundEngine.unlock();
          soundEngine.playPour(info.amount, info.fillAfter, info.fillBefore, info.durationMs);
        },
        onEventCue: (event) => {
          if (event.type === 'Poured') {
            return;
          }
          soundEngine.playEvents([event]);
        },
        onInteractionCue: (cue) => {
          soundEngine.unlock();
          if (cue === 'select') soundEngine.playSelect();
          else if (cue === 'deselect') soundEngine.playDeselect();
          else soundEngine.playInvalid();
        },
        onShuffleAttempt: (bottleIdx) => {
          handleShuffleAttemptRef.current(bottleIdx);
        },
        onShuffleCancel: () => {
          setShufflePickMode(false);
        },
      });
      await localRenderer.init();

      if (cancelled) {
        localRenderer.destroy();
        return;
      }

      localRenderer.updateSettings({
        colorSymbols: settingsRef.current.colorSymbols,
        reducedMotion: settingsRef.current.reducedMotion,
        instantMode: getDebugInstantMode(),
        backgroundUrl: resolveBackgroundUrl(sceneSlug),
      });
      localRenderer.setState(initialState);
      rendererRef.current = localRenderer;

      registerDebugHarness({
        getState: () => (handleRef.current !== null ? getState(handleRef.current) : null),
        getBottlesLayout: () => rendererRef.current?.getBottlesLayout() ?? [],
        setInstantMode: (enabled) => rendererRef.current?.updateSettings({ instantMode: enabled }),
        applyMove: (from, to) => handlePourAttemptRef.current(from, to),
        shuffle: (bottle) => handleShuffleAttemptRef.current(bottle),
        addExtraBottle: () => handleExtraBottleRef.current(),
        hasActiveAnimations: () => rendererRef.current?.hasActiveAnimations() ?? false,
        undo: () => handleUndoRef.current(),
        restart: () => handleRestartRef.current(),
        levelError: null,
      });

      setLoading(false);

      if (initialState.won || (initialState.stuck && !hasUsableHelper(initialState))) {
        evaluateTerminalStateRef.current();
      }
    }

    setup().catch((err) => {
      if (!cancelled) {
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
        setLoading(false);
        registerDebugHarness({
          levelError: { levelId, message },
        });
      }
    });

    return () => {
      cancelled = true;
      unregisterDebugHarness('play');
      if (rendererRef.current === localRenderer) {
        rendererRef.current = null;
      }
      localRenderer?.destroy();
      if (handleRef.current === localHandle) {
        handleRef.current = null;
      }
      if (localHandle !== null) {
        freeGame(localHandle);
      }
    };
    // Intentionally keyed by levelId + attemptSeq (initialInProgress is read at mount/attempt reset)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [levelId, attemptSeq]);

  const muted = useMemo(
    () => !settings.sfxEnabled && !settings.musicEnabled,
    [settings.sfxEnabled, settings.musicEnabled],
  );

  return (
    <div
      className="play-screen"
      style={{ backgroundImage: `url("${backgroundUrl}")` }}
    >
      <div className="play-hud-wrap">
        <Hud
          title={levelTitle}
          badge={badge}
          moves={gameState?.moves ?? 0}
          timerSeconds={useDailyTimer && settings.dailyTimer ? elapsedSeconds : null}
          muted={muted}
          onBack={onBack}
          onToggleMute={onToggleMute}
          onOpenSettings={onOpenSettings}
        />
      </div>

      <div className="play-board-wrap">
        <div ref={canvasHostRef} className="play-canvas-host" data-testid="board-canvas" />

        {loading ? (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--parchment)',
              background: 'rgba(20, 16, 29, 0.55)',
            }}
          >
            Preparing potion bench…
          </div>
        ) : null}

        {error ? (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 12,
              padding: 24,
              background: 'rgba(20, 16, 29, 0.85)',
              textAlign: 'center',
            }}
          >
            <div style={{ color: 'var(--rose)', fontWeight: 700 }}>Failed to load level</div>
            <div style={{ color: 'var(--parchment-muted)', fontSize: '0.9rem' }}>{error}</div>
            <button type="button" className="btn btn-secondary" onClick={onBack}>
              Back
            </button>
          </div>
        ) : null}
      </div>

      {shufflePickMode ? (
        <div className="stuck-banner" role="status" style={{ borderColor: 'var(--border-brass)' }}>
          <span>Tap a multi-colour bottle to shuffle its bottom colour to the top (tap empty space to cancel).</span>
        </div>
      ) : gameState?.stuck && !gameState.won && !showFailModal ? (
        <div className="stuck-banner" role="status">
          <span>No legal pours left — try Undo, Shuffle, + Bottle, or Restart.</span>
        </div>
      ) : notice ? (
        <div className="stuck-banner" role="status" style={{ borderColor: 'var(--border-brass)' }}>
          <span>{notice}</span>
        </div>
      ) : null}

      <ControlDock
        canUndo={gameState?.canUndo ?? false}
        undoRemaining={gameState?.undoRemaining ?? 1}
        shuffleRemaining={gameState?.shuffleRemaining ?? 3}
        addBottleRemaining={gameState?.addBottleRemaining ?? 1}
        shufflePickMode={shufflePickMode}
        disabled={loading || Boolean(error)}
        onUndo={handleUndo}
        onToggleShuffle={handleToggleShuffle}
        onExtraBottle={handleExtraBottle}
        onRestart={handleRestart}
      />

      {showWinModal && gameState?.won ? (
        <OutcomeModal
          kind="win"
          levelTitle={levelTitle}
          moves={gameState.moves}
          hasNextLevel={hasNextLevel}
          nextLevelLabel={nextLevelLabel}
          onReplay={onReplayAfterWin}
          onNextLevel={onNextLevel}
          onTryAgain={onFailTryAgain}
          onGiveUp={onFailGiveUp}
          onBackToMenu={onBack}
        />
      ) : showFailModal ? (
        <OutcomeModal
          kind="fail"
          levelTitle={levelTitle}
          moves={gameState?.moves ?? 0}
          hasNextLevel={false}
          onReplay={handleRestart}
          onNextLevel={onNextLevel}
          onTryAgain={onFailTryAgain}
          onGiveUp={onFailGiveUp}
          onBackToMenu={onBack}
        />
      ) : null}
    </div>
  );
}
