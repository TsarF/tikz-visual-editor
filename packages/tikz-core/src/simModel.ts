import type { DiagramDocument, DiagramNode, EndpointRef, NodeKind } from './model.js';

export type SimDomainId = 'rf' | 'control' | 'flowchart';
export type EntitySimDomain = SimDomainId | 'bridge';

export interface PortTermination {
  kind: 'matched' | 'open' | 'short' | 'custom';
  zRealOhm?: number;
  zImagOhm?: number;
}

export type RfBlockModelKind =
  | 'source'
  | 'amp'
  | 'mixer'
  | 'filter'
  | 'attenuator'
  | 'coupler'
  | 'splitter'
  | 'circulator'
  | 'rf_switch'
  | 'phase_shifter'
  | 'freq_mult'
  | 'antenna'
  | 'adc'
  | 'dac'
  | 's_param'
  | 'custom_py';

export interface RfWirelessLink {
  id: string;
  name?: string;
  txNodeId: string;
  rxNodeId: string;
  /** `isolation` is direct leakage between the two antenna ports. */
  mode: 'friis' | 'radar_target' | 'isolation';
  /** Path length: free-space distance for `friis`, leakage path for `isolation`. */
  distanceM?: number;
  /** Port-to-port isolation as a positive number (antenna gains included). */
  isolationDb?: number;
  rangeM?: number;
  rcsM2?: number;
  velocityMps?: number;
  extraLossDb?: number;
}

/**
 * FMCW chirp, stored on the source that generates it (`node.sim.params.chirp`, or
 * `model.params.chirp` in a part). Slope is always derived, never stored.
 */
export interface ChirpWaveform {
  startHz: number;
  /** Below `startHz` for a down-chirp. */
  stopHz: number;
  /** Ramp time: the chirp speed control. */
  rampS: number;
  idleS?: number;
  startDelayS?: number;
  shape?: 'sawtooth' | 'triangle';
  /** Take ramp, idle and shape from this source; `startDelayS` is then relative to it. */
  syncTo?: string;
}

/** For `lo_chirp` with a chirping source, `start` and `stop` are times in seconds. */
export interface RfSweepConfig {
  mode: 'single' | 'freq' | 'pin_pout' | 'two_tone_imd' | 'lo_chirp';
  targetNodeId?: string;
  start?: number;
  stop?: number;
  points?: number;
  toneSpacingHz?: number;
  secondTonePowerDbm?: number;
  probeKey?: string;
}

export interface RfDiagramSimConfig {
  z0Ohm?: number;
  temperatureK?: number;
  bandwidthHz?: number;
  maxHarmonicOrder?: number;
  maxImOrder?: number;
  maxMixerOrderM?: number;
  maxMixerOrderN?: number;
  spurFloorDbm?: number;
  fMinHz?: number;
  fMaxHz?: number;
  /** Common time at which every chirp's instantaneous frequency is evaluated. */
  snapshotS?: number;
  phaseNoiseOffsetsHz?: number[];
  wirelessLinks?: RfWirelessLink[];
  sweep?: RfSweepConfig;
}

export interface DiagramSimConfig {
  schemaVersion?: number;
  activeDomain: SimDomainId;
  rf?: RfDiagramSimConfig;
  control?: Record<string, unknown>;
  flowchart?: Record<string, unknown>;
}

export interface CustomPyHook {
  file: string;
  callable: string;
  params?: Record<string, unknown>;
}

export interface NodeSimConfig {
  domain: EntitySimDomain;
  enabled?: boolean;
  rfModel?: RfBlockModelKind;
  partId?: string;
  portRoles?: Record<string, string>;
  portTerminations?: Record<string, PortTermination>;
  params?: Record<string, unknown>;
  touchstonePath?: string;
  /** `false` simulates from `params` even if the node or its part has an S-parameter file. */
  useTouchstone?: boolean;
  phaseNoiseCsvPath?: string;
  customPy?: CustomPyHook;
}

export interface EdgeSimConfig {
  domain?: EntitySimDomain;
  lossDb?: number;
  delayS?: number;
  lengthM?: number;
  velocityFactor?: number;
  z0Ohm?: number;
  touchstonePath?: string;
  probed?: boolean;
}

export interface SimDiagnostic {
  severity: 'error' | 'warning';
  code: string;
  nodeId?: string;
  edgeId?: string;
  endpointKey?: string;
  message: string;
  suggestion?: string;
}

export interface SimValidationResult {
  valid: boolean;
  domain: SimDomainId;
  diagnostics: SimDiagnostic[];
}

export interface RfPortSpec {
  multiPort: boolean;
  allowedRoles: string[];
  requiredRoles: string[];
  defaultSingleRole?: string;
}

export interface ConnectedEndpointInfo {
  endpointKey: string;
  anchor?: string;
  portId?: string;
  edgeIds: string[];
  neighborNodeIds: string[];
}

function finiteNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/**
 * Merges chirp settings key by key, later layers winning (part params, then node params), so a
 * node can override only `rampS`. `chirp: null` turns a part's chirp off. Mirrors
 * `merge_chirp_layers` in sim-python, including conversion of the older chirpBandwidthHz /
 * chirpDurationS / chirpSlopeHzPerS parameters.
 */
export function mergeChirpLayers(
  ...layers: Array<Record<string, unknown> | undefined>
): Partial<ChirpWaveform> | null {
  let merged: Partial<ChirpWaveform> | null = null;
  let freqHz: number | undefined;
  for (const layer of layers) {
    if (!layer) continue;
    freqHz = finiteNumber(layer.freqHz) || freqHz;
    if (layer.chirp !== undefined) {
      if (layer.chirp && typeof layer.chirp === 'object') {
        const set = Object.fromEntries(
          Object.entries(layer.chirp).filter(([, v]) => v !== null && v !== undefined)
        );
        merged = { ...(merged ?? {}), ...set };
      } else {
        merged = null;
      }
      continue;
    }
    const bw = finiteNumber(layer.chirpBandwidthHz);
    const dur = finiteNumber(layer.chirpDurationS);
    const slope = finiteNumber(layer.chirpSlopeHzPerS);
    if (!bw && !dur && !slope) continue;
    const next: Partial<ChirpWaveform> = { ...(merged ?? {}) };
    if (bw && freqHz) {
      next.startHz = freqHz - bw / 2;
      next.stopHz = freqHz + bw / 2;
    }
    if (dur) {
      next.rampS = dur;
    } else if (slope) {
      if (next.startHz === undefined || next.stopHz === undefined) {
        if (freqHz) {
          next.startHz = freqHz - slope * 0.5e-3;
          next.stopHz = freqHz + slope * 0.5e-3;
        }
      }
      if (next.startHz !== undefined && next.stopHz !== undefined) {
        next.rampS = Math.abs(next.stopHz - next.startHz) / Math.abs(slope);
      }
    }
    merged = next;
  }
  return merged;
}

/** Signed slope in Hz/s (negative for a down-chirp), or undefined while incomplete. */
export function chirpSlopeHzPerS(chirp: Partial<ChirpWaveform>): number | undefined {
  const { startHz, stopHz, rampS } = chirp;
  if (startHz === undefined || stopHz === undefined || !rampS || rampS <= 0) return undefined;
  return (stopHz - startHz) / rampS;
}

/** Ramp time that gives the requested slope with the bandwidth held fixed. */
export function rampForSlope(
  chirp: Partial<ChirpWaveform>,
  slopeHzPerS: number
): number | undefined {
  const { startHz, stopHz } = chirp;
  if (startHz === undefined || stopHz === undefined || startHz === stopHz || !slopeHzPerS) {
    return undefined;
  }
  // Trim float noise: this value is written into the .tikz file.
  return Number((Math.abs(stopHz - startHz) / Math.abs(slopeHzPerS)).toPrecision(12));
}

/** Unused id such as `link3`, numbered from the count of links onwards. */
export function nextWirelessLinkId(links: RfWirelessLink[], prefix = 'link'): string {
  const used = new Set(links.map((l) => l.id));
  let n = links.length + 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

export type FilterType = 'lowpass' | 'highpass' | 'bandpass' | 'bandstop';
export type FilterTopology = 'butterworth' | 'chebyshev1' | 'chebyshev2' | 'elliptic' | 'bessel';

export interface FilterModel {
  filterType: FilterType;
  topology: FilterTopology;
  order: number;
  /** Low-pass and high-pass only. */
  cutoffHz: number;
  /** Band-pass and band-stop only. */
  fLowHz: number;
  fHighHz: number;
  rippleDb: number;
  stopbandDb: number;
  insertionLossDb: number;
  returnLossDb: number;
}

const FILTER_TYPE_ALIASES: Record<string, FilterType> = {
  lpf: 'lowpass',
  hpf: 'highpass',
  bpf: 'bandpass',
  bsf: 'bandstop',
};
const TOPOLOGY_ALIASES: Record<string, FilterTopology> = {
  cheby1: 'chebyshev1',
  chebyshev: 'chebyshev1',
  cheby2: 'chebyshev2',
  ellip: 'elliptic',
  cauer: 'elliptic',
};

/** Filter settings as the solver sees them: solver defaults, then part, then node overrides. */
export function getEffectiveFilter(
  kind: NodeKind,
  partParams?: Record<string, unknown>,
  nodeParams?: Record<string, unknown>
): FilterModel {
  const merged: Record<string, unknown> = {
    filterType: kind === 'hpf' ? 'highpass' : kind === 'bpf' ? 'bandpass' : 'lowpass',
    topology: 'butterworth',
    order: 5,
    cutoffHz: 2e9,
    fLowHz: kind === 'bpf' ? 5.5e9 : 5.6e9,
    fHighHz: kind === 'bpf' ? 6.0e9 : 6.1e9,
    rippleDb: 0.5,
    stopbandDb: 45,
    insertionLossDb: 0.6,
    returnLossDb: 16,
  };
  for (const layer of [partParams, nodeParams]) {
    for (const [k, v] of Object.entries(layer ?? {})) {
      if (v !== undefined && v !== null && k in merged) merged[k] = v;
    }
  }
  const type = String(merged.filterType).toLowerCase();
  const topology = String(merged.topology).toLowerCase();
  return {
    ...(merged as unknown as FilterModel),
    filterType: FILTER_TYPE_ALIASES[type] ?? (type as FilterType),
    topology: TOPOLOGY_ALIASES[topology] ?? (topology as FilterTopology),
    order: Math.max(1, Math.min(12, Math.trunc(Number(merged.order)) || 5)),
  };
}

/** Name for a filter order. Only all-pole shapes keep falling at 20 dB/decade per order. */
export function filterRolloffLabel(topology: FilterTopology, order: number): string {
  if (topology === 'chebyshev2' || topology === 'elliptic') return `Order ${order}`;
  return `${20 * order} dB/decade (order ${order})`;
}

/** Actual -3 dB frequency of a low-pass or high-pass, where it has a closed form. */
export function threeDbFreqHz(f: FilterModel): number | undefined {
  if (f.filterType !== 'lowpass' && f.filterType !== 'highpass') return undefined;
  if (f.topology === 'elliptic') return undefined;
  if (f.topology !== 'chebyshev1') return f.cutoffHz;
  const eps = Math.sqrt(10 ** (f.rippleDb / 10) - 1);
  if (eps >= 1) return undefined;
  const k = Math.cosh(Math.acosh(1 / eps) / f.order);
  return f.filterType === 'lowpass' ? f.cutoffHz * k : f.cutoffHz / k;
}

/** Rejection relative to the passband one octave beyond the cutoff (Butterworth, Chebyshev I). */
export function octaveAttenuationDb(f: FilterModel): number | undefined {
  if (f.topology === 'butterworth') return 10 * Math.log10(1 + 4 ** f.order);
  if (f.topology === 'chebyshev1') {
    const eps2 = 10 ** (f.rippleDb / 10) - 1;
    return 10 * Math.log10(1 + eps2 * Math.cosh(f.order * Math.acosh(2)) ** 2);
  }
  return undefined;
}

/** ADC capture length limits in samples (`params.fftSize`); mirrors mixed_signal.py. */
export const ADC_CAPTURE = { defaultSamples: 4096, min: 16, max: 1 << 20 } as const;

export const RF_MODEL_LABELS: Record<RfBlockModelKind, string> = {
  source: 'LO / Signal Source',
  amp: 'Amplifier (LNA / Driver / PA)',
  mixer: 'RF Mixer (3-Port)',
  filter: 'Filter (LPF / BPF / HPF)',
  attenuator: 'Attenuator',
  coupler: 'Directional Coupler',
  splitter: 'Power Splitter (1:2)',
  circulator: '3-Port Circulator',
  rf_switch: 'SPDT RF Switch',
  phase_shifter: 'Phase Shifter',
  freq_mult: 'Frequency Multiplier',
  antenna: 'Antenna (TX / RX)',
  adc: 'ADC Converter',
  dac: 'DAC Converter',
  s_param: 'Touchstone S-Parameter Block',
  custom_py: 'Custom Python Block',
};

/**
 * Returns the canonical endpoint key used as the key in `node.sim.portRoles`
 * and `node.sim.portTerminations`.
 */
export function getEndpointKey(ref: EndpointRef): string {
  return ref.portId ?? ref.anchor ?? 'center';
}

/**
 * Infers the default RF simulation model kind for a TikZ node kind.
 * Non-RF kinds return null unless explicitly opted in via `node.sim`.
 */
export function inferDefaultRfModelForKind(kind: NodeKind): RfBlockModelKind | null {
  switch (kind) {
    case 'rf_amp':
    case 'vga':
      return 'amp';
    case 'mixer':
      return 'mixer';
    case 'lo':
    case 'vco':
    case 'pll_vco':
    case 'chirp':
      return 'source';
    case 'lpf':
    case 'bpf':
    case 'hpf':
      return 'filter';
    case 'fixed_attenuator':
    case 'attenuator':
      return 'attenuator';
    case 'coupler':
      return 'coupler';
    case 'splitter':
      return 'splitter';
    case 'circulator':
      return 'circulator';
    case 'rf_switch':
      return 'rf_switch';
    case 'phase_shifter':
      return 'phase_shifter';
    case 'freq_mult':
      return 'freq_mult';
    case 'antenna':
      return 'antenna';
    case 'adc':
      return 'adc';
    case 'dac':
      return 'dac';
    default:
      return null;
  }
}

export function getEffectiveRfModel(node: DiagramNode): RfBlockModelKind | null {
  if (node.sim?.enabled === false) return null;
  if (node.sim?.rfModel) return node.sim.rfModel;
  if (node.sim && node.sim.domain !== 'rf' && node.sim.domain !== 'bridge') {
    return null;
  }
  return inferDefaultRfModelForKind(node.kind);
}

export function isNodeRfSimulated(node: DiagramNode): boolean {
  if (node.sim?.enabled === false) return false;
  if (node.sim?.rfModel) return true;
  if (node.sim?.domain === 'rf' || node.sim?.domain === 'bridge') return true;
  if (node.sim) return false;
  return inferDefaultRfModelForKind(node.kind) !== null;
}

export function getRfPortSpec(model: RfBlockModelKind): RfPortSpec {
  switch (model) {
    case 'source':
      return {
        multiPort: false,
        allowedRoles: ['out'],
        requiredRoles: ['out'],
        defaultSingleRole: 'out',
      };
    case 'antenna':
      return {
        multiPort: false,
        allowedRoles: ['rf'],
        requiredRoles: ['rf'],
        defaultSingleRole: 'rf',
      };
    case 'mixer':
      return {
        multiPort: true,
        allowedRoles: ['rf', 'lo', 'if'],
        requiredRoles: ['rf', 'lo', 'if'],
      };
    case 'coupler':
      return {
        multiPort: true,
        allowedRoles: ['in', 'thru', 'cpl', 'iso'],
        requiredRoles: ['in', 'thru', 'cpl'],
      };
    case 'splitter':
      return {
        multiPort: true,
        allowedRoles: ['in', 'out1', 'out2'],
        requiredRoles: ['in'],
      };
    case 'circulator':
      return {
        multiPort: true,
        allowedRoles: ['p1', 'p2', 'p3'],
        requiredRoles: ['p1', 'p2'],
      };
    case 'rf_switch':
      return {
        multiPort: true,
        allowedRoles: ['com', 't1', 't2'],
        requiredRoles: ['com'],
      };
    case 'adc':
      return {
        multiPort: true,
        allowedRoles: ['in', 'out'],
        requiredRoles: ['in'],
      };
    case 'dac':
      return {
        multiPort: true,
        allowedRoles: ['in', 'out'],
        requiredRoles: ['out'],
      };
    case 's_param':
    case 'custom_py':
      return {
        multiPort: true,
        allowedRoles: ['in', 'out', 'p1', 'p2', 'p3', 'p4'],
        requiredRoles: [],
      };
    case 'amp':
    case 'filter':
    case 'attenuator':
    case 'phase_shifter':
    case 'freq_mult':
    default:
      return {
        multiPort: true,
        allowedRoles: ['in', 'out'],
        requiredRoles: ['in', 'out'],
      };
  }
}

export function getNodeConnectedEndpoints(
  diagram: DiagramDocument,
  nodeId: string
): ConnectedEndpointInfo[] {
  const map = new Map<string, ConnectedEndpointInfo>();

  const record = (ref: EndpointRef, edgeId: string, neighborId: string) => {
    const key = getEndpointKey(ref);
    let entry = map.get(key);
    if (!entry) {
      entry = {
        endpointKey: key,
        anchor: ref.anchor,
        portId: ref.portId,
        edgeIds: [],
        neighborNodeIds: [],
      };
      map.set(key, entry);
    }
    if (!entry.edgeIds.includes(edgeId)) entry.edgeIds.push(edgeId);
    if (!entry.neighborNodeIds.includes(neighborId)) {
      entry.neighborNodeIds.push(neighborId);
    }
  };

  for (const edge of diagram.edges) {
    if (edge.source.nodeId === nodeId) {
      record(edge.source, edge.id, edge.target.nodeId);
    }
    if (edge.target.nodeId === nodeId) {
      record(edge.target, edge.id, edge.source.nodeId);
    }
  }

  return Array.from(map.values()).sort((a, b) =>
    a.endpointKey.localeCompare(b.endpointKey)
  );
}

/** Checks the chirp fields stored on the node itself; part values are merged in by the solver. */
function validateNodeChirp(
  node: DiagramNode,
  nodesById: Map<string, DiagramNode>
): SimDiagnostic[] {
  const chirp = node.sim?.params?.chirp as Record<string, unknown> | null | undefined;
  if (!chirp || typeof chirp !== 'object') return [];
  const out: SimDiagnostic[] = [];
  const fail = (message: string) =>
    out.push({ severity: 'error', code: 'INVALID_CHIRP', nodeId: node.id, message });
  for (const key of ['startHz', 'stopHz', 'rampS'] as const) {
    const v = chirp[key];
    if (v !== undefined && v !== null && !((finiteNumber(v) ?? 0) > 0)) {
      fail(`Source "${node.id}" chirp ${key} must be greater than 0.`);
    }
  }
  const idle = chirp.idleS;
  if (idle !== undefined && idle !== null && !((finiteNumber(idle) ?? -1) >= 0)) {
    fail(`Source "${node.id}" chirp idleS must be 0 or more.`);
  }
  const sync = chirp.syncTo;
  if (sync && (sync === node.id || !nodesById.has(String(sync)))) {
    fail(`Source "${node.id}" chirp syncTo "${String(sync)}" must name another source.`);
  }
  return out;
}

/**
 * Strictly validates simulation metadata on a DiagramDocument.
 * Multi-port RF blocks MUST have explicit manual `portRoles` assignments.
 * This function NEVER guesses port roles from arrows, geometry, rotation, or flips.
 */
export function validateDiagramSim(diagram: DiagramDocument): SimValidationResult {
  const domain: SimDomainId = diagram.diagramSim?.activeDomain ?? 'rf';
  const diagnostics: SimDiagnostic[] = [];

  if (domain === 'control') {
    diagnostics.push({
      severity: 'warning',
      code: 'DOMAIN_NOT_IMPLEMENTED',
      message: 'Control Systems simulation engine is scheduled for Phase 2.',
    });
    return { valid: false, domain, diagnostics };
  }

  if (domain === 'flowchart') {
    diagnostics.push({
      severity: 'warning',
      code: 'DOMAIN_NOT_IMPLEMENTED',
      message: 'Flowchart simulation engine is scheduled for Phase 3.',
    });
    return { valid: false, domain, diagnostics };
  }

  const nodesById = new Map<string, DiagramNode>(
    diagram.nodes.map((n) => [n.id, n])
  );
  let sourceCount = 0;

  for (const node of diagram.nodes) {
    if (node.kind === 'group_fit' || node.kind === 'text' || node.kind === 'tap') {
      continue;
    }
    if (!isNodeRfSimulated(node)) continue;

    const model = getEffectiveRfModel(node);
    if (!model) continue;
    if (model === 'source') {
      sourceCount++;
      diagnostics.push(...validateNodeChirp(node, nodesById));
    }

    const spec = getRfPortSpec(model);
    const connected = getNodeConnectedEndpoints(diagram, node.id);
    const portRoles = node.sim?.portRoles ?? {};
    const assignedRoleToEndpoints = new Map<string, string[]>();

    // Validate all explicitly declared portRoles first
    for (const [epKey, role] of Object.entries(portRoles)) {
      if (!spec.allowedRoles.includes(role)) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_PORT_ROLE',
          nodeId: node.id,
          endpointKey: epKey,
          message: `Node "${node.id}" (${model}) endpoint "${epKey}" has invalid role "${role}".`,
          suggestion: `Allowed roles: ${spec.allowedRoles.join(', ')}.`,
        });
        continue;
      }
      const list = assignedRoleToEndpoints.get(role) ?? [];
      list.push(epKey);
      assignedRoleToEndpoints.set(role, list);
    }

    for (const [role, epKeys] of assignedRoleToEndpoints.entries()) {
      if (epKeys.length > 1) {
        diagnostics.push({
          severity: 'error',
          code: 'DUPLICATE_PORT_ROLE',
          nodeId: node.id,
          endpointKey: epKeys.join(','),
          message: `Node "${node.id}" (${model}) assigns role "${role}" to multiple endpoints: ${epKeys.join(', ')}.`,
          suggestion: 'Assign each connected endpoint a unique port role.',
        });
      }
    }

    if (spec.multiPort) {
      for (const ep of connected) {
        if (!portRoles[ep.endpointKey]) {
          diagnostics.push({
            severity: 'error',
            code: 'UNASSIGNED_PORT_ROLE',
            nodeId: node.id,
            endpointKey: ep.endpointKey,
            message: `Node "${node.id}" (${model}) endpoint "${ep.endpointKey}" (connected to ${ep.neighborNodeIds.join(', ')}) has no explicit port role.`,
            suggestion: `Assign one of [${spec.allowedRoles.join(', ')}] in portRoles for "${node.id}".`,
          });
        }
      }

      for (const reqRole of spec.requiredRoles) {
        if (!assignedRoleToEndpoints.has(reqRole)) {
          diagnostics.push({
            severity: 'error',
            code: 'MISSING_REQUIRED_ROLE',
            nodeId: node.id,
            message: `Node "${node.id}" (${model}) is missing required port role "${reqRole}".`,
            suggestion: `Connect a wire and assign role "${reqRole}" on "${node.id}".`,
          });
        }
      }
    } else if (connected.length > 1) {
      // Single-port block (source or antenna) connected to multiple distinct endpoints
      diagnostics.push({
        severity: 'warning',
        code: 'SINGLE_PORT_MULTI_ENDPOINT',
        nodeId: node.id,
        message: `Single-port node "${node.id}" (${model}) connects at multiple anchors: ${connected.map((c) => c.endpointKey).join(', ')}.`,
      });
    }

    if (model === 'custom_py') {
      if (!node.sim?.customPy?.file || !node.sim?.customPy?.callable) {
        diagnostics.push({
          severity: 'error',
          code: 'MISSING_CUSTOM_PY',
          nodeId: node.id,
          message: `Custom Python node "${node.id}" requires customPy.file and customPy.callable.`,
        });
      }
    }

    if (model === 's_param' && !node.sim?.touchstonePath && !node.sim?.partId) {
      diagnostics.push({
        severity: 'error',
        code: 'MISSING_TOUCHSTONE',
        nodeId: node.id,
        message: `S-parameter block "${node.id}" requires a touchstonePath or partId.`,
      });
    }
  }

  if (sourceCount === 0) {
    diagnostics.push({
      severity: 'error',
      code: 'NO_RF_SOURCE',
      message: 'RF diagram has no active signal source (lo, vco, pll_vco, chirp, or rfModel: "source").',
    });
  }

  // Validate wireless / radar links
  const links = diagram.diagramSim?.rf?.wirelessLinks ?? [];
  const seenLinkIds = new Set<string>();
  for (const link of links) {
    if (seenLinkIds.has(link.id)) {
      diagnostics.push({
        severity: 'warning',
        code: 'DUPLICATE_LINK_ID',
        message: `More than one wireless link is called "${link.id}"; their tones cannot be told apart by name.`,
      });
    }
    seenLinkIds.add(link.id);
    if ((link as { chirpSlopeHzPerS?: unknown }).chirpSlopeHzPerS != null) {
      diagnostics.push({
        severity: 'warning',
        code: 'LINK_SLOPE_IGNORED',
        message: `Wireless link "${link.id}": chirpSlopeHzPerS is ignored; the slope now comes from the chirping source.`,
        suggestion: 'Set the chirp on the source node and remove this field.',
      });
    }
    if (link.mode === 'radar_target' && link.rcsM2 != null && !(link.rcsM2 > 0)) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_WIRELESS_LINK',
        message: `Radar link "${link.id}" requires rcsM2 > 0.`,
      });
    }
    const tx = nodesById.get(link.txNodeId);
    const rx = nodesById.get(link.rxNodeId);
    if (!tx) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_WIRELESS_LINK',
        message: `Wireless link "${link.id}" references missing TX node "${link.txNodeId}".`,
      });
    }
    if (!rx) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_WIRELESS_LINK',
        message: `Wireless link "${link.id}" references missing RX node "${link.rxNodeId}".`,
      });
    }
    if (link.mode === 'isolation') {
      if (!((finiteNumber(link.isolationDb) ?? -1) >= 0)) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_WIRELESS_LINK',
          message: `Antenna isolation "${link.id}" requires isolationDb of 0 or more.`,
        });
      }
      if (link.txNodeId === link.rxNodeId) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_WIRELESS_LINK',
          message: `Antenna isolation "${link.id}" needs two different antennas.`,
        });
      }
    }
    if (link.mode === 'friis' && (!link.distanceM || link.distanceM <= 0)) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_WIRELESS_LINK',
        message: `Friis wireless link "${link.id}" requires distanceM > 0.`,
      });
    }
    if (link.mode === 'radar_target' && (!link.rangeM || link.rangeM <= 0)) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_WIRELESS_LINK',
        message: `Radar link "${link.id}" requires rangeM > 0.`,
      });
    }
  }

  const valid = !diagnostics.some((d) => d.severity === 'error');
  return { valid, domain, diagnostics };
}
