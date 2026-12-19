export interface ControlDockProps {
  canUndo: boolean;
  undoRemaining: number;
  shuffleRemaining: number;
  addBottleRemaining: number;
  shufflePickMode: boolean;
  disabled?: boolean;
  onUndo: () => void;
  onToggleShuffle: () => void;
  onExtraBottle: () => void;
  onRestart: () => void;
}

function DockIcon({ name }: { name: string }) {
  const url = `url("/art/ui/${name}.svg")`;
  return (
    <span
      className="ui-icon"
      aria-hidden="true"
      style={{ width: 20, height: 20, maskImage: url, WebkitMaskImage: url }}
    />
  );
}

export function ControlDock({
  canUndo,
  undoRemaining,
  shuffleRemaining,
  addBottleRemaining,
  shufflePickMode,
  disabled = false,
  onUndo,
  onToggleShuffle,
  onExtraBottle,
  onRestart,
}: ControlDockProps) {
  const undoDisabled = disabled || !canUndo || undoRemaining === 0;
  const shuffleDisabled = disabled || shuffleRemaining === 0;
  const extraDisabled = disabled || addBottleRemaining === 0;

  return (
    <div className="control-dock-wrap">
      <div className="control-dock" role="toolbar" aria-label="Puzzle controls">
        <button
          type="button"
          className="dock-btn"
          disabled={undoDisabled}
          onClick={onUndo}
          title="Undo last pour"
        >
          <span className="dock-badge" data-testid="undo-remaining">
            {undoRemaining}
          </span>
          <DockIcon name="undo" />
          <span>Undo</span>
        </button>

        <button
          type="button"
          className={`dock-btn ${shufflePickMode ? 'active' : ''}`}
          disabled={shuffleDisabled}
          aria-pressed={shufflePickMode}
          onClick={onToggleShuffle}
          title="Shuffle a bottle's bottom colour to the top"
        >
          <span className="dock-badge" data-testid="shuffle-remaining">
            {shuffleRemaining}
          </span>
          <DockIcon name="shuffle" />
          <span>Shuffle</span>
        </button>

        <button
          type="button"
          className="dock-btn"
          disabled={extraDisabled}
          onClick={onExtraBottle}
          title="Add a free empty bottle"
        >
          <span className="dock-badge" data-testid="add-bottle-remaining">
            {addBottleRemaining}
          </span>
          <DockIcon name="extra-bottle" />
          <span>+ Bottle</span>
        </button>

        <button
          type="button"
          className="dock-btn"
          disabled={disabled}
          onClick={onRestart}
          title="Restart this puzzle"
        >
          <DockIcon name="restart" />
          <span>Restart</span>
        </button>
      </div>
    </div>
  );
}
