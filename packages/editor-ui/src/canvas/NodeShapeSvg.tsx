import React, { useCallback } from 'react';
import {
  type CardinalSide,
  type CompassAnchor,
  type DiagramNode,
  type EndpointRef,
  type MeasuredNodeLabelMap,
  NODE_PRESETS,
  type SizeCm,
  TIKZ_TOTAL_PAD_CM,
  getNodeBoxCm,
  getNodeDimensionsCm,
  getNodeFontPt,
  hasNodeTransform,
  isCircularNodeKind,
  isTriangleNodeKind,
  normalizeRotationDeg,
  transformLocalPointCm,
} from '@tikz-studio/tikz-core';
import { CM_TO_PX, KatexLabel } from '../components/KatexLabel.js';
import { resolveXcolorToCss } from '../utils/xcolor.js';

export { CM_TO_PX };

export type ResizeHandleDir =
  | 'nw'
  | 'n'
  | 'ne'
  | 'e'
  | 'se'
  | 's'
  | 'sw'
  | 'w';

export function tikzToScreen(xCm: number, yCm: number): { x: number; y: number } {
  return {
    x: xCm * CM_TO_PX,
    y: -yCm * CM_TO_PX,
  };
}

export function screenToTikz(xPx: number, yPx: number): { x: number; y: number } {
  return {
    x: xPx / CM_TO_PX,
    y: -yPx / CM_TO_PX,
  };
}

function strokeWidthPx(lw?: DiagramNode['style']): number {
  switch (lw?.lineWidth) {
    case 'thin':
      return 1.1;
    case 'semithick':
      return 1.5;
    case 'very thick':
      return 2.7;
    case 'thick':
    default:
      return 1.9;
  }
}

function dashArrayFor(style?: 'solid' | 'dashed' | 'dotted'): string | undefined {
  if (style === 'dashed') return '6 4';
  if (style === 'dotted') return '2 3';
  return undefined;
}

const RESIZE_HANDLES: Array<{
  dir: ResizeHandleDir;
  fx: -1 | 0 | 1;
  fy: -1 | 0 | 1;
  cursor: string;
}> = [
  { dir: 'nw', fx: -1, fy: -1, cursor: 'nwse-resize' },
  { dir: 'n', fx: 0, fy: -1, cursor: 'ns-resize' },
  { dir: 'ne', fx: 1, fy: -1, cursor: 'nesw-resize' },
  { dir: 'e', fx: 1, fy: 0, cursor: 'ew-resize' },
  { dir: 'se', fx: 1, fy: 1, cursor: 'nwse-resize' },
  { dir: 's', fx: 0, fy: 1, cursor: 'ns-resize' },
  { dir: 'sw', fx: -1, fy: 1, cursor: 'nesw-resize' },
  { dir: 'w', fx: -1, fy: 0, cursor: 'ew-resize' },
];

interface NodeShapeSvgProps {
  node: DiagramNode;
  allNodes: DiagramNode[];
  measuredLabels: MeasuredNodeLabelMap;
  selected: boolean;
  showResizeHandles: boolean;
  darkCanvas: boolean;
  katexMacros: Record<string, string>;
  showPorts: boolean;
  isDraggingNonPort?: boolean;
  isPortDragging?: boolean;
  simMode?: boolean;
  simUnassignedEndpoints?: Set<string>;
  antennaLinkDir?: 'in' | 'out';
  onMeasuredLabel?: (nodeId: string, size: SizeCm) => void;
  onMouseDownNode: (e: React.MouseEvent, node: DiagramNode) => void;
  onDoubleClickNode: (e: React.MouseEvent, node: DiagramNode) => void;
  onStartPortDrag: (e: React.MouseEvent, endpoint: EndpointRef) => void;
  onCompletePortDrop: (e: React.MouseEvent, endpoint: EndpointRef) => void;
  onStartResize?: (
    e: React.MouseEvent,
    node: DiagramNode,
    dir: ResizeHandleDir
  ) => void;
  onResetAutoscale?: (node: DiagramNode) => void;
}

export const NodeShapeSvg: React.FC<NodeShapeSvgProps> = ({
  node,
  allNodes,
  measuredLabels,
  selected,
  showResizeHandles,
  darkCanvas,
  katexMacros,
  showPorts,
  isDraggingNonPort = false,
  isPortDragging = false,
  simMode = false,
  simUnassignedEndpoints,
  antennaLinkDir,
  onMeasuredLabel,
  onMouseDownNode,
  onDoubleClickNode,
  onStartPortDrag,
  onCompletePortDrop,
  onStartResize,
  onResetAutoscale,
}) => {
  const worldBox = getNodeBoxCm(node, allNodes, measuredLabels);
  const localDims =
    node.kind === 'group_fit'
      ? { widthCm: worldBox.widthCm, heightCm: worldBox.heightCm }
      : getNodeDimensionsCm(node, measuredLabels[node.id]);
  const center = tikzToScreen(worldBox.x, worldBox.y);
  const w = localDims.widthCm * CM_TO_PX;
  const h = localDims.heightCm * CM_TO_PX;
  const hw = w / 2;
  const hh = h / 2;
  const worldW = worldBox.widthCm * CM_TO_PX;
  const worldH = worldBox.heightCm * CM_TO_PX;
  const worldHw = worldW / 2;
  const worldHh = worldH / 2;

  const rotDeg = normalizeRotationDeg(node.rotationDeg);
  const shapeTransform = hasNodeTransform(node)
    ? `rotate(${-rotDeg}) scale(${node.flipX ? -1 : 1}, ${node.flipY ? -1 : 1})`
    : undefined;

  const preset = NODE_PRESETS[node.kind];
  const isManual =
    node.sizeMode === 'manual' || node.style?.textWidthCm !== undefined;

  const defaultInk = darkCanvas ? '#f4f4f5' : '#18181b';
  const defaultSurface = darkCanvas ? '#27272a' : '#ffffff';
  const axisStroke = darkCanvas ? '#71717a' : '#a1a1aa';
  const stroke = resolveXcolorToCss(
    node.style?.draw,
    node.kind === 'group_fit'
      ? darkCanvas
        ? '#a1a1aa'
        : '#52525b'
      : defaultInk
  );
  const fill = resolveXcolorToCss(
    node.style?.fill,
    node.kind === 'group_fit' ||
      node.kind === 'io' ||
      node.kind === 'text' ||
      node.kind === 'antenna'
      ? 'transparent'
      : node.kind === 'mux' || node.kind === 'demux' || node.kind === 'tap'
        ? defaultInk
        : defaultSurface
  );
  const sw = strokeWidthPx(node.style);
  const dash =
    node.kind === 'group_fit'
      ? dashArrayFor(node.style?.lineStyle ?? 'dashed')
      : dashArrayFor(node.style?.lineStyle);

  // Port handles
  const handles: Array<{
    key: string;
    dx: number;
    dy: number;
    outX: number;
    outY: number;
    endpointKey: string;
    portLabel?: string;
    endpoint: EndpointRef;
    title: string;
  }> = [];

  const LOCAL_NORMALS: Record<CardinalSide, { x: number; y: number }> = {
    west: { x: -1, y: 0 },
    east: { x: 1, y: 0 },
    north: { x: 0, y: 1 },
    south: { x: 0, y: -1 },
  };

  if (node.kind === 'tap') {
    if (isPortDragging) {
      handles.push({
        key: 'center',
        dx: 0,
        dy: 0,
        outX: 1,
        outY: 0,
        endpointKey: 'center',
        endpoint: { nodeId: node.id },
        title: `${node.id} (branch)`,
      });
    } else {
      const tapHandleDist = 14;
      const dirs: Array<{ key: string; dx: number; dy: number; ox: number; oy: number }> = [
        { key: 'west', dx: -tapHandleDist, dy: 0, ox: -1, oy: 0 },
        { key: 'east', dx: tapHandleDist, dy: 0, ox: 1, oy: 0 },
        { key: 'north', dx: 0, dy: -tapHandleDist, ox: 0, oy: -1 },
        { key: 'south', dx: 0, dy: tapHandleDist, ox: 0, oy: 1 },
      ];
      for (const d of dirs) {
        handles.push({
          key: d.key,
          dx: d.dx,
          dy: d.dy,
          outX: d.ox,
          outY: d.oy,
          endpointKey: d.key,
          endpoint: { nodeId: node.id },
          title: `${node.id} (drag to branch wire)`,
        });
      }
    }
  } else if (node.kind !== 'group_fit' && node.kind !== 'text') {
    const occupiedSides = new Set((node.ports ?? []).map((p) => p.side));
    const localHwCm = localDims.widthCm / 2;
    const localHhCm = localDims.heightCm / 2;
    const cardinals: Array<{ side: CardinalSide; lx: number; ly: number }> = [
      { side: 'west', lx: -localHwCm, ly: 0 },
      { side: 'east', lx: localHwCm, ly: 0 },
      { side: 'north', lx: 0, ly: localHhCm },
      { side: 'south', lx: 0, ly: -localHhCm },
    ];
    for (const c of cardinals) {
      if (!occupiedSides.has(c.side)) {
        const wPt = transformLocalPointCm({ x: c.lx, y: c.ly }, node);
        const wNorm = transformLocalPointCm(LOCAL_NORMALS[c.side], node);
        const nLen = Math.hypot(wNorm.x, wNorm.y) || 1;
        handles.push({
          key: c.side,
          dx: wPt.x * CM_TO_PX,
          dy: -wPt.y * CM_TO_PX,
          outX: wNorm.x / nLen,
          outY: -wNorm.y / nLen,
          endpointKey: c.side,
          endpoint: { nodeId: node.id, anchor: c.side as CompassAnchor },
          title: `${node.id}.${c.side}`,
        });
      }
    }
    for (const port of node.ports ?? []) {
      const lx =
        port.side === 'west'
          ? -localHwCm
          : port.side === 'east'
            ? localHwCm
            : port.offsetCm;
      const ly =
        port.side === 'north'
          ? localHhCm
          : port.side === 'south'
            ? -localHhCm
            : port.offsetCm;
      const wPt = transformLocalPointCm({ x: lx, y: ly }, node);
      const wNorm = transformLocalPointCm(LOCAL_NORMALS[port.side], node);
      const nLen = Math.hypot(wNorm.x, wNorm.y) || 1;
      handles.push({
        key: `port_${port.id}`,
        dx: wPt.x * CM_TO_PX,
        dy: -wPt.y * CM_TO_PX,
        outX: wNorm.x / nLen,
        outY: -wNorm.y / nLen,
        endpointKey: port.id,
        portLabel: port.label ?? port.id,
        endpoint: {
          nodeId: node.id,
          anchor: port.side,
          portId: port.id,
          ...(port.side === 'west' || port.side === 'east'
            ? { yshiftCm: port.offsetCm }
            : { xshiftCm: port.offsetCm }),
        },
        title: `${node.id}.${port.id} (${port.side})`,
      });
    }
  }

  const getPortVisualInfo = (
    endpointKey: string,
    portLabel?: string
  ): { role?: string; dir: 'in' | 'out' | 'neutral'; innerLabel?: string } => {
    const rawRole = node.sim?.portRoles?.[endpointKey];
    let role = rawRole;
    if (!role && simMode && node.kind !== 'tap') {
      if (
        (node.kind === 'lo' ||
          node.kind === 'vco' ||
          node.kind === 'pll_vco' ||
          node.kind === 'chirp') &&
        endpointKey === 'east'
      ) {
        role = 'out';
      } else if (node.kind === 'antenna' && endpointKey === 'west') {
        role = 'rf';
      }
    }

    let dir: 'in' | 'out' | 'neutral' = 'neutral';
    if (role) {
      const r = role.toLowerCase();
      if (r === 'out' || r === 'out1' || r === 'out2' || r === 'thru' || r === 'cpl' || r === 'if') {
        dir = 'out';
      } else if (r === 'in' || r === 'lo' || r === 'com') {
        dir = 'in';
      } else if (r === 'rf') {
        dir = node.kind === 'antenna' ? (antennaLinkDir ?? 'neutral') : 'in';
      }
    }

    let innerLabel: string | undefined;
    if (rawRole && (simMode || showPorts || selected)) {
      innerLabel = rawRole.toUpperCase();
    } else if (role && simMode && node.kind !== 'antenna' && node.kind !== 'lo' && node.kind !== 'vco' && node.kind !== 'pll_vco' && node.kind !== 'chirp') {
      innerLabel = role.toUpperCase();
    } else if (portLabel && (showPorts || selected || simMode)) {
      innerLabel = portLabel;
    }

    return { role, dir, innerLabel };
  };

  const bgHaloColor =
    fill === 'transparent' || fill === 'none'
      ? darkCanvas
        ? '#18181b'
        : '#fafaf9'
      : fill;

  let displayLabel = node.label;
  if (node.kind === 'sum') {
    if (node.sumVariant === 'sigma' && !displayLabel) displayLabel = '$\\Sigma$';
    if (node.sumVariant === 'crossed') displayLabel = '';
  }

  const handleMeasured = useCallback(
    (sz: SizeCm) => {
      onMeasuredLabel?.(node.id, sz);
    },
    [node.id, onMeasuredLabel]
  );

  const padXCm =
    node.kind === 'adc' || node.kind === 'dac'
      ? TIKZ_TOTAL_PAD_CM + 0.25
      : node.kind === 'decision'
        ? TIKZ_TOTAL_PAD_CM + 0.45
        : TIKZ_TOTAL_PAD_CM;

  const manualWrapWidthCm =
    isManual && preset.supportsTextSizing && !isTriangleNodeKind(node.kind)
      ? (node.style?.textWidthCm ??
        Math.max(
          0.35,
          (node.style?.minWidthCm ?? preset.defaultWidthCm) - padXCm
        ))
      : undefined;

  const renderFilterWaves = (
    strikeTop: boolean,
    strikeMid: boolean,
    strikeBot: boolean
  ) => {
    const rows = [
      { y: -hh * 0.52, strike: strikeTop },
      { y: 0, strike: strikeMid },
      { y: hh * 0.52, strike: strikeBot },
    ];
    const xL = -hw + 7;
    const xR = hw - 7;
    const amp = Math.min(6, hh * 0.22);

    return (
      <>
        <rect
          x={-hw}
          y={-hh}
          width={w}
          height={h}
          rx={node.style?.roundedCornersPt ?? 0}
          fill={fill}
          stroke={stroke}
          strokeWidth={sw}
          strokeDasharray={dash}
        />
        {rows.map((r, idx) => (
          <g key={idx}>
            <path
              d={`M ${xL} ${r.y} Q ${xL / 2} ${r.y - amp * 1.6}, 0 ${r.y} Q ${xR / 2} ${r.y + amp * 1.6}, ${xR} ${r.y}`}
              fill="none"
              stroke={stroke}
              strokeWidth={1.7}
            />
            {r.strike && (
              <line
                x1={-4.5}
                y1={r.y + 4.5}
                x2={4.5}
                y2={r.y - 4.5}
                stroke={stroke}
                strokeWidth={1.6}
              />
            )}
          </g>
        ))}
      </>
    );
  };

  const renderPrimaryGeometry = () => {
    switch (node.kind) {
      case 'tap':
        return (
          <>
            <title>Drag to move wire tap</title>
            <circle cx={0} cy={0} r={8.5} fill="transparent" />
            <circle cx={0} cy={0} r={4.2} fill={defaultInk} />
          </>
        );

      case 'io':
      case 'text':
        return (
          <rect
            x={-hw}
            y={-hh}
            width={w}
            height={h}
            rx={3}
            fill={selected ? 'rgba(59,130,246,0.08)' : 'transparent'}
            stroke={selected ? '#3b82f6' : 'transparent'}
            strokeDasharray="3 3"
          />
        );

      case 'group_fit':
        return (
          <rect
            x={-hw}
            y={-hh}
            width={w}
            height={h}
            rx={node.style?.roundedCornersPt ?? 5}
            fill={
              node.style?.fill
                ? fill
                : darkCanvas
                  ? 'rgba(255,255,255,0.02)'
                  : 'rgba(24,24,27,0.018)'
            }
            stroke={stroke}
            strokeWidth={sw}
            strokeDasharray={dash}
          />
        );

      case 'gain':
      case 'rf_amp':
        return (
          <polygon
            points={`${-hw},${-hh} ${hw},0 ${-hw},${hh}`}
            fill={fill}
            stroke={stroke}
            strokeWidth={sw}
            strokeDasharray={dash}
            strokeLinejoin="round"
          />
        );

      case 'vga':
        return (
          <>
            <polygon
              points={`${-hw + 3},${-hh + 5} ${hw - 4},0 ${-hw + 3},${hh - 5}`}
              fill={fill}
              stroke={stroke}
              strokeWidth={sw}
              strokeDasharray={dash}
              strokeLinejoin="round"
            />
            <line
              x1={-hw + 7}
              y1={hh - 4}
              x2={hw - 9}
              y2={-hh + 4}
              stroke={stroke}
              strokeWidth={1.6}
              markerEnd="url(#arrow-latex)"
            />
          </>
        );

      case 'mixer':
      case 'lo':
      case 'vco':
      case 'circulator':
      case 'sum':
      case 'product':
      case 'state':
      case 'accepting_state': {
        const r = Math.min(hw, hh);
        const diag = r * Math.SQRT1_2;
        return (
          <>
            <circle
              cx={0}
              cy={0}
              r={r}
              fill={fill}
              stroke={stroke}
              strokeWidth={sw}
              strokeDasharray={dash}
            />
            {node.kind === 'accepting_state' && (
              <circle
                cx={0}
                cy={0}
                r={Math.max(4, r - 4)}
                fill="none"
                stroke={stroke}
                strokeWidth={1.3}
              />
            )}
            {(node.kind === 'mixer' ||
              (node.kind === 'sum' && node.sumVariant === 'crossed')) && (
              <>
                <line
                  x1={-diag}
                  y1={-diag}
                  x2={diag}
                  y2={diag}
                  stroke={stroke}
                  strokeWidth={node.kind === 'mixer' ? sw : 1.1}
                />
                <line
                  x1={-diag}
                  y1={diag}
                  x2={diag}
                  y2={-diag}
                  stroke={stroke}
                  strokeWidth={node.kind === 'mixer' ? sw : 1.1}
                />
              </>
            )}
            {(node.kind === 'lo' || node.kind === 'vco') && (
              <path
                d={`M ${-r * 0.62} 0 Q ${-r * 0.31} ${-r * 0.65}, 0 0 Q ${r * 0.31} ${r * 0.65}, ${r * 0.62} 0`}
                fill="none"
                stroke={stroke}
                strokeWidth={1.9}
              />
            )}
            {node.kind === 'vco' && (
              <line
                x1={-r * 0.72}
                y1={r * 0.72}
                x2={r * 0.72}
                y2={-r * 0.72}
                stroke={stroke}
                strokeWidth={1.5}
                markerEnd="url(#arrow-latex)"
              />
            )}
            {node.kind === 'circulator' && (
              <path
                d={`M ${-r * 0.46} ${r * 0.22} A ${r * 0.5} ${r * 0.5} 0 1 1 ${r * 0.42} ${r * 0.28}`}
                fill="none"
                stroke={stroke}
                strokeWidth={1.8}
                markerEnd="url(#arrow-latex)"
              />
            )}
          </>
        );
      }

      case 'lpf':
        return renderFilterWaves(true, true, false);
      case 'bpf':
        return renderFilterWaves(true, false, true);
      case 'hpf':
        return renderFilterWaves(false, true, true);

      case 'chirp': {
        const pad = 7;
        return (
          <>
            <rect
              x={-hw}
              y={-hh}
              width={w}
              height={h}
              fill={fill}
              stroke={stroke}
              strokeWidth={sw}
            />
            <line
              x1={-hw + pad}
              y1={hh - pad}
              x2={hw - pad}
              y2={hh - pad}
              stroke={axisStroke}
              strokeWidth={1}
            />
            <line
              x1={-hw + pad}
              y1={hh - pad}
              x2={-hw + pad}
              y2={-hh + pad}
              stroke={axisStroke}
              strokeWidth={1}
            />
            <polyline
              points={`${-hw + pad},${hh - pad} 2,${-hh + pad + 2} 2,${hh - pad} ${hw - pad},${-hh + pad + 2}`}
              fill="none"
              stroke={stroke}
              strokeWidth={1.9}
              strokeLinejoin="round"
            />
          </>
        );
      }

      case 'antenna': {
        const mastX = -hw * 0.15;
        return (
          <>
            {selected && (
              <rect
                x={-hw}
                y={-hh}
                width={w}
                height={h}
                fill="rgba(59,130,246,0.04)"
                stroke="none"
              />
            )}
            <polyline
              points={`${-hw},0 ${mastX},0 ${mastX},${-hh + 4}`}
              fill="none"
              stroke={stroke}
              strokeWidth={sw}
            />
            <polygon
              points={`${mastX - hw * 0.62},${-hh + 4} ${mastX + hw * 0.62},${-hh + 4} ${mastX},${-4}`}
              fill="none"
              stroke={stroke}
              strokeWidth={sw}
              strokeLinejoin="round"
            />
          </>
        );
      }

      case 'coupler': {
        const yOff = 0.25 * CM_TO_PX;
        return (
          <>
            <rect
              x={-hw}
              y={-hh}
              width={w}
              height={h}
              fill={fill}
              stroke={stroke}
              strokeWidth={sw}
            />
            <line
              x1={-hw}
              y1={-yOff}
              x2={hw}
              y2={-yOff}
              stroke={stroke}
              strokeWidth={1.8}
            />
            <line
              x1={-hw}
              y1={yOff}
              x2={hw}
              y2={yOff}
              stroke={stroke}
              strokeWidth={1.8}
            />
            <line
              x1={-hw * 0.34}
              y1={-yOff + 2}
              x2={hw * 0.34}
              y2={yOff - 2}
              stroke={axisStroke}
              strokeWidth={1.2}
              markerStart="url(#arrow-latex)"
              markerEnd="url(#arrow-latex)"
            />
            <line
              x1={-hw * 0.34}
              y1={yOff - 2}
              x2={hw * 0.34}
              y2={-yOff + 2}
              stroke={axisStroke}
              strokeWidth={1.2}
              markerStart="url(#arrow-latex)"
              markerEnd="url(#arrow-latex)"
            />
          </>
        );
      }

      case 'splitter': {
        const yOff = 0.25 * CM_TO_PX;
        const forkX = -hw * 0.18;
        return (
          <>
            <rect
              x={-hw}
              y={-hh}
              width={w}
              height={h}
              fill={fill}
              stroke={stroke}
              strokeWidth={sw}
            />
            <line
              x1={-hw}
              y1={0}
              x2={forkX}
              y2={0}
              stroke={stroke}
              strokeWidth={1.9}
            />
            <line
              x1={forkX}
              y1={0}
              x2={hw}
              y2={-yOff}
              stroke={stroke}
              strokeWidth={1.9}
            />
            <line
              x1={forkX}
              y1={0}
              x2={hw}
              y2={yOff}
              stroke={stroke}
              strokeWidth={1.9}
            />
          </>
        );
      }

      case 'fixed_attenuator':
      case 'attenuator': {
        const xL = -hw + 5;
        const xR = hw - 5;
        const span = xR - xL;
        const z = [
          `${xL},0`,
          `${xL + span * 0.18},0`,
          `${xL + span * 0.28},-8`,
          `${xL + span * 0.42},8`,
          `${xL + span * 0.58},-8`,
          `${xL + span * 0.72},8`,
          `${xL + span * 0.82},0`,
          `${xR},0`,
        ].join(' ');
        return (
          <>
            <rect
              x={-hw}
              y={-hh}
              width={w}
              height={h}
              fill={fill}
              stroke={stroke}
              strokeWidth={sw}
            />
            <polyline
              points={z}
              fill="none"
              stroke={stroke}
              strokeWidth={1.8}
              strokeLinejoin="round"
            />
            {node.kind === 'attenuator' && (
              <line
                x1={-hw + 8}
                y1={hh - 7}
                x2={hw - 8}
                y2={-hh + 7}
                stroke={stroke}
                strokeWidth={1.5}
                markerEnd="url(#arrow-latex)"
              />
            )}
          </>
        );
      }

      case 'rf_switch': {
        const yOff = 0.25 * CM_TO_PX;
        const poleX = -hw * 0.35;
        const throwX = hw * 0.42;
        return (
          <>
            <rect
              x={-hw}
              y={-hh}
              width={w}
              height={h}
              fill={fill}
              stroke={stroke}
              strokeWidth={sw}
            />
            <line x1={-hw} y1={0} x2={poleX} y2={0} stroke={stroke} strokeWidth={1.9} />
            <line
              x1={poleX}
              y1={0}
              x2={throwX - 2}
              y2={-yOff + 2}
              stroke={stroke}
              strokeWidth={1.9}
            />
            <line x1={throwX} y1={-yOff} x2={hw} y2={-yOff} stroke={stroke} strokeWidth={1.9} />
            <line x1={throwX} y1={yOff} x2={hw} y2={yOff} stroke={stroke} strokeWidth={1.9} />
            <circle cx={poleX} cy={0} r={2.5} fill={stroke} />
            <circle cx={throwX} cy={-yOff} r={2.5} fill={stroke} />
            <circle cx={throwX} cy={yOff} r={2.5} fill={stroke} />
          </>
        );
      }

      case 'adc': {
        const tip = Math.min(18, w * 0.22);
        return (
          <polygon
            points={`${-hw},0 ${-hw + tip},${-hh} ${hw},${-hh} ${hw},${hh} ${-hw + tip},${hh}`}
            fill={fill}
            stroke={stroke}
            strokeWidth={sw}
            strokeDasharray={dash}
            strokeLinejoin="round"
          />
        );
      }

      case 'dac': {
        const tip = Math.min(18, w * 0.22);
        return (
          <polygon
            points={`${-hw},${-hh} ${hw - tip},${-hh} ${hw},0 ${hw - tip},${hh} ${-hw},${hh}`}
            fill={fill}
            stroke={stroke}
            strokeWidth={sw}
            strokeDasharray={dash}
            strokeLinejoin="round"
          />
        );
      }

      case 'decision':
        return (
          <polygon
            points={`0,${-hh} ${hw},0 0,${hh} ${-hw},0`}
            fill={fill}
            stroke={stroke}
            strokeWidth={sw}
            strokeDasharray={dash}
            strokeLinejoin="round"
          />
        );

      case 'parallelogram': {
        const skew = Math.min(12, w * 0.14);
        return (
          <polygon
            points={`${-hw + skew},${-hh} ${hw},${-hh} ${hw - skew},${hh} ${-hw},${hh}`}
            fill={fill}
            stroke={stroke}
            strokeWidth={sw}
            strokeDasharray={dash}
            strokeLinejoin="round"
          />
        );
      }

      case 'cylinder': {
        const ry = Math.min(9, h * 0.16);
        return (
          <>
            <path
              d={`M ${-hw} ${-hh + ry} L ${-hw} ${hh - ry} A ${hw} ${ry} 0 0 0 ${hw} ${hh - ry} L ${hw} ${-hh + ry} Z`}
              fill={fill}
              stroke={stroke}
              strokeWidth={sw}
            />
            <ellipse
              cx={0}
              cy={-hh + ry}
              rx={hw}
              ry={ry}
              fill={fill}
              stroke={stroke}
              strokeWidth={sw}
            />
          </>
        );
      }

      case 'saturation':
      case 'deadzone':
      case 'switch':
      case 'step':
      case 'sine': {
        const pad = 7;
        return (
          <>
            <rect
              x={-hw}
              y={-hh}
              width={w}
              height={h}
              rx={node.style?.roundedCornersPt ?? 0}
              fill={fill}
              stroke={stroke}
              strokeWidth={sw}
              strokeDasharray={dash}
            />
            {node.kind === 'saturation' && (
              <>
                <line x1={-hw + 5} y1={0} x2={hw - 5} y2={0} stroke={axisStroke} strokeWidth={1} />
                <line x1={0} y1={-hh + 5} x2={0} y2={hh - 5} stroke={axisStroke} strokeWidth={1} />
                <polyline
                  points={`${-hw + pad},${hh - pad} ${-hw * 0.25},${hh - pad} ${hw * 0.25},${-hh + pad} ${hw - pad},${-hh + pad}`}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={2}
                />
              </>
            )}
            {node.kind === 'deadzone' && (
              <>
                <line x1={-hw + 5} y1={0} x2={hw - 5} y2={0} stroke={axisStroke} strokeWidth={1} />
                <line x1={0} y1={-hh + 5} x2={0} y2={hh - 5} stroke={axisStroke} strokeWidth={1} />
                <polyline
                  points={`${-hw + pad},${hh - pad} ${-7},0 ${7},0 ${hw - pad},${-hh + pad}`}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={2}
                />
              </>
            )}
            {node.kind === 'switch' && (
              <>
                <line x1={-hw + 5} y1={0} x2={-9} y2={0} stroke={stroke} strokeWidth={2} />
                <line x1={-9} y1={0} x2={8} y2={-10} stroke={stroke} strokeWidth={2} />
                <line x1={9} y1={0} x2={hw - 5} y2={0} stroke={stroke} strokeWidth={2} />
                <circle cx={-9} cy={0} r={2.3} fill={stroke} />
                <circle cx={9} cy={0} r={2.3} fill={stroke} />
              </>
            )}
            {node.kind === 'step' && (
              <>
                <line x1={-hw + 5} y1={hh - 7} x2={hw - 5} y2={hh - 7} stroke={axisStroke} strokeWidth={1} />
                <polyline
                  points={`${-hw + pad},${hh - 9} 0,${hh - 9} 0,${-hh + 9} ${hw - pad},${-hh + 9}`}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={2}
                />
              </>
            )}
            {node.kind === 'sine' && (
              <>
                <line x1={-hw + 5} y1={0} x2={hw - 5} y2={0} stroke={axisStroke} strokeWidth={1} />
                <path
                  d={`M ${-hw + pad} 0 C ${-hw / 2} ${-hh + 4}, ${-4} ${-hh + 4}, 0 0 C 4 ${hh - 4}, ${hw / 2} ${hh - 4}, ${hw - pad} 0`}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={2}
                />
              </>
            )}
          </>
        );
      }

      default:
        return (
          <rect
            x={-hw}
            y={-hh}
            width={w}
            height={h}
            rx={
              node.style?.roundedCornersPt ??
              (node.kind === 'rounded_block' ? 5.6 : 0)
            }
            fill={fill}
            stroke={stroke}
            strokeWidth={sw}
            strokeDasharray={dash}
          />
        );
    }
  };

  const renderSumPolarities = () => {
    if (node.kind !== 'sum' || !node.sumSigns) return null;
    const r = Math.min(hw, hh);
    const crossed = node.sumVariant === 'crossed';

    const positions: Record<CardinalSide, { x: number; y: number }> = crossed
      ? {
          west: { x: -r * 0.52, y: 1 },
          east: { x: r * 0.52, y: 1 },
          north: { x: 0, y: -r * 0.52 + 1 },
          south: { x: 0, y: r * 0.52 + 1 },
        }
      : {
          west: { x: -r - 9, y: -8 },
          east: { x: r + 9, y: -8 },
          north: { x: 9, y: -r - 6 },
          south: { x: 9, y: r + 12 },
        };

    return (['west', 'east', 'north', 'south'] as CardinalSide[]).map((side) => {
      const sign = node.sumSigns?.[side];
      if (!sign) return null;
      const glyph = sign === '\\pm' ? '±' : sign === '-' ? '−' : '+';
      const pos = positions[side];
      return (
        <text
          key={side}
          x={pos.x}
          y={pos.y}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={crossed ? 11 : 13}
          fontFamily="KaTeX_Main, Georgia, serif"
          fontWeight={600}
          fill={defaultInk}
          style={{ pointerEvents: 'none', userSelect: 'none' }}
        >
          {glyph}
        </text>
      );
    });
  };

  const hasDocBadge = Boolean(
    node.doc?.role || node.doc?.contract || node.doc?.module || node.doc?.notes
  );

  const canResize =
    showResizeHandles &&
    node.kind !== 'tap' &&
    node.kind !== 'group_fit' &&
    node.kind !== 'io';

  const circularResize = isCircularNodeKind(node.kind);
  const triangleResize = isTriangleNodeKind(node.kind);
  const selPad = 10;

  const localLabelShiftPx = (() => {
    if (node.kind === 'gain' || node.kind === 'rf_amp') {
      const pt = transformLocalPointCm({ x: -localDims.widthCm * 0.175, y: 0 }, node);
      return { x: pt.x * CM_TO_PX, y: -pt.y * CM_TO_PX };
    }
    if (node.kind === 'adc') {
      const pt = transformLocalPointCm({ x: localDims.widthCm * 0.07, y: 0 }, node);
      return { x: pt.x * CM_TO_PX, y: -pt.y * CM_TO_PX };
    }
    if (node.kind === 'dac') {
      const pt = transformLocalPointCm({ x: -localDims.widthCm * 0.07, y: 0 }, node);
      return { x: pt.x * CM_TO_PX, y: -pt.y * CM_TO_PX };
    }
    return { x: 0, y: 0 };
  })();

  return (
    <g
      transform={`translate(${center.x}, ${center.y})`}
      onMouseDown={(e) => onMouseDownNode(e, node)}
      onDoubleClick={(e) => onDoubleClickNode(e, node)}
      style={{ cursor: node.kind === 'group_fit' ? 'default' : 'grab' }}
    >
      {selected &&
        (node.kind === 'tap' ? (
          <circle
            cx={0}
            cy={0}
            r={9.5}
            fill="none"
            stroke="#3b82f6"
            strokeWidth={1.4}
            strokeDasharray="3 2"
            style={{ pointerEvents: 'none' }}
          />
        ) : (
          <rect
            x={-worldHw - selPad}
            y={-worldHh - selPad}
            width={worldW + selPad * 2}
            height={worldH + selPad * 2}
            rx={5}
            fill="none"
            stroke="#3b82f6"
            strokeWidth={1.4}
            strokeDasharray="4 3"
            style={{ pointerEvents: 'none' }}
          />
        ))}

      <g transform={shapeTransform}>{renderPrimaryGeometry()}</g>
      {renderSumPolarities()}

      {hasDocBadge && node.kind !== 'tap' && (
        <g transform={`translate(${worldHw - 5}, ${-worldHh + 5})`}>
          <title>Has @doc LLM planning metadata ({node.doc?.role ?? node.doc?.module})</title>
          <circle cx={0} cy={0} r={3.2} fill="#2563eb" />
        </g>
      )}

      {/* Inner KaTeX label calibrated to 10pt TeX physical units */}
      {displayLabel && (
        <foreignObject
          x={-Math.max(worldHw + 40, 320) + localLabelShiftPx.x}
          y={-Math.max(worldHh + 20, 180) + localLabelShiftPx.y}
          width={Math.max(worldW + 80, 640)}
          height={Math.max(worldH + 40, 360)}
          style={{ overflow: 'visible', pointerEvents: 'none' }}
        >
          <div
            style={{
              width: '100%',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <KatexLabel
              latex={displayLabel}
              macros={katexMacros}
              color={defaultInk}
              baseFontPt={getNodeFontPt(node)}
              wrapWidthCm={manualWrapWidthCm}
              onMeasuredSizeCm={handleMeasured}
            />
          </div>
        </foreignObject>
      )}

      {/* External caption */}
      {(node.caption || (node.kind === 'group_fit' && node.label)) && (
        <foreignObject
          x={-Math.max(worldHw + 40, 220)}
          y={node.captionPosition === 'below' ? worldHh + 4 : -worldHh - 28}
          width={Math.max(worldW + 80, 440)}
          height={28}
          style={{ overflow: 'visible', pointerEvents: 'none' }}
        >
          <div
            style={{
              width: '100%',
              display: 'flex',
              justifyContent: 'center',
            }}
          >
            <KatexLabel
              latex={node.caption ?? node.label}
              macros={katexMacros}
              color={darkCanvas ? '#d4d4d8' : '#3f3f46'}
              baseFontPt={9}
            />
          </div>
        </foreignObject>
      )}

      {/* Port handles & interior Computer Modern labels */}
      {handles.map((hItem) => {
        const isUnassigned =
          Boolean(simMode) &&
          Boolean(simUnassignedEndpoints?.has(hItem.endpointKey));
        const info = getPortVisualInfo(hItem.endpointKey, hItem.portLabel);
        const showHandle =
          showPorts ||
          selected ||
          (Boolean(simMode) &&
            (Boolean(node.sim?.portRoles?.[hItem.endpointKey]) ||
              isUnassigned ||
              (info.role !== undefined &&
                (node.kind === 'lo' ||
                  node.kind === 'vco' ||
                  node.kind === 'pll_vco' ||
                  node.kind === 'chirp' ||
                  node.kind === 'antenna'))));
        if (!showHandle) return null;

        const outAngleDeg = (Math.atan2(hItem.outY, hItem.outX) * 180) / Math.PI;
        const chevronAngle = info.dir === 'in' ? outAngleDeg + 180 : outAngleDeg;
        const strokeColor = isUnassigned
          ? '#ef4444'
          : simMode && info.role
            ? darkCanvas
              ? '#38bdf8'
              : '#0284c7'
            : '#2563eb';
        const handleFill = isUnassigned
          ? '#ef4444'
          : darkCanvas && simMode && !showPorts && !selected
            ? '#18181b'
            : '#ffffff';

        // Compute interior text anchor & inset inside element boundary
        const isHoriz = Math.abs(hItem.outX) >= Math.abs(hItem.outY);
        const insetPx =
          node.kind === 'rf_amp' || node.kind === 'gain'
            ? isHoriz
              ? 10.5
              : 8
            : node.kind === 'mixer' ||
                node.kind === 'circulator' ||
                node.kind === 'sum' ||
                node.kind === 'product'
              ? 6.5
              : 7;
        const labelX = hItem.dx - hItem.outX * insetPx;
        const labelY = hItem.dy - hItem.outY * insetPx;
        const textAnchor: 'start' | 'end' | 'middle' = isHoriz
          ? hItem.outX < 0
            ? 'start'
            : 'end'
          : 'middle';
        const dominantBaseline: 'central' | 'hanging' | 'auto' = isHoriz
          ? 'central'
          : hItem.outY < 0
            ? 'hanging'
            : 'auto';

        return (
          <React.Fragment key={hItem.key}>
            {info.innerLabel && node.kind !== 'tap' && (
              <text
                x={labelX}
                y={labelY}
                textAnchor={textAnchor}
                dominantBaseline={dominantBaseline}
                fontSize={8.5}
                fontFamily='KaTeX_Main, "Latin Modern Roman", Georgia, serif'
                fontWeight={500}
                fill={defaultInk}
                paintOrder="stroke"
                stroke={bgHaloColor}
                strokeWidth={2.6}
                strokeLinejoin="round"
                style={{ pointerEvents: 'none', userSelect: 'none' }}
              >
                {info.innerLabel}
              </text>
            )}
            <g
              transform={`translate(${hItem.dx}, ${hItem.dy})`}
              onMouseDown={(e) => {
                e.stopPropagation();
                onStartPortDrag(e, hItem.endpoint);
              }}
              onMouseUp={(e) => {
                if (!isPortDragging) return;
                e.stopPropagation();
                onCompletePortDrop(e, hItem.endpoint);
              }}
              style={{
                cursor: 'crosshair',
                pointerEvents: isDraggingNonPort ? 'none' : 'auto',
              }}
            >
              <title>{hItem.title}</title>
              <circle
                cx={0}
                cy={0}
                r={isPortDragging ? (node.kind === 'tap' ? 12 : 10) : node.kind === 'tap' ? 5 : 7}
                fill="transparent"
              />
              {isUnassigned ? (
                <>
                  <circle
                    cx={0}
                    cy={0}
                    r={6.5}
                    fill="#ef4444"
                    stroke="#ffffff"
                    strokeWidth={1.2}
                  />
                  <text
                    y={3.2}
                    textAnchor="middle"
                    fontSize={9}
                    fontWeight={700}
                    fill="#ffffff"
                    style={{ pointerEvents: 'none', userSelect: 'none' }}
                  >
                    ?
                  </text>
                </>
              ) : info.dir === 'out' || info.dir === 'in' ? (
                <polygon
                  points="-3.6,-4.0 0.4,-4.0 4.6,0 0.4,4.0 -3.6,4.0 -1.0,0"
                  transform={`rotate(${chevronAngle})`}
                  fill={handleFill}
                  stroke={strokeColor}
                  strokeWidth={1.4}
                  strokeLinejoin="round"
                />
              ) : (
                <circle
                  cx={0}
                  cy={0}
                  r={3.8}
                  fill={handleFill}
                  stroke={strokeColor}
                  strokeWidth={1.8}
                />
              )}
            </g>
          </React.Fragment>
        );
      })}

      {/* 8 Corner & Mid-Edge Resize Handles (double-click any handle to reset Autoscale!) */}
      {canResize &&
        RESIZE_HANDLES.filter(
          (rh) => (!circularResize && !triangleResize) || (rh.fx !== 0 && rh.fy !== 0)
        ).map((rh) => {
          const rx = rh.fx * (worldHw + selPad);
          const ry = rh.fy * (worldHh + selPad);
          return (
            <g
              key={rh.dir}
              style={{ cursor: rh.cursor }}
              onMouseDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
                onStartResize?.(e, node, rh.dir);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onResetAutoscale?.(node);
              }}
            >
              <title>
                Drag to rescale block ({isManual ? 'Manual size' : 'Autoscale'}).
                Double-click handle to reset to Autoscale.
              </title>
              <rect
                x={rx - 7}
                y={ry - 7}
                width={14}
                height={14}
                fill="transparent"
              />
              <rect
                x={rx - 3.8}
                y={ry - 3.8}
                width={7.6}
                height={7.6}
                rx={1.5}
                fill={isManual ? '#2563eb' : '#ffffff'}
                stroke="#2563eb"
                strokeWidth={1.5}
              />
            </g>
          );
        })}
    </g>
  );
};
