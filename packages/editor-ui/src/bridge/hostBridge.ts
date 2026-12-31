import type {
  DiagramDocument,
  RfSweepConfig,
  SimValidationResult,
} from '@tikz-studio/tikz-core';

export interface SimWorkerStatusUi {
  state: 'stopped' | 'starting' | 'ready' | 'error';
  pythonPath?: string;
  pythonVersion?: string;
  numpyVersion?: string;
  skrfVersion?: string;
  domains?: string[];
  error?: string;
}

export interface RfPartUi {
  id: string;
  name: string;
  manufacturer?: string;
  partNumber?: string;
  category: string;
  description?: string;
  frequencyRangeHz?: [number, number];
  ports: string[];
  model: { kind: string; params?: Record<string, unknown> };
  sParams?: { touchstonePath?: string; portOrder?: string[]; z0Ohm?: number };
}

export interface SimToneUi {
  freqHz: number;
  powerDbm: number;
  phaseDeg: number;
  category: string;
  provenance: string;
  lineage: Array<{ sourceId: string; mult: number; delayS: number }>;
  /** Residual sweep rate at the snapshot; 0 for a steady tone. */
  slopeHzPerS?: number;
  snrDb: number;
  counts?: number;
}

export interface SimAdcFftUi {
  fftSize: number;
  sampleRateHz: number;
  bits: number;
  enob: number;
  fullScaleCounts: number;
  fullScaleDbm: number;
  window: string;
  binWidthHz: number;
  clipped: boolean;
  peakCounts: number;
  peakFreqHz: number;
  noiseFloorCounts: number;
  freqsHz: number[];
  counts: number[];
}

export interface SimProbeUi {
  key: string;
  label: string;
  edgeId?: string;
  nodeId?: string;
  refFreqHz: number;
  noiseFloorDbmHz: number;
  noiseFloorDbm: number;
  vswr: number;
  tones: SimToneUi[];
  adcFft?: SimAdcFftUi;
  phaseNoise: {
    offsetsHz: number[];
    dbcHz: number[];
    jitter: { rmsRad: number; rmsDeg: number; rmsSeconds: number };
  };
}

export interface SimCascadeRowUi {
  nodeId: string;
  model: string;
  gainDb: number;
  nfDb: number;
  pInDbm?: number;
  pOutDbm: number;
  oip3Dbm?: number;
  compressionDb?: number;
  /** Source or receive antenna this path starts from; cumulative values restart there. */
  origin?: string;
  cumGainDb: number;
  cumNfDb: number;
  vswr: number;
  warnings: string[];
}

export interface SimRunResultUi {
  ok: boolean;
  domain: string;
  error?: string;
  validation: SimValidationResult;
  probes?: Record<string, SimProbeUi>;
  cascade?: SimCascadeRowUi[];
  stageBadges?: Record<string, { metric: string; warnings: string[] }>;
  stageMetrics?: Record<string, Record<string, unknown>>;
  wirelessLinks?: Array<Record<string, unknown>>;
  chirp?: {
    snapshotS: number;
    sources: Array<{
      nodeId: string;
      startHz: number;
      stopHz: number;
      rampS: number;
      freqHz: number;
      slopeHzPerS: number;
      syncTo?: string | null;
    }>;
  } | null;
  sParams?: {
    freqsHz: number[];
    srcPort: string;
    dstPort: string;
    s11Db: number[];
    s21Db: number[];
    s12Db: number[];
    s22Db: number[];
    vswrIn: number[];
    vswrOut: number[];
    s21PhaseDeg: number[];
  } | null;
  sweep?: {
    mode: string;
    targetNodeId?: string;
    probeKey?: string;
    xLabel: string;
    x: number[];
    series: Record<string, number[]>;
  } | null;
  warnings?: Array<Record<string, unknown>>;
  summary?: {
    nodeCount: number;
    edgeCount: number;
    probeCount: number;
    cascadedGainDb: number;
    cascadedNfDb: number;
    /** The path the two figures above describe. */
    cascadeFrom?: string | null;
    cascadeTo?: string | null;
    wirelessLinkCount: number;
  };
}

export interface ElectronDiagramEntry {
  filePath: string;
  kind: 'tikz_file' | 'tex_figure';
  figureIndex?: number;
  displayTitle: string;
  startLine?: number;
  endLine?: number;
}

export type HostToUiMessage =
  | {
      type: 'init_or_update';
      tikzCode: string;
      revision: number;
      filePath?: string;
      figureTitle?: string;
      katexMacros?: Record<string, string>;
      preambleStyleNames?: string[];
    }
  | {
      type: 'tex_preview_result';
      ok: boolean;
      svg?: string;
      error?: string;
      log?: string;
    }
  | {
      type: 'electron_workspace_state';
      rootPath?: string;
      activeFilePath?: string;
      activeFigureIndex?: number;
      entries: ElectronDiagramEntry[];
    }
  | {
      type: 'toast';
      message: string;
      kind?: 'info' | 'error';
    }
  | { type: 'sim_status'; status: SimWorkerStatusUi }
  | { type: 'sim_parts_list'; parts: RfPartUi[]; partsDir?: string }
  | { type: 'sim_validation_result'; result: SimValidationResult }
  | { type: 'sim_run_result'; result: SimRunResultUi }
  | {
      type: 'sim_file_picked';
      target: 'touchstone' | 'phase_noise_csv' | 'custom_py';
      nodeId?: string;
      edgeId?: string;
      relativePath: string;
    };

export type UiToHostMessage =
  | { type: 'ui_ready' }
  | { type: 'code_changed'; tikzCode: string; revision: number }
  | { type: 'request_tex_preview'; tikzCode: string }
  | { type: 'copy_to_clipboard'; text: string; label?: string }
  | { type: 'extract_shared_preamble'; tikzCode: string }
  | { type: 'save_explainer_markdown'; markdown: string }
  // Electron Figure-Centric Workbench commands
  | { type: 'electron_open_file' }
  | { type: 'electron_open_folder' }
  | { type: 'electron_new_tikz_file' }
  | {
      type: 'electron_select_entry';
      filePath: string;
      figureIndex?: number;
    }
  | {
      type: 'electron_insert_figure_in_tex';
      filePath: string;
      caption?: string;
    }
  // Simulation Engine commands
  | { type: 'sim_status_request' }
  | { type: 'sim_list_parts'; refresh?: boolean }
  | { type: 'sim_validate'; diagram: DiagramDocument }
  | {
      type: 'sim_run';
      diagram: DiagramDocument;
      sweepOverride?: RfSweepConfig;
    }
  | {
      type: 'sim_browse_file';
      target: 'touchstone' | 'phase_noise_csv' | 'custom_py';
      nodeId?: string;
      edgeId?: string;
    };

export interface ElectronPreloadBridge {
  send: (msg: UiToHostMessage) => void;
  onMessage: (cb: (msg: HostToUiMessage) => void) => () => void;
}

declare global {
  interface Window {
    acquireVsCodeApi?: () => {
      postMessage: (msg: UiToHostMessage) => void;
      getState: () => unknown;
      setState: (s: unknown) => void;
    };
    tikzElectronHost?: ElectronPreloadBridge;
  }
}

export type HostEnvironment = 'vscode' | 'electron' | 'browser';

export interface HostBridge {
  env: HostEnvironment;
  send: (msg: UiToHostMessage) => void;
  subscribe: (listener: (msg: HostToUiMessage) => void) => () => void;
}

let singletonBridge: HostBridge | null = null;

export function getHostBridge(): HostBridge {
  if (singletonBridge) return singletonBridge;

  if (typeof window !== 'undefined' && window.tikzElectronHost) {
    const elHost = window.tikzElectronHost;
    singletonBridge = {
      env: 'electron',
      send: (msg) => elHost.send(msg),
      subscribe: (listener) => elHost.onMessage(listener),
    };
    return singletonBridge;
  }

  if (typeof window !== 'undefined' && typeof window.acquireVsCodeApi === 'function') {
    const vscode = window.acquireVsCodeApi();
    singletonBridge = {
      env: 'vscode',
      send: (msg) => vscode.postMessage(msg),
      subscribe: (listener) => {
        const handler = (ev: MessageEvent<HostToUiMessage>) => {
          if (ev.data && typeof ev.data.type === 'string') {
            listener(ev.data);
          }
        };
        window.addEventListener('message', handler);
        return () => window.removeEventListener('message', handler);
      },
    };
    return singletonBridge;
  }

  // Browser standalone dev mode fallback
  const listeners = new Set<(msg: HostToUiMessage) => void>();
  singletonBridge = {
    env: 'browser',
    send: (msg) => {
      if (msg.type === 'copy_to_clipboard') {
        navigator.clipboard?.writeText(msg.text).catch(() => {});
        listeners.forEach((l) =>
          l({
            type: 'toast',
            message: `Copied ${msg.label ?? 'content'} to clipboard.`,
          })
        );
      } else if (msg.type === 'code_changed') {
        try {
          localStorage.setItem('tikz_studio_browser_draft', msg.tikzCode);
        } catch {
          // ignore
        }
      } else if (msg.type === 'request_tex_preview') {
        listeners.forEach((l) =>
          l({
            type: 'tex_preview_result',
            ok: false,
            error:
              'Local pdflatex compilation runs inside the VS Code Extension or Standalone Electron Workbench.',
          })
        );
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return singletonBridge;
}
