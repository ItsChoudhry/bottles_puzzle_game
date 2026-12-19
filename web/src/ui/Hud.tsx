export interface HudProps {
  title: string;
  badge?: 'hard' | 'superhard' | 'tutorial' | null;
  moves: number;
  timerSeconds: number | null;
  muted: boolean;
  onBack: () => void;
  onToggleMute: () => void;
  onOpenSettings: () => void;
}

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function Hud({
  title,
  badge,
  moves,
  timerSeconds,
  muted,
  onBack,
  onToggleMute,
  onOpenSettings,
}: HudProps) {
  return (
    <header className="top-bar hud-bar" aria-label="Level HUD">
      <div className="top-bar-left hud-left">
        <button
          type="button"
          className="btn btn-ghost hud-back-btn"
          onClick={onBack}
        >
          ← Back
        </button>
        <div className="hud-title-wrap">
          <h2 className="top-bar-title hud-title" title={title}>
            {title}
          </h2>
          {badge === 'superhard' ? (
            <span className="badge badge-superhard hud-badge">Super Hard</span>
          ) : badge === 'hard' ? (
            <span className="badge badge-hard hud-badge">Hard</span>
          ) : badge === 'tutorial' ? (
            <span className="badge badge-tutorial hud-badge">Tutorial</span>
          ) : null}
        </div>
      </div>

      <div className="top-bar-right hud-right">
        <span className="hud-pill" data-testid="hud-moves">
          Moves: {moves}
        </span>

        {timerSeconds !== null ? (
          <span className="hud-pill hud-pill-timer" data-testid="hud-timer">
            {formatClock(timerSeconds)}
          </span>
        ) : null}

        <button
          type="button"
          className="btn btn-ghost hud-icon-btn"
          onClick={onToggleMute}
          aria-label={muted ? 'Unmute audio' : 'Mute audio'}
          title={muted ? 'Unmute audio' : 'Mute audio'}
        >
          <span
            className="ui-icon"
            aria-hidden="true"
            style={{
              maskImage: `url("/art/ui/${muted ? 'sound-off' : 'sound-on'}.svg")`,
              WebkitMaskImage: `url("/art/ui/${muted ? 'sound-off' : 'sound-on'}.svg")`,
            }}
          />
        </button>

        <button
          type="button"
          className="btn btn-ghost hud-icon-btn"
          onClick={onOpenSettings}
          aria-label="Open settings"
          title="Settings"
        >
          <span
            className="ui-icon"
            aria-hidden="true"
            style={{
              maskImage: 'url("/art/ui/settings.svg")',
              WebkitMaskImage: 'url("/art/ui/settings.svg")',
            }}
          />
        </button>
      </div>
    </header>
  );
}
