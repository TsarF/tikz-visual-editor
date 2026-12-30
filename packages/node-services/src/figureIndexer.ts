import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface IndexedTikzFigure {
  index: number;
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
  tikzCode: string;
  caption?: string;
  label?: string;
  displayTitle: string;
}

export interface WorkspaceDiagramEntry {
  filePath: string;
  kind: 'tikz_file' | 'tex_figure';
  figureIndex?: number;
  displayTitle: string;
  startLine?: number;
  endLine?: number;
}

const BEGIN_TAG = '\\begin{tikzpicture}';
const END_TAG = '\\end{tikzpicture}';

function isCommentedOnLine(source: string, idx: number): boolean {
  const lineStart = source.lastIndexOf('\n', idx - 1) + 1;
  for (let i = lineStart; i < idx; i++) {
    if (source[i] === '\\') {
      i++;
      continue;
    }
    if (source[i] === '%') return true;
  }
  return false;
}

function countLineNumber(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source[i] === '\n') line++;
  }
  return line;
}

/**
 * Finds all non-commented `\begin{tikzpicture}...\end{tikzpicture}` blocks in a `.tex` document.
 */
export function indexTikzFiguresInTex(texContent: string): IndexedTikzFigure[] {
  const figures: IndexedTikzFigure[] = [];
  let searchPos = 0;
  let figIdx = 0;

  while (searchPos < texContent.length) {
    const startIdx = texContent.indexOf(BEGIN_TAG, searchPos);
    if (startIdx === -1) break;

    if (isCommentedOnLine(texContent, startIdx)) {
      searchPos = startIdx + BEGIN_TAG.length;
      continue;
    }

    // Find matching non-commented \end{tikzpicture}
    let endSearch = startIdx + BEGIN_TAG.length;
    let matchedEnd = -1;
    while (endSearch < texContent.length) {
      const candidateEnd = texContent.indexOf(END_TAG, endSearch);
      if (candidateEnd === -1) break;
      if (!isCommentedOnLine(texContent, candidateEnd)) {
        matchedEnd = candidateEnd + END_TAG.length;
        break;
      }
      endSearch = candidateEnd + END_TAG.length;
    }

    if (matchedEnd === -1) break;

    const startLine = countLineNumber(texContent, startIdx);
    const endLine = countLineNumber(texContent, matchedEnd);
    const tikzCode = texContent.slice(startIdx, matchedEnd);

    // Inspect nearby surrounding figure block (±600 chars) for \caption{...} and \label{...}
    const afterWindow = texContent.slice(
      matchedEnd,
      Math.min(texContent.length, matchedEnd + 600)
    );
    const beforeWindow = texContent.slice(
      Math.max(0, startIdx - 400),
      startIdx
    );
    const endFigIdx = afterWindow.indexOf('\\end{figure}');
    const scopedAfter =
      endFigIdx !== -1 ? afterWindow.slice(0, endFigIdx) : afterWindow.slice(0, 250);
    const beginFigIdx = beforeWindow.lastIndexOf('\\begin{figure}');
    const scopedBefore =
      beginFigIdx !== -1 ? beforeWindow.slice(beginFigIdx) : '';
    const metaScope = `${scopedBefore}\n${scopedAfter}`;

    const capMatch = /\\caption(?:\[[^\]]*\])?\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/.exec(
      metaScope
    );
    const lblMatch = /\\label\{([^{}]+)\}/.exec(metaScope);

    const caption = capMatch?.[1]?.trim();
    const label = lblMatch?.[1]?.trim();
    const titleDetail = caption
      ? caption.slice(0, 52)
      : label
        ? label
        : `Lines ${startLine}–${endLine}`;

    figures.push({
      index: figIdx,
      startOffset: startIdx,
      endOffset: matchedEnd,
      startLine,
      endLine,
      tikzCode,
      caption,
      label,
      displayTitle: `Figure ${figIdx + 1}: ${titleDetail}`,
    });

    figIdx++;
    searchPos = matchedEnd;
  }

  return figures;
}

/**
 * Replaces the N-th `\begin{tikzpicture}...\end{tikzpicture}` span in a `.tex` file
 * while preserving the block's leading indentation and surrounding prose.
 */
export function replaceTikzFigureInTex(
  texContent: string,
  figureIndex: number,
  newTikzCode: string
): string {
  const figures = indexTikzFiguresInTex(texContent);
  const target = figures[figureIndex];
  if (!target) {
    throw new Error(
      `Figure index ${figureIndex} out of bounds (found ${figures.length} tikzpicture blocks).`
    );
  }

  // Detect leading spaces on the \begin{tikzpicture} line
  const lineStart = texContent.lastIndexOf('\n', target.startOffset - 1) + 1;
  const indentMatch = /^[ \t]*/.exec(
    texContent.slice(lineStart, target.startOffset)
  );
  const baseIndent = indentMatch ? indentMatch[0] : '';

  const eol = texContent.includes('\r\n') ? '\r\n' : '\n';
  const normalizedLines = newTikzCode.trim().split(/\r?\n/);
  const indented = normalizedLines
    .map((line, idx) =>
      idx === 0 || line.length === 0 ? line : `${baseIndent}${line}`
    )
    .join(eol);

  return (
    texContent.slice(0, target.startOffset) +
    indented +
    texContent.slice(target.endOffset)
  );
}

/**
 * Inserts a new `\begin{figure}...\end{figure}` containing `newTikzCode` before `\end{document}`
 * (or appends at EOF if no `\end{document}` is present).
 */
export function insertNewTikzFigureInTex(
  texContent: string,
  newTikzCode: string,
  caption = 'Block Diagram',
  label?: string
): { updatedTex: string; figureIndex: number } {
  const eol = texContent.includes('\r\n') ? '\r\n' : '\n';
  const indentedTikz = newTikzCode
    .trim()
    .split(/\r?\n/)
    .map((l) => (l ? `  ${l}` : ''))
    .join(eol);

  const figLines = [
    '\\begin{figure}[htbp]',
    '  \\centering',
    indentedTikz,
    `  \\caption{${caption}}`,
  ];
  if (label) {
    figLines.push(`  \\label{${label}}`);
  }
  figLines.push('\\end{figure}');
  const block = figLines.join(eol);

  const endDocIdx = texContent.lastIndexOf('\\end{document}');
  let updatedTex: string;
  if (endDocIdx !== -1) {
    updatedTex =
      texContent.slice(0, endDocIdx).trimEnd() +
      eol +
      eol +
      block +
      eol +
      eol +
      texContent.slice(endDocIdx);
  } else {
    updatedTex = texContent.trimEnd() + eol + eol + block + eol;
  }

  const all = indexTikzFiguresInTex(updatedTex);
  return {
    updatedTex,
    figureIndex: Math.max(0, all.length - 1),
  };
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  '.tex-preview-tmp',
]);

export async function discoverWorkspaceDiagrams(
  targetPath: string
): Promise<WorkspaceDiagramEntry[]> {
  const entries: WorkspaceDiagramEntry[] = [];
  const stat = await fs.stat(targetPath);

  const inspectFile = async (filePath: string) => {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.tikz') {
      entries.push({
        filePath,
        kind: 'tikz_file',
        displayTitle: path.basename(filePath),
      });
    } else if (ext === '.tex') {
      const content = await fs.readFile(filePath, 'utf8');
      const figs = indexTikzFiguresInTex(content);
      for (const fig of figs) {
        entries.push({
          filePath,
          kind: 'tex_figure',
          figureIndex: fig.index,
          displayTitle: `${path.basename(filePath)} — ${fig.displayTitle}`,
          startLine: fig.startLine,
          endLine: fig.endLine,
        });
      }
    }
  };

  if (stat.isFile()) {
    await inspectFile(targetPath);
    return entries;
  }

  const walk = async (dir: string, depth: number) => {
    if (depth > 4) return;
    const dirents = await fs.readdir(dir, { withFileTypes: true });
    for (const d of dirents) {
      if (d.name.startsWith('.') || IGNORED_DIRS.has(d.name)) continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        await walk(full, depth + 1);
      } else if (d.isFile()) {
        await inspectFile(full);
      }
    }
  };

  await walk(targetPath, 0);
  return entries;
}
