import {
  extractBalancedBlock,
  splitTopLevelCommas,
  tokenizeTikzPicture,
} from './lexer.js';
import {
  type ArrowTipStyle,
  type BraceAnnotation,
  type CardinalSide,
  type CompassAnchor,
  type DiagramDocument,
  type DiagramEdge,
  type DiagramNode,
  type EndpointRef,
  type LatexFontSize,
  type LinePattern,
  type LineThickness,
  type NodeKind,
  type NodePortDef,
  type NodeSizeMode,
  type NodeStyleOverrides,
  type PlanningDoc,
  type PointCm,
  type PortPolarity,
  TIKZ_TOTAL_PAD_CM,
  createEmptyDiagram,
  inverseTransformLocalPointCm,
  normalizeLatexFontSize,
  normalizeRotationDeg,
} from './model.js';
import type { EdgeSimConfig, NodeSimConfig } from './simModel.js';
import {
  CROSSED_SUM_STYLE_NAME,
  NODE_PRESETS,
  STYLE_NAME_TO_KIND,
  isTriangleNodeKind,
} from './presets.js';

const BUILTIN_STYLE_NAMES = new Set<string>([
  ...Object.keys(STYLE_NAME_TO_KIND),
  CROSSED_SUM_STYLE_NAME,
]);

export function parseTikzPicture(source: string): DiagramDocument {
  const diagram = createEmptyDiagram();
  const { headerOptionsRaw, tokens } = tokenizeTikzPicture(source);

  if (headerOptionsRaw.trim()) {
    for (const opt of splitTopLevelCommas(headerOptionsRaw)) {
      const arrowMatch = /^>=\s*(Latex|Stealth|to)$/i.exec(opt);
      if (arrowMatch) {
        const tip = arrowMatch[1];
        diagram.defaultArrow =
          tip.toLowerCase() === 'stealth'
            ? '-Stealth'
            : tip.toLowerCase() === 'to'
              ? '->'
              : '-Latex';
        continue;
      }
      const styleDefMatch = /^([A-Za-z0-9_-]+)\s*\/\.style\s*=\s*\{([\s\S]*)\}$/.exec(
        opt
      );
      if (styleDefMatch) {
        const styleName = styleDefMatch[1].trim();
        const styleBody = styleDefMatch[2].trim();
        if (!BUILTIN_STYLE_NAMES.has(styleName)) {
          diagram.customStyles[styleName] = styleBody;
        }
      }
    }
  }

  const docById = new Map<string, PlanningDoc>();
  const simById = new Map<string, NodeSimConfig | EdgeSimConfig>();
  let pendingDoc: { id: string; doc: PlanningDoc } | null = null;
  let pendingSim: { id: string; sim: NodeSimConfig | EdgeSimConfig } | null = null;
  let edgeCounter = 1;
  let braceCounter = 1;

  for (const token of tokens) {
    if (token.type === 'diagram_doc') {
      diagram.diagramDoc = token.doc;
      continue;
    }
    if (token.type === 'entity_doc') {
      docById.set(token.targetId, token.doc);
      pendingDoc = { id: token.targetId, doc: token.doc };
      continue;
    }
    if (token.type === 'diagram_sim') {
      diagram.diagramSim = token.sim;
      continue;
    }
    if (token.type === 'entity_sim') {
      simById.set(token.targetId, token.sim);
      pendingSim = { id: token.targetId, sim: token.sim };
      continue;
    }

    const stmt = token.raw;
    if (stmt.startsWith('\\node') || stmt.startsWith('\\coordinate')) {
      const parsedNode = parseNodeStatement(stmt);
      if (parsedNode) {
        const doc =
          docById.get(parsedNode.id) ??
          (pendingDoc?.id === parsedNode.id ? pendingDoc.doc : undefined);
        if (doc) parsedNode.doc = doc;
        const sim =
          simById.get(parsedNode.id) ??
          (pendingSim?.id === parsedNode.id ? pendingSim.sim : undefined);
        if (sim) parsedNode.sim = sim as NodeSimConfig;
        diagram.nodes.push(parsedNode);
        pendingDoc = null;
        pendingSim = null;
        continue;
      }
    }

    if (stmt.startsWith('\\draw')) {
      if (stmt.includes('decoration') && stmt.includes('brace')) {
        const brace = parseBraceStatement(stmt, `brace_${braceCounter}`);
        if (brace) {
          braceCounter++;
          diagram.braces.push(brace);
          pendingDoc = null;
          pendingSim = null;
          continue;
        }
      }

      const preferredFromDoc =
        pendingDoc && !diagram.nodes.some((n) => n.id === pendingDoc!.id)
          ? pendingDoc.id
          : undefined;
      const preferredFromSim =
        pendingSim && !diagram.nodes.some((n) => n.id === pendingSim!.id)
          ? pendingSim.id
          : undefined;
      const preferredId = preferredFromSim ?? preferredFromDoc ?? `e${edgeCounter}`;
      const parsedEdge = parseDrawEdgeStatement(stmt, preferredId);
      if (parsedEdge) {
        edgeCounter++;
        const doc = docById.get(parsedEdge.id) ?? pendingDoc?.doc;
        if (doc) parsedEdge.doc = doc;
        const sim = simById.get(parsedEdge.id) ?? pendingSim?.sim;
        if (sim) parsedEdge.sim = sim as EdgeSimConfig;
        diagram.edges.push(parsedEdge);
        pendingDoc = null;
        pendingSim = null;
        continue;
      }
    }

    diagram.passthrough.push({ raw: stmt });
    pendingDoc = null;
    pendingSim = null;
  }

  reconstructMimoPortsFromEdges(diagram);

  return diagram;
}

function parseCmValue(raw: string): number | null {
  const m = /^([+-]?\d+(?:\.\d+)?)\s*(cm|mm|pt)?$/i.exec(raw.trim());
  if (!m) return null;
  const val = Number(m[1]);
  const unit = (m[2] ?? 'cm').toLowerCase();
  if (unit === 'mm') return Number((val / 10).toFixed(4));
  if (unit === 'pt') return Number((val / 28.45274).toFixed(4));
  return val;
}

function parseNodeStatement(stmt: string): DiagramNode | null {
  const isCoord = stmt.startsWith('\\coordinate');
  let cursor = isCoord ? '\\coordinate'.length : '\\node'.length;

  while (cursor < stmt.length && /\s/.test(stmt[cursor])) cursor++;

  let optsRaw = '';
  if (stmt[cursor] === '[') {
    const blk = extractBalancedBlock(stmt, cursor, '[', ']');
    if (!blk) return null;
    optsRaw = blk.content;
    cursor = blk.endIdx + 1;
  }

  while (cursor < stmt.length && /\s/.test(stmt[cursor])) cursor++;

  if (stmt[cursor] !== '(') return null;
  const idBlk = extractBalancedBlock(stmt, cursor, '(', ')');
  if (!idBlk) return null;
  const id = idBlk.content.trim();
  cursor = idBlk.endIdx + 1;

  while (cursor < stmt.length && /\s/.test(stmt[cursor])) cursor++;

  let position: PointCm = { x: 0, y: 0 };
  let hasAt = false;
  if (stmt.slice(cursor, cursor + 2) === 'at') {
    cursor += 2;
    while (cursor < stmt.length && /\s/.test(stmt[cursor])) cursor++;
    if (stmt[cursor] === '(') {
      const atBlk = extractBalancedBlock(stmt, cursor, '(', ')');
      if (!atBlk) return null;
      const xy = parsePointPair(atBlk.content);
      if (!xy) return null;
      position = xy;
      hasAt = true;
      cursor = atBlk.endIdx + 1;
    }
  }

  while (cursor < stmt.length && /\s/.test(stmt[cursor])) cursor++;

  let label = '';
  if (!isCoord) {
    if (stmt[cursor] !== '{') return null;
    const lblBlk = extractBalancedBlock(stmt, cursor, '{', '}');
    if (!lblBlk) return null;
    label = lblBlk.content.trim();
    cursor = lblBlk.endIdx + 1;
  }

  const optList = optsRaw ? splitTopLevelCommas(optsRaw) : [];
  let kind: NodeKind = isCoord ? 'tap' : 'io';
  let matchedStyleClass = false;
  let sumVariant: DiagramNode['sumVariant'];
  const sumSigns: Partial<Record<CardinalSide, PortPolarity>> = {};
  let fitTargets: string[] | undefined;
  let caption: string | undefined;
  let captionPosition: DiagramNode['captionPosition'];
  let sizeMode: NodeSizeMode | undefined;
  let rotationDeg: number | undefined;
  let flipX: boolean | undefined;
  let flipY: boolean | undefined;
  const style: NodeStyleOverrides = {};
  const rawOptions: string[] = [];

  for (const opt of optList) {
    if (STYLE_NAME_TO_KIND[opt]) {
      kind = STYLE_NAME_TO_KIND[opt];
      matchedStyleClass = true;
      if (opt === CROSSED_SUM_STYLE_NAME) {
        sumVariant = 'crossed';
      }
      continue;
    }

    if (opt.startsWith('fit=')) {
      kind = 'group_fit';
      matchedStyleClass = true;
      const fitStr = opt.slice(4).trim();
      const ids: string[] = [];
      const re = /\(([^()]+)\)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(fitStr)) !== null) {
        ids.push(m[1].trim());
      }
      fitTargets = ids;
      continue;
    }

    if (!matchedStyleClass) {
      if (opt === 'circle') kind = label === '$\\times$' ? 'product' : 'state';
      else if (opt === 'diamond') kind = 'decision';
      else if (opt === 'isosceles triangle') kind = 'gain';
      else if (opt === 'cylinder') kind = 'cylinder';
      else if (opt === 'rectangle' || opt === 'draw') kind = 'block';
    }

    if (opt === 'thin' || opt === 'semithick' || opt === 'thick' || opt === 'very thick') {
      style.lineWidth = opt as LineThickness;
      continue;
    }
    if (opt === 'dashed' || opt === 'dotted') {
      style.lineStyle = opt;
      continue;
    }
    if (opt.startsWith('fill=')) {
      style.fill = opt.slice(5).trim();
      continue;
    }
    if (opt.startsWith('draw=')) {
      style.draw = opt.slice(5).trim();
      continue;
    }
    if (opt.startsWith('minimum width=')) {
      const v = parseCmValue(opt.slice('minimum width='.length));
      if (v !== null) style.minWidthCm = v;
      continue;
    }
    if (opt.startsWith('minimum height=')) {
      const v = parseCmValue(opt.slice('minimum height='.length));
      if (v !== null) style.minHeightCm = v;
      continue;
    }
    if (opt.startsWith('minimum size=')) {
      const v = parseCmValue(opt.slice('minimum size='.length));
      if (v !== null) {
        style.minWidthCm = v;
        style.minHeightCm = v;
      }
      continue;
    }
    if (opt.startsWith('text width=')) {
      const v = parseCmValue(opt.slice('text width='.length));
      if (v !== null) {
        style.textWidthCm = v;
        sizeMode = 'manual';
      }
      continue;
    }
    if (opt.startsWith('rounded corners')) {
      const eqIdx = opt.indexOf('=');
      if (eqIdx !== -1) {
        const ptMatch = /^(\d+(?:\.\d+)?)\s*pt$/i.exec(opt.slice(eqIdx + 1).trim());
        if (ptMatch) style.roundedCornersPt = Number(ptMatch[1]);
      } else {
        style.roundedCornersPt = 4;
      }
      if (kind === 'block' && !matchedStyleClass) kind = 'rounded_block';
      continue;
    }
    if (opt.startsWith('font=')) {
      const normFont = normalizeLatexFontSize(opt.slice(5));
      if (normFont) style.fontSize = normFont;
      continue;
    }
    if (opt.startsWith('rotate=')) {
      const degVal = Number(opt.slice('rotate='.length).trim());
      if (Number.isFinite(degVal)) {
        const norm = normalizeRotationDeg(degVal);
        rotationDeg = norm !== 0 ? norm : undefined;
      }
      continue;
    }
    if (/^xscale\s*=\s*-1(?:\.0+)?$/.test(opt)) {
      flipX = true;
      continue;
    }
    if (/^yscale\s*=\s*-1(?:\.0+)?$/.test(opt)) {
      flipY = true;
      continue;
    }
    if (opt === 'transform shape') {
      continue;
    }
    if (opt.startsWith('label=')) {
      const lblSpec = opt.slice(6).trim();
      const centerInner = tryParseCenterInnerLabel(lblSpec);
      if (centerInner) {
        if (!label) label = centerInner.text;
        if (centerInner.fontSize && !style.fontSize) {
          style.fontSize = centerInner.fontSize;
        }
        if (centerInner.textWidthCm !== undefined && !isTriangleNodeKind(kind)) {
          style.textWidthCm = centerInner.textWidthCm;
          sizeMode = 'manual';
        }
        continue;
      }
      const parsedSign = tryParseSumPolarityLabel(lblSpec);
      if (parsedSign) {
        sumSigns[parsedSign.side] = parsedSign.sign;
        continue;
      }
      const cap = tryParseCaptionLabel(lblSpec);
      if (cap) {
        caption = cap.text;
        captionPosition = cap.pos;
        continue;
      }
    }

    if (
      opt !== 'draw' &&
      opt !== 'fill' &&
      opt !== 'rectangle' &&
      opt !== 'align=center'
    ) {
      rawOptions.push(opt);
    }
  }

  if (kind !== 'group_fit' && !hasAt) {
    return null;
  }

  if (kind === 'sum') {
    if (label === '$\\times$') {
      kind = 'product';
    } else if (label === '$\\Sigma$') {
      sumVariant = 'sigma';
      label = '';
    } else if (!sumVariant) {
      sumVariant = 'open';
    }
  } else if (kind === 'block') {
    if (label === '$\\frac{1}{s}$') kind = 'integrator';
    else if (label === '$z^{-1}$') kind = 'delay';
  } else if (kind === 'io' && label && !label.includes('$') && label.length > 6) {
    kind = 'text';
  }

  // Legacy triangle nodes may carry `text width=...` which distorts TikZ center & CSS wrapping; drop it.
  if (isTriangleNodeKind(kind)) {
    delete style.textWidthCm;
    if (style.minWidthCm !== undefined || style.minHeightCm !== undefined) {
      sizeMode = 'manual';
    }
  } else if (style.textWidthCm !== undefined && style.minWidthCm === undefined) {
    // If text width was specified without explicit minimum width, infer outer minWidthCm
    style.minWidthCm = Number((style.textWidthCm + TIKZ_TOTAL_PAD_CM).toFixed(3));
  }

  if (rawOptions.length > 0) style.rawOptions = rawOptions;
  const preset = NODE_PRESETS[kind];
  if (style.lineWidth === 'thick' && preset.tikzStyleBody.includes('thick')) {
    delete style.lineWidth;
  }

  const node: DiagramNode = {
    id,
    kind,
    position,
    label,
  };
  if (preset.defaultPorts) {
    node.ports = preset.defaultPorts.map((p) => ({ ...p }));
  }
  if (sizeMode) node.sizeMode = sizeMode;
  if (caption) {
    node.caption = caption;
    node.captionPosition = captionPosition ?? 'above';
  }
  if (sumVariant) node.sumVariant = sumVariant;
  if (Object.keys(sumSigns).length > 0) node.sumSigns = sumSigns;
  if (fitTargets) node.fitTargets = fitTargets;
  if (rotationDeg !== undefined) node.rotationDeg = rotationDeg;
  if (flipX) node.flipX = true;
  if (flipY) node.flipY = true;
  if (Object.keys(style).length > 0) node.style = style;

  return node;
}

function tryParseCenterInnerLabel(
  spec: string
): { text: string; fontSize?: LatexFontSize; textWidthCm?: number } | null {
  let inner = spec;
  if (inner.startsWith('{') && inner.endsWith('}')) {
    const b = extractBalancedBlock(inner, 0, '{', '}');
    if (b && b.endIdx === inner.length - 1) inner = b.content.trim();
  }
  if (!inner.startsWith('[')) return null;
  const optBlk = extractBalancedBlock(inner, 0, '[', ']');
  if (!optBlk) return null;
  const optStr = optBlk.content;
  if (!optStr.includes('transform shape=false') || !optStr.includes('anchor=center')) {
    return null;
  }
  const rest = inner.slice(optBlk.endIdx + 1).trim();
  const m = /^center\s*:\s*([\s\S]+)$/.exec(rest);
  if (!m) return null;
  let text = m[1].trim();
  if (text.startsWith('{') && text.endsWith('}')) {
    const b = extractBalancedBlock(text, 0, '{', '}');
    if (b && b.endIdx === text.length - 1) text = b.content.trim();
  }
  const fontMatch = /\bfont\s*=\s*(\\+[a-zA-Z]+)/.exec(optStr);
  const twMatch = /\btext\s+width\s*=\s*([+-]?\d+(?:\.\d+)?\s*(?:cm|mm|pt)?)/i.exec(optStr);
  const textWidthCm = twMatch ? (parseCmValue(twMatch[1]) ?? undefined) : undefined;
  return {
    text,
    fontSize: fontMatch ? normalizeLatexFontSize(fontMatch[1]) : undefined,
    ...(textWidthCm !== undefined ? { textWidthCm } : {}),
  };
}

function tryParseSumPolarityLabel(
  spec: string
): { side: CardinalSide; sign: PortPolarity } | null {
  let inner = spec;
  if (inner.startsWith('{') && inner.endsWith('}')) {
    const b = extractBalancedBlock(inner, 0, '{', '}');
    if (b && b.endIdx === inner.length - 1) inner = b.content.trim();
  }

  const signMatch = /:\s*\$([+-]|\\pm)\$\s*$/.exec(inner);
  if (!signMatch) return null;
  const sign = signMatch[1] as PortPolarity;

  if (inner.includes('xshift=-')) return { side: 'west', sign };
  if (inner.includes('xshift=')) return { side: 'east', sign };
  if (inner.includes('yshift=-')) return { side: 'south', sign };
  if (inner.includes('yshift=')) return { side: 'north', sign };

  const angleMatch = /(?:\]\s*|^)([+-]?\d+)\s*:/.exec(inner);
  if (angleMatch) {
    const deg = ((Number(angleMatch[1]) % 360) + 360) % 360;
    if (deg >= 120 && deg <= 225) return { side: 'west', sign };
    if (deg > 225 && deg <= 315) return { side: 'south', sign };
    if (deg > 45 && deg < 120) return { side: 'north', sign };
    return { side: 'east', sign };
  }

  if (inner.startsWith('left:')) return { side: 'west', sign };
  if (inner.startsWith('right:')) return { side: 'east', sign };
  if (inner.startsWith('above:')) return { side: 'north', sign };
  if (inner.startsWith('below:')) return { side: 'south', sign };
  return null;
}

function tryParseCaptionLabel(spec: string): {
  pos: 'above' | 'below' | 'left' | 'right';
  text: string;
} | null {
  let inner = spec;
  if (inner.startsWith('{') && inner.endsWith('}')) {
    const b = extractBalancedBlock(inner, 0, '{', '}');
    if (b && b.endIdx === inner.length - 1) inner = b.content.trim();
  }
  const m = /^(above|below|left|right)\s*:\s*([\s\S]+)$/.exec(inner);
  if (!m) return null;
  const pos = m[1] as 'above' | 'below' | 'left' | 'right';
  let text = m[2].trim();
  if (text.startsWith('{') && text.endsWith('}')) {
    const b = extractBalancedBlock(text, 0, '{', '}');
    if (b && b.endIdx === text.length - 1) text = b.content.trim();
  }
  return { pos, text };
}

function parsePointPair(raw: string): PointCm | null {
  const parts = raw.split(',');
  if (parts.length !== 2) return null;
  const x = parseCmValue(parts[0]);
  const y = parseCmValue(parts[1]);
  if (x === null || y === null) return null;
  return { x, y };
}

function parseBraceStatement(stmt: string, id: string): BraceAnnotation | null {
  const coords: PointCm[] = [];
  const coordRe = /\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = coordRe.exec(stmt)) !== null) {
    coords.push({ x: Number(m[1]), y: Number(m[2]) });
  }
  if (coords.length < 2) return null;

  const mirror = /\bmirror\b/.test(stmt);
  const ampMatch = /amplitude\s*=\s*(\d+(?:\.\d+)?)\s*pt/.exec(stmt);
  const amplitudePt = ampMatch ? Number(ampMatch[1]) : 5;

  let label = '';
  const nodeIdx = stmt.indexOf('node');
  if (nodeIdx !== -1) {
    const braceIdx = stmt.indexOf('{', nodeIdx);
    if (braceIdx !== -1) {
      const blk = extractBalancedBlock(stmt, braceIdx, '{', '}');
      if (blk) label = blk.content.trim();
    }
  }

  return {
    id,
    start: coords[0],
    end: coords[1],
    label,
    mirror,
    amplitudePt,
  };
}

function parseDrawEdgeStatement(stmt: string, id: string): DiagramEdge | null {
  let cursor = '\\draw'.length;
  while (cursor < stmt.length && /\s/.test(stmt[cursor])) cursor++;

  let optsRaw = '';
  if (stmt[cursor] === '[') {
    const blk = extractBalancedBlock(stmt, cursor, '[', ']');
    if (!blk) return null;
    optsRaw = blk.content;
    cursor = blk.endIdx + 1;
  }

  let arrow: ArrowTipStyle = 'none';
  let lineWidth: LineThickness | undefined;
  let lineStyle: LinePattern | undefined;
  let color: string | undefined;

  for (const opt of splitTopLevelCommas(optsRaw)) {
    if (
      opt === '->' ||
      opt === '<->' ||
      opt === '-Latex' ||
      opt === '-Stealth'
    ) {
      arrow = opt as ArrowTipStyle;
    } else if (
      opt === 'thin' ||
      opt === 'semithick' ||
      opt === 'thick' ||
      opt === 'very thick'
    ) {
      lineWidth = opt as LineThickness;
    } else if (opt === 'dashed' || opt === 'dotted' || opt === 'double') {
      lineStyle = opt as LinePattern;
    } else if (opt.startsWith('draw=')) {
      color = opt.slice(5).trim();
    } else if (!opt.includes('=') && opt !== 'solid') {
      if (/^[a-zA-Z]+(?:![0-9]+(?:![a-zA-Z]+)*)?$/.test(opt)) {
        color = opt;
      }
    }
  }

  const pathItems: Array<
    | { kind: 'paren'; content: string }
    | { kind: 'op'; op: '--' | '|-' | '-|' | 'to'; opts?: string }
    | { kind: 'inline_node'; opts: string; text: string }
  > = [];

  while (cursor < stmt.length) {
    while (cursor < stmt.length && /\s/.test(stmt[cursor])) cursor++;
    if (cursor >= stmt.length || stmt[cursor] === ';') break;

    if (stmt[cursor] === '(') {
      const pBlk = extractBalancedBlock(stmt, cursor, '(', ')');
      if (!pBlk) return null;
      pathItems.push({ kind: 'paren', content: pBlk.content.trim() });
      cursor = pBlk.endIdx + 1;
      continue;
    }

    const two = stmt.slice(cursor, cursor + 2);
    if (two === '--' || two === '|-' || two === '-|') {
      pathItems.push({ kind: 'op', op: two });
      cursor += 2;
      continue;
    }

    if (two === 'to' && /[\s[]/.test(stmt[cursor + 2] ?? '')) {
      cursor += 2;
      while (cursor < stmt.length && /\s/.test(stmt[cursor])) cursor++;
      let toOpts = '';
      if (stmt[cursor] === '[') {
        const b = extractBalancedBlock(stmt, cursor, '[', ']');
        if (!b) return null;
        toOpts = b.content;
        cursor = b.endIdx + 1;
      }
      pathItems.push({ kind: 'op', op: 'to', opts: toOpts });
      continue;
    }

    if (stmt.slice(cursor, cursor + 4) === 'node') {
      cursor += 4;
      while (cursor < stmt.length && /\s/.test(stmt[cursor])) cursor++;
      let nOpts = '';
      if (stmt[cursor] === '[') {
        const b = extractBalancedBlock(stmt, cursor, '[', ']');
        if (!b) return null;
        nOpts = b.content;
        cursor = b.endIdx + 1;
      }
      while (cursor < stmt.length && /\s/.test(stmt[cursor])) cursor++;
      if (stmt[cursor] !== '{') return null;
      const tBlk = extractBalancedBlock(stmt, cursor, '{', '}');
      if (!tBlk) return null;
      pathItems.push({
        kind: 'inline_node',
        opts: nOpts,
        text: tBlk.content.trim(),
      });
      cursor = tBlk.endIdx + 1;
      continue;
    }

    return null;
  }

  const parens = pathItems.filter(
    (it): it is { kind: 'paren'; content: string } => it.kind === 'paren'
  );
  if (parens.length < 2) return null;

  const source = parseEndpointContent(parens[0].content);
  const target = parseEndpointContent(parens[parens.length - 1].content);
  if (!source || !target) return null;

  const waypoints: PointCm[] = [];
  for (let i = 1; i < parens.length - 1; i++) {
    const pt = parsePointPair(parens[i].content);
    if (!pt) return null;
    waypoints.push(pt);
  }

  const ops = pathItems.filter(
    (it): it is { kind: 'op'; op: '--' | '|-' | '-|' | 'to'; opts?: string } =>
      it.kind === 'op'
  );

  let routing: DiagramEdge['routing'] = 'orthogonal';
  let orthHint: DiagramEdge['orthHint'] = 'auto';
  let bendDeg: number | undefined;

  const toOp = ops.find((o) => o.op === 'to');
  if (toOp) {
    routing = 'curved';
    const leftM = /bend left(?:\s*=\s*([+-]?\d+(?:\.\d+)?))?/.exec(
      toOp.opts ?? ''
    );
    const rightM = /bend right(?:\s*=\s*([+-]?\d+(?:\.\d+)?))?/.exec(
      toOp.opts ?? ''
    );
    if (leftM) bendDeg = leftM[1] ? Number(leftM[1]) : 25;
    else if (rightM) bendDeg = -(rightM[1] ? Number(rightM[1]) : 25);
  } else {
    const lastOp = ops[ops.length - 1]?.op;
    if (lastOp === '|-' || lastOp === '-|') {
      orthHint = lastOp;
      routing = 'orthogonal';
    }
  }

  let label: string | undefined;
  let labelSide: DiagramEdge['labelSide'];
  let labelPos: number | undefined;
  let polaritySign: PortPolarity | undefined;

  for (const inl of pathItems) {
    if (inl.kind !== 'inline_node') continue;
    const strippedSign = /^(?:\\scriptsize\s+|\\tiny\s+)?\$([+-]|\\pm)\$$/.exec(
      inl.text
    );
    const posMatch = /pos\s*=\s*(0?\.\d+|1(?:\.0+)?|0)/.exec(inl.opts);
    const posVal = posMatch ? Number(posMatch[1]) : undefined;

    if (strippedSign && posVal !== undefined && posVal >= 0.75) {
      polaritySign = strippedSign[1] as PortPolarity;
      continue;
    }

    label = inl.text;
    if (posVal !== undefined) labelPos = posVal;
    for (const s of ['above', 'below', 'left', 'right'] as const) {
      if (new RegExp(`\\b${s}\\b`).test(inl.opts)) {
        labelSide = s;
        break;
      }
    }
  }

  const edge: DiagramEdge = {
    id,
    source,
    target,
    routing,
    orthHint,
    waypoints,
    arrow,
  };
  if (bendDeg !== undefined) edge.bendDeg = bendDeg;
  if (label !== undefined) edge.label = label;
  if (labelSide) edge.labelSide = labelSide;
  if (labelPos !== undefined) edge.labelPos = labelPos;
  if (polaritySign) edge.polaritySign = polaritySign;
  if (lineWidth && lineWidth !== 'thick') edge.lineWidth = lineWidth;
  if (lineStyle) edge.lineStyle = lineStyle;
  if (color) edge.color = color;

  return edge;
}

const VALID_ANCHORS = new Set<string>([
  'center',
  'north',
  'south',
  'east',
  'west',
  'north east',
  'north west',
  'south east',
  'south west',
]);

function parseEndpointContent(content: string): EndpointRef | null {
  if (parsePointPair(content) !== null) return null;

  let rest = content.trim();
  let xshiftCm: number | undefined;
  let yshiftCm: number | undefined;

  if (rest.startsWith('[')) {
    const shiftBlk = extractBalancedBlock(rest, 0, '[', ']');
    if (!shiftBlk) return null;
    for (const opt of splitTopLevelCommas(shiftBlk.content)) {
      if (opt.startsWith('xshift=')) {
        const v = parseCmValue(opt.slice(7));
        if (v !== null) xshiftCm = v;
      } else if (opt.startsWith('yshift=')) {
        const v = parseCmValue(opt.slice(7));
        if (v !== null) yshiftCm = v;
      }
    }
    rest = rest.slice(shiftBlk.endIdx + 1).trim();
  }

  const dotIdx = rest.indexOf('.');
  let nodeId = rest;
  let anchor: CompassAnchor | undefined;
  if (dotIdx !== -1) {
    nodeId = rest.slice(0, dotIdx).trim();
    const rawAnchor = rest.slice(dotIdx + 1).trim();
    if (!VALID_ANCHORS.has(rawAnchor)) return null;
    anchor = rawAnchor as CompassAnchor;
  }

  if (!/^[A-Za-z0-9_:-]+$/.test(nodeId)) return null;

  const ref: EndpointRef = { nodeId };
  if (anchor) ref.anchor = anchor;
  if (xshiftCm !== undefined) ref.xshiftCm = xshiftCm;
  if (yshiftCm !== undefined) ref.yshiftCm = yshiftCm;
  return ref;
}

function reconstructMimoPortsFromEdges(diagram: DiagramDocument): void {
  const byId = new Map(diagram.nodes.map((n) => [n.id, n]));

  const ensurePort = (ref: EndpointRef) => {
    const hasShift =
      (ref.xshiftCm !== undefined && Math.abs(ref.xshiftCm) > 1e-4) ||
      (ref.yshiftCm !== undefined && Math.abs(ref.yshiftCm) > 1e-4);
    if (!hasShift) return;

    const node = byId.get(ref.nodeId);
    if (!node) return;

    const side: CardinalSide =
      ref.anchor === 'north' ||
      ref.anchor === 'south' ||
      ref.anchor === 'east' ||
      ref.anchor === 'west'
        ? ref.anchor
        : 'west';

    const localShift = inverseTransformLocalPointCm(
      { x: ref.xshiftCm ?? 0, y: ref.yshiftCm ?? 0 },
      node
    );
    const offsetCm =
      side === 'west' || side === 'east' ? localShift.y : localShift.x;

    if (Math.abs(offsetCm) < 1e-4) return;

    if (!node.ports) node.ports = [];
    let existing = node.ports.find(
      (p) => p.side === side && Math.abs(p.offsetCm - offsetCm) < 1e-3
    );
    if (!existing) {
      const idx = node.ports.filter((p) => p.side === side).length + 1;
      const prefix =
        side === 'west'
          ? 'in'
          : side === 'east'
            ? 'out'
            : side === 'north'
              ? 'top'
              : 'bot';
      const newPort: NodePortDef = {
        id: `${prefix}${idx}`,
        side,
        offsetCm,
      };
      node.ports.push(newPort);
      existing = newPort;
    }
    ref.portId = existing.id;
  };

  for (const edge of diagram.edges) {
    ensurePort(edge.source);
    ensurePort(edge.target);
  }
}
