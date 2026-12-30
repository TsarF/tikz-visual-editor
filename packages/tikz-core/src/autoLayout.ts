import ELK, {
  type ElkExtendedEdge,
  type ElkNode,
  type ElkPort,
} from 'elkjs/lib/elk.bundled.js';
import {
  type CardinalSide,
  type CompassAnchor,
  type DiagramDocument,
  type DiagramEdge,
  type DiagramNode,
  type EndpointRef,
  type PointCm,
  getTransformedBoundingSizeCm,
  snapPoint,
  transformCardinalSide,
  transformLocalPointCm,
} from './model.js';
import { getNodeDimensionsCm } from './presets.js';
import { simplifyOrthogonal } from './router.js';

const CM_TO_ELK = 100;

export interface AutoLayoutOptions {
  direction?: 'RIGHT' | 'DOWN';
  layerSpacingCm?: number;
  nodeSpacingCm?: number;
}

function sideToElkSide(side: CardinalSide): string {
  switch (side) {
    case 'north':
      return 'NORTH';
    case 'south':
      return 'SOUTH';
    case 'west':
      return 'WEST';
    case 'east':
    default:
      return 'EAST';
  }
}

function inferEndpointSide(
  ref: EndpointRef,
  node: DiagramNode,
  isSource: boolean,
  isFeedback?: boolean
): CardinalSide {
  if (ref.portId && node.ports) {
    const p = node.ports.find((pt) => pt.id === ref.portId);
    if (p) return p.side;
  }
  if (ref.anchor && ref.anchor !== 'center') {
    if (ref.anchor.includes('north')) return 'north';
    if (ref.anchor.includes('south')) return 'south';
    if (ref.anchor.includes('west')) return 'west';
    if (ref.anchor.includes('east')) return 'east';
  }
  if (!isSource && isFeedback) {
    return 'south';
  }
  if (isSource && isFeedback && node.kind === 'tap') {
    return 'south';
  }
  return isSource ? 'east' : 'west';
}

/**
 * Computes an automatic orthogonal block-diagram layout via ELKjs and snaps all
 * node centers and feedback bend points cleanly onto the TikZ cm grid.
 */
export async function autoLayoutDiagram(
  diagram: DiagramDocument,
  options: AutoLayoutOptions = {}
): Promise<DiagramDocument> {
  const regularNodes = diagram.nodes.filter((n) => n.kind !== 'group_fit');
  if (regularNodes.length === 0) return diagram;

  const elk = new (ELK as unknown as { new (): InstanceType<typeof ELK> })();
  const grid = diagram.gridStepCm || 0.25;
  const layerSpacing = (options.layerSpacingCm ?? 1.5) * CM_TO_ELK;
  const nodeSpacing = (options.nodeSpacingCm ?? 1.0) * CM_TO_ELK;

  const nodeById = new Map(diagram.nodes.map((n) => [n.id, n]));
  const fitGroups = diagram.nodes.filter(
    (n) => n.kind === 'group_fit' && (n.fitTargets?.length ?? 0) > 0
  );

  // Map each regular node to its innermost containing fit group (if any)
  const parentGroupOf = new Map<string, string>();
  for (const grp of fitGroups) {
    for (const memberId of grp.fitTargets ?? []) {
      if (memberId !== grp.id && nodeById.has(memberId)) {
        parentGroupOf.set(memberId, grp.id);
      }
    }
  }

  // Build ELK ports for every regular node
  const portsByNode = new Map<string, Map<string, ElkPort>>();
  const ensurePort = (
    node: DiagramNode,
    side: CardinalSide,
    portKey: string,
    offsetCm = 0
  ): string => {
    let map = portsByNode.get(node.id);
    if (!map) {
      map = new Map();
      portsByNode.set(node.id, map);
    }
    const elkPortId = `${node.id}__${portKey}`;
    if (!map.has(elkPortId)) {
      const dims = getTransformedBoundingSizeCm(
        getNodeDimensionsCm(node),
        node.rotationDeg
      );
      const wElk = dims.widthCm * CM_TO_ELK;
      const hElk = dims.heightCm * CM_TO_ELK;
      // In ELK Y-down coordinates, +yshift in TikZ corresponds to -offset in ELK
      let px = side === 'east' ? wElk : side === 'west' ? 0 : wElk / 2 + offsetCm * CM_TO_ELK;
      let py = side === 'south' ? hElk : side === 'north' ? 0 : hElk / 2 - offsetCm * CM_TO_ELK;
      px = Math.max(0, Math.min(wElk, px));
      py = Math.max(0, Math.min(hElk, py));

      map.set(elkPortId, {
        id: elkPortId,
        x: px,
        y: py,
        width: 1,
        height: 1,
        layoutOptions: {
          'elk.port.side': sideToElkSide(side),
        },
      });
    }
    return elkPortId;
  };

  // Pre-seed declared MIMO ports so port ordering stays deterministic
  for (const node of regularNodes) {
    for (const p of node.ports ?? []) {
      const worldSide = transformCardinalSide(p.side, node);
      const localShift =
        p.side === 'west' || p.side === 'east'
          ? { x: 0, y: p.offsetCm }
          : { x: p.offsetCm, y: 0 };
      const worldShift = transformLocalPointCm(localShift, node);
      const worldOff =
        worldSide === 'west' || worldSide === 'east'
          ? worldShift.y
          : worldShift.x;
      ensurePort(node, worldSide, `port_${p.id}`, worldOff);
    }
  }

  // Build ELK edges and resolve concrete endpoint anchors
  const elkEdges: ElkExtendedEdge[] = [];
  const updatedEdgeEndpoints = new Map<
    string,
    { srcAnchor: CompassAnchor; tgtAnchor: CompassAnchor }
  >();

  for (const edge of diagram.edges) {
    const srcNode = nodeById.get(edge.source.nodeId);
    const tgtNode = nodeById.get(edge.target.nodeId);
    if (
      !srcNode ||
      !tgtNode ||
      srcNode.kind === 'group_fit' ||
      tgtNode.kind === 'group_fit'
    ) {
      continue;
    }

    const srcPortDef = edge.source.portId
      ? srcNode.ports?.find((p) => p.id === edge.source.portId)
      : undefined;
    const tgtPortDef = edge.target.portId
      ? tgtNode.ports?.find((p) => p.id === edge.target.portId)
      : undefined;

    const srcSide = srcPortDef
      ? transformCardinalSide(srcPortDef.side, srcNode)
      : inferEndpointSide(edge.source, srcNode, true, edge.isFeedback);
    const tgtSide = tgtPortDef
      ? transformCardinalSide(tgtPortDef.side, tgtNode)
      : inferEndpointSide(edge.target, tgtNode, false, edge.isFeedback);

    const srcLocalShift = srcPortDef
      ? srcPortDef.side === 'west' || srcPortDef.side === 'east'
        ? { x: 0, y: srcPortDef.offsetCm }
        : { x: srcPortDef.offsetCm, y: 0 }
      : undefined;
    const tgtLocalShift = tgtPortDef
      ? tgtPortDef.side === 'west' || tgtPortDef.side === 'east'
        ? { x: 0, y: tgtPortDef.offsetCm }
        : { x: tgtPortDef.offsetCm, y: 0 }
      : undefined;

    const srcWorldShift = srcLocalShift
      ? transformLocalPointCm(srcLocalShift, srcNode)
      : undefined;
    const tgtWorldShift = tgtLocalShift
      ? transformLocalPointCm(tgtLocalShift, tgtNode)
      : undefined;

    const srcOff = srcWorldShift
      ? srcSide === 'west' || srcSide === 'east'
        ? srcWorldShift.y
        : srcWorldShift.x
      : srcSide === 'west' || srcSide === 'east'
        ? (edge.source.yshiftCm ?? 0)
        : (edge.source.xshiftCm ?? 0);
    const tgtOff = tgtWorldShift
      ? tgtSide === 'west' || tgtSide === 'east'
        ? tgtWorldShift.y
        : tgtWorldShift.x
      : tgtSide === 'west' || tgtSide === 'east'
        ? (edge.target.yshiftCm ?? 0)
        : (edge.target.xshiftCm ?? 0);

    const srcKey = srcPortDef
      ? `port_${srcPortDef.id}`
      : `${srcSide}_${srcOff}`;
    const tgtKey = tgtPortDef
      ? `port_${tgtPortDef.id}`
      : `${tgtSide}_${tgtOff}`;

    const srcElkPort = ensurePort(srcNode, srcSide, srcKey, srcOff);
    const tgtElkPort = ensurePort(tgtNode, tgtSide, tgtKey, tgtOff);

    updatedEdgeEndpoints.set(edge.id, {
      srcAnchor: srcNode.kind === 'tap' ? 'center' : srcSide,
      tgtAnchor: tgtNode.kind === 'tap' ? 'center' : tgtSide,
    });

    elkEdges.push({
      id: edge.id,
      sources: [srcElkPort],
      targets: [tgtElkPort],
      layoutOptions: edge.isFeedback
        ? { 'elk.layered.priority.direction': '0' }
        : { 'elk.layered.priority.straightness': '10' },
    });
  }

  const buildElkRegularNode = (node: DiagramNode): ElkNode => {
    const dims = getTransformedBoundingSizeCm(
      getNodeDimensionsCm(node),
      node.rotationDeg
    );
    const ports = Array.from(portsByNode.get(node.id)?.values() ?? []);
    return {
      id: node.id,
      width: dims.widthCm * CM_TO_ELK,
      height: dims.heightCm * CM_TO_ELK,
      ports,
      layoutOptions: {
        'elk.portConstraints': 'FIXED_POS',
      },
    };
  };

  const groupElkMap = new Map<string, ElkNode>();
  for (const grp of fitGroups) {
    groupElkMap.set(grp.id, {
      id: grp.id,
      children: [],
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': options.direction ?? 'RIGHT',
        'elk.padding': '[top=50,left=45,bottom=45,right=45]',
        'elk.layered.spacing.nodeNodeBetweenLayers': String(layerSpacing),
        'elk.spacing.nodeNode': String(nodeSpacing),
      },
    });
  }

  const rootChildren: ElkNode[] = [];
  for (const node of regularNodes) {
    const elkNode = buildElkRegularNode(node);
    const parentId = parentGroupOf.get(node.id);
    const parentGroup = parentId ? groupElkMap.get(parentId) : undefined;
    if (parentGroup) {
      parentGroup.children!.push(elkNode);
    } else {
      rootChildren.push(elkNode);
    }
  }

  for (const grp of fitGroups) {
    const elkGrp = groupElkMap.get(grp.id)!;
    if ((elkGrp.children?.length ?? 0) === 0) continue;
    const parentId = parentGroupOf.get(grp.id);
    const parentGroup = parentId ? groupElkMap.get(parentId) : undefined;
    if (parentGroup) {
      parentGroup.children!.push(elkGrp);
    } else {
      rootChildren.push(elkGrp);
    }
  }

  const rootGraph: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': options.direction ?? 'RIGHT',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.layered.spacing.nodeNodeBetweenLayers': String(layerSpacing),
      'elk.spacing.nodeNode': String(nodeSpacing),
      'elk.layered.spacing.edgeNodeBetweenLayers': '65',
      'elk.layered.spacing.edgeEdgeBetweenLayers': '45',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
    },
    children: rootChildren,
    edges: elkEdges,
  };

  const laidOut = await elk.layout(rootGraph);

  // Collect absolute center coordinates in ELK space
  const absCenterElk = new Map<string, { cx: number; cy: number }>();
  const parentOffsetElk = new Map<string, { ox: number; oy: number }>();

  const walkNodes = (container: ElkNode, offsetX: number, offsetY: number) => {
    parentOffsetElk.set(container.id, { ox: offsetX, oy: offsetY });
    for (const child of container.children ?? []) {
      const cx = offsetX + (child.x ?? 0);
      const cy = offsetY + (child.y ?? 0);
      if (child.children && child.children.length > 0) {
        walkNodes(child, cx, cy);
      } else {
        absCenterElk.set(child.id, {
          cx: cx + (child.width ?? 0) / 2,
          cy: cy + (child.height ?? 0) / 2,
        });
      }
    }
  };
  walkNodes(laidOut, 0, 0);

  // Anchor origin (0, 0) at the leftmost input/source node so forward path sits at y = 0
  let refNodeId = regularNodes[0].id;
  let minCx = Infinity;
  for (const n of regularNodes) {
    const c = absCenterElk.get(n.id);
    if (c && c.cx < minCx) {
      minCx = c.cx;
      refNodeId = n.id;
    }
  }
  const refCenter = absCenterElk.get(refNodeId) ?? { cx: 0, cy: 0 };

  const elkToTikz = (elkX: number, elkY: number): PointCm =>
    snapPoint(
      {
        x: (elkX - refCenter.cx) / CM_TO_ELK,
        y: -(elkY - refCenter.cy) / CM_TO_ELK,
      },
      grid
    );

  const nextNodes = diagram.nodes.map((node) => {
    if (node.kind === 'group_fit' || node.locked) return node;
    const center = absCenterElk.get(node.id);
    if (!center) return node;
    return {
      ...node,
      position: elkToTikz(center.cx, center.cy),
    };
  });

  // Extract bend points for feedback or multi-bend orthogonal edges
  const edgeBendMap = new Map<string, PointCm[]>();
  const collectEdges = (container: ElkNode) => {
    const off = parentOffsetElk.get(container.id) ?? { ox: 0, oy: 0 };
    for (const e of container.edges ?? []) {
      const section = e.sections?.[0];
      if (section?.bendPoints && section.bendPoints.length > 0) {
        const containerOff = section.incomingShape
          ? off
          : { ox: 0, oy: 0 };
        const pts = section.bendPoints.map((bp) =>
          elkToTikz(bp.x + containerOff.ox, bp.y + containerOff.oy)
        );
        edgeBendMap.set(e.id, simplifyOrthogonal(pts));
      }
    }
    for (const child of container.children ?? []) {
      if (child.children && child.children.length > 0) {
        collectEdges(child);
      }
    }
  };
  collectEdges(laidOut);

  const nextNodeById = new Map(nextNodes.map((n) => [n.id, n]));
  const nextEdges: DiagramEdge[] = diagram.edges.map((edge) => {
    const anchors = updatedEdgeEndpoints.get(edge.id);
    const srcNode = nextNodeById.get(edge.source.nodeId);
    const tgtNode = nextNodeById.get(edge.target.nodeId);

    const nextSource: EndpointRef = {
      ...edge.source,
      anchor:
        edge.source.anchor ??
        (srcNode?.kind === 'tap' ? undefined : anchors?.srcAnchor),
    };
    const nextTarget: EndpointRef = {
      ...edge.target,
      anchor:
        edge.target.anchor ??
        (tgtNode?.kind === 'tap' ? undefined : anchors?.tgtAnchor),
    };

    if (edge.routing !== 'orthogonal') {
      return { ...edge, source: nextSource, target: nextTarget };
    }

    // For simple forward non-feedback edges, let our clean Manhattan router emit crisp 0/1-bend TikZ;
    // keep ELK bend waypoints primarily for feedback loops or multi-obstacle wraps.
    const elkBends = edgeBendMap.get(edge.id) ?? [];
    const isBackward =
      srcNode &&
      tgtNode &&
      srcNode.position.x > tgtNode.position.x + 0.1;

    const waypoints =
      edge.isFeedback || isBackward
        ? elkBends.length > 0
          ? elkBends
          : []
        : [];

    const orthHint: DiagramEdge['orthHint'] =
      edge.isFeedback && nextTarget.anchor === 'south' ? '-|' : 'auto';

    return {
      ...edge,
      source: nextSource,
      target: nextTarget,
      orthHint,
      waypoints,
    };
  });

  return {
    ...diagram,
    nodes: nextNodes,
    edges: nextEdges,
  };
}
