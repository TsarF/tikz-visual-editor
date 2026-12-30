import type {
  DiagramSimConfig,
  EdgeSimConfig,
  NodeSimConfig,
} from './simModel.js';

export type NodeKind =
  // Control & Signal Block Diagram Primitives
  | 'block'
  | 'gain'
  | 'sum'
  | 'product'
  | 'integrator'
  | 'delay'
  | 'mux'
  | 'demux'
  | 'io'
  | 'tap'
  // Graphic Path-Picture Control Icons
  | 'saturation'
  | 'deadzone'
  | 'switch'
  | 'step'
  | 'sine'
  // RF, Microwave, 5G & FMCW Radar Primitives
  | 'rf_amp'
  | 'vga'
  | 'mixer'
  | 'lo'
  | 'vco'
  | 'pll_vco'
  | 'chirp'
  | 'freq_mult'
  | 'phase_shifter'
  | 'lpf'
  | 'bpf'
  | 'hpf'
  | 'antenna'
  | 'circulator'
  | 'coupler'
  | 'splitter'
  | 'fixed_attenuator'
  | 'attenuator'
  | 'rf_switch'
  | 'adc'
  | 'dac'
  // Flowchart, System Architecture & FSM Shapes
  | 'rounded_block'
  | 'decision'
  | 'state'
  | 'accepting_state'
  | 'cylinder'
  | 'parallelogram'
  // Containers & Free Annotations
  | 'group_fit'
  | 'text';

export type CardinalSide = 'north' | 'south' | 'east' | 'west';

export type CompassAnchor =
  | 'center'
  | CardinalSide
  | 'north east'
  | 'north west'
  | 'south east'
  | 'south west';

export type SumVariant = 'open' | 'sigma' | 'crossed';

export type PortPolarity = '' | '+' | '-' | '\\pm';

export type LineThickness = 'thin' | 'semithick' | 'thick' | 'very thick';
export type LinePattern = 'solid' | 'dashed' | 'dotted' | 'double';
export type ArrowTipStyle = '-Latex' | '-Stealth' | '->' | '<->' | 'none';
export type LatexFontSize =
  | '\\tiny'
  | '\\scriptsize'
  | '\\footnotesize'
  | '\\small'
  | '\\normalsize'
  | '\\large';

export type NodeSizeMode = 'auto' | 'manual';

export interface PointCm {
  x: number;
  y: number;
}

export interface SizeCm {
  widthCm: number;
  heightCm: number;
}

export interface PlanningDoc {
  role?: string;
  contract?: string;
  module?: string;
  notes?: string;
}

export interface NodePortDef {
  id: string;
  side: CardinalSide;
  /** Grid-snapped offset in cm (+yshift on east/west, +xshift on north/south) */
  offsetCm: number;
  label?: string;
}

export interface NodeStyleOverrides {
  fill?: string;
  draw?: string;
  lineWidth?: LineThickness;
  lineStyle?: Exclude<LinePattern, 'double'>;
  minWidthCm?: number;
  minHeightCm?: number;
  /** When set (Manual size mode on text blocks), emits TikZ `text width=...cm` so text wraps identically in SVG and PDF */
  textWidthCm?: number;
  roundedCornersPt?: number;
  fontSize?: LatexFontSize;
  rawOptions?: string[];
}

export interface DiagramNode {
  id: string;
  kind: NodeKind;
  /** Center position in TikZ cm (positive Y points UP). Ignored for group_fit. */
  position: PointCm;
  /** Inner LaTeX label, e.g. "$K_p + \\frac{K_i}{s}$" or "MCU (RP$2350$)" */
  label: string;
  /** Optional external TikZ label={above:{...}} */
  caption?: string;
  captionPosition?: 'above' | 'below' | 'left' | 'right';
  /** 'auto' expands to fit single-line/explicit-break text like TikZ; 'manual' locks width & wraps text */
  sizeMode?: NodeSizeMode;
  /** Summing/product junction visual variant */
  sumVariant?: SumVariant;
  /** Per-quadrant / per-side polarity signs on summing junctions */
  sumSigns?: Partial<Record<CardinalSide, PortPolarity>>;
  /** Optional MIMO multi-port definitions along sides */
  ports?: NodePortDef[];
  /** Member node IDs for group_fit subsystem boxes */
  fitTargets?: string[];
  /** Counter-clockwise rotation in degrees (TikZ convention; omit when 0) */
  rotationDeg?: number;
  /** Horizontal mirror (TikZ xscale=-1; omit when false) */
  flipX?: boolean;
  /** Vertical mirror (TikZ yscale=-1; omit when false) */
  flipY?: boolean;
  style?: NodeStyleOverrides;
  /** Non-visual planning metadata serialized as % @doc comments */
  doc?: PlanningDoc;
  /** Non-visual simulation metadata serialized as % @sim comments */
  sim?: NodeSimConfig;
  locked?: boolean;
}

export interface EndpointRef {
  nodeId: string;
  anchor?: CompassAnchor;
  portId?: string;
  xshiftCm?: number;
  yshiftCm?: number;
}

export type EdgeRoutingMode = 'orthogonal' | 'straight' | 'curved';

export interface DiagramEdge {
  id: string;
  source: EndpointRef;
  target: EndpointRef;
  routing: EdgeRoutingMode;
  /** Preferred 1-bend TikZ operator when waypoints is empty */
  orthHint?: '|-' | '-|' | 'auto';
  /** Intermediate grid-snapped cm coordinates for multi-segment routing */
  waypoints: PointCm[];
  /** Bend angle in degrees for curved routing (+ = bend left, - = bend right) */
  bendDeg?: number;
  label?: string;
  labelSide?: 'above' | 'below' | 'left' | 'right';
  labelPos?: number;
  /** Optional incoming polarity sign placed near target arrowhead */
  polaritySign?: PortPolarity;
  arrow?: ArrowTipStyle;
  lineWidth?: LineThickness;
  lineStyle?: LinePattern;
  color?: string;
  isFeedback?: boolean;
  doc?: PlanningDoc;
  sim?: EdgeSimConfig;
}

export interface BraceAnnotation {
  id: string;
  start: PointCm;
  end: PointCm;
  label: string;
  mirror?: boolean;
  amplitudePt?: number;
}

export interface PassthroughStatement {
  raw: string;
}

export interface DiagramDocument {
  title?: string;
  gridStepCm: number;
  defaultArrow: '-Latex' | '-Stealth' | '->';
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  braces: BraceAnnotation[];
  /** Extra style definitions found in \begin{tikzpicture}[...] */
  customStyles: Record<string, string>;
  /** Unrecognized TikZ lines preserved verbatim */
  passthrough: PassthroughStatement[];
  diagramDoc?: PlanningDoc;
  diagramSim?: DiagramSimConfig;
}

/** TeX default `inner sep = 0.3333em` at 10pt ≈ 3.33pt ≈ 0.117cm per side (0.234cm total) */
export const TIKZ_INNER_SEP_CM = 0.117;
export const TIKZ_TOTAL_PAD_CM = 0.234;
/** 1 cm = 28.45274 TeX pt */
export const TEX_PT_PER_CM = 28.45274;

export const FONT_SIZE_PT: Record<LatexFontSize, number> = {
  '\\tiny': 5,
  '\\scriptsize': 7,
  '\\footnotesize': 8,
  '\\small': 9,
  '\\normalsize': 10,
  '\\large': 12,
};

/** Horizontal optical scaling of Computer Modern fonts relative to linearly scaled 10pt KaTeX glyphs */
export const LATEX_FONT_OPTICAL_SCALE_X: Record<LatexFontSize, number> = {
  '\\tiny': 1.22,
  '\\scriptsize': 1.12,
  '\\footnotesize': 1.06,
  '\\small': 1.03,
  '\\normalsize': 1.0,
  '\\large': 0.98,
};

/** Exact LaTeX \DeclareMathSizes \scriptstyle size (pt) for each standard font size */
export const LATEX_MATH_SCRIPT_PT: Record<LatexFontSize, number> = {
  '\\tiny': 5,
  '\\scriptsize': 5,
  '\\footnotesize': 6,
  '\\small': 6,
  '\\normalsize': 7,
  '\\large': 8,
};

export function getLatexFontSizeToken(fontPt: number): LatexFontSize {
  if (fontPt <= 5.5) return '\\tiny';
  if (fontPt <= 7.5) return '\\scriptsize';
  if (fontPt <= 8.5) return '\\footnotesize';
  if (fontPt <= 9.5) return '\\small';
  if (fontPt <= 11) return '\\normalsize';
  return '\\large';
}

export function getLatexFontOpticalScaleX(fontPt: number): number {
  return LATEX_FONT_OPTICAL_SCALE_X[getLatexFontSizeToken(fontPt)];
}

export function normalizeLatexFontSize(
  raw?: string
): LatexFontSize | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/^\\+/, '\\');
  if (cleaned in FONT_SIZE_PT) {
    return cleaned as LatexFontSize;
  }
  return undefined;
}

export function getNodeFontPt(node: DiagramNode): number {
  const token = normalizeLatexFontSize(node.style?.fontSize) ?? '\\normalsize';
  return FONT_SIZE_PT[token] ?? 10;
}

export function createEmptyDiagram(title?: string): DiagramDocument {
  return {
    title,
    gridStepCm: 0.25,
    defaultArrow: '-Latex',
    nodes: [],
    edges: [],
    braces: [],
    customStyles: {},
    passthrough: [],
  };
}

export function snapToGrid(value: number, step = 0.25): number {
  if (step <= 0) return Number(value.toFixed(3));
  const snapped = Math.round(value / step) * step;
  return Object.is(snapped, -0) ? 0 : Number(snapped.toFixed(4));
}

export function snapPoint(pt: PointCm, step = 0.25): PointCm {
  return {
    x: snapToGrid(pt.x, step),
    y: snapToGrid(pt.y, step),
  };
}

export function formatTikzNum(n: number): string {
  const clean = Object.is(n, -0) ? 0 : Number(n.toFixed(3));
  return String(clean);
}

export type NodeTransform = Pick<DiagramNode, 'rotationDeg' | 'flipX' | 'flipY'>;

export function normalizeRotationDeg(deg?: number): number {
  if (deg === undefined || !Number.isFinite(deg)) return 0;
  let norm = ((deg % 360) + 360) % 360;
  if (Math.abs(norm) < 1e-4 || Math.abs(norm - 360) < 1e-4) return 0;
  norm = Number(norm.toFixed(3));
  return Object.is(norm, -0) ? 0 : norm;
}

export function hasNodeTransform(node: NodeTransform): boolean {
  return (
    normalizeRotationDeg(node.rotationDeg) !== 0 ||
    Boolean(node.flipX) ||
    Boolean(node.flipY)
  );
}

export function transformLocalPointCm(
  local: PointCm,
  node: NodeTransform
): PointCm {
  const sx = node.flipX ? -1 : 1;
  const sy = node.flipY ? -1 : 1;
  const fx = local.x * sx;
  const fy = local.y * sy;
  const rot = normalizeRotationDeg(node.rotationDeg);

  let rx = fx;
  let ry = fy;
  if (rot === 90) {
    rx = -fy;
    ry = fx;
  } else if (rot === 180) {
    rx = -fx;
    ry = -fy;
  } else if (rot === 270) {
    rx = fy;
    ry = -fx;
  } else if (rot !== 0) {
    const rad = (rot * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    rx = fx * c - fy * s;
    ry = fx * s + fy * c;
  }

  return {
    x: Object.is(rx, -0) ? 0 : Number(rx.toFixed(4)),
    y: Object.is(ry, -0) ? 0 : Number(ry.toFixed(4)),
  };
}

export function inverseTransformLocalPointCm(
  world: PointCm,
  node: NodeTransform
): PointCm {
  const rot = normalizeRotationDeg(node.rotationDeg);
  let ux = world.x;
  let uy = world.y;

  if (rot === 90) {
    ux = world.y;
    uy = -world.x;
  } else if (rot === 180) {
    ux = -world.x;
    uy = -world.y;
  } else if (rot === 270) {
    ux = -world.y;
    uy = world.x;
  } else if (rot !== 0) {
    const rad = (-rot * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    ux = world.x * c - world.y * s;
    uy = world.x * s + world.y * c;
  }

  const sx = node.flipX ? -1 : 1;
  const sy = node.flipY ? -1 : 1;
  const lx = ux * sx;
  const ly = uy * sy;
  return {
    x: Object.is(lx, -0) ? 0 : Number(lx.toFixed(4)),
    y: Object.is(ly, -0) ? 0 : Number(ly.toFixed(4)),
  };
}

const CARDINAL_UNIT_VECTORS: Record<CardinalSide, PointCm> = {
  east: { x: 1, y: 0 },
  west: { x: -1, y: 0 },
  north: { x: 0, y: 1 },
  south: { x: 0, y: -1 },
};

function vectorToNearestCardinal(v: PointCm): CardinalSide {
  if (Math.abs(v.x) >= Math.abs(v.y)) {
    return v.x >= 0 ? 'east' : 'west';
  }
  return v.y >= 0 ? 'north' : 'south';
}

export function transformCardinalSide(
  side: CardinalSide,
  node: NodeTransform
): CardinalSide {
  const v = transformLocalPointCm(CARDINAL_UNIT_VECTORS[side], node);
  return vectorToNearestCardinal(v);
}

export function inverseTransformCardinalSide(
  worldSide: CardinalSide,
  node: NodeTransform
): CardinalSide {
  const v = inverseTransformLocalPointCm(CARDINAL_UNIT_VECTORS[worldSide], node);
  return vectorToNearestCardinal(v);
}

export function getTransformedBoundingSizeCm(
  localSize: SizeCm,
  rotationDeg?: number
): SizeCm {
  const rot = normalizeRotationDeg(rotationDeg);
  if (rot === 0 || rot === 180) {
    return {
      widthCm: Number(localSize.widthCm.toFixed(4)),
      heightCm: Number(localSize.heightCm.toFixed(4)),
    };
  }
  if (rot === 90 || rot === 270) {
    return {
      widthCm: Number(localSize.heightCm.toFixed(4)),
      heightCm: Number(localSize.widthCm.toFixed(4)),
    };
  }
  const rad = (rot * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  return {
    widthCm: Number((localSize.widthCm * c + localSize.heightCm * s).toFixed(4)),
    heightCm: Number((localSize.widthCm * s + localSize.heightCm * c).toFixed(4)),
  };
}

/**
 * Headless Computer Modern metric estimator (used in Node/ELKjs when DOM measurement
 * is not provided, and overridden by exact DOM measurement on the live SVG canvas).
 */
export function estimateLatexLabelSizeCm(
  latex: string,
  fontPt = 10,
  wrapWidthCm?: number
): SizeCm {
  if (!latex || !latex.trim()) return { widthCm: 0, heightCm: 0 };

  const sizeToken = getLatexFontSizeToken(fontPt);
  const opticalScaleX = LATEX_FONT_OPTICAL_SCALE_X[sizeToken];
  const scale = fontPt / 10;
  const avgCharWidthCm = 0.184 * scale * opticalScaleX;
  const lineHeightCm = 0.42 * scale;

  const visibleTokenWidthCm = (raw: string, charW: number): number => {
    const cleaned = raw
      .replace(/\\(tiny|scriptsize|footnotesize|small|normalsize|large)\b/g, '')
      .replace(/\\(mathrm|mathbf|mathit|text|textbf|textit)\{([^{}]*)\}/g, '$2')
      .replace(/\\[A-Za-z]+/g, 'M')
      .replace(/[$_{}^]/g, '')
      .trim();
    return cleaned.length * charW;
  };

  const scriptPt = LATEX_MATH_SCRIPT_PT[sizeToken];
  const scriptScale = scriptPt / 10;
  const scriptOptX = getLatexFontOpticalScaleX(scriptPt);
  const scriptCharW = 0.184 * scriptScale * scriptOptX;

  const explicitLines = latex.split(/\\\\/);
  let maxLineWidthCm = 0;
  let totalHeightCm = 0;

  for (const rawLine of explicitLines) {
    let lineH = lineHeightCm;
    let fracWidthBonusCm = 0;

    const lineWithoutFracs = rawLine.replace(
      /\\(d|t|c)?frac\{([^{}]*)\}\{([^{}]*)\}/g,
      (_m, kind: string | undefined, num: string, den: string) => {
        const isTfrac = kind === 't';
        const fracH = (isTfrac ? 0.56 : 0.69) * scriptScale;
        lineH = Math.max(lineH, fracH);
        const w =
          Math.max(
            visibleTokenWidthCm(num, scriptCharW),
            visibleTokenWidthCm(den, scriptCharW)
          ) +
          0.14 * scriptScale;
        fracWidthBonusCm += w;
        return '';
      }
    );

    if (fracWidthBonusCm === 0) {
      if (/\\(d|c)?frac\b/.test(rawLine)) {
        lineH = Math.max(lineH, 0.69 * scriptScale);
      } else if (/\\tfrac\b/.test(rawLine)) {
        lineH = Math.max(lineH, 0.56 * scriptScale);
      }
    }

    const lineW = visibleTokenWidthCm(lineWithoutFracs, avgCharWidthCm) + fracWidthBonusCm;
    if (wrapWidthCm && wrapWidthCm > 0.2 && lineW > wrapWidthCm) {
      const wrappedCount = Math.max(1, Math.ceil(lineW / wrapWidthCm));
      maxLineWidthCm = Math.max(maxLineWidthCm, wrapWidthCm);
      totalHeightCm += (wrappedCount - 1) * lineHeightCm + lineH;
    } else {
      maxLineWidthCm = Math.max(maxLineWidthCm, lineW);
      totalHeightCm += lineH;
    }
  }

  return {
    widthCm: Number(maxLineWidthCm.toFixed(3)),
    heightCm: Number(totalHeightCm.toFixed(3)),
  };
}
