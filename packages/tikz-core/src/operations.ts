import {
  type CardinalSide,
  type DiagramDocument,
  type DiagramEdge,
  type DiagramNode,
  type NodePortDef,
  type PointCm,
  snapPoint,
  snapToGrid,
} from './model.js';
import { NODE_PRESETS, isCircularNodeKind } from './presets.js';
import { computeEdgePoints } from './router.js';

export function generateUniqueId(
  prefix: string,
  existingIds: Set<string>
): string {
  let idx = 1;
  while (existingIds.has(`${prefix}${idx}`)) {
    idx++;
  }
  return `${prefix}${idx}`;
}

/**
 * Splits an existing edge by inserting a `tap` branch node onto it so feedback loops
 * can cleanly branch off the signal wire.
 */
export function insertWireTapOnEdge(
  diagram: DiagramDocument,
  edgeId: string,
  preferredPos?: PointCm,
  preferredTapId?: string
): { diagram: DiagramDocument; tapNode: DiagramNode } | null {
  const edgeIdx = diagram.edges.findIndex((e) => e.id === edgeId);
  if (edgeIdx === -1) return null;

  const targetEdge = diagram.edges[edgeIdx];
  const pts = computeEdgePoints(
    targetEdge,
    diagram.nodes,
    diagram.gridStepCm
  );

  let tapPos: PointCm;
  if (preferredPos) {
    tapPos = snapPoint(preferredPos, diagram.gridStepCm);
  } else if (pts.length >= 2) {
    const midIdx = Math.floor((pts.length - 1) / 2);
    const a = pts[midIdx];
    const b = pts[midIdx + 1];
    tapPos = snapPoint(
      { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      diagram.gridStepCm
    );
  } else {
    tapPos = { x: 0, y: 0 };
  }

  const nodeIds = new Set(diagram.nodes.map((n) => n.id));
  const edgeIds = new Set(diagram.edges.map((e) => e.id));

  const tapId =
    preferredTapId && !nodeIds.has(preferredTapId)
      ? preferredTapId
      : generateUniqueId('tap', nodeIds);

  const tapNode: DiagramNode = {
    id: tapId,
    kind: 'tap',
    position: tapPos,
    label: '',
  };

  const firstEdgeId = generateUniqueId('e', edgeIds);
  edgeIds.add(firstEdgeId);
  const secondEdgeId = generateUniqueId('e', edgeIds);

  const firstLeg: DiagramEdge = {
    id: firstEdgeId,
    source: { ...targetEdge.source },
    target: { nodeId: tapId },
    routing: targetEdge.routing,
    orthHint: 'auto',
    waypoints: [],
    arrow: 'none',
    lineWidth: targetEdge.lineWidth,
    lineStyle: targetEdge.lineStyle,
    color: targetEdge.color,
  };

  const secondLeg: DiagramEdge = {
    id: secondEdgeId,
    source: { nodeId: tapId },
    target: { ...targetEdge.target },
    routing: targetEdge.routing,
    orthHint: targetEdge.orthHint,
    waypoints: [],
    arrow: targetEdge.arrow ?? '->',
    label: targetEdge.label,
    labelSide: targetEdge.labelSide,
    labelPos: targetEdge.labelPos,
    polaritySign: targetEdge.polaritySign,
    lineWidth: targetEdge.lineWidth,
    lineStyle: targetEdge.lineStyle,
    color: targetEdge.color,
    doc: targetEdge.doc,
  };

  const nextEdges = [...diagram.edges];
  nextEdges.splice(edgeIdx, 1, firstLeg, secondLeg);

  return {
    tapNode,
    diagram: {
      ...diagram,
      nodes: [...diagram.nodes, tapNode],
      edges: nextEdges,
    },
  };
}

/**
 * Computes evenly-spaced, grid-snapped MIMO port offsets for `count` ports on a block side.
 * E.g. grid=0.25:
 *   count=1 -> [0]
 *   count=2 -> [0.25, -0.25] (top to bottom for west/east)
 *   count=3 -> [0.5, 0, -0.5]
 *   count=4 -> [0.75, 0.25, -0.25, -0.75]
 */
export function computeGridAlignedPortOffsets(
  count: number,
  gridStepCm = 0.25
): number[] {
  if (count <= 0) return [];
  if (count === 1) return [0];

  const step = Math.max(gridStepCm, 0.25);
  // Ensure pairs sit symmetrically on exact multiples of `step`
  const pairSpacing = step * 2; // 0.5cm between adjacent ports, centered cleanly on 0.25cm half-steps!
  const halfSpan = ((count - 1) * pairSpacing) / 2;
  const offsets: number[] = [];
  for (let i = 0; i < count; i++) {
    // Top-to-bottom (descending Y for west/east)
    const raw = halfSpan - i * pairSpacing;
    offsets.push(snapToGrid(raw, step));
  }
  return offsets;
}

export function addMimoPortToNode(
  node: DiagramNode,
  side: CardinalSide,
  gridStepCm = 0.25,
  preferredPortId?: string
): { node: DiagramNode; addedPort: NodePortDef } {
  const existing = (node.ports ?? []).map((p) => ({ ...p }));
  const sameSide = existing
    .filter((p) => p.side === side)
    .sort((a, b) => b.offsetCm - a.offsetCm);
  const otherSides = existing.filter((p) => p.side !== side);

  const prefix =
    side === 'west'
      ? 'in'
      : side === 'east'
        ? 'out'
        : side === 'north'
          ? 'top'
          : 'bot';
  const usedPortIds = new Set(existing.map((p) => p.id));
  const portId =
    preferredPortId && !usedPortIds.has(preferredPortId)
      ? preferredPortId
      : generateUniqueId(prefix, usedPortIds);

  const addedPort: NodePortDef = {
    id: portId,
    side,
    offsetCm: 0,
  };
  const rawSameSide = [...sameSide, addedPort];
  const offsets = computeGridAlignedPortOffsets(
    rawSameSide.length,
    gridStepCm
  );
  const updatedSameSide = rawSameSide.map((p, idx) => ({
    ...p,
    offsetCm: offsets[idx],
  }));

  return {
    addedPort: updatedSameSide[updatedSameSide.length - 1],
    node: {
      ...node,
      ports: [...otherSides, ...updatedSameSide],
    },
  };
}

export function removeMimoPortFromNode(
  node: DiagramNode,
  portId: string,
  gridStepCm = 0.25
): { node: DiagramNode; removedPort?: NodePortDef } {
  const existing = node.ports ?? [];
  const removedPort = existing.find((p) => p.id === portId);
  if (!removedPort) {
    return { node };
  }

  const side = removedPort.side;
  const sameSideBefore = existing.filter((p) => p.side === side);
  const oldSideFloor = sameSideBefore.reduce(
    (max, p) => Math.max(max, Math.abs(p.offsetCm) * 2 + 0.5),
    0
  );

  const otherSides = existing
    .filter((p) => p.side !== side)
    .map((p) => ({ ...p }));
  const remainingSameSide = sameSideBefore
    .filter((p) => p.id !== portId)
    .sort((a, b) => b.offsetCm - a.offsetCm);

  const offsets = computeGridAlignedPortOffsets(
    remainingSameSide.length,
    gridStepCm
  );
  const updatedSameSide = remainingSameSide.map((p, idx) => ({
    ...p,
    offsetCm: offsets[idx],
  }));

  const newSideFloor = updatedSameSide.reduce(
    (max, p) => Math.max(max, Math.abs(p.offsetCm) * 2 + 0.5),
    0
  );

  const nextPorts = [...otherSides, ...updatedSameSide];
  let nextStyle = node.style ? { ...node.style } : undefined;

  if (node.sizeMode !== 'manual' && nextStyle) {
    const preset = NODE_PRESETS[node.kind];
    const circular = isCircularNodeKind(node.kind);
    const otherSidesVertFloor = otherSides
      .filter((p) => p.side === 'west' || p.side === 'east')
      .reduce((max, p) => Math.max(max, Math.abs(p.offsetCm) * 2 + 0.5), 0);
    const otherSidesHorizFloor = otherSides
      .filter((p) => p.side === 'north' || p.side === 'south')
      .reduce((max, p) => Math.max(max, Math.abs(p.offsetCm) * 2 + 0.5), 0);

    if (circular) {
      const oldAllFloor = Math.max(oldSideFloor, otherSidesVertFloor, otherSidesHorizFloor);
      const newAllFloor = Math.max(newSideFloor, otherSidesVertFloor, otherSidesHorizFloor);
      const targetDefault = Math.max(preset.defaultWidthCm, preset.defaultHeightCm);
      if (
        nextStyle.minWidthCm !== undefined &&
        nextStyle.minWidthCm <= oldAllFloor + 1e-3
      ) {
        if (newAllFloor > targetDefault + 1e-3) {
          nextStyle.minWidthCm = newAllFloor;
        } else {
          delete nextStyle.minWidthCm;
        }
      }
      if (
        nextStyle.minHeightCm !== undefined &&
        nextStyle.minHeightCm <= oldAllFloor + 1e-3
      ) {
        if (newAllFloor > targetDefault + 1e-3) {
          nextStyle.minHeightCm = newAllFloor;
        } else {
          delete nextStyle.minHeightCm;
        }
      }
    } else if (side === 'west' || side === 'east') {
      const targetFloor = Math.max(newSideFloor, otherSidesVertFloor);
      if (
        nextStyle.minHeightCm !== undefined &&
        nextStyle.minHeightCm <= oldSideFloor + 1e-3
      ) {
        if (targetFloor > preset.defaultHeightCm + 1e-3) {
          nextStyle.minHeightCm = targetFloor;
        } else {
          delete nextStyle.minHeightCm;
        }
      }
    } else {
      const targetFloor = Math.max(newSideFloor, otherSidesHorizFloor);
      if (
        nextStyle.minWidthCm !== undefined &&
        nextStyle.minWidthCm <= oldSideFloor + 1e-3
      ) {
        if (targetFloor > preset.defaultWidthCm + 1e-3) {
          nextStyle.minWidthCm = targetFloor;
        } else {
          delete nextStyle.minWidthCm;
        }
      }
    }

    if (Object.keys(nextStyle).length === 0) {
      nextStyle = undefined;
    }
  }

  return {
    removedPort,
    node: {
      ...node,
      ports: nextPorts.length > 0 ? nextPorts : undefined,
      style: nextStyle,
    },
  };
}

export function wrapNodesInSubsystem(
  diagram: DiagramDocument,
  memberIds: string[],
  caption: string,
  preferredGroupId?: string
): { diagram: DiagramDocument; groupNode: DiagramNode } {
  const validMembers = memberIds.filter((id) =>
    diagram.nodes.some((n) => n.id === id && n.id !== preferredGroupId)
  );
  const existingIds = new Set(diagram.nodes.map((n) => n.id));
  const groupId =
    preferredGroupId && !existingIds.has(preferredGroupId)
      ? preferredGroupId
      : generateUniqueId('group', existingIds);

  const groupNode: DiagramNode = {
    id: groupId,
    kind: 'group_fit',
    position: { x: 0, y: 0 },
    label: '',
    caption,
    captionPosition: 'above',
    fitTargets: validMembers,
  };

  return {
    groupNode,
    diagram: {
      ...diagram,
      nodes: [...diagram.nodes, groupNode],
    },
  };
}
