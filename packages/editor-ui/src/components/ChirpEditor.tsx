import React from 'react';
import {
  type ChirpWaveform,
  type DiagramNode,
  chirpSlopeHzPerS,
  mergeChirpLayers,
  rampForSlope,
} from '@tikz-studio/tikz-core';
import type { RfPartUi } from '../bridge/hostBridge.js';
import { useEditorStore } from '../store/editorStore.js';
import { NumField } from './NumField.js';

const US = 1e-6;
const GHZ = 1e9;
/** 1 MHz/us in Hz/s. */
const MHZ_PER_US = 1e12;

const positive = (v: number) => v > 0;

/** Chirp of a source as the solver sees it: part settings with the node's overrides on top. */
export function effectiveChirp(
  node: DiagramNode,
  parts: RfPartUi[]
): Partial<ChirpWaveform> | null {
  const part = parts.find((p) => p.id === node.sim?.partId);
  return mergeChirpLayers(part?.model.params, node.sim?.params);
}

/** Ramp time of a source, following `syncTo` one step; undefined if it does not chirp. */
export function chirpRampS(
  node: DiagramNode,
  sources: DiagramNode[],
  parts: RfPartUi[]
): number | undefined {
  const own = effectiveChirp(node, parts);
  const leader = own?.syncTo ? sources.find((s) => s.id === own.syncTo) : undefined;
  return (leader && effectiveChirp(leader, parts)?.rampS) ?? own?.rampS;
}

function formatHz(hz: number): string {
  return hz >= 1e9 ? `${+(hz / 1e9).toPrecision(5)} GHz` : `${+(hz / 1e6).toPrecision(5)} MHz`;
}

interface ChirpEditorProps {
  node: DiagramNode;
  /** Every other source in the diagram. */
  otherSources: DiagramNode[];
}

export const ChirpEditor: React.FC<ChirpEditorProps> = ({ node, otherSources }) => {
  const { simPartsLibrary, updateNodeSim } = useEditorStore();
  const part = simPartsLibrary.find((p) => p.id === node.sim?.partId);
  const partChirp = mergeChirpLayers(part?.model.params);
  const chirp = effectiveChirp(node, simPartsLibrary);
  const params = (node.sim?.params ?? {}) as Record<string, unknown>;
  const hasOverride = params.chirp !== undefined;

  const setParams = (patch: (prev: Record<string, unknown>) => Record<string, unknown>) =>
    updateNodeSim(node.id, (prev) => ({
      ...prev,
      domain: prev?.domain ?? 'rf',
      params: patch(prev?.params ?? {}),
    }));

  const patchChirp = (patch: Partial<ChirpWaveform>) =>
    setParams((prev) => {
      const next: Record<string, unknown> = {
        ...((prev.chirp as Record<string, unknown> | null | undefined) ?? {}),
        ...patch,
      };
      for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
      return { ...prev, chirp: next };
    });

  const clearOverride = () =>
    setParams((prev) => {
      const next = { ...prev };
      delete next.chirp;
      return next;
    });

  const setMode = (mode: string) => {
    if (mode === 'fixed') {
      if (partChirp) setParams((prev) => ({ ...prev, chirp: null }));
      else clearOverride();
    } else if (partChirp) {
      clearOverride();
    } else {
      const f0 = Number(params.freqHz ?? part?.model.params?.freqHz ?? 1e9);
      patchChirp({ startHz: f0 * 0.95, stopHz: f0 * 1.05, rampS: 1e-3 });
    }
  };

  const leader = chirp?.syncTo ? otherSources.find((s) => s.id === chirp.syncTo) : undefined;
  const leaderChirp = leader ? effectiveChirp(leader, simPartsLibrary) : null;
  const synced = Boolean(chirp?.syncTo);
  const timed: Partial<ChirpWaveform> = {
    ...chirp,
    ...(leaderChirp ? { rampS: leaderChirp.rampS, idleS: leaderChirp.idleS, shape: leaderChirp.shape } : {}),
  };
  const slope = chirp ? chirpSlopeHzPerS(timed) : undefined;
  const range = part?.frequencyRangeHz;
  const outOfRange =
    range &&
    chirp?.startHz !== undefined &&
    chirp.stopHz !== undefined &&
    (Math.min(chirp.startHz, chirp.stopHz) < range[0] ||
      Math.max(chirp.startHz, chirp.stopHz) > range[1]);

  return (
    <div>
      <div className="row-2col">
        <div>
          <label className="field-label">Waveform</label>
          <select
            className="select-input"
            aria-label="Waveform"
            value={chirp ? 'chirp' : 'fixed'}
            onChange={(e) => setMode(e.target.value)}
          >
            <option value="fixed">Fixed tone</option>
            <option value="chirp">Chirp</option>
          </select>
        </div>
        {chirp && (
          <div>
            <label className="field-label">Shape</label>
            <select
              className="select-input"
              aria-label="Shape"
              disabled={synced}
              value={timed.shape ?? 'sawtooth'}
              onChange={(e) => patchChirp({ shape: e.target.value as ChirpWaveform['shape'] })}
            >
              <option value="sawtooth">Sawtooth</option>
              <option value="triangle">Triangle</option>
            </select>
          </div>
        )}
      </div>

      {chirp && (
        <>
          <div className="row-2col">
            <NumField
              label="Start (GHz)"
              value={chirp.startHz}
              scale={GHZ}
              isValid={positive}
              onCommit={(v) => patchChirp({ startHz: v })}
            />
            <NumField
              label="Stop (GHz)"
              title="Below Start for a down-chirp"
              value={chirp.stopHz}
              scale={GHZ}
              isValid={positive}
              onCommit={(v) => patchChirp({ stopHz: v })}
            />
            <NumField
              label="Ramp time (µs)"
              title="Chirp speed: a shorter ramp is a faster chirp"
              value={timed.rampS}
              scale={US}
              disabled={synced}
              isValid={positive}
              onCommit={(v) => patchChirp({ rampS: v })}
            />
            <NumField
              label="Slope (MHz/µs)"
              title="Changes the ramp time; start and stop stay put"
              value={slope === undefined ? undefined : Math.abs(slope)}
              scale={MHZ_PER_US}
              disabled={synced || chirp.startHz === chirp.stopHz}
              isValid={positive}
              onCommit={(v) => {
                const rampS = v === undefined ? undefined : rampForSlope(chirp, v);
                if (rampS !== undefined) patchChirp({ rampS });
              }}
            />
            <NumField
              label="Idle (µs)"
              title="Gap between ramps, parked at the start frequency"
              value={timed.idleS ?? 0}
              scale={US}
              disabled={synced}
              isValid={(v) => v >= 0}
              onCommit={(v) => patchChirp({ idleS: v })}
            />
            <NumField
              label={synced ? 'Offset (µs)' : 'Start delay (µs)'}
              title={synced ? 'Delay relative to the source it follows' : undefined}
              value={chirp.startDelayS ?? 0}
              scale={US}
              onCommit={(v) => patchChirp({ startDelayS: v })}
            />
          </div>

          {otherSources.length > 0 && (
            <>
              <label className="field-label">Timing</label>
              <select
                className="select-input"
                aria-label="Timing"
                value={chirp.syncTo ?? ''}
                onChange={(e) => patchChirp({ syncTo: e.target.value || undefined })}
              >
                <option value="">Own timing</option>
                {otherSources
                  .filter((s) => effectiveChirp(s, simPartsLibrary))
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      Follow {s.id}
                    </option>
                  ))}
              </select>
            </>
          )}

          {chirp.startHz !== undefined && chirp.stopHz !== undefined && (
            <div className="hint-text" style={{ marginTop: 6 }}>
              {formatHz(Math.abs(chirp.stopHz - chirp.startHz))}{' '}
              {chirp.stopHz < chirp.startHz ? 'down-chirp' : 'up-chirp'}
              {outOfRange && range && (
                <strong>
                  {' '}
                  — outside this part&apos;s {formatHz(range[0])} to {formatHz(range[1])} range
                </strong>
              )}
            </div>
          )}
        </>
      )}

      {hasOverride && partChirp && (
        <button className="mini-pill" style={{ marginTop: 6 }} onClick={clearOverride}>
          Reset to part&apos;s chirp
        </button>
      )}
    </div>
  );
};
