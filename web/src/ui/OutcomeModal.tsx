export interface OutcomeModalProps {
  kind: 'win' | 'fail';
  levelTitle: string;
  moves: number;
  hasNextLevel: boolean;
  nextLevelLabel?: string;
  onReplay: () => void;
  onNextLevel: () => void;
  onTryAgain: () => void;
  onGiveUp: () => void;
  onBackToMenu: () => void;
}

export function OutcomeModal({
  kind,
  levelTitle,
  moves,
  hasNextLevel,
  nextLevelLabel,
  onReplay,
  onNextLevel,
  onTryAgain,
  onGiveUp,
  onBackToMenu,
}: OutcomeModalProps) {
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="outcome-title"
    >
      <div className="modal-card outcome-card">
        {kind === 'win' ? (
          <>
            <div style={{ textAlign: 'center' }}>
              <div className="outcome-emblem outcome-emblem-win" aria-hidden="true">
                <span className="outcome-crest-ring" />
                <span className="outcome-sparkle s1" />
                <span className="outcome-sparkle s2" />
                <span className="outcome-sparkle s3" />
                <span className="outcome-sparkle s4" />
                <span className="outcome-sparkle s5" />
                <span className="outcome-sparkle s6" />
                <span className="outcome-check">✓</span>
              </div>
              <h2 id="outcome-title" style={{ margin: 0, fontSize: '1.45rem' }}>
                Level complete!
              </h2>
              <p
                style={{
                  margin: '6px 0 0',
                  color: 'var(--parchment-muted)',
                  fontSize: '0.92rem',
                }}
              >
                {levelTitle} · {moves} {moves === 1 ? 'move' : 'moves'}
              </p>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {hasNextLevel ? (
                <button type="button" className="btn btn-primary" onClick={onNextLevel}>
                  {nextLevelLabel ?? 'Next'} →
                </button>
              ) : null}
              <button type="button" className="btn btn-secondary" onClick={onReplay}>
                Replay
              </button>
              <button type="button" className="btn btn-ghost" onClick={onBackToMenu}>
                Back
              </button>
            </div>
          </>
        ) : (
          <>
            <div style={{ textAlign: 'center' }}>
              <div className="outcome-emblem fail" aria-hidden="true">
                <span className="outcome-check">!</span>
              </div>
              <h2 id="outcome-title" style={{ margin: 0, fontSize: '1.35rem' }}>
                Out of moves
              </h2>
              <p
                style={{
                  margin: '6px 0 0',
                  color: 'var(--parchment-muted)',
                  fontSize: '0.9rem',
                }}
              >
                No legal pours or helpers remain for {levelTitle}.
              </p>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <button type="button" className="btn btn-primary" onClick={onTryAgain}>
                Try again
              </button>
              <button type="button" className="btn btn-secondary" onClick={onGiveUp}>
                Give up
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
