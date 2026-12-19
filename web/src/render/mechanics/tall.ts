import { Graphics, Text } from 'pixi.js';
import type { BottleState } from '../../engine/types';
import { THEME } from '../theme';
import type { MechanicBottleContext, MechanicVisualHooks } from './index';

function isTallFlask(bottle: BottleState): boolean {
  return bottle.isLongBottle || (bottle.capacity === 12 && !bottle.isExtra);
}

/**
 * Tall Bottles (`capacity = 12`, Daily mode) visual hooks.
 *
 * Adds subtle warm-brass apothecary graduation highlights at the 4-unit / 8-unit
 * thirds along the outer glass rim and a compact `12` brass shoulder seal at the
 * neck so 12-unit flasks read clearly without obscuring liquid levels or symbols.
 */
export const mechanicHooks: MechanicVisualHooks = {
  id: 'tall',

  handlesTallBottle(bottle: BottleState): boolean {
    return isTallFlask(bottle);
  },

  renderBottleOverlay(ctx: MechanicBottleContext): void {
    const { bottle, dims, overlayLayer } = ctx;
    if (!isTallFlask(bottle)) return;

    const hw = dims.bodyWidth * 0.5;
    const nw = dims.neckWidth * 0.5;
    const neckBaseY = -dims.bodyHeight;
    const bottomY = -dims.innerBottomOffset;
    const g = new Graphics();

    // Subtle warm-brass apothecary collar around neck base
    const collarY = neckBaseY + Math.max(1.5, dims.neckHeight * 0.06);
    g.moveTo(-nw + 1, collarY)
      .lineTo(nw - 1, collarY)
      .stroke({ width: 2.2, color: THEME.ui.brass, alpha: 0.72, cap: 'round' });

    // Warm-brass milestone ticks at 4-unit and 8-unit divisions along outer edges
    // (kept strictly in the glass wall margin so liquid layers remain unobstructed)
    const tickInset = Math.max(3.5, dims.bodyWidth * 0.08);
    for (const slot of [4, 8]) {
      if (slot >= bottle.capacity) continue;
      const y = bottomY - slot * dims.cellHeight;
      g.moveTo(-hw + 1, y)
        .lineTo(-hw + tickInset, y)
        .moveTo(hw - tickInset, y)
        .lineTo(hw - 1, y)
        .stroke({ width: 1.6, color: THEME.ui.brass, alpha: 0.78, cap: 'round' });
    }

    // Compact warm-brass `12` capacity seal on the left neck shoulder
    // (opposite the right-neck Extra `+` badge position)
    const badgeR = Math.max(6, Math.min(9.5, dims.bodyWidth * 0.14));
    const badgeX = -nw - badgeR * 0.38;
    const badgeY = neckBaseY - dims.neckHeight * 0.16;

    g.circle(badgeX, badgeY, badgeR)
      .fill({ color: THEME.ui.panelBg, alpha: 0.94 })
      .stroke({ width: 1.5, color: THEME.ui.brass, alpha: 0.95 });

    overlayLayer.addChild(g);

    const label = new Text({
      text: String(bottle.capacity),
      style: {
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: Math.max(7.5, Math.round(badgeR * 1.15)),
        fontWeight: '700',
        fill: THEME.ui.parchment,
      },
    });
    label.anchor.set(0.5);
    label.x = badgeX;
    label.y = badgeY + 0.3;
    overlayLayer.addChild(label);
  },
};

export default mechanicHooks;
