import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { REQUIRED_TIKZ_LIBRARIES } from '@tikz-studio/tikz-core';
import type { ScannedPreamble } from './preamble.js';

const execFileAsync = promisify(execFile);

export interface TexPreviewOptions {
  preamble?: ScannedPreamble;
  timeoutMs?: number;
}

export interface TexPreviewResult {
  ok: boolean;
  svg?: string;
  texSource: string;
  log?: string;
  error?: string;
}

export function buildStandaloneTexWrapper(
  tikzCode: string,
  preamble?: ScannedPreamble
): string {
  const lines: string[] = [
    '\\documentclass[tikz,border=6pt]{standalone}',
    '\\usepackage{amsmath,amssymb}',
    `\\usetikzlibrary{${REQUIRED_TIKZ_LIBRARIES.join(', ')}}`,
  ];

  if (preamble) {
    if (preamble.rawMacroLines.length > 0) {
      lines.push('% Workspace math macros');
      lines.push(...preamble.rawMacroLines);
    }
    if (preamble.rawTikzSetBlocks.length > 0) {
      lines.push('% Workspace tikzset styles');
      lines.push(...preamble.rawTikzSetBlocks);
    }
  }

  lines.push('\\begin{document}');
  lines.push(tikzCode.trim());
  lines.push('\\end{document}');
  lines.push('');

  return lines.join('\n');
}

/**
 * Compiles a TikZ diagram via local `pdflatex` (DVI mode) + `dvisvgm --no-fonts`
 * into a crisp, font-independent vector SVG preview.
 */
export async function compileStandaloneTikzPreview(
  tikzCode: string,
  options: TexPreviewOptions = {}
): Promise<TexPreviewResult> {
  const texSource = buildStandaloneTexWrapper(tikzCode, options.preamble);
  const timeout = options.timeoutMs ?? 20000;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tikz-studio-'));

  try {
    const texPath = path.join(tmpDir, 'preview.tex');
    const dviPath = path.join(tmpDir, 'preview.dvi');
    const pdfPath = path.join(tmpDir, 'preview.pdf');
    const svgPath = path.join(tmpDir, 'preview.svg');

    await fs.writeFile(texPath, texSource, 'utf8');

    // Attempt 1: pdflatex -output-format=dvi -> dvisvgm --no-fonts (fastest, no Ghostscript required)
    let logOutput = '';
    try {
      const { stdout, stderr } = await execFileAsync(
        'pdflatex',
        [
          '-interaction=nonstopmode',
          '-halt-on-error',
          '-output-format=dvi',
          'preview.tex',
        ],
        { cwd: tmpDir, timeout }
      );
      logOutput = `${stdout}\n${stderr}`;
    } catch (err: unknown) {
      const e = err as { code?: string; stdout?: string; stderr?: string; message?: string };
      if (e.code === 'ENOENT') {
        return {
          ok: false,
          texSource,
          error:
            'Local LaTeX compiler (`pdflatex`) was not found on PATH. Install TeX Live or MiKTeX to enable Compiled TeX Preview.',
        };
      }
      return {
        ok: false,
        texSource,
        log: `${e.stdout ?? ''}\n${e.stderr ?? ''}`.trim(),
        error: extractLatexErrorSummary(`${e.stdout ?? ''}\n${e.stderr ?? ''}`),
      };
    }

    // Convert DVI -> SVG via dvisvgm --no-fonts
    try {
      await execFileAsync(
        'dvisvgm',
        ['--no-fonts', '--exact-bbox', '-o', 'preview.svg', dviPath],
        { cwd: tmpDir, timeout }
      );
      const svg = await fs.readFile(svgPath, 'utf8');
      return { ok: true, svg, texSource, log: logOutput };
    } catch {
      // Fallback: PDF mode + dvisvgm --pdf
      await execFileAsync(
        'pdflatex',
        ['-interaction=nonstopmode', '-halt-on-error', 'preview.tex'],
        { cwd: tmpDir, timeout }
      );
      await execFileAsync(
        'dvisvgm',
        ['--pdf', '--no-fonts', '--exact-bbox', '-o', 'preview.svg', pdfPath],
        { cwd: tmpDir, timeout }
      );
      const svg = await fs.readFile(svgPath, 'utf8');
      return { ok: true, svg, texSource, log: logOutput };
    }
  } catch (err: unknown) {
    const e = err as { message?: string; stdout?: string; stderr?: string };
    return {
      ok: false,
      texSource,
      log: `${e.stdout ?? ''}\n${e.stderr ?? ''}`.trim(),
      error: e.message ?? 'Failed to render standalone TikZ preview.',
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function extractLatexErrorSummary(log: string): string {
  const lines = log.split(/\r?\n/);
  const bangIdx = lines.findIndex((l) => l.startsWith('!'));
  if (bangIdx !== -1) {
    return lines.slice(bangIdx, bangIdx + 4).join('\n');
  }
  return 'LaTeX compilation failed. Check TikZ syntax or math expressions.';
}
