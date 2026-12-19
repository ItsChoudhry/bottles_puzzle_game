import { useState } from 'react';
import type { AuthUser } from '../persistence/apiRepository';
import type { Settings, SyncStatus } from '../persistence/types';

export interface SettingsModalProps {
  settings: Settings;
  authUser: AuthUser | null;
  syncStatus: SyncStatus;
  syncMessage: string | null;
  onUpdateSettings: (patch: Partial<Settings>) => void;
  onSyncNow: () => void;
  onRegister?: (name: string, pin: string) => Promise<void>;
  onLogin?: (name: string, pin: string) => Promise<void>;
  onChangePin?: (currentPin: string, newPin: string) => Promise<void>;
  onLogout?: () => Promise<void>;
  onClose: () => void;
}

function formatSyncStatusLabel(status: SyncStatus, signedIn: boolean): string {
  switch (status) {
    case 'synced':
      return 'Synced';
    case 'syncing':
      return 'Syncing…';
    case 'offline':
      return 'Offline';
    case 'error':
      return 'Sync issue';
    default:
      return signedIn ? 'Ready' : 'Local';
  }
}

export function SettingsModal({
  settings,
  authUser,
  syncStatus,
  syncMessage,
  onUpdateSettings,
  onSyncNow,
  onRegister,
  onLogin,
  onChangePin,
  onLogout,
  onClose,
}: SettingsModalProps) {
  const [accountName, setAccountName] = useState(settings.profileName || '');
  const [accountPin, setAccountPin] = useState('');
  const [showChangePin, setShowChangePin] = useState(false);
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const handleAuth = async (mode: 'register' | 'login') => {
    const fn = mode === 'register' ? onRegister : onLogin;
    if (!fn) return;
    setAuthError(null);
    setAuthNotice(null);
    setAuthBusy(true);
    try {
      await fn(accountName, accountPin);
      setAccountPin('');
      setAuthNotice(mode === 'register' ? 'Account created & synced.' : 'Signed in & synced.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleChangePin = async () => {
    if (!onChangePin) return;
    setAuthError(null);
    setAuthNotice(null);
    setAuthBusy(true);
    try {
      await onChangePin(currentPin, newPin);
      setCurrentPin('');
      setNewPin('');
      setShowChangePin(false);
      setAuthNotice('PIN updated.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    if (!onLogout) return;
    setAuthError(null);
    setAuthNotice(null);
    setAuthBusy(true);
    try {
      await onLogout();
      setShowChangePin(false);
      setAuthNotice('Signed out.');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const statusTone =
    syncStatus === 'synced'
      ? 'synced'
      : syncStatus === 'offline' || syncStatus === 'error'
        ? 'warn'
        : 'idle';

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <div className="modal-card settings-modal-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 id="settings-title" style={{ margin: 0, fontSize: '1.3rem' }}>
            Settings
          </h2>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Done
          </button>
        </div>

        <div className="settings-body">
          <div className="setting-row">
            <div>
              <div className="setting-label">Sound Effects</div>
              <div className="setting-sub">Bottle taps, pours, reveals &amp; chimes</div>
            </div>
            <button
              type="button"
              className={`toggle-btn ${settings.sfxEnabled ? 'on' : ''}`}
              onClick={() => onUpdateSettings({ sfxEnabled: !settings.sfxEnabled })}
              aria-pressed={settings.sfxEnabled}
            >
              {settings.sfxEnabled ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="setting-row">
            <label htmlFor="sfx-vol" className="setting-label">
              SFX Volume ({Math.round(settings.sfxVolume * 100)}%)
            </label>
            <input
              id="sfx-vol"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.sfxVolume}
              disabled={!settings.sfxEnabled}
              onChange={(e) => onUpdateSettings({ sfxVolume: Number(e.target.value) })}
              className="settings-slider"
            />
          </div>

          <div className="setting-row">
            <div>
              <div className="setting-label">Calm Music</div>
              <div className="setting-sub">Soft generative apothecary ambience</div>
            </div>
            <button
              type="button"
              className={`toggle-btn ${settings.musicEnabled ? 'on' : ''}`}
              onClick={() => onUpdateSettings({ musicEnabled: !settings.musicEnabled })}
              aria-pressed={settings.musicEnabled}
            >
              {settings.musicEnabled ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="setting-row">
            <label htmlFor="music-vol" className="setting-label">
              Music Volume ({Math.round(settings.musicVolume * 100)}%)
            </label>
            <input
              id="music-vol"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.musicVolume}
              disabled={!settings.musicEnabled}
              onChange={(e) => onUpdateSettings({ musicVolume: Number(e.target.value) })}
              className="settings-slider"
            />
          </div>

          <div className="setting-row">
            <div>
              <div className="setting-label">Tall-Flask Timer</div>
              <div className="setting-sub">Show elapsed clock on tall-flask levels</div>
            </div>
            <button
              type="button"
              className={`toggle-btn ${settings.dailyTimer ? 'on' : ''}`}
              onClick={() => onUpdateSettings({ dailyTimer: !settings.dailyTimer })}
              aria-pressed={settings.dailyTimer}
            >
              {settings.dailyTimer ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="setting-row">
            <div>
              <div className="setting-label">Colour-Blind Symbols</div>
              <div className="setting-sub">Display distinct icons on liquid layers</div>
            </div>
            <button
              type="button"
              className={`toggle-btn ${settings.colorSymbols ? 'on' : ''}`}
              onClick={() => onUpdateSettings({ colorSymbols: !settings.colorSymbols })}
              aria-pressed={settings.colorSymbols}
            >
              {settings.colorSymbols ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="setting-row">
            <div>
              <div className="setting-label">Reduced Motion</div>
              <div className="setting-sub">Shorten pour &amp; sparkle animations</div>
            </div>
            <button
              type="button"
              className={`toggle-btn ${settings.reducedMotion ? 'on' : ''}`}
              onClick={() => onUpdateSettings({ reducedMotion: !settings.reducedMotion })}
              aria-pressed={settings.reducedMotion}
            >
              {settings.reducedMotion ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="setting-row">
            <div>
              <div className="setting-label">Haptics</div>
              <div className="setting-sub">Gentle vibration feedback on touch devices</div>
            </div>
            <button
              type="button"
              className={`toggle-btn ${settings.haptics ? 'on' : ''}`}
              onClick={() => onUpdateSettings({ haptics: !settings.haptics })}
              aria-pressed={settings.haptics}
            >
              {settings.haptics ? 'ON' : 'OFF'}
            </button>
          </div>

          <section className="settings-account-card" aria-label="Save Progress">
            <div className="settings-account-header">
              <div>
                <div className="setting-label">Save Progress</div>
                <div className="setting-sub">
                  {authUser ? (
                    <>
                      Signed in as <strong>{authUser.displayName}</strong>
                    </>
                  ) : (
                    'Sync progress across devices'
                  )}
                </div>
              </div>
              <span className={`sync-status-pill ${statusTone}`}>
                <span className="sync-status-dot" aria-hidden="true" />
                <span>{formatSyncStatusLabel(syncStatus, Boolean(authUser))}</span>
              </span>
            </div>

            {authUser ? (
              <>
                <div className="settings-btn-row">
                  <button
                    type="button"
                    className="btn btn-secondary settings-action-btn"
                    disabled={syncStatus === 'syncing' || authBusy}
                    onClick={onSyncNow}
                  >
                    {syncStatus === 'syncing' ? 'Syncing…' : 'Sync Now'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost settings-action-btn"
                    disabled={authBusy}
                    onClick={() => void handleLogout()}
                  >
                    Sign Out
                  </button>
                </div>

                <div className="settings-pin-section">
                  <button
                    type="button"
                    className="settings-link-btn"
                    onClick={() => setShowChangePin((open) => !open)}
                    aria-expanded={showChangePin}
                  >
                    {showChangePin ? 'Hide Change PIN' : 'Change PIN'}
                  </button>

                  {showChangePin ? (
                    <div className="settings-field-stack">
                      <input
                        type="password"
                        className="input settings-input"
                        value={currentPin}
                        onChange={(e) => setCurrentPin(e.target.value)}
                        placeholder="Current PIN"
                        autoComplete="current-password"
                      />
                      <input
                        type="password"
                        className="input settings-input"
                        value={newPin}
                        onChange={(e) => setNewPin(e.target.value)}
                        placeholder="New PIN (4+ chars)"
                        autoComplete="new-password"
                      />
                      <button
                        type="button"
                        className="btn btn-secondary settings-action-btn"
                        disabled={authBusy || !currentPin || !newPin}
                        onClick={() => void handleChangePin()}
                      >
                        Update PIN
                      </button>
                    </div>
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <div className="settings-field-stack">
                  <input
                    id="account-name"
                    type="text"
                    className="input settings-input"
                    value={accountName}
                    onChange={(e) => setAccountName(e.target.value)}
                    placeholder="Name (2–24 chars)"
                    autoComplete="username"
                  />
                  <input
                    id="account-pin"
                    type="password"
                    className="input settings-input"
                    value={accountPin}
                    onChange={(e) => setAccountPin(e.target.value)}
                    placeholder="PIN (4+ chars)"
                    autoComplete="current-password"
                  />
                </div>
                <div className="settings-btn-row">
                  <button
                    type="button"
                    className="btn btn-primary settings-action-btn"
                    disabled={authBusy || !accountName.trim() || !accountPin.trim()}
                    onClick={() => void handleAuth('login')}
                  >
                    {authBusy ? 'Working…' : 'Sign In'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary settings-action-btn"
                    disabled={authBusy || !accountName.trim() || !accountPin.trim()}
                    onClick={() => void handleAuth('register')}
                  >
                    Create Account
                  </button>
                </div>
              </>
            )}

            {authError ? (
              <div className="setting-sub settings-feedback error">{authError}</div>
            ) : null}
            {authNotice ? (
              <div className="setting-sub settings-feedback ok">{authNotice}</div>
            ) : null}
            {syncMessage ? (
              <div className="setting-sub settings-feedback">{syncMessage}</div>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
