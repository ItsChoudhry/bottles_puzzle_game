import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SoundEngine } from './audio/synth';
import { registerDebugHarness } from './eval/debugHarness';
import {
  getCampaignSlots,
  getContinueJourneyTarget,
  getSlotSeedId,
  getSlotVariationIndex,
  isSlotCompleted,
  migrateProfileToSlots,
  recordSlotFail,
  recordSlotWin,
  type CampaignSlot,
} from './levels/campaign';
import { loadLevelIndexBundle, type LevelIndexBundle } from './levels/loader';
import {
  changeAccountPin,
  fetchAuthMe,
  loginAccount,
  logoutAccount,
  registerAccount,
  syncAccountWithServer,
  syncProfileWithServer,
  type AuthUser,
} from './persistence/apiRepository';
import {
  loadLocalProfile,
  recordLevelAttempt,
  recordLevelSolved,
  saveLocalProfile,
  setInProgress,
} from './persistence/localStorageRepository';
import type {
  InProgressState,
  PlayMode,
  ProfilePayload,
  Settings,
  SyncStatus,
} from './persistence/types';
import { LevelSelect } from './ui/LevelSelect';
import { MainMenu } from './ui/MainMenu';
import { PlayScreen } from './ui/PlayScreen';
import { SettingsModal } from './ui/SettingsModal';
import { WelcomeSyncModal } from './ui/WelcomeSyncModal';

const WELCOME_SYNC_DISMISSED_KEY = 'bottles_welcome_sync_dismissed';
const SYNC_ENABLED = import.meta.env.VITE_SYNC_ENABLED === 'true';

type Screen =
  | { name: 'menu' }
  | { name: 'journey' }
  | {
      name: 'play';
      levelId: string;
      mode: PlayMode;
      slotKey?: string;
      slotIndex?: number;
      variationIndex?: number;
      attemptSeq: number;
    };

export function App() {
  const [bundle, setBundle] = useState<LevelIndexBundle | null>(null);
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [profile, setProfile] = useState<ProfilePayload>(() => loadLocalProfile());
  const [screen, setScreen] = useState<Screen>({ name: 'menu' });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('idle');
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [welcomeSyncOpen, setWelcomeSyncOpen] = useState(false);
  const [welcomeSyncBusy, setWelcomeSyncBusy] = useState(false);

  const attemptCounterRef = useRef(0);
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const bundleRef = useRef<LevelIndexBundle | null>(bundle);
  bundleRef.current = bundle;

  const soundEngineRef = useRef<SoundEngine | null>(null);
  if (!soundEngineRef.current) {
    soundEngineRef.current = new SoundEngine({
      sfxEnabled: profile.settings.sfxEnabled,
      sfxVolume: profile.settings.sfxVolume,
      musicEnabled: profile.settings.musicEnabled,
      musicVolume: profile.settings.musicVolume,
    });
  }

  useEffect(() => {
    const engine = soundEngineRef.current;
    return () => {
      engine?.destroy();
    };
  }, []);

  // Keep SoundEngine synced with settings
  useEffect(() => {
    soundEngineRef.current?.updateSettings({
      sfxEnabled: profile.settings.sfxEnabled,
      sfxVolume: profile.settings.sfxVolume,
      musicEnabled: profile.settings.musicEnabled,
      musicVolume: profile.settings.musicVolume,
    });
  }, [
    profile.settings.sfxEnabled,
    profile.settings.sfxVolume,
    profile.settings.musicEnabled,
    profile.settings.musicVolume,
  ]);

  // Persist profile changes to localStorage
  useEffect(() => {
    saveLocalProfile(profile);
  }, [profile]);

  // Load level indices (journey, daily, campaign-original, merged campaign, coverage)
  useEffect(() => {
    loadLevelIndexBundle()
      .then(setBundle)
      .catch((err) => setBundleError(err instanceof Error ? err.message : String(err)));
  }, []);

  // Run slot migration once bundle is ready or when an unmigrated profile loads
  useEffect(() => {
    if (!bundle) {
      return;
    }
    setProfile((prev) => {
      const migrated = migrateProfileToSlots(prev, bundle, bundle.journey);
      if (migrated !== prev) {
        return saveLocalProfile(migrated);
      }
      return prev;
    });
  }, [bundle, profile.schemaVersion]);

  const campaignSlots = useMemo(
    () => (bundle ? getCampaignSlots(bundle) : []),
    [bundle],
  );

  const slotByKey = useMemo(() => {
    const map = new Map<string, CampaignSlot>();
    for (const slot of campaignSlots) {
      map.set(slot.key, slot);
    }
    return map;
  }, [campaignSlots]);

  const slotPosByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < campaignSlots.length; i += 1) {
      map.set(campaignSlots[i]!.key, i);
    }
    return map;
  }, [campaignSlots]);

  const slotByNumber = useMemo(() => {
    const map = new Map<number, CampaignSlot>();
    for (const slot of campaignSlots) {
      map.set(slot.levelIndex, slot);
    }
    return map;
  }, [campaignSlots]);

  const resolveSlotForInProgress = useCallback(
    (ip: InProgressState): CampaignSlot | undefined => {
      if (ip.slotKey) {
        const byKey = slotByKey.get(ip.slotKey);
        if (byKey) return byKey;
      }
      if (ip.slotIndex !== undefined) {
        // Legacy saves keyed slotIndex by original campaign number ("1".."299")
        const byOrigKey = slotByKey.get(String(ip.slotIndex));
        if (byOrigKey && byOrigKey.seeds.includes(ip.levelId)) {
          return byOrigKey;
        }
        const byNum = slotByNumber.get(ip.slotIndex);
        if (byNum && byNum.seeds.includes(ip.levelId)) {
          return byNum;
        }
      }
      return campaignSlots.find((s) => s.seeds.includes(ip.levelId));
    },
    [campaignSlots, slotByKey, slotByNumber],
  );

  const openPlay = useCallback(
    (
      levelId: string,
      mode: PlayMode,
      options?: { slotKey?: string; slotIndex?: number; variationIndex?: number },
    ) => {
      soundEngineRef.current?.unlock();
      attemptCounterRef.current += 1;
      setScreen({
        name: 'play',
        levelId,
        mode,
        slotKey: options?.slotKey,
        slotIndex: options?.slotIndex,
        variationIndex: options?.variationIndex,
        attemptSeq: attemptCounterRef.current,
      });
    },
    [],
  );

  // Register app-level debug harness (`window.__bottles.loadLevel`)
  useEffect(() => {
    if (!bundle) {
      return;
    }
    return registerDebugHarness({
      loadLevel: (id: string) => {
        const cov = bundle.coverage.inScope[id];
        if (!cov) {
          throw new Error(`Level "${id}" is not in Release 1 scope.`);
        }
        openPlay(id, cov.mode === 'daily' ? 'daily' : 'browser');
      },
    });
  }, [bundle, openPlay]);

  const applySyncedProfile = useCallback((payload: ProfilePayload) => {
    const activeBundle = bundleRef.current;
    const synced = activeBundle
      ? migrateProfileToSlots(payload, activeBundle, activeBundle.journey)
      : payload;
    setProfile(saveLocalProfile(synced));
  }, []);

  const performAccountSync = useCallback(
    async (user: AuthUser, targetProfile: ProfilePayload) => {
      setSyncStatus('syncing');
      const result = await syncAccountWithServer(targetProfile, user.displayName);
      setSyncStatus(result.status);
      setSyncMessage(result.error ?? null);
      if (result.status === 'synced') {
        applySyncedProfile(result.payload);
      }
    },
    [applySyncedProfile],
  );

  const performSync = useCallback(
    async (targetProfile: ProfilePayload) => {
      if (authUser) {
        await performAccountSync(authUser, targetProfile);
        return;
      }
      if (!targetProfile.settings.profileName.trim()) {
        setSyncStatus('idle');
        setSyncMessage(null);
        return;
      }
      setSyncStatus('syncing');
      const result = await syncProfileWithServer(targetProfile);
      setSyncStatus(result.status);
      setSyncMessage(result.error ?? null);
      if (result.status === 'synced') {
        applySyncedProfile(result.payload);
      }
    },
    [applySyncedProfile, authUser, performAccountSync],
  );

  const dismissWelcomeSync = useCallback(() => {
    setWelcomeSyncOpen(false);
    try {
      window.localStorage.setItem(WELCOME_SYNC_DISMISSED_KEY, '1');
    } catch {
      // Ignore storage access errors
    }
  }, []);

  const handleRegister = useCallback(
    async (name: string, pin: string) => {
      setWelcomeSyncBusy(true);
      try {
        const user = await registerAccount(name, pin);
        setAuthUser(user);
        const next = {
          ...profileRef.current,
          name: user.displayName,
          settings: { ...profileRef.current.settings, profileName: user.displayName },
        };
        setProfile(saveLocalProfile(next));
        await performAccountSync(user, next);
        dismissWelcomeSync();
      } finally {
        setWelcomeSyncBusy(false);
      }
    },
    [dismissWelcomeSync, performAccountSync],
  );

  const handleLogin = useCallback(
    async (name: string, pin: string) => {
      setWelcomeSyncBusy(true);
      try {
        const user = await loginAccount(name, pin);
        setAuthUser(user);
        const next = {
          ...profileRef.current,
          name: user.displayName,
          settings: { ...profileRef.current.settings, profileName: user.displayName },
        };
        setProfile(saveLocalProfile(next));
        await performAccountSync(user, next);
        dismissWelcomeSync();
      } finally {
        setWelcomeSyncBusy(false);
      }
    },
    [dismissWelcomeSync, performAccountSync],
  );

  const handleChangePin = useCallback(async (currentPin: string, newPin: string) => {
    await changeAccountPin(currentPin, newPin);
  }, []);

  const handleLogout = useCallback(async () => {
    await logoutAccount();
    setAuthUser(null);
    setSyncStatus('idle');
    setSyncMessage(null);
  }, []);

  // Check active session on boot and sync automatically (falling back to LAN profileName if set)
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const me = await fetchAuthMe();
      if (cancelled) return;
      if (me) {
        setAuthUser(me);
        await performAccountSync(me, profileRef.current);
      } else {
        if (profileRef.current.settings.profileName.trim()) {
          await performSync(profileRef.current);
        }
        if (SYNC_ENABLED) {
          try {
            const params = new URLSearchParams(window.location.search);
            const isDebugOrPlay = params.has('debug') || params.has('play');
            const dismissed =
              window.localStorage.getItem(WELCOME_SYNC_DISMISSED_KEY) === '1';
            if (!isDebugOrPlay && !dismissed) {
              setWelcomeSyncOpen(true);
            }
          } catch {
            // Ignore storage access errors
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const continueSlot = useMemo(
    () => getContinueJourneyTarget(campaignSlots, profile),
    [campaignSlots, profile],
  );

  const statsSummary = useMemo(() => {
    const journeyCleared = campaignSlots.filter((slot) =>
      isSlotCompleted(slot, profile),
    ).length;
    return {
      journeyTotal: campaignSlots.length,
      journeyCleared,
    };
  }, [campaignSlots, profile]);

  const handleUpdateSettings = useCallback((patch: Partial<Settings>) => {
    soundEngineRef.current?.unlock();
    setProfile((prev) => ({
      ...prev,
      updatedAt: new Date().toISOString(),
      name:
        patch.profileName !== undefined
          ? patch.profileName.trim()
          : prev.name,
      settings: {
        ...prev.settings,
        ...patch,
      },
    }));
  }, []);

  const handleToggleMute = useCallback(() => {
    soundEngineRef.current?.unlock();
    setProfile((prev) => {
      const currentlyMuted = !prev.settings.sfxEnabled && !prev.settings.musicEnabled;
      return {
        ...prev,
        updatedAt: new Date().toISOString(),
        settings: {
          ...prev.settings,
          sfxEnabled: currentlyMuted,
          musicEnabled: currentlyMuted,
        },
      };
    });
  }, []);

  const handleUpdateInProgress = useCallback((inProgress: InProgressState | null) => {
    setProfile((prev) => setInProgress(prev, inProgress));
  }, []);

  const handleRecordAttempt = useCallback((slotKey: string, kind: 'fail' | 'restart') => {
    setProfile((prev) => recordLevelAttempt(prev, slotKey, kind));
  }, []);

  const handleLevelWon = useCallback(
    (levelId: string, moves: number, elapsedMs?: number) => {
      setProfile((prev) => {
        let next: ProfilePayload;
        if (screen.name === 'play' && screen.mode === 'journey' && screen.slotKey) {
          const slot = slotByKey.get(screen.slotKey);
          if (slot) {
            const pos = slotPosByKey.get(slot.key);
            const nextSlot =
              pos !== undefined ? campaignSlots[pos + 1] : undefined;
            const varIdx =
              screen.variationIndex ??
              (slot.seeds.indexOf(levelId) >= 0
                ? slot.seeds.indexOf(levelId)
                : getSlotVariationIndex(slot, prev));
            next = recordSlotWin(
              prev,
              slot.key,
              varIdx,
              levelId,
              { moves, elapsedMs },
              nextSlot?.key ?? null,
              slot.seeds.length,
            );
          } else {
            next = recordLevelSolved(prev, levelId, moves, elapsedMs);
          }
        } else {
          next = recordLevelSolved(prev, levelId, moves, elapsedMs);
        }

        if (authUser || next.settings.profileName.trim()) {
          void performSync(next);
        }
        return next;
      });
    },
    [authUser, campaignSlots, performSync, screen, slotByKey, slotPosByKey],
  );

  const handleFailOutcome = useCallback(
    (action: 'try-again' | 'give-up') => {
      if (screen.name !== 'play') return;

      if (screen.mode === 'journey' && screen.slotKey) {
        const slot = slotByKey.get(screen.slotKey);
        if (slot) {
          const curProfile = profileRef.current;
          const varIdx =
            screen.variationIndex ??
            (slot.seeds.indexOf(screen.levelId) >= 0
              ? slot.seeds.indexOf(screen.levelId)
              : getSlotVariationIndex(slot, curProfile));
          const safeLen = Math.max(1, slot.seeds.length);
          const nextVarIdx = safeLen > 1 ? (varIdx + 1) % safeLen : 0;
          const nextSeedId = slot.seeds[nextVarIdx] ?? slot.seeds[0] ?? screen.levelId;

          setProfile((prev) => {
            const next = recordSlotFail(prev, slot.key, varIdx, slot.seeds.length);
            if (authUser || next.settings.profileName.trim()) {
              void performSync(next);
            }
            return next;
          });

          if (action === 'try-again') {
            openPlay(nextSeedId, 'journey', {
              slotKey: slot.key,
              slotIndex: slot.levelIndex,
              variationIndex: nextVarIdx,
            });
          } else {
            setScreen({ name: 'journey' });
          }
          return;
        }
      }

      setProfile((prev) => {
        const attempted = recordLevelAttempt(prev, screen.levelId, 'fail');
        return setInProgress(attempted, null);
      });
      if (action === 'try-again') {
        openPlay(screen.levelId, screen.mode);
      } else {
        setScreen({ name: 'journey' });
      }
    },
    [authUser, openPlay, performSync, screen, slotByKey],
  );

  const inProgressLabel = useMemo(() => {
    const ip = profile.inProgress;
    if (!ip || ip.actions.length === 0) {
      return null;
    }
    const slot = resolveSlotForInProgress(ip);
    if (slot) {
      return `Level ${slot.levelIndex}`;
    }
    return ip.levelId;
  }, [profile.inProgress, resolveSlotForInProgress]);

  if (bundleError) {
    return (
      <div className="app-shell" style={{ alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        <div className="card" style={{ maxWidth: 420, textAlign: 'center' }}>
          <h2>Unable to load puzzle catalogue</h2>
          <p style={{ color: 'var(--parchment-muted)' }}>{bundleError}</p>
          <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }

  if (!bundle) {
    return (
      <div className="app-shell" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: 'var(--parchment-muted)' }}>Opening apothecary…</div>
      </div>
    );
  }

  let content: React.ReactNode = null;

  if (screen.name === 'menu') {
    content = (
      <MainMenu
        journeyTotal={statsSummary.journeyTotal}
        journeyCleared={statsSummary.journeyCleared}
        continueSlot={continueSlot}
        inProgressLabel={inProgressLabel}
        profileName={profile.settings.profileName}
        syncStatus={syncStatus}
        onContinue={() => {
          const ip = profile.inProgress;
          if (ip && ip.actions.length > 0) {
            const slot = resolveSlotForInProgress(ip);
            if (slot) {
              const varIdx =
                slot.seeds.indexOf(ip.levelId) >= 0
                  ? slot.seeds.indexOf(ip.levelId)
                  : getSlotVariationIndex(slot, profile);
              openPlay(ip.levelId, 'journey', {
                slotKey: slot.key,
                slotIndex: slot.levelIndex,
                variationIndex: varIdx,
              });
            } else {
              openPlay(ip.levelId, ip.mode);
            }
          } else if (continueSlot) {
            const varIdx = getSlotVariationIndex(continueSlot, profile);
            const seedId = getSlotSeedId(continueSlot, profile);
            if (seedId) {
              openPlay(seedId, 'journey', {
                slotKey: continueSlot.key,
                slotIndex: continueSlot.levelIndex,
                variationIndex: varIdx,
              });
            }
          }
        }}
        onOpenJourney={() => setScreen({ name: 'journey' })}
        onOpenSettings={() => setSettingsOpen(true)}
        onTriggerSync={() => void performSync(profile)}
      />
    );
  } else if (screen.name === 'journey') {
    content = (
      <LevelSelect
        slots={campaignSlots}
        profile={profile}
        continueSlotIndex={continueSlot?.levelIndex ?? null}
        onSelectSlot={(slot, variationIndex, seedId) =>
          openPlay(seedId, 'journey', {
            slotKey: slot.key,
            slotIndex: slot.levelIndex,
            variationIndex,
          })
        }
        onBack={() => setScreen({ name: 'menu' })}
      />
    );
  } else if (screen.name === 'play') {
    const activeSlot =
      screen.mode === 'journey' && screen.slotKey
        ? slotByKey.get(screen.slotKey)
        : undefined;
    const activePos = activeSlot ? slotPosByKey.get(activeSlot.key) : undefined;
    const nextSlot =
      activePos !== undefined ? campaignSlots[activePos + 1] : undefined;

    const levelTitle = activeSlot ? `Level ${activeSlot.levelIndex}` : screen.levelId;

    const badge = activeSlot
      ? activeSlot.isSuperHard
        ? 'superhard'
        : activeSlot.isHard
          ? 'hard'
          : activeSlot.isTutorial
            ? 'tutorial'
            : null
      : null;

    const slotKey = activeSlot ? `slot:${activeSlot.key}` : screen.levelId;
    const hasNextLevel = Boolean(nextSlot);
    const nextLabel = nextSlot ? `Next: Level ${nextSlot.levelIndex}` : undefined;

    content = (
      <PlayScreen
        levelId={screen.levelId}
        mode={screen.mode}
        slotIndex={activeSlot?.levelIndex ?? screen.slotIndex}
        progressSlotKey={activeSlot?.key}
        isTallDaily={activeSlot?.source === 'daily' || screen.mode === 'daily'}
        attemptSeq={screen.attemptSeq}
        levelTitle={levelTitle}
        badge={badge}
        slotKey={slotKey}
        hasNextLevel={hasNextLevel}
        nextLevelLabel={nextLabel}
        settings={profile.settings}
        initialInProgress={profile.inProgress ?? null}
        soundEngine={soundEngineRef.current}
        onUpdateInProgress={handleUpdateInProgress}
        onRecordAttempt={handleRecordAttempt}
        onLevelWon={handleLevelWon}
        onNextLevel={() => {
          if (nextSlot) {
            const curP = profileRef.current;
            const nextVarIdx = getSlotVariationIndex(nextSlot, curP);
            const nextSeedId = getSlotSeedId(nextSlot, curP);
            if (nextSeedId) {
              openPlay(nextSeedId, 'journey', {
                slotKey: nextSlot.key,
                slotIndex: nextSlot.levelIndex,
                variationIndex: nextVarIdx,
              });
            }
          }
        }}
        onReplayAfterWin={() => {
          if (activeSlot) {
            const curP = profileRef.current;
            const rotatedVarIdx = getSlotVariationIndex(activeSlot, curP);
            const rotatedSeedId = getSlotSeedId(activeSlot, curP);
            if (rotatedSeedId) {
              openPlay(rotatedSeedId, 'journey', {
                slotKey: activeSlot.key,
                slotIndex: activeSlot.levelIndex,
                variationIndex: rotatedVarIdx,
              });
            }
          } else {
            openPlay(screen.levelId, screen.mode);
          }
        }}
        onFailTryAgain={() => handleFailOutcome('try-again')}
        onFailGiveUp={() => handleFailOutcome('give-up')}
        onToggleMute={handleToggleMute}
        onOpenSettings={() => setSettingsOpen(true)}
        onBack={() =>
          setScreen(screen.mode === 'journey' ? { name: 'journey' } : { name: 'menu' })
        }
      />
    );
  }

  return (
    <div className="app-shell">
      {content}

      {settingsOpen ? (
        <SettingsModal
          settings={profile.settings}
          authUser={authUser}
          syncStatus={syncStatus}
          syncMessage={syncMessage}
          onUpdateSettings={handleUpdateSettings}
          onSyncNow={() => void performSync(profile)}
          onRegister={handleRegister}
          onLogin={handleLogin}
          onChangePin={handleChangePin}
          onLogout={handleLogout}
          onClose={() => setSettingsOpen(false)}
        />
      ) : null}

      <WelcomeSyncModal
        open={welcomeSyncOpen && !settingsOpen && !authUser}
        busy={welcomeSyncBusy}
        onRegister={handleRegister}
        onLogin={handleLogin}
        onDismiss={dismissWelcomeSync}
      />
    </div>
  );
}
export default App;
