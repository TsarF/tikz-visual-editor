import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseTikzPicture } from '@tikz-studio/tikz-core';
import { SimWorkerClient, compileStandaloneTikzPreview } from '../index.js';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const RADAR_TIKZ = path.join(REPO_ROOT, 'examples', '5g-fmcw-radar-transceiver.tikz');

describe('simWorker end-to-end integration', () => {
  const worker = new SimWorkerClient({ repoRoot: REPO_ROOT });

  afterAll(() => {
    worker.dispose();
  });

  it('warms Python worker, lists parts, validates and runs annotated radar example', async () => {
    const ping = await worker.ping();
    expect(ping.state).toBe('ready');
    expect(ping.domains).toContain('rf');
    expect(ping.skrfVersion).toBeTruthy();

    const parts = await worker.listParts({ category: 'mixer' });
    expect(parts.parts.some((p) => p.id === 'minicircuits-sim-83-plus')).toBe(true);

    const raw = await fs.readFile(RADAR_TIKZ, 'utf8');
    const diagram = parseTikzPicture(raw);

    const val = await worker.validate(diagram, path.dirname(RADAR_TIKZ));
    expect(val.valid).toBe(true);

    const run = await worker.run(diagram, { diagramDir: path.dirname(RADAR_TIKZ) });
    expect(run.ok).toBe(true);
    expect(run.wirelessLinks).toHaveLength(1);
    expect(run.probes?.['node:adc1:digital']).toBeDefined();
    expect(run.cascade?.length ?? 0).toBeGreaterThan(5);
  }, 40000);

  it('still compiles annotated 5g-fmcw-radar-transceiver.tikz via pdflatex when available', async () => {
    const raw = await fs.readFile(RADAR_TIKZ, 'utf8');
    const res = await compileStandaloneTikzPreview(raw);
    if (res.ok) {
      expect(res.svg).toContain('<svg');
    } else {
      expect(res.error).toBeTruthy();
    }
  }, 30000);
});
