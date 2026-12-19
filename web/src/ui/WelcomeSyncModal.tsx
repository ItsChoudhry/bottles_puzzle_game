import { useEffect, useState } from 'react';

export interface WelcomeSyncModalProps {
  open: boolean;
  busy: boolean;
  onRegister: (name: string, pin: string) => Promise<void>;
  onLogin: (name: string, pin: string) => Promise<void>;
  onDismiss: () => void;
}

export function WelcomeSyncModal({
  open,
  busy,
  onRegister,
  onLogin,
  onDismiss,
}: WelcomeSyncModalProps) {
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setError(null);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onDismiss();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, busy, onDismiss]);

  if (!open) return null;

  const submit = async (mode: 'register' | 'login') => {
    const trimmedName = name.trim();
    const trimmedPin = pin.trim();
    if (trimmedName.length < 2) {
      setError('Enter a name (at least 2 letters)');
      return;
    }
    if (trimmedPin.length < 4) {
      setError('Enter a PIN (at least 4 digits)');
      return;
    }
    setError(null);
    try {
      if (mode === 'register') {
        await onRegister(trimmedName, trimmedPin);
      } else {
        await onLogin(trimmedName, trimmedPin);
      }
      setPin('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-sync-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onDismiss();
      }}
    >
      <div className="modal-card welcome-sync-card">
        <div className="welcome-sync-emblem" aria-hidden="true">
          <svg
            width="26"
            height="26"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
            <polyline points="17 21 17 13 7 13 7 21" />
            <polyline points="7 3 7 8 15 8" />
          </svg>
        </div>

        <div style={{ textAlign: 'center' }}>
          <h2 id="welcome-sync-title" className="welcome-sync-title">
            Save Your Progress
          </h2>
          <p className="welcome-sync-subtitle">
            Pick a name and PIN so your levels stay safe even if you clear cookies or switch devices.
          </p>
        </div>

        <form
          className="settings-field-stack"
          onSubmit={(e) => {
            e.preventDefault();
            void submit('register');
          }}
        >
          <input
            type="text"
            className="input settings-input"
            placeholder="Your name"
            aria-label="Player name"
            autoComplete="username"
            maxLength={24}
            value={name}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            type="password"
            inputMode="numeric"
            className="input settings-input"
            placeholder="PIN (4+ digits)"
            aria-label="PIN"
            autoComplete="new-password"
            maxLength={32}
            value={pin}
            disabled={busy}
            onChange={(e) => setPin(e.target.value)}
          />

          {error ? (
            <div className="setting-sub settings-feedback error" role="alert">
              {error}
            </div>
          ) : null}

          <div className="settings-btn-row" style={{ marginTop: 4 }}>
            <button
              type="submit"
              className="btn btn-primary settings-action-btn"
              disabled={busy}
            >
              {busy ? 'Please wait…' : 'Create Account'}
            </button>
            <button
              type="button"
              className="btn btn-secondary settings-action-btn"
              disabled={busy}
              onClick={() => void submit('login')}
            >
              Sign In
            </button>
          </div>
        </form>

        <button
          type="button"
          className="welcome-sync-later-btn"
          disabled={busy}
          onClick={onDismiss}
        >
          Maybe later
        </button>
      </div>
    </div>
  );
}
