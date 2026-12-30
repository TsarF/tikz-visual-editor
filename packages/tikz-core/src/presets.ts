import {
  type DiagramNode,
  type NodeKind,
  type NodePortDef,
  type SizeCm,
  TIKZ_TOTAL_PAD_CM,
  estimateLatexLabelSizeCm,
  getNodeFontPt,
  hasNodeTransform,
} from './model.js';

/** For TikZ 60° equilateral isosceles triangle: vertical base / horizontal altitude = 2 / sqrt(3) */
export const TRIANGLE_BASE_TO_ALTITUDE = 2 / Math.sqrt(3);
/** For TikZ 60° equilateral isosceles triangle: horizontal altitude / vertical base = sqrt(3) / 2 */
export const TRIANGLE_ALTITUDE_TO_BASE = Math.sqrt(3) / 2;

export type PaletteCategory =
  | 'rf'
  | 'control'
  | 'icons'
  | 'architecture'
  | 'annotations';

export interface PresetStyleSpec {
  styleName: string;
  /** TikZ style body inside styleName/.style={...} */
  tikzStyleBody: string;
  /** Default minimum geometric dimensions in cm */
  defaultWidthCm: number;
  defaultHeightCm: number;
  defaultLabel: string;
  category: PaletteCategory;
  displayName: string;
  hotkey?: string;
  /** Optional default MIMO ports pre-seeded when dropping this block onto the canvas */
  defaultPorts?: NodePortDef[];
  /** True if the node renders an internal text label that can expand or wrap the box */
  supportsTextSizing?: boolean;
}

export const REQUIRED_TIKZ_LIBRARIES = [
  'arrows.meta',
  'calc',
  'decorations.pathreplacing',
  'fit',
  'positioning',
  'shapes.geometric',
  'shapes.symbols',
] as const;

export function getRequiredPreambleSnippet(): string {
  return [
    '\\usepackage{tikz}',
    `\\usetikzlibrary{${REQUIRED_TIKZ_LIBRARIES.join(', ')}}`,
  ].join('\n');
}

// Proportional calc-based TikZ path pictures so manually rescaled blocks scale cleanly!
const CROSS_SUM_PATH_PICTURE = [
  'path picture={',
  '  \\draw[thin] (path picture bounding box.south west) -- (path picture bounding box.north east);',
  '  \\draw[thin] (path picture bounding box.north west) -- (path picture bounding box.south east);',
  '}',
].join('\n    ');

const RF_MIXER_PATH_PICTURE = [
  'path picture={',
  '  \\draw[thick] (path picture bounding box.south west) -- (path picture bounding box.north east);',
  '  \\draw[thick] (path picture bounding box.north west) -- (path picture bounding box.south east);',
  '}',
].join('\n    ');

const RF_LO_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  coordinate (loW) at ($(\\ln.west)!0.2!(\\ln.east)$)',
  '  coordinate (loC) at (\\ln.center)',
  '  coordinate (loE) at ($(\\ln.west)!0.8!(\\ln.east)$)',
  '  coordinate (loUp) at ($(\\ln.center)!0.55!(\\ln.north)$)',
  '  coordinate (loDn) at ($(\\ln.center)!0.55!(\\ln.south)$)',
  '  (loW) edge[thick, to path={.. controls ($(loW)!0.5!(loC) + (loUp) - (loC)$) and ($(loW)!0.5!(loC) + (loUp) - (loC)$) .. (loC) .. controls ($(loC)!0.5!(loE) + (loDn) - (loC)$) and ($(loC)!0.5!(loE) + (loDn) - (loC)$) .. (loE)}] ()',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

const RF_VCO_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  coordinate (vcoW) at ($(\\ln.west)!0.2!(\\ln.east)$)',
  '  coordinate (vcoC) at (\\ln.center)',
  '  coordinate (vcoE) at ($(\\ln.west)!0.8!(\\ln.east)$)',
  '  coordinate (vcoUp) at ($(\\ln.center)!0.55!(\\ln.north)$)',
  '  coordinate (vcoDn) at ($(\\ln.center)!0.55!(\\ln.south)$)',
  '  coordinate (vcoEx) at ($(\\ln.east) - (vcoC)$)',
  '  coordinate (vcoEy) at ($(\\ln.north) - (vcoC)$)',
  '  (vcoW) edge[thick, to path={.. controls ($(vcoW)!0.5!(vcoC) + (vcoUp) - (vcoC)$) and ($(vcoW)!0.5!(vcoC) + (vcoUp) - (vcoC)$) .. (vcoC) .. controls ($(vcoC)!0.5!(vcoE) + (vcoDn) - (vcoC)$) and ($(vcoC)!0.5!(vcoE) + (vcoDn) - (vcoC)$) .. (vcoE)}] ()',
  '  ($(vcoC) - 0.72*(vcoEx) - 0.72*(vcoEy)$) edge[->, semithick] ($(vcoC) + 0.72*(vcoEx) + 0.72*(vcoEy)$)',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

const RF_VGA_PATH_PICTURE = [
  'append after command={',
  '  ($(\\tikzlastnode.south west)!0.15!(\\tikzlastnode.center)$) edge[->, semithick] ($(\\tikzlastnode.north east)!0.08!(\\tikzlastnode.center)$)',
  '}',
].join('\n    ');

const RF_CHIRP_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  coordinate (cL) at ($(\\ln.south west)!0.14!(\\ln.south east)$)',
  '  coordinate (cR) at ($(\\ln.south west)!0.86!(\\ln.south east)$)',
  '  coordinate (cTL) at ($(\\ln.north west)!0.14!(\\ln.north east)$)',
  '  coordinate (cTR) at ($(\\ln.north west)!0.86!(\\ln.north east)$)',
  '  coordinate (cSW) at ($(cL)!0.16!(cTL)$)',
  '  coordinate (cSE) at ($(cR)!0.16!(cTR)$)',
  '  coordinate (cNW) at ($(cL)!0.86!(cTL)$)',
  '  coordinate (cNE) at ($(cR)!0.86!(cTR)$)',
  '  coordinate (cMB) at ($(cSW)!0.5!(cSE)$)',
  '  coordinate (cMT) at ($(cNW)!0.5!(cNE)$)',
  '  (cSW) edge[thin, gray!65] (cSE)',
  '  (cSW) edge[thin, gray!65] (cNW)',
  '  (cSW) edge[thick, to path={-- (cMT) -- (cMB) -- (cNE)}] ()',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

function buildThreeWaveFilterPathPicture(
  strikeTop: boolean,
  strikeMid: boolean,
  strikeBot: boolean
): string {
  const waveRow = (name: string, yFrac: number, strike: boolean) => {
    const lines = [
      `  coordinate (${name}EdgeL) at ($(\\ln.south west)!${yFrac}!(\\ln.north west)$)`,
      `  coordinate (${name}EdgeR) at ($(\\ln.south east)!${yFrac}!(\\ln.north east)$)`,
      `  coordinate (${name}L) at ($(${name}EdgeL)!0.12!(${name}EdgeR)$)`,
      `  coordinate (${name}R) at ($(${name}EdgeL)!0.88!(${name}EdgeR)$)`,
      `  coordinate (${name}M) at ($(${name}L)!0.5!(${name}R)$)`,
      `  coordinate (${name}Up) at ($(\\ln.center)!0.16!(\\ln.north) - (\\ln.center)$)`,
      `  (${name}L) edge[thick, to path={.. controls ($(${name}L)!0.5!(${name}M) + (${name}Up)$) .. (${name}M) .. controls ($(${name}M)!0.5!(${name}R) - (${name}Up)$) .. (${name}R)}] ()`,
    ];
    if (strike) {
      lines.push(
        `  coordinate (${name}SX) at ($(\\ln.center)!0.10!(\\ln.east) - (\\ln.center)$)`,
        `  coordinate (${name}SY) at ($(\\ln.center)!0.10!(\\ln.north) - (\\ln.center)$)`,
        `  ($(${name}M) - (${name}SX) - (${name}SY)$) edge[semithick] ($(${name}M) + (${name}SX) + (${name}SY)$)`
      );
    }
    return lines.join('\n  ');
  };
  return [
    'append after command={',
    '  \\pgfextra{\\let\\ln\\tikzlastnode}',
    waveRow('wT', 0.76, strikeTop),
    waveRow('wM', 0.5, strikeMid),
    waveRow('wB', 0.24, strikeBot),
    '  \\pgfextra{\\let\\tikzlastnode\\ln}',
    '}',
  ].join('\n    ');
}

const RF_ANTENNA_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  coordinate (aW) at (\\ln.west)',
  '  coordinate (aBase) at ($(\\ln.west)!0.42!(\\ln.east)$)',
  '  coordinate (aNeck) at ($(aBase)!0.44!($(\\ln.north west)!0.42!(\\ln.north east)$)$)',
  '  coordinate (aTopC) at ($(\\ln.north west)!0.42!(\\ln.north east)$)',
  '  coordinate (aTopL) at ($(\\ln.north west)!0.10!(\\ln.north east)$)',
  '  coordinate (aTopR) at ($(\\ln.north west)!0.74!(\\ln.north east)$)',
  '  (aW) edge[thick, to path={-- (aBase) -- (aTopC)}] ()',
  '  ($(aTopL)!0.06!(aNeck)$) edge[thick, to path={-- ($(aTopR)!0.06!(aNeck)$) -- (aNeck) -- cycle}] ()',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

const RF_CIRCULATOR_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  coordinate (ciC) at (\\ln.center)',
  '  coordinate (ciEx) at ($(\\ln.east) - (ciC)$)',
  '  coordinate (ciEy) at ($(\\ln.north) - (ciC)$)',
  '  coordinate (ciP0) at ($(ciC) - 0.48*(ciEx) - 0.22*(ciEy)$)',
  '  coordinate (ciP1) at ($(ciC) - 0.54*(ciEx) + 0.44*(ciEy)$)',
  '  coordinate (ciP2) at ($(ciC) - 0.14*(ciEx) + 0.62*(ciEy)$)',
  '  coordinate (ciP3) at ($(ciC) + 0.0*(ciEx) + 0.56*(ciEy)$)',
  '  coordinate (ciP4) at ($(ciC) + 0.14*(ciEx) + 0.62*(ciEy)$)',
  '  coordinate (ciP5) at ($(ciC) + 0.54*(ciEx) + 0.44*(ciEy)$)',
  '  coordinate (ciP6) at ($(ciC) + 0.48*(ciEx) - 0.22*(ciEy)$)',
  '  (ciP0) edge[->, thick, to path={.. controls (ciP1) and (ciP2) .. (ciP3) .. controls (ciP4) and (ciP5) .. (ciP6)}] ()',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

const RF_COUPLER_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  coordinate (cpTL) at ($(\\ln.west)!0.5!(\\ln.north west)$)',
  '  coordinate (cpTR) at ($(\\ln.east)!0.5!(\\ln.north east)$)',
  '  coordinate (cpBL) at ($(\\ln.west)!0.5!(\\ln.south west)$)',
  '  coordinate (cpBR) at ($(\\ln.east)!0.5!(\\ln.south east)$)',
  '  coordinate (cpM1) at ($(cpTL)!0.32!(cpTR)$)',
  '  coordinate (cpM2) at ($(cpBL)!0.68!(cpBR)$)',
  '  coordinate (cpM3) at ($(cpBL)!0.32!(cpBR)$)',
  '  coordinate (cpM4) at ($(cpTL)!0.68!(cpTR)$)',
  '  (cpTL) edge[thick] (cpTR)',
  '  (cpBL) edge[thick] (cpBR)',
  '  ($(cpM1)!0.12!(cpM2)$) edge[<->, thin, gray!80] ($(cpM2)!0.12!(cpM1)$)',
  '  ($(cpM3)!0.12!(cpM4)$) edge[<->, thin, gray!80] ($(cpM4)!0.12!(cpM3)$)',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

const RF_SPLITTER_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  coordinate (spIn) at (\\ln.west)',
  '  coordinate (spMid) at ($(\\ln.west)!0.42!(\\ln.east)$)',
  '  coordinate (spT) at ($(\\ln.east)!0.5!(\\ln.north east)$)',
  '  coordinate (spB) at ($(\\ln.east)!0.5!(\\ln.south east)$)',
  '  (spIn) edge[thick] (spMid)',
  '  (spMid) edge[thick] (spT)',
  '  (spMid) edge[thick] (spB)',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

const RF_FIXED_ATTEN_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  coordinate (atL) at ($(\\ln.west)!0.10!(\\ln.east)$)',
  '  coordinate (atR) at ($(\\ln.west)!0.90!(\\ln.east)$)',
  '  coordinate (atUp) at ($(\\ln.center)!0.36!(\\ln.north) - (\\ln.center)$)',
  '  (atL) edge[thick, to path={-- ($(atL)!0.18!(atR)$) -- ($(atL)!0.28!(atR) + (atUp)$) -- ($(atL)!0.42!(atR) - (atUp)$) -- ($(atL)!0.58!(atR) + (atUp)$) -- ($(atL)!0.72!(atR) - (atUp)$) -- ($(atL)!0.82!(atR)$) -- (atR)}] ()',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

const RF_ATTEN_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  coordinate (atL) at ($(\\ln.west)!0.10!(\\ln.east)$)',
  '  coordinate (atR) at ($(\\ln.west)!0.90!(\\ln.east)$)',
  '  coordinate (atUp) at ($(\\ln.center)!0.36!(\\ln.north) - (\\ln.center)$)',
  '  (atL) edge[thick, to path={-- ($(atL)!0.18!(atR)$) -- ($(atL)!0.28!(atR) + (atUp)$) -- ($(atL)!0.42!(atR) - (atUp)$) -- ($(atL)!0.58!(atR) + (atUp)$) -- ($(atL)!0.72!(atR) - (atUp)$) -- ($(atL)!0.82!(atR)$) -- (atR)}] ()',
  '  ($(\\ln.south west)!0.18!(\\ln.north east)$) edge[->, semithick] ($(\\ln.south west)!0.82!(\\ln.north east)$)',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

const RF_SPDT_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  coordinate (swIn) at (\\ln.west)',
  '  coordinate (swPole) at ($(\\ln.west)!0.32!(\\ln.east)$)',
  '  coordinate (swTE) at ($(\\ln.east)!0.5!(\\ln.north east)$)',
  '  coordinate (swBE) at ($(\\ln.east)!0.5!(\\ln.south east)$)',
  '  coordinate (swTW) at ($(\\ln.west)!0.5!(\\ln.north west)$)',
  '  coordinate (swBW) at ($(\\ln.west)!0.5!(\\ln.south west)$)',
  '  coordinate (swT1) at ($(swTW)!0.72!(swTE)$)',
  '  coordinate (swT2) at ($(swBW)!0.72!(swBE)$)',
  '  (swIn) edge[thick, to path={-- (swPole) -- (swT1)}] ()',
  '  (swT1) edge[thick] (swTE)',
  '  (swT2) edge[thick] (swBE)',
  '  node[circle, fill=black, inner sep=0pt, minimum size=2.8pt] at (swPole) {}',
  '  node[circle, fill=black, inner sep=0pt, minimum size=2.8pt] at (swT1) {}',
  '  node[circle, fill=black, inner sep=0pt, minimum size=2.8pt] at (swT2) {}',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

const SATURATION_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  coordinate (saBL) at ($(\\ln.south west)!0.16!(\\ln.north east)$)',
  '  coordinate (saTR) at ($(\\ln.north east)!0.16!(\\ln.south west)$)',
  '  coordinate (saK1) at ($(\\ln.south west)!0.38!(\\ln.south east)$)',
  '  coordinate (saK2) at ($(\\ln.north west)!0.62!(\\ln.north east)$)',
  '  ($(\\ln.west)!0.1!(\\ln.east)$) edge[thin, gray!65] ($(\\ln.west)!0.9!(\\ln.east)$)',
  '  ($(\\ln.north)!0.1!(\\ln.south)$) edge[thin, gray!65] ($(\\ln.north)!0.9!(\\ln.south)$)',
  '  (saBL) edge[thick, to path={-- ($(saK1)!0.16!(saK2)$) -- ($(saK2)!0.16!(saK1)$) -- (saTR)}] ()',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

const DEADZONE_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  ($(\\ln.west)!0.1!(\\ln.east)$) edge[thin, gray!65] ($(\\ln.west)!0.9!(\\ln.east)$)',
  '  ($(\\ln.north)!0.1!(\\ln.south)$) edge[thin, gray!65] ($(\\ln.north)!0.9!(\\ln.south)$)',
  '  ($(\\ln.south west)!0.14!(\\ln.north east)$) edge[thick, to path={-- ($(\\ln.west)!0.38!(\\ln.east)$) -- ($(\\ln.west)!0.62!(\\ln.east)$) -- ($(\\ln.north east)!0.14!(\\ln.south west)$)}] ()',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

const SWITCH_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  coordinate (sL) at ($(\\ln.west)!0.1!(\\ln.east)$)',
  '  coordinate (sR) at ($(\\ln.west)!0.9!(\\ln.east)$)',
  '  coordinate (sP1) at ($(\\ln.west)!0.35!(\\ln.east)$)',
  '  coordinate (sP2) at ($(\\ln.west)!0.65!(\\ln.east)$)',
  '  coordinate (sArm) at ($(\\ln.north west)!0.65!(\\ln.north east)$)',
  '  (sL) edge[thick, to path={-- (sP1) -- ($(sP2)!0.42!(sArm)$)}] ()',
  '  (sP2) edge[thick] (sR)',
  '  node[circle, fill=black, inner sep=0pt, minimum size=2.6pt] at (sP1) {}',
  '  node[circle, fill=black, inner sep=0pt, minimum size=2.6pt] at (sP2) {}',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

const STEP_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  coordinate (stBL) at ($(\\ln.south west)!0.12!(\\ln.north east)$)',
  '  coordinate (stBR) at ($(\\ln.south east)!0.12!(\\ln.north west)$)',
  '  coordinate (stTL) at ($(\\ln.north west)!0.16!(\\ln.south east)$)',
  '  coordinate (stTR) at ($(\\ln.north east)!0.16!(\\ln.south west)$)',
  '  (stBL) edge[thin, gray!65] (stBR)',
  '  (stBL) edge[thick, to path={-- ($(stBL)!0.5!(stBR)$) -- ($(stTL)!0.5!(stTR)$) -- (stTR)}] ()',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

const SINE_PATH_PICTURE = [
  'append after command={',
  '  \\pgfextra{\\let\\ln\\tikzlastnode}',
  '  coordinate (snL) at ($(\\ln.west)!0.14!(\\ln.east)$)',
  '  coordinate (snR) at ($(\\ln.west)!0.86!(\\ln.east)$)',
  '  coordinate (snC) at (\\ln.center)',
  '  coordinate (snUp) at ($(\\ln.center)!0.72!(\\ln.north) - (\\ln.center)$)',
  '  ($(\\ln.west)!0.1!(\\ln.east)$) edge[thin, gray!65] ($(\\ln.west)!0.9!(\\ln.east)$)',
  '  (snL) edge[thick, to path={.. controls ($(snL)!0.5!(snC) + (snUp)$) and ($(snL)!0.5!(snC) + (snUp)$) .. (snC) .. controls ($(snC)!0.5!(snR) - (snUp)$) and ($(snC)!0.5!(snR) - (snUp)$) .. (snR)}] ()',
  '  \\pgfextra{\\let\\tikzlastnode\\ln}',
  '}',
].join('\n    ');

export const NODE_PRESETS: Record<NodeKind, PresetStyleSpec> = {
  // === RF, Microwave, 5G & FMCW Radar ===
  rf_amp: {
    styleName: 'rfamp',
    tikzStyleBody:
      'draw, isosceles triangle, isosceles triangle apex angle=60, shape border rotate=0, thick, minimum height=1.0cm, minimum width=1.05cm, inner sep=1.5pt, align=center',
    defaultWidthCm: 1.0,
    defaultHeightCm: 1.1547,
    defaultLabel: 'LNA',
    category: 'rf',
    displayName: 'RF Amp (LNA / PA)',
    hotkey: 'A',
    supportsTextSizing: true,
  },
  vga: {
    styleName: 'rfvga',
    tikzStyleBody: `draw, isosceles triangle, isosceles triangle apex angle=60, shape border rotate=0, thick, minimum height=1.0cm, minimum width=1.05cm, inner sep=1.5pt, align=center, ${RF_VGA_PATH_PICTURE}`,
    defaultWidthCm: 1.0,
    defaultHeightCm: 1.1547,
    defaultLabel: '',
    category: 'rf',
    displayName: 'Variable Gain Amp (VGA)',
  },
  mixer: {
    styleName: 'rfmixer',
    tikzStyleBody: `draw, circle, thick, minimum size=0.8cm, inner sep=0pt, ${RF_MIXER_PATH_PICTURE}`,
    defaultWidthCm: 0.8,
    defaultHeightCm: 0.8,
    defaultLabel: '',
    category: 'rf',
    displayName: 'RF Mixer',
    hotkey: 'M',
  },
  lo: {
    styleName: 'rflo',
    tikzStyleBody: `draw, circle, thick, minimum size=0.85cm, inner sep=0pt, ${RF_LO_PATH_PICTURE}`,
    defaultWidthCm: 0.85,
    defaultHeightCm: 0.85,
    defaultLabel: '',
    category: 'rf',
    displayName: 'Sine Source',
  },
  vco: {
    styleName: 'rfvco',
    tikzStyleBody: `draw, circle, thick, minimum size=0.85cm, inner sep=0pt, ${RF_VCO_PATH_PICTURE}`,
    defaultWidthCm: 0.85,
    defaultHeightCm: 0.85,
    defaultLabel: '',
    category: 'rf',
    displayName: 'VCO',
  },
  pll_vco: {
    styleName: 'rfpllvco',
    tikzStyleBody:
      'draw, rectangle, thick, minimum height=1.0cm, minimum width=1.45cm, align=center',
    defaultWidthCm: 1.45,
    defaultHeightCm: 1.0,
    defaultLabel: 'PLL/VCO',
    category: 'rf',
    displayName: 'PLL / VCO',
    supportsTextSizing: true,
  },
  chirp: {
    styleName: 'rfchirp',
    tikzStyleBody: `draw, rectangle, thick, minimum height=1.0cm, minimum width=1.25cm, ${RF_CHIRP_PATH_PICTURE}`,
    defaultWidthCm: 1.25,
    defaultHeightCm: 1.0,
    defaultLabel: '',
    category: 'rf',
    displayName: 'FMCW Chirp / PLL',
  },
  lpf: {
    styleName: 'rflpf',
    tikzStyleBody: `draw, rectangle, thick, minimum height=1.0cm, minimum width=1.2cm, ${buildThreeWaveFilterPathPicture(true, true, false)}`,
    defaultWidthCm: 1.2,
    defaultHeightCm: 1.0,
    defaultLabel: '',
    category: 'rf',
    displayName: 'Low-Pass Filter (LPF)',
    hotkey: 'F',
  },
  bpf: {
    styleName: 'rfbpf',
    tikzStyleBody: `draw, rectangle, thick, minimum height=1.0cm, minimum width=1.2cm, ${buildThreeWaveFilterPathPicture(true, false, true)}`,
    defaultWidthCm: 1.2,
    defaultHeightCm: 1.0,
    defaultLabel: '',
    category: 'rf',
    displayName: 'Band-Pass Filter (BPF)',
  },
  hpf: {
    styleName: 'rfhpf',
    tikzStyleBody: `draw, rectangle, thick, minimum height=1.0cm, minimum width=1.2cm, ${buildThreeWaveFilterPathPicture(false, true, true)}`,
    defaultWidthCm: 1.2,
    defaultHeightCm: 1.0,
    defaultLabel: '',
    category: 'rf',
    displayName: 'High-Pass Filter (HPF)',
  },
  antenna: {
    styleName: 'rfantenna',
    tikzStyleBody: `rectangle, minimum height=1.15cm, minimum width=0.95cm, inner sep=0pt, ${RF_ANTENNA_PATH_PICTURE}`,
    defaultWidthCm: 0.95,
    defaultHeightCm: 1.15,
    defaultLabel: '',
    category: 'rf',
    displayName: 'TX / RX Antenna',
  },
  circulator: {
    styleName: 'rfcirculator',
    tikzStyleBody: `draw, circle, thick, minimum size=0.9cm, inner sep=0pt, ${RF_CIRCULATOR_PATH_PICTURE}`,
    defaultWidthCm: 0.9,
    defaultHeightCm: 0.9,
    defaultLabel: '',
    category: 'rf',
    displayName: '3-Port Circulator',
  },
  coupler: {
    styleName: 'rfcoupler',
    tikzStyleBody: `draw, rectangle, thick, minimum height=1.0cm, minimum width=1.4cm, ${RF_COUPLER_PATH_PICTURE}`,
    defaultWidthCm: 1.4,
    defaultHeightCm: 1.0,
    defaultLabel: '',
    category: 'rf',
    displayName: 'Directional Coupler',
    defaultPorts: [
      { id: 'in', side: 'west', offsetCm: 0.25 },
      { id: 'iso', side: 'west', offsetCm: -0.25 },
      { id: 'thru', side: 'east', offsetCm: 0.25 },
      { id: 'cpl', side: 'east', offsetCm: -0.25 },
    ],
  },
  splitter: {
    styleName: 'rfsplitter',
    tikzStyleBody: `draw, rectangle, thick, minimum height=1.0cm, minimum width=1.2cm, ${RF_SPLITTER_PATH_PICTURE}`,
    defaultWidthCm: 1.2,
    defaultHeightCm: 1.0,
    defaultLabel: '',
    category: 'rf',
    displayName: 'Power Splitter (1:2)',
    defaultPorts: [
      { id: 'out1', side: 'east', offsetCm: 0.25 },
      { id: 'out2', side: 'east', offsetCm: -0.25 },
    ],
  },
  fixed_attenuator: {
    styleName: 'rffixedatten',
    tikzStyleBody: `draw, rectangle, thick, minimum height=0.95cm, minimum width=1.15cm, ${RF_FIXED_ATTEN_PATH_PICTURE}`,
    defaultWidthCm: 1.15,
    defaultHeightCm: 0.95,
    defaultLabel: '',
    category: 'rf',
    displayName: 'Attenuator (Fixed)',
  },
  attenuator: {
    styleName: 'rfatten',
    tikzStyleBody: `draw, rectangle, thick, minimum height=0.95cm, minimum width=1.15cm, ${RF_ATTEN_PATH_PICTURE}`,
    defaultWidthCm: 1.15,
    defaultHeightCm: 0.95,
    defaultLabel: '',
    category: 'rf',
    displayName: 'Variable Attenuator',
  },
  rf_switch: {
    styleName: 'rfspdt',
    tikzStyleBody: `draw, rectangle, thick, minimum height=1.0cm, minimum width=1.2cm, ${RF_SPDT_PATH_PICTURE}`,
    defaultWidthCm: 1.2,
    defaultHeightCm: 1.0,
    defaultLabel: '',
    category: 'rf',
    displayName: 'SPDT T/R Switch',
    defaultPorts: [
      { id: 't1', side: 'east', offsetCm: 0.25 },
      { id: 't2', side: 'east', offsetCm: -0.25 },
    ],
  },
  phase_shifter: {
    styleName: 'phaseshift',
    tikzStyleBody:
      'draw, rectangle, thick, minimum height=0.95cm, minimum width=1.15cm, align=center',
    defaultWidthCm: 1.15,
    defaultHeightCm: 0.95,
    defaultLabel: '$\\Delta\\phi$',
    category: 'rf',
    displayName: 'Phase Shifter / 90°',
    supportsTextSizing: true,
  },
  freq_mult: {
    styleName: 'freqmult',
    tikzStyleBody:
      'draw, rectangle, thick, minimum height=0.9cm, minimum width=1.05cm, align=center',
    defaultWidthCm: 1.05,
    defaultHeightCm: 0.9,
    defaultLabel: '$\\times N$',
    category: 'rf',
    displayName: 'Freq Multiplier (×N)',
    supportsTextSizing: true,
  },
  adc: {
    styleName: 'rfadc',
    tikzStyleBody:
      'draw, signal, signal to=west, signal pointer angle=120, thick, minimum height=0.95cm, minimum width=1.4cm, align=center',
    defaultWidthCm: 1.4,
    defaultHeightCm: 0.95,
    defaultLabel: 'ADC',
    category: 'rf',
    displayName: 'ADC Converter',
    supportsTextSizing: true,
  },
  dac: {
    styleName: 'rfdac',
    tikzStyleBody:
      'draw, signal, signal to=east, signal pointer angle=120, thick, minimum height=0.95cm, minimum width=1.4cm, align=center',
    defaultWidthCm: 1.4,
    defaultHeightCm: 0.95,
    defaultLabel: 'DAC',
    category: 'rf',
    displayName: 'DAC Converter',
    supportsTextSizing: true,
  },

  // === Control & Signal ===
  block: {
    styleName: 'block',
    tikzStyleBody:
      'draw, rectangle, thick, minimum height=1.0cm, minimum width=1.5cm, align=center',
    defaultWidthCm: 1.5,
    defaultHeightCm: 1.0,
    defaultLabel: '$G(s)$',
    category: 'control',
    displayName: 'Transfer Block',
    hotkey: 'B',
    supportsTextSizing: true,
  },
  integrator: {
    styleName: 'block',
    tikzStyleBody:
      'draw, rectangle, thick, minimum height=1.0cm, minimum width=1.2cm, align=center',
    defaultWidthCm: 1.2,
    defaultHeightCm: 1.0,
    defaultLabel: '$\\frac{1}{s}$',
    category: 'control',
    displayName: 'Integrator (1/s)',
    supportsTextSizing: true,
  },
  delay: {
    styleName: 'block',
    tikzStyleBody:
      'draw, rectangle, thick, minimum height=1.0cm, minimum width=1.2cm, align=center',
    defaultWidthCm: 1.2,
    defaultHeightCm: 1.0,
    defaultLabel: '$z^{-1}$',
    category: 'control',
    displayName: 'Unit Delay (z^-1)',
    supportsTextSizing: true,
  },
  gain: {
    styleName: 'gain',
    tikzStyleBody:
      'draw, isosceles triangle, isosceles triangle apex angle=60, shape border rotate=0, thick, minimum height=0.9cm, minimum width=0.9cm, inner sep=1pt, align=center',
    defaultWidthCm: 0.9,
    defaultHeightCm: 1.0392,
    defaultLabel: '$K$',
    category: 'control',
    displayName: 'Gain Triangle',
    hotkey: 'G',
    supportsTextSizing: true,
  },
  sum: {
    styleName: 'sum',
    tikzStyleBody: 'draw, circle, thick, minimum size=0.65cm, inner sep=0pt',
    defaultWidthCm: 0.65,
    defaultHeightCm: 0.65,
    defaultLabel: '',
    category: 'control',
    displayName: 'Summing Junction',
    hotkey: 'S',
  },
  product: {
    styleName: 'sum',
    tikzStyleBody: 'draw, circle, thick, minimum size=0.65cm, inner sep=0pt',
    defaultWidthCm: 0.65,
    defaultHeightCm: 0.65,
    defaultLabel: '$\\times$',
    category: 'control',
    displayName: 'Product / Multiplier',
  },
  mux: {
    styleName: 'mux',
    tikzStyleBody:
      'draw, fill=black!85, rectangle, minimum width=0.16cm, minimum height=1.4cm, inner sep=0pt',
    defaultWidthCm: 0.2,
    defaultHeightCm: 1.5,
    defaultLabel: '',
    category: 'control',
    displayName: 'Mux Bar',
  },
  demux: {
    styleName: 'mux',
    tikzStyleBody:
      'draw, fill=black!85, rectangle, minimum width=0.16cm, minimum height=1.4cm, inner sep=0pt',
    defaultWidthCm: 0.2,
    defaultHeightCm: 1.5,
    defaultLabel: '',
    category: 'control',
    displayName: 'Demux Bar',
  },
  io: {
    styleName: '',
    tikzStyleBody: '',
    defaultWidthCm: 0.8,
    defaultHeightCm: 0.5,
    defaultLabel: '$u(t)$',
    category: 'control',
    displayName: 'I/O Signal Terminal',
    hotkey: 'I',
    supportsTextSizing: true,
  },
  tap: {
    styleName: 'branch',
    tikzStyleBody: 'fill, circle, inner sep=0pt, minimum size=3.8pt',
    defaultWidthCm: 0.16,
    defaultHeightCm: 0.16,
    defaultLabel: '',
    category: 'control',
    displayName: 'Wire Tap / Branch',
    hotkey: 'T',
  },

  // === Nonlinear & Sources ===
  saturation: {
    styleName: 'saturation',
    tikzStyleBody: `draw, rectangle, thick, minimum height=1.0cm, minimum width=1.1cm, ${SATURATION_PATH_PICTURE}`,
    defaultWidthCm: 1.1,
    defaultHeightCm: 1.0,
    defaultLabel: '',
    category: 'icons',
    displayName: 'Saturation Limiter',
  },
  deadzone: {
    styleName: 'deadzone',
    tikzStyleBody: `draw, rectangle, thick, minimum height=1.0cm, minimum width=1.1cm, ${DEADZONE_PATH_PICTURE}`,
    defaultWidthCm: 1.1,
    defaultHeightCm: 1.0,
    defaultLabel: '',
    category: 'icons',
    displayName: 'Dead-Zone',
  },
  switch: {
    styleName: 'switchblock',
    tikzStyleBody: `draw, rectangle, thick, minimum height=1.0cm, minimum width=1.2cm, ${SWITCH_PATH_PICTURE}`,
    defaultWidthCm: 1.2,
    defaultHeightCm: 1.0,
    defaultLabel: '',
    category: 'icons',
    displayName: 'Signal Switch',
  },
  step: {
    styleName: 'stepsource',
    tikzStyleBody: `draw, rectangle, thick, minimum height=0.95cm, minimum width=1.05cm, ${STEP_PATH_PICTURE}`,
    defaultWidthCm: 1.05,
    defaultHeightCm: 0.95,
    defaultLabel: '',
    category: 'icons',
    displayName: 'Step Source',
  },
  sine: {
    styleName: 'sinesource',
    tikzStyleBody: `draw, rectangle, thick, minimum height=0.95cm, minimum width=1.05cm, ${SINE_PATH_PICTURE}`,
    defaultWidthCm: 1.05,
    defaultHeightCm: 0.95,
    defaultLabel: '',
    category: 'icons',
    displayName: 'Sine Source (Box)',
  },

  // === Architecture & FSM ===
  rounded_block: {
    styleName: 'rblock',
    tikzStyleBody:
      'draw, rectangle, rounded corners=4pt, thick, minimum height=1.0cm, minimum width=1.6cm, align=center',
    defaultWidthCm: 1.6,
    defaultHeightCm: 1.0,
    defaultLabel: 'Module',
    category: 'architecture',
    displayName: 'Rounded Module',
    supportsTextSizing: true,
  },
  decision: {
    styleName: 'decision',
    tikzStyleBody:
      'draw, diamond, aspect=1.6, thick, minimum width=1.6cm, minimum height=1.0cm, inner sep=2pt, align=center',
    defaultWidthCm: 1.6,
    defaultHeightCm: 1.1,
    defaultLabel: 'Cond?',
    category: 'architecture',
    displayName: 'Decision Diamond',
    supportsTextSizing: true,
  },
  state: {
    styleName: 'state',
    tikzStyleBody:
      'draw, circle, thick, minimum size=1.0cm, inner sep=2pt, align=center',
    defaultWidthCm: 1.0,
    defaultHeightCm: 1.0,
    defaultLabel: '$q_0$',
    category: 'architecture',
    displayName: 'FSM State',
    supportsTextSizing: true,
  },
  accepting_state: {
    styleName: 'acceptstate',
    tikzStyleBody:
      'draw, circle, double, double distance=1.5pt, thick, minimum size=1.0cm, inner sep=2pt, align=center',
    defaultWidthCm: 1.0,
    defaultHeightCm: 1.0,
    defaultLabel: '$q_f$',
    category: 'architecture',
    displayName: 'Accepting State',
    supportsTextSizing: true,
  },
  cylinder: {
    styleName: 'storage',
    tikzStyleBody:
      'draw, cylinder, shape border rotate=90, aspect=0.25, thick, minimum height=1.1cm, minimum width=1.2cm, align=center',
    defaultWidthCm: 1.2,
    defaultHeightCm: 1.1,
    defaultLabel: 'Store',
    category: 'architecture',
    displayName: 'Database / Buffer',
    supportsTextSizing: true,
  },
  parallelogram: {
    styleName: 'ioblock',
    tikzStyleBody:
      'draw, trapezium, trapezium left angle=70, trapezium right angle=110, thick, minimum height=0.9cm, minimum width=1.5cm, align=center',
    defaultWidthCm: 1.5,
    defaultHeightCm: 0.9,
    defaultLabel: 'Data I/O',
    category: 'architecture',
    displayName: 'Data I/O Shape',
    supportsTextSizing: true,
  },

  // === Groups & Annotations ===
  group_fit: {
    styleName: 'subsystem',
    tikzStyleBody:
      'draw, dashed, rounded corners=3pt, inner sep=9pt, thick, draw=black!65',
    defaultWidthCm: 3.0,
    defaultHeightCm: 2.0,
    defaultLabel: '',
    category: 'annotations',
    displayName: 'Subsystem Fit Group',
  },
  text: {
    styleName: '',
    tikzStyleBody: 'align=center',
    defaultWidthCm: 1.2,
    defaultHeightCm: 0.6,
    defaultLabel: 'Annotation',
    category: 'annotations',
    displayName: 'Free Math / Text',
    hotkey: 'L',
    supportsTextSizing: true,
  },
};

export const CROSSED_SUM_STYLE_NAME = 'sumcross';
export const CROSSED_SUM_STYLE_BODY = `draw, circle, thick, minimum size=0.75cm, inner sep=0pt, ${CROSS_SUM_PATH_PICTURE}`;

export function isTriangleNodeKind(kind: NodeKind): boolean {
  return kind === 'rf_amp' || kind === 'gain' || kind === 'vga';
}

export function isCircularNodeKind(kind: NodeKind): boolean {
  return (
    kind === 'sum' ||
    kind === 'product' ||
    kind === 'mixer' ||
    kind === 'lo' ||
    kind === 'vco' ||
    kind === 'circulator' ||
    kind === 'state' ||
    kind === 'accepting_state' ||
    kind === 'tap'
  );
}

export function getEffectiveStyleName(node: DiagramNode): string {
  if (node.kind === 'sum' && node.sumVariant === 'crossed') {
    return CROSSED_SUM_STYLE_NAME;
  }
  return NODE_PRESETS[node.kind].styleName;
}

/**
 * Computes exact outer box dimensions in TikZ `cm` units, honoring:
 * 1. Manual resize mode (`sizeMode === 'manual'` / `style.textWidthCm`), wrapping long text and growing height if needed
 * 2. Autoscale mode (default), expanding width/height around `measuredLabelCm` (from DOM `KaTeX_Main` at 10pt)
 *    or the headless Computer Modern metric estimator + `2 * inner sep` (0.234cm), just like `pdflatex`!
 */
export function getNodeDimensionsCm(
  node: DiagramNode,
  measuredLabelCm?: SizeCm
): SizeCm {
  const preset = NODE_PRESETS[node.kind];
  const isManual =
    node.sizeMode === 'manual' || node.style?.textWidthCm !== undefined;

  if (isTriangleNodeKind(node.kind)) {
    // In TikZ `isosceles triangle, apex angle=60, shape border rotate=0`,
    // `minimum height` is the horizontal altitude (widthCm) and `minimum width`
    // is the vertical base (heightCm = altitude * 2/sqrt(3)).
    const minAlt = node.style?.minHeightCm ?? preset.defaultWidthCm;
    const minBase = node.style?.minWidthCm ?? preset.defaultHeightCm;
    let alt = Math.max(minAlt, minBase * TRIANGLE_ALTITUDE_TO_BASE);

    if (preset.supportsTextSizing && node.label.trim()) {
      const labelSize =
        measuredLabelCm ??
        estimateLatexLabelSizeCm(node.label, getNodeFontPt(node));
      const innerPad = node.kind === 'gain' ? 0.0703 : 0.1055;
      const textAlt =
        labelSize.widthCm +
        innerPad +
        TRIANGLE_ALTITUDE_TO_BASE * (labelSize.heightCm + innerPad) +
        0.04;
      if (!isManual || !hasNodeTransform(node)) {
        alt = Math.max(alt, textAlt);
      }
    }

    if (node.ports && node.ports.length > 0) {
      for (const port of node.ports) {
        if (port.side === 'west' || port.side === 'east') {
          const minBaseForPort = Math.abs(port.offsetCm) * 2 + 0.5;
          alt = Math.max(alt, minBaseForPort * TRIANGLE_ALTITUDE_TO_BASE);
        }
      }
    }

    return {
      widthCm: Number(alt.toFixed(4)),
      heightCm: Number((alt * TRIANGLE_BASE_TO_ALTITUDE).toFixed(4)),
    };
  }

  let widthCm = node.style?.minWidthCm ?? preset.defaultWidthCm;
  let heightCm = node.style?.minHeightCm ?? preset.defaultHeightCm;

  if (node.kind === 'sum' && node.sumVariant === 'crossed') {
    widthCm = Math.max(widthCm, 0.75);
    heightCm = Math.max(heightCm, 0.75);
  }

  if (preset.supportsTextSizing && node.label.trim()) {
    const padX =
      node.kind === 'adc' || node.kind === 'dac'
        ? TIKZ_TOTAL_PAD_CM + 0.25
        : node.kind === 'decision'
          ? TIKZ_TOTAL_PAD_CM + 0.45
          : TIKZ_TOTAL_PAD_CM;

    if (isManual) {
      // Manual width locks outer width to widthCm; height grows only if wrapped text exceeds heightCm
      const wrapWidth =
        node.style?.textWidthCm ?? Math.max(0.35, widthCm - padX);
      const labelSize =
        measuredLabelCm ??
        estimateLatexLabelSizeCm(node.label, getNodeFontPt(node), wrapWidth);
      heightCm = Math.max(heightCm, labelSize.heightCm + TIKZ_TOTAL_PAD_CM);
    } else {
      // Autoscale: expand box width and height around natural label dimensions + shape-aware geometry!
      const labelSize =
        measuredLabelCm ??
        estimateLatexLabelSizeCm(node.label, getNodeFontPt(node));

      if (node.kind === 'decision') {
        const lw = labelSize.widthCm + 0.28;
        const lh = labelSize.heightCm + 0.26;
        widthCm = Math.max(widthCm, lw * 1.45 + lh * 0.85);
        heightCm = Math.max(heightCm, lh * 1.45 + lw * 0.55);
      } else if (isCircularNodeKind(node.kind)) {
        const d = Math.hypot(
          labelSize.widthCm + TIKZ_TOTAL_PAD_CM,
          labelSize.heightCm + TIKZ_TOTAL_PAD_CM
        );
        widthCm = Math.max(widthCm, d);
        heightCm = Math.max(heightCm, d);
      } else if (node.kind === 'adc' || node.kind === 'dac') {
        widthCm = Math.max(widthCm, labelSize.widthCm + TIKZ_TOTAL_PAD_CM + 0.35);
        heightCm = Math.max(heightCm, labelSize.heightCm + TIKZ_TOTAL_PAD_CM + 0.08);
      } else {
        const padY =
          labelSize.heightCm > 0.5 ? TIKZ_TOTAL_PAD_CM + 0.06 : TIKZ_TOTAL_PAD_CM;
        widthCm = Math.max(widthCm, labelSize.widthCm + padX);
        heightCm = Math.max(heightCm, labelSize.heightCm + padY);
      }
    }

    if (isCircularNodeKind(node.kind)) {
      const d = Math.max(widthCm, heightCm);
      widthCm = d;
      heightCm = d;
    }
  } else if (isManual && isCircularNodeKind(node.kind)) {
    const d = Math.max(widthCm, heightCm);
    widthCm = d;
    heightCm = d;
  }

  // Expand dimensions automatically to fit any MIMO port offsets comfortably
  if (node.ports && node.ports.length > 0) {
    for (const port of node.ports) {
      if (port.side === 'west' || port.side === 'east') {
        heightCm = Math.max(heightCm, Math.abs(port.offsetCm) * 2 + 0.5);
      } else {
        widthCm = Math.max(widthCm, Math.abs(port.offsetCm) * 2 + 0.5);
      }
    }
  }

  return {
    widthCm: Number(widthCm.toFixed(4)),
    heightCm: Number(heightCm.toFixed(4)),
  };
}

export const STYLE_NAME_TO_KIND: Record<string, NodeKind> = {
  // RF & Mixed-Signal
  rfamp: 'rf_amp',
  rfvga: 'vga',
  rfmixer: 'mixer',
  rflo: 'lo',
  rfvco: 'vco',
  rfpllvco: 'pll_vco',
  rfchirp: 'chirp',
  rflpf: 'lpf',
  rfbpf: 'bpf',
  rfhpf: 'hpf',
  rfantenna: 'antenna',
  rfcirculator: 'circulator',
  rfcoupler: 'coupler',
  rfsplitter: 'splitter',
  rffixedatten: 'fixed_attenuator',
  rfatten: 'attenuator',
  rfspdt: 'rf_switch',
  phaseshift: 'phase_shifter',
  freqmult: 'freq_mult',
  rfadc: 'adc',
  rfdac: 'dac',
  // Control & Nonlinear
  block: 'block',
  gain: 'gain',
  sum: 'sum',
  sumcross: 'sum',
  mux: 'mux',
  branch: 'tap',
  saturation: 'saturation',
  deadzone: 'deadzone',
  switchblock: 'switch',
  stepsource: 'step',
  sinesource: 'sine',
  // Architecture & Annotations
  rblock: 'rounded_block',
  decision: 'decision',
  state: 'state',
  acceptstate: 'accepting_state',
  storage: 'cylinder',
  ioblock: 'parallelogram',
  subsystem: 'group_fit',
};
