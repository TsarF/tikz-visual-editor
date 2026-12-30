#!/usr/bin/env node
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  type CardinalSide,
  type DiagramDocument,
  type DiagramNode,
  type DiagramSimConfig,
  type NodeKind,
  type NodeSimConfig,
  type PortPolarity,
  type PortTermination,
  type RfSweepConfig,
  autoLayoutDiagram,
  buildLlmCoDesignPrompt,
  computeGridAlignedPortOffsets,
  emitTikzPicture,
  exportSystemExplainerMarkdown,
  importTopologicalDsl,
  NODE_PRESETS,
  parseTikzPicture,
  validateDiagramSim,
} from '@tikz-studio/tikz-core';
import {
  compileStandaloneTikzPreview,
  discoverWorkspaceDiagrams,
  disposeSharedSimWorker,
  getSharedSimWorker,
  indexTikzFiguresInTex,
  insertNewTikzFigureInTex,
  replaceTikzFigureInTex,
  scanWorkspacePreambles,
} from '@tikz-studio/node-services';

async function loadDiagramFromDisk(
  filePath: string,
  figureIndex = 0
): Promise<{ diagram: DiagramDocument; rawTikz: string }> {
  const absPath = path.resolve(filePath);
  const content = await fs.readFile(absPath, 'utf8');
  const ext = path.extname(absPath).toLowerCase();

  let rawTikz = content;
  if (ext === '.tex') {
    const figs = indexTikzFiguresInTex(content);
    const fig = figs[figureIndex];
    if (!fig) {
      throw new Error(
        `No tikzpicture found at figureIndex=${figureIndex} in ${absPath} (found ${figs.length} figures).`
      );
    }
    rawTikz = fig.tikzCode;
  }

  const diagram = parseTikzPicture(rawTikz);
  if (!diagram.title) {
    diagram.title = path.basename(absPath, ext);
  }
  return { diagram, rawTikz };
}

async function saveDiagramToDisk(
  filePath: string,
  diagram: DiagramDocument,
  options: {
    figureIndex?: number;
    insertNewInTex?: boolean;
    caption?: string;
  } = {}
): Promise<{ tikzCode: string; figureIndex?: number }> {
  const absPath = path.resolve(filePath);
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  const ext = path.extname(absPath).toLowerCase();

  const preamble = await scanWorkspacePreambles(absPath).catch(() => undefined);
  const preambleStyles = preamble
    ? new Set(Object.keys(preamble.tikzStyles))
    : undefined;
  const tikzCode = emitTikzPicture(diagram, {
    preambleDefinedStyles: preambleStyles,
  });

  if (ext === '.tex') {
    let existingTex = '';
    try {
      existingTex = await fs.readFile(absPath, 'utf8');
    } catch {
      existingTex = [
        '\\documentclass{article}',
        '\\usepackage{amsmath,amssymb,tikz}',
        '\\usetikzlibrary{arrows.meta, calc, decorations.pathreplacing, fit, positioning, shapes.geometric}',
        '\\begin{document}',
        '\\end{document}',
        '',
      ].join('\n');
    }

    const figs = indexTikzFiguresInTex(existingTex);
    if (options.insertNewInTex || figs.length === 0) {
      const inserted = insertNewTikzFigureInTex(
        existingTex,
        tikzCode,
        options.caption ?? diagram.title ?? 'System Block Diagram'
      );
      await fs.writeFile(absPath, inserted.updatedTex, 'utf8');
      return { tikzCode, figureIndex: inserted.figureIndex };
    }

    const targetIdx = options.figureIndex ?? 0;
    const patched = replaceTikzFigureInTex(existingTex, targetIdx, tikzCode);
    await fs.writeFile(absPath, patched, 'utf8');
    return { tikzCode, figureIndex: targetIdx };
  }

  await fs.writeFile(absPath, tikzCode + '\n', 'utf8');
  return { tikzCode };
}

const PlanningDocSchema = z
  .object({
    role: z.string().optional(),
    contract: z.string().optional(),
    module: z.string().optional(),
    notes: z.string().optional(),
  })
  .optional();

export function createTikzMcpServer(): McpServer {
  const server = new McpServer({
    name: 'tikz-visual-studio',
    version: '0.1.0',
  });

  server.tool(
    'list_diagrams',
    'Discover standalone .tikz files and inline \\begin{tikzpicture} figures inside .tex files in a workspace path.',
    {
      targetPath: z
        .string()
        .describe('Absolute or relative path to a folder, .tikz file, or .tex file'),
    },
    async ({ targetPath }) => {
      const entries = await discoverWorkspaceDiagrams(path.resolve(targetPath));
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(entries, null, 2),
          },
        ],
      };
    }
  );

  server.tool(
    'get_system_explainer',
    'Export an LLM-friendly Structured Markdown System Architecture Brief (subsystems, component specs, contracts, module targets, feedback topology, and round-trip Topological DSL) from a .tikz or .tex diagram for project planning.',
    {
      filePath: z.string().describe('Path to .tikz or .tex file'),
      figureIndex: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('0-based tikzpicture figure index when filePath is a .tex file'),
    },
    async ({ filePath, figureIndex }) => {
      const { diagram } = await loadDiagramFromDisk(filePath, figureIndex ?? 0);
      const markdown = exportSystemExplainerMarkdown(diagram);
      return {
        content: [{ type: 'text', text: markdown }],
      };
    }
  );

  server.tool(
    'get_codesign_prompt',
    'Return the Coordinate-Free Topological Block DSL schema guide (and current diagram DSL if filePath is provided) for intuitive LLM block design.',
    {
      filePath: z.string().optional(),
      figureIndex: z.number().int().min(0).optional(),
    },
    async ({ filePath, figureIndex }) => {
      let current: DiagramDocument | undefined;
      if (filePath) {
        const loaded = await loadDiagramFromDisk(filePath, figureIndex ?? 0);
        current = loaded.diagram;
      }
      return {
        content: [{ type: 'text', text: buildLlmCoDesignPrompt(current) }],
      };
    }
  );

  server.tool(
    'apply_topological_design',
    'Create or update a .tikz file or .tex figure from Coordinate-Free Topological YAML/Markdown DSL. Automatically computes grid-snapped (0.25cm) orthogonal ELKjs block layout and emits clean idiomatic TikZ.',
    {
      filePath: z.string().describe('Target .tikz or .tex file path'),
      dsl: z
        .string()
        .describe('Coordinate-free Topological YAML DSL (or Markdown containing a ```yaml block)'),
      figureIndex: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('0-based figure index to replace when targeting an existing .tex figure'),
      insertNewInTex: z
        .boolean()
        .optional()
        .describe('If true and filePath is a .tex file, appends a new figure environment instead of replacing figureIndex'),
      caption: z.string().optional().describe('Optional LaTeX \\caption when inserting into a .tex file'),
    },
    async ({ filePath, dsl, figureIndex, insertNewInTex, caption }) => {
      const diagram = await importTopologicalDsl(dsl, { runAutoLayout: true });
      const saved = await saveDiagramToDisk(filePath, diagram, {
        figureIndex,
        insertNewInTex,
        caption,
      });
      const explainer = exportSystemExplainerMarkdown(diagram);
      return {
        content: [
          {
            type: 'text',
            text: [
              `Saved diagram to ${path.resolve(filePath)}${saved.figureIndex !== undefined ? ` (figure #${saved.figureIndex + 1})` : ''}.`,
              '',
              '### Generated TikZ',
              '```latex',
              saved.tikzCode,
              '```',
              '',
              explainer,
            ].join('\n'),
          },
        ],
      };
    }
  );

  server.tool(
    'patch_system_blocks',
    'Incrementally add/update/remove blocks, MIMO ports, connections, or @doc project-planning metadata on an existing diagram, with optional ELKjs grid re-layout.',
    {
      filePath: z.string(),
      figureIndex: z.number().int().min(0).optional(),
      diagramDoc: PlanningDocSchema,
      upsertNodes: z
        .array(
          z.object({
            id: z.string(),
            kind: z.string().optional(),
            label: z.string().optional(),
            caption: z.string().optional(),
            sumVariant: z.enum(['open', 'sigma', 'crossed']).optional(),
            sumSigns: z
              .record(z.enum(['', '+', '-', '\\pm']))
              .optional(),
            westPorts: z.array(z.string()).optional(),
            eastPorts: z.array(z.string()).optional(),
            fitTargets: z.array(z.string()).optional(),
            doc: PlanningDocSchema,
          })
        )
        .optional(),
      removeNodeIds: z.array(z.string()).optional(),
      addEdges: z
        .array(
          z.object({
            id: z.string().optional(),
            fromNode: z.string(),
            fromAnchorOrPort: z.string().optional(),
            toNode: z.string(),
            toAnchorOrPort: z.string().optional(),
            label: z.string().optional(),
            isFeedback: z.boolean().optional(),
            doc: PlanningDocSchema,
          })
        )
        .optional(),
      removeEdgeIds: z.array(z.string()).optional(),
      runAutoLayout: z
        .boolean()
        .optional()
        .describe('Defaults to true when new nodes are added'),
    },
    async (args) => {
      const { diagram } = await loadDiagramFromDisk(
        args.filePath,
        args.figureIndex ?? 0
      );

      if (args.diagramDoc) {
        diagram.diagramDoc = { ...diagram.diagramDoc, ...args.diagramDoc };
      }

      if (args.removeNodeIds?.length) {
        const drop = new Set(args.removeNodeIds);
        diagram.nodes = diagram.nodes.filter((n) => !drop.has(n.id));
        diagram.edges = diagram.edges.filter(
          (e) => !drop.has(e.source.nodeId) && !drop.has(e.target.nodeId)
        );
      }

      let addedNewNode = false;
      for (const patch of args.upsertNodes ?? []) {
        let existing = diagram.nodes.find((n) => n.id === patch.id);
        const kind = (
          patch.kind && patch.kind in NODE_PRESETS ? patch.kind : existing?.kind ?? 'block'
        ) as NodeKind;

        if (!existing) {
          addedNewNode = true;
          existing = {
            id: patch.id,
            kind,
            position: { x: 0, y: 0 },
            label: patch.label ?? NODE_PRESETS[kind].defaultLabel,
          };
          diagram.nodes.push(existing);
        } else {
          existing.kind = kind;
          if (patch.label !== undefined) existing.label = patch.label;
        }

        if (patch.caption !== undefined) existing.caption = patch.caption;
        if (patch.sumVariant) existing.sumVariant = patch.sumVariant;
        if (patch.sumSigns) {
          existing.sumSigns = patch.sumSigns as Partial<
            Record<CardinalSide, PortPolarity>
          >;
        }
        if (patch.fitTargets) existing.fitTargets = patch.fitTargets;
        if (patch.doc) existing.doc = { ...existing.doc, ...patch.doc };

        const applyPorts = (side: CardinalSide, ids?: string[]) => {
          if (!ids) return;
          const others = (existing!.ports ?? []).filter((p) => p.side !== side);
          const offsets = computeGridAlignedPortOffsets(
            ids.length,
            diagram.gridStepCm
          );
          const built = ids.map((id, idx) => ({
            id,
            side,
            offsetCm: offsets[idx],
          }));
          existing!.ports = [...others, ...built];
        };
        applyPorts('west', patch.westPorts);
        applyPorts('east', patch.eastPorts);
      }

      if (args.removeEdgeIds?.length) {
        const dropE = new Set(args.removeEdgeIds);
        diagram.edges = diagram.edges.filter((e) => !dropE.has(e.id));
      }

      const validAnchors = new Set([
        'center',
        'north',
        'south',
        'east',
        'west',
        'north east',
        'north west',
        'south east',
        'south west',
      ]);
      let nextIdx = diagram.edges.length + 1;
      for (const e of args.addEdges ?? []) {
        const buildEndpoint = (
          nodeId: string,
          qual: string | undefined,
          isSrc: boolean
        ) => {
          if (!qual) {
            const n = diagram.nodes.find((nd) => nd.id === nodeId);
            if (n?.kind === 'tap') return { nodeId };
            return {
              nodeId,
              anchor: (isSrc ? 'east' : e.isFeedback ? 'south' : 'west') as CardinalSide,
            };
          }
          if (validAnchors.has(qual)) {
            return { nodeId, anchor: qual as DiagramNode['captionPosition'] & CardinalSide };
          }
          const n = diagram.nodes.find((nd) => nd.id === nodeId);
          const p = n?.ports?.find((pt) => pt.id === qual);
          return {
            nodeId,
            anchor: p?.side ?? (isSrc ? 'east' : 'west'),
            portId: qual,
          };
        };

        const tgtNode = diagram.nodes.find((nd) => nd.id === e.toNode);
        diagram.edges.push({
          id: e.id ?? `e_patch_${nextIdx++}`,
          source: buildEndpoint(e.fromNode, e.fromAnchorOrPort, true),
          target: buildEndpoint(e.toNode, e.toAnchorOrPort, false),
          routing: 'orthogonal',
          orthHint: e.isFeedback ? '-|' : 'auto',
          waypoints: [],
          arrow: tgtNode?.kind === 'tap' ? 'none' : '->',
          label: e.label,
          isFeedback: e.isFeedback,
          doc: e.doc,
        });
      }

      const finalDiagram =
        args.runAutoLayout ?? addedNewNode
          ? await autoLayoutDiagram(diagram)
          : diagram;

      const saved = await saveDiagramToDisk(args.filePath, finalDiagram, {
        figureIndex: args.figureIndex,
      });

      return {
        content: [
          {
            type: 'text',
            text: [
              'Updated diagram successfully.',
              '',
              '```latex',
              saved.tikzCode,
              '```',
              '',
              exportSystemExplainerMarkdown(finalDiagram),
            ].join('\n'),
          },
        ],
      };
    }
  );

  // === Simulation Engine MCP Tools ===
  server.tool(
    'sim_validate',
    'Strictly validate simulation metadata (% @diagram-sim / % @sim) and explicit manual port-role assignments on a .tikz or .tex diagram.',
    {
      filePath: z.string(),
      figureIndex: z.number().int().min(0).optional(),
    },
    async ({ filePath, figureIndex }) => {
      const { diagram } = await loadDiagramFromDisk(filePath, figureIndex ?? 0);
      const local = validateDiagramSim(diagram);
      return {
        content: [{ type: 'text', text: JSON.stringify(local, null, 2) }],
      };
    }
  );

  server.tool(
    'sim_run',
    'Run the local Python RF frequency-domain + N-port S-parameter wave simulator on a .tikz or .tex diagram and return JSON probe spectra, cascade budget, warnings, S-params, and sweeps.',
    {
      filePath: z.string(),
      figureIndex: z.number().int().min(0).optional(),
      sweepOverride: z.record(z.unknown()).optional(),
      probeFilter: z.array(z.string()).optional(),
    },
    async ({ filePath, figureIndex, sweepOverride, probeFilter }) => {
      const absPath = path.resolve(filePath);
      const { diagram } = await loadDiagramFromDisk(absPath, figureIndex ?? 0);
      const worker = getSharedSimWorker();
      const result = await worker.run(diagram, {
        diagramDir: path.dirname(absPath),
        sweepOverride: sweepOverride as RfSweepConfig | undefined,
        probeFilter,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    'sim_set_block',
    'Update % @sim configuration on a diagram node or % @diagram-sim global RF settings, then write back valid LaTeX.',
    {
      filePath: z.string(),
      figureIndex: z.number().int().min(0).optional(),
      nodeId: z.string().optional(),
      sim: z.record(z.unknown()).optional(),
      diagramSim: z.record(z.unknown()).optional(),
    },
    async ({ filePath, figureIndex, nodeId, sim, diagramSim }) => {
      const { diagram } = await loadDiagramFromDisk(filePath, figureIndex ?? 0);
      if (diagramSim) {
        diagram.diagramSim = {
          ...(diagram.diagramSim ?? { activeDomain: 'rf' }),
          ...(diagramSim as Partial<DiagramSimConfig>),
        };
      }
      if (nodeId && sim) {
        const node = diagram.nodes.find((n) => n.id === nodeId);
        if (!node) {
          throw new Error(`Node "${nodeId}" not found in ${filePath}.`);
        }
        node.sim = {
          ...(node.sim ?? { domain: 'rf' }),
          ...(sim as Partial<NodeSimConfig>),
        };
      }
      await saveDiagramToDisk(filePath, diagram, { figureIndex });
      const val = validateDiagramSim(diagram);
      return {
        content: [{ type: 'text', text: JSON.stringify({ saved: true, validation: val }, null, 2) }],
      };
    }
  );

  server.tool(
    'sim_assign_ports',
    'Explicitly assign manual portRoles (and optional portTerminations) on one or more multi-port RF nodes in a .tikz or .tex file.',
    {
      filePath: z.string(),
      figureIndex: z.number().int().min(0).optional(),
      assignments: z.array(
        z.object({
          nodeId: z.string(),
          portRoles: z.record(z.string()),
          portTerminations: z
            .record(
              z.object({
                kind: z.enum(['matched', 'open', 'short', 'custom']),
                zRealOhm: z.number().optional(),
                zImagOhm: z.number().optional(),
              })
            )
            .optional(),
        })
      ),
    },
    async ({ filePath, figureIndex, assignments }) => {
      const { diagram } = await loadDiagramFromDisk(filePath, figureIndex ?? 0);
      for (const a of assignments) {
        const node = diagram.nodes.find((n) => n.id === a.nodeId);
        if (!node) {
          throw new Error(`Node "${a.nodeId}" not found in ${filePath}.`);
        }
        node.sim = {
          domain: node.sim?.domain ?? 'rf',
          ...node.sim,
          portRoles: { ...(node.sim?.portRoles ?? {}), ...a.portRoles },
          ...(a.portTerminations
            ? {
                portTerminations: {
                  ...(node.sim?.portTerminations ?? {}),
                  ...(a.portTerminations as Record<string, PortTermination>),
                },
              }
            : {}),
        };
      }
      await saveDiagramToDisk(filePath, diagram, { figureIndex });
      const val = validateDiagramSim(diagram);
      return {
        content: [{ type: 'text', text: JSON.stringify({ saved: true, validation: val }, null, 2) }],
      };
    }
  );

  server.tool(
    'sim_list_parts',
    'List available RF component definitions in parts-library/, optionally filtered by category or search query.',
    {
      category: z.string().optional(),
      query: z.string().optional(),
    },
    async ({ category, query }) => {
      const worker = getSharedSimWorker();
      const res = await worker.listParts({ category, query, refresh: true });
      return {
        content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
      };
    }
  );

  server.tool(
    'sim_validate_part',
    'Validate a parts-library JSON file or inline JSON object against schema rules, physical parameter bounds, and Touchstone file existence.',
    {
      partPath: z.string().optional(),
      partJson: z.string().optional(),
    },
    async ({ partPath, partJson }) => {
      const worker = getSharedSimWorker();
      const res = await worker.validatePart({
        partPath: partPath ? path.resolve(partPath) : undefined,
        partJson,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
      };
    }
  );

  return server;
}

async function runCli(argv: string[]): Promise<void> {
  const [cmd, target, ...rest] = argv;
  if (cmd === 'list') {
    const entries = await discoverWorkspaceDiagrams(
      path.resolve(target ?? process.cwd())
    );
    console.log(JSON.stringify(entries, null, 2));
    return;
  }

  if (cmd === 'explain') {
    if (!target) throw new Error('Usage: tikz-studio-mcp explain <file> [figureIndex]');
    const figIdx = rest[0] ? Number(rest[0]) : 0;
    const { diagram } = await loadDiagramFromDisk(target, figIdx);
    console.log(exportSystemExplainerMarkdown(diagram));
    return;
  }

  if (cmd === 'design') {
    if (!target) {
      throw new Error('Usage: tikz-studio-mcp design <output.tikz|.tex> <input.yaml|.md>');
    }
    const dslPath = rest[0];
    const dslContent = dslPath
      ? await fs.readFile(path.resolve(dslPath), 'utf8')
      : await new Promise<string>((resolve) => {
          let buf = '';
          process.stdin.setEncoding('utf8');
          process.stdin.on('data', (c) => (buf += c));
          process.stdin.on('end', () => resolve(buf));
        });
    const diagram = await importTopologicalDsl(dslContent, {
      runAutoLayout: true,
    });
    const saved = await saveDiagramToDisk(target, diagram);
    console.log(saved.tikzCode);
    return;
  }

  if (cmd === 'preview-check') {
    if (!target) throw new Error('Usage: tikz-studio-mcp preview-check <file>');
    const { rawTikz } = await loadDiagramFromDisk(target, 0);
    const preamble = await scanWorkspacePreambles(path.resolve(target));
    const res = await compileStandaloneTikzPreview(rawTikz, { preamble });
    if (!res.ok) {
      console.error('Preview compilation failed:', res.error);
      process.exit(1);
    }
    console.log(`Compiled standalone SVG successfully (${res.svg?.length ?? 0} bytes).`);
    return;
  }

  if (cmd === 'sim-validate') {
    if (!target) throw new Error('Usage: tikz-studio-mcp sim-validate <file> [figureIndex]');
    const figIdx = rest[0] ? Number(rest[0]) : 0;
    const { diagram } = await loadDiagramFromDisk(target, figIdx);
    const val = validateDiagramSim(diagram);
    console.log(JSON.stringify(val, null, 2));
    if (!val.valid) process.exit(1);
    return;
  }

  if (cmd === 'sim-run') {
    if (!target) throw new Error('Usage: tikz-studio-mcp sim-run <file> [figureIndex]');
    const figIdx = rest[0] ? Number(rest[0]) : 0;
    const absPath = path.resolve(target);
    const { diagram } = await loadDiagramFromDisk(absPath, figIdx);
    const worker = getSharedSimWorker();
    try {
      const res = await worker.run(diagram, { diagramDir: path.dirname(absPath) });
      console.log(JSON.stringify(res, null, 2));
      if (!res.ok) process.exit(1);
    } finally {
      disposeSharedSimWorker();
    }
    return;
  }

  if (cmd === 'sim-list-parts') {
    const worker = getSharedSimWorker();
    try {
      const res = await worker.listParts({ category: target, query: rest[0], refresh: true });
      console.log(JSON.stringify(res, null, 2));
    } finally {
      disposeSharedSimWorker();
    }
    return;
  }

  if (cmd === 'sim-validate-part') {
    if (!target) throw new Error('Usage: tikz-studio-mcp sim-validate-part <part.json>');
    const worker = getSharedSimWorker();
    try {
      const res = await worker.validatePart({ partPath: path.resolve(target) });
      console.log(JSON.stringify(res, null, 2));
      if (!res.valid) process.exit(1);
    } finally {
      disposeSharedSimWorker();
    }
    return;
  }

  if (cmd === 'sim-assign-ports') {
    if (!target || !rest[0]) {
      throw new Error('Usage: tikz-studio-mcp sim-assign-ports <file> <assignments.json>');
    }
    const { diagram } = await loadDiagramFromDisk(target, 0);
    const assignments = JSON.parse(rest[0]) as Array<{ nodeId: string; portRoles: Record<string, string> }>;
    for (const a of assignments) {
      const node = diagram.nodes.find((n) => n.id === a.nodeId);
      if (!node) throw new Error(`Node "${a.nodeId}" not found.`);
      node.sim = {
        domain: node.sim?.domain ?? 'rf',
        ...node.sim,
        portRoles: { ...(node.sim?.portRoles ?? {}), ...a.portRoles },
      };
    }
    await saveDiagramToDisk(target, diagram);
    console.log(JSON.stringify({ saved: true, validation: validateDiagramSim(diagram) }, null, 2));
    return;
  }

  if (cmd === 'sim-set-block') {
    if (!target || !rest[0] || !rest[1]) {
      throw new Error('Usage: tikz-studio-mcp sim-set-block <file> <nodeId> <sim.json>');
    }
    const { diagram } = await loadDiagramFromDisk(target, 0);
    const node = diagram.nodes.find((n) => n.id === rest[0]);
    if (!node) throw new Error(`Node "${rest[0]}" not found.`);
    node.sim = { ...(node.sim ?? { domain: 'rf' }), ...JSON.parse(rest[1]) };
    await saveDiagramToDisk(target, diagram);
    console.log(JSON.stringify({ saved: true, validation: validateDiagramSim(diagram) }, null, 2));
    return;
  }

  console.error(
    [
      'Visual TikZ Studio MCP & CLI',
      '  (no args)                                Start stdio MCP server',
      '  list [dir|file]                          List .tikz and .tex tikzpicture figures',
      '  explain <file.tikz|.tex> [figIndex]      Output LLM System Explainer Markdown',
      '  design <out.tikz|.tex> [dsl.yaml]        Generate TikZ from coordinate-free DSL',
      '  preview-check <file.tikz|.tex>           Verify compilation via local pdflatex + dvisvgm',
      '  sim-validate <file> [figIndex]           Validate % @sim metadata & explicit port roles',
      '  sim-run <file> [figIndex]                Run RF simulation and print JSON results',
      '  sim-list-parts [category] [query]        List parts-library/ RF parts',
      '  sim-validate-part <part.json>            Validate an RF part JSON definition',
      '  sim-assign-ports <file> <json>           Assign explicit portRoles on multi-port nodes',
      '  sim-set-block <file> <nodeId> <json>     Patch % @sim config on a node',
    ].join('\n')
  );
  process.exit(1);
}

async function main() {
  const cliArgs = process.argv.slice(2);
  if (cliArgs.length > 0 && cliArgs[0] !== '--stdio') {
    await runCli(cliArgs);
    return;
  }

  const server = createTikzMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
