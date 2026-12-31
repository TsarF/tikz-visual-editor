import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import type {
  DiagramDocument,
  RfSweepConfig,
  SimValidationResult,
} from '@tikz-studio/tikz-core';

export type SimWorkerState = 'stopped' | 'starting' | 'ready' | 'error';

export interface SimWorkerStatusInfo {
  state: SimWorkerState;
  pythonPath?: string;
  pythonVersion?: string;
  numpyVersion?: string;
  skrfVersion?: string;
  domains?: string[];
  error?: string;
}

export interface RfPartDefinition {
  id: string;
  name: string;
  manufacturer?: string;
  partNumber?: string;
  category: string;
  description?: string;
  datasheetUrl?: string;
  frequencyRangeHz?: [number, number];
  ports: string[];
  model: {
    kind: string;
    params?: Record<string, unknown>;
  };
  sParams?: {
    touchstonePath?: string;
    portOrder?: string[];
    z0Ohm?: number;
  };
  provenance?: {
    source?: string;
    verified?: boolean;
    notes?: string;
  };
  _path?: string;
}

export interface SimTone {
  freqHz: number;
  powerDbm: number;
  phaseDeg: number;
  category: string;
  provenance: string;
  lineage: Array<{ sourceId: string; mult: number; delayS: number }>;
  /** Residual sweep rate at the snapshot; 0 for a steady tone. */
  slopeHzPerS?: number;
  snrDb: number;
  counts?: number;
}

export interface SimAdcFftResult {
  fftSize: number;
  sampleRateHz: number;
  bits: number;
  enob: number;
  fullScaleCounts: number;
  fullScaleDbm: number;
  window: string;
  binWidthHz: number;
  clipped: boolean;
  peakCounts: number;
  peakFreqHz: number;
  noiseFloorCounts: number;
  freqsHz: number[];
  counts: number[];
}

export interface SimProbeResult {
  key: string;
  label: string;
  edgeId?: string;
  nodeId?: string;
  refFreqHz: number;
  noiseFloorDbmHz: number;
  noiseFloorDbm: number;
  vswr: number;
  tones: SimTone[];
  adcFft?: SimAdcFftResult;
  phaseNoise: {
    offsetsHz: number[];
    dbcHz: number[];
    jitter: { rmsRad: number; rmsDeg: number; rmsSeconds: number };
  };
}

export interface SimCascadeRow {
  nodeId: string;
  model: string;
  gainDb: number;
  nfDb: number;
  pInDbm?: number;
  pOutDbm: number;
  oip3Dbm?: number;
  compressionDb?: number;
  /** Source or receive antenna this path starts from; cumulative values restart there. */
  origin?: string;
  cumGainDb: number;
  cumNfDb: number;
  vswr: number;
  warnings: string[];
}

export interface SimRunResult {
  ok: boolean;
  domain: string;
  error?: string;
  validation: SimValidationResult;
  probes?: Record<string, SimProbeResult>;
  cascade?: SimCascadeRow[];
  stageBadges?: Record<string, { metric: string; warnings: string[] }>;
  stageMetrics?: Record<string, Record<string, unknown>>;
  wirelessLinks?: Array<Record<string, unknown>>;
  chirp?: {
    snapshotS: number;
    sources: Array<{
      nodeId: string;
      startHz: number;
      stopHz: number;
      rampS: number;
      freqHz: number;
      slopeHzPerS: number;
      syncTo?: string | null;
    }>;
  } | null;
  sParams?: {
    freqsHz: number[];
    srcPort: string;
    dstPort: string;
    s11Db: number[];
    s21Db: number[];
    s12Db: number[];
    s22Db: number[];
    vswrIn: number[];
    vswrOut: number[];
    s21PhaseDeg: number[];
  } | null;
  sweep?: {
    mode: string;
    targetNodeId?: string;
    probeKey?: string;
    xLabel: string;
    x: number[];
    series: Record<string, number[]>;
  } | null;
  warnings?: Array<Record<string, unknown>>;
  summary?: {
    nodeCount: number;
    edgeCount: number;
    probeCount: number;
    cascadedGainDb: number;
    cascadedNfDb: number;
    /** The path the two figures above describe. */
    cascadeFrom?: string | null;
    cascadeTo?: string | null;
    wirelessLinkCount: number;
  };
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

function findMonorepoRoot(startDir?: string): string {
  const candidates: string[] = [];
  if (startDir) candidates.push(path.resolve(startDir));
  if (typeof __dirname === 'string') {
    candidates.push(path.resolve(__dirname));
  } else {
    try {
      candidates.push(path.dirname(fileURLToPath(import.meta.url)));
    } catch {
      // ignore
    }
  }
  candidates.push(process.cwd());

  for (const base of candidates) {
    let cur = base;
    for (let depth = 0; depth < 7; depth++) {
      if (
        fs.existsSync(path.join(cur, 'packages', 'sim-python')) &&
        fs.existsSync(path.join(cur, 'parts-library'))
      ) {
        return cur;
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return process.cwd();
}

export function resolveSimPythonBinary(repoRoot?: string): string {
  const root = findMonorepoRoot(repoRoot);
  const isWin = process.platform === 'win32';
  const venvPy = isWin
    ? path.join(root, 'packages', 'sim-python', '.venv', 'Scripts', 'python.exe')
    : path.join(root, 'packages', 'sim-python', '.venv', 'bin', 'python');
  if (fs.existsSync(venvPy)) {
    return venvPy;
  }
  if (process.env.TIKZ_SIM_PYTHON && process.env.TIKZ_SIM_PYTHON.trim()) {
    return process.env.TIKZ_SIM_PYTHON.trim();
  }
  return isWin ? 'python' : 'python3';
}

export interface SimWorkerOptions {
  repoRoot?: string;
  pythonPath?: string;
  requestTimeoutMs?: number;
  onStatusChange?: (status: SimWorkerStatusInfo) => void;
}

export class SimWorkerClient {
  private readonly repoRoot: string;
  private readonly pythonPath: string;
  private readonly timeoutMs: number;
  private readonly onStatusChange?: (status: SimWorkerStatusInfo) => void;

  private proc: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private readyPromise: Promise<void> | null = null;
  private disposed = false;
  private stderrTail: string[] = [];

  public status: SimWorkerStatusInfo = { state: 'stopped' };

  constructor(options: SimWorkerOptions = {}) {
    this.repoRoot = findMonorepoRoot(options.repoRoot);
    this.pythonPath = options.pythonPath ?? resolveSimPythonBinary(this.repoRoot);
    this.timeoutMs = options.requestTimeoutMs ?? 30_000;
    this.onStatusChange = options.onStatusChange;
  }

  private setStatus(next: SimWorkerStatusInfo): void {
    this.status = next;
    this.onStatusChange?.(next);
  }

  private ensureStarted(): Promise<void> {
    if (this.disposed) {
      return Promise.reject(new Error('SimWorkerClient has been disposed.'));
    }
    if (this.proc && this.readyPromise) {
      return this.readyPromise;
    }

    this.stderrTail = [];
    this.setStatus({ state: 'starting', pythonPath: this.pythonPath });

    const simSrcDir = path.join(this.repoRoot, 'packages', 'sim-python', 'src');
    const env = {
      ...process.env,
      PYTHONUNBUFFERED: '1',
      PYTHONPATH: process.env.PYTHONPATH
        ? `${simSrcDir}${path.delimiter}${process.env.PYTHONPATH}`
        : simSrcDir,
    };

    const proc = spawn(this.pythonPath, ['-m', 'tikz_sim.worker'], {
      cwd: this.repoRoot,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc = proc;

    this.readyPromise = new Promise<void>((resolveReady, rejectReady) => {
      let readySettled = false;
      const readyTimer = setTimeout(() => {
        if (!readySettled) {
          readySettled = true;
          const err = new Error(
            `Python sim worker timed out during startup. ${this.stderrTail.join(' ')}`
          );
          this.setStatus({
            state: 'error',
            pythonPath: this.pythonPath,
            error: err.message,
          });
          rejectReady(err);
        }
      }, 25_000);

      proc.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8').trim();
        if (text) {
          this.stderrTail.push(text);
          if (this.stderrTail.length > 20) this.stderrTail.shift();
        }
      });

      this.rl = readline.createInterface({ input: proc.stdout });
      this.rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          return;
        }

        if (msg.event === 'ready') {
          if (!readySettled) {
            readySettled = true;
            clearTimeout(readyTimer);
            this.setStatus({
              state: 'ready',
              pythonPath: this.pythonPath,
              domains: Array.isArray(msg.domains)
                ? (msg.domains as string[])
                : ['rf'],
            });
            resolveReady();
          }
          return;
        }

        const id = typeof msg.id === 'number' ? msg.id : -1;
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        clearTimeout(entry.timer);

        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new Error(String(msg.error ?? 'Simulation worker error')));
        }
      });

      proc.on('error', (err) => {
        clearTimeout(readyTimer);
        this.cleanupProcess(err);
        if (!readySettled) {
          readySettled = true;
          rejectReady(err);
        }
      });

      proc.on('exit', (code, signal) => {
        clearTimeout(readyTimer);
        const detail = this.stderrTail.slice(-5).join('\n');
        const err = new Error(
          `Python sim worker exited (code=${code}, signal=${signal}).${detail ? `\n${detail}` : ''}`
        );
        this.cleanupProcess(this.disposed ? undefined : err);
        if (!readySettled) {
          readySettled = true;
          rejectReady(err);
        }
      });
    });

    return this.readyPromise;
  }

  private cleanupProcess(err?: Error): void {
    this.rl?.close();
    this.rl = null;
    this.proc = null;
    this.readyPromise = null;

    if (err && !this.disposed) {
      this.setStatus({
        state: 'error',
        pythonPath: this.pythonPath,
        error: err.message,
      });
    } else {
      this.setStatus({ state: 'stopped', pythonPath: this.pythonPath });
    }

    const rejectErr = err ?? new Error('Python sim worker stopped.');
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(rejectErr);
      this.pending.delete(id);
    }
  }

  public async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<T> {
    await this.ensureStarted();
    const proc = this.proc;
    if (!proc || !proc.stdin.writable) {
      throw new Error('Python sim worker stdin is not writable.');
    }

    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Sim worker RPC '${method}' timed out after ${this.timeoutMs}ms.`));
      }, this.timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      proc.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }

  public async ping(): Promise<SimWorkerStatusInfo> {
    const res = await this.call<{
      ok: boolean;
      python: string;
      numpy: string;
      skrf: string;
      domains: string[];
    }>('ping');
    const info: SimWorkerStatusInfo = {
      state: 'ready',
      pythonPath: this.pythonPath,
      pythonVersion: res.python,
      numpyVersion: res.numpy,
      skrfVersion: res.skrf,
      domains: res.domains,
    };
    this.setStatus(info);
    return info;
  }

  public async capabilities(): Promise<Record<string, unknown>> {
    return this.call('capabilities');
  }

  public async listParts(options?: {
    category?: string;
    query?: string;
    refresh?: boolean;
  }): Promise<{ partsDir: string; parts: RfPartDefinition[] }> {
    return this.call('list_parts', {
      category: options?.category,
      query: options?.query,
      refresh: options?.refresh ?? false,
    });
  }

  public async validatePart(args: {
    partPath?: string;
    partJson?: Record<string, unknown> | string;
  }): Promise<{
    valid: boolean;
    id?: string;
    errors: string[];
    warnings: string[];
  }> {
    return this.call('validate_part', args);
  }

  public async validate(
    diagram: DiagramDocument,
    diagramDir?: string
  ): Promise<SimValidationResult> {
    return this.call('validate', {
      diagram,
      diagramDir,
      repoRoot: this.repoRoot,
    });
  }

  public async run(
    diagram: DiagramDocument,
    options?: {
      diagramDir?: string;
      sweepOverride?: RfSweepConfig;
      probeFilter?: string[];
    }
  ): Promise<SimRunResult> {
    return this.call('run', {
      diagram,
      diagramDir: options?.diagramDir,
      sweepOverride: options?.sweepOverride,
      probeFilter: options?.probeFilter,
      repoRoot: this.repoRoot,
    });
  }

  public dispose(): void {
    this.disposed = true;
    const p = this.proc;
    this.cleanupProcess();
    if (p) {
      try {
        p.kill();
      } catch {
        // ignore
      }
    }
  }
}

let sharedWorker: SimWorkerClient | null = null;

export function getSharedSimWorker(options?: SimWorkerOptions): SimWorkerClient {
  if (!sharedWorker) {
    sharedWorker = new SimWorkerClient(options);
  }
  return sharedWorker;
}

export function disposeSharedSimWorker(): void {
  if (sharedWorker) {
    sharedWorker.dispose();
    sharedWorker = null;
  }
}
