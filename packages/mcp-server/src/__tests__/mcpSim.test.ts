import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(__dirname, '../../../..');
const MCP_BIN = path.join(REPO_ROOT, 'packages', 'mcp-server', 'dist', 'index.js');
const SIM83_PART = path.join(REPO_ROOT, 'parts-library', 'mixers', 'minicircuits-sim-83-plus.json');

describe('MCP CLI simulation workflow end-to-end', () => {
  it('validates part -> assigns ports -> sets block -> validates -> runs sim', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tikz-sim-mcp-'));
    const tikzFile = path.join(tmpDir, 'amp-chain.tikz');
    const bareTikz = `\\begin{tikzpicture}[>=Latex]
  % @diagram-sim: {"schemaVersion":1,"activeDomain":"rf"}
  \\node[rflo] (lo1) at (0, 0) {};
  \\node[rfamp] (pa1) at (2.5, 0) {PA};
  \\node[rfantenna] (ant1) at (5, 0) {};
  \\draw[->, thick] (lo1.east) -- (pa1.west);
  \\draw[->, thick] (pa1.east) -- (ant1.west);
\\end{tikzpicture}\n`;
    await fs.writeFile(tikzFile, bareTikz, 'utf8');

    // 1. Validate part
    const vp = await execFileAsync(process.execPath, [MCP_BIN, 'sim-validate-part', SIM83_PART]);
    expect(JSON.parse(vp.stdout).valid).toBe(true);

    // 2. Unassigned ports must fail sim-validate
    await expect(
      execFileAsync(process.execPath, [MCP_BIN, 'sim-validate', tikzFile])
    ).rejects.toThrow();

    // 3. Assign ports explicitly
    await execFileAsync(process.execPath, [
      MCP_BIN,
      'sim-assign-ports',
      tikzFile,
      JSON.stringify([{ nodeId: 'pa1', portRoles: { west: 'in', east: 'out' } }]),
    ]);

    // 4. Configure source high power to drive PA into compression
    await execFileAsync(process.execPath, [
      MCP_BIN,
      'sim-set-block',
      tikzFile,
      'lo1',
      JSON.stringify({ rfModel: 'source', params: { freqHz: 5e9, powerDbm: 12 } }),
    ]);
    await execFileAsync(process.execPath, [
      MCP_BIN,
      'sim-set-block',
      tikzFile,
      'pa1',
      JSON.stringify({ rfModel: 'amp', partId: 'pa-5ghz-25dbm' }),
    ]);

    // 5. Validate now passes
    const val = await execFileAsync(process.execPath, [MCP_BIN, 'sim-validate', tikzFile]);
    expect(JSON.parse(val.stdout).valid).toBe(true);

    // 6. Run sim & confirm PA compression flag
    const run = await execFileAsync(process.execPath, [MCP_BIN, 'sim-run', tikzFile]);
    const res = JSON.parse(run.stdout);
    expect(res.ok).toBe(true);
    expect(res.stageMetrics.pa1.compressed).toBe(true);
    expect(res.stageBadges.pa1.warnings).toContain('COMP');

    await fs.rm(tmpDir, { recursive: true, force: true });
  }, 45000);
});
