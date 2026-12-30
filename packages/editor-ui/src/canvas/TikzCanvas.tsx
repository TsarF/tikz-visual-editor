import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  type BraceAnnotation,
  type CardinalSide,
  type DiagramDocument,
  type DiagramEdge,
  type DiagramNode,
  type EndpointRef,
  type FitBoundsCm,
  type NodeKind,
  type PointCm,
  computeEdgePoints,
  getNodeBoxCm,
  isCircularNodeKind,
  isTriangleNodeKind,
  NODE_PRESETS,
  normalizeRotationDeg,
  resolveEndpointPosition,
  snapPoint,
  snapToGrid,
  TRIANGLE_ALTITUDE_TO_BASE,
  TRIANGLE_BASE_TO_ALTITUDE,
  validateDiagramSim,
} from '@tikz-studio/tikz-core';
import { useEditorStore } from '../store/editorStore.js';
import { KatexLabel } from '../components/KatexLabel.js';
import { resolveXcolorToCss } from '../utils/xcolor.js';
import {
  CM_TO_PX,
  NodeShapeSvg,
  type ResizeHandleDir,
  screenToTikz,
  tikzToScreen,
} from './NodeShapeSvg.js';

const QUICK_SPAWN_KINDS: Array<{ kind: NodeKind; label: string }> = [
  { kind: 'rf_amp', label: 'RF Amp (LNA / PA)' },
  { kind: 'mixer', label: 'RF Mixer' },
  { kind: 'lpf', label: 'Low-Pass Filter' },
  { kind: 'bpf', label: 'Band-Pass Filter' },
  { kind: 'adc', label: 'ADC Converter' },
  { kind: 'antenna', label: 'Antenna' },
  { kind: 'block', label: 'Block G(s)' },
  { kind: 'sum', label: 'Sum (+/−)' },
  { kind: 'tap', label: 'Wire Tap' },
];

function buildCurvedBracePath(
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  ampPx: number,
  mirror?: boolean
): { d: string; labelPos: { x: number; y: number } } {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const sign = mirror ? 1 : -1;
  const nx = uy * sign;
  const ny = -ux * sign;

  const mx = (p1.x + p2.x) / 2;
  const my = (p1.y + p2.y) / 2;
  const tipX = mx + nx * ampPx * 1.8;
  const tipY = my + ny * ampPx * 1.8;

  const q1x = p1.x + ux * (len * 0.15) + nx * ampPx;
  const q1y = p1.y + uy * (len * 0.15) + ny * ampPx;
  const q2x = mx - ux * (len * 0.12) + nx * ampPx;
  const q2y = my - uy * (len * 0.12) + ny * ampPx;
  const q3x = mx + ux * (len * 0.12) + nx * ampPx;
  const q3y = my + uy * (len * 0.12) + ny * ampPx;
  const q4x = p2.x - ux * (len * 0.15) + nx * ampPx;
  const q4y = p2.y - uy * (len * 0.15) + ny * ampPx;

  const d = [
    `M ${p1.x} ${p1.y}`,
    `Q ${p1.x + nx * ampPx} ${p1.y + ny * ampPx} ${q1x} ${q1y}`,
    `L ${q2x} ${q2y}`,
    `Q ${mx + nx * ampPx} ${my + ny * ampPx} ${tipX} ${tipY}`,
    `Q ${mx + nx * ampPx} ${my + ny * ampPx} ${q3x} ${q3y}`,
    `L ${q4x} ${q4y}`,
    `Q ${p2.x + nx * ampPx} ${p2.y + ny * ampPx} ${p2.x} ${p2.y}`,
  ].join(' ');

  return {
    d,
    labelPos: {
      x: mx + nx * (ampPx * 1.8 + 16),
      y: my + ny * (ampPx * 1.8 + 16),
    },
  };
}

export const TikzCanvas: React.FC = () => {
  const svgRef = useRef<SVGSVGElement | null>(null);

  const {
    diagram,
    measuredLabels,
    activeTool,
    selectedNodeIds,
    selectedEdgeId,
    selectedBraceId,
    inlineEditTarget,
    zoom,
    pan,
    canvasTheme,
    katexMacros,
    setMeasuredNodeLabel,
    setSelection,
    selectAll,
    copySelection,
    pasteClipboard,
    duplicateSelection,
    setActiveTool,
    setInlineEditTarget,
    setZoomPan,
    addNodeAt,
    previewMoveNodes,
    previewResizeNode,
    resetNodeAutoscale,
    rotateSelectedNodes,
    flipSelectedNodes,
    commitCurrentAsHistoryCheckpoint,
    updateNode,
    connectPorts,
    updateEdge,
    previewDragEdgeSegment,
    resetEdgeRoute,
    insertTapOnEdge,
    addBraceAnnotation,
    updateBrace,
    deleteSelected,
    wrapSelectedInSubsystem,
    undo,
    redo,
    simMode,
    simValidation,
    simResult,
    simActiveProbe,
    simPinnedProbes,
    setSimActiveProbe,
    toggleSimPinnedProbe,
  } = useEditorStore();

  const liveSimVal = simMode ? (simValidation ?? validateDiagramSim(diagram)) : null;
  const simErrorNodeIds = new Set(
    (liveSimVal?.diagnostics ?? [])
      .filter((d) => d.severity === 'error' && d.nodeId)
      .map((d) => d.nodeId!)
  );
  const simUnassignedByNode = new Map<string, Set<string>>();
  for (const d of liveSimVal?.diagnostics ?? []) {
    if (d.code === 'UNASSIGNED_PORT_ROLE' && d.nodeId && d.endpointKey) {
      let s = simUnassignedByNode.get(d.nodeId);
      if (!s) {
        s = new Set();
        simUnassignedByNode.set(d.nodeId, s);
      }
      s.add(d.endpointKey);
    }
  }
  const antennaLinkDirByNode = new Map<string, 'in' | 'out'>();
  for (const link of diagram.diagramSim?.rf?.wirelessLinks ?? []) {
    if (link.txNodeId) antennaLinkDirByNode.set(link.txNodeId, 'in');
    if (link.rxNodeId) antennaLinkDirByNode.set(link.rxNodeId, 'out');
  }

  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [spacePressed, setSpacePressed] = useState(false);

  const [panDrag, setPanDrag] = useState<{
    startClientX: number;
    startClientY: number;
    origPan: { x: number; y: number };
    button: number;
    moved: boolean;
  } | null>(null);

  const [nodeDrag, setNodeDrag] = useState<{
    startCm: PointCm;
    origPositions: Record<string, PointCm>;
    origEdgeWaypoints: Record<string, PointCm[]>;
    beforeSnapshot: DiagramDocument;
    moved: boolean;
  } | null>(null);

  const [resizeDrag, setResizeDrag] = useState<{
    nodeId: string;
    dir: ResizeHandleDir;
    circular: boolean;
    aspectRatio?: number;
    origBox: FitBoundsCm;
    beforeSnapshot: DiagramDocument;
    moved: boolean;
  } | null>(null);

  const [portDrag, setPortDrag] = useState<{
    source: EndpointRef;
    currentCm: PointCm;
  } | null>(null);

  const [segDrag, setSegDrag] = useState<{
    edgeId: string;
    segmentIdx: number;
    isHoriz: boolean;
    initialPts: PointCm[];
    srcNormal: CardinalSide;
    tgtNormal: CardinalSide;
    srcIsTap: boolean;
    tgtIsTap: boolean;
    beforeSnapshot: DiagramDocument;
    moved: boolean;
  } | null>(null);

  const [braceDraft, setBraceDraft] = useState<{
    startCm: PointCm;
    currentCm: PointCm;
  } | null>(null);

  const [marquee, setMarquee] = useState<{
    startCm: PointCm;
    currentCm: PointCm;
    additive: boolean;
  } | null>(null);

  const [quickSpawn, setQuickSpawn] = useState<{
    source: EndpointRef;
    posCm: PointCm;
    clientX: number;
    clientY: number;
  } | null>(null);

  const [inlineDraft, setInlineDraft] = useState('');

  const clientToTikzCm = useCallback(
    (clientX: number, clientY: number): PointCm => {
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      const worldPxX = (clientX - rect.left - pan.x) / zoom;
      const worldPxY = (clientY - rect.top - pan.y) / zoom;
      return screenToTikz(worldPxX, worldPxY);
    },
    [pan, zoom]
  );

  // CAD / EDA Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      const inInput =
        tag === 'input' || tag === 'textarea' || tag === 'select';
      if (inInput) return;

      if (e.code === 'Space') {
        setSpacePressed(true);
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        copySelection();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        e.preventDefault();
        pasteClipboard();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        duplicateSelection();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        selectAll();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        wrapSelectedInSubsystem('Subsystem');
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSelected();
        return;
      }
      if (e.key === 'Escape') {
        setActiveTool('select');
        setQuickSpawn(null);
        setPortDrag(null);
        setResizeDrag(null);
        setNodeDrag(null);
        setSegDrag(null);
        setInlineEditTarget(null);
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const k = e.key.toUpperCase();
      if (k === 'R' && selectedNodeIds.length > 0) {
        e.preventDefault();
        rotateSelectedNodes(e.shiftKey ? 90 : -90);
        return;
      }
      if (k === 'X' && selectedNodeIds.length > 0) {
        e.preventDefault();
        flipSelectedNodes('x');
        return;
      }
      if (k === 'Y' && selectedNodeIds.length > 0) {
        e.preventDefault();
        flipSelectedNodes('y');
        return;
      }
      if (k === 'V') setActiveTool('select');
      else if (k === 'A') setActiveTool('rf_amp');
      else if (k === 'M') setActiveTool('mixer');
      else if (k === 'F') setActiveTool('lpf');
      else if (k === 'B') setActiveTool('block');
      else if (k === 'S') setActiveTool('sum');
      else if (k === 'G') setActiveTool('gain');
      else if (k === 'T') setActiveTool('tap');
      else if (k === 'I') setActiveTool('io');
      else if (k === 'L') setActiveTool('text');
      else if (k === 'W') setActiveTool('wire_orth');
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    copySelection,
    deleteSelected,
    duplicateSelection,
    flipSelectedNodes,
    pasteClipboard,
    redo,
    rotateSelectedNodes,
    selectAll,
    selectedNodeIds.length,
    setActiveTool,
    setInlineEditTarget,
    undo,
    wrapSelectedInSubsystem,
  ]);

  useEffect(() => {
    if (!inlineEditTarget) return;
    if (inlineEditTarget.kind === 'node') {
      const n = diagram.nodes.find((nd) => nd.id === inlineEditTarget.id);
      if (n) {
        setInlineDraft(
          n.kind === 'group_fit' ? (n.caption ?? n.label) : n.label
        );
      }
    } else if (inlineEditTarget.kind === 'edge') {
      const ed = diagram.edges.find((e) => e.id === inlineEditTarget.id);
      if (ed) setInlineDraft(ed.label ?? '');
    } else if (inlineEditTarget.kind === 'brace') {
      const br = diagram.braces.find((b) => b.id === inlineEditTarget.id);
      if (br) setInlineDraft(br.label);
    }
  }, [inlineEditTarget, diagram.nodes, diagram.edges, diagram.braces]);

  const commitInlineEdit = () => {
    if (!inlineEditTarget) return;
    if (inlineEditTarget.kind === 'node') {
      updateNode(inlineEditTarget.id, (n) =>
        n.kind === 'group_fit'
          ? { ...n, caption: inlineDraft }
          : { ...n, label: inlineDraft }
      );
    } else if (inlineEditTarget.kind === 'edge') {
      updateEdge(inlineEditTarget.id, (e) => ({
        ...e,
        label: inlineDraft || undefined,
      }));
    } else if (inlineEditTarget.kind === 'brace') {
      updateBrace(inlineEditTarget.id, { label: inlineDraft });
    }
    setInlineEditTarget(null);
  };

  // CAD / EDA Scroll-Wheel = Direct Zoom centered at cursor!
  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    if (Math.abs(e.deltaY) < 0.01) return;

    const factor = e.deltaY < 0 ? 1.13 : 0.885;
    const nextZoom = Math.max(0.2, Math.min(4.0, zoom * factor));
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const nextPan = {
      x: mx - ((mx - pan.x) / zoom) * nextZoom,
      y: my - ((my - pan.y) / zoom) * nextZoom,
    };
    setZoomPan(nextZoom, nextPan);
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<SVGSVGElement>) => {
    setQuickSpawn(null);
    setInlineEditTarget(null);

    // CAD Pan: Middle-click (button 1), Right-click (button 2), or Space + Left-click
    if (e.button === 1 || e.button === 2 || spacePressed) {
      e.preventDefault();
      setPanDrag({
        startClientX: e.clientX,
        startClientY: e.clientY,
        origPan: { ...pan },
        button: e.button,
        moved: false,
      });
      return;
    }

    if (
      e.target !== svgRef.current &&
      (e.target as Element).getAttribute('data-bg') !== 'true'
    ) {
      return;
    }

    const posCm = clientToTikzCm(e.clientX, e.clientY);

    if (activeTool === 'brace') {
      setBraceDraft({ startCm: posCm, currentCm: posCm });
      return;
    }

    if (
      activeTool !== 'select' &&
      activeTool !== 'wire_orth' &&
      activeTool !== 'wire_straight' &&
      activeTool !== 'wire_curved' &&
      activeTool !== 'group_fit'
    ) {
      addNodeAt(activeTool, posCm);
      return;
    }

    if (!e.shiftKey) {
      setSelection({ nodeIds: [], edgeId: null, braceId: null });
    }
    setMarquee({ startCm: posCm, currentCm: posCm, additive: e.shiftKey });
  };

  const finalizeActiveDrag = useCallback(
    (clientX?: number, clientY?: number) => {
      if (panDrag) {
        if (panDrag.button === 2 && !panDrag.moved) {
          setActiveTool('select');
          setPortDrag(null);
          setQuickSpawn(null);
        }
        setPanDrag(null);
        return;
      }

      if (resizeDrag) {
        if (resizeDrag.moved) {
          commitCurrentAsHistoryCheckpoint(resizeDrag.beforeSnapshot);
        }
        setResizeDrag(null);
        return;
      }

      if (nodeDrag) {
        if (nodeDrag.moved) {
          commitCurrentAsHistoryCheckpoint(nodeDrag.beforeSnapshot);
        }
        setNodeDrag(null);
        return;
      }

      if (segDrag) {
        if (segDrag.moved) {
          commitCurrentAsHistoryCheckpoint(segDrag.beforeSnapshot);
        }
        setSegDrag(null);
        return;
      }

      if (portDrag) {
        if (clientX !== undefined && clientY !== undefined) {
          const posCm = snapPoint(
            clientToTikzCm(clientX, clientY),
            diagram.gridStepCm
          );
          setQuickSpawn({
            source: portDrag.source,
            posCm,
            clientX,
            clientY,
          });
        }
        setPortDrag(null);
        return;
      }

      if (braceDraft) {
        if (
          Math.hypot(
            braceDraft.currentCm.x - braceDraft.startCm.x,
            braceDraft.currentCm.y - braceDraft.startCm.y
          ) > 0.3
        ) {
          addBraceAnnotation(braceDraft.startCm, braceDraft.currentCm);
        }
        setBraceDraft(null);
        return;
      }

      if (marquee) {
        const minX = Math.min(marquee.startCm.x, marquee.currentCm.x);
        const maxX = Math.max(marquee.startCm.x, marquee.currentCm.x);
        const minY = Math.min(marquee.startCm.y, marquee.currentCm.y);
        const maxY = Math.max(marquee.startCm.y, marquee.currentCm.y);
        if (maxX - minX > 0.15 || maxY - minY > 0.15) {
          const hitIds = diagram.nodes
            .filter(
              (n) =>
                n.kind !== 'group_fit' &&
                n.position.x >= minX &&
                n.position.x <= maxX &&
                n.position.y >= minY &&
                n.position.y <= maxY
            )
            .map((n) => n.id);
          const combined = marquee.additive
            ? Array.from(new Set([...selectedNodeIds, ...hitIds]))
            : hitIds;
          setSelection({ nodeIds: combined });
        }
        setMarquee(null);
      }
    },
    [
      addBraceAnnotation,
      braceDraft,
      clientToTikzCm,
      commitCurrentAsHistoryCheckpoint,
      diagram.gridStepCm,
      diagram.nodes,
      marquee,
      nodeDrag,
      panDrag,
      portDrag,
      resizeDrag,
      segDrag,
      selectedNodeIds,
      setActiveTool,
      setSelection,
    ]
  );

  const handleActivePointerMove = useCallback(
    (clientX: number, clientY: number, altKey: boolean) => {
      if (panDrag) {
        const dxPx = clientX - panDrag.startClientX;
        const dyPx = clientY - panDrag.startClientY;
        const moved = panDrag.moved || Math.hypot(dxPx, dyPx) > 3;
        if (moved !== panDrag.moved) {
          setPanDrag({ ...panDrag, moved });
        }
        setZoomPan(zoom, {
          x: panDrag.origPan.x + dxPx,
          y: panDrag.origPan.y + dyPx,
        });
        return;
      }

      const posCm = clientToTikzCm(clientX, clientY);

      if (resizeDrag) {
        const { origBox, dir, circular, aspectRatio } = resizeDrag;
        const snapStep = diagram.gridStepCm > 0 ? diagram.gridStepCm : 0;
        const snapEdge = (v: number) =>
          snapStep > 0 ? snapToGrid(v, snapStep) : Number(v.toFixed(3));
        const minSize = 0.4;

        let left = origBox.x - origBox.widthCm / 2;
        let right = origBox.x + origBox.widthCm / 2;
        let bottom = origBox.y - origBox.heightCm / 2;
        let top = origBox.y + origBox.heightCm / 2;

        if (altKey) {
          if (dir.includes('e') || dir.includes('w')) {
            const halfW = Math.max(minSize / 2, snapEdge(Math.abs(posCm.x - origBox.x)));
            left = origBox.x - halfW;
            right = origBox.x + halfW;
          }
          if (dir.includes('n') || dir.includes('s')) {
            const halfH = Math.max(minSize / 2, snapEdge(Math.abs(posCm.y - origBox.y)));
            bottom = origBox.y - halfH;
            top = origBox.y + halfH;
          }
          if (circular) {
            const d = Math.max(right - left, top - bottom, minSize);
            left = origBox.x - d / 2;
            right = origBox.x + d / 2;
            bottom = origBox.y - d / 2;
            top = origBox.y + d / 2;
          } else if (aspectRatio) {
            const w = Math.max(right - left, (top - bottom) / aspectRatio, minSize);
            const h = w * aspectRatio;
            left = origBox.x - w / 2;
            right = origBox.x + w / 2;
            bottom = origBox.y - h / 2;
            top = origBox.y + h / 2;
          }
        } else {
          if (dir.includes('e')) right = Math.max(left + minSize, snapEdge(posCm.x));
          if (dir.includes('w')) left = Math.min(right - minSize, snapEdge(posCm.x));
          if (dir.includes('n')) top = Math.max(bottom + minSize, snapEdge(posCm.y));
          if (dir.includes('s')) bottom = Math.min(top - minSize, snapEdge(posCm.y));

          if (circular) {
            const rawD = Math.max(right - left, top - bottom, minSize);
            const d = snapStep > 0 ? Math.max(minSize, snapToGrid(rawD, snapStep)) : rawD;
            if (dir.includes('e')) right = left + d;
            else left = right - d;
            if (dir.includes('n')) top = bottom + d;
            else bottom = top - d;
          } else if (aspectRatio) {
            const rawW = Math.max(right - left, (top - bottom) / aspectRatio, minSize);
            const w = snapStep > 0 ? Math.max(minSize, snapToGrid(rawW, snapStep)) : rawW;
            const h = w * aspectRatio;
            if (dir.includes('e')) right = left + w;
            else left = right - w;
            if (dir.includes('n')) top = bottom + h;
            else bottom = top - h;
          }
        }

        const nextW = right - left;
        const nextH = top - bottom;
        const nextCenter = {
          x: (left + right) / 2,
          y: (bottom + top) / 2,
        };
        previewResizeNode(resizeDrag.nodeId, nextCenter, nextW, nextH);
        if (!resizeDrag.moved) {
          setResizeDrag({ ...resizeDrag, moved: true });
        }
        return;
      }

      if (nodeDrag) {
        const dx = posCm.x - nodeDrag.startCm.x;
        const dy = posCm.y - nodeDrag.startCm.y;
        if (Math.hypot(dx, dy) > 0.03 || nodeDrag.moved) {
          const nextPos: Record<string, PointCm> = {};
          for (const [id, orig] of Object.entries(nodeDrag.origPositions)) {
            nextPos[id] = { x: orig.x + dx, y: orig.y + dy };
          }
          const nextEdgeWps: Record<string, PointCm[]> = {};
          for (const [edgeId, origWps] of Object.entries(nodeDrag.origEdgeWaypoints)) {
            nextEdgeWps[edgeId] = origWps.map((pt) => ({
              x: pt.x + dx,
              y: pt.y + dy,
            }));
          }
          previewMoveNodes(nextPos, nextEdgeWps);
          if (!nodeDrag.moved) {
            setNodeDrag({ ...nodeDrag, moved: true });
          }
        }
        return;
      }

      if (portDrag) {
        setPortDrag({ ...portDrag, currentCm: posCm });
        return;
      }

      if (segDrag) {
        const coord = segDrag.isHoriz ? posCm.y : posCm.x;
        previewDragEdgeSegment(
          segDrag.edgeId,
          segDrag.initialPts,
          segDrag.segmentIdx,
          coord,
          segDrag.srcNormal,
          segDrag.tgtNormal,
          segDrag.srcIsTap,
          segDrag.tgtIsTap
        );
        if (!segDrag.moved) {
          setSegDrag({ ...segDrag, moved: true });
        }
        return;
      }

      if (braceDraft) {
        setBraceDraft({ ...braceDraft, currentCm: posCm });
        return;
      }

      if (marquee) {
        setMarquee({ ...marquee, currentCm: posCm });
      }
    },
    [
      braceDraft,
      clientToTikzCm,
      diagram.gridStepCm,
      marquee,
      nodeDrag,
      panDrag,
      portDrag,
      previewDragEdgeSegment,
      previewMoveNodes,
      previewResizeNode,
      resizeDrag,
      segDrag,
      setZoomPan,
      zoom,
    ]
  );

  const anyDragActive = Boolean(
    panDrag || nodeDrag || resizeDrag || portDrag || segDrag || braceDraft || marquee
  );

  useEffect(() => {
    if (!anyDragActive) return;

    const onWindowMove = (e: MouseEvent) => {
      // Safety net: if the mouse button was released outside our window, finalize immediately
      if (!panDrag && e.buttons === 0) {
        finalizeActiveDrag(e.clientX, e.clientY);
        return;
      }
      handleActivePointerMove(e.clientX, e.clientY, e.altKey);
    };

    const onWindowUp = (e: MouseEvent) => {
      finalizeActiveDrag(e.clientX, e.clientY);
    };

    const onWindowBlur = () => {
      finalizeActiveDrag();
    };

    window.addEventListener('mousemove', onWindowMove);
    window.addEventListener('mouseup', onWindowUp);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('mousemove', onWindowMove);
      window.removeEventListener('mouseup', onWindowUp);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [anyDragActive, finalizeActiveDrag, handleActivePointerMove, panDrag]);

  const handleCanvasMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    // Window listener handles active drags cleanly even outside the SVG bounds
    if (anyDragActive) return;
    handleActivePointerMove(e.clientX, e.clientY, e.altKey);
  };

  const handleCanvasMouseUp = (e: React.MouseEvent<SVGSVGElement>) => {
    finalizeActiveDrag(e.clientX, e.clientY);
  };

  // Drag-and-Drop directly from Left Palette onto Snapped Grid!
  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer.types.includes('application/x-tikz-node-kind')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    const kind = e.dataTransfer.getData(
      'application/x-tikz-node-kind'
    ) as NodeKind;
    if (kind && kind in NODE_PRESETS) {
      e.preventDefault();
      const posCm = clientToTikzCm(e.clientX, e.clientY);
      addNodeAt(kind, posCm);
    }
  };

  const handleMouseDownNode = (e: React.MouseEvent, node: DiagramNode) => {
    if (e.button === 1 || e.button === 2 || spacePressed) {
      // Let middle/right-drag pan anywhere on canvas, even starting over a node!
      return;
    }
    e.stopPropagation();
    setQuickSpawn(null);

    if (
      activeTool === 'wire_orth' ||
      activeTool === 'wire_straight' ||
      activeTool === 'wire_curved'
    ) {
      const posCm = clientToTikzCm(e.clientX, e.clientY);
      setPortDrag({
        source:
          node.kind === 'tap'
            ? { nodeId: node.id }
            : { nodeId: node.id, anchor: 'east' },
        currentCm: posCm,
      });
      return;
    }

    let nextSel: string[];
    if (e.shiftKey) {
      nextSel = selectedNodeIds.includes(node.id)
        ? selectedNodeIds.filter((id) => id !== node.id)
        : [...selectedNodeIds, node.id];
    } else {
      nextSel = selectedNodeIds.includes(node.id)
        ? selectedNodeIds
        : [node.id];
    }
    setSelection({ nodeIds: nextSel, edgeId: null, braceId: null });
    if (simMode && (node.kind === 'adc' || node.sim?.rfModel === 'adc')) {
      setSimActiveProbe(`node:${node.id}:digital`);
    }

    const collectInternalWaypoints = (
      positions: Record<string, PointCm>
    ): Record<string, PointCm[]> => {
      const out: Record<string, PointCm[]> = {};
      for (const ed of diagram.edges) {
        if (
          ed.waypoints.length > 0 &&
          ed.source.nodeId in positions &&
          ed.target.nodeId in positions
        ) {
          out[ed.id] = ed.waypoints.map((pt) => ({ ...pt }));
        }
      }
      return out;
    };

    if (node.kind === 'group_fit') {
      const memberIds = new Set(node.fitTargets ?? []);
      const origPositions: Record<string, PointCm> = {};
      for (const n of diagram.nodes) {
        if (memberIds.has(n.id) && n.kind !== 'group_fit') {
          origPositions[n.id] = { ...n.position };
        }
      }
      setNodeDrag({
        startCm: clientToTikzCm(e.clientX, e.clientY),
        origPositions,
        origEdgeWaypoints: collectInternalWaypoints(origPositions),
        beforeSnapshot: JSON.parse(JSON.stringify(diagram)) as DiagramDocument,
        moved: false,
      });
      return;
    }

    const origPositions: Record<string, PointCm> = {};
    for (const n of diagram.nodes) {
      if (nextSel.includes(n.id) && n.kind !== 'group_fit') {
        origPositions[n.id] = { ...n.position };
      }
    }
    setNodeDrag({
      startCm: clientToTikzCm(e.clientX, e.clientY),
      origPositions,
      origEdgeWaypoints: collectInternalWaypoints(origPositions),
      beforeSnapshot: JSON.parse(JSON.stringify(diagram)) as DiagramDocument,
      moved: false,
    });
  };

  const darkCanvas = canvasTheme === 'dark';
  const defaultInk = darkCanvas ? '#f4f4f5' : '#18181b';
  const subGridPx = (diagram.gridStepCm || 0.25) * CM_TO_PX;

  const inlineOverlayPos = (() => {
    if (!inlineEditTarget) return null;
    if (inlineEditTarget.kind === 'node') {
      const n = diagram.nodes.find((nd) => nd.id === inlineEditTarget.id);
      if (!n) return null;
      const box = getNodeBoxCm(n, diagram.nodes, measuredLabels);
      const sc = tikzToScreen(
        box.x,
        n.kind === 'group_fit' ? box.y + box.heightCm / 2 + 0.2 : box.y
      );
      return { x: pan.x + sc.x * zoom, y: pan.y + sc.y * zoom };
    }
    if (inlineEditTarget.kind === 'edge') {
      const ed = diagram.edges.find((e) => e.id === inlineEditTarget.id);
      if (!ed) return null;
      const pts = computeEdgePoints(
        ed,
        diagram.nodes,
        diagram.gridStepCm,
        measuredLabels
      );
      if (pts.length === 0) return null;
      const mid = pts[Math.floor(pts.length / 2)];
      const sc = tikzToScreen(mid.x, mid.y);
      return { x: pan.x + sc.x * zoom, y: pan.y + sc.y * zoom };
    }
    if (inlineEditTarget.kind === 'brace') {
      const br = diagram.braces.find((b) => b.id === inlineEditTarget.id);
      if (!br) return null;
      const sc = tikzToScreen(
        (br.start.x + br.end.x) / 2,
        (br.start.y + br.end.y) / 2
      );
      return { x: pan.x + sc.x * zoom, y: pan.y + sc.y * zoom };
    }
    return null;
  })();

  const fitGroups = diagram.nodes.filter((n) => n.kind === 'group_fit');
  const regularNodes = diagram.nodes.filter((n) => n.kind !== 'group_fit');
  const byId = new Map(diagram.nodes.map((n) => [n.id, n]));

  return (
    <div
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: 'relative',
        flex: 1,
        height: '100%',
        overflow: 'hidden',
        background: darkCanvas ? '#18181b' : '#fafaf9',
      }}
    >
      <svg
        ref={svgRef}
        width="100%"
        height="100%"
        onWheel={handleWheel}
        onMouseDown={handleCanvasMouseDown}
        onMouseMove={handleCanvasMouseMove}
        onMouseUp={handleCanvasMouseUp}
        style={{
          display: 'block',
          cursor:
            panDrag || spacePressed
              ? 'grabbing'
              : activeTool === 'select'
                ? 'default'
                : 'crosshair',
        }}
      >
        <defs>
          <pattern
            id="tikz-subgrid"
            width={subGridPx}
            height={subGridPx}
            patternUnits="userSpaceOnUse"
          >
            <circle
              cx={0}
              cy={0}
              r={0.85}
              fill={darkCanvas ? '#3f3f46' : '#d6d3d1'}
            />
          </pattern>
          <pattern
            id="tikz-cmgrid"
            width={CM_TO_PX}
            height={CM_TO_PX}
            patternUnits="userSpaceOnUse"
          >
            <rect width={CM_TO_PX} height={CM_TO_PX} fill="url(#tikz-subgrid)" />
            <path
              d={`M ${CM_TO_PX} 0 L 0 0 0 ${CM_TO_PX}`}
              fill="none"
              stroke={
                darkCanvas
                  ? 'rgba(255,255,255,0.06)'
                  : 'rgba(24,24,27,0.065)'
              }
              strokeWidth={1}
            />
          </pattern>

          <marker
            id="arrow-latex"
            viewBox="0 0 10 8"
            refX="9.2"
            refY="4"
            markerWidth="7.5"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 0.5 L 10 4 L 0 7.5 z" fill="context-stroke" />
          </marker>
          <marker
            id="arrow-stealth"
            viewBox="0 0 10 8"
            refX="9.2"
            refY="4"
            markerWidth="7.5"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 0.5 L 10 4 L 0 7.5 L 2.6 4 z" fill="context-stroke" />
          </marker>
        </defs>

        <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
          <rect
            data-bg="true"
            x={-6000}
            y={-6000}
            width={12000}
            height={12000}
            fill="url(#tikz-cmgrid)"
          />

          <line
            x1={-14}
            y1={0}
            x2={14}
            y2={0}
            stroke={darkCanvas ? '#52525b' : '#a8a29e'}
            strokeWidth={1}
          />
          <line
            x1={0}
            y1={-14}
            x2={0}
            y2={14}
            stroke={darkCanvas ? '#52525b' : '#a8a29e'}
            strokeWidth={1}
          />

          {/* Layer 1: Subsystem fit containers */}
          {fitGroups.map((grp) => (
            <NodeShapeSvg
              key={grp.id}
              node={grp}
              allNodes={diagram.nodes}
              measuredLabels={measuredLabels}
              selected={selectedNodeIds.includes(grp.id)}
              showResizeHandles={false}
              darkCanvas={darkCanvas}
              katexMacros={katexMacros}
              showPorts={false}
              onMouseDownNode={handleMouseDownNode}
              onDoubleClickNode={(e, n) => {
                e.stopPropagation();
                setInlineEditTarget({ kind: 'node', id: n.id });
              }}
              onStartPortDrag={() => {}}
              onCompletePortDrop={() => {}}
            />
          ))}

          {/* Layer 2: Edges */}
          {diagram.edges.map((edge: DiagramEdge) => {
            const ptsCm = computeEdgePoints(
              edge,
              diagram.nodes,
              diagram.gridStepCm,
              measuredLabels
            );
            if (ptsCm.length < 2) return null;
            const ptsPx = ptsCm.map((p) => tikzToScreen(p.x, p.y));
            const isSel = selectedEdgeId === edge.id;
            const probeKey = `edge:${edge.id}`;
            const isActiveProbe = simMode && simActiveProbe === probeKey;
            const isPinnedProbe = simMode && simPinnedProbes.includes(probeKey);
            const stroke = isSel
              ? '#2563eb'
              : isActiveProbe
                ? '#06b6d4'
                : isPinnedProbe
                  ? '#a855f7'
                  : resolveXcolorToCss(edge.color, defaultInk);
            const sw =
              edge.lineWidth === 'thin'
                ? 1.2
                : edge.lineWidth === 'very thick'
                  ? 2.8
                  : 1.9;
            const dash =
              edge.lineStyle === 'dashed'
                ? '6 4'
                : edge.lineStyle === 'dotted'
                  ? '2 3'
                  : undefined;

            const tgtNode = byId.get(edge.target.nodeId);
            const effArrow =
              edge.arrow ?? (tgtNode?.kind === 'tap' ? 'none' : '->');
            const markerType =
              effArrow === '-Stealth' ||
              (effArrow === '->' && diagram.defaultArrow === '-Stealth')
                ? 'url(#arrow-stealth)'
                : 'url(#arrow-latex)';

            const dPath =
              edge.routing === 'curved' && ptsPx.length === 3
                ? `M ${ptsPx[0].x} ${ptsPx[0].y} Q ${ptsPx[1].x} ${ptsPx[1].y} ${ptsPx[2].x} ${ptsPx[2].y}`
                : ptsPx
                    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.y}`)
                    .join(' ');

            const midIdx = Math.floor((ptsPx.length - 1) / 2);
            const labelAnchorPx =
              edge.routing === 'curved' && ptsPx.length === 3
                ? {
                    x:
                      0.25 * ptsPx[0].x +
                      0.5 * ptsPx[1].x +
                      0.25 * ptsPx[2].x,
                    y:
                      0.25 * ptsPx[0].y +
                      0.5 * ptsPx[1].y +
                      0.25 * ptsPx[2].y -
                      16,
                  }
                : {
                    x: (ptsPx[midIdx].x + ptsPx[midIdx + 1].x) / 2,
                    y: (ptsPx[midIdx].y + ptsPx[midIdx + 1].y) / 2 - 16,
                  };

            return (
              <g key={edge.id}>
                <path
                  d={dPath}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={14}
                  style={{
                    cursor: activeTool === 'tap' ? 'copy' : 'pointer',
                  }}
                  onMouseDown={(e) => {
                    if (e.button === 1 || e.button === 2 || spacePressed) return;
                    e.stopPropagation();
                    if (activeTool === 'tap') {
                      insertTapOnEdge(
                        edge.id,
                        clientToTikzCm(e.clientX, e.clientY)
                      );
                      return;
                    }
                    if (simMode) {
                      if (e.shiftKey) {
                        toggleSimPinnedProbe(probeKey);
                      } else {
                        setSimActiveProbe(probeKey);
                      }
                    }
                    setSelection({
                      nodeIds: [],
                      edgeId: edge.id,
                      braceId: null,
                    });
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setInlineEditTarget({ kind: 'edge', id: edge.id });
                  }}
                />
                <path
                  d={dPath}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={isSel ? sw + 0.5 : sw}
                  strokeDasharray={dash}
                  markerEnd={effArrow !== 'none' ? markerType : undefined}
                  markerStart={effArrow === '<->' ? markerType : undefined}
                  style={{ pointerEvents: 'none' }}
                />

                {edge.label && (
                  <foreignObject
                    x={labelAnchorPx.x - 140}
                    y={labelAnchorPx.y - 14}
                    width={280}
                    height={32}
                    style={{ overflow: 'visible', pointerEvents: 'none' }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'center',
                      }}
                    >
                      <KatexLabel
                        latex={edge.label}
                        macros={katexMacros}
                        color={defaultInk}
                        baseFontPt={10}
                      />
                    </div>
                  </foreignObject>
                )}

                {edge.polaritySign && ptsPx.length >= 2 && (
                  <text
                    x={
                      ptsPx[ptsPx.length - 1].x +
                      (Math.abs(
                        ptsPx[ptsPx.length - 1].x - ptsPx[ptsPx.length - 2].x
                      ) > 2
                        ? ptsPx[ptsPx.length - 1].x >
                          ptsPx[ptsPx.length - 2].x
                          ? -13
                          : 13
                        : 11)
                    }
                    y={
                      ptsPx[ptsPx.length - 1].y +
                      (Math.abs(
                        ptsPx[ptsPx.length - 1].y - ptsPx[ptsPx.length - 2].y
                      ) > 2
                        ? ptsPx[ptsPx.length - 1].y >
                          ptsPx[ptsPx.length - 2].y
                          ? -13
                          : 15
                        : -9)
                    }
                    fontSize={13}
                    fontFamily="KaTeX_Main, Georgia, serif"
                    fontWeight={600}
                    textAnchor="middle"
                    fill={defaultInk}
                    style={{ pointerEvents: 'none', userSelect: 'none' }}
                  >
                    {edge.polaritySign === '\\pm'
                      ? '±'
                      : edge.polaritySign === '-'
                        ? '−'
                        : '+'}
                  </text>
                )}

                {isSel &&
                  edge.routing === 'orthogonal' &&
                  ptsPx.slice(0, -1).map((aPx, segIdx) => {
                    const bPx = ptsPx[segIdx + 1];
                    const segLen = Math.hypot(bPx.x - aPx.x, bPx.y - aPx.y);
                    if (segLen < 16) return null;
                    const isHoriz =
                      Math.abs(aPx.y - bPx.y) <= Math.abs(aPx.x - bPx.x);
                    const mx = (aPx.x + bPx.x) / 2;
                    const my = (aPx.y + bPx.y) / 2;
                    return (
                      <g
                        key={segIdx}
                        style={{
                          cursor: isHoriz ? 'ns-resize' : 'ew-resize',
                        }}
                        onMouseDown={(e) => {
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          e.preventDefault();
                          const srcNode = byId.get(edge.source.nodeId);
                          const tgtNode = byId.get(edge.target.nodeId);
                          const srcResolved = srcNode
                            ? resolveEndpointPosition(
                                srcNode,
                                edge.source,
                                tgtNode,
                                true,
                                diagram.nodes,
                                measuredLabels
                              )
                            : undefined;
                          const tgtResolved = tgtNode
                            ? resolveEndpointPosition(
                                tgtNode,
                                edge.target,
                                srcNode,
                                false,
                                diagram.nodes,
                                measuredLabels
                              )
                            : undefined;
                          setSegDrag({
                            edgeId: edge.id,
                            segmentIdx: segIdx,
                            isHoriz,
                            initialPts: ptsCm.map((p) => ({ ...p })),
                            srcNormal: srcResolved?.normal ?? 'east',
                            tgtNormal: tgtResolved?.normal ?? 'west',
                            srcIsTap: srcNode?.kind === 'tap',
                            tgtIsTap: tgtNode?.kind === 'tap',
                            beforeSnapshot: JSON.parse(
                              JSON.stringify(diagram)
                            ) as DiagramDocument,
                            moved: false,
                          });
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          resetEdgeRoute(edge.id);
                        }}
                      >
                        <title>Drag to route segment. Double-click to reset route.</title>
                        <rect
                          x={mx - (isHoriz ? 12 : 7)}
                          y={my - (isHoriz ? 7 : 12)}
                          width={isHoriz ? 24 : 14}
                          height={isHoriz ? 14 : 24}
                          fill="transparent"
                        />
                        <rect
                          x={mx - (isHoriz ? 10 : 3.5)}
                          y={my - (isHoriz ? 3.5 : 10)}
                          width={isHoriz ? 20 : 7}
                          height={isHoriz ? 7 : 20}
                          rx={3.5}
                          fill="#2563eb"
                          stroke="#ffffff"
                          strokeWidth={1.3}
                        />
                      </g>
                    );
                  })}
              </g>
            );
          })}

          {/* Layer 3: Curly Braces */}
          {diagram.braces.map((br: BraceAnnotation) => {
            const p1 = tikzToScreen(br.start.x, br.start.y);
            const p2 = tikzToScreen(br.end.x, br.end.y);
            const isSel = selectedBraceId === br.id;
            const { d, labelPos } = buildCurvedBracePath(
              p1,
              p2,
              br.amplitudePt ?? 5,
              br.mirror
            );
            return (
              <g
                key={br.id}
                onMouseDown={(e) => {
                  if (e.button !== 0) return;
                  e.stopPropagation();
                  setSelection({
                    nodeIds: [],
                    edgeId: null,
                    braceId: br.id,
                  });
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setInlineEditTarget({ kind: 'brace', id: br.id });
                }}
                style={{ cursor: 'pointer' }}
              >
                <path d={d} fill="none" stroke="transparent" strokeWidth={14} />
                <path
                  d={d}
                  fill="none"
                  stroke={isSel ? '#2563eb' : defaultInk}
                  strokeWidth={1.7}
                />
                {br.label && (
                  <foreignObject
                    x={labelPos.x - 120}
                    y={labelPos.y - 12}
                    width={240}
                    height={28}
                    style={{ overflow: 'visible', pointerEvents: 'none' }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'center' }}>
                      <KatexLabel
                        latex={br.label}
                        macros={katexMacros}
                        color={defaultInk}
                        baseFontPt={10}
                      />
                    </div>
                  </foreignObject>
                )}
              </g>
            );
          })}

          {/* Layer 4: Regular Nodes */}
          {regularNodes.map((node) => {
            const isSel = selectedNodeIds.includes(node.id);
            return (
              <g
                key={node.id}
                onMouseEnter={() => setHoveredNodeId(node.id)}
                onMouseLeave={() =>
                  setHoveredNodeId((prev) => (prev === node.id ? null : prev))
                }
              >
                <NodeShapeSvg
                  node={node}
                  allNodes={diagram.nodes}
                  measuredLabels={measuredLabels}
                  selected={isSel}
                  showResizeHandles={isSel && selectedNodeIds.length === 1}
                  darkCanvas={darkCanvas}
                  katexMacros={katexMacros}
                  showPorts={
                    hoveredNodeId === node.id ||
                    Boolean(portDrag) ||
                    activeTool === 'wire_orth' ||
                    activeTool === 'wire_straight' ||
                    activeTool === 'wire_curved'
                  }
                  isDraggingNonPort={Boolean(
                    resizeDrag || nodeDrag || segDrag || panDrag
                  )}
                  isPortDragging={Boolean(portDrag)}
                  simMode={simMode}
                  simUnassignedEndpoints={simUnassignedByNode.get(node.id)}
                  antennaLinkDir={antennaLinkDirByNode.get(node.id)}
                  onMeasuredLabel={setMeasuredNodeLabel}
                  onMouseDownNode={handleMouseDownNode}
                  onDoubleClickNode={(e, n) => {
                    e.stopPropagation();
                    if (n.kind !== 'tap') {
                      setInlineEditTarget({ kind: 'node', id: n.id });
                    }
                  }}
                  onStartPortDrag={(e, endpoint) => {
                    if (e.button !== 0) return;
                    setPortDrag({
                      source: endpoint,
                      currentCm: clientToTikzCm(e.clientX, e.clientY),
                    });
                  }}
                  onCompletePortDrop={(_e, targetEndpoint) => {
                    if (portDrag) {
                      connectPorts(portDrag.source, targetEndpoint);
                      setPortDrag(null);
                    }
                  }}
                  onStartResize={(e, targetNode, dir) => {
                    if (e.button !== 0) return;
                    const origBox = getNodeBoxCm(
                      targetNode,
                      diagram.nodes,
                      measuredLabels
                    );
                    const rot = normalizeRotationDeg(targetNode.rotationDeg);
                    const isQuarterTurn = Math.abs((rot % 180) - 90) < 1e-3;
                    setResizeDrag({
                      nodeId: targetNode.id,
                      dir,
                      circular: isCircularNodeKind(targetNode.kind),
                      aspectRatio: isTriangleNodeKind(targetNode.kind)
                        ? isQuarterTurn
                          ? TRIANGLE_ALTITUDE_TO_BASE
                          : TRIANGLE_BASE_TO_ALTITUDE
                        : undefined,
                      origBox,
                      beforeSnapshot: JSON.parse(
                        JSON.stringify(diagram)
                      ) as DiagramDocument,
                      moved: false,
                    });
                  }}
                  onResetAutoscale={(targetNode) =>
                    resetNodeAutoscale(targetNode.id)
                  }
                />
                {simMode && (() => {
                  const nodeBox = getNodeBoxCm(node, diagram.nodes, measuredLabels);
                  const cPx = tikzToScreen(nodeBox.x, nodeBox.y);
                  const hasErr = simErrorNodeIds.has(node.id);
                  const badge = simResult?.stageBadges?.[node.id];

                  if (!hasErr && !badge) return null;

                  return (
                    <g style={{ pointerEvents: 'none' }}>
                      {hasErr && (
                        <rect
                          x={cPx.x - (nodeBox.widthCm * CM_TO_PX) / 2 - 4}
                          y={cPx.y - (nodeBox.heightCm * CM_TO_PX) / 2 - 4}
                          width={nodeBox.widthCm * CM_TO_PX + 8}
                          height={nodeBox.heightCm * CM_TO_PX + 8}
                          rx={5}
                          fill="none"
                          stroke="#ef4444"
                          strokeWidth={1.8}
                          strokeDasharray="4 2"
                        />
                      )}
                      {badge && (
                        <g
                          transform={`translate(${cPx.x}, ${cPx.y + (nodeBox.heightCm * CM_TO_PX) / 2 + 12})`}
                        >
                          <rect
                            x={-28}
                            y={-7}
                            width={56}
                            height={14}
                            rx={3}
                            fill={badge.warnings.length > 0 ? '#7f1d1d' : '#0f172a'}
                            stroke={badge.warnings.length > 0 ? '#ef4444' : '#334155'}
                            strokeWidth={0.9}
                          />
                          <text
                            y={3}
                            textAnchor="middle"
                            fontSize={7.5}
                            fontWeight={600}
                            fill={badge.warnings.length > 0 ? '#fecaca' : '#e2e8f0'}
                          >
                            {badge.warnings.length > 0 ? badge.warnings[0] : badge.metric}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })()}
              </g>
            );
          })}

          {portDrag &&
            (() => {
              const srcNode = byId.get(portDrag.source.nodeId);
              if (!srcNode) return null;
              const resolved = resolveEndpointPosition(
                srcNode,
                portDrag.source,
                undefined,
                true,
                diagram.nodes,
                measuredLabels
              );
              const a = tikzToScreen(resolved.point.x, resolved.point.y);
              const b = tikzToScreen(
                portDrag.currentCm.x,
                portDrag.currentCm.y
              );
              const midX = (a.x + b.x) / 2;
              const midY = (a.y + b.y) / 2;
              const srcHoriz =
                resolved.normal === 'east' || resolved.normal === 'west';
              const d =
                activeTool === 'wire_straight'
                  ? `M ${a.x} ${a.y} L ${b.x} ${b.y}`
                  : srcHoriz
                    ? `M ${a.x} ${a.y} L ${midX} ${a.y} L ${midX} ${b.y} L ${b.x} ${b.y}`
                    : `M ${a.x} ${a.y} L ${a.x} ${midY} L ${b.x} ${midY} L ${b.x} ${b.y}`;
              return (
                <path
                  d={d}
                  fill="none"
                  stroke="#2563eb"
                  strokeWidth={1.8}
                  strokeDasharray="5 4"
                  markerEnd="url(#arrow-latex)"
                  style={{ pointerEvents: 'none' }}
                />
              );
            })()}

          {braceDraft &&
            (() => {
              const p1 = tikzToScreen(
                braceDraft.startCm.x,
                braceDraft.startCm.y
              );
              const p2 = tikzToScreen(
                braceDraft.currentCm.x,
                braceDraft.currentCm.y
              );
              const { d } = buildCurvedBracePath(p1, p2, 5, false);
              return (
                <path
                  d={d}
                  fill="none"
                  stroke="#2563eb"
                  strokeWidth={1.6}
                  strokeDasharray="4 3"
                />
              );
            })()}

          {marquee &&
            (() => {
              const p1 = tikzToScreen(marquee.startCm.x, marquee.startCm.y);
              const p2 = tikzToScreen(
                marquee.currentCm.x,
                marquee.currentCm.y
              );
              return (
                <rect
                  x={Math.min(p1.x, p2.x)}
                  y={Math.min(p1.y, p2.y)}
                  width={Math.abs(p2.x - p1.x)}
                  height={Math.abs(p2.y - p1.y)}
                  fill="rgba(59,130,246,0.08)"
                  stroke="#3b82f6"
                  strokeWidth={1}
                  strokeDasharray="4 3"
                />
              );
            })()}
        </g>
      </svg>

      {quickSpawn && (
        <div
          className="floating-card"
          style={{
            position: 'fixed',
            left: Math.min(quickSpawn.clientX, window.innerWidth - 215),
            top: Math.min(quickSpawn.clientY, window.innerHeight - 285),
            zIndex: 40,
            width: 196,
          }}
        >
          <div className="floating-card-header">
            <span>Connect new block</span>
            <button className="icon-btn" onClick={() => setQuickSpawn(null)}>
              ×
            </button>
          </div>
          <div className="quick-spawn-list">
            {QUICK_SPAWN_KINDS.map((item) => (
              <button
                key={item.kind}
                className="quick-spawn-item"
                onClick={() => {
                  addNodeAt(item.kind, quickSpawn.posCm, quickSpawn.source);
                  setQuickSpawn(null);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {inlineEditTarget && inlineOverlayPos && (
        <div
          className="floating-card"
          style={{
            position: 'absolute',
            left: Math.max(12, inlineOverlayPos.x - 145),
            top: Math.max(12, inlineOverlayPos.y + 24),
            width: 290,
            zIndex: 35,
          }}
        >
          <div className="floating-card-header">
            <span>LaTeX Label ($math$ or text)</span>
            <button
              className="mini-pill"
              onClick={() =>
                setInlineDraft((prev) =>
                  prev.startsWith('$') && prev.endsWith('$')
                    ? prev
                    : `$${prev}$`
                )
              }
            >
              Wrap $...$
            </button>
          </div>
          <input
            autoFocus
            className="text-input mono"
            value={inlineDraft}
            onChange={(e) => setInlineDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitInlineEdit();
              } else if (e.key === 'Escape') {
                setInlineEditTarget(null);
              }
            }}
            placeholder="e.g. MCU (RP$2350$) or $G(s)$"
          />
          <div className="inline-katex-preview">
            <KatexLabel
              latex={inlineDraft}
              macros={katexMacros}
              baseFontPt={10}
            />
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button
              className="btn-secondary"
              onClick={() => setInlineEditTarget(null)}
            >
              Cancel
            </button>
            <button className="btn-primary" onClick={commitInlineEdit}>
              Apply
            </button>
          </div>
        </div>
      )}

      <div className="canvas-hud">
        <span>Grid: {diagram.gridStepCm} cm</span>
        <span>·</span>
        <span>Zoom: {Math.round(zoom * 100)}%</span>
        <span>·</span>
        <span>
          Scroll: Zoom · Mid/Right-drag: Pan · R: Rotate · X/Y: Flip · Handles: Rescale · Ctrl+C/V/D
        </span>
      </div>
    </div>
  );
};
