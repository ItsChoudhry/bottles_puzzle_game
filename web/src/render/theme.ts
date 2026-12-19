/**
 * Visual theme & colour palette contract for "Bottles".
 * Sources:
 * - docs/contracts/palette.md (CI -1, 0..11 active; 13, 17..22 fallback)
 * - docs/art/style-guide.md (lighting, glass, liquid, UI chrome)
 */

export interface PaletteEntry {
  ci: number;
  name: string;
  primary: string;   // Display Hex
  highlight: string; // Top meniscus / left sheen
  shadow: string;    // Lower edge / depth
  primaryNum: number;
  highlightNum: number;
  shadowNum: number;
  symbolId: string;
  symbolGlyph: string;
  darkInkSymbol: boolean;
}

export function hexToNumber(hex: string): number {
  return Number.parseInt(hex.replace(/^#/, ''), 16);
}

function entry(
  ci: number,
  name: string,
  primary: string,
  highlight: string,
  shadow: string,
  symbolId: string,
  symbolGlyph: string,
  darkInkSymbol = false,
): PaletteEntry {
  return {
    ci,
    name,
    primary,
    highlight,
    shadow,
    primaryNum: hexToNumber(primary),
    highlightNum: hexToNumber(highlight),
    shadowNum: hexToNumber(shadow),
    symbolId,
    symbolGlyph,
    darkInkSymbol,
  };
}

/** Release 1 in-scope palette (CI -1 and 0..11). */
export const RELEASE_1_PALETTE: Record<number, PaletteEntry> = {
  [-1]: entry(-1, 'Neutral / Any', '#9EA3B0', '#C7CCD6', '#6D7280', 'none', '—', false),
  0: entry(0, 'Cerulean Sky', '#36C4FA', '#71D1F6', '#01A4E2', 'circle', '●', false),
  1: entry(1, 'Cobalt Blue', '#3464EA', '#6C8DEA', '#103FC1', 'triangle', '▲', false),
  2: entry(2, 'Amber Orange', '#EA6E14', '#E98F4F', '#A74C0B', 'square', '■', false),
  3: entry(3, 'Chartreuse', '#8DCE2B', '#A6D75C', '#62911C', 'diamond', '◆', true),
  4: entry(4, 'Forest Pine', '#18885C', '#2EB57B', '#0E5438', 'star', '★', false),
  5: entry(5, 'Moonstone Mist', '#D4DCF2', '#EEF3FF', '#99A8D6', 'cross', '✚', true),
  6: entry(6, 'Plum Wine', '#C62896', '#D553AE', '#891967', 'crescent', '☾', false),
  7: entry(7, 'Chestnut Brown', '#B87846', '#C59773', '#82542F', 'ring', '◎', false),
  8: entry(8, 'Saffron Gold', '#FFE648', '#FFF394', '#CFA008', 'hourglass', '⧗', true),
  9: entry(9, 'Amethyst', '#C475FF', '#D9ABFC', '#A328FF', 'spark', '✦', false),
  10: entry(10, 'Blossom Pink', '#F688D0', '#F7B9E2', '#D44EA8', 'petal', '✿', false),
  11: entry(11, 'Crimson Ruby', '#EE3036', '#EC696D', '#B81117', 'wave', '≋', false),
};

/** Deferred / fallback palette (CI 13, 17..22). */
export const FALLBACK_PALETTE: Record<number, PaletteEntry> = {
  13: entry(13, 'Slate Grey', '#989CA8', '#C6CAD6', '#686C7A', 'bars', '≡', false),
  17: entry(17, 'Emerald Teal', '#16A888', '#25D6AF', '#0B6652', 'hexagon', '⬡', false),
  18: entry(18, 'Ochre Mustard', '#D49F1C', '#E0B54A', '#936D11', 'target', '⌖', false),
  19: entry(19, 'Fuchsia Rose', '#EA449C', '#EB7AB6', '#B5166B', 'quatrefoil', '❖', false),
  20: entry(20, 'Mint Jade', '#1CE0AA', '#53E2BB', '#119F78', 'sun', '☀', true),
  21: entry(21, 'Soft Lavender', '#B478FA', '#CFACF8', '#8B2AFB', 'alembic', '⚗', false),
  22: entry(22, 'Warm Sand', '#C3BD92', '#D4D0B5', '#9E9556', 'arch', '⌂', true),
};

export const PALETTE: Record<number, PaletteEntry> = {
  ...RELEASE_1_PALETTE,
  ...FALLBACK_PALETTE,
};

export function getPaletteEntry(ci: number): PaletteEntry {
  return PALETTE[ci] ?? RELEASE_1_PALETTE[-1];
}

export const THEME = {
  lighting: {
    keyColor: 0xffe8b8,
    rimColor: 0x9ab4ff,
    inkColor: 0x241a29,
    shadowColor: 0x0f0a14,
    shadowAlpha: 0.36,
  },
  glass: {
    bodyFill: 0x161022,
    bodyAlpha: 0.46,
    rimStroke: 0xf6ead6,
    rimAlpha: 0.84,
    rimWidth: 2.5,
    outerInkWidth: 4.0,
    outerInkAlpha: 0.55,
    coolRimStroke: 0x9ab4ff,
    coolRimAlpha: 0.26,
    highlightAlpha: 0.28,       // left 18% vertical specular strip
    selectedGlow: 0xffd584,     // warm brass selection halo
    queuedGlow: 0xffe4a8,       // subtle queued-tap halo
    hintGlow: 0x58b884,         // soft emerald hint pulse
    invalidNudgeTint: 0xd96b78, // soft rose flash on illegal tap
    busyWiggleTint: 0xd6a85e,   // warm brass flash on busy wiggle
    corkColor: 0xc28e5c,
    corkHighlight: 0xe3b685,
    corkInk: 0x241a29,
    extraBadgeFill: 0x2a1f33,
    extraBadgeStroke: 0xd6a85e,
  },
  liquid: {
    innerPaddingRatio: 0.10,    // inset from outer glass wall
    meniscusHeightPx: 4,        // curved ellipse height on top liquid layer
    meniscusHighlightAlpha: 0.35,
    layerDividerAlpha: 0.22,    // subtle dark seam between stacked layers
    hiddenFill: 0x3b314d,       // frosted violet-slate for hidden: true
    hiddenMistAlpha: 0.92,
    hiddenQuestionInk: 0xf7efe2,
    pourStreamWidthRatio: 0.28, // fraction of neck width
    symbolLightInk: 0xfffdf7,
    symbolDarkInk: 0x1b1420,
  },
  ui: {
    parchment: 0xf7efe2,
    brass: 0xd6a85e,
    ink: 0x241a29,
    panelBg: 0x2a1f33,
    emerald: 0x58b884,
    rose: 0xd96b78,
    backdropFallback: 0x181221,
  },
  mechanics: {
    curtainVeilAlpha: 0.92,
    clayFill: 0xb97d57,
    clayHighlight: 0xdeaa82,
    clayShadow: 0x74442c,
    plasterFill: 0xe2d6c3,
    plasterHighlight: 0xfaf4ea,
    plasterShadow: 0xa99c8a,
  },
} as const;
