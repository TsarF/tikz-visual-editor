const BASE_XCOLORS: Record<string, [number, number, number]> = {
  black: [24, 24, 27],
  white: [255, 255, 255],
  gray: [128, 128, 136],
  red: [220, 38, 38],
  blue: [37, 99, 235],
  green: [22, 163, 74],
  orange: [234, 88, 12],
  yellow: [234, 179, 8],
  cyan: [8, 145, 178],
  magenta: [219, 39, 119],
  violet: [124, 58, 237],
  teal: [13, 148, 136],
  brown: [146, 64, 14],
};

/**
 * Resolves idiomatic LaTeX `xcolor` tint expressions such as `blue!10`, `black!65`,
 * or `blue!70!black` into valid CSS `rgb(...)` strings for the interactive SVG canvas.
 */
export function resolveXcolorToCss(
  expr: string | undefined,
  fallback: string
): string {
  if (!expr || !expr.trim()) return fallback;
  const trimmed = expr.trim();
  if (trimmed === 'none') return 'none';
  if (trimmed.startsWith('#') || trimmed.startsWith('rgb')) return trimmed;

  const parts = trimmed.split('!');
  const c1 = BASE_XCOLORS[parts[0].toLowerCase()];
  if (!c1) return fallback;

  if (parts.length === 1) {
    return `rgb(${c1[0]}, ${c1[1]}, ${c1[2]})`;
  }

  const pct = Math.max(0, Math.min(100, Number(parts[1]) || 100)) / 100;
  const c2 =
    parts.length >= 3
      ? (BASE_XCOLORS[parts[2].toLowerCase()] ?? [255, 255, 255])
      : [255, 255, 255];

  const r = Math.round(c1[0] * pct + c2[0] * (1 - pct));
  const g = Math.round(c1[1] * pct + c2[1] * (1 - pct));
  const b = Math.round(c1[2] * pct + c2[2] * (1 - pct));
  return `rgb(${r}, ${g}, ${b})`;
}

export const FILL_SWATCHES: Array<{ token: string; label: string }> = [
  { token: '', label: 'None' },
  { token: 'white', label: 'White' },
  { token: 'gray!12', label: 'Gray 12%' },
  { token: 'blue!10', label: 'Blue 10%' },
  { token: 'green!10', label: 'Green 10%' },
  { token: 'orange!15', label: 'Orange 15%' },
  { token: 'red!10', label: 'Red 10%' },
  { token: 'yellow!18', label: 'Yellow 18%' },
  { token: 'violet!10', label: 'Violet 10%' },
];

export const STROKE_SWATCHES: Array<{ token: string; label: string }> = [
  { token: '', label: 'Default' },
  { token: 'black', label: 'Black' },
  { token: 'black!65', label: 'Dark Gray' },
  { token: 'blue!75!black', label: 'Navy' },
  { token: 'red!75!black', label: 'Crimson' },
  { token: 'green!60!black', label: 'Forest' },
  { token: 'orange!80!black', label: 'Amber' },
];
