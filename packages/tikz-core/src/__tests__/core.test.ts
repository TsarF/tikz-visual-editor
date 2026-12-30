import { describe, expect, it } from 'vitest';
import {
  addMimoPortToNode,
  computeEdgePoints,
  createEmptyDiagram,
  dragOrthogonalSegment,
  dragOrthogonalSegmentFromPoints,
  emitTikzPicture,
  estimateLatexLabelSizeCm,
  exportSystemExplainerMarkdown,
  getNodeDimensionsCm,
  getNodeFontPt,
  importTopologicalDsl,
  insertWireTapOnEdge,
  NODE_PRESETS,
  parseTikzPicture,
  removeMimoPortFromNode,
  resolveEndpointPosition,
  TRIANGLE_BASE_TO_ALTITUDE,
  wrapNodesInSubsystem,
} from '../index.js';

describe('tikz-core two-way parser, emitter, router & LLM workflows', () => {
  it('round-trips a full control loop with saturation, MIMO ports, summing signs, fit group, and @doc metadata', () => {
    const diag = createEmptyDiagram('Velocity Loop');
    diag.diagramDoc = {
      role: 'Closed-loop BLDC velocity controller',
      module: 'firmware/control',
    };

    const { node: plantWithPorts } = addMimoPortToNode(
      addMimoPortToNode(
        {
          id: 'P',
          kind: 'block',
          position: { x: 8, y: 0 },
          label: '$P(s)$',
          doc: {
            role: 'Motor plant',
            contract: '[d, u] -> omega',
            module: 'sim/plant.py',
          },
        },
        'west',
        0.25,
        'in1'
      ).node,
      'west',
      0.25,
      'in2'
    );

    diag.nodes.push(
      { id: 'r', kind: 'io', position: { x: 0, y: 0 }, label: '$r(t)$' },
      {
        id: 'sum1',
        kind: 'sum',
        position: { x: 1.5, y: 0 },
        label: '',
        sumVariant: 'open',
        sumSigns: { west: '+', south: '-' },
      },
      {
        id: 'C',
        kind: 'block',
        position: { x: 3.5, y: 0 },
        label: '$K_p + \\frac{K_i}{s}$',
        doc: { role: 'PI controller', module: 'src/pi.rs' },
      },
      {
        id: 'sat',
        kind: 'saturation',
        position: { x: 5.5, y: 0 },
        label: '',
      },
      plantWithPorts,
      { id: 'd', kind: 'io', position: { x: 6.5, y: 0.75 }, label: '$d(t)$' },
      { id: 'y', kind: 'io', position: { x: 11, y: 0 }, label: '$y(t)$' }
    );

    diag.edges.push(
      {
        id: 'e1',
        source: { nodeId: 'r', anchor: 'east' },
        target: { nodeId: 'sum1', anchor: 'west' },
        routing: 'orthogonal',
        waypoints: [],
      },
      {
        id: 'e2',
        source: { nodeId: 'sum1', anchor: 'east' },
        target: { nodeId: 'C', anchor: 'west' },
        routing: 'orthogonal',
        waypoints: [],
      },
      {
        id: 'e3',
        source: { nodeId: 'C', anchor: 'east' },
        target: { nodeId: 'sat', anchor: 'west' },
        routing: 'orthogonal',
        waypoints: [],
      },
      {
        id: 'e4',
        source: { nodeId: 'sat', anchor: 'east' },
        target: { nodeId: 'P', anchor: 'west', portId: 'in2' },
        routing: 'orthogonal',
        waypoints: [],
      },
      {
        id: 'e5',
        source: { nodeId: 'd', anchor: 'east' },
        target: { nodeId: 'P', anchor: 'west', portId: 'in1' },
        routing: 'orthogonal',
        waypoints: [],
      },
      {
        id: 'e6',
        source: { nodeId: 'P', anchor: 'east' },
        target: { nodeId: 'y', anchor: 'west' },
        routing: 'orthogonal',
        waypoints: [],
      }
    );

    // Insert wire tap on output edge e6 and connect feedback to sum1.south
    const tapped = insertWireTapOnEdge(diag, 'e6', { x: 9.75, y: 0 }, 'tap1');
    expect(tapped).not.toBeNull();
    let updated = tapped!.diagram;
    updated.edges.push({
      id: 'e_fb',
      source: { nodeId: 'tap1' },
      target: { nodeId: 'sum1', anchor: 'south' },
      routing: 'orthogonal',
      orthHint: '-|',
      waypoints: [{ x: 9.75, y: -1.5 }],
      isFeedback: true,
    });

    updated = wrapNodesInSubsystem(
      updated,
      ['C', 'sat'],
      'Actuator & Controller',
      'ctrl_group'
    ).diagram;

    // Add a custom passthrough TikZ statement to ensure it is preserved
    updated.passthrough.push({
      raw: '\\fill[red] (0, -2.5) circle (1pt);',
    });

    const tikz1 = emitTikzPicture(updated);
    expect(tikz1).toContain('saturation/.style=');
    expect(tikz1).not.toContain('deadzone/.style='); // Used-only styles!
    expect(tikz1).toContain('fit=(C)(sat)');
    expect(tikz1).toContain('[yshift=-0.25cm]P.west');
    expect(tikz1).toContain('% @doc C:');

    const reparsed = parseTikzPicture(tikz1);
    expect(reparsed.diagramDoc?.role).toBe(
      'Closed-loop BLDC velocity controller'
    );
    expect(reparsed.nodes.find((n) => n.id === 'C')?.doc?.module).toBe(
      'src/pi.rs'
    );
    expect(reparsed.nodes.find((n) => n.id === 'sum1')?.sumSigns).toEqual({
      west: '+',
      south: '-',
    });
    expect(reparsed.nodes.find((n) => n.id === 'P')?.ports?.length).toBe(2);
    expect(reparsed.passthrough).toHaveLength(1);

    const tikz2 = emitTikzPicture(reparsed);
    expect(tikz2).toBe(tikz1);
  });

  it('suppresses styles already defined in the workspace .tex preamble', () => {
    const diag = createEmptyDiagram();
    diag.nodes.push({
      id: 'G',
      kind: 'block',
      position: { x: 0, y: 0 },
      label: '$G(s)$',
    });
    const tikz = emitTikzPicture(diag, {
      preambleDefinedStyles: new Set(['block']),
    });
    expect(tikz).not.toContain('block/.style=');
    expect(tikz).toContain('\\node[block] (G) at (0, 0) {$G(s)$};');
  });

  it('drags an orthogonal feedback segment onto snapped grid waypoints', () => {
    const diag = createEmptyDiagram();
    diag.nodes.push(
      { id: 'A', kind: 'block', position: { x: 0, y: 0 }, label: 'A' },
      { id: 'B', kind: 'block', position: { x: 4, y: 1 }, label: 'B' }
    );
    const edge = {
      id: 'e1',
      source: { nodeId: 'A', anchor: 'east' as const },
      target: { nodeId: 'B', anchor: 'west' as const },
      routing: 'orthogonal' as const,
      waypoints: [],
    };
    const wps = dragOrthogonalSegment(edge, diag.nodes, 1, 2.52, 0.25);
    expect(wps.length).toBeGreaterThan(0);
    expect(wps[0].x).toBe(2.5);
  });

  it('imports coordinate-free Topological DSL with ELKjs grid auto-layout and exports System Explainer Markdown', async () => {
    const markdownFromLlm = `
Here is the proposed cascade control architecture:

\`\`\`yaml
diagram: Attitude Control System
doc:
  role: Dual-loop quadrotor attitude controller
subsystems:
  - id: inner_loop
    label: Rate Loop (500Hz)
    members: [sum_rate, K_rate, gyro_sat]
    doc: { role: Fast angular-rate damping, module: fc/rate_loop.cpp }
nodes:
  - { id: theta_ref, kind: io, label: "$\\\\theta_{ref}$" }
  - { id: sum_att, kind: sum, variant: crossed, signs: { west: "+", south: "-" } }
  - { id: K_att, kind: gain, label: "$K_p$", doc: { role: Outer P gain } }
  - { id: sum_rate, kind: sum, variant: open, signs: { west: "+", south: "-" } }
  - { id: K_rate, kind: block, label: "$C_\\\\omega(s)$" }
  - { id: gyro_sat, kind: saturation }
  - { id: dynamics, kind: block, label: "$J^{-1}/s$", ports: { west: [dist, tau] } }
  - { id: wind, kind: step, caption: "Gust" }
  - { id: tap_rate, kind: tap }
  - { id: integ, kind: integrator }
  - { id: tap_att, kind: tap }
  - { id: theta_out, kind: io, label: "$\\\\theta$" }
edges:
  - { from: theta_ref, to: sum_att.west }
  - { from: sum_att.east, to: K_att.west }
  - { from: K_att.east, to: sum_rate.west }
  - { from: sum_rate.east, to: K_rate.west }
  - { from: K_rate.east, to: gyro_sat.west }
  - { from: wind.east, to: dynamics.dist }
  - { from: gyro_sat.east, to: dynamics.tau }
  - { from: dynamics.east, to: tap_rate, arrow: none }
  - { from: tap_rate, to: sum_rate.south, feedback: true }
  - { from: tap_rate, to: integ.west }
  - { from: integ.east, to: tap_att, arrow: none }
  - { from: tap_att, to: theta_out }
  - { from: tap_att, to: sum_att.south, feedback: true }
\`\`\`
`;

    const laidOut = await importTopologicalDsl(markdownFromLlm);
    expect(laidOut.title).toBe('Attitude Control System');

    const regNodes = laidOut.nodes.filter((n) => n.kind !== 'group_fit');
    expect(regNodes.length).toBe(12);

    // Every laid out coordinate must snap cleanly to the 0.25cm grid
    for (const node of regNodes) {
      expect(Math.abs((node.position.x * 4) % 1)).toBeLessThan(1e-6);
      expect(Math.abs((node.position.y * 4) % 1)).toBeLessThan(1e-6);
    }

    // Left-to-right topological ordering must hold along the forward chain
    const posOf = (id: string) =>
      laidOut.nodes.find((n) => n.id === id)!.position;
    expect(posOf('theta_ref').x).toBeLessThan(posOf('sum_att').x);
    expect(posOf('sum_att').x).toBeLessThan(posOf('K_att').x);
    expect(posOf('K_rate').x).toBeLessThan(posOf('gyro_sat').x);
    expect(posOf('gyro_sat').x).toBeLessThan(posOf('dynamics').x);

    const explainer = exportSystemExplainerMarkdown(laidOut);
    expect(explainer).toContain('# System Architecture Brief: Attitude Control System');
    expect(explainer).toContain('fc/rate_loop.cpp');
    expect(explainer).toContain('**[Feedback]**');

    // Re-importing the exported System Explainer Markdown must round-trip cleanly
    const reimported = await importTopologicalDsl(explainer);
    expect(reimported.nodes.length).toBe(laidOut.nodes.length);
    expect(reimported.edges.length).toBe(laidOut.edges.length);
  });

  it('autoscales long text labels like MCU (RP$2350$) (RP2350) and round-trips manual text-width wrapping + RF primitives', () => {
    const radarSnippet = `\\begin{tikzpicture}[
  >=Latex,
  rblock/.style={draw, rectangle, rounded corners=4pt, thick, minimum height=1.0cm, minimum width=1.6cm, align=center}
]
  \\node[rblock] (node1) at (0, 0) {MCU (RP$2350$) (RP2350)};
  \\node[rblock] (node2) at (3.5, 0) {ADC};
  \\draw[->, thick] (node1.east) -- node[midway, above] {SPI} (node2.west);
\\end{tikzpicture}`;

    const parsed = parseTikzPicture(radarSnippet);
    const node1 = parsed.nodes.find((n) => n.id === 'node1')!;
    const node2 = parsed.nodes.find((n) => n.id === 'node2')!;

    // Autoscale must expand node1 well beyond 1.6cm to match pdflatex (~4.1cm), while node2 stays 1.6cm
    const dims1 = getNodeDimensionsCm(node1);
    const dims2 = getNodeDimensionsCm(node2);
    expect(dims1.widthCm).toBeGreaterThan(3.6);
    expect(dims2.widthCm).toBe(1.6);

    // Switching node1 to manual width=2.5cm must emit text width=...cm and wrap height onto 2 lines
    node1.sizeMode = 'manual';
    node1.style = {
      ...node1.style,
      minWidthCm: 2.5,
      minHeightCm: 1.0,
      textWidthCm: 2.266,
    };
    const wrappedDims = getNodeDimensionsCm(node1);
    expect(wrappedDims.widthCm).toBe(2.5);
    expect(wrappedDims.heightCm).toBeGreaterThan(1.0);

    // Add RF blocks (mixer, lpf, coupler, antenna, adc) and verify clean two-way round-trip
    parsed.nodes.push(
      { id: 'mix1', kind: 'mixer', position: { x: 6, y: 0 }, label: '' },
      { id: 'lpf1', kind: 'lpf', position: { x: 8, y: 0 }, label: '' },
      { id: 'ant1', kind: 'antenna', position: { x: 10, y: 0 }, label: '' },
      { id: 'adc1', kind: 'adc', position: { x: 12, y: 0 }, label: 'ADC' }
    );

    const emitted = emitTikzPicture(parsed);
    expect(emitted).toContain('text width=2.266cm');
    expect(emitted).toContain('rfmixer/.style=');
    expect(emitted).toContain('rflpf/.style=');
    expect(emitted).toContain('rfantenna/.style=');
    expect(emitted).toContain('rfadc/.style=');

    const reparsed = parseTikzPicture(emitted);
    expect(reparsed.nodes.find((n) => n.id === 'node1')?.sizeMode).toBe('manual');
    expect(reparsed.nodes.find((n) => n.id === 'mix1')?.kind).toBe('mixer');
    expect(reparsed.nodes.find((n) => n.id === 'lpf1')?.kind).toBe('lpf');
    expect(reparsed.nodes.find((n) => n.id === 'ant1')?.kind).toBe('antenna');
    expect(reparsed.nodes.find((n) => n.id === 'adc1')?.kind).toBe('adc');
    expect(emitTikzPicture(reparsed)).toBe(emitted);
  });

  it('auto-aligns, rescales, and preserves immutability when adding and removing MIMO ports', () => {
    const baseNode = {
      id: 'P',
      kind: 'block' as const,
      position: { x: 0, y: 0 },
      label: '$P(s)$',
    };

    const r1 = addMimoPortToNode(baseNode, 'west', 0.25, 'in1');
    const r2 = addMimoPortToNode(r1.node, 'west', 0.25, 'in2');
    const r3 = addMimoPortToNode(r2.node, 'west', 0.25, 'in3');

    // Original node snapshots must never be mutated
    expect(r1.node.ports?.map((p) => p.offsetCm)).toEqual([0]);
    expect(r2.node.ports?.map((p) => p.offsetCm)).toEqual([0.25, -0.25]);
    expect(r3.node.ports?.map((p) => p.offsetCm)).toEqual([0.5, 0, -0.5]);
    expect(getNodeDimensionsCm(r3.node).heightCm).toBe(1.5);

    // Simulate round-trip where style.minHeightCm=1.5 was persisted
    const withPersistedHeight = {
      ...r3.node,
      style: { minHeightCm: 1.5 },
    };

    const rm1 = removeMimoPortFromNode(withPersistedHeight, 'in2', 0.25);
    expect(rm1.node.ports?.map((p) => p.offsetCm)).toEqual([0.25, -0.25]);
    expect(rm1.node.ports?.map((p) => p.id)).toEqual(['in1', 'in3']);
    expect(getNodeDimensionsCm(rm1.node).heightCm).toBe(1.0);
    expect(rm1.node.style?.minHeightCm).toBeUndefined();

    const rm2 = removeMimoPortFromNode(rm1.node, 'in1', 0.25);
    expect(rm2.node.ports?.map((p) => p.offsetCm)).toEqual([0]);
    expect(rm2.node.ports?.map((p) => p.id)).toEqual(['in3']);
    expect(getNodeDimensionsCm(rm2.node).heightCm).toBe(1.0);

    const rm3 = removeMimoPortFromNode(rm2.node, 'in3', 0.25);
    expect(rm3.node.ports).toBeUndefined();
    expect(getNodeDimensionsCm(rm3.node).heightCm).toBe(1.0);
  });

  it('prevents stairstepping/explosion on repeated orthogonal segment drags and routes cleanly', () => {
    const nodes = [
      { id: 'A', kind: 'block' as const, position: { x: 0, y: 0 }, label: 'A' },
      { id: 'B', kind: 'block' as const, position: { x: 5, y: 0 }, label: 'B' },
    ];
    const straightEdge = {
      id: 'e1',
      source: { nodeId: 'A', anchor: 'east' as const },
      target: { nodeId: 'B', anchor: 'west' as const },
      routing: 'orthogonal' as const,
      orthHint: 'auto' as const,
      waypoints: [],
    };
    const initialPts = computeEdgePoints(straightEdge, nodes, 0.25);
    expect(initialPts).toHaveLength(2);

    // Simulate 10 drag updates from frozen initialPts including reversing across y=0
    const samples = [0.25, 0.5, 0.75, 1.0, 1.25, 0.5, 0, -0.5, -1.0, -0.75];
    for (const y of samples) {
      const wps = dragOrthogonalSegmentFromPoints(
        initialPts,
        0,
        y,
        0.25,
        'east',
        'west',
        false,
        false
      );
      if (y === 0) {
        expect(wps).toHaveLength(0);
      } else {
        expect(wps.length).toBeLessThanOrEqual(4);
        const full = [initialPts[0], ...wps, initialPts[1]];
        for (let i = 1; i < full.length; i++) {
          const dx = Math.abs(full[i].x - full[i - 1].x);
          const dy = Math.abs(full[i].y - full[i - 1].y);
          expect(dx < 1e-3 || dy < 1e-3).toBe(true);
        }
      }
    }

    // Multi-segment edge: drag first and last segments strictly orthogonally
    const zNodes = [
      { id: 'A', kind: 'block' as const, position: { x: 0, y: 0 }, label: 'A' },
      { id: 'B', kind: 'block' as const, position: { x: 4, y: 2 }, label: 'B' },
    ];
    const zEdge = {
      id: 'ez',
      source: { nodeId: 'A', anchor: 'east' as const },
      target: { nodeId: 'B', anchor: 'west' as const },
      routing: 'orthogonal' as const,
      orthHint: 'auto' as const,
      waypoints: [],
    };
    const zInitial = computeEdgePoints(zEdge, zNodes, 0.25);
    expect(zInitial.length).toBe(4);
    for (const segIdx of [0, zInitial.length - 2]) {
      const wps = dragOrthogonalSegmentFromPoints(
        zInitial,
        segIdx,
        segIdx === 0 ? -0.75 : 3.0,
        0.25,
        'east',
        'west',
        false,
        false
      );
      expect(wps.length).toBeLessThanOrEqual(5);
      const full = [zInitial[0], ...wps, zInitial[zInitial.length - 1]];
      for (let i = 1; i < full.length; i++) {
        const dx = Math.abs(full[i].x - full[i - 1].x);
        const dy = Math.abs(full[i].y - full[i - 1].y);
        expect(dx < 1e-3 || dy < 1e-3).toBe(true);
      }
    }

    // Same-side C-bracket (east -> east)
    const cPts = computeEdgePoints(
      {
        id: 'ec',
        source: { nodeId: 'A', anchor: 'east' },
        target: { nodeId: 'B', anchor: 'east' },
        routing: 'orthogonal',
        waypoints: [],
      },
      zNodes,
      0.25
    );
    expect(cPts.length).toBe(4);
    expect(cPts[1].x).toBeGreaterThan(cPts[0].x);
    expect(cPts[1].x).toBeGreaterThan(cPts[3].x);

    // Same-side C-bracket (north -> north)
    const nPts = computeEdgePoints(
      {
        id: 'en',
        source: { nodeId: 'A', anchor: 'north' },
        target: { nodeId: 'B', anchor: 'north' },
        routing: 'orthogonal',
        waypoints: [],
      },
      zNodes,
      0.25
    );
    expect(nPts.length).toBe(4);
    expect(nPts[1].y).toBeGreaterThan(nPts[3].y);

    // east -> south where target is below source (must exit east and enter south from below)
    const esNodes = [
      { id: 'A', kind: 'block' as const, position: { x: 0, y: 2 }, label: 'A' },
      { id: 'B', kind: 'block' as const, position: { x: 3, y: 0 }, label: 'B' },
    ];
    const esPts = computeEdgePoints(
      {
        id: 'es',
        source: { nodeId: 'A', anchor: 'east' },
        target: { nodeId: 'B', anchor: 'south' },
        routing: 'orthogonal',
        waypoints: [],
      },
      esNodes,
      0.25
    );
    expect(esPts.length).toBeGreaterThanOrEqual(4);
    // Final segment must enter B.south from below (prev.y < tgt.y)
    expect(esPts[esPts.length - 2].y).toBeLessThan(esPts[esPts.length - 1].y);

    // Backward east -> west feedback loop
    const fbPts = computeEdgePoints(
      {
        id: 'efb',
        source: { nodeId: 'B', anchor: 'east' },
        target: { nodeId: 'A', anchor: 'west' },
        routing: 'orthogonal',
        isFeedback: true,
        waypoints: [],
      },
      nodes,
      0.25
    );
    expect(fbPts.length).toBe(6);
    expect(fbPts[2].y).toBeLessThan(-0.5);
  });

  it('round-trips node rotate/flip transforms, upright labels, and transformed MIMO ports', () => {
    const diag = createEmptyDiagram('Transformed RF');
    const splitterWithPorts = addMimoPortToNode(
      addMimoPortToNode(
        {
          id: 'spl1',
          kind: 'splitter',
          position: { x: 6, y: 0 },
          label: '',
          rotationDeg: 90,
        },
        'east',
        0.25,
        'out1'
      ).node,
      'east',
      0.25,
      'out2'
    ).node;

    diag.nodes.push(
      {
        id: 'ant1',
        kind: 'antenna',
        position: { x: 0, y: 0 },
        label: '',
        flipX: true,
      },
      {
        id: 'amp1',
        kind: 'rf_amp',
        position: { x: 2, y: 0 },
        label: 'LNA',
        flipX: true,
      },
      {
        id: 'adc1',
        kind: 'adc',
        position: { x: 4, y: 0 },
        label: 'ADC',
        rotationDeg: 90,
      },
      {
        id: 'K1',
        kind: 'gain',
        position: { x: 8, y: 0 },
        label: '$K$',
        rotationDeg: 180,
        flipY: true,
      },
      splitterWithPorts
    );

    diag.edges.push({
      id: 'e1',
      source: { nodeId: 'spl1', anchor: 'east', portId: 'out1' },
      target: { nodeId: 'K1', anchor: 'west' },
      routing: 'orthogonal',
      waypoints: [],
    });

    const tikz1 = emitTikzPicture(diag);
    expect(tikz1).toContain('xscale=-1, transform shape');
    expect(tikz1).toContain('rotate=90, transform shape');
    expect(tikz1).toContain('rotate=180, yscale=-1, transform shape');
    expect(tikz1).toContain('label={[transform shape=false, anchor=center]center:{LNA}}');
    expect(tikz1).toContain('label={[transform shape=false, anchor=center]center:{ADC}}');
    expect(tikz1).toContain('label={[transform shape=false, anchor=center]center:{$K$}}');
    // Rotated 90° CCW splitter east port (+yshift=0.25 local) -> world (-0.25 xshift)
    expect(tikz1).toContain('[xshift=-0.25cm]spl1.east');

    // Verify resolveEndpointPosition returns rotated world normal & point
    const splEp = resolveEndpointPosition(
      splitterWithPorts,
      { nodeId: 'spl1', anchor: 'east', portId: 'out1' },
      undefined,
      true,
      diag.nodes
    );
    expect(splEp.normal).toBe('north');
    expect(splEp.point.x).toBeCloseTo(5.75, 3);
    expect(splEp.point.y).toBeCloseTo(0.6, 3);

    const reparsed = parseTikzPicture(tikz1);
    expect(reparsed.nodes.find((n) => n.id === 'ant1')?.flipX).toBe(true);
    expect(reparsed.nodes.find((n) => n.id === 'amp1')?.label).toBe('LNA');
    expect(reparsed.nodes.find((n) => n.id === 'amp1')?.flipX).toBe(true);
    expect(reparsed.nodes.find((n) => n.id === 'adc1')?.rotationDeg).toBe(90);
    expect(reparsed.nodes.find((n) => n.id === 'adc1')?.label).toBe('ADC');
    expect(reparsed.nodes.find((n) => n.id === 'K1')?.rotationDeg).toBe(180);
    expect(reparsed.nodes.find((n) => n.id === 'K1')?.flipY).toBe(true);
    expect(reparsed.nodes.find((n) => n.id === 'spl1')?.rotationDeg).toBe(90);
    expect(reparsed.nodes.find((n) => n.id === 'spl1')?.ports?.length).toBe(2);

    const tikz2 = emitTikzPicture(reparsed);
    expect(tikz2).toBe(tikz1);
  });

  it('round-trips fixed_attenuator and dual-arrow directional coupler cleanly', () => {
    const diag = createEmptyDiagram('RF Passives');
    diag.nodes.push(
      { id: 'fa1', kind: 'fixed_attenuator', position: { x: 0, y: 0 }, label: '' },
      { id: 'cpl1', kind: 'coupler', position: { x: 3, y: 0 }, label: '' }
    );
    const tikz = emitTikzPicture(diag);
    expect(tikz).toContain('rffixedatten/.style=');
    expect(tikz).toContain('cpM3');
    expect(tikz).toContain('cpM4');
    // Fixed attenuator must not have the variable diagonal arrow line
    const faStyle = tikz.slice(tikz.indexOf('rffixedatten/.style='), tikz.indexOf('rfcoupler/.style='));
    expect(faStyle).not.toContain('->, semithick');

    const reparsed = parseTikzPicture(tikz);
    expect(reparsed.nodes.find((n) => n.id === 'fa1')?.kind).toBe('fixed_attenuator');
    expect(reparsed.nodes.find((n) => n.id === 'cpl1')?.kind).toBe('coupler');
    expect(emitTikzPicture(reparsed)).toBe(tikz);
  });

  it('autoscales tall \\frac labels inside triangles and emits native signal/triangle styles for ADC/DAC/VGA', () => {
    const fracGain = {
      id: 'G1',
      kind: 'gain' as const,
      position: { x: 0, y: 0 },
      label: '$\\frac{K\\omega_c}{s+\\omega_c}$',
    };
    const dims = getNodeDimensionsCm(fracGain);
    expect(dims.widthCm).toBeGreaterThanOrEqual(1.25);
    expect(dims.widthCm).toBeLessThanOrEqual(1.45);
    expect(dims.heightCm).toBeGreaterThanOrEqual(1.45);
    expect(dims.heightCm).toBeLessThanOrEqual(1.65);
    expect(dims.heightCm / dims.widthCm).toBeCloseTo(TRIANGLE_BASE_TO_ALTITUDE, 2);

    const diag = createEmptyDiagram('Native Shapes');
    diag.nodes.push(
      { id: 'adc1', kind: 'adc', position: { x: 0, y: 0 }, label: 'ADC', style: { fill: 'yellow!18' } },
      { id: 'dac1', kind: 'dac', position: { x: 2.5, y: 0 }, label: 'DAC', style: { fill: 'green!15' } },
      { id: 'vga1', kind: 'vga', position: { x: 5, y: 0 }, label: '', style: { fill: 'blue!15' } },
      fracGain
    );
    const tikz = emitTikzPicture(diag, { includeLibraryComment: true });
    expect(tikz).toContain('shapes.symbols');
    expect(tikz).toContain('rfadc/.style={draw, signal, signal to=west');
    expect(tikz).toContain('rfdac/.style={draw, signal, signal to=east');
    expect(tikz).toContain('rfvga/.style={draw, isosceles triangle');
    expect(tikz).not.toContain('\\pgfextra{\\draw');
  });

  it('honors LaTeX \\DeclareMathSizes 5pt floor, optical width, and round-trips triangles without text width', () => {
    const tinyFrac = estimateLatexLabelSizeCm('$\\frac{K\\omega_c}{s+\\omega_c}$', 5);
    const scriptFrac = estimateLatexLabelSizeCm('$\\frac{K\\omega_c}{s+\\omega_c}$', 7);
    const normFrac = estimateLatexLabelSizeCm('$\\frac{K\\omega_c}{s+\\omega_c}$', 10);
    // \tiny and \scriptsize both use 5pt \scriptstyle in LaTeX \DeclareMathSizes
    expect(tinyFrac.heightCm).toBeCloseTo(scriptFrac.heightCm, 2);
    expect(tinyFrac.heightCm).toBeGreaterThanOrEqual(0.32);
    expect(tinyFrac.heightCm).toBeLessThanOrEqual(0.38);
    expect(tinyFrac.widthCm).toBeGreaterThanOrEqual(0.5);
    expect(normFrac.heightCm).toBeGreaterThan(tinyFrac.heightCm);

    const tinyProse = estimateLatexLabelSizeCm('LNA', 5);
    const normProse = estimateLatexLabelSizeCm('LNA', 10);
    // Computer Modern 5pt is optically wider per pt than 10pt (> 0.5x width)
    expect(tinyProse.widthCm / normProse.widthCm).toBeGreaterThan(0.55);

    // Flipped manual triangle with legacy text width=0.416cm drops text width and round-trips cleanly
    const legacyTri = `\\begin{tikzpicture}[
  >=Latex,
  rfamp/.style={draw, isosceles triangle, isosceles triangle apex angle=60, shape border rotate=0, thick, minimum height=1.0cm, minimum width=1.05cm, inner sep=1.5pt, align=center},
  gain/.style={draw, isosceles triangle, isosceles triangle apex angle=60, shape border rotate=0, thick, minimum height=0.9cm, minimum width=0.9cm, inner sep=1pt, align=center}
]
  \\node[gain, xscale=-1, transform shape, minimum width=1cm, minimum height=1cm, text width=0.416cm, font=\\tiny, label={[transform shape=false, anchor=center, font=\\tiny]center:{$\\frac{K\\omega_c}{s+\\omega_c}$}}] (K1) at (0, 0) {};
  \\node[rfamp, xscale=-1, transform shape, label={[transform shape=false, anchor=center]center:{LNA}}] (ampAuto) at (3, 0) {};
  \\node[gain] (Gauto) at (6, 0) {$\\frac{K\\omega_c}{s+\\omega_c}$};
\\end{tikzpicture}`;

    const parsed = parseTikzPicture(legacyTri);
    const k1 = parsed.nodes.find((n) => n.id === 'K1')!;
    expect(k1.sizeMode).toBe('manual');
    expect(k1.style?.textWidthCm).toBeUndefined();
    const k1Dims = getNodeDimensionsCm(k1);
    expect(k1Dims.widthCm).toBeCloseTo(1.0, 2);
    expect(k1Dims.heightCm).toBeCloseTo(TRIANGLE_BASE_TO_ALTITUDE, 2);

    const emitted1 = emitTikzPicture(parsed);
    expect(emitted1).not.toContain('text width=');
    // Flipped autoscale amp emits minimum width = base (heightCm), minimum height = altitude (widthCm)
    const ampAuto = parsed.nodes.find((n) => n.id === 'ampAuto')!;
    const ampDims = getNodeDimensionsCm(ampAuto);
    expect(emitted1).toContain(
      `minimum width=${Number(ampDims.heightCm.toFixed(3))}cm, minimum height=${Number(ampDims.widthCm.toFixed(3))}cm`
    );

    const reparsed = parseTikzPicture(emitted1);
    const emitted2 = emitTikzPicture(reparsed);
    expect(emitted2).toBe(emitted1);
  });

  it('normalizes font sizes without double backslashes and round-trips VCO and PLL/VCO presets', () => {
    expect(NODE_PRESETS.lo.displayName).toBe('Sine Source');
    expect(NODE_PRESETS.vco.displayName).toBe('VCO');
    expect(NODE_PRESETS.pll_vco.displayName).toBe('PLL / VCO');

    expect(
      getNodeFontPt({
        id: 'a',
        kind: 'block',
        position: { x: 0, y: 0 },
        label: 'A',
        style: { fontSize: '\\\\small' as '\\small' },
      })
    ).toBe(9);
    expect(
      getNodeFontPt({
        id: 'b',
        kind: 'block',
        position: { x: 0, y: 0 },
        label: 'B',
        style: { fontSize: '\\tiny' },
      })
    ).toBe(5);

    const legacyTikz = `\\begin{tikzpicture}[>=Latex]
  \\node[block, font=\\\\small] (b1) at (0, 0) {Hello};
  \\node[block, font=\\tiny] (b2) at (3, 0) {World};
\\end{tikzpicture}`;
    const healed = parseTikzPicture(legacyTikz);
    expect(healed.nodes.find((n) => n.id === 'b1')?.style?.fontSize).toBe('\\small');
    expect(healed.nodes.find((n) => n.id === 'b2')?.style?.fontSize).toBe('\\tiny');
    const reemitted = emitTikzPicture(healed);
    expect(reemitted).toContain('font=\\small');
    expect(reemitted).toContain('font=\\tiny');
    expect(reemitted).not.toContain('font=\\\\');

    const oscDiag = createEmptyDiagram('Oscillators');
    oscDiag.nodes.push(
      { id: 's1', kind: 'lo', position: { x: 0, y: 0 }, label: '', caption: '1-1.5GHz' },
      { id: 'v1', kind: 'vco', position: { x: 2.5, y: 0 }, label: '', caption: '4.6GHz' },
      { id: 'p1', kind: 'pll_vco', position: { x: 5.5, y: 0 }, label: 'PLL/VCO' }
    );
    const oscTikz = emitTikzPicture(oscDiag);
    expect(oscTikz).toContain('rflo/.style=');
    expect(oscTikz).toContain('rfvco/.style=');
    expect(oscTikz).toContain('rfpllvco/.style=');
    expect(oscTikz).toContain('\\pgfextra{\\let\\tikzlastnode\\ln}');
    const oscReparsed = parseTikzPicture(oscTikz);
    expect(oscReparsed.nodes.find((n) => n.id === 'v1')?.kind).toBe('vco');
    expect(oscReparsed.nodes.find((n) => n.id === 'p1')?.kind).toBe('pll_vco');
    expect(emitTikzPicture(oscReparsed)).toBe(oscTikz);
  });
});
