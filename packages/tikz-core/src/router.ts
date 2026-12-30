import {
  type CardinalSide,
  type CompassAnchor,
  type DiagramEdge,
  type DiagramNode,
  type EndpointRef,
  type PointCm,
  type SizeCm,
  getTransformedBoundingSizeCm,
  inverseTransformCardinalSide,
  snapToGrid,
  transformCardinalSide,
  transformLocalPointCm,
} from './model.js';
import { getNodeDimensionsCm, isCircularNodeKind } from './presets.js';

export interface FitBoundsCm {
  x: number;
  y: number;
  widthCm: number;
  heightCm: number;
}

export type MeasuredNodeLabelMap = Record<string, SizeCm>;

export function computeFitBounds(
  fitNode: DiagramNode,
  allNodes: DiagramNode[],
  paddingCm = 0.35,
  measuredLabels?: MeasuredNodeLabelMap,
  visited = new Set<string>()
): FitBoundsCm | null {
  if (!fitNode.fitTargets || fitNode.fitTargets.length === 0) return null;
  if (visited.has(fitNode.id)) return null;
  visited.add(fitNode.id);

  const byId = new Map(allNodes.map((n) => [n.id, n]));
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let count = 0;

  for (const targetId of fitNode.fitTargets) {
    const member = byId.get(targetId);
    if (!member) continue;
    if (member.kind === 'group_fit') {
      const sub = computeFitBounds(
        member,
        allNodes,
        paddingCm,
        measuredLabels,
        visited
      );
      if (!sub) continue;
      minX = Math.min(minX, sub.x - sub.widthCm / 2);
      maxX = Math.max(maxX, sub.x + sub.widthCm / 2);
      minY = Math.min(minY, sub.y - sub.heightCm / 2);
      maxY = Math.max(maxY, sub.y + sub.heightCm / 2);
      count++;
    } else {
      const memberBox = getNodeBoxCm(member, allNodes, measuredLabels);
      minX = Math.min(minX, memberBox.x - memberBox.widthCm / 2);
      maxX = Math.max(maxX, memberBox.x + memberBox.widthCm / 2);
      minY = Math.min(minY, memberBox.y - memberBox.heightCm / 2);
      maxY = Math.max(maxY, memberBox.y + memberBox.heightCm / 2);
      count++;
    }
  }

  if (count === 0) return null;
  minX -= paddingCm;
  maxX += paddingCm;
  minY -= paddingCm;
  maxY += paddingCm;

  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    widthCm: maxX - minX,
    heightCm: maxY - minY,
  };
}

export function getNodeBoxCm(
  node: DiagramNode,
  allNodes: DiagramNode[],
  measuredLabels?: MeasuredNodeLabelMap
): FitBoundsCm {
  if (node.kind === 'group_fit') {
    const fit = computeFitBounds(node, allNodes, 0.35, measuredLabels);
    if (fit) return fit;
  }
  const localDims = getNodeDimensionsCm(node, measuredLabels?.[node.id]);
  const worldDims = getTransformedBoundingSizeCm(localDims, node.rotationDeg);
  return {
    x: node.position.x,
    y: node.position.y,
    widthCm: worldDims.widthCm,
    heightCm: worldDims.heightCm,
  };
}

export function inferDefaultAnchor(
  fromBox: FitBoundsCm,
  toBox: FitBoundsCm,
  isSource: boolean
): CompassAnchor {
  const dx = toBox.x - fromBox.x;
  const dy = toBox.y - fromBox.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx >= 0) return isSource ? 'east' : 'west';
    return isSource ? 'west' : 'east';
  }
  if (dy >= 0) return isSource ? 'north' : 'south';
  return isSource ? 'south' : 'north';
}

export function anchorToCardinal(anchor: CompassAnchor): CardinalSide {
  switch (anchor) {
    case 'north':
    case 'north east':
    case 'north west':
      return 'north';
    case 'south':
    case 'south east':
    case 'south west':
      return 'south';
    case 'west':
      return 'west';
    case 'east':
    case 'center':
    default:
      return 'east';
  }
}

function localAnchorOffset(
  anchor: CompassAnchor,
  hw: number,
  hh: number,
  diag: number
): PointCm {
  switch (anchor) {
    case 'north':
      return { x: 0, y: hh };
    case 'south':
      return { x: 0, y: -hh };
    case 'east':
      return { x: hw, y: 0 };
    case 'west':
      return { x: -hw, y: 0 };
    case 'north east':
      return { x: hw * diag, y: hh * diag };
    case 'north west':
      return { x: -hw * diag, y: hh * diag };
    case 'south east':
      return { x: hw * diag, y: -hh * diag };
    case 'south west':
      return { x: -hw * diag, y: -hh * diag };
    case 'center':
    default:
      return { x: 0, y: 0 };
  }
}

export function resolveEndpointPosition(
  node: DiagramNode,
  ref: EndpointRef,
  otherNode: DiagramNode | undefined,
  isSource: boolean,
  allNodes: DiagramNode[],
  measuredLabels?: MeasuredNodeLabelMap
): { point: PointCm; anchor: CompassAnchor; normal: CardinalSide } {
  const localDims =
    node.kind === 'group_fit'
      ? getNodeBoxCm(node, allNodes, measuredLabels)
      : getNodeDimensionsCm(node, measuredLabels?.[node.id]);
  const center =
    node.kind === 'group_fit'
      ? {
          x: (localDims as FitBoundsCm).x,
          y: (localDims as FitBoundsCm).y,
        }
      : node.position;
  const hw = localDims.widthCm / 2;
  const hh = localDims.heightCm / 2;
  const isCircular = isCircularNodeKind(node.kind);
  const diag = isCircular ? Math.SQRT1_2 : 1;

  if (ref.portId && node.ports) {
    const port = node.ports.find((p) => p.id === ref.portId);
    if (port) {
      const anchor: CompassAnchor = port.side;
      const baseLocal = localAnchorOffset(anchor, hw, hh, diag);
      const portDx = port.side === 'north' || port.side === 'south' ? port.offsetCm : 0;
      const portDy = port.side === 'west' || port.side === 'east' ? port.offsetCm : 0;
      const worldDelta = transformLocalPointCm(
        { x: baseLocal.x + portDx, y: baseLocal.y + portDy },
        node
      );
      return {
        point: {
          x: Number((center.x + worldDelta.x).toFixed(4)),
          y: Number((center.y + worldDelta.y).toFixed(4)),
        },
        anchor,
        normal: transformCardinalSide(port.side, node),
      };
    }
  }

  let anchor: CompassAnchor = ref.anchor ?? 'center';
  if (!ref.anchor) {
    if (node.kind === 'tap') {
      anchor = 'center';
    } else if (otherNode) {
      const box = getNodeBoxCm(node, allNodes, measuredLabels);
      const otherBox = getNodeBoxCm(otherNode, allNodes, measuredLabels);
      const worldSide = anchorToCardinal(
        inferDefaultAnchor(
          isSource ? box : otherBox,
          isSource ? otherBox : box,
          isSource
        )
      );
      anchor = inverseTransformCardinalSide(worldSide, node);
    } else {
      anchor = inverseTransformCardinalSide(isSource ? 'east' : 'west', node);
    }
  }

  const baseLocal = localAnchorOffset(anchor, hw, hh, diag);
  const worldDelta =
    node.kind === 'group_fit'
      ? baseLocal
      : transformLocalPointCm(baseLocal, node);
  const xshift = ref.xshiftCm ?? 0;
  const yshift = ref.yshiftCm ?? 0;
  const localNormal = anchorToCardinal(anchor);
  const worldNormal =
    node.kind === 'group_fit'
      ? localNormal
      : transformCardinalSide(localNormal, node);

  return {
    point: {
      x: Number((center.x + worldDelta.x + xshift).toFixed(4)),
      y: Number((center.y + worldDelta.y + yshift).toFixed(4)),
    },
    anchor,
    normal: worldNormal,
  };
}

function boxBounds(box: FitBoundsCm) {
  return {
    left: box.x - box.widthCm / 2,
    right: box.x + box.widthCm / 2,
    bottom: box.y - box.heightCm / 2,
    top: box.y + box.heightCm / 2,
  };
}

function intervalsOverlap(a1: number, a2: number, b1: number, b2: number, eps = 1e-3): boolean {
  const loA = Math.min(a1, a2);
  const hiA = Math.max(a1, a2);
  const loB = Math.min(b1, b2);
  const hiB = Math.max(b1, b2);
  return hiA > loB + eps && hiB > loA + eps;
}

function segHitsBoxVert(
  x: number,
  y1: number,
  y2: number,
  box: FitBoundsCm,
  margin = 0.05
): boolean {
  const b = boxBounds(box);
  return (
    x > b.left - margin &&
    x < b.right + margin &&
    intervalsOverlap(y1, y2, b.bottom - margin, b.top + margin)
  );
}

function segHitsBoxHoriz(
  y: number,
  x1: number,
  x2: number,
  box: FitBoundsCm,
  margin = 0.05
): boolean {
  const b = boxBounds(box);
  return (
    y > b.bottom - margin &&
    y < b.top + margin &&
    intervalsOverlap(x1, x2, b.left - margin, b.right + margin)
  );
}

export function computeEdgePoints(
  edge: DiagramEdge,
  nodes: DiagramNode[],
  gridStepCm = 0.25,
  measuredLabels?: MeasuredNodeLabelMap
): PointCm[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const srcNode = byId.get(edge.source.nodeId);
  const tgtNode = byId.get(edge.target.nodeId);
  if (!srcNode || !tgtNode) return [];

  const src = resolveEndpointPosition(
    srcNode,
    edge.source,
    tgtNode,
    true,
    nodes,
    measuredLabels
  );
  const tgt = resolveEndpointPosition(
    tgtNode,
    edge.target,
    srcNode,
    false,
    nodes,
    measuredLabels
  );

  if (edge.routing === 'straight') {
    return [src.point, ...edge.waypoints, tgt.point];
  }

  if (edge.routing === 'curved') {
    const bend = edge.bendDeg ?? 25;
    const mx = (src.point.x + tgt.point.x) / 2;
    const my = (src.point.y + tgt.point.y) / 2;
    const dx = tgt.point.x - src.point.x;
    const dy = tgt.point.y - src.point.y;
    const len = Math.hypot(dx, dy) || 1;
    const offset = Math.tan((bend * Math.PI) / 180 / 2) * (len / 2);
    const nx = -dy / len;
    const ny = dx / len;
    return [
      src.point,
      {
        x: Number((mx + nx * offset).toFixed(4)),
        y: Number((my + ny * offset).toFixed(4)),
      },
      tgt.point,
    ];
  }

  if (edge.waypoints.length > 0) {
    return expandWaypointsOrthogonally(
      src.point,
      edge.waypoints,
      tgt.point,
      src.normal,
      tgt.normal,
      edge.orthHint
    );
  }

  if (edge.orthHint === '|-') {
    return simplifyOrthogonal([
      src.point,
      { x: src.point.x, y: tgt.point.y },
      tgt.point,
    ]);
  }
  if (edge.orthHint === '-|') {
    return simplifyOrthogonal([
      src.point,
      { x: tgt.point.x, y: src.point.y },
      tgt.point,
    ]);
  }

  const grid = gridStepCm > 0 ? gridStepCm : 0.25;
  const stub = Math.max(grid, 0.5);
  const srcBox = getNodeBoxCm(srcNode, nodes, measuredLabels);
  const tgtBox = getNodeBoxCm(tgtNode, nodes, measuredLabels);
  const sb = boxBounds(srcBox);
  const tb = boxBounds(tgtBox);

  const dx = tgt.point.x - src.point.x;
  const dy = tgt.point.y - src.point.y;
  const srcIsTap = srcNode.kind === 'tap';
  const tgtIsTap = tgtNode.kind === 'tap';

  // Straight-line shortcuts only when both ports face each other (or are tap dots)
  if (Math.abs(dy) < 1e-3) {
    const srcToward =
      srcIsTap || (src.normal === 'east' && dx >= -1e-3) || (src.normal === 'west' && dx <= 1e-3);
    const tgtToward =
      tgtIsTap || (tgt.normal === 'west' && dx >= -1e-3) || (tgt.normal === 'east' && dx <= 1e-3);
    if (srcToward && tgtToward) {
      return [src.point, tgt.point];
    }
  }
  if (Math.abs(dx) < 1e-3) {
    const srcToward =
      srcIsTap || (src.normal === 'north' && dy >= -1e-3) || (src.normal === 'south' && dy <= 1e-3);
    const tgtToward =
      tgtIsTap || (tgt.normal === 'south' && dy >= -1e-3) || (tgt.normal === 'north' && dy <= 1e-3);
    if (srcToward && tgtToward) {
      return [src.point, tgt.point];
    }
  }

  const srcHoriz = src.normal === 'east' || src.normal === 'west';
  const tgtHoriz = tgt.normal === 'east' || tgt.normal === 'west';

  if (srcHoriz && !tgtHoriz) {
    const srcOk =
      srcIsTap ||
      (src.normal === 'east' && dx >= -1e-3) ||
      (src.normal === 'west' && dx <= 1e-3);
    const tgtOk =
      tgtIsTap ||
      (tgt.normal === 'north' && dy <= 1e-3) ||
      (tgt.normal === 'south' && dy >= -1e-3);
    if (srcOk && tgtOk) {
      return simplifyOrthogonal([
        src.point,
        { x: tgt.point.x, y: src.point.y },
        tgt.point,
      ]);
    }
    let outX = snapToGrid(
      src.point.x + (src.normal === 'east' ? stub : -stub),
      grid
    );
    let inY = snapToGrid(
      tgt.point.y + (tgt.normal === 'north' ? stub : -stub),
      grid
    );
    if (segHitsBoxVert(outX, src.point.y, inY, tgtBox)) {
      const distL = Math.abs(outX - (tb.left - stub));
      const distR = Math.abs(outX - (tb.right + stub));
      outX = snapToGrid(distL <= distR ? tb.left - stub : tb.right + stub, grid);
    }
    if (segHitsBoxHoriz(inY, outX, tgt.point.x, srcBox)) {
      const distB = Math.abs(inY - (sb.bottom - stub));
      const distT = Math.abs(inY - (sb.top + stub));
      inY = snapToGrid(distB <= distT ? sb.bottom - stub : sb.top + stub, grid);
    }
    return simplifyOrthogonal([
      src.point,
      { x: outX, y: src.point.y },
      { x: outX, y: inY },
      { x: tgt.point.x, y: inY },
      tgt.point,
    ]);
  }

  if (!srcHoriz && tgtHoriz) {
    const srcOk =
      srcIsTap ||
      (src.normal === 'north' && dy >= -1e-3) ||
      (src.normal === 'south' && dy <= 1e-3);
    const tgtOk =
      tgtIsTap ||
      (tgt.normal === 'west' && dx >= -1e-3) ||
      (tgt.normal === 'east' && dx <= 1e-3);
    if (srcOk && tgtOk) {
      return simplifyOrthogonal([
        src.point,
        { x: src.point.x, y: tgt.point.y },
        tgt.point,
      ]);
    }
    let outY = snapToGrid(
      src.point.y + (src.normal === 'north' ? stub : -stub),
      grid
    );
    let inX = snapToGrid(
      tgt.point.x + (tgt.normal === 'east' ? stub : -stub),
      grid
    );
    if (segHitsBoxHoriz(outY, src.point.x, inX, tgtBox)) {
      const distB = Math.abs(outY - (tb.bottom - stub));
      const distT = Math.abs(outY - (tb.top + stub));
      outY = snapToGrid(distB <= distT ? tb.bottom - stub : tb.top + stub, grid);
    }
    if (segHitsBoxVert(inX, outY, tgt.point.y, srcBox)) {
      const distL = Math.abs(inX - (sb.left - stub));
      const distR = Math.abs(inX - (sb.right + stub));
      inX = snapToGrid(distL <= distR ? sb.left - stub : sb.right + stub, grid);
    }
    return simplifyOrthogonal([
      src.point,
      { x: src.point.x, y: outY },
      { x: inX, y: outY },
      { x: inX, y: tgt.point.y },
      tgt.point,
    ]);
  }

  if (srcHoriz && tgtHoriz) {
    const forwardEast = src.normal === 'east' && tgt.normal === 'west' && dx > 0.05;
    const forwardWest = src.normal === 'west' && tgt.normal === 'east' && dx < -0.05;
    if (forwardEast || forwardWest) {
      const midX = snapToGrid((src.point.x + tgt.point.x) / 2, grid);
      return simplifyOrthogonal([
        src.point,
        { x: midX, y: src.point.y },
        { x: midX, y: tgt.point.y },
        tgt.point,
      ]);
    }

    // Same-side C-bracket (east -> east or west -> west)
    if (src.normal === tgt.normal) {
      const sideX = snapToGrid(
        src.normal === 'east'
          ? Math.max(src.point.x, tgt.point.x) + stub
          : Math.min(src.point.x, tgt.point.x) - stub,
        grid
      );
      return simplifyOrthogonal([
        src.point,
        { x: sideX, y: src.point.y },
        { x: sideX, y: tgt.point.y },
        tgt.point,
      ]);
    }

    // Backward opposite (e.g. feedback east -> west with dx <= 0.05)
    const outX = snapToGrid(
      src.point.x + (src.normal === 'east' ? stub : -stub),
      grid
    );
    const inX = snapToGrid(
      tgt.point.x + (tgt.normal === 'west' ? -stub : stub),
      grid
    );
    let routeY: number;
    if (sb.bottom > tb.top + 0.35) {
      routeY = snapToGrid((sb.bottom + tb.top) / 2, grid);
    } else if (tb.bottom > sb.top + 0.35) {
      routeY = snapToGrid((tb.bottom + sb.top) / 2, grid);
    } else if (!edge.isFeedback && src.point.y + tgt.point.y > srcBox.y + tgtBox.y) {
      routeY = snapToGrid(Math.max(sb.top, tb.top) + stub, grid);
    } else {
      routeY = snapToGrid(Math.min(sb.bottom, tb.bottom) - stub, grid);
    }
    return simplifyOrthogonal([
      src.point,
      { x: outX, y: src.point.y },
      { x: outX, y: routeY },
      { x: inX, y: routeY },
      { x: inX, y: tgt.point.y },
      tgt.point,
    ]);
  }

  // Both vertical (!srcHoriz && !tgtHoriz)
  const forwardNorth = src.normal === 'north' && tgt.normal === 'south' && dy > 0.05;
  const forwardSouth = src.normal === 'south' && tgt.normal === 'north' && dy < -0.05;
  if (forwardNorth || forwardSouth) {
    const midY = snapToGrid((src.point.y + tgt.point.y) / 2, grid);
    return simplifyOrthogonal([
      src.point,
      { x: src.point.x, y: midY },
      { x: tgt.point.x, y: midY },
      tgt.point,
    ]);
  }

  // Same-side C-bracket (north -> north or south -> south)
  if (src.normal === tgt.normal) {
    const sideY = snapToGrid(
      src.normal === 'north'
        ? Math.max(src.point.y, tgt.point.y) + stub
        : Math.min(src.point.y, tgt.point.y) - stub,
      grid
    );
    return simplifyOrthogonal([
      src.point,
      { x: src.point.x, y: sideY },
      { x: tgt.point.x, y: sideY },
      tgt.point,
    ]);
  }

  // Backward opposite vertical
  const outY = snapToGrid(
    src.point.y + (src.normal === 'north' ? stub : -stub),
    grid
  );
  const inY = snapToGrid(
    tgt.point.y + (tgt.normal === 'south' ? -stub : stub),
    grid
  );
  let routeX: number;
  if (sb.left > tb.right + 0.35) {
    routeX = snapToGrid((sb.left + tb.right) / 2, grid);
  } else if (tb.left > sb.right + 0.35) {
    routeX = snapToGrid((tb.left + sb.right) / 2, grid);
  } else if (src.point.x + tgt.point.x >= srcBox.x + tgtBox.x) {
    routeX = snapToGrid(Math.max(sb.right, tb.right) + stub, grid);
  } else {
    routeX = snapToGrid(Math.min(sb.left, tb.left) - stub, grid);
  }
  return simplifyOrthogonal([
    src.point,
    { x: src.point.x, y: outY },
    { x: routeX, y: outY },
    { x: routeX, y: inY },
    { x: tgt.point.x, y: inY },
    tgt.point,
  ]);
}

function expandWaypointsOrthogonally(
  start: PointCm,
  waypoints: PointCm[],
  end: PointCm,
  srcNormal: CardinalSide,
  tgtNormal: CardinalSide,
  orthHint?: '|-' | '-|' | 'auto'
): PointCm[] {
  const raw = [start, ...waypoints, end];
  const out: PointCm[] = [raw[0]];
  let lastDir: 'H' | 'V' | null = null;

  for (let i = 1; i < raw.length; i++) {
    const prev = out[out.length - 1];
    const next = raw[i];
    const alignedX = Math.abs(prev.x - next.x) < 1e-3;
    const alignedY = Math.abs(prev.y - next.y) < 1e-3;
    if (!alignedX && !alignedY) {
      let horizFirst: boolean;
      if (i === 1 && raw.length > 2) {
        horizFirst = srcNormal === 'east' || srcNormal === 'west';
      } else if (i === raw.length - 1) {
        if (orthHint === '-|') {
          horizFirst = true;
        } else if (orthHint === '|-') {
          horizFirst = false;
        } else {
          // Arrive horizontally if target normal is east/west (vertical first then horizontal)
          const tgtHoriz = tgtNormal === 'east' || tgtNormal === 'west';
          horizFirst = !tgtHoriz;
        }
      } else if (lastDir !== null) {
        horizFirst = lastDir === 'V';
      } else {
        horizFirst = srcNormal === 'east' || srcNormal === 'west';
      }

      if (horizFirst) {
        out.push({ x: next.x, y: prev.y });
        lastDir = 'V';
      } else {
        out.push({ x: prev.x, y: next.y });
        lastDir = 'H';
      }
    } else if (alignedX && !alignedY) {
      lastDir = 'V';
    } else if (alignedY && !alignedX) {
      lastDir = 'H';
    }
    out.push(next);
  }

  return simplifyOrthogonal(out);
}

export function simplifyOrthogonal(points: PointCm[]): PointCm[] {
  if (points.length <= 2) return points;
  let current = points.slice();
  let changed = true;

  while (changed) {
    changed = false;
    const dedup: PointCm[] = [current[0]];
    for (let i = 1; i < current.length; i++) {
      const prev = dedup[dedup.length - 1];
      const cur = current[i];
      if (Math.hypot(cur.x - prev.x, cur.y - prev.y) > 1e-4) {
        dedup.push(cur);
      } else {
        changed = true;
      }
    }
    if (dedup.length <= 2) return dedup;

    const simplified: PointCm[] = [dedup[0]];
    for (let i = 1; i < dedup.length - 1; i++) {
      const a = simplified[simplified.length - 1];
      const b = dedup[i];
      const c = dedup[i + 1];
      const collinearX = Math.abs(a.x - b.x) < 1e-3 && Math.abs(b.x - c.x) < 1e-3;
      const collinearY = Math.abs(a.y - b.y) < 1e-3 && Math.abs(b.y - c.y) < 1e-3;
      if (collinearX || collinearY) {
        changed = true;
      } else {
        simplified.push(b);
      }
    }
    simplified.push(dedup[dedup.length - 1]);
    current = simplified;
    if (current.length <= 2) return current;
  }

  return current;
}

export function dragOrthogonalSegmentFromPoints(
  initialPts: PointCm[],
  segmentIndex: number,
  newCoordCm: number,
  gridStepCm = 0.25,
  srcNormal?: CardinalSide,
  tgtNormal?: CardinalSide,
  srcIsTap = false,
  tgtIsTap = false
): PointCm[] {
  if (
    initialPts.length < 2 ||
    segmentIndex < 0 ||
    segmentIndex >= initialPts.length - 1
  ) {
    return initialPts.length > 2 ? initialPts.slice(1, -1) : [];
  }

  const pts = initialPts.map((p) => ({ ...p }));
  const snapped = snapToGrid(newCoordCm, gridStepCm);
  const a = pts[segmentIndex];
  const b = pts[segmentIndex + 1];
  const isHoriz = Math.abs(a.y - b.y) <= Math.abs(a.x - b.x);
  const stub = Math.max(gridStepCm > 0 ? gridStepCm : 0.25, 0.25);

  const srcParallel =
    !srcIsTap &&
    srcNormal !== undefined &&
    (isHoriz
      ? srcNormal === 'east' || srcNormal === 'west'
      : srcNormal === 'north' || srcNormal === 'south');
  const tgtParallel =
    !tgtIsTap &&
    tgtNormal !== undefined &&
    (isHoriz
      ? tgtNormal === 'east' || tgtNormal === 'west'
      : tgtNormal === 'north' || tgtNormal === 'south');

  if (pts.length === 2) {
    const constCoord = isHoriz ? a.y : a.x;
    if (Math.abs(snapped - constCoord) < 1e-3) {
      return [];
    }
    const len = isHoriz ? Math.abs(b.x - a.x) : Math.abs(b.y - a.y);
    const useStubs = len >= 2.5 * stub;
    if (isHoriz) {
      const dir = b.x >= a.x ? 1 : -1;
      const sx = useStubs && srcParallel ? snapToGrid(a.x + dir * stub, gridStepCm) : a.x;
      const ex = useStubs && tgtParallel ? snapToGrid(b.x - dir * stub, gridStepCm) : b.x;
      return simplifyOrthogonal([
        a,
        { x: sx, y: a.y },
        { x: sx, y: snapped },
        { x: ex, y: snapped },
        { x: ex, y: b.y },
        b,
      ]).slice(1, -1);
    } else {
      const dir = b.y >= a.y ? 1 : -1;
      const sy = useStubs && srcParallel ? snapToGrid(a.y + dir * stub, gridStepCm) : a.y;
      const ey = useStubs && tgtParallel ? snapToGrid(b.y - dir * stub, gridStepCm) : b.y;
      return simplifyOrthogonal([
        a,
        { x: a.x, y: sy },
        { x: snapped, y: sy },
        { x: snapped, y: ey },
        { x: b.x, y: ey },
        b,
      ]).slice(1, -1);
    }
  }

  if (isHoriz) {
    if (segmentIndex === 0) {
      const dir = b.x >= a.x ? 1 : -1;
      const useStub = srcParallel && Math.abs(b.x - a.x) >= 1.5 * stub;
      const sx = useStub ? snapToGrid(a.x + dir * stub, gridStepCm) : a.x;
      pts[1].y = snapped;
      if (useStub) {
        pts.splice(1, 0, { x: sx, y: a.y }, { x: sx, y: snapped });
      } else {
        pts.splice(1, 0, { x: a.x, y: snapped });
      }
    } else if (segmentIndex === pts.length - 2) {
      const dir = b.x >= a.x ? 1 : -1;
      const useStub = tgtParallel && Math.abs(b.x - a.x) >= 1.5 * stub;
      const ex = useStub ? snapToGrid(b.x - dir * stub, gridStepCm) : b.x;
      pts[segmentIndex].y = snapped;
      if (useStub) {
        pts.splice(segmentIndex + 1, 0, { x: ex, y: snapped }, { x: ex, y: b.y });
      } else {
        pts.splice(segmentIndex + 1, 0, { x: b.x, y: snapped });
      }
    } else {
      pts[segmentIndex].y = snapped;
      pts[segmentIndex + 1].y = snapped;
    }
  } else {
    if (segmentIndex === 0) {
      const dir = b.y >= a.y ? 1 : -1;
      const useStub = srcParallel && Math.abs(b.y - a.y) >= 1.5 * stub;
      const sy = useStub ? snapToGrid(a.y + dir * stub, gridStepCm) : a.y;
      pts[1].x = snapped;
      if (useStub) {
        pts.splice(1, 0, { x: a.x, y: sy }, { x: snapped, y: sy });
      } else {
        pts.splice(1, 0, { x: snapped, y: a.y });
      }
    } else if (segmentIndex === pts.length - 2) {
      const dir = b.y >= a.y ? 1 : -1;
      const useStub = tgtParallel && Math.abs(b.y - a.y) >= 1.5 * stub;
      const ey = useStub ? snapToGrid(b.y - dir * stub, gridStepCm) : b.y;
      pts[segmentIndex].x = snapped;
      if (useStub) {
        pts.splice(segmentIndex + 1, 0, { x: snapped, y: ey }, { x: b.x, y: ey });
      } else {
        pts.splice(segmentIndex + 1, 0, { x: snapped, y: b.y });
      }
    } else {
      pts[segmentIndex].x = snapped;
      pts[segmentIndex + 1].x = snapped;
    }
  }

  return simplifyOrthogonal(pts).slice(1, -1);
}

export function dragOrthogonalSegment(
  edge: DiagramEdge,
  nodes: DiagramNode[],
  segmentIndex: number,
  newCoordCm: number,
  gridStepCm = 0.25,
  measuredLabels?: MeasuredNodeLabelMap
): PointCm[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const srcNode = byId.get(edge.source.nodeId);
  const tgtNode = byId.get(edge.target.nodeId);
  const pts = computeEdgePoints(edge, nodes, gridStepCm, measuredLabels);
  const srcNormal = srcNode
    ? resolveEndpointPosition(srcNode, edge.source, tgtNode, true, nodes, measuredLabels).normal
    : undefined;
  const tgtNormal = tgtNode
    ? resolveEndpointPosition(tgtNode, edge.target, srcNode, false, nodes, measuredLabels).normal
    : undefined;

  return dragOrthogonalSegmentFromPoints(
    pts,
    segmentIndex,
    newCoordCm,
    gridStepCm,
    srcNormal,
    tgtNormal,
    srcNode?.kind === 'tap',
    tgtNode?.kind === 'tap'
  );
}
