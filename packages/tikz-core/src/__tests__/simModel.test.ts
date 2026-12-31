import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  chirpSlopeHzPerS,
  createEmptyDiagram,
  emitTikzPicture,
  filterRolloffLabel,
  getEffectiveFilter,
  getEndpointKey,
  getNodeConnectedEndpoints,
  mergeChirpLayers,
  nextWirelessLinkId,
  octaveAttenuationDb,
  parseTikzPicture,
  rampForSlope,
  threeDbFreqHz,
  validateDiagramSim,
} from '../index.js';

describe('simModel round-trip & strict port-role validation', () => {
  it('round-trips % @diagram-sim and dual % @doc + % @sim comments on nodes and edges losslessly', () => {
    const diag = createEmptyDiagram('RF Chain Test');
    diag.diagramDoc = { role: 'Test RF Receiver' };
    diag.diagramSim = {
      schemaVersion: 1,
      activeDomain: 'rf',
      rf: {
        z0Ohm: 50,
        temperatureK: 290,
        bandwidthHz: 1e6,
        maxHarmonicOrder: 3,
        maxImOrder: 3,
        spurFloorDbm: -140,
        wirelessLinks: [
          {
            id: 'target1',
            txNodeId: 'ant1',
            rxNodeId: 'ant2',
            mode: 'radar_target',
            rangeM: 50,
            rcsM2: 1.5,
            velocityMps: 10,
          },
        ],
      },
    };

    diag.nodes.push(
      {
        id: 'lo1',
        kind: 'lo',
        position: { x: 0, y: 0 },
        label: '',
        doc: { role: 'TX LO' },
        sim: {
          domain: 'rf',
          rfModel: 'source',
          partId: 'lo-4p6ghz-fixed',
          params: { freqHz: 4.6e9, powerDbm: 10 },
        },
      },
      {
        id: 'amp1',
        kind: 'rf_amp',
        position: { x: 2.5, y: 0 },
        label: 'LNA',
        doc: { role: 'Input LNA' },
        sim: {
          domain: 'rf',
          rfModel: 'amp',
          partId: 'lna-5ghz-low-noise',
          portRoles: { west: 'in', east: 'out' },
          portTerminations: { extra: { kind: 'matched' } },
          params: { gainDb: 18 },
        },
      },
      {
        id: 'ant1',
        kind: 'antenna',
        position: { x: 5, y: 0 },
        label: '',
        sim: { domain: 'rf', rfModel: 'antenna', params: { gainDbi: 8 } },
      },
      {
        id: 'ant2',
        kind: 'antenna',
        position: { x: 5, y: -2 },
        label: '',
        sim: { domain: 'rf', rfModel: 'antenna', params: { gainDbi: 8 } },
      }
    );

    diag.edges.push({
      id: 'e_rf1',
      source: { nodeId: 'lo1', anchor: 'east' },
      target: { nodeId: 'amp1', anchor: 'west' },
      routing: 'orthogonal',
      orthHint: 'auto',
      waypoints: [],
      arrow: '->',
      doc: { contract: '4.6 GHz CW' },
      sim: { domain: 'rf', lossDb: 0.4, delayS: 1e-10, probed: true },
    });
    diag.edges.push({
      id: 'e_rf2',
      source: { nodeId: 'amp1', anchor: 'east' },
      target: { nodeId: 'ant1', anchor: 'west' },
      routing: 'orthogonal',
      orthHint: 'auto',
      waypoints: [],
      arrow: '->',
    });

    const tikz = emitTikzPicture(diag);
    expect(tikz).toContain('% @diagram-doc:');
    expect(tikz).toContain('% @diagram-sim:');
    expect(tikz).toContain('% @doc lo1:');
    expect(tikz).toContain('% @sim lo1:');
    expect(tikz).toContain('% @doc amp1:');
    expect(tikz).toContain('% @sim amp1:');
    expect(tikz).toContain('% @doc e_rf1:');
    expect(tikz).toContain('% @sim e_rf1:');

    const reparsed = parseTikzPicture(tikz);
    expect(reparsed.diagramDoc).toEqual(diag.diagramDoc);
    expect(reparsed.diagramSim).toEqual(diag.diagramSim);

    const lo1 = reparsed.nodes.find((n) => n.id === 'lo1')!;
    expect(lo1.doc).toEqual(diag.nodes[0].doc);
    expect(lo1.sim).toEqual(diag.nodes[0].sim);

    const amp1 = reparsed.nodes.find((n) => n.id === 'amp1')!;
    expect(amp1.doc).toEqual(diag.nodes[1].doc);
    expect(amp1.sim).toEqual(diag.nodes[1].sim);

    const edge1 = reparsed.edges.find((e) => e.id === 'e_rf1')!;
    expect(edge1.doc).toEqual(diag.edges[0].doc);
    expect(edge1.sim).toEqual(diag.edges[0].sim);

    const val = validateDiagramSim(reparsed);
    expect(val.valid).toBe(true);
    expect(val.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0);
  });

  it('strictly rejects missing, duplicate, and invalid port roles without guessing', () => {
    const diag = createEmptyDiagram('Strict Validation');
    diag.nodes.push(
      { id: 'lo1', kind: 'lo', position: { x: 0, y: 0 }, label: '' },
      { id: 'lo2', kind: 'lo', position: { x: 0, y: -2 }, label: '' },
      { id: 'mix1', kind: 'mixer', position: { x: 2, y: 0 }, label: '' },
      { id: 'adc1', kind: 'adc', position: { x: 4, y: 0 }, label: 'ADC' }
    );
    diag.edges.push(
      {
        id: 'e1',
        source: { nodeId: 'lo1', anchor: 'east' },
        target: { nodeId: 'mix1', anchor: 'west' },
        routing: 'orthogonal',
        waypoints: [],
      },
      {
        id: 'e2',
        source: { nodeId: 'lo2', anchor: 'east' },
        target: { nodeId: 'mix1', anchor: 'south' },
        routing: 'orthogonal',
        waypoints: [],
      },
      {
        id: 'e3',
        source: { nodeId: 'mix1', anchor: 'east' },
        target: { nodeId: 'adc1', anchor: 'west' },
        routing: 'orthogonal',
        waypoints: [],
      }
    );

    expect(getEndpointKey(diag.edges[0].target)).toBe('west');
    expect(getNodeConnectedEndpoints(diag, 'mix1').map((e) => e.endpointKey)).toEqual([
      'east',
      'south',
      'west',
    ]);

    // No portRoles assigned -> must fail
    const missing = validateDiagramSim(diag);
    expect(missing.valid).toBe(false);
    expect(
      missing.diagnostics.filter(
        (d) => d.nodeId === 'mix1' && d.code === 'UNASSIGNED_PORT_ROLE'
      )
    ).toHaveLength(3);
    expect(
      missing.diagnostics.filter(
        (d) => d.nodeId === 'adc1' && d.code === 'UNASSIGNED_PORT_ROLE'
      )
    ).toHaveLength(1);

    // Duplicate + invalid roles -> must fail
    diag.nodes[2].sim = {
      domain: 'rf',
      rfModel: 'mixer',
      portRoles: { west: 'rf', south: 'rf', east: 'bogus' },
    };
    diag.nodes[3].sim = {
      domain: 'rf',
      rfModel: 'adc',
      portRoles: { west: 'in' },
    };
    const badRoles = validateDiagramSim(diag);
    expect(badRoles.valid).toBe(false);
    expect(badRoles.diagnostics.some((d) => d.code === 'DUPLICATE_PORT_ROLE')).toBe(true);
    expect(badRoles.diagnostics.some((d) => d.code === 'INVALID_PORT_ROLE')).toBe(true);
    expect(badRoles.diagnostics.some((d) => d.code === 'MISSING_REQUIRED_ROLE')).toBe(true);

    // Explicit valid roles -> must pass
    diag.nodes[2].sim = {
      domain: 'rf',
      rfModel: 'mixer',
      portRoles: { west: 'rf', south: 'lo', east: 'if' },
    };
    const ok = validateDiagramSim(diag);
    expect(ok.valid).toBe(true);
  });

  it('rejects unannotated 5g-fmcw-radar-transceiver.tikz multi-port nodes cleanly', async () => {
    const radarPath = path.resolve(
      __dirname,
      '../../../../examples/5g-fmcw-radar-transceiver.tikz'
    );
    const raw = await fs.readFile(radarPath, 'utf8');
    // Strip any @diagram-sim / @sim comments to verify strict rejection on bare schematic
    const stripped = raw
      .split(/\r?\n/)
      .filter((line) => !/^\s*%\s*@((diagram-)?sim)\b/.test(line))
      .join('\n');
    const parsed = parseTikzPicture(stripped);
    const val = validateDiagramSim(parsed);
    expect(val.valid).toBe(false);
    const unassignedNodes = new Set(
      val.diagnostics
        .filter((d) => d.code === 'UNASSIGNED_PORT_ROLE')
        .map((d) => d.nodeId)
    );
    expect(unassignedNodes.has('mix1')).toBe(true);
    expect(unassignedNodes.has('mix2')).toBe(true);
    expect(unassignedNodes.has('cpl1')).toBe(true);
    expect(unassignedNodes.has('amp3')).toBe(true);
    expect(unassignedNodes.has('att1')).toBe(true);
  });
});

describe('source-owned chirps', () => {
  const part = { freqHz: 1.3e9, chirp: { startHz: 1.15e9, stopHz: 1.425e9, rampS: 1e-3 } };

  it('merges node overrides over the part and derives slope', () => {
    const c = mergeChirpLayers(part, { chirp: { rampS: 1e-2 } })!;
    expect(c).toEqual({ startHz: 1.15e9, stopHz: 1.425e9, rampS: 1e-2 });
    expect(chirpSlopeHzPerS(c)).toBeCloseTo(2.75e10, 0);
    expect(rampForSlope(c, 2.75e11)).toBeCloseTo(1e-3, 12);
    expect(mergeChirpLayers(part, { chirp: null })).toBeNull();
    expect(mergeChirpLayers({ freqHz: 1e9 }, undefined)).toBeNull();
    expect(
      mergeChirpLayers({ freqHz: 1.25e9, chirpBandwidthHz: 5e8, chirpDurationS: 1e-4 })
    ).toEqual({ startHz: 1e9, stopHz: 1.5e9, rampS: 1e-4 });
  });

  it('flags bad chirps, zero RCS, duplicate link ids and leftover link slopes', () => {
    const diag = createEmptyDiagram('chirp');
    const at = { position: { x: 0, y: 0 }, label: '' };
    diag.nodes.push(
      {
        id: 'src',
        kind: 'pll_vco',
        ...at,
        sim: { domain: 'rf', params: { chirp: { rampS: 0, syncTo: 'nope' } } },
      },
      { id: 'a1', kind: 'antenna', ...at },
      { id: 'a2', kind: 'antenna', ...at }
    );
    const link = { id: 'link2', txNodeId: 'a1', rxNodeId: 'a2', mode: 'radar_target' as const, rangeM: 5 };
    const stale = { ...link, rcsM2: 0, chirpSlopeHzPerS: 1e12 };
    diag.diagramSim = { activeDomain: 'rf', rf: { wirelessLinks: [link, stale] } };
    const { diagnostics } = validateDiagramSim(diag);
    expect(diagnostics.filter((d) => d.code === 'INVALID_CHIRP')).toHaveLength(2);
    expect(diagnostics.some((d) => d.message.includes('rcsM2 > 0'))).toBe(true);
    expect(diagnostics.some((d) => d.code === 'DUPLICATE_LINK_ID')).toBe(true);
    expect(diagnostics.some((d) => d.code === 'LINK_SLOPE_IGNORED')).toBe(true);
    expect(nextWirelessLinkId([link])).toBe('link3');
    expect(nextWirelessLinkId([link, { ...link, id: 'link3' }])).toBe('link4');
  });
});

describe('filter settings', () => {
  it('layers defaults, part and node, and describes the rolloff', () => {
    expect(getEffectiveFilter('bpf')).toMatchObject({ filterType: 'bandpass', fLowHz: 5.5e9 });
    const part = { filterType: 'lpf', topology: 'cheby1', order: 5, cutoffHz: 1.8e9, rippleDb: 0.5 };
    const f = getEffectiveFilter('lpf', part, { cutoffHz: 2e9, order: undefined });
    expect(f).toMatchObject({ filterType: 'lowpass', topology: 'chebyshev1', order: 5, cutoffHz: 2e9 });
    expect(filterRolloffLabel('butterworth', 3)).toBe('60 dB/decade (order 3)');
    expect(filterRolloffLabel('elliptic', 3)).toBe('Order 3');
    // Reference values from sim-python's eval_filter_s_matrix
    expect(threeDbFreqHz(f)! / 2e9).toBeCloseTo(1.059259, 4);
    expect(octaveAttenuationDb(f)).toBeCloseTo(42.0387, 2);
    expect(octaveAttenuationDb({ ...f, topology: 'butterworth' })).toBeCloseTo(30.1072, 2);
  });
});

describe('antenna isolation', () => {
  it('requires a non-negative value between two different antennas', () => {
    const diag = createEmptyDiagram('iso');
    const at = { position: { x: 0, y: 0 }, label: '', kind: 'antenna' as const };
    diag.nodes.push({ id: 'a1', ...at }, { id: 'a2', ...at });
    const iso = { id: 'iso1', txNodeId: 'a1', rxNodeId: 'a2', mode: 'isolation' as const };
    const messages = (link: object) => {
      diag.diagramSim = { activeDomain: 'rf', rf: { wirelessLinks: [{ ...iso, ...link }] } };
      return validateDiagramSim(diag).diagnostics.filter((d) => d.code === 'INVALID_WIRELESS_LINK');
    };
    expect(messages({ isolationDb: 45 })).toHaveLength(0);
    expect(messages({})).toHaveLength(1);
    expect(messages({ isolationDb: -45 })).toHaveLength(1);
    expect(messages({ isolationDb: 45, rxNodeId: 'a1' })).toHaveLength(1);
    expect(nextWirelessLinkId([], 'iso')).toBe('iso1');
  });
});
