import React, { useEffect, useMemo, useState } from 'react';
import { Play, RefreshCw } from 'lucide-react';
import { useEditorStore } from '../store/editorStore.js';
import { AdcFftPlot, CascadeWaterfall, LineSeriesPlot, SpectrumPlot } from './SimPlots.js';

type SimSubTab = 'spectrum' | 'phase_noise' | 'cascade' | 'sparam' | 'sweep' | 'spurs';

function formatFreq(hz: number): string {
  const a = Math.abs(hz);
  if (a >= 1e9) return `${(hz / 1e9).toFixed(3)} GHz`;
  if (a >= 1e6) return `${(hz / 1e6).toFixed(3)} MHz`;
  if (a >= 1e3) return `${(hz / 1e3).toFixed(2)} kHz`;
  return `${hz.toFixed(1)} Hz`;
}

function formatTime(s: number): string {
  return `${+(s * 1e6).toPrecision(4)} µs`;
}

function formatSlope(hzPerS: number): string {
  return Math.abs(hzPerS) < 1 ? 'steady' : `${+(hzPerS / 1e12).toPrecision(3)} MHz/µs`;
}

export const SimDrawer: React.FC = () => {
  const {
    simResult,
    simRunning,
    simError,
    simActiveProbe,
    simPinnedProbes,
    selectedNodeIds,
    setSimActiveProbe,
    requestSimRun,
  } = useEditorStore();

  const [subTab, setSubTab] = useState<SimSubTab>('spectrum');
  const [sortBy, setSortBy] = useState<'freqHz' | 'powerDbm'>('powerDbm');

  // Auto-select ADC digital FFT probe whenever an ADC node is selected
  useEffect(() => {
    if (selectedNodeIds.length !== 1 || !simResult?.probes) return;
    const adcProbeKey = `node:${selectedNodeIds[0]}:digital`;
    if (simResult.probes[adcProbeKey] && simActiveProbe !== adcProbeKey) {
      setSimActiveProbe(adcProbeKey);
    }
  }, [selectedNodeIds, simResult, simActiveProbe, setSimActiveProbe]);

  const probeKeys = useMemo(
    () => (simResult?.probes ? Object.keys(simResult.probes) : []),
    [simResult]
  );

  const activeProbe =
    (simActiveProbe && simResult?.probes?.[simActiveProbe]) ||
    (probeKeys[0] && simResult?.probes?.[probeKeys[0]]) ||
    null;

  const overlayProbes = useMemo(
    () =>
      simPinnedProbes
        .filter((k) => k !== activeProbe?.key)
        .map((k) => simResult?.probes?.[k])
        .filter((p): p is NonNullable<typeof p> => Boolean(p)),
    [simPinnedProbes, activeProbe, simResult]
  );

  const sortedTones = useMemo(() => {
    if (!activeProbe) return [];
    return [...activeProbe.tones].sort((a, b) =>
      sortBy === 'powerDbm' ? b.powerDbm - a.powerDbm : a.freqHz - b.freqHz
    );
  }, [activeProbe, sortBy]);

  return (
    <div className="drawer-body sim-drawer-body">
      <div className="drawer-toolbar">
        <div className="sim-subtab-bar">
          {(
            [
              ['spectrum', 'Spectrum'],
              ['phase_noise', 'Phase Noise'],
              ['cascade', 'Cascade'],
              ['sparam', 'S-Params / VSWR'],
              ['sweep', 'Sweeps'],
              ['spurs', 'Spur Table'],
            ] as Array<[SimSubTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              className={`sim-subtab-btn ${subTab === id ? 'active' : ''}`}
              onClick={() => setSubTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {probeKeys.length > 0 && (
            <select
              className="select-input"
              style={{ width: 170, padding: '2px 6px', fontSize: 11 }}
              value={activeProbe?.key ?? ''}
              onChange={(e) => setSimActiveProbe(e.target.value)}
            >
              {probeKeys.map((k) => (
                <option key={k} value={k}>
                  {simResult?.probes?.[k]?.label ?? k}
                </option>
              ))}
            </select>
          )}
          <button
            className="btn-primary"
            disabled={simRunning}
            onClick={() => requestSimRun()}
          >
            {simRunning ? <RefreshCw size={13} /> : <Play size={13} />}
            {simRunning ? 'Simulating…' : 'Run Sim'}
          </button>
        </div>
      </div>

      {simError && <div className="error-banner">{simError}</div>}

      {!simResult?.ok && !simError && (
        <div className="hint-text" style={{ margin: 'auto', padding: 16 }}>
          Enable <strong>Sim Mode</strong>, assign explicit port roles on multi-port blocks,
          and click <strong>Run Sim</strong>.
        </div>
      )}

      {simResult?.ok && (
        <div className="sim-drawer-content">
          {(simResult.warnings ?? []).length > 0 && (
            <div className="sim-diag-list" style={{ marginBottom: 6 }}>
              {(simResult.warnings ?? []).map((w, i) => (
                <div key={i} className="sim-diag-item warning">
                  <span>{String(w.message ?? w.code ?? '')}</span>
                </div>
              ))}
            </div>
          )}
          {subTab === 'spectrum' && activeProbe && (
            activeProbe.adcFft ? (
              <AdcFftPlot probe={activeProbe} />
            ) : (
              <SpectrumPlot probe={activeProbe} overlayProbes={overlayProbes} />
            )
          )}

          {subTab === 'phase_noise' && activeProbe && (
            <div>
              {activeProbe.phaseNoise.dbcHz.length > 0 ? (
                <>
                  <div className="hint-text" style={{ marginBottom: 4 }}>
                    Integrated RMS Jitter:{' '}
                    <strong className="mono">
                      {activeProbe.phaseNoise.jitter.rmsDeg.toFixed(3)}°
                    </strong>{' '}
                    /{' '}
                    <strong className="mono">
                      {(activeProbe.phaseNoise.jitter.rmsSeconds * 1e12).toFixed(3)} ps
                    </strong>
                  </div>
                  <LineSeriesPlot
                    title={`Phase Noise L(f) — ${activeProbe.label}`}
                    x={activeProbe.phaseNoise.offsetsHz}
                    xLog
                    xFormatter={formatFreq}
                    yUnit="dBc/Hz"
                    series={[
                      {
                        name: 'L(f)',
                        color: '#a78bfa',
                        y: activeProbe.phaseNoise.dbcHz,
                      },
                    ]}
                  />
                </>
              ) : (
                <div className="hint-text">No carrier phase noise data at this probe.</div>
              )}
            </div>
          )}

          {subTab === 'cascade' && (
            <div>
              <CascadeWaterfall rows={simResult.cascade ?? []} />
              <table className="sim-table mono">
                <thead>
                  <tr>
                    <th>From</th>
                    <th>Stage</th>
                    <th>Model</th>
                    <th>Gain (dB)</th>
                    <th>NF (dB)</th>
                    <th>Pout (dBm)</th>
                    <th>Cum Gain</th>
                    <th>Cum NF</th>
                    <th>VSWR</th>
                    <th>Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {(simResult.cascade ?? []).map((r, i) => (
                    <tr key={`${i}-${r.nodeId}`}>
                      <td>{r.origin ?? ''}</td>
                      <td>{r.nodeId}</td>
                      <td>{r.model}</td>
                      <td>{r.gainDb.toFixed(2)}</td>
                      <td>{r.nfDb.toFixed(2)}</td>
                      <td>{r.pOutDbm.toFixed(2)}</td>
                      <td>{r.cumGainDb.toFixed(2)}</td>
                      <td>{r.cumNfDb.toFixed(2)}</td>
                      <td>{r.vswr.toFixed(2)}</td>
                      <td>
                        {r.warnings.map((w) => (
                          <span key={w} className="sim-warn-badge">
                            {w}
                          </span>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {subTab === 'sparam' && simResult.sParams && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <LineSeriesPlot
                title={`S-Params (${simResult.sParams.srcPort} → ${simResult.sParams.dstPort})`}
                x={simResult.sParams.freqsHz}
                xFormatter={formatFreq}
                yUnit="dB"
                series={[
                  { name: '|S21|', color: '#38bdf8', y: simResult.sParams.s21Db },
                  { name: '|S11|', color: '#f97316', y: simResult.sParams.s11Db },
                  { name: '|S22|', color: '#a78bfa', y: simResult.sParams.s22Db },
                  { name: '|S12|', color: '#f43f5e', y: simResult.sParams.s12Db },
                ]}
              />
              <LineSeriesPlot
                title="VSWR"
                x={simResult.sParams.freqsHz}
                xFormatter={formatFreq}
                yUnit="VSWR"
                series={[
                  { name: 'VSWR In', color: '#34d399', y: simResult.sParams.vswrIn },
                  { name: 'VSWR Out', color: '#facc15', y: simResult.sParams.vswrOut },
                ]}
              />
            </div>
          )}

          {subTab === 'sweep' && (
            simResult.sweep ? (
              <LineSeriesPlot
                title={`Sweep: ${simResult.sweep.mode} (${simResult.sweep.xLabel})`}
                x={simResult.sweep.x}
                xFormatter={
                  simResult.sweep.xLabel.includes('Freq')
                    ? formatFreq
                    : simResult.sweep.xLabel.includes('Time')
                      ? formatTime
                      : undefined
                }
                yUnit="dB / dBm"
                series={Object.entries(simResult.sweep.series).map(([name, y], idx) => ({
                  name,
                  color: ['#38bdf8', '#f87171', '#34d399', '#facc15'][idx % 4],
                  y,
                }))}
              />
            ) : (
              <div className="hint-text">
                Select a sweep mode (Frequency, Pin/Pout, 2-Tone IMD, or LO/Chirp) in the
                Inspector Simulate tab and re-run.
              </div>
            )
          )}

          {subTab === 'spurs' && activeProbe && (
            <div>
              <div style={{ display: 'flex', gap: 6, marginBottom: 5 }}>
                <button
                  className={`mini-pill ${sortBy === 'powerDbm' ? 'active' : ''}`}
                  onClick={() => setSortBy('powerDbm')}
                >
                  Sort by Power
                </button>
                <button
                  className={`mini-pill ${sortBy === 'freqHz' ? 'active' : ''}`}
                  onClick={() => setSortBy('freqHz')}
                >
                  Sort by Freq
                </button>
              </div>
              <table className="sim-table mono">
                <thead>
                  <tr>
                    <th>Frequency</th>
                    <th>Power (dBm)</th>
                    {activeProbe.adcFft && <th>ADC Counts</th>}
                    <th>SNR (dB)</th>
                    {simResult.chirp && <th>Slope</th>}
                    <th>Category</th>
                    <th>Provenance</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedTones.map((t, idx) => (
                    <tr key={idx}>
                      <td>{formatFreq(t.freqHz)}</td>
                      <td>{t.powerDbm.toFixed(2)}</td>
                      {activeProbe.adcFft && (
                        <td>{t.counts !== undefined ? t.counts.toFixed(2) : '—'}</td>
                      )}
                      <td>{t.snrDb.toFixed(1)}</td>
                      {simResult.chirp && <td>{formatSlope(t.slopeHzPerS ?? 0)}</td>}
                      <td>{t.category}</td>
                      <td>{t.provenance}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
