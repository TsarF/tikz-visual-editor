import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  type DiagramDocument,
  collectUsedStyleDefinitions,
  extractBalancedBlock,
  splitTopLevelCommas,
} from '@tikz-studio/tikz-core';

export interface ScannedPreamble {
  /** Macro definitions usable directly by KaTeX `{ macros }` */
  katexMacros: Record<string, string>;
  /** Raw LaTeX macro lines (\newcommand, \DeclareMathOperator) for standalone pdflatex preview */
  rawMacroLines: string[];
  /** Style definitions found inside \tikzset{...} */
  tikzStyles: Record<string, string>;
  /** Raw \tikzset{...} blocks for standalone pdflatex preview */
  rawTikzSetBlocks: string[];
}

export function createEmptyPreamble(): ScannedPreamble {
  return {
    katexMacros: {},
    rawMacroLines: [],
    tikzStyles: {},
    rawTikzSetBlocks: [],
  };
}

/**
 * Extracts `\newcommand`, `\renewcommand`, `\DeclareMathOperator`, and `\tikzset{...}`
 * definitions from a `.tex` or `.sty` file's preamble.
 */
export function scanTexPreamble(texContent: string): ScannedPreamble {
  const result = createEmptyPreamble();
  const beginDocIdx = texContent.indexOf('\\begin{document}');
  const preamble =
    beginDocIdx !== -1 ? texContent.slice(0, beginDocIdx) : texContent;

  // 1. Scan \newcommand / \renewcommand
  const cmdRegex = /\\(?:new|renew)command\*?\s*\{?(\\[A-Za-z@]+)\}?\s*(?:\[(\d+)\])?\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = cmdRegex.exec(preamble)) !== null) {
    const macroName = m[1];
    const argCount = m[2] ? Number(m[2]) : 0;
    const bodyOpenIdx = m.index + m[0].length - 1;
    const blk = extractBalancedBlock(preamble, bodyOpenIdx, '{', '}');
    if (!blk) continue;

    result.katexMacros[macroName] = blk.content.trim();
    const argPart = argCount > 0 ? `[${argCount}]` : '';
    result.rawMacroLines.push(
      `\\providecommand{${macroName}}${argPart}{${blk.content.trim()}}`
    );
  }

  // 2. Scan \DeclareMathOperator
  const opRegex = /\\DeclareMathOperator(\*?)\s*\{(\\[A-Za-z@]+)\}\s*\{/g;
  while ((m = opRegex.exec(preamble)) !== null) {
    const star = m[1];
    const macroName = m[2];
    const bodyOpenIdx = m.index + m[0].length - 1;
    const blk = extractBalancedBlock(preamble, bodyOpenIdx, '{', '}');
    if (!blk) continue;

    result.katexMacros[macroName] = `\\operatorname${star}{${blk.content.trim()}}`;
    result.rawMacroLines.push(
      `\\DeclareMathOperator${star}{${macroName}}{${blk.content.trim()}}`
    );
  }

  // 3. Scan \tikzset{...}
  const tikzSetRegex = /\\tikzset\s*\{/g;
  while ((m = tikzSetRegex.exec(preamble)) !== null) {
    const openIdx = m.index + m[0].length - 1;
    const blk = extractBalancedBlock(preamble, openIdx, '{', '}');
    if (!blk) continue;

    result.rawTikzSetBlocks.push(`\\tikzset{${blk.content}}`);
    for (const opt of splitTopLevelCommas(blk.content)) {
      const styleMatch = /^([A-Za-z0-9_-]+)\s*\/\.style\s*=\s*\{([\s\S]*)\}$/.exec(
        opt
      );
      if (styleMatch) {
        result.tikzStyles[styleMatch[1].trim()] = styleMatch[2].trim();
      }
    }
  }

  return result;
}

export function mergePreambles(items: ScannedPreamble[]): ScannedPreamble {
  const merged = createEmptyPreamble();
  const seenMacros = new Set<string>();
  const seenTikzSets = new Set<string>();

  for (const item of items) {
    Object.assign(merged.katexMacros, item.katexMacros);
    Object.assign(merged.tikzStyles, item.tikzStyles);
    for (const line of item.rawMacroLines) {
      if (!seenMacros.has(line)) {
        seenMacros.add(line);
        merged.rawMacroLines.push(line);
      }
    }
    for (const blk of item.rawTikzSetBlocks) {
      if (!seenTikzSets.has(blk)) {
        seenTikzSets.add(blk);
        merged.rawTikzSetBlocks.push(blk);
      }
    }
  }
  return merged;
}

/**
 * Discovers preamble macros & `\tikzset` styles from `targetFilePath` (if `.tex`)
 * as well as sibling/parent `.tex` and `.sty` files in the workspace.
 */
export async function scanWorkspacePreambles(
  targetFilePath: string
): Promise<ScannedPreamble> {
  const candidates: string[] = [];
  const ext = path.extname(targetFilePath).toLowerCase();
  if (ext === '.tex' || ext === '.sty') {
    candidates.push(targetFilePath);
  }

  const dir = path.dirname(targetFilePath);
  const dirsToCheck = [dir, path.dirname(dir)];

  for (const d of dirsToCheck) {
    try {
      const entries = await fs.readdir(d, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isFile()) continue;
        const eExt = path.extname(e.name).toLowerCase();
        if (eExt === '.tex' || eExt === '.sty') {
          const full = path.join(d, e.name);
          if (!candidates.includes(full)) candidates.push(full);
        }
      }
    } catch {
      // ignore unreadable parent folders
    }
  }

  const scanned: ScannedPreamble[] = [];
  for (const file of candidates.slice(0, 15)) {
    try {
      const content = await fs.readFile(file, 'utf8');
      scanned.push(scanTexPreamble(content));
    } catch {
      // skip unreadable files
    }
  }

  return mergePreambles(scanned);
}

/**
 * Generates a shared `\tikzset{...}` preamble snippet for all styles used in `diagram`
 * and optionally writes it to `sharedFilePath` (e.g., `tikz-styles.tex`).
 */
export async function extractStylesToSharedFile(
  diagram: DiagramDocument,
  sharedFilePath?: string
): Promise<{ styleSnippet: string; writtenPath?: string }> {
  const arrowName = diagram.defaultArrow.startsWith('-')
    ? diagram.defaultArrow.slice(1)
    : 'Latex';
  const defs = collectUsedStyleDefinitions(diagram);
  const lines = [
    '% Shared Visual TikZ Studio Styles',
    '% \\usetikzlibrary{arrows.meta, calc, decorations.pathreplacing, fit, positioning, shapes.geometric}',
    '\\tikzset{',
    `  >=${arrowName},`,
    ...defs.map(
      (d, idx) =>
        `  ${d.name}/.style={${d.body}}${idx < defs.length - 1 ? ',' : ''}`
    ),
    '}',
  ];
  const styleSnippet = lines.join('\n') + '\n';

  if (sharedFilePath) {
    await fs.writeFile(sharedFilePath, styleSnippet, 'utf8');
  }
  return { styleSnippet, writtenPath: sharedFilePath };
}
