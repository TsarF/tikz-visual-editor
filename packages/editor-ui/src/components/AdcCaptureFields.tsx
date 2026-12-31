import React from 'react';
import {
  ADC_CAPTURE,
  type DiagramNode,
  getEffectiveRfModel,
} from '@tikz-studio/tikz-core';
import { useEditorStore } from '../store/editorStore.js';
import { chirpRampS } from './ChirpEditor.js';
import { NumField } from './NumField.js';

function formatBin(hz: number): string {
  return hz >= 1e3 ? `${+(hz / 1e3).toPrecision(4)} kHz` : `${+hz.toPrecision(4)} Hz`;
}

/** How much the ADC records: number of samples, or the same thing as a duration. */
export const AdcCaptureFields: React.FC<{ node: DiagramNode }> = ({ node }) => {
  const { diagram, simPartsLibrary, updateNodeSim } = useEditorStore();
  const part = simPartsLibrary.find((p) => p.id === node.sim?.partId);
  const params: Record<string, unknown> = { ...part?.model.params, ...node.sim?.params };
  const fsHz = Number(params.sampleRateHz) || 40e6;
  const samples = Number(params.fftSize) || ADC_CAPTURE.defaultSamples;
  const captureS = samples / fsHz;

  const inRange = (n: number) => n >= ADC_CAPTURE.min && n <= ADC_CAPTURE.max;
  const setSamples = (n: number | undefined) =>
    updateNodeSim(node.id, (prev) => {
      const next: Record<string, unknown> = { ...(prev?.params ?? {}) };
      if (n === undefined) delete next.fftSize;
      else next.fftSize = n;
      return { ...prev, domain: prev?.domain ?? 'rf', params: next };
    });

  // Shortest ramp among wired chirp sources: a capture longer than this spans several ramps.
  const wired = new Set(diagram.edges.flatMap((e) => [e.source.nodeId, e.target.nodeId]));
  const sources = diagram.nodes.filter((n) => getEffectiveRfModel(n) === 'source');
  const ramps = sources
    .filter((n) => wired.has(n.id))
    .map((n) => chirpRampS(n, sources, simPartsLibrary))
    .filter((r): r is number => r !== undefined && r > 0);
  const rampS = ramps.length > 0 ? Math.min(...ramps) : undefined;
  const rampSamples = rampS === undefined ? undefined : Math.floor(rampS * fsHz * (1 + 1e-9));

  return (
    <div>
      <div className="row-2col">
        <NumField
          label="Samples"
          title="Samples recorded for the FFT; any whole number. Clear to use the default."
          value={samples}
          clearable
          isValid={(v) => Number.isInteger(v) && inRange(v)}
          onCommit={setSamples}
        />
        <NumField
          label="Capture time (µs)"
          title="Rounded to a whole number of samples. Clear to use the default."
          value={captureS}
          scale={1e-6}
          clearable
          isValid={(v) => inRange(Math.round(v * fsHz))}
          onCommit={(v) => setSamples(v === undefined ? undefined : Math.round(v * fsHz))}
        />
      </div>
      <div className="hint-text" style={{ marginTop: 6 }}>
        {+(fsHz / 1e6).toPrecision(6)} MSPS, {formatBin(fsHz / samples)} per FFT bin
        {rampSamples !== undefined && samples > rampSamples && (
          <strong> — longer than the {+(rampS! * 1e6).toPrecision(6)} µs chirp ramp</strong>
        )}
      </div>
      {rampSamples !== undefined && inRange(rampSamples) && samples !== rampSamples && (
        <button className="mini-pill" style={{ marginTop: 6 }} onClick={() => setSamples(rampSamples)}>
          Capture one full ramp ({rampSamples.toLocaleString('en-US')} samples)
        </button>
      )}
    </div>
  );
};
