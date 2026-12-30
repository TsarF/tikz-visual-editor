import YAML from 'yaml';
import { autoLayoutDiagram } from './autoLayout.js';
import {
  type ArrowTipStyle,
  type CardinalSide,
  type CompassAnchor,
  type DiagramDocument,
  type DiagramEdge,
  type DiagramNode,
  type EndpointRef,
  type NodeKind,
  type NodePortDef,
  type PlanningDoc,
  type PortPolarity,
  createEmptyDiagram,
  normalizeRotationDeg,
} from './model.js';
import { computeGridAlignedPortOffsets } from './operations.js';
import { NODE_PRESETS } from './presets.js';

export interface DslSubsystemSpec {
  id: string;
  label?: string;
  members: string[];
  doc?: PlanningDoc;
}

export interface DslNodeSpec {
  id: string;
  kind?: NodeKind;
  type?: NodeKind;
  label?: string;
  caption?: string;
  variant?: 'open' | 'sigma' | 'crossed';
  signs?: Partial<Record<CardinalSide, PortPolarity>>;
  ports?: Partial<Record<CardinalSide, string[]>>;
  rotate?: number;
  flipX?: boolean;
  flipY?: boolean;
  fill?: string;
  doc?: PlanningDoc;
}

export interface DslEdgeSpec {
  id?: string;
  from: string;
  to: string;
  label?: string;
  routing?: 'orthogonal' | 'straight' | 'curved';
  bend?: number;
  arrow?: ArrowTipStyle;
  style?: 'solid' | 'dashed' | 'dotted' | 'double';
  color?: string;
  sign?: PortPolarity;
  feedback?: boolean;
  doc?: PlanningDoc;
}

export interface TopologicalDslPayload {
  diagram?: string;
  title?: string;
  doc?: PlanningDoc;
  subsystems?: DslSubsystemSpec[];
  groups?: DslSubsystemSpec[];
  nodes?: DslNodeSpec[];
  blocks?: DslNodeSpec[];
  components?: DslNodeSpec[];
  edges?: DslEdgeSpec[];
  connections?: DslEdgeSpec[];
}

const VALID_NODE_KINDS = new Set<string>(Object.keys(NODE_PRESETS));
const CARDINAL_SIDES = new Set<string>(['north', 'south', 'east', 'west']);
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

/**
 * Extracts YAML DSL from either raw YAML/JSON text or a fenced ```yaml / ```tikz-dsl
 * code block inside an LLM's Markdown response.
 */
export function extractYamlFromInput(input: string): string {
  const trimmed = input.trim();
  const fenceRegex = /```(?:yaml|yml|tikz-dsl|json)\s*\r?\n([\s\S]*?)```/gi;
  const matches: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = fenceRegex.exec(trimmed)) !== null) {
    matches.push(m[1].trim());
  }
  if (matches.length > 0) {
    // Prefer the fenced block that contains `nodes:` / `blocks:` / `edges:`
    const best =
      matches.find((blk) => /\b(nodes|blocks|components|edges|connections)\s*:/.test(blk)) ??
      matches[matches.length - 1];
    return best;
  }
  return trimmed;
}

export function serializeTopologicalDsl(diagram: DiagramDocument): string {
  const fitGroups = diagram.nodes.filter((n) => n.kind === 'group_fit');
  const regularNodes = diagram.nodes.filter((n) => n.kind !== 'group_fit');
  const byId = new Map(diagram.nodes.map((n) => [n.id, n]));

  const payload: Record<string, unknown> = {};
  if (diagram.title) payload.diagram = diagram.title;
  if (diagram.diagramDoc && Object.keys(diagram.diagramDoc).length > 0) {
    payload.doc = diagram.diagramDoc;
  }

  if (fitGroups.length > 0) {
    payload.subsystems = fitGroups.map((g) => {
      const item: Record<string, unknown> = {
        id: g.id,
        label: g.caption ?? g.label ?? g.id,
        members: g.fitTargets ?? [],
      };
      if (g.doc && Object.keys(g.doc).length > 0) item.doc = g.doc;
      return item;
    });
  }

  payload.nodes = regularNodes.map((n) => {
    const item: Record<string, unknown> = {
      id: n.id,
      kind: n.kind,
    };
    if (n.label) item.label = n.label;
    if (n.caption) item.caption = n.caption;
    if (n.kind === 'sum' && n.sumVariant) item.variant = n.sumVariant;
    if (n.kind === 'sum' && n.sumSigns && Object.keys(n.sumSigns).length > 0) {
      item.signs = n.sumSigns;
    }
    if (n.ports && n.ports.length > 0) {
      const portGroups: Partial<Record<CardinalSide, string[]>> = {};
      for (const side of ['west', 'east', 'north', 'south'] as CardinalSide[]) {
        const onSide = n.ports
          .filter((p) => p.side === side)
          .sort((a, b) => b.offsetCm - a.offsetCm);
        if (onSide.length > 0) {
          portGroups[side] = onSide.map((p) => p.id);
        }
      }
      if (Object.keys(portGroups).length > 0) item.ports = portGroups;
    }
    if (n.style?.fill) item.fill = n.style.fill;
    const rot = normalizeRotationDeg(n.rotationDeg);
    if (rot !== 0) item.rotate = rot;
    if (n.flipX) item.flipX = true;
    if (n.flipY) item.flipY = true;
    if (n.doc && Object.keys(n.doc).length > 0) item.doc = n.doc;
    return item;
  });

  payload.edges = diagram.edges.map((e) => {
    const formatRef = (ref: EndpointRef): string => {
      if (ref.portId) return `${ref.nodeId}.${ref.portId}`;
      const node = byId.get(ref.nodeId);
      if (ref.anchor && ref.anchor !== 'center' && node?.kind !== 'tap') {
        return `${ref.nodeId}.${ref.anchor}`;
      }
      return ref.nodeId;
    };

    const item: Record<string, unknown> = {
      from: formatRef(e.source),
      to: formatRef(e.target),
    };
    if (e.label) item.label = e.label;
    if (e.routing !== 'orthogonal') item.routing = e.routing;
    if (e.routing === 'curved' && e.bendDeg !== undefined) item.bend = e.bendDeg;
    if (e.arrow === 'none') item.arrow = 'none';
    if (e.lineStyle && e.lineStyle !== 'solid') item.style = e.lineStyle;
    if (e.color) item.color = e.color;
    if (e.polaritySign) item.sign = e.polaritySign;
    if (e.isFeedback) item.feedback = true;
    if (e.doc && Object.keys(e.doc).length > 0) item.doc = e.doc;
    return item;
  });

  return YAML.stringify(payload, { lineWidth: 100 }).trim();
}

/**
 * Parses a coordinate-free Topological DSL document (or Markdown containing one)
 * and runs ELKjs orthogonal grid auto-layout to produce a ready-to-edit DiagramDocument.
 */
export async function importTopologicalDsl(
  rawInput: string,
  options: { runAutoLayout?: boolean } = {}
): Promise<DiagramDocument> {
  const yamlText = extractYamlFromInput(rawInput);
  const parsed = YAML.parse(yamlText) as TopologicalDslPayload | null;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid Topological DSL: expected a YAML/JSON object.');
  }

  const diagram = createEmptyDiagram(parsed.diagram ?? parsed.title);
  if (parsed.doc) diagram.diagramDoc = parsed.doc;

  const rawNodes = parsed.nodes ?? parsed.blocks ?? parsed.components ?? [];
  const rawSubs = parsed.subsystems ?? parsed.groups ?? [];
  const rawEdges = parsed.edges ?? parsed.connections ?? [];

  const nodeMap = new Map<string, DiagramNode>();

  for (const spec of rawNodes) {
    if (!spec?.id) continue;
    const rawKind = (spec.kind ?? spec.type ?? 'block').toLowerCase();
    const kind: NodeKind = VALID_NODE_KINDS.has(rawKind)
      ? (rawKind as NodeKind)
      : 'block';
    const preset = NODE_PRESETS[kind];

    const ports: NodePortDef[] = [];
    if (spec.ports) {
      for (const [sideKey, portIds] of Object.entries(spec.ports)) {
        if (!CARDINAL_SIDES.has(sideKey) || !Array.isArray(portIds)) continue;
        const side = sideKey as CardinalSide;
        const offsets = computeGridAlignedPortOffsets(
          portIds.length,
          diagram.gridStepCm
        );
        portIds.forEach((pid, idx) => {
          ports.push({
            id: String(pid),
            side,
            offsetCm: offsets[idx],
          });
        });
      }
    } else if (preset.defaultPorts) {
      ports.push(...preset.defaultPorts.map((p) => ({ ...p })));
    }

    const node: DiagramNode = {
      id: String(spec.id),
      kind,
      position: { x: 0, y: 0 },
      label:
        spec.label !== undefined
          ? String(spec.label)
          : kind === 'sum' || kind === 'tap'
            ? ''
            : preset.defaultLabel,
    };

    if (spec.caption) {
      node.caption = spec.caption;
      node.captionPosition = 'above';
    }
    if (kind === 'sum') {
      node.sumVariant = spec.variant ?? 'open';
      if (spec.signs) node.sumSigns = spec.signs;
    }
    if (ports.length > 0) node.ports = ports;
    if (spec.rotate !== undefined) {
      const rot = normalizeRotationDeg(spec.rotate);
      if (rot !== 0) node.rotationDeg = rot;
    }
    if (spec.flipX) node.flipX = true;
    if (spec.flipY) node.flipY = true;
    if (spec.fill) node.style = { fill: spec.fill };
    if (spec.doc) node.doc = spec.doc;

    diagram.nodes.push(node);
    nodeMap.set(node.id, node);
  }

  for (const sub of rawSubs) {
    if (!sub?.id || !Array.isArray(sub.members)) continue;
    const fitNode: DiagramNode = {
      id: String(sub.id),
      kind: 'group_fit',
      position: { x: 0, y: 0 },
      label: '',
      caption: sub.label ?? String(sub.id),
      captionPosition: 'above',
      fitTargets: sub.members.map(String),
      doc: sub.doc,
    };
    diagram.nodes.push(fitNode);
    nodeMap.set(fitNode.id, fitNode);
  }

  const resolveDslEndpoint = (
    token: string,
    isSource: boolean,
    isFeedback?: boolean
  ): EndpointRef => {
    const trimmed = String(token).trim();
    const dotIdx = trimmed.indexOf('.');
    if (dotIdx === -1) {
      // Auto-create missing I/O or block node if an LLM referenced an undeclared ID
      if (!nodeMap.has(trimmed)) {
        const autoNode: DiagramNode = {
          id: trimmed,
          kind: 'block',
          position: { x: 0, y: 0 },
          label: trimmed,
        };
        diagram.nodes.push(autoNode);
        nodeMap.set(trimmed, autoNode);
      }
      const targetNode = nodeMap.get(trimmed)!;
      if (targetNode.kind === 'tap') return { nodeId: trimmed };
      return {
        nodeId: trimmed,
        anchor: isSource ? 'east' : isFeedback ? 'south' : 'west',
      };
    }

    const nodeId = trimmed.slice(0, dotIdx).trim();
    const qualifier = trimmed.slice(dotIdx + 1).trim();

    if (!nodeMap.has(nodeId)) {
      const autoNode: DiagramNode = {
        id: nodeId,
        kind: 'block',
        position: { x: 0, y: 0 },
        label: nodeId,
      };
      diagram.nodes.push(autoNode);
      nodeMap.set(nodeId, autoNode);
    }

    const node = nodeMap.get(nodeId)!;
    if (VALID_ANCHORS.has(qualifier)) {
      return {
        nodeId,
        anchor: qualifier as CompassAnchor,
      };
    }

    // Qualifier refers to a named MIMO port (e.g. `P.in1`)
    let port = node.ports?.find((p) => p.id === qualifier);
    if (!port) {
      const side: CardinalSide = isSource ? 'east' : 'west';
      if (!node.ports) node.ports = [];
      port = { id: qualifier, side, offsetCm: 0 };
      node.ports.push(port);
      const sameSide = node.ports.filter((p) => p.side === side);
      const offsets = computeGridAlignedPortOffsets(
        sameSide.length,
        diagram.gridStepCm
      );
      sameSide.forEach((p, idx) => {
        p.offsetCm = offsets[idx];
      });
    }

    return {
      nodeId,
      anchor: port.side,
      portId: port.id,
      ...(port.side === 'west' || port.side === 'east'
        ? { yshiftCm: port.offsetCm }
        : { xshiftCm: port.offsetCm }),
    };
  };

  let edgeIdx = 1;
  for (const eSpec of rawEdges) {
    if (!eSpec?.from || !eSpec?.to) continue;
    const src = resolveDslEndpoint(eSpec.from, true, eSpec.feedback);
    const tgt = resolveDslEndpoint(eSpec.to, false, eSpec.feedback);
    const tgtNode = nodeMap.get(tgt.nodeId);

    // Heuristic: detect feedback edges entering a summing junction's south/negative port
    const inferredFeedback =
      eSpec.feedback ??
      Boolean(
        tgtNode?.kind === 'sum' &&
          (tgt.anchor === 'south' ||
            (tgt.anchor &&
              tgtNode.sumSigns?.[tgt.anchor as CardinalSide] === '-'))
      );

    const edge: DiagramEdge = {
      id: eSpec.id ?? `e${edgeIdx++}`,
      source: src,
      target: tgt,
      routing: eSpec.routing ?? 'orthogonal',
      orthHint: inferredFeedback && tgt.anchor === 'south' ? '-|' : 'auto',
      waypoints: [],
      arrow: eSpec.arrow ?? (tgtNode?.kind === 'tap' ? 'none' : '->'),
      isFeedback: inferredFeedback,
    };

    if (eSpec.label) edge.label = eSpec.label;
    if (eSpec.bend !== undefined) edge.bendDeg = eSpec.bend;
    if (eSpec.style) edge.lineStyle = eSpec.style;
    if (eSpec.color) edge.color = eSpec.color;
    if (eSpec.sign) edge.polaritySign = eSpec.sign;
    if (eSpec.doc) edge.doc = eSpec.doc;

    diagram.edges.push(edge);
  }

  if (options.runAutoLayout !== false) {
    return autoLayoutDiagram(diagram);
  }
  return diagram;
}
