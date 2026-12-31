import { serializeTopologicalDsl } from './llmDsl.js';
import type {
  CardinalSide,
  DiagramDocument,
  DiagramEdge,
  DiagramNode,
  EndpointRef,
} from './model.js';
import { NODE_PRESETS } from './presets.js';

function escapeMdCell(text: string | undefined): string {
  if (!text || !text.trim()) return '—';
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function describeNodeLabel(node: DiagramNode): string {
  if (node.kind === 'sum') {
    const signs = Object.entries(node.sumSigns ?? {})
      .filter(([, v]) => Boolean(v))
      .map(([side, sign]) => `${side}: \`${sign}\``)
      .join(', ');
    const variant = node.sumVariant ?? 'open';
    return signs ? `*(${variant} sum: ${signs})*` : `*(${variant} sum)*`;
  }
  if (node.kind === 'tap') return '*(wire tap)*';
  if (node.label && node.caption) return `${node.label} (${node.caption})`;
  return node.label || node.caption || `*(${NODE_PRESETS[node.kind].displayName})*`;
}

function formatEndpointHuman(
  ref: EndpointRef,
  byId: Map<string, DiagramNode>
): string {
  const node = byId.get(ref.nodeId);
  if (ref.portId) {
    return `\`${ref.nodeId}.${ref.portId}\``;
  }
  if (node?.kind === 'sum' && ref.anchor) {
    const sign = node.sumSigns?.[ref.anchor as CardinalSide];
    if (sign) {
      return `\`${ref.nodeId}\` (${ref.anchor} \`${sign}\`)`;
    }
  }
  if (ref.anchor && ref.anchor !== 'center' && node?.kind !== 'tap') {
    return `\`${ref.nodeId}.${ref.anchor}\``;
  }
  return `\`${ref.nodeId}\``;
}

/**
 * Exports a complete, LLM-ready Structured Markdown System Explainer document
 * for project architecture review, module planning, and lossless DSL round-tripping.
 */
export function exportSystemExplainerMarkdown(
  diagram: DiagramDocument
): string {
  const title = diagram.title?.trim() || 'System Block Diagram';
  const lines: string[] = [];

  lines.push(`# System Architecture Brief: ${title}`);
  lines.push('');

  if (diagram.diagramDoc) {
    const d = diagram.diagramDoc;
    if (d.role) lines.push(`- **System Purpose:** ${d.role}`);
    if (d.contract) lines.push(`- **System Boundary / Contract:** ${d.contract}`);
    if (d.module) lines.push(`- **Root Package / Path:** \`${d.module}\``);
    if (d.notes) lines.push(`- **Architectural Notes:** ${d.notes}`);
    if (d.role || d.contract || d.module || d.notes) lines.push('');
  }

  const fitGroups = diagram.nodes.filter((n) => n.kind === 'group_fit');
  const regularNodes = diagram.nodes.filter((n) => n.kind !== 'group_fit');
  const byId = new Map(diagram.nodes.map((n) => [n.id, n]));

  // Section 1: Subsystems
  lines.push('## 1. Subsystems & Module Groupings');
  lines.push('');
  if (fitGroups.length === 0) {
    lines.push('_No explicit subsystem containers defined (single-level block topology)._');
  } else {
    for (const grp of fitGroups) {
      const name = grp.caption || grp.label || grp.id;
      const modTag = grp.doc?.module ? ` — \`${grp.doc.module}\`` : '';
      const roleTag = grp.doc?.role ? `: ${grp.doc.role}` : '';
      lines.push(`- **${name} (\`${grp.id}\`)**${modTag}${roleTag}`);
      const members = (grp.fitTargets ?? []).map((m) => `\`${m}\``).join(', ');
      lines.push(`  - **Members:** ${members || '*(empty)*'}`);
      if (grp.doc?.contract) {
        lines.push(`  - **Boundary Contract:** ${grp.doc.contract}`);
      }
      if (grp.doc?.notes) {
        lines.push(`  - **Notes:** ${grp.doc.notes}`);
      }
    }
  }
  lines.push('');

  // Section 2: Components Table
  lines.push('## 2. Components & Block Specifications');
  lines.push('');
  lines.push(
    '| ID | Kind | Visual Label / Transfer Fn | Role & Notes | Signal / Interface Contract | Target Module |'
  );
  lines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');

  for (const node of regularNodes) {
    const roleAndNotes = [node.doc?.role, node.doc?.notes]
      .filter(Boolean)
      .join(' — ');
    const portSummary =
      node.ports && node.ports.length > 0
        ? ` *(ports: ${node.ports.map((p) => `${p.id}@${p.side}`).join(', ')})*`
        : '';
    lines.push(
      `| \`${node.id}\` | \`${node.kind}\` | ${escapeMdCell(describeNodeLabel(node))}${portSummary} | ${escapeMdCell(roleAndNotes)} | ${escapeMdCell(node.doc?.contract)} | ${node.doc?.module ? `\`${escapeMdCell(node.doc.module)}\`` : '—'} |`
    );
  }
  lines.push('');

  // Section 3: Signal & Dataflow Topology
  lines.push('## 3. Signal Flow & Feedback Topology');
  lines.push('');
  if (diagram.edges.length === 0) {
    lines.push('_No connections defined yet._');
  } else {
    diagram.edges.forEach((edge: DiagramEdge, idx: number) => {
      const src = formatEndpointHuman(edge.source, byId);
      const tgt = formatEndpointHuman(edge.target, byId);
      const prefix = edge.isFeedback ? '**[Feedback]** ' : '';
      const lbl = edge.label ? ` *(signal: ${edge.label})*` : '';
      const sign = edge.polaritySign ? ` *(polarity: \`${edge.polaritySign}\`)*` : '';
      const docParts = [
        edge.doc?.role,
        edge.doc?.contract ? `contract: \`${edge.doc.contract}\`` : undefined,
        edge.doc?.notes,
      ]
        .filter(Boolean)
        .join(' | ');
      const docSuffix = docParts ? ` — ${docParts}` : '';
      lines.push(
        `${idx + 1}. ${prefix}${src} → ${tgt}${lbl}${sign}${docSuffix}`
      );
    });
  }
  lines.push('');

  // Section 4: Simulation Configuration (optional)
  const simNodes = regularNodes.filter((n) => n.sim);
  if (diagram.diagramSim || simNodes.length > 0) {
    lines.push('## 4. Simulation Configuration');
    lines.push('');
    if (diagram.diagramSim) {
      lines.push(`- **Active Domain:** \`${diagram.diagramSim.activeDomain}\``);
      const rf = diagram.diagramSim.rf;
      if (rf) {
        lines.push(
          `- **RF Settings:** Z0=\`${rf.z0Ohm ?? 50} Ω\`, T=\`${rf.temperatureK ?? 290} K\`, BW=\`${rf.bandwidthHz ?? 1e6} Hz\``
        );
        if (rf.wirelessLinks && rf.wirelessLinks.length > 0) {
          lines.push(
            `- **Wireless / Radar Links:** ${rf.wirelessLinks
              .map(
                (l) =>
                  `\`${l.id}\` (${l.txNodeId} → ${l.rxNodeId}, ${l.mode}${
                    l.mode === 'radar_target'
                      ? `, R=${l.rangeM}m, RCS=${l.rcsM2 ?? 1}m², v=${l.velocityMps ?? 0}m/s`
                      : l.mode === 'isolation'
                        ? `, isolation=${l.isolationDb}dB`
                        : `, d=${l.distanceM}m`
                  })`
              )
              .join('; ')}`
          );
        }
      }
    }
    if (simNodes.length > 0) {
      lines.push('');
      lines.push('| Node | Domain | RF Model | Part ID | Port Roles |');
      lines.push('| :--- | :--- | :--- | :--- | :--- |');
      for (const n of simNodes) {
        const s = n.sim!;
        const roles = s.portRoles
          ? Object.entries(s.portRoles)
              .map(([k, v]) => `${k}→${v}`)
              .join(', ')
          : '—';
        lines.push(
          `| \`${n.id}\` | \`${s.domain}\` | ${s.rfModel ? `\`${s.rfModel}\`` : '—'} | ${s.partId ? `\`${s.partId}\`` : '—'} | ${escapeMdCell(roles)} |`
        );
      }
    }
    lines.push('');
    lines.push('## 5. Topological Block DSL (Coordinate-Free Round-Trip)');
  } else {
    // Section 4: Round-Trippable Topological DSL
    lines.push('## 4. Topological Block DSL (Coordinate-Free Round-Trip)');
  }
  lines.push('');
  lines.push('```yaml');
  lines.push(serializeTopologicalDsl(diagram));
  lines.push('```');

  return lines.join('\n');
}

/**
 * Builds a ready-to-paste LLM system prompt teaching any chat LLM how to design
 * or update block diagrams using the coordinate-free Topological YAML DSL.
 */
export function buildLlmCoDesignPrompt(
  currentDiagram?: DiagramDocument
): string {
  const availableKinds = Object.keys(NODE_PRESETS)
    .filter((k) => k !== 'group_fit')
    .join(', ');

  const parts: string[] = [
    'You are co-designing a system block diagram for Visual TikZ Studio.',
    'Do NOT write raw TikZ coordinates. Respond with a single ```yaml code block using the Coordinate-Free Topological Block DSL below; the editor will automatically run orthogonal ELKjs grid layout and generate publication-ready TikZ.',
    '',
    '### Topological DSL Rules',
    `- **Available node \`kind\` values:** \`${availableKinds}\``,
    '- **Summing junctions (`kind: sum`):** set `variant: open | sigma | crossed` and `signs: { west: "+", south: "-" }`.',
    '- **MIMO multi-port blocks:** declare `ports: { west: [in1, in2], east: [out1] }` on a node and connect edges to `NodeId.in1`.',
    '- **Feedback branches:** insert a `kind: tap` node on an output wire (`from: Plant.east, to: tap1, arrow: none`), continue to output (`from: tap1, to: y`), and mark feedback return edges with `feedback: true` (`from: tap1, to: sum1.south, feedback: true`).',
    '- **Subsystems:** group component IDs in `subsystems: [{ id: grp1, label: "Subsystem", members: [A, B], doc: { role: "...", module: "..." } }]`.',
    '- **Project Planning Metadata (`doc`):** attach `{ role, contract, module, notes }` to `doc` at the diagram, subsystem, node, or edge level so the diagram doubles as an engineering specification.',
  ];

  if (currentDiagram && currentDiagram.nodes.length > 0) {
    parts.push('');
    parts.push('### Current Diagram Topological DSL');
    parts.push('```yaml');
    parts.push(serializeTopologicalDsl(currentDiagram));
    parts.push('```');
    parts.push('');
    parts.push(
      'Modify or extend the system above according to my next request and output the updated ```yaml block.'
    );
  } else {
    parts.push('');
    parts.push('### Minimal Example');
    parts.push('```yaml');
    parts.push('diagram: Closed-Loop Controller');
    parts.push('nodes:');
    parts.push('  - { id: r, kind: io, label: "$r(t)$" }');
    parts.push('  - { id: sum1, kind: sum, variant: open, signs: { west: "+", south: "-" } }');
    parts.push('  - { id: C, kind: block, label: "$C(s)$", doc: { role: "Controller", module: "src/ctrl.ts" } }');
    parts.push('  - { id: P, kind: block, label: "$P(s)$" }');
    parts.push('  - { id: tap1, kind: tap }');
    parts.push('  - { id: y, kind: io, label: "$y(t)$" }');
    parts.push('edges:');
    parts.push('  - { from: r, to: sum1.west }');
    parts.push('  - { from: sum1.east, to: C.west }');
    parts.push('  - { from: C.east, to: P.west }');
    parts.push('  - { from: P.east, to: tap1, arrow: none }');
    parts.push('  - { from: tap1, to: y }');
    parts.push('  - { from: tap1, to: sum1.south, feedback: true }');
    parts.push('```');
  }

  return parts.join('\n');
}
