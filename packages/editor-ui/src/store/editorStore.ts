import { create } from 'zustand';
import {
  type BraceAnnotation,
  type CardinalSide,
  type DiagramDocument,
  type DiagramEdge,
  type DiagramNode,
  type DiagramSimConfig,
  type EdgeRoutingMode,
  type EdgeSimConfig,
  type EndpointRef,
  type MeasuredNodeLabelMap,
  type NodeKind,
  type NodePortDef,
  type NodeSimConfig,
  type PlanningDoc,
  type PointCm,
  type PortPolarity,
  type RfSweepConfig,
  type SimValidationResult,
  type SizeCm,
  TIKZ_TOTAL_PAD_CM,
  addMimoPortToNode,
  autoLayoutDiagram,
  dragOrthogonalSegmentFromPoints,
  emitTikzPicture,
  generateUniqueId,
  getNodeBoxCm,
  importTopologicalDsl,
  insertWireTapOnEdge,
  inverseTransformCardinalSide,
  isCircularNodeKind,
  isTriangleNodeKind,
  NODE_PRESETS,
  normalizeRotationDeg,
  parseTikzPicture,
  removeMimoPortFromNode,
  snapPoint,
  transformCardinalSide,
  TRIANGLE_BASE_TO_ALTITUDE,
  validateDiagramSim,
  wrapNodesInSubsystem,
} from '@tikz-studio/tikz-core';
import {
  type ElectronDiagramEntry,
  type RfPartUi,
  type SimRunResultUi,
  type SimWorkerStatusUi,
  getHostBridge,
} from '../bridge/hostBridge.js';

export type ActiveTool =
  | 'select'
  | NodeKind
  | 'wire_orth'
  | 'wire_straight'
  | 'wire_curved'
  | 'brace';

export type BottomDrawerTab = 'none' | 'code' | 'llm' | 'preview' | 'simulate';

export const DEFAULT_DEMO_TIKZ = `\\begin{tikzpicture}[
  >=Latex,
  block/.style={draw, rectangle, thick, minimum height=1.0cm, minimum width=1.5cm, align=center},
  sum/.style={draw, circle, thick, minimum size=0.65cm, inner sep=0pt},
  saturation/.style={draw, rectangle, thick, minimum height=1.0cm, minimum width=1.1cm, path picture={
    \\draw[thin, gray!65] ([xshift=3pt]path picture bounding box.west) -- ([xshift=-3pt]path picture bounding box.east);
    \\draw[thin, gray!65] ([yshift=-3pt]path picture bounding box.north) -- ([yshift=3pt]path picture bounding box.south);
    \\draw[thick] ($(path picture bounding box.south west)!0.15!(path picture bounding box.north east)$)
      -- ($(path picture bounding box.south)!0.15!(path picture bounding box.north) + (-0.14cm,-0.22cm)$)
      -- ($(path picture bounding box.north)!0.15!(path picture bounding box.south) + (0.14cm,0.22cm)$)
      -- ($(path picture bounding box.north east)!0.15!(path picture bounding box.south west)$);
  }},
  branch/.style={fill, circle, inner sep=0pt, minimum size=3.8pt},
  subsystem/.style={draw, dashed, rounded corners=3pt, inner sep=9pt, thick, draw=black!65}
]
  % @diagram-doc: {"role":"Closed-loop BLDC motor velocity controller","module":"firmware/control/"}
  % @doc r: {"role":"Target velocity setpoint","contract":"f32 (rad/s)","module":"api/command.rs"}
  \\node (r) at (0, 0) {$r(t)$};
  \\node[sum, label={[font=\\scriptsize, inner sep=1pt]155:$+$}, label={[font=\\scriptsize, inner sep=1pt]-115:$-$}] (sum1) at (1.5, 0) {};
  % @doc C: {"role":"Anti-windup PI velocity controller","contract":"err (rad/s) -> u_cmd (V)","module":"firmware/control/pi.rs"}
  \\node[block, fill=blue!10] (C) at (3.5, 0) {$K_p + \\frac{K_i}{s}$};
  % @doc sat: {"role":"Bus PWM voltage clamp","contract":"[-24V, +24V]"}
  \\node[saturation, fill=orange!15] (sat) at (5.5, 0) {};
  \\node (d) at (6.25, 0.75) {$d(t)$};
  % @doc P: {"role":"Motor & load dynamics","contract":"[d, u_sat] -> omega","module":"sim/plant_model.py"}
  \\node[block, fill=green!10, minimum height=1.25cm] (P) at (8, 0) {$\\frac{K_m}{\\tau s + 1}$};
  \\node[branch] (tap1) at (9.75, 0) {};
  \\node (y) at (11, 0) {$y(t)$};

  % @doc ctrl_group: {"role":"1kHz inner actuation loop","module":"firmware/control/"}
  \\node[subsystem, fit=(C)(sat), label=above:{\\footnotesize Actuator \\& PI Controller}] (ctrl_group) {};

  \\draw[->, thick] (r.east) -- (sum1.west);
  \\draw[->, thick] (sum1.east) -- (C.west);
  \\draw[->, thick] (C.east) -- (sat.west);
  \\draw[->, thick] (d.east) |- ([yshift=0.25cm]P.west);
  \\draw[->, thick] (sat.east) -- ([yshift=-0.25cm]P.west);
  \\draw[thick] (P.east) -- (tap1);
  \\draw[->, thick] (tap1) -- (y.west);
  \\draw[->, thick] (tap1) -- (9.75, -1.5) -| (sum1.south);
\\end{tikzpicture}`;

const NODE_ID_PREFIXES: Partial<Record<NodeKind, string>> = {
  rf_amp: 'amp',
  vga: 'vga',
  mixer: 'mix',
  lo: 'lo',
  vco: 'vco',
  pll_vco: 'pll',
  chirp: 'chirp',
  lpf: 'lpf',
  bpf: 'bpf',
  hpf: 'hpf',
  antenna: 'ant',
  circulator: 'circ',
  coupler: 'cpl',
  splitter: 'split',
  fixed_attenuator: 'att',
  attenuator: 'att',
  rf_switch: 'trsw',
  phase_shifter: 'ps',
  freq_mult: 'mult',
  adc: 'adc',
  dac: 'dac',
  block: 'G',
  gain: 'K',
  sum: 'sum',
  product: 'prod',
  integrator: 'int',
  delay: 'z',
  io: 'sig',
  tap: 'tap',
  saturation: 'sat',
  deadzone: 'dz',
  switch: 'sw',
  step: 'step',
  sine: 'sin',
  mux: 'mux',
  demux: 'demux',
  decision: 'dec',
  state: 'q',
  accepting_state: 'qf',
};

export interface ClipboardPayload {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  pasteCount: number;
}

export interface EditorState {
  diagram: DiagramDocument;
  rawTikz: string;
  revision: number;
  lastEmittedTikz: string;
  measuredLabels: MeasuredNodeLabelMap;

  filePath?: string;
  figureTitle?: string;
  katexMacros: Record<string, string>;
  preambleStyleNames: string[];

  electronRootPath?: string;
  electronActiveFile?: string;
  electronActiveFigureIndex?: number;
  electronEntries: ElectronDiagramEntry[];

  activeTool: ActiveTool;
  selectedNodeIds: string[];
  selectedEdgeId: string | null;
  selectedBraceId: string | null;
  clipboard: ClipboardPayload | null;
  inlineEditTarget:
    | { kind: 'node'; id: string }
    | { kind: 'edge'; id: string }
    | { kind: 'brace'; id: string }
    | null;

  zoom: number;
  pan: { x: number; y: number };
  canvasTheme: 'paper' | 'dark';
  activeDrawer: BottomDrawerTab;
  showWorkbenchRail: boolean;
  showPalette: boolean;
  showInspector: boolean;
  workbenchRailWidth: number;
  paletteWidth: number;
  inspectorWidth: number;
  drawerHeight: number;
  llmSplitRatio: number;
  toastMessage: { text: string; kind: 'info' | 'error' } | null;

  previewLoading: boolean;
  previewSvg: string | null;
  previewError: string | null;

  // Simulation Mode state
  simMode: boolean;
  inspectorTab: 'design' | 'simulate';
  simWorkerStatus: SimWorkerStatusUi;
  simPartsLibrary: RfPartUi[];
  simValidation: SimValidationResult | null;
  simRunning: boolean;
  simResult: SimRunResultUi | null;
  simError: string | null;
  simActiveProbe: string | null;
  simPinnedProbes: string[];

  undoStack: DiagramDocument[];
  redoStack: DiagramDocument[];

  initFromHost: (payload: {
    tikzCode: string;
    revision: number;
    filePath?: string;
    figureTitle?: string;
    katexMacros?: Record<string, string>;
    preambleStyleNames?: string[];
  }) => void;
  setMeasuredNodeLabel: (nodeId: string, size: SizeCm) => void;
  setElectronWorkspace: (payload: {
    rootPath?: string;
    activeFilePath?: string;
    activeFigureIndex?: number;
    entries: ElectronDiagramEntry[];
  }) => void;
  setToast: (msg: { text: string; kind: 'info' | 'error' } | null) => void;
  setTexPreviewResult: (res: {
    ok: boolean;
    svg?: string;
    error?: string;
  }) => void;
  requestTexPreview: () => void;

  setActiveTool: (tool: ActiveTool) => void;
  setSelection: (sel: {
    nodeIds?: string[];
    edgeId?: string | null;
    braceId?: string | null;
  }) => void;
  selectAll: () => void;
  copySelection: () => void;
  pasteClipboard: () => void;
  duplicateSelection: () => void;

  setInlineEditTarget: (target: EditorState['inlineEditTarget']) => void;
  setZoomPan: (zoom: number, pan: { x: number; y: number }) => void;
  setCanvasTheme: (theme: 'paper' | 'dark') => void;
  setActiveDrawer: (tab: BottomDrawerTab) => void;
  toggleWorkbenchRail: () => void;
  togglePalette: () => void;
  toggleInspector: () => void;
  setPanelSize: (
    panel: 'workbench' | 'palette' | 'inspector' | 'drawer' | 'llmSplit',
    value: number
  ) => void;
  resetPanelLayout: () => void;
  setGridStep: (stepCm: number) => void;

  commitDiagram: (next: DiagramDocument, pushHistory?: boolean) => void;
  undo: () => void;
  redo: () => void;

  addNodeAt: (
    kind: NodeKind,
    posCm: PointCm,
    connectFrom?: EndpointRef
  ) => DiagramNode;
  previewMoveNodes: (
    positionsById: Record<string, PointCm>,
    edgeWaypointsById?: Record<string, PointCm[]>
  ) => void;
  previewResizeNode: (
    nodeId: string,
    centerCm: PointCm,
    widthCm: number,
    heightCm: number
  ) => void;
  setNodeManualSize: (
    nodeId: string,
    widthCm: number,
    heightCm: number
  ) => void;
  resetNodeAutoscale: (nodeId: string) => void;
  rotateSelectedNodes: (deltaDeg: number) => void;
  setNodeRotation: (nodeId: string, deg: number) => void;
  flipSelectedNodes: (axis: 'x' | 'y') => void;
  resetNodeTransform: (nodeId: string) => void;
  commitCurrentAsHistoryCheckpoint: (beforeDragSnapshot: DiagramDocument) => void;
  updateNode: (
    nodeId: string,
    patcher: (node: DiagramNode) => DiagramNode
  ) => void;
  addPortOnSide: (nodeId: string, side: CardinalSide) => void;
  removePort: (nodeId: string, portId: string) => void;
  connectPorts: (
    source: EndpointRef,
    target: EndpointRef,
    routing?: EdgeRoutingMode
  ) => void;
  updateEdge: (
    edgeId: string,
    patcher: (edge: DiagramEdge) => DiagramEdge
  ) => void;
  previewDragEdgeSegment: (
    edgeId: string,
    initialPts: PointCm[],
    segmentIdx: number,
    newCoordCm: number,
    srcNormal?: CardinalSide,
    tgtNormal?: CardinalSide,
    srcIsTap?: boolean,
    tgtIsTap?: boolean
  ) => void;
  resetEdgeRoute: (edgeId: string) => void;
  insertTapOnEdge: (edgeId: string, posCm?: PointCm) => void;
  wrapSelectedInSubsystem: (caption?: string) => void;
  addBraceAnnotation: (startCm: PointCm, endCm: PointCm) => void;
  updateBrace: (braceId: string, patch: Partial<BraceAnnotation>) => void;
  updateDiagramDoc: (title: string | undefined, doc: PlanningDoc) => void;
  deleteSelected: () => void;
  runAutoLayout: () => Promise<void>;
  importFromDsl: (dslInput: string) => Promise<void>;
  applyCodeDrawerTikz: (newTikz: string) => void;

  // Simulation Mode actions
  setSimMode: (enabled: boolean) => void;
  setInspectorTab: (tab: 'design' | 'simulate') => void;
  setSimWorkerStatus: (status: SimWorkerStatusUi) => void;
  setSimPartsLibrary: (parts: RfPartUi[]) => void;
  setSimValidation: (result: SimValidationResult) => void;
  setSimRunResult: (result: SimRunResultUi) => void;
  setSimActiveProbe: (probeKey: string | null) => void;
  toggleSimPinnedProbe: (probeKey: string) => void;
  updateNodeSim: (
    nodeId: string,
    patcher: (prev: NodeSimConfig | undefined) => NodeSimConfig | undefined
  ) => void;
  updateEdgeSim: (
    edgeId: string,
    patcher: (prev: EdgeSimConfig | undefined) => EdgeSimConfig | undefined
  ) => void;
  updateDiagramSim: (
    patcher: (prev: DiagramSimConfig | undefined) => DiagramSimConfig
  ) => void;
  requestSimStatus: () => void;
  requestSimParts: (refresh?: boolean) => void;
  requestSimValidate: () => void;
  requestSimRun: (sweepOverride?: RfSweepConfig) => void;
  applyPickedSimFile: (payload: {
    target: 'touchstone' | 'phase_noise_csv' | 'custom_py';
    nodeId?: string;
    edgeId?: string;
    relativePath: string;
  }) => void;
}

function cloneDiagram(d: DiagramDocument): DiagramDocument {
  return JSON.parse(JSON.stringify(d)) as DiagramDocument;
}

const CARDINAL_SET = new Set<string>(['north', 'south', 'east', 'west']);

function syncEdgesForNodePorts(
  edges: DiagramEdge[],
  node: DiagramNode,
  removedPort?: NodePortDef,
  newlyAddedFirstPortOnSide?: NodePortDef
): DiagramEdge[] {
  const portsById = new Map((node.ports ?? []).map((p) => [p.id, p]));
  const syncEndpoint = (ref: EndpointRef): EndpointRef => {
    if (ref.nodeId !== node.id) return ref;
    if (removedPort && ref.portId === removedPort.id) {
      return { nodeId: node.id, anchor: removedPort.side };
    }
    if (
      newlyAddedFirstPortOnSide &&
      !ref.portId &&
      ref.anchor === newlyAddedFirstPortOnSide.side
    ) {
      return {
        nodeId: node.id,
        anchor: newlyAddedFirstPortOnSide.side,
        portId: newlyAddedFirstPortOnSide.id,
        ...(newlyAddedFirstPortOnSide.side === 'west' ||
        newlyAddedFirstPortOnSide.side === 'east'
          ? { yshiftCm: newlyAddedFirstPortOnSide.offsetCm }
          : { xshiftCm: newlyAddedFirstPortOnSide.offsetCm }),
      };
    }
    if (ref.portId) {
      const port = portsById.get(ref.portId);
      if (port) {
        return {
          nodeId: node.id,
          anchor: port.side,
          portId: port.id,
          ...(port.side === 'west' || port.side === 'east'
            ? { yshiftCm: port.offsetCm }
            : { xshiftCm: port.offsetCm }),
        };
      }
    }
    return ref;
  };
  return edges.map((e) => ({
    ...e,
    source: syncEndpoint(e.source),
    target: syncEndpoint(e.target),
  }));
}

function transformNodesAndRemapPlainAnchors(
  diagram: DiagramDocument,
  nodeIds: string[],
  mutator: (node: DiagramNode) => DiagramNode
): DiagramDocument {
  const targetSet = new Set(nodeIds);
  const oldById = new Map<string, DiagramNode>();
  const newById = new Map<string, DiagramNode>();

  const nextNodes = diagram.nodes.map((n) => {
    if (!targetSet.has(n.id) || n.kind === 'tap' || n.kind === 'group_fit' || n.locked) {
      return n;
    }
    const updated = mutator(n);
    oldById.set(n.id, n);
    newById.set(n.id, updated);
    return updated;
  });

  if (oldById.size === 0) return diagram;

  const remapEndpoint = (ref: EndpointRef): EndpointRef => {
    const oldNode = oldById.get(ref.nodeId);
    const newNode = newById.get(ref.nodeId);
    if (!oldNode || !newNode) return ref;
    if (ref.portId || !ref.anchor || !CARDINAL_SET.has(ref.anchor)) return ref;
    const oldWorldSide = transformCardinalSide(ref.anchor as CardinalSide, oldNode);
    const newLocalAnchor = inverseTransformCardinalSide(oldWorldSide, newNode);
    return { ...ref, anchor: newLocalAnchor };
  };

  const nextEdges = diagram.edges.map((e) => {
    const source = remapEndpoint(e.source);
    const target = remapEndpoint(e.target);
    if (source === e.source && target === e.target) return e;
    return { ...e, source, target };
  });

  return {
    ...diagram,
    nodes: nextNodes,
    edges: nextEdges,
  };
}

function computePadXCm(kind: NodeKind): number {
  if (kind === 'adc' || kind === 'dac') return TIKZ_TOTAL_PAD_CM + 0.25;
  if (kind === 'rf_amp' || kind === 'gain') return TIKZ_TOTAL_PAD_CM + 0.35;
  if (kind === 'decision') return TIKZ_TOTAL_PAD_CM + 0.45;
  return TIKZ_TOTAL_PAD_CM;
}

function applyManualDimensionsToNode(
  node: DiagramNode,
  centerCm: PointCm,
  widthCm: number,
  heightCm: number
): DiagramNode {
  const preset = NODE_PRESETS[node.kind];
  const circular = isCircularNodeKind(node.kind);

  if (isTriangleNodeKind(node.kind)) {
    const alt = Number(Math.max(0.4, widthCm).toFixed(3));
    const base = Number((alt * TRIANGLE_BASE_TO_ALTITUDE).toFixed(3));
    const nextStyle = {
      ...node.style,
      minHeightCm: alt,
      minWidthCm: base,
    };
    delete nextStyle.textWidthCm;
    return {
      ...node,
      position: centerCm,
      sizeMode: 'manual',
      style: nextStyle,
    };
  }

  const w = Number(Math.max(0.4, widthCm).toFixed(3));
  const h = circular ? w : Number(Math.max(0.4, heightCm).toFixed(3));
  const padX = computePadXCm(node.kind);

  const nextStyle = {
    ...node.style,
    minWidthCm: w,
    minHeightCm: h,
    ...(preset.supportsTextSizing
      ? { textWidthCm: Number(Math.max(0.35, w - padX).toFixed(3)) }
      : {}),
  };

  return {
    ...node,
    position: centerCm,
    sizeMode: 'manual',
    style: nextStyle,
  };
}

const LAYOUT_STORAGE_KEY = 'tikz_studio_layout_v1';

export const DEFAULT_PANEL_LAYOUT = {
  showWorkbenchRail: true,
  showPalette: true,
  showInspector: true,
  workbenchRailWidth: 225,
  paletteWidth: 206,
  inspectorWidth: 272,
  drawerHeight: 285,
  llmSplitRatio: 0.5,
};

type PanelLayoutState = typeof DEFAULT_PANEL_LAYOUT;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function loadInitialLayout(): PanelLayoutState {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PANEL_LAYOUT };
    const parsed = JSON.parse(raw) as Partial<PanelLayoutState>;
    return {
      showWorkbenchRail:
        typeof parsed.showWorkbenchRail === 'boolean'
          ? parsed.showWorkbenchRail
          : DEFAULT_PANEL_LAYOUT.showWorkbenchRail,
      showPalette:
        typeof parsed.showPalette === 'boolean'
          ? parsed.showPalette
          : DEFAULT_PANEL_LAYOUT.showPalette,
      showInspector:
        typeof parsed.showInspector === 'boolean'
          ? parsed.showInspector
          : DEFAULT_PANEL_LAYOUT.showInspector,
      workbenchRailWidth:
        typeof parsed.workbenchRailWidth === 'number'
          ? clamp(parsed.workbenchRailWidth, 160, 480)
          : DEFAULT_PANEL_LAYOUT.workbenchRailWidth,
      paletteWidth:
        typeof parsed.paletteWidth === 'number'
          ? clamp(parsed.paletteWidth, 160, 420)
          : DEFAULT_PANEL_LAYOUT.paletteWidth,
      inspectorWidth:
        typeof parsed.inspectorWidth === 'number'
          ? clamp(parsed.inspectorWidth, 210, 520)
          : DEFAULT_PANEL_LAYOUT.inspectorWidth,
      drawerHeight:
        typeof parsed.drawerHeight === 'number'
          ? clamp(parsed.drawerHeight, 140, 720)
          : DEFAULT_PANEL_LAYOUT.drawerHeight,
      llmSplitRatio:
        typeof parsed.llmSplitRatio === 'number'
          ? clamp(parsed.llmSplitRatio, 0.2, 0.8)
          : DEFAULT_PANEL_LAYOUT.llmSplitRatio,
    };
  } catch {
    return { ...DEFAULT_PANEL_LAYOUT };
  }
}

function saveLayoutToStorage(state: PanelLayoutState): void {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota / sandbox errors
  }
}

const initialLayout = loadInitialLayout();

function loadInitialTikz(): string {
  const bridge = getHostBridge();
  if (bridge.env === 'browser') {
    try {
      const saved = localStorage.getItem('tikz_studio_browser_draft');
      if (saved && saved.includes('\\begin{tikzpicture}')) return saved;
    } catch {
      // ignore
    }
    return DEFAULT_DEMO_TIKZ;
  }
  return '\\begin{tikzpicture}[>=Latex]\n\\end{tikzpicture}';
}

const initialTikz = loadInitialTikz();
const initialDiagram = parseTikzPicture(initialTikz);
if (!initialDiagram.title) initialDiagram.title = 'Velocity Control Loop';

export const useEditorStore = create<EditorState>((set, get) => ({
  diagram: initialDiagram,
  rawTikz: initialTikz,
  revision: 0,
  lastEmittedTikz: initialTikz,
  measuredLabels: {},

  katexMacros: {},
  preambleStyleNames: [],
  electronEntries: [],

  activeTool: 'select',
  selectedNodeIds: [],
  selectedEdgeId: null,
  selectedBraceId: null,
  clipboard: null,
  inlineEditTarget: null,

  zoom: 1,
  pan: { x: 180, y: 260 },
  canvasTheme: 'paper',
  activeDrawer: 'none',
  ...initialLayout,
  toastMessage: null,

  previewLoading: false,
  previewSvg: null,
  previewError: null,

  simMode: false,
  inspectorTab: 'design',
  simWorkerStatus: { state: 'stopped' },
  simPartsLibrary: [],
  simValidation: null,
  simRunning: false,
  simResult: null,
  simError: null,
  simActiveProbe: null,
  simPinnedProbes: [],

  undoStack: [],
  redoStack: [],

  initFromHost: (payload) => {
    const state = get();
    const incomingTrimmed = payload.tikzCode.trim();
    if (
      incomingTrimmed === state.lastEmittedTikz.trim() &&
      state.filePath === payload.filePath &&
      state.figureTitle === payload.figureTitle
    ) {
      set({
        revision: payload.revision,
        katexMacros: payload.katexMacros ?? state.katexMacros,
        preambleStyleNames:
          payload.preambleStyleNames ?? state.preambleStyleNames,
      });
      return;
    }

    const parsed = parseTikzPicture(payload.tikzCode);
    if (!parsed.title && payload.figureTitle) {
      parsed.title = payload.figureTitle;
    }
    set({
      diagram: parsed,
      rawTikz: payload.tikzCode,
      lastEmittedTikz: payload.tikzCode,
      revision: payload.revision,
      measuredLabels: {},
      filePath: payload.filePath ?? state.filePath,
      figureTitle: payload.figureTitle ?? state.figureTitle,
      katexMacros: payload.katexMacros ?? state.katexMacros,
      preambleStyleNames:
        payload.preambleStyleNames ?? state.preambleStyleNames,
      selectedNodeIds: [],
      selectedEdgeId: null,
      selectedBraceId: null,
      inlineEditTarget: null,
    });
  },

  setMeasuredNodeLabel: (nodeId, size) => {
    const prev = get().measuredLabels[nodeId];
    if (
      prev &&
      Math.abs(prev.widthCm - size.widthCm) < 0.01 &&
      Math.abs(prev.heightCm - size.heightCm) < 0.01
    ) {
      return;
    }
    set((s) => ({
      measuredLabels: {
        ...s.measuredLabels,
        [nodeId]: size,
      },
    }));
  },

  setElectronWorkspace: (payload) =>
    set({
      electronRootPath: payload.rootPath,
      electronActiveFile: payload.activeFilePath,
      electronActiveFigureIndex: payload.activeFigureIndex,
      electronEntries: payload.entries,
    }),

  setToast: (msg) => set({ toastMessage: msg }),

  setTexPreviewResult: (res) =>
    set({
      previewLoading: false,
      previewSvg: res.ok ? (res.svg ?? null) : null,
      previewError: res.ok ? null : (res.error ?? 'Compilation failed'),
    }),

  requestTexPreview: () => {
    const { rawTikz } = get();
    set({ previewLoading: true, previewError: null, activeDrawer: 'preview' });
    getHostBridge().send({ type: 'request_tex_preview', tikzCode: rawTikz });
  },

  setActiveTool: (tool) =>
    set({ activeTool: tool, inlineEditTarget: null }),

  setSelection: (sel) =>
    set({
      selectedNodeIds: sel.nodeIds ?? [],
      selectedEdgeId: sel.edgeId ?? null,
      selectedBraceId: sel.braceId ?? null,
    }),

  selectAll: () => {
    const allIds = get()
      .diagram.nodes.filter((n) => n.kind !== 'group_fit')
      .map((n) => n.id);
    set({
      selectedNodeIds: allIds,
      selectedEdgeId: null,
      selectedBraceId: null,
    });
  },

  copySelection: () => {
    const state = get();
    if (state.selectedNodeIds.length === 0) return;
    const selSet = new Set(state.selectedNodeIds);
    const nodes = state.diagram.nodes
      .filter((n) => selSet.has(n.id) && n.kind !== 'group_fit')
      .map((n) => JSON.parse(JSON.stringify(n)) as DiagramNode);
    const edges = state.diagram.edges
      .filter((e) => selSet.has(e.source.nodeId) && selSet.has(e.target.nodeId))
      .map((e) => JSON.parse(JSON.stringify(e)) as DiagramEdge);
    if (nodes.length === 0) return;
    set({
      clipboard: { nodes, edges, pasteCount: 0 },
      toastMessage: {
        text: `Copied ${nodes.length} block${nodes.length > 1 ? 's' : ''}.`,
        kind: 'info',
      },
    });
  },

  pasteClipboard: () => {
    const state = get();
    if (!state.clipboard || state.clipboard.nodes.length === 0) return;
    const stepOffset =
      Math.max(0.5, state.diagram.gridStepCm * 2) *
      (state.clipboard.pasteCount + 1);
    const usedNodeIds = new Set(state.diagram.nodes.map((n) => n.id));
    const usedEdgeIds = new Set(state.diagram.edges.map((e) => e.id));
    const idRemap = new Map<string, string>();

    const newNodes: DiagramNode[] = state.clipboard.nodes.map((orig) => {
      const prefix = NODE_ID_PREFIXES[orig.kind] ?? 'node';
      const freshId = generateUniqueId(prefix, usedNodeIds);
      usedNodeIds.add(freshId);
      idRemap.set(orig.id, freshId);
      return {
        ...(JSON.parse(JSON.stringify(orig)) as DiagramNode),
        id: freshId,
        position: snapPoint(
          {
            x: orig.position.x + stepOffset,
            y: orig.position.y - stepOffset,
          },
          state.diagram.gridStepCm
        ),
      };
    });

    const newEdges: DiagramEdge[] = state.clipboard.edges.map((orig) => {
      const freshEdgeId = generateUniqueId('e', usedEdgeIds);
      usedEdgeIds.add(freshEdgeId);
      return {
        ...(JSON.parse(JSON.stringify(orig)) as DiagramEdge),
        id: freshEdgeId,
        source: {
          ...orig.source,
          nodeId: idRemap.get(orig.source.nodeId) ?? orig.source.nodeId,
        },
        target: {
          ...orig.target,
          nodeId: idRemap.get(orig.target.nodeId) ?? orig.target.nodeId,
        },
        waypoints: orig.waypoints.map((wp) =>
          snapPoint(
            { x: wp.x + stepOffset, y: wp.y - stepOffset },
            state.diagram.gridStepCm
          )
        ),
      };
    });

    state.commitDiagram(
      {
        ...state.diagram,
        nodes: [...state.diagram.nodes, ...newNodes],
        edges: [...state.diagram.edges, ...newEdges],
      },
      true
    );

    set({
      selectedNodeIds: newNodes.map((n) => n.id),
      selectedEdgeId: null,
      selectedBraceId: null,
      clipboard: {
        ...state.clipboard,
        pasteCount: state.clipboard.pasteCount + 1,
      },
    });
  },

  duplicateSelection: () => {
    const state = get();
    if (state.selectedNodeIds.length === 0) return;
    state.copySelection();
    get().pasteClipboard();
  },

  setInlineEditTarget: (target) => set({ inlineEditTarget: target }),

  setZoomPan: (zoom, pan) =>
    set({ zoom: Math.max(0.2, Math.min(4.0, zoom)), pan }),

  setCanvasTheme: (canvasTheme) => set({ canvasTheme }),

  setActiveDrawer: (activeDrawer) => set({ activeDrawer }),

  toggleWorkbenchRail: () =>
    set((s) => {
      const next = !s.showWorkbenchRail;
      saveLayoutToStorage({
        showWorkbenchRail: next,
        showPalette: s.showPalette,
        showInspector: s.showInspector,
        workbenchRailWidth: s.workbenchRailWidth,
        paletteWidth: s.paletteWidth,
        inspectorWidth: s.inspectorWidth,
        drawerHeight: s.drawerHeight,
        llmSplitRatio: s.llmSplitRatio,
      });
      return { showWorkbenchRail: next };
    }),

  togglePalette: () =>
    set((s) => {
      const next = !s.showPalette;
      saveLayoutToStorage({
        showWorkbenchRail: s.showWorkbenchRail,
        showPalette: next,
        showInspector: s.showInspector,
        workbenchRailWidth: s.workbenchRailWidth,
        paletteWidth: s.paletteWidth,
        inspectorWidth: s.inspectorWidth,
        drawerHeight: s.drawerHeight,
        llmSplitRatio: s.llmSplitRatio,
      });
      return { showPalette: next };
    }),

  toggleInspector: () =>
    set((s) => {
      const next = !s.showInspector;
      saveLayoutToStorage({
        showWorkbenchRail: s.showWorkbenchRail,
        showPalette: s.showPalette,
        showInspector: next,
        workbenchRailWidth: s.workbenchRailWidth,
        paletteWidth: s.paletteWidth,
        inspectorWidth: s.inspectorWidth,
        drawerHeight: s.drawerHeight,
        llmSplitRatio: s.llmSplitRatio,
      });
      return { showInspector: next };
    }),

  setPanelSize: (panel, value) =>
    set((s) => {
      const patch: Partial<PanelLayoutState> = {};
      if (panel === 'workbench') patch.workbenchRailWidth = clamp(value, 160, 480);
      else if (panel === 'palette') patch.paletteWidth = clamp(value, 160, 420);
      else if (panel === 'inspector') patch.inspectorWidth = clamp(value, 210, 520);
      else if (panel === 'drawer') patch.drawerHeight = clamp(value, 140, 720);
      else if (panel === 'llmSplit') patch.llmSplitRatio = clamp(value, 0.2, 0.8);
      const nextState: PanelLayoutState = {
        showWorkbenchRail: s.showWorkbenchRail,
        showPalette: s.showPalette,
        showInspector: s.showInspector,
        workbenchRailWidth: patch.workbenchRailWidth ?? s.workbenchRailWidth,
        paletteWidth: patch.paletteWidth ?? s.paletteWidth,
        inspectorWidth: patch.inspectorWidth ?? s.inspectorWidth,
        drawerHeight: patch.drawerHeight ?? s.drawerHeight,
        llmSplitRatio: patch.llmSplitRatio ?? s.llmSplitRatio,
      };
      saveLayoutToStorage(nextState);
      return patch;
    }),

  resetPanelLayout: () => {
    saveLayoutToStorage(DEFAULT_PANEL_LAYOUT);
    set({ ...DEFAULT_PANEL_LAYOUT });
  },

  setGridStep: (stepCm) => {
    const next = { ...get().diagram, gridStepCm: stepCm };
    set({ diagram: next });
  },

  commitDiagram: (next, pushHistory = true) => {
    const state = get();
    const nextRevision = state.revision + 1;
    const tikz = emitTikzPicture(next, {
      preambleDefinedStyles: new Set(state.preambleStyleNames),
    });

    const undoStack = pushHistory
      ? [...state.undoStack.slice(-39), cloneDiagram(state.diagram)]
      : state.undoStack;

    set({
      diagram: next,
      rawTikz: tikz,
      lastEmittedTikz: tikz,
      revision: nextRevision,
      undoStack,
      redoStack: pushHistory ? [] : state.redoStack,
    });

    getHostBridge().send({
      type: 'code_changed',
      tikzCode: tikz,
      revision: nextRevision,
    });
  },

  undo: () => {
    const state = get();
    if (state.undoStack.length === 0) return;
    const prev = state.undoStack[state.undoStack.length - 1];
    const nextRevision = state.revision + 1;
    const tikz = emitTikzPicture(prev, {
      preambleDefinedStyles: new Set(state.preambleStyleNames),
    });
    set({
      diagram: prev,
      rawTikz: tikz,
      lastEmittedTikz: tikz,
      revision: nextRevision,
      undoStack: state.undoStack.slice(0, -1),
      redoStack: [...state.redoStack, cloneDiagram(state.diagram)],
    });
    getHostBridge().send({
      type: 'code_changed',
      tikzCode: tikz,
      revision: nextRevision,
    });
  },

  redo: () => {
    const state = get();
    if (state.redoStack.length === 0) return;
    const next = state.redoStack[state.redoStack.length - 1];
    const nextRevision = state.revision + 1;
    const tikz = emitTikzPicture(next, {
      preambleDefinedStyles: new Set(state.preambleStyleNames),
    });
    set({
      diagram: next,
      rawTikz: tikz,
      lastEmittedTikz: tikz,
      revision: nextRevision,
      undoStack: [...state.undoStack, cloneDiagram(state.diagram)],
      redoStack: state.redoStack.slice(0, -1),
    });
    getHostBridge().send({
      type: 'code_changed',
      tikzCode: tikz,
      revision: nextRevision,
    });
  },

  addNodeAt: (kind, posCm, connectFrom) => {
    const state = get();
    const snapped = snapPoint(posCm, state.diagram.gridStepCm);
    const existingIds = new Set(state.diagram.nodes.map((n) => n.id));
    const id = generateUniqueId(
      NODE_ID_PREFIXES[kind] ?? 'node',
      existingIds
    );
    const preset = NODE_PRESETS[kind];
    const defaultPorts = preset.defaultPorts
      ? preset.defaultPorts.map((p) => ({ ...p }))
      : undefined;

    const newNode: DiagramNode = {
      id,
      kind,
      position: snapped,
      label: preset.defaultLabel,
      ...(defaultPorts ? { ports: defaultPorts } : {}),
      ...(kind === 'sum'
        ? {
            sumVariant: 'open',
            sumSigns: { west: '+', south: '-' },
          }
        : {}),
    };

    const nextEdges = [...state.diagram.edges];
    if (connectFrom) {
      const edgeIds = new Set(nextEdges.map((e) => e.id));
      const firstWestPort = defaultPorts?.find((p) => p.side === 'west');
      const targetRef: EndpointRef =
        kind === 'tap'
          ? { nodeId: id }
          : firstWestPort
            ? {
                nodeId: id,
                anchor: 'west',
                portId: firstWestPort.id,
                yshiftCm: firstWestPort.offsetCm,
              }
            : { nodeId: id, anchor: 'west' };

      nextEdges.push({
        id: generateUniqueId('e', edgeIds),
        source: connectFrom,
        target: targetRef,
        routing: 'orthogonal',
        orthHint: 'auto',
        waypoints: [],
        arrow: kind === 'tap' ? 'none' : '->',
      });
    }

    const nextDiagram: DiagramDocument = {
      ...state.diagram,
      nodes: [...state.diagram.nodes, newNode],
      edges: nextEdges,
    };

    state.commitDiagram(nextDiagram, true);
    set({
      selectedNodeIds: [id],
      selectedEdgeId: null,
      selectedBraceId: null,
      activeTool: 'select',
    });
    return newNode;
  },

  previewMoveNodes: (positionsById, edgeWaypointsById) => {
    const state = get();
    const nextNodes = state.diagram.nodes.map((n) => {
      const p = positionsById[n.id];
      if (!p || n.kind === 'group_fit' || n.locked) return n;
      return {
        ...n,
        position: snapPoint(p, state.diagram.gridStepCm),
      };
    });
    const nextEdges = edgeWaypointsById
      ? state.diagram.edges.map((e) => {
          const wps = edgeWaypointsById[e.id];
          if (!wps) return e;
          return {
            ...e,
            waypoints: wps.map((pt) => snapPoint(pt, state.diagram.gridStepCm)),
          };
        })
      : state.diagram.edges;
    set({
      diagram: { ...state.diagram, nodes: nextNodes, edges: nextEdges },
    });
  },

  previewResizeNode: (nodeId, centerCm, widthCm, heightCm) => {
    const state = get();
    const cleanCenter = {
      x: Number(centerCm.x.toFixed(4)),
      y: Number(centerCm.y.toFixed(4)),
    };
    const nextNodes = state.diagram.nodes.map((n) => {
      if (n.id !== nodeId) return n;
      const rot = normalizeRotationDeg(n.rotationDeg);
      const isQuarterTurn = Math.abs((rot % 180) - 90) < 1e-3;
      const localW = isQuarterTurn ? heightCm : widthCm;
      const localH = isQuarterTurn ? widthCm : heightCm;
      return applyManualDimensionsToNode(n, cleanCenter, localW, localH);
    });
    set({ diagram: { ...state.diagram, nodes: nextNodes } });
  },

  setNodeManualSize: (nodeId, widthCm, heightCm) => {
    const state = get();
    const nextNodes = state.diagram.nodes.map((n) => {
      if (n.id !== nodeId) return n;
      return applyManualDimensionsToNode(n, n.position, widthCm, heightCm);
    });
    state.commitDiagram({ ...state.diagram, nodes: nextNodes }, true);
  },

  resetNodeAutoscale: (nodeId) => {
    const state = get();
    const nextNodes = state.diagram.nodes.map((n) => {
      if (n.id !== nodeId) return n;
      const nextStyle = { ...n.style };
      delete nextStyle.minWidthCm;
      delete nextStyle.minHeightCm;
      delete nextStyle.textWidthCm;
      return {
        ...n,
        sizeMode: 'auto' as const,
        style: Object.keys(nextStyle).length > 0 ? nextStyle : undefined,
      };
    });
    state.commitDiagram({ ...state.diagram, nodes: nextNodes }, true);
    set({
      toastMessage: {
        text: `Reset ${nodeId} to natural TikZ autoscale.`,
        kind: 'info',
      },
    });
  },

  rotateSelectedNodes: (deltaDeg) => {
    const state = get();
    if (state.selectedNodeIds.length === 0) return;
    const next = transformNodesAndRemapPlainAnchors(
      state.diagram,
      state.selectedNodeIds,
      (n) => {
        const nextRot = normalizeRotationDeg((n.rotationDeg ?? 0) + deltaDeg);
        let nextSumSigns = n.sumSigns;
        if (n.kind === 'sum' && n.sumSigns) {
          const remapped: Partial<Record<CardinalSide, PortPolarity>> = {};
          const tempNode = { ...n, rotationDeg: nextRot !== 0 ? nextRot : undefined };
          for (const [side, sign] of Object.entries(n.sumSigns) as Array<[CardinalSide, PortPolarity]>) {
            if (!sign) continue;
            const oldWorld = transformCardinalSide(side, n);
            const newLocal = inverseTransformCardinalSide(oldWorld, tempNode);
            remapped[newLocal] = sign;
          }
          nextSumSigns = remapped;
        }
        return {
          ...n,
          rotationDeg: nextRot !== 0 ? nextRot : undefined,
          ...(nextSumSigns ? { sumSigns: nextSumSigns } : {}),
        };
      }
    );
    if (next !== state.diagram) {
      state.commitDiagram(next, true);
    }
  },

  setNodeRotation: (nodeId, deg) => {
    const state = get();
    const next = transformNodesAndRemapPlainAnchors(
      state.diagram,
      [nodeId],
      (n) => {
        const nextRot = normalizeRotationDeg(deg);
        let nextSumSigns = n.sumSigns;
        if (n.kind === 'sum' && n.sumSigns) {
          const remapped: Partial<Record<CardinalSide, PortPolarity>> = {};
          const tempNode = { ...n, rotationDeg: nextRot !== 0 ? nextRot : undefined };
          for (const [side, sign] of Object.entries(n.sumSigns) as Array<[CardinalSide, PortPolarity]>) {
            if (!sign) continue;
            const oldWorld = transformCardinalSide(side, n);
            const newLocal = inverseTransformCardinalSide(oldWorld, tempNode);
            remapped[newLocal] = sign;
          }
          nextSumSigns = remapped;
        }
        return {
          ...n,
          rotationDeg: nextRot !== 0 ? nextRot : undefined,
          ...(nextSumSigns ? { sumSigns: nextSumSigns } : {}),
        };
      }
    );
    if (next !== state.diagram) {
      state.commitDiagram(next, true);
    }
  },

  flipSelectedNodes: (axis) => {
    const state = get();
    if (state.selectedNodeIds.length === 0) return;
    const next = transformNodesAndRemapPlainAnchors(
      state.diagram,
      state.selectedNodeIds,
      (n) => {
        const flipX = axis === 'x' ? !n.flipX : n.flipX;
        const flipY = axis === 'y' ? !n.flipY : n.flipY;
        let nextSumSigns = n.sumSigns;
        if (n.kind === 'sum' && n.sumSigns) {
          const remapped: Partial<Record<CardinalSide, PortPolarity>> = {};
          const tempNode = {
            ...n,
            flipX: flipX ? true : undefined,
            flipY: flipY ? true : undefined,
          };
          for (const [side, sign] of Object.entries(n.sumSigns) as Array<[CardinalSide, PortPolarity]>) {
            if (!sign) continue;
            const oldWorld = transformCardinalSide(side, n);
            const newLocal = inverseTransformCardinalSide(oldWorld, tempNode);
            remapped[newLocal] = sign;
          }
          nextSumSigns = remapped;
        }
        return {
          ...n,
          flipX: flipX ? true : undefined,
          flipY: flipY ? true : undefined,
          ...(nextSumSigns ? { sumSigns: nextSumSigns } : {}),
        };
      }
    );
    if (next !== state.diagram) {
      state.commitDiagram(next, true);
    }
  },

  resetNodeTransform: (nodeId) => {
    const state = get();
    const next = transformNodesAndRemapPlainAnchors(
      state.diagram,
      [nodeId],
      (n) => {
        let nextSumSigns = n.sumSigns;
        if (n.kind === 'sum' && n.sumSigns) {
          const remapped: Partial<Record<CardinalSide, PortPolarity>> = {};
          const tempNode = { ...n, rotationDeg: undefined, flipX: undefined, flipY: undefined };
          for (const [side, sign] of Object.entries(n.sumSigns) as Array<[CardinalSide, PortPolarity]>) {
            if (!sign) continue;
            const oldWorld = transformCardinalSide(side, n);
            const newLocal = inverseTransformCardinalSide(oldWorld, tempNode);
            remapped[newLocal] = sign;
          }
          nextSumSigns = remapped;
        }
        return {
          ...n,
          rotationDeg: undefined,
          flipX: undefined,
          flipY: undefined,
          ...(nextSumSigns ? { sumSigns: nextSumSigns } : {}),
        };
      }
    );
    if (next !== state.diagram) {
      state.commitDiagram(next, true);
    }
  },

  commitCurrentAsHistoryCheckpoint: (beforeDragSnapshot) => {
    const state = get();
    const nextRevision = state.revision + 1;
    const tikz = emitTikzPicture(state.diagram, {
      preambleDefinedStyles: new Set(state.preambleStyleNames),
    });
    set({
      rawTikz: tikz,
      lastEmittedTikz: tikz,
      revision: nextRevision,
      undoStack: [...state.undoStack.slice(-39), beforeDragSnapshot],
      redoStack: [],
    });
    getHostBridge().send({
      type: 'code_changed',
      tikzCode: tikz,
      revision: nextRevision,
    });
  },

  updateNode: (nodeId, patcher) => {
    const state = get();
    const nextNodes = state.diagram.nodes.map((n) =>
      n.id === nodeId ? patcher(n) : n
    );
    state.commitDiagram({ ...state.diagram, nodes: nextNodes }, true);
  },

  addPortOnSide: (nodeId, side) => {
    const state = get();
    let updatedNode: DiagramNode | undefined;
    let firstPortOnSide: NodePortDef | undefined;
    const nextNodes = state.diagram.nodes.map((n) => {
      if (n.id !== nodeId) return n;
      const hadPortOnSide = (n.ports ?? []).some((p) => p.side === side);
      const res = addMimoPortToNode(n, side, state.diagram.gridStepCm);
      updatedNode = res.node;
      if (!hadPortOnSide) {
        firstPortOnSide = res.addedPort;
      }
      return res.node;
    });
    const nextEdges = updatedNode
      ? syncEdgesForNodePorts(state.diagram.edges, updatedNode, undefined, firstPortOnSide)
      : state.diagram.edges;
    state.commitDiagram({ ...state.diagram, nodes: nextNodes, edges: nextEdges }, true);
  },

  removePort: (nodeId, portId) => {
    const state = get();
    let updatedNode: DiagramNode | undefined;
    let removedPort: NodePortDef | undefined;
    const nextNodes = state.diagram.nodes.map((n) => {
      if (n.id !== nodeId || !n.ports) return n;
      const res = removeMimoPortFromNode(n, portId, state.diagram.gridStepCm);
      updatedNode = res.node;
      removedPort = res.removedPort;
      return res.node;
    });
    const nextEdges = updatedNode
      ? syncEdgesForNodePorts(state.diagram.edges, updatedNode, removedPort)
      : state.diagram.edges;
    state.commitDiagram(
      { ...state.diagram, nodes: nextNodes, edges: nextEdges },
      true
    );
  },

  connectPorts: (source, target, routing) => {
    const state = get();
    if (
      source.nodeId === target.nodeId &&
      source.anchor === target.anchor &&
      source.portId === target.portId
    ) {
      return;
    }
    const edgeIds = new Set(state.diagram.edges.map((e) => e.id));
    const id = generateUniqueId('e', edgeIds);
    const tgtNode = state.diagram.nodes.find((n) => n.id === target.nodeId);
    const mode: EdgeRoutingMode =
      routing ??
      (state.activeTool === 'wire_straight'
        ? 'straight'
        : state.activeTool === 'wire_curved'
          ? 'curved'
          : 'orthogonal');

    const newEdge: DiagramEdge = {
      id,
      source,
      target,
      routing: mode,
      orthHint: 'auto',
      waypoints: [],
      arrow: tgtNode?.kind === 'tap' ? 'none' : '->',
      ...(mode === 'curved' ? { bendDeg: 25 } : {}),
    };

    state.commitDiagram(
      { ...state.diagram, edges: [...state.diagram.edges, newEdge] },
      true
    );
    set({
      selectedNodeIds: [],
      selectedEdgeId: id,
      selectedBraceId: null,
    });
  },

  updateEdge: (edgeId, patcher) => {
    const state = get();
    const nextEdges = state.diagram.edges.map((e) =>
      e.id === edgeId ? patcher(e) : e
    );
    state.commitDiagram({ ...state.diagram, edges: nextEdges }, true);
  },

  previewDragEdgeSegment: (
    edgeId,
    initialPts,
    segmentIdx,
    newCoordCm,
    srcNormal,
    tgtNormal,
    srcIsTap,
    tgtIsTap
  ) => {
    const state = get();
    const nextEdges = state.diagram.edges.map((e) => {
      if (e.id !== edgeId) return e;
      const waypoints = dragOrthogonalSegmentFromPoints(
        initialPts,
        segmentIdx,
        newCoordCm,
        state.diagram.gridStepCm,
        srcNormal,
        tgtNormal,
        srcIsTap,
        tgtIsTap
      );
      return { ...e, orthHint: 'auto' as const, waypoints };
    });
    set({ diagram: { ...state.diagram, edges: nextEdges } });
  },

  resetEdgeRoute: (edgeId) => {
    const state = get();
    const nextEdges = state.diagram.edges.map((e) =>
      e.id === edgeId ? { ...e, orthHint: 'auto' as const, waypoints: [] } : e
    );
    state.commitDiagram({ ...state.diagram, edges: nextEdges }, true);
  },

  insertTapOnEdge: (edgeId, posCm) => {
    const state = get();
    const res = insertWireTapOnEdge(state.diagram, edgeId, posCm);
    if (!res) return;
    state.commitDiagram(res.diagram, true);
    set({
      selectedNodeIds: [res.tapNode.id],
      selectedEdgeId: null,
      activeTool: 'select',
    });
  },

  wrapSelectedInSubsystem: (caption = 'Subsystem') => {
    const state = get();
    if (state.selectedNodeIds.length === 0) return;
    const res = wrapNodesInSubsystem(
      state.diagram,
      state.selectedNodeIds,
      caption
    );
    state.commitDiagram(res.diagram, true);
    set({
      selectedNodeIds: [res.groupNode.id],
      selectedEdgeId: null,
    });
  },

  addBraceAnnotation: (startCm, endCm) => {
    const state = get();
    const existingIds = new Set(state.diagram.braces.map((b) => b.id));
    const id = generateUniqueId('brace_', existingIds);
    const brace: BraceAnnotation = {
      id,
      start: snapPoint(startCm, state.diagram.gridStepCm),
      end: snapPoint(endCm, state.diagram.gridStepCm),
      label: 'Stage',
      amplitudePt: 5,
    };
    state.commitDiagram(
      { ...state.diagram, braces: [...state.diagram.braces, brace] },
      true
    );
    set({
      selectedNodeIds: [],
      selectedEdgeId: null,
      selectedBraceId: id,
      activeTool: 'select',
    });
  },

  updateBrace: (braceId, patch) => {
    const state = get();
    const nextBraces = state.diagram.braces.map((b) =>
      b.id === braceId ? { ...b, ...patch } : b
    );
    state.commitDiagram({ ...state.diagram, braces: nextBraces }, true);
  },

  updateDiagramDoc: (title, doc) => {
    const state = get();
    state.commitDiagram({ ...state.diagram, title, diagramDoc: doc }, true);
  },

  deleteSelected: () => {
    const state = get();
    if (
      state.selectedNodeIds.length === 0 &&
      !state.selectedEdgeId &&
      !state.selectedBraceId
    ) {
      return;
    }
    const dropNodes = new Set(state.selectedNodeIds);
    const nextNodes = state.diagram.nodes
      .filter((n) => !dropNodes.has(n.id))
      .map((n) =>
        n.fitTargets
          ? { ...n, fitTargets: n.fitTargets.filter((t) => !dropNodes.has(t)) }
          : n
      );
    const nextEdges = state.diagram.edges.filter(
      (e) =>
        e.id !== state.selectedEdgeId &&
        !dropNodes.has(e.source.nodeId) &&
        !dropNodes.has(e.target.nodeId)
    );
    const nextBraces = state.diagram.braces.filter(
      (b) => b.id !== state.selectedBraceId
    );
    state.commitDiagram(
      {
        ...state.diagram,
        nodes: nextNodes,
        edges: nextEdges,
        braces: nextBraces,
      },
      true
    );
    set({
      selectedNodeIds: [],
      selectedEdgeId: null,
      selectedBraceId: null,
      inlineEditTarget: null,
    });
  },

  runAutoLayout: async () => {
    const state = get();
    const laidOut = await autoLayoutDiagram(cloneDiagram(state.diagram));
    state.commitDiagram(laidOut, true);
    set({
      toastMessage: {
        text: 'Applied orthogonal ELKjs grid layout (0.25cm snap).',
        kind: 'info',
      },
    });
  },

  importFromDsl: async (dslInput) => {
    const state = get();
    const imported = await importTopologicalDsl(dslInput, {
      runAutoLayout: true,
    });
    state.commitDiagram(imported, true);
    set({
      selectedNodeIds: [],
      selectedEdgeId: null,
      toastMessage: {
        text: `Imported "${imported.title ?? 'Diagram'}" (${imported.nodes.length} nodes) with auto-layout.`,
        kind: 'info',
      },
    });
  },

  applyCodeDrawerTikz: (newTikz) => {
    const state = get();
    const parsed = parseTikzPicture(newTikz);
    if (!parsed.title) parsed.title = state.diagram.title;
    const nextRevision = state.revision + 1;
    set({
      diagram: parsed,
      rawTikz: newTikz,
      lastEmittedTikz: newTikz,
      revision: nextRevision,
      undoStack: [...state.undoStack.slice(-39), cloneDiagram(state.diagram)],
      redoStack: [],
      simValidation: state.simMode ? validateDiagramSim(parsed) : state.simValidation,
    });
    getHostBridge().send({
      type: 'code_changed',
      tikzCode: newTikz,
      revision: nextRevision,
    });
  },

  setSimMode: (enabled) => {
    const state = get();
    const val = enabled ? validateDiagramSim(state.diagram) : state.simValidation;
    set({
      simMode: enabled,
      inspectorTab: enabled ? 'simulate' : 'design',
      simValidation: val,
    });
    if (enabled) {
      const bridge = getHostBridge();
      bridge.send({ type: 'sim_status_request' });
      if (state.simPartsLibrary.length === 0) {
        bridge.send({ type: 'sim_list_parts' });
      }
    }
  },

  setInspectorTab: (inspectorTab) => set({ inspectorTab }),

  setSimWorkerStatus: (simWorkerStatus) => set({ simWorkerStatus }),

  setSimPartsLibrary: (simPartsLibrary) => set({ simPartsLibrary }),

  setSimValidation: (simValidation) => set({ simValidation }),

  setSimRunResult: (result) => {
    const prevProbe = get().simActiveProbe;
    const probeKeys = result.probes ? Object.keys(result.probes) : [];
    const nextProbe =
      prevProbe && probeKeys.includes(prevProbe)
        ? prevProbe
        : probeKeys.includes('node:adc1:digital')
          ? 'node:adc1:digital'
          : probeKeys[probeKeys.length - 1] ?? null;
    set({
      simRunning: false,
      simResult: result,
      simValidation: result.validation,
      simError: result.ok ? null : (result.error ?? 'Simulation failed'),
      simActiveProbe: nextProbe,
      activeDrawer: 'simulate',
    });
  },

  setSimActiveProbe: (simActiveProbe) => set({ simActiveProbe }),

  toggleSimPinnedProbe: (probeKey) =>
    set((s) => {
      const exists = s.simPinnedProbes.includes(probeKey);
      return {
        simActiveProbe: probeKey,
        simPinnedProbes: exists
          ? s.simPinnedProbes.filter((k) => k !== probeKey)
          : [...s.simPinnedProbes, probeKey],
      };
    }),

  updateNodeSim: (nodeId, patcher) => {
    const state = get();
    const nextNodes = state.diagram.nodes.map((n) =>
      n.id === nodeId ? { ...n, sim: patcher(n.sim) } : n
    );
    const nextDiag = { ...state.diagram, nodes: nextNodes };
    state.commitDiagram(nextDiag, true);
    set({ simValidation: validateDiagramSim(nextDiag) });
  },

  updateEdgeSim: (edgeId, patcher) => {
    const state = get();
    const nextEdges = state.diagram.edges.map((e) =>
      e.id === edgeId ? { ...e, sim: patcher(e.sim) } : e
    );
    const nextDiag = { ...state.diagram, edges: nextEdges };
    state.commitDiagram(nextDiag, true);
    set({ simValidation: validateDiagramSim(nextDiag) });
  },

  updateDiagramSim: (patcher) => {
    const state = get();
    const nextDiag = {
      ...state.diagram,
      diagramSim: patcher(state.diagram.diagramSim),
    };
    state.commitDiagram(nextDiag, true);
    set({ simValidation: validateDiagramSim(nextDiag) });
  },

  requestSimStatus: () => {
    getHostBridge().send({ type: 'sim_status_request' });
  },

  requestSimParts: (refresh = false) => {
    getHostBridge().send({ type: 'sim_list_parts', refresh });
  },

  requestSimValidate: () => {
    const state = get();
    const local = validateDiagramSim(state.diagram);
    set({ simValidation: local });
    getHostBridge().send({ type: 'sim_validate', diagram: state.diagram });
  },

  requestSimRun: (sweepOverride) => {
    const state = get();
    const local = validateDiagramSim(state.diagram);
    set({ simValidation: local, simRunning: true, simError: null, activeDrawer: 'simulate' });
    if (!local.valid) {
      set({
        simRunning: false,
        simError: `Validation failed: ${local.diagnostics.filter((d) => d.severity === 'error').length} error(s). Assign all required port roles first.`,
      });
      return;
    }
    const bridge = getHostBridge();
    if (bridge.env === 'browser') {
      set({
        simRunning: false,
        simError:
          'Local Python RF simulation runs inside Electron Workbench or VS Code Extension.',
      });
      return;
    }
    bridge.send({ type: 'sim_run', diagram: state.diagram, sweepOverride });
  },

  applyPickedSimFile: ({ target, nodeId, edgeId, relativePath }) => {
    const state = get();
    if (edgeId && target === 'touchstone') {
      state.updateEdgeSim(edgeId, (prev) => ({ ...prev, touchstonePath: relativePath }));
      return;
    }
    if (!nodeId) return;
    if (target === 'touchstone') {
      state.updateNodeSim(nodeId, (prev) => ({
        domain: prev?.domain ?? 'rf',
        ...prev,
        touchstonePath: relativePath,
        useTouchstone: undefined,
      }));
    } else if (target === 'phase_noise_csv') {
      state.updateNodeSim(nodeId, (prev) => ({
        domain: prev?.domain ?? 'rf',
        ...prev,
        phaseNoiseCsvPath: relativePath,
      }));
    } else if (target === 'custom_py') {
      state.updateNodeSim(nodeId, (prev) => ({
        domain: prev?.domain ?? 'rf',
        ...prev,
        rfModel: 'custom_py',
        customPy: {
          file: relativePath,
          callable: prev?.customPy?.callable ?? 'process_block',
          params: prev?.customPy?.params,
        },
      }));
    }
  },
}));

export function getEffectiveNodeOuterSizeCm(nodeId: string): SizeCm | null {
  const s = useEditorStore.getState();
  const node = s.diagram.nodes.find((n) => n.id === nodeId);
  if (!node) return null;
  const box = getNodeBoxCm(node, s.diagram.nodes, s.measuredLabels);
  return { widthCm: box.widthCm, heightCm: box.heightCm };
}
