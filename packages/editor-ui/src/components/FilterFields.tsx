import React, { useState } from 'react';
import {
  type DiagramNode,
  type FilterTopology,
  filterRolloffLabel,
  getEffectiveFilter,
  octaveAttenuationDb,
  threeDbFreqHz,
} from '@tikz-studio/tikz-core';
import { useEditorStore } from '../store/editorStore.js';
import { NumField } from './NumField.js';

const UNITS = { GHz: 1e9, MHz: 1e6, kHz: 1e3 } as const;
type Unit = keyof typeof UNITS;

const TOPOLOGIES: Array<[FilterTopology, string]> = [
  ['butterworth', 'Butterworth (flat passband)'],
  ['chebyshev1', 'Chebyshev I (steeper, passband ripple)'],
  ['chebyshev2', 'Chebyshev II (flat, limited stopband)'],
  ['elliptic', 'Elliptic (steepest, ripple in both)'],
  ['bessel', 'Bessel (gentle, constant delay)'],
];

const FILTER_KEYS = [
  'filterType',
  'topology',
  'order',
  'cutoffHz',
  'fLowHz',
  'fHighHz',
  'rippleDb',
  'stopbandDb',
  'insertionLossDb',
  'returnLossDb',
];

function unitFor(hz: number): Unit {
  return hz >= 1e9 ? 'GHz' : hz >= 1e6 ? 'MHz' : 'kHz';
}

function formatHz(hz: number): string {
  const unit = unitFor(hz);
  return `${+(hz / UNITS[unit]).toPrecision(4)} ${unit}`;
}

/** Cutoff, loss and rolloff of a filter. Mount with a key that changes with the node and part. */
export const FilterFields: React.FC<{ node: DiagramNode }> = ({ node }) => {
  const { simPartsLibrary, updateNodeSim } = useEditorStore();
  const part = simPartsLibrary.find((p) => p.id === node.sim?.partId);
  const f = getEffectiveFilter(node.kind, part?.model.params, node.sim?.params);
  const isBand = f.filterType === 'bandpass' || f.filterType === 'bandstop';

  // Chosen once: following the value would change the unit while a number is being typed.
  const [unit, setUnit] = useState<Unit>(() => unitFor(isBand ? f.fLowHz : f.cutoffHz));

  const measuredPath = node.sim?.touchstonePath || part?.sParams?.touchstonePath;
  const usesMeasured = Boolean(measuredPath) && node.sim?.useTouchstone !== false;

  const patch = (values: Record<string, unknown>) =>
    updateNodeSim(node.id, (prev) => ({
      ...prev,
      domain: prev?.domain ?? 'rf',
      params: { ...(prev?.params ?? {}), ...values },
    }));

  const setType = (filterType: string) => {
    const toBand = filterType.startsWith('band');
    if (toBand && !isBand) {
      patch({ filterType, fLowHz: f.cutoffHz * 0.9, fHighHz: f.cutoffHz * 1.1 });
    } else if (!toBand && isBand) {
      patch({ filterType, cutoffHz: filterType === 'highpass' ? f.fLowHz : f.fHighHz });
    } else {
      patch({ filterType });
    }
  };

  const overridden = FILTER_KEYS.some((k) => node.sim?.params?.[k] !== undefined);
  const reset = () =>
    updateNodeSim(node.id, (prev) => ({
      ...prev,
      domain: prev?.domain ?? 'rf',
      params: Object.fromEntries(
        Object.entries(prev?.params ?? {}).filter(([k]) => !FILTER_KEYS.includes(k))
      ),
    }));

  const hasRipple = f.topology === 'chebyshev1' || f.topology === 'elliptic';
  const hasStopband = f.topology === 'chebyshev2' || f.topology === 'elliptic';
  const edgeTitle = hasRipple
    ? 'Edge of the ripple band; the -3 dB point is slightly further out'
    : 'The -3 dB point';
  const f3 = threeDbFreqHz(f);
  const octave = octaveAttenuationDb(f);

  return (
    <div>
      {measuredPath && (
        <>
          <label className="field-label">Response from</label>
          <select
            className="select-input"
            aria-label="Response from"
            value={usesMeasured ? 'measured' : 'model'}
            onChange={(e) => {
              const useTouchstone = e.target.value === 'measured' ? undefined : false;
              updateNodeSim(node.id, (prev) => ({
                ...prev,
                domain: prev?.domain ?? 'rf',
                useTouchstone,
              }));
            }}
          >
            <option value="measured">S-parameter file</option>
            <option value="model">Adjustable model</option>
          </select>
        </>
      )}

      {usesMeasured ? (
        <div className="hint-text" style={{ marginTop: 6 }}>
          Cutoff, loss and rolloff come from <code>{measuredPath?.split(/[\\/]/).pop()}</code>. Switch
          to the adjustable model to edit them.
        </div>
      ) : (
        <>
          <div className="row-2col">
            <div>
              <label className="field-label">Type</label>
              <select
                className="select-input"
                aria-label="Filter type"
                value={f.filterType}
                onChange={(e) => setType(e.target.value)}
              >
                <option value="lowpass">Low-pass</option>
                <option value="highpass">High-pass</option>
                <option value="bandpass">Band-pass</option>
                <option value="bandstop">Band-stop</option>
              </select>
            </div>
            <div>
              <label className="field-label">Frequency unit</label>
              <select
                className="select-input"
                aria-label="Frequency unit"
                value={unit}
                onChange={(e) => setUnit(e.target.value as Unit)}
              >
                {(Object.keys(UNITS) as Unit[]).map((u) => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>

            {isBand ? (
              <>
                <NumField
                  key={`low-${unit}`}
                  label={`Lower cutoff (${unit})`}
                  title={edgeTitle}
                  value={f.fLowHz}
                  scale={UNITS[unit]}
                  isValid={(v) => v > 0 && v < f.fHighHz}
                  onCommit={(v) => patch({ fLowHz: v })}
                />
                <NumField
                  key={`high-${unit}`}
                  label={`Upper cutoff (${unit})`}
                  title={edgeTitle}
                  value={f.fHighHz}
                  scale={UNITS[unit]}
                  isValid={(v) => v > f.fLowHz}
                  onCommit={(v) => patch({ fHighHz: v })}
                />
              </>
            ) : (
              <NumField
                key={`cut-${unit}`}
                label={`Cutoff (${unit})`}
                title={edgeTitle}
                value={f.cutoffHz}
                scale={UNITS[unit]}
                isValid={(v) => v > 0}
                onCommit={(v) => patch({ cutoffHz: v })}
              />
            )}
            <NumField
              label="Insertion loss (dB)"
              title="Loss in the passband, as a positive number"
              value={f.insertionLossDb}
              isValid={(v) => v >= 0}
              onCommit={(v) => patch({ insertionLossDb: v })}
            />
            <NumField
              label="Return loss (dB)"
              title="Passband match, as a positive number"
              value={f.returnLossDb}
              isValid={(v) => v > 0}
              onCommit={(v) => patch({ returnLossDb: v })}
            />
          </div>

          <label className="field-label" title="Set by the filter order: 20 dB/decade per order">
            Rolloff{isBand ? ' (each side)' : ''}
          </label>
          <select
            className="select-input"
            aria-label="Rolloff"
            value={f.order}
            onChange={(e) => patch({ order: Number(e.target.value) })}
          >
            {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {filterRolloffLabel(f.topology, n)}
              </option>
            ))}
          </select>

          <label className="field-label">Response shape</label>
          <select
            className="select-input"
            aria-label="Response shape"
            value={f.topology}
            onChange={(e) => patch({ topology: e.target.value })}
          >
            {TOPOLOGIES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>

          {(hasRipple || hasStopband) && (
            <div className="row-2col">
              {hasRipple && (
                <NumField
                  label="Passband ripple (dB)"
                  value={f.rippleDb}
                  isValid={(v) => v >= 0.01 && v <= 3}
                  onCommit={(v) => patch({ rippleDb: v })}
                />
              )}
              {hasStopband && (
                <NumField
                  label="Stopband depth (dB)"
                  title="Rejection never gets deeper than this"
                  value={f.stopbandDb}
                  isValid={(v) => v >= 10}
                  onCommit={(v) => patch({ stopbandDb: v })}
                />
              )}
            </div>
          )}

          <div className="hint-text" style={{ marginTop: 6 }}>
            {isBand && `${formatHz(f.fHighHz - f.fLowHz)} wide`}
            {!isBand && f3 !== undefined && `-3 dB at ${formatHz(f3)}`}
            {!isBand &&
              octave !== undefined &&
              `; ${octave.toFixed(octave < 10 ? 1 : 0)} dB down at ${formatHz(
                f.filterType === 'highpass' ? f.cutoffHz / 2 : f.cutoffHz * 2
              )}`}
          </div>

          {overridden && part && (
            <button className="mini-pill" style={{ marginTop: 6 }} onClick={reset}>
              Reset to part&apos;s values
            </button>
          )}
        </>
      )}
    </div>
  );
};
