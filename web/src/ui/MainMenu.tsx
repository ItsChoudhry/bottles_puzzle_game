import type { CampaignSlot } from '../levels/campaign';
import type { SyncStatus } from '../persistence/types';

export interface MainMenuProps {
  journeyTotal: number;
  journeyCleared: number;
  continueSlot: CampaignSlot | null;
  inProgressLabel: string | null;
  profileName: string;
  syncStatus: SyncStatus;
  onContinue: () => void;
  onOpenJourney: () => void;
  onOpenSettings: () => void;
  onTriggerSync: () => void;
}

function syncBadgeText(profileName: string, status: SyncStatus): string {
  if (!profileName.trim()) {
    return 'Local profile';
  }
  switch (status) {
    case 'syncing':
      return `Syncing (${profileName})...`;
    case 'synced':
      return `Synced · ${profileName}`;
    case 'offline':
      return `Offline · ${profileName}`;
    case 'error':
      return `Sync issue · ${profileName}`;
    default:
      return `Profile: ${profileName}`;
  }
}

export function MainMenu({
  journeyTotal,
  journeyCleared,
  continueSlot,
  inProgressLabel,
  profileName,
  syncStatus,
  onContinue,
  onOpenJourney,
  onOpenSettings,
  onTriggerSync,
}: MainMenuProps) {
  const continueSubtitle = inProgressLabel
    ? `Resume in progress · ${inProgressLabel}`
    : continueSlot
      ? `Level ${continueSlot.levelIndex}${continueSlot.isTutorial ? ' · Tutorial' : ''}${continueSlot.isHard ? ' · Hard' : ''}${continueSlot.isSuperHard ? ' · Super Hard' : ''}`
      : 'All Journey levels cleared!';

  return (
    <div className="screen-scroll">
      <div className="screen-inner">
        <header className="menu-hero">
          <img
            src="/art/title/crest@2x.webp"
            srcSet="/art/title/crest@1x.webp 1x, /art/title/crest@2x.webp 2x"
            alt="Bottles apothecary crest"
            className="menu-crest"
          />
          <h1 className="menu-title">Bottles</h1>
          <p className="menu-subtitle">Cosy Magical Apothecary Potion Sort</p>
          <div className="menu-stats-pill" data-testid="menu-cleared-summary">
            <span
              className="ui-icon"
              aria-hidden="true"
              style={{
                width: 16,
                height: 16,
                maskImage: 'url("/art/ui/trophy.svg")',
                WebkitMaskImage: 'url("/art/ui/trophy.svg")',
              }}
            />
            <span>
              {journeyCleared.toLocaleString()} / {journeyTotal.toLocaleString()} cleared
            </span>
          </div>
        </header>

        <nav className="menu-actions" aria-label="Primary modes">
          <button
            type="button"
            className="menu-action-card primary"
            onClick={onContinue}
            disabled={!continueSlot && !inProgressLabel}
          >
            <div>
              <div className="menu-action-title">
                {inProgressLabel ? 'Resume Potion' : 'Continue Journey'}
              </div>
              <div className="menu-action-desc">{continueSubtitle}</div>
            </div>
            <span aria-hidden="true" style={{ fontSize: '1.3rem', color: 'var(--brass-bright)' }}>
              →
            </span>
          </button>

          <button type="button" className="menu-action-card" onClick={onOpenJourney}>
            <div>
              <div className="menu-action-title">Journey</div>
              <div className="menu-action-desc">
                {journeyCleared.toLocaleString()} / {journeyTotal.toLocaleString()} campaign levels
              </div>
            </div>
            <span aria-hidden="true" style={{ color: 'var(--parchment-muted)' }}>
              ▸
            </span>
          </button>
        </nav>

        <div className="menu-footer-row">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={profileName.trim() ? onTriggerSync : onOpenSettings}
            title="Sync status"
          >
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                backgroundColor:
                  syncStatus === 'synced'
                    ? 'var(--emerald)'
                    : syncStatus === 'offline' || syncStatus === 'error'
                      ? 'var(--rose)'
                      : 'var(--brass)',
              }}
            />
            <span style={{ fontSize: '0.84rem' }}>
              {syncBadgeText(profileName, syncStatus)}
            </span>
          </button>

          <button type="button" className="btn btn-secondary" onClick={onOpenSettings}>
            <span
              className="ui-icon"
              aria-hidden="true"
              style={{
                maskImage: 'url("/art/ui/settings.svg")',
                WebkitMaskImage: 'url("/art/ui/settings.svg")',
              }}
            />
            <span>Settings</span>
          </button>
        </div>
      </div>
    </div>
  );
}
