import {
  type CardinalSide,
  type DiagramDocument,
  type DiagramEdge,
  type DiagramNode,
  type EndpointRef,
  type PlanningDoc,
  TIKZ_TOTAL_PAD_CM,
  formatTikzNum,
  hasNodeTransform,
  normalizeLatexFontSize,
  normalizeRotationDeg,
  transformLocalPointCm,
} from './model.js';
import {
  CROSSED_SUM_STYLE_BODY,
  CROSSED_SUM_STYLE_NAME,
  NODE_PRESETS,
  REQUIRED_TIKZ_LIBRARIES,
  TRIANGLE_ALTITUDE_TO_BASE,
  TRIANGLE_BASE_TO_ALTITUDE,
  getEffectiveStyleName,
  getNodeDimensionsCm,
  isCircularNodeKind,
  isTriangleNodeKind,
} from './presets.js';
import { computeEdgePoints, resolveEndpointPosition } from './router.js';

export interface EmitTikzOptions {
  /** Styles already defined in parent .tex \tikzset{...}; skip duplicating them */
  preambleDefinedStyles?: Set<string>;
  /** Include a leading % \usetikzlibrary{...} hint comment */
  includeLibraryComment?: boolean;
}

function hasPlanningDoc(doc?: PlanningDoc): boolean {
  if (!doc) return false;
  return Boolean(
    doc.role?.trim() ||
      doc.contract?.trim() ||
      doc.module?.trim() ||
      doc.notes?.trim()
  );
}

function cleanPlanningDoc(doc: PlanningDoc): PlanningDoc {
  const out: PlanningDoc = {};
  if (doc.role?.trim()) out.role = doc.role.trim();
  if (doc.contract?.trim()) out.contract = doc.contract.trim();
  if (doc.module?.trim()) out.module = doc.module.trim();
  if (doc.notes?.trim()) out.notes = doc.notes.trim();
  return out;
}

const SUM_EXTERNAL_LABEL_ANGLES: Record<CardinalSide, string> = {
  west: '155',
  east: '25',
  north: '65',
  south: '-115',
};

const SUM_CROSSED_SHIFTS: Record<CardinalSide, string> = {
  west: 'xshift=-5.5pt',
  east: 'xshift=5.5pt',
  north: 'yshift=5.5pt',
  south: 'yshift=-5.5pt',
};

export function collectUsedStyleDefinitions(
  diagram: DiagramDocument,
  preambleDefinedStyles?: Set<string>
): Array<{ name: string; body: string }> {
  const used = new Map<string, string>();

  for (const node of diagram.nodes) {
    const styleName = getEffectiveStyleName(node);
    if (!styleName) continue;
    if (preambleDefinedStyles?.has(styleName)) continue;
    if (used.has(styleName)) continue;

    if (styleName === CROSSED_SUM_STYLE_NAME) {
      used.set(
        styleName,
        diagram.customStyles[styleName] ?? CROSSED_SUM_STYLE_BODY
      );
    } else {
      const preset = NODE_PRESETS[node.kind];
      used.set(
        styleName,
        diagram.customStyles[styleName] ?? preset.tikzStyleBody
      );
    }
  }

  for (const [customName, customBody] of Object.entries(diagram.customStyles)) {
    if (!used.has(customName) && !preambleDefinedStyles?.has(customName)) {
      used.set(customName, customBody);
    }
  }

  return Array.from(used.entries()).map(([name, body]) => ({ name, body }));
}

export function emitTikzPicture(
  diagram: DiagramDocument,
  options: EmitTikzOptions = {}
): string {
  const lines: string[] = [];

  if (options.includeLibraryComment) {
    lines.push(
      `% \\usetikzlibrary{${REQUIRED_TIKZ_LIBRARIES.join(', ')}}`
    );
  }

  const arrowName = diagram.defaultArrow.startsWith('-')
    ? diagram.defaultArrow.slice(1)
    : 'Latex';
  const styleDefs = collectUsedStyleDefinitions(
    diagram,
    options.preambleDefinedStyles
  );

  const headerOpts: string[] = [`>=${arrowName}`];
  for (const def of styleDefs) {
    headerOpts.push(`${def.name}/.style={${def.body}}`);
  }

  if (headerOpts.length === 1) {
    lines.push(`\\begin{tikzpicture}[${headerOpts[0]}]`);
  } else {
    lines.push('\\begin{tikzpicture}[');
    headerOpts.forEach((opt, idx) => {
      const comma = idx < headerOpts.length - 1 ? ',' : '';
      lines.push(`  ${opt}${comma}`);
    });
    lines.push(']');
  }

  if (hasPlanningDoc(diagram.diagramDoc)) {
    lines.push(
      `  % @diagram-doc: ${JSON.stringify(cleanPlanningDoc(diagram.diagramDoc!))}`
    );
  }
  if (diagram.diagramSim) {
    lines.push(`  % @diagram-sim: ${JSON.stringify(diagram.diagramSim)}`);
  }

  const edgeCarriedSigns = new Set<string>();
  for (const edge of diagram.edges) {
    if (edge.polaritySign && edge.target.anchor) {
      edgeCarriedSigns.add(`${edge.target.nodeId}:${edge.target.anchor}`);
    }
  }

  const regularNodes = diagram.nodes.filter((n) => n.kind !== 'group_fit');
  const fitNodes = diagram.nodes.filter((n) => n.kind === 'group_fit');

  for (const node of regularNodes) {
    if (hasPlanningDoc(node.doc)) {
      lines.push(
        `  % @doc ${node.id}: ${JSON.stringify(cleanPlanningDoc(node.doc!))}`
      );
    }
    if (node.sim && Object.keys(node.sim).length > 0) {
      lines.push(`  % @sim ${node.id}: ${JSON.stringify(node.sim)}`);
    }
    lines.push(`  ${emitRegularNode(node, edgeCarriedSigns)}`);
  }

  if (fitNodes.length > 0) {
    if (regularNodes.length > 0) lines.push('');
    for (const fitNode of fitNodes) {
      if (hasPlanningDoc(fitNode.doc)) {
        lines.push(
          `  % @doc ${fitNode.id}: ${JSON.stringify(cleanPlanningDoc(fitNode.doc!))}`
        );
      }
      if (fitNode.sim && Object.keys(fitNode.sim).length > 0) {
        lines.push(`  % @sim ${fitNode.id}: ${JSON.stringify(fitNode.sim)}`);
      }
      lines.push(`  ${emitFitNode(fitNode)}`);
    }
  }

  if (diagram.edges.length > 0) {
    if (regularNodes.length > 0 || fitNodes.length > 0) lines.push('');
    const byId = new Map(diagram.nodes.map((n) => [n.id, n]));
    for (const edge of diagram.edges) {
      if (hasPlanningDoc(edge.doc)) {
        lines.push(
          `  % @doc ${edge.id}: ${JSON.stringify(cleanPlanningDoc(edge.doc!))}`
        );
      }
      if (edge.sim && Object.keys(edge.sim).length > 0) {
        lines.push(`  % @sim ${edge.id}: ${JSON.stringify(edge.sim)}`);
      }
      lines.push(`  ${emitEdge(edge, diagram, byId)}`);
    }
  }

  if (diagram.braces.length > 0) {
    lines.push('');
    for (const brace of diagram.braces) {
      const amp = brace.amplitudePt ?? 5;
      const mirrorOpt = brace.mirror ? ', mirror' : '';
      const side = brace.mirror ? 'below=6pt' : 'above=6pt';
      lines.push(
        `  \\draw[decorate, decoration={brace, amplitude=${amp}pt${mirrorOpt}}, thick] (${formatTikzNum(brace.start.x)}, ${formatTikzNum(brace.start.y)}) -- (${formatTikzNum(brace.end.x)}, ${formatTikzNum(brace.end.y)}) node[midway, ${side}] {${brace.label}};`
      );
    }
  }

  if (diagram.passthrough.length > 0) {
    lines.push('');
    for (const stmt of diagram.passthrough) {
      lines.push(`  ${stmt.raw}`);
    }
  }

  lines.push('\\end{tikzpicture}');
  return lines.join('\n');
}

function buildStyleOverrides(
  node: DiagramNode,
  detachedInnerLabel?: string
): string[] {
  const opts: string[] = [];
  const s = node.style;
  const preset = NODE_PRESETS[node.kind];
  const isManual = node.sizeMode === 'manual' || s?.textWidthCm !== undefined;
  const transformed = hasNodeTransform(node);
  const moveLabelOutside = transformed && Boolean(detachedInnerLabel);
  const localDims = moveLabelOutside ? getNodeDimensionsCm(node) : undefined;

  if (s?.fill) opts.push(`fill=${s.fill}`);
  if (s?.draw) opts.push(`draw=${s.draw}`);
  if (s?.lineWidth) opts.push(s.lineWidth);
  if (s?.lineStyle && s.lineStyle !== 'solid') opts.push(s.lineStyle);
  if (s?.roundedCornersPt !== undefined) {
    opts.push(`rounded corners=${s.roundedCornersPt}pt`);
  }

  if (transformed) {
    const rot = normalizeRotationDeg(node.rotationDeg);
    if (rot !== 0) opts.push(`rotate=${formatTikzNum(rot)}`);
    if (node.flipX) opts.push('xscale=-1');
    if (node.flipY) opts.push('yscale=-1');
    opts.push('transform shape');
  }

  // Compute required MIMO port span floor
  let portHeightFloor = 0;
  let portWidthFloor = 0;
  for (const port of node.ports ?? []) {
    if (port.side === 'west' || port.side === 'east') {
      portHeightFloor = Math.max(portHeightFloor, Math.abs(port.offsetCm) * 2 + 0.5);
    } else {
      portWidthFloor = Math.max(portWidthFloor, Math.abs(port.offsetCm) * 2 + 0.5);
    }
  }

  const isTriangle = isTriangleNodeKind(node.kind);

  if (node.kind !== 'tap' && node.kind !== 'group_fit') {
    if (isCircularNodeKind(node.kind)) {
      const targetSize = Math.max(
        s?.minWidthCm ?? 0,
        s?.minHeightCm ?? 0,
        localDims ? Math.max(localDims.widthCm, localDims.heightCm) : 0,
        portWidthFloor,
        portHeightFloor
      );
      if (targetSize > 0 && Math.abs(targetSize - preset.defaultWidthCm) > 1e-3) {
        opts.push(`minimum size=${formatTikzNum(targetSize)}cm`);
      }
    } else if (isTriangle) {
      // In TikZ `isosceles triangle, apex angle=60, shape border rotate=0`,
      // `minimum width` is the vertical base (heightCm) and `minimum height`
      // is the horizontal altitude (widthCm).
      let targetBase: number;
      let targetAlt: number;
      if (isManual && s?.minWidthCm !== undefined && s?.minHeightCm !== undefined) {
        targetBase = Math.max(s.minWidthCm, portHeightFloor);
        targetAlt = Math.max(s.minHeightCm, portHeightFloor * TRIANGLE_ALTITUDE_TO_BASE);
      } else {
        targetAlt = Math.max(
          s?.minHeightCm ?? 0,
          localDims?.widthCm ?? 0,
          portHeightFloor * TRIANGLE_ALTITUDE_TO_BASE
        );
        targetBase = Math.max(
          s?.minWidthCm ?? 0,
          localDims?.heightCm ?? 0,
          portHeightFloor,
          targetAlt > 0 ? targetAlt * TRIANGLE_BASE_TO_ALTITUDE : 0
        );
      }

      if (
        isManual ||
        s?.minWidthCm !== undefined ||
        s?.minHeightCm !== undefined ||
        (targetAlt > 0 && Math.abs(targetAlt - preset.defaultWidthCm) > 1e-3)
      ) {
        if (targetBase > 0) {
          opts.push(`minimum width=${formatTikzNum(targetBase)}cm`);
        }
        if (targetAlt > 0) {
          opts.push(`minimum height=${formatTikzNum(targetAlt)}cm`);
        }
      }
    } else {
      const targetW = Math.max(
        s?.minWidthCm ?? 0,
        localDims?.widthCm ?? 0,
        portWidthFloor
      );
      if (
        node.kind !== 'io' &&
        targetW > 0 &&
        (isManual || Math.abs(targetW - preset.defaultWidthCm) > 1e-3)
      ) {
        opts.push(`minimum width=${formatTikzNum(targetW)}cm`);
      }

      const targetH = Math.max(
        s?.minHeightCm ?? 0,
        localDims?.heightCm ?? 0,
        portHeightFloor
      );
      if (
        node.kind !== 'io' &&
        targetH > 0 &&
        (isManual || Math.abs(targetH - preset.defaultHeightCm) > 1e-3)
      ) {
        opts.push(`minimum height=${formatTikzNum(targetH)}cm`);
      }
    }

    // Manual text-width wrapping so long text wraps identically in TikZ PDF and SVG!
    // Never emit `text width` on triangle nodes (TikZ triangles shrink/shift poorly with it).
    if (!isTriangle && isManual && preset.supportsTextSizing && node.label.trim()) {
      const padX =
        node.kind === 'adc' || node.kind === 'dac'
          ? TIKZ_TOTAL_PAD_CM + 0.25
          : node.kind === 'decision'
            ? TIKZ_TOTAL_PAD_CM + 0.45
            : TIKZ_TOTAL_PAD_CM;
      const outerW = s?.minWidthCm ?? preset.defaultWidthCm;
      const tw = s?.textWidthCm ?? Math.max(0.35, outerW - padX);
      if (!moveLabelOutside) {
        opts.push(`text width=${formatTikzNum(tw)}cm`);
        if (!preset.tikzStyleBody.includes('align=center')) {
          opts.push('align=center');
        }
      }
    }
  }

  const normFont = normalizeLatexFontSize(s?.fontSize);
  if (normFont) opts.push(`font=${normFont}`);
  if (s?.rawOptions) opts.push(...s.rawOptions);

  if (moveLabelOutside && detachedInnerLabel) {
    const fontOpt = normFont ? `, font=${normFont}` : '';
    let labelTwOpt = '';
    if (!isTriangle && isManual && preset.supportsTextSizing) {
      const padX =
        node.kind === 'adc' || node.kind === 'dac'
          ? TIKZ_TOTAL_PAD_CM + 0.25
          : node.kind === 'decision'
            ? TIKZ_TOTAL_PAD_CM + 0.45
            : TIKZ_TOTAL_PAD_CM;
      const outerW = s?.minWidthCm ?? preset.defaultWidthCm;
      const tw = s?.textWidthCm ?? Math.max(0.35, outerW - padX);
      labelTwOpt = `, text width=${formatTikzNum(tw)}cm, align=center`;
    }
    opts.push(
      `label={[transform shape=false, anchor=center${labelTwOpt}${fontOpt}]center:{${detachedInnerLabel}}}`
    );
  }

  if (node.caption) {
    const pos = node.captionPosition ?? 'above';
    opts.push(`label=${pos}:{${node.caption}}`);
  }

  return opts;
}

function emitRegularNode(
  node: DiagramNode,
  edgeCarriedSigns: Set<string>
): string {
  let innerLabel = node.label;
  if (node.kind === 'sum') {
    if (node.sumVariant === 'sigma' && !innerLabel) {
      innerLabel = '$\\Sigma$';
    } else if (node.sumVariant === 'crossed') {
      innerLabel = '';
    }
  } else if (node.kind === 'tap') {
    innerLabel = '';
  }

  const transformed = hasNodeTransform(node);
  const moveLabelOutside = transformed && Boolean(innerLabel);

  const opts: string[] = [];
  const baseStyle = getEffectiveStyleName(node);
  if (baseStyle) opts.push(baseStyle);
  opts.push(...buildStyleOverrides(node, moveLabelOutside ? innerLabel : undefined));

  if (node.kind === 'sum' && node.sumSigns) {
    const sides: CardinalSide[] = ['west', 'north', 'south', 'east'];
    for (const side of sides) {
      const sign = node.sumSigns[side];
      if (!sign) continue;
      if (
        node.sumVariant !== 'crossed' &&
        edgeCarriedSigns.has(`${node.id}:${side}`)
      ) {
        continue;
      }
      if (node.sumVariant === 'crossed') {
        opts.push(
          `label={[font=\\tiny, anchor=center, ${SUM_CROSSED_SHIFTS[side]}]center:$${sign}$}`
        );
      } else {
        opts.push(
          `label={[font=\\scriptsize, inner sep=1pt]${SUM_EXTERNAL_LABEL_ANGLES[side]}:$${sign}$}`
        );
      }
    }
  }

  if (moveLabelOutside) {
    innerLabel = '';
  }

  const optStr = opts.length > 0 ? `[${opts.join(', ')}]` : '';
  const coordStr = `(${formatTikzNum(node.position.x)}, ${formatTikzNum(node.position.y)})`;
  return `\\node${optStr} (${node.id}) at ${coordStr} {${innerLabel}};`;
}

function emitFitNode(node: DiagramNode): string {
  const opts: string[] = [];
  const baseStyle = getEffectiveStyleName(node);
  if (baseStyle) opts.push(baseStyle);

  const targets = (node.fitTargets ?? []).map((id) => `(${id})`).join('');
  if (targets) {
    opts.push(`fit=${targets}`);
  }
  opts.push(...buildStyleOverrides(node));

  if (!node.caption && node.label) {
    opts.push(`label=above:{${node.label}}`);
  }

  return `\\node[${opts.join(', ')}] (${node.id}) {};`;
}

function formatEndpointTikz(
  ref: EndpointRef,
  node: DiagramNode | undefined
): string {
  let anchor = ref.anchor;
  let xshift = ref.xshiftCm ?? 0;
  let yshift = ref.yshiftCm ?? 0;

  if (ref.portId && node?.ports) {
    const port = node.ports.find((p) => p.id === ref.portId);
    if (port) {
      anchor = port.side;
      const localShift =
        port.side === 'west' || port.side === 'east'
          ? { x: 0, y: port.offsetCm }
          : { x: port.offsetCm, y: 0 };
      const worldShift = transformLocalPointCm(localShift, node);
      xshift = worldShift.x;
      yshift = worldShift.y;
    }
  }

  const shifts: string[] = [];
  if (Math.abs(xshift) > 1e-4) {
    shifts.push(`xshift=${formatTikzNum(xshift)}cm`);
  }
  if (Math.abs(yshift) > 1e-4) {
    shifts.push(`yshift=${formatTikzNum(yshift)}cm`);
  }

  const base =
    anchor && anchor !== 'center' && node?.kind !== 'tap'
      ? `${ref.nodeId}.${anchor}`
      : ref.nodeId;

  if (shifts.length > 0) {
    return `([${shifts.join(', ')}]${base})`;
  }
  return `(${base})`;
}

function buildEdgeInlineNodes(edge: DiagramEdge): string {
  const parts: string[] = [];
  if (edge.label) {
    const side = edge.labelSide ?? 'above';
    const posOpt =
      edge.labelPos !== undefined && Math.abs(edge.labelPos - 0.5) > 1e-3
        ? `pos=${formatTikzNum(edge.labelPos)}`
        : 'midway';
    parts.push(` node[${posOpt}, ${side}] {${edge.label}}`);
  }
  if (edge.polaritySign) {
    const side =
      edge.target.anchor === 'south' || edge.target.anchor === 'north'
        ? 'right'
        : 'above';
    parts.push(
      ` node[pos=0.88, ${side}] {\\scriptsize $${edge.polaritySign}$}`
    );
  }
  return parts.join('');
}

function emitEdge(
  edge: DiagramEdge,
  diagram: DiagramDocument,
  byId: Map<string, DiagramNode>
): string {
  const tgtNode = byId.get(edge.target.nodeId);
  const srcNode = byId.get(edge.source.nodeId);

  const opts: string[] = [];
  const effectiveArrow =
    edge.arrow ?? (tgtNode?.kind === 'tap' ? 'none' : '->');
  if (effectiveArrow !== 'none') {
    opts.push(effectiveArrow === diagram.defaultArrow ? '->' : effectiveArrow);
  }
  opts.push(edge.lineWidth ?? 'thick');
  if (edge.lineStyle && edge.lineStyle !== 'solid') {
    opts.push(edge.lineStyle);
  }
  if (edge.color) {
    opts.push(`draw=${edge.color}`);
  }

  const srcStr = formatEndpointTikz(edge.source, srcNode);
  const tgtStr = formatEndpointTikz(edge.target, tgtNode);
  const inlineNodes = buildEdgeInlineNodes(edge);

  if (edge.routing === 'curved') {
    const bend = edge.bendDeg ?? 25;
    const bendOpt =
      bend >= 0 ? `bend left=${Math.abs(bend)}` : `bend right=${Math.abs(bend)}`;
    return `\\draw[${opts.join(', ')}] ${srcStr} to[${bendOpt}]${inlineNodes} ${tgtStr};`;
  }

  if (edge.routing === 'straight') {
    const mids = edge.waypoints
      .map((wp) => `(${formatTikzNum(wp.x)}, ${formatTikzNum(wp.y)})`)
      .join(' -- ');
    const chain = mids ? `${srcStr} -- ${mids}` : srcStr;
    return `\\draw[${opts.join(', ')}] ${chain} --${inlineNodes} ${tgtStr};`;
  }

  if (edge.waypoints.length === 0 && (edge.orthHint === '|-' || edge.orthHint === '-|')) {
    return `\\draw[${opts.join(', ')}] ${srcStr} ${edge.orthHint}${inlineNodes} ${tgtStr};`;
  }

  const computedPts = computeEdgePoints(
    edge,
    diagram.nodes,
    diagram.gridStepCm
  );

  let internalPts = computedPts.slice(1, -1);
  let finalOp = '--';

  if (edge.waypoints.length > 0) {
    if (edge.orthHint === '|-' || edge.orthHint === '-|') {
      const srcPt = srcNode
        ? resolveEndpointPosition(srcNode, edge.source, tgtNode, true, diagram.nodes).point
        : undefined;
      const chain = srcPt ? [srcPt, ...edge.waypoints] : edge.waypoints;
      const allAligned = chain.every((p, idx) => {
        if (idx === 0) return true;
        const prev = chain[idx - 1];
        return Math.abs(p.x - prev.x) < 1e-3 || Math.abs(p.y - prev.y) < 1e-3;
      });
      if (allAligned) {
        internalPts = edge.waypoints;
        finalOp = edge.orthHint;
      }
    }
  }

  if (internalPts.length === 0) {
    return `\\draw[${opts.join(', ')}] ${srcStr} --${inlineNodes} ${tgtStr};`;
  }

  if (edge.waypoints.length === 0 && internalPts.length === 1 && computedPts.length === 3) {
    const [p0, p1, p2] = computedPts;
    if (Math.abs(p0.x - p1.x) < 1e-3 && Math.abs(p1.y - p2.y) < 1e-3) {
      return `\\draw[${opts.join(', ')}] ${srcStr} |-${inlineNodes} ${tgtStr};`;
    }
    if (Math.abs(p0.y - p1.y) < 1e-3 && Math.abs(p1.x - p2.x) < 1e-3) {
      return `\\draw[${opts.join(', ')}] ${srcStr} -|${inlineNodes} ${tgtStr};`;
    }
  }

  const wpChain = internalPts
    .map((wp) => `(${formatTikzNum(wp.x)}, ${formatTikzNum(wp.y)})`)
    .join(' -- ');

  return `\\draw[${opts.join(', ')}] ${srcStr} -- ${wpChain} ${finalOp}${inlineNodes} ${tgtStr};`;
}
