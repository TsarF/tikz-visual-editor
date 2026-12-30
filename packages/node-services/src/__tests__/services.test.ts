import { describe, expect, it } from 'vitest';
import {
  createEmptyDiagram,
  emitTikzPicture,
  getNodeDimensionsCm,
} from '@tikz-studio/tikz-core';
import {
  compileStandaloneTikzPreview,
  indexTikzFiguresInTex,
  insertNewTikzFigureInTex,
  replaceTikzFigureInTex,
  scanTexPreamble,
} from '../index.js';

const SAMPLE_TEX = `\\documentclass{article}
\\usepackage{amsmath,tikz}
\\newcommand{\\tf}[2]{\\frac{#1}{#2}}
\\DeclareMathOperator{\\sat}{sat}
\\tikzset{
  mycustom/.style={draw, fill=yellow!20}
}
\\begin{document}
Intro text.
% \\begin{tikzpicture} commented out \\end{tikzpicture}

\\begin{figure}[htbp]
  \\centering
  \\begin{tikzpicture}[>=Latex]
    \\node (a) at (0, 0) {$\\tf{1}{s+1}$};
  \\end{tikzpicture}
  \\caption{First Order Plant}
  \\label{fig:plant}
\\end{figure}

More text.
\\end{document}
`;

describe('node-services figure indexer, preamble scanner & TeX preview', () => {
  it('scans .tex preambles for KaTeX macros and tikzset styles', () => {
    const pre = scanTexPreamble(SAMPLE_TEX);
    expect(pre.katexMacros['\\tf']).toBe('\\frac{#1}{#2}');
    expect(pre.katexMacros['\\sat']).toBe('\\operatorname{sat}');
    expect(pre.tikzStyles['mycustom']).toContain('yellow!20');
  });

  it('indexes non-commented tikzpicture blocks, patches in place, and inserts new figures', () => {
    const figs = indexTikzFiguresInTex(SAMPLE_TEX);
    expect(figs).toHaveLength(1);
    expect(figs[0].caption).toBe('First Order Plant');
    expect(figs[0].label).toBe('fig:plant');

    const patched = replaceTikzFigureInTex(
      SAMPLE_TEX,
      0,
      '\\begin{tikzpicture}[>=Latex]\n  \\node (b) at (1, 0) {$K$};\n\\end{tikzpicture}'
    );
    expect(patched).toContain('\\node (b) at (1, 0) {$K$};');
    expect(patched).toContain('Intro text.');
    expect(patched).toContain('More text.');

    const inserted = insertNewTikzFigureInTex(
      patched,
      '\\begin{tikzpicture}\n  \\node (c) at (0, 0) {$H(s)$};\n\\end{tikzpicture}',
      'Feedback Sensor'
    );
    expect(inserted.figureIndex).toBe(1);
    const updatedFigs = indexTikzFiguresInTex(inserted.updatedTex);
    expect(updatedFigs).toHaveLength(2);
    expect(updatedFigs[1].caption).toBe('Feedback Sensor');
  });

  it(
    'compiles a standalone TikZ figure using local pdflatex + dvisvgm when installed',
    async () => {
      const pre = scanTexPreamble(SAMPLE_TEX);
      const figs = indexTikzFiguresInTex(SAMPLE_TEX);
      const res = await compileStandaloneTikzPreview(figs[0].tikzCode, {
        preamble: pre,
      });
      if (res.ok) {
        expect(res.svg).toContain('<svg');
      } else {
        // Graceful message if pdflatex isn't on PATH
        expect(res.error).toBeTruthy();
      }
    },
    30000
  );

  it(
    'compiles rotated and flipped RF & control icon presets via pdflatex + dvisvgm',
    async () => {
      const diag = createEmptyDiagram('Transformed Presets');
      diag.nodes.push(
        { id: 'amp1', kind: 'rf_amp', position: { x: 0, y: 0 }, label: 'LNA', flipX: true },
        { id: 'vga1', kind: 'vga', position: { x: 2, y: 0 }, label: '', rotationDeg: 90, style: { fill: 'blue!15' } },
        { id: 'lo1', kind: 'lo', position: { x: 4, y: 0 }, label: '', rotationDeg: 90 },
        { id: 'vco1', kind: 'vco', position: { x: 10, y: 0 }, label: '', caption: '4.6GHz' },
        { id: 'pll1', kind: 'pll_vco', position: { x: 12.5, y: 0 }, label: 'PLL/VCO', style: { fill: 'blue!10' } },
        { id: 'ch1', kind: 'chirp', position: { x: 6, y: 0 }, label: '', flipX: true },
        { id: 'lpf1', kind: 'lpf', position: { x: 8, y: 0 }, label: '', rotationDeg: 180, style: { fill: 'blue!10' } },
        { id: 'ant1', kind: 'antenna', position: { x: 0, y: -2.25 }, label: '', flipX: true },
        { id: 'cir1', kind: 'circulator', position: { x: 2, y: -2.25 }, label: '', flipY: true },
        { id: 'cpl1', kind: 'coupler', position: { x: 4, y: -2.25 }, label: '', rotationDeg: 90, style: { fill: 'yellow!10' } },
        { id: 'spl1', kind: 'splitter', position: { x: 6, y: -2.25 }, label: '', rotationDeg: 270 },
        { id: 'fa1', kind: 'fixed_attenuator', position: { x: 10, y: -2.25 }, label: '' },
        { id: 'att1', kind: 'attenuator', position: { x: 8, y: -2.25 }, label: '', flipX: true },
        { id: 'sw1', kind: 'rf_switch', position: { x: 0, y: -4.5 }, label: '', flipX: true },
        { id: 'adc1', kind: 'adc', position: { x: 2, y: -4.5 }, label: 'ADC', rotationDeg: 90, style: { fill: 'yellow!18' } },
        { id: 'dac1', kind: 'dac', position: { x: 4, y: -4.5 }, label: 'DAC', flipX: true, style: { fill: 'green!15' } },
        { id: 'sat1', kind: 'saturation', position: { x: 6, y: -4.5 }, label: '', rotationDeg: 90, style: { fill: 'orange!15' } },
        { id: 'dz1', kind: 'deadzone', position: { x: 8, y: -4.5 }, label: '', flipY: true },
        { id: 'ssw1', kind: 'switch', position: { x: 0, y: -6.5 }, label: '', rotationDeg: 180 },
        { id: 'stp1', kind: 'step', position: { x: 2, y: -6.5 }, label: '', flipX: true },
        { id: 'sin1', kind: 'sine', position: { x: 4, y: -6.5 }, label: '', rotationDeg: 90 }
      );
      const tikz = emitTikzPicture(diag);
      const res = await compileStandaloneTikzPreview(tikz);
      if (res.ok) {
        expect(res.svg).toContain('<svg');
        // Verify ADC fill uses native pentagon signal path (contains diagonal L vertex, not rectangle H/V/Z only)
        const adcFillMatch = /<path d='([^']+)' fill='#ffffd1'\/>/.exec(res.svg!);
        expect(adcFillMatch).not.toBeNull();
        expect(adcFillMatch![1]).toContain('L');
        // Verify icon strokes appear AFTER fill for filled orange saturation box
        const satFillIdx = res.svg!.indexOf("fill='#ffecd9'");
        expect(satFillIdx).toBeGreaterThan(-1);
        const afterSatFill = res.svg!.slice(satFillIdx);
        expect(afterSatFill).toContain("stroke='#acacac'");
      } else {
        expect(res.error).toContain('pdflatex');
      }
    },
    30000
  );

  it(
    'places LO external caption above the circle and compiles font sizes cleanly',
    async () => {
      const diag = createEmptyDiagram('LO Caption & Fonts');
      diag.nodes.push(
        { id: 'lo1', kind: 'lo', position: { x: 0, y: 0 }, label: '', caption: '1-1.5GHz' },
        { id: 'b1', kind: 'block', position: { x: 3, y: 0 }, label: 'Tiny', style: { fontSize: '\\tiny' } },
        { id: 'b2', kind: 'block', position: { x: 6, y: 0 }, label: 'Large', style: { fontSize: '\\large' } }
      );
      const tikz = emitTikzPicture(diag);
      expect(tikz).toContain('font=\\tiny');
      expect(tikz).toContain('font=\\large');
      expect(tikz).not.toContain('font=\\\\');
      const res = await compileStandaloneTikzPreview(tikz);
      if (res.ok) {
        expect(res.svg).toContain('<svg');
        // Separate single-node LO caption check: height must exceed 30pt (circle ~25pt + caption above)
        const loOnly = createEmptyDiagram('LO');
        loOnly.nodes.push({ id: 'lo1', kind: 'lo', position: { x: 0, y: 0 }, label: '', caption: '1-1.5GHz' });
        const loRes = await compileStandaloneTikzPreview(emitTikzPicture(loOnly));
        expect(loRes.ok).toBe(true);
        const hMatch = /height='([0-9.]+)pt'/.exec(loRes.svg!);
        expect(hMatch).not.toBeNull();
        expect(Number(hMatch![1])).toBeGreaterThan(30);
      } else {
        expect(res.error).toContain('pdflatex');
      }
    },
    30000
  );

  it(
    'matches pdflatex triangle dimensions without Overfull hbox for flipped tiny and autoscale gain nodes',
    async () => {
      const k1Diag = createEmptyDiagram('Flipped Tiny Gain');
      k1Diag.nodes.push({
        id: 'K1',
        kind: 'gain',
        position: { x: 0, y: 0 },
        label: '$\\frac{K\\omega_c}{s+\\omega_c}$',
        flipX: true,
        sizeMode: 'manual',
        style: { minWidthCm: 1, minHeightCm: 1, fontSize: '\\tiny' },
      });
      const k1Tikz = emitTikzPicture(k1Diag);
      expect(k1Tikz).not.toContain('text width=');
      const k1Res = await compileStandaloneTikzPreview(k1Tikz);
      if (k1Res.ok) {
        expect(k1Res.log ?? '').not.toContain('Overfull \\hbox');
        const wPt = /width='([0-9.]+)pt'/.exec(k1Res.svg!);
        const hPt = /height='([0-9.]+)pt'/.exec(k1Res.svg!);
        expect(wPt).not.toBeNull();
        expect(hPt).not.toBeNull();
        const dims = getNodeDimensionsCm(k1Diag.nodes[0]);
        // Exact triangle outer ink in SVG (1cm = 28.45274pt, plus ~0.04cm stroke)
        const svgWcm = Number(wPt![1]) / 28.45274;
        const svgHcm = Number(hPt![1]) / 28.45274;
        expect(Math.abs(svgWcm - dims.widthCm)).toBeLessThan(0.15);
        expect(Math.abs(svgHcm - dims.heightCm)).toBeLessThan(0.15);
      } else {
        expect(k1Res.error).toContain('pdflatex');
      }

      const autoDiag = createEmptyDiagram('Autoscale Gain');
      autoDiag.nodes.push({
        id: 'G1',
        kind: 'gain',
        position: { x: 0, y: 0 },
        label: '$\\frac{K\\omega_c}{s+\\omega_c}$',
      });
      const autoRes = await compileStandaloneTikzPreview(emitTikzPicture(autoDiag));
      if (autoRes.ok) {
        expect(autoRes.log ?? '').not.toContain('Overfull \\hbox');
        const wPt = /width='([0-9.]+)pt'/.exec(autoRes.svg!);
        const hPt = /height='([0-9.]+)pt'/.exec(autoRes.svg!);
        expect(wPt).not.toBeNull();
        expect(hPt).not.toBeNull();
        const dims = getNodeDimensionsCm(autoDiag.nodes[0]);
        const svgWcm = Number(wPt![1]) / 28.45274;
        const svgHcm = Number(hPt![1]) / 28.45274;
        expect(Math.abs(svgWcm - dims.widthCm) / dims.widthCm).toBeLessThan(0.1);
        expect(Math.abs(svgHcm - dims.heightCm) / dims.heightCm).toBeLessThan(0.1);
      } else {
        expect(autoRes.error).toContain('pdflatex');
      }
    },
    30000
  );
});
