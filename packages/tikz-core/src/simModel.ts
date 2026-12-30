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
  mode: 'friis' | 'radar_target';
  distanceM?: number;
  rangeM?: number;
  rcsM2?: number;
  velocityMps?: number;
  extraLossDb?: number;
  chirpSlopeHzPerS?: number;
}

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
    if (model === 'source') sourceCount++;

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
  for (const link of links) {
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
