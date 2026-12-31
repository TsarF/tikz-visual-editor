import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SimCascadeRowUi, SimProbeUi, SimToneUi } from '../bridge/hostBridge.js';

function formatFreq(hz: number): string {
  const a = Math.abs(hz);
  if (a >= 1e9) return `${(hz / 1e9).toFixed(3)} GHz`;
  if (a >= 1e6) return `${(hz / 1e6).toFixed(3)} MHz`;
  if (a >= 1e3) return `${(hz / 1e3).toFixed(2)} kHz`;
  return `${hz.toFixed(1)} Hz`;
}

const CAT_COLORS: Record<string, string> = {
  fundamental: '#38bdf8',
  lo: '#a78bfa',
  lo_leak: '#fb923c',
  harmonic: '#facc15',
  im: '#f87171',
  mixer_spur: '#e879f9',
  image: '#fbbf24',
  alias: '#ef4444',
  wireless: '#34d399',
};

function clampXWindow(
  minVal: number,
  span: number,
  fullMin: number,
  fullMax: number
): [number, number] | null {
  const fullSpan = fullMax - fullMin;
  if (fullSpan <= 0 || span >= fullSpan * 0.9999) {
    return null;
  }
  let nextMin = minVal;
  let nextMax = nextMin + span;
  if (nextMin < fullMin) {
    nextMin = fullMin;
    nextMax = fullMin + span;
  }
  if (nextMax > fullMax) {
    nextMax = fullMax;
    nextMin = fullMax - span;
  }
  return [nextMin, nextMax];
}

interface UseXAxisZoomPanOptions {
  fullMin: number;
  fullMax: number;
  minSpanFloor: number;
  svgWidth: number;
  padLeft: number;
  innerWidth: number;
  resetKey: string | number;
}

function useXAxisZoomPan({
  fullMin,
  fullMax,
  minSpanFloor,
  svgWidth,
  padLeft,
  innerWidth,
  resetKey,
}: UseXAxisZoomPanOptions) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [xRange, setXRange] = useState<[number, number] | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragRef = useRef<{
    startClientX: number;
    origMin: number;
    origMax: number;
    moved: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);

  // Reset X zoom when dataset identity changes
  useEffect(() => {
    setXRange(null);
  }, [resetKey]);

  const activeMin = xRange ? xRange[0] : fullMin;
  const activeMax = xRange ? xRange[1] : fullMax;
  const isZoomed = xRange !== null;

  const fullMinRef = useRef(fullMin);
  const fullMaxRef = useRef(fullMax);
  const activeMinRef = useRef(activeMin);
  const activeMaxRef = useRef(activeMax);
  const minSpanFloorRef = useRef(minSpanFloor);
  fullMinRef.current = fullMin;
  fullMaxRef.current = fullMax;
  activeMinRef.current = activeMin;
  activeMaxRef.current = activeMax;
  minSpanFloorRef.current = minSpanFloor;

  // Non-passive native wheel listener for smooth X-axis zoom without scrolling the drawer
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0) return;

      const fMin = fullMinRef.current;
      const fMax = fullMaxRef.current;
      const fullSpan = fMax - fMin;
      if (fullSpan <= 0) return;

      const curMin = activeMinRef.current;
      const curMax = activeMaxRef.current;
      const curSpan = curMax - curMin;

      const plotLeftPx = rect.left + (padLeft / svgWidth) * rect.width;
      const plotWidthPx = (innerWidth / svgWidth) * rect.width;
      const u = Math.max(0, Math.min(1, (e.clientX - plotLeftPx) / Math.max(plotWidthPx, 1)));
      const xCursor = curMin + u * curSpan;

      const factor = e.deltaY < 0 ? 0.78 : 1.28;
      const minSpan = Math.max(fullSpan * 1e-6, minSpanFloorRef.current);
      const nextSpan = Math.max(minSpan, Math.min(fullSpan, curSpan * factor));
      const nextMin = xCursor - u * nextSpan;
      setXRange(clampXWindow(nextMin, nextSpan, fMin, fMax));
    };

    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      svg.removeEventListener('wheel', onWheel);
    };
  }, [padLeft, svgWidth, innerWidth]);

  // Window-level mouse listeners for smooth horizontal drag-to-pan
  useEffect(() => {
    if (!isDragging) return;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = 'none';

    const onMove = (e: MouseEvent) => {
      const st = dragRef.current;
      const svg = svgRef.current;
      if (!st || !svg) return;
      if (e.buttons === 0) {
        dragRef.current = null;
        setIsDragging(false);
        return;
      }
      const dxClient = e.clientX - st.startClientX;
      if (Math.abs(dxClient) > 3) {
        st.moved = true;
      }
      const rect = svg.getBoundingClientRect();
      const plotWidthPx = Math.max(rect.width * (innerWidth / svgWidth), 1);
      const span = st.origMax - st.origMin;
      const dxFrac = dxClient / plotWidthPx;
      const nextMin = st.origMin - dxFrac * span;
      setXRange(clampXWindow(nextMin, span, fullMinRef.current, fullMaxRef.current));
    };

    const finish = () => {
      const st = dragRef.current;
      if (st?.moved) {
        suppressClickRef.current = true;
      }
      dragRef.current = null;
      setIsDragging(false);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', finish);
    window.addEventListener('blur', finish);
    return () => {
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', finish);
      window.removeEventListener('blur', finish);
    };
  }, [isDragging, innerWidth, svgWidth]);

  const handleMouseDown = useCallback((e: React.MouseEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    suppressClickRef.current = false;
    dragRef.current = {
      startClientX: e.clientX,
      origMin: activeMinRef.current,
      origMax: activeMaxRef.current,
      moved: false,
    };
    setIsDragging(true);
  }, []);

  const resetX = useCallback(() => {
    setXRange(null);
  }, []);

  const consumeClickSuppression = useCallback(() => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return true;
    }
    return false;
  }, []);

  return {
    svgRef,
    activeMin,
    activeMax,
    isZoomed,
    isDragging,
    handleMouseDown,
    resetX,
    consumeClickSuppression,
  };
}

interface SpectrumPlotProps {
  probe: SimProbeUi;
  overlayProbes?: SimProbeUi[];
}

export const SpectrumPlot: React.FC<SpectrumPlotProps> = ({
  probe,
  overlayProbes = [],
}) => {
  const [hoverTone, setHoverTone] = useState<SimToneUi | null>(null);
  const [marker1, setMarker1] = useState<SimToneUi | null>(null);
  const [marker2, setMarker2] = useState<SimToneUi | null>(null);
  const rawClipId = useId();
  const clipId = `rf-spec-clip-${rawClipId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const W = 760;
  const H = 205;
  const pad = { l: 52, r: 22, t: 18, b: 32 };
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;

  // Full dataset bounds — Y axis (pMin, pMax) stays strictly fixed at all times
  const { fullFMin, fullFMax, pMin, pMax } = useMemo(() => {
    const all = [
      ...probe.tones,
      ...overlayProbes.flatMap((op) => op.tones),
    ];
    if (all.length === 0) {
      return { fullFMin: 0, fullFMax: 6e9, pMin: -140, pMax: 20 };
    }
    const fs = all.map((t) => t.freqHz);
    const ps = all.map((t) => t.powerDbm);
    const minF = Math.min(...fs);
    const maxF = Math.max(...fs);
    const spanF = Math.max(maxF - minF, Math.max(minF * 0.1, 1e6));
    const minP = Math.min(probe.noiseFloorDbm - 10, ...ps) - 5;
    const maxP = Math.max(...ps, minP + 20) + 10;
    return {
      fullFMin: Math.max(0, minF - spanF * 0.06),
      fullFMax: maxF + spanF * 0.06,
      pMin: Math.floor(minP / 10) * 10,
      pMax: Math.ceil(maxP / 10) * 10,
    };
  }, [probe, overlayProbes]);

  const {
    svgRef,
    activeMin: fMin,
    activeMax: fMax,
    isZoomed,
    isDragging,
    handleMouseDown,
    resetX,
    consumeClickSuppression,
  } = useXAxisZoomPan({
    fullMin: fullFMin,
    fullMax: fullFMax,
    minSpanFloor: 10,
    svgWidth: W,
    padLeft: pad.l,
    innerWidth: innerW,
    resetKey: probe.key,
  });

  const xOf = (f: number) =>
    pad.l + ((f - fMin) / Math.max(fMax - fMin, 1e-6)) * innerW;
  const yOf = (p: number) =>
    pad.t + (1 - (p - pMin) / Math.max(pMax - pMin, 1)) * innerH;

  const yTicks = useMemo(() => {
    const step = Math.max(10, Math.round((pMax - pMin) / 5 / 10) * 10);
    const out: number[] = [];
    for (let v = pMin; v <= pMax; v += step) out.push(v);
    return out;
  }, [pMin, pMax]);

  const xTicks = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i <= 5; i++) out.push(fMin + ((fMax - fMin) * i) / 5);
    return out;
  }, [fMin, fMax]);

  const handleToneClick = (t: SimToneUi) => {
    if (consumeClickSuppression()) return;
    if (!marker1 || (marker1 && marker2)) {
      setMarker1(t);
      setMarker2(null);
    } else {
      setMarker2(t);
    }
  };

  return (
    <div className="rf-plot-wrap">
      <div className="rf-plot-legend">
        {Object.entries(CAT_COLORS).map(([k, col]) => (
          <span key={k} className="rf-legend-item">
            <span className="rf-legend-dot" style={{ background: col }} />
            {k}
          </span>
        ))}
        {isZoomed && (
          <button
            className="mini-pill"
            title="Reset frequency axis zoom (double-click plot)"
            onClick={resetX}
          >
            Reset X
          </button>
        )}
        {marker1 && marker2 && (
          <span className="rf-delta-readout mono">
            Δf = {formatFreq(Math.abs(marker2.freqHz - marker1.freqHz))} | ΔP ={' '}
            {(marker2.powerDbm - marker1.powerDbm).toFixed(2)} dBc
          </span>
        )}
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="rf-plot-svg"
        onMouseDown={handleMouseDown}
        onDoubleClick={resetX}
        style={{ cursor: isDragging ? 'grabbing' : isZoomed ? 'grab' : 'crosshair' }}
      >
        <defs>
          <clipPath id={clipId}>
            <rect x={pad.l} y={pad.t} width={innerW} height={innerH} />
          </clipPath>
        </defs>

        {/* Grid */}
        {yTicks.map((v) => (
          <g key={v}>
            <line x1={pad.l} y1={yOf(v)} x2={W - pad.r} y2={yOf(v)} stroke="#30303a" strokeWidth={1} />
            <text x={pad.l - 6} y={yOf(v) + 4} textAnchor="end" fontSize={10} fill="#9ca3af">
              {v}
            </text>
          </g>
        ))}
        {xTicks.map((f, i) => (
          <g key={i}>
            <line x1={xOf(f)} y1={pad.t} x2={xOf(f)} y2={H - pad.b} stroke="#282832" strokeWidth={1} />
            <text x={xOf(f)} y={H - 12} textAnchor="middle" fontSize={10} fill="#9ca3af">
              {formatFreq(f)}
            </text>
          </g>
        ))}

        {/* Clipped data area */}
        <g clipPath={`url(#${clipId})`}>
          {/* Noise Floor Line */}
          <line
            x1={pad.l}
            y1={yOf(Math.max(pMin, Math.min(pMax, probe.noiseFloorDbm)))}
            x2={W - pad.r}
            y2={yOf(Math.max(pMin, Math.min(pMax, probe.noiseFloorDbm)))}
            stroke="#64748b"
            strokeDasharray="4 4"
            strokeWidth={1.2}
          />
          <text
            x={W - pad.r - 4}
            y={yOf(Math.max(pMin, Math.min(pMax, probe.noiseFloorDbm))) - 4}
            textAnchor="end"
            fontSize={9}
            fill="#94a3b8"
          >
            Noise Floor {probe.noiseFloorDbm.toFixed(1)} dBm ({probe.noiseFloorDbmHz.toFixed(1)} dBm/Hz)
          </text>

          {/* Pinned overlay probes */}
          {overlayProbes.map((op) =>
            op.tones.map((t, idx) => (
              <line
                key={`${op.key}-${idx}`}
                x1={xOf(t.freqHz)}
                y1={yOf(pMin)}
                x2={xOf(t.freqHz)}
                y2={yOf(Math.max(pMin, t.powerDbm))}
                stroke="#94a3b8"
                strokeOpacity={0.35}
                strokeWidth={1.5}
                strokeDasharray="2 2"
              />
            ))
          )}

          {/* Active probe stems */}
          {probe.tones.map((t, idx) => {
            const x = xOf(t.freqHz);
            const y = yOf(Math.max(pMin, t.powerDbm));
            const col = CAT_COLORS[t.category] ?? '#38bdf8';
            const isM1 = marker1 && Math.abs(marker1.freqHz - t.freqHz) < 1;
            const isM2 = marker2 && Math.abs(marker2.freqHz - t.freqHz) < 1;
            return (
              <g
                key={idx}
                style={{ cursor: isDragging ? 'grabbing' : 'pointer' }}
                onMouseEnter={() => setHoverTone(t)}
                onMouseLeave={() => setHoverTone(null)}
                onClick={() => handleToneClick(t)}
              >
                <line x1={x} y1={yOf(pMin)} x2={x} y2={y} stroke="transparent" strokeWidth={8} />
                <line x1={x} y1={yOf(pMin)} x2={x} y2={y} stroke={col} strokeWidth={2.2} />
                <circle cx={x} cy={y} r={isM1 || isM2 ? 4.8 : 3.2} fill={col} stroke="#09090b" strokeWidth={1} />
                {(isM1 || isM2) && (
                  <text x={x} y={y - 8} textAnchor="middle" fontSize={10} fontWeight={700} fill="#fef08a">
                    {isM1 ? 'M1' : 'M2'}
                  </text>
                )}
              </g>
            );
          })}
        </g>

        {/* Axis border */}
        <rect x={pad.l} y={pad.t} width={innerW} height={innerH} fill="none" stroke="#3f3f46" strokeWidth={1} />
      </svg>

      {hoverTone && (
        <div className="rf-hover-bar mono">
          <span>{formatFreq(hoverTone.freqHz)}</span>
          <span>{hoverTone.powerDbm.toFixed(2)} dBm</span>
          <span>SNR {hoverTone.snrDb.toFixed(1)} dB</span>
          <span style={{ color: CAT_COLORS[hoverTone.category] ?? '#38bdf8' }}>
            {hoverTone.provenance || hoverTone.category}
          </span>
        </div>
      )}
    </div>
  );
};

export const LineSeriesPlot: React.FC<{
  title: string;
  x: number[];
  xLog?: boolean;
  xFormatter?: (v: number) => string;
  yUnit?: string;
  series: Array<{ name: string; color: string; y: number[] }>;
}> = ({ title, x, xLog, xFormatter, yUnit = 'dB', series }) => {
  const rawClipId = useId();
  const clipId = `rf-line-clip-${rawClipId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const W = 760;
  const H = 195;
  const pad = { l: 54, r: 22, t: 20, b: 30 };
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;

  // Full dataset bounds — Y axis (yMin, yMax) stays strictly fixed at all times
  const { fullXMin, fullXMax, yMin, yMax } = useMemo(() => {
    const xs = xLog ? x.map((v) => Math.log10(Math.max(v, 1))) : x;
    const ys = series.flatMap((s) => s.y);
    if (xs.length === 0 || ys.length === 0) {
      return { fullXMin: 0, fullXMax: 1, yMin: -100, yMax: 0 };
    }
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const padY = Math.max((maxY - minY) * 0.1, 2);
    return {
      fullXMin: Math.min(...xs),
      fullXMax: Math.max(...xs),
      yMin: minY - padY,
      yMax: maxY + padY,
    };
  }, [x, xLog, series]);

  const {
    svgRef,
    activeMin: xMin,
    activeMax: xMax,
    isZoomed,
    isDragging,
    handleMouseDown,
    resetX,
  } = useXAxisZoomPan({
    fullMin: fullXMin,
    fullMax: fullXMax,
    minSpanFloor: xLog ? 0.05 : 10,
    svgWidth: W,
    padLeft: pad.l,
    innerWidth: innerW,
    resetKey: `${title}:${x.length}`,
  });

  const tx = (v: number) => {
    const vx = xLog ? Math.log10(Math.max(v, 1)) : v;
    return pad.l + ((vx - xMin) / Math.max(xMax - xMin, 1e-12)) * innerW;
  };
  const ty = (v: number) =>
    pad.t + (1 - (v - yMin) / Math.max(yMax - yMin, 1e-12)) * innerH;

  return (
    <div className="rf-plot-wrap">
      <div className="rf-plot-legend">
        <strong>{title}</strong>
        {series.map((s) => (
          <span key={s.name} className="rf-legend-item">
            <span className="rf-legend-dot" style={{ background: s.color }} />
            {s.name}
          </span>
        ))}
        {isZoomed && (
          <button
            className="mini-pill"
            style={{ marginLeft: 'auto' }}
            title="Reset X axis zoom (double-click plot)"
            onClick={resetX}
          >
            Reset X
          </button>
        )}
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="rf-plot-svg"
        onMouseDown={handleMouseDown}
        onDoubleClick={resetX}
        style={{ cursor: isDragging ? 'grabbing' : isZoomed ? 'grab' : 'crosshair' }}
      >
        <defs>
          <clipPath id={clipId}>
            <rect x={pad.l} y={pad.t} width={innerW} height={innerH} />
          </clipPath>
        </defs>

        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const val = yMin + t * (yMax - yMin);
          const y = ty(val);
          return (
            <g key={t}>
              <line x1={pad.l} y1={y} x2={W - pad.r} y2={y} stroke="#30303a" strokeWidth={1} />
              <text x={pad.l - 6} y={y + 4} textAnchor="end" fontSize={10} fill="#9ca3af">
                {val.toFixed(1)}
              </text>
            </g>
          );
        })}
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const rawX = xMin + t * (xMax - xMin);
          const val = xLog ? 10 ** rawX : rawX;
          const px = pad.l + t * innerW;
          return (
            <g key={t}>
              <line x1={px} y1={pad.t} x2={px} y2={H - pad.b} stroke="#282832" strokeWidth={1} />
              <text x={px} y={H - 12} textAnchor="middle" fontSize={10} fill="#9ca3af">
                {xFormatter ? xFormatter(val) : val.toFixed(1)}
              </text>
            </g>
          );
        })}
        <g clipPath={`url(#${clipId})`}>
          {series.map((s) => {
            const d = x
              .map((xv, i) => `${i === 0 ? 'M' : 'L'} ${tx(xv)} ${ty(s.y[i] ?? yMin)}`)
              .join(' ');
            return <path key={s.name} d={d} fill="none" stroke={s.color} strokeWidth={2} />;
          })}
        </g>
        <text x={pad.l + 4} y={pad.t + 12} fontSize={9} fill="#94a3b8">
          {yUnit}
        </text>
        <rect x={pad.l} y={pad.t} width={innerW} height={innerH} fill="none" stroke="#3f3f46" strokeWidth={1} />
      </svg>
    </div>
  );
};

export const AdcFftPlot: React.FC<{ probe: SimProbeUi }> = ({ probe }) => {
  const fft = probe.adcFft;
  const rawClipId = useId();
  const clipId = `rf-adc-clip-${rawClipId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const [yMode, setYMode] = useState<'auto' | 'fs' | 'log'>('auto');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [marker1Idx, setMarker1Idx] = useState<number | null>(null);
  const [marker2Idx, setMarker2Idx] = useState<number | null>(null);

  const W = 760;
  const H = 205;
  const pad = { l: 62, r: 22, t: 20, b: 32 };
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;

  const freqs = fft?.freqsHz ?? [];
  const rawCounts = fft?.counts ?? [];
  const fsCounts = fft?.fullScaleCounts ?? 2048;

  // Full X domain [0, fs/2] and strictly fixed Y domain based solely on full FFT
  const { fullFMin, fullFMax, yMin, yMax } = useMemo(() => {
    const fMin = freqs.length > 0 ? freqs[0] : 0;
    const fMax = freqs.length > 1 ? freqs[freqs.length - 1] : (fft?.sampleRateHz ?? 1e6) / 2;
    if (yMode === 'log') {
      const logMin = -2; // 0.01 counts
      const logMax = Math.max(1, Math.ceil(Math.log10(Math.max(fsCounts * 1.1, fft?.peakCounts ?? 10, 10))));
      return { fullFMin: fMin, fullFMax: fMax, yMin: logMin, yMax: logMax };
    }
    if (yMode === 'fs') {
      return { fullFMin: fMin, fullFMax: fMax, yMin: 0, yMax: fsCounts * 1.05 };
    }
    const maxC = Math.max((fft?.peakCounts ?? 0) * 1.15, (fft?.noiseFloorCounts ?? 0) * 5, 1);
    return { fullFMin: fMin, fullFMax: fMax, yMin: 0, yMax: maxC };
  }, [freqs, fft, fsCounts, yMode]);

  const {
    svgRef,
    activeMin: fMin,
    activeMax: fMax,
    isZoomed,
    isDragging,
    handleMouseDown,
    resetX,
    consumeClickSuppression,
  } = useXAxisZoomPan({
    fullMin: fullFMin,
    fullMax: fullFMax,
    minSpanFloor: fft ? Math.max(fft.binWidthHz * 4, 10) : 10,
    svgWidth: W,
    padLeft: pad.l,
    innerWidth: innerW,
    resetKey: probe.key,
  });

  const mapYVal = (c: number) => (yMode === 'log' ? Math.log10(Math.max(c, 10 ** yMin)) : c);
  const xOf = (f: number) => pad.l + ((f - fMin) / Math.max(fMax - fMin, 1e-6)) * innerW;
  const yOf = (c: number) => {
    const v = mapYVal(c);
    return pad.t + (1 - (v - yMin) / Math.max(yMax - yMin, 1e-12)) * innerH;
  };
  const yBase = pad.t + innerH;

  // Build visible polyline + filled area (include 1 neighbor bin on each edge for continuity)
  const visiblePath = useMemo(() => {
    const n = freqs.length;
    if (n === 0) return { lineD: '', areaD: '' };
    const i0 = Math.max(0, freqs.findIndex((f) => f >= fMin) - 1);
    let i1 = n - 1;
    for (let i = i0; i < n; i++) {
      if (freqs[i] > fMax) {
        i1 = Math.min(n - 1, i + 1);
        break;
      }
    }
    // Downsample densely packed bins using peak-preserving buckets so SVG stays crisp & fast
    const count = i1 - i0 + 1;
    const pts: Array<{ x: number; y: number }> = [];
    if (count > 900) {
      const buckets = 450;
      const step = count / buckets;
      for (let b = 0; b < buckets; b++) {
        const s = i0 + Math.floor(b * step);
        const e = Math.min(i1 + 1, i0 + Math.floor((b + 1) * step));
        if (s >= e) continue;
        let maxIdx = s;
        for (let k = s + 1; k < e; k++) {
          if (rawCounts[k] > rawCounts[maxIdx]) maxIdx = k;
        }
        pts.push({ x: xOf(freqs[maxIdx]), y: yOf(rawCounts[maxIdx]) });
      }
    } else {
      for (let i = i0; i <= i1; i++) {
        pts.push({ x: xOf(freqs[i]), y: yOf(rawCounts[i]) });
      }
    }
    if (pts.length === 0) return { lineD: '', areaD: '' };
    const lineD = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
    const areaD = `${lineD} L ${pts[pts.length - 1].x.toFixed(1)} ${yBase.toFixed(1)} L ${pts[0].x.toFixed(1)} ${yBase.toFixed(1)} Z`;
    return { lineD, areaD };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [freqs, rawCounts, fMin, fMax, yMin, yMax, yMode]);

  if (!fft || freqs.length === 0) {
    return <div className="hint-text">No quantized ADC FFT data available.</div>;
  }

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => {
    const raw = yMin + t * (yMax - yMin);
    const val = yMode === 'log' ? 10 ** raw : raw;
    return { y: pad.t + (1 - t) * innerH, val };
  });

  const xTicks = [0, 1, 2, 3, 4, 5].map((i) => fMin + ((fMax - fMin) * i) / 5);

  const fmtCounts = (c: number) => {
    if (c >= 100) return c.toFixed(0);
    if (c >= 10) return c.toFixed(1);
    if (c >= 1) return c.toFixed(2);
    return c.toFixed(3);
  };

  const findNearestBin = (clientX: number): number | null => {
    const svg = svgRef.current;
    if (!svg || freqs.length === 0) return null;
    const rect = svg.getBoundingClientRect();
    const plotLeftPx = rect.left + (pad.l / W) * rect.width;
    const plotWidthPx = (innerW / W) * rect.width;
    const u = (clientX - plotLeftPx) / Math.max(plotWidthPx, 1);
    if (u < 0 || u > 1) return null;
    const fTarget = fMin + u * (fMax - fMin);
    const estIdx = Math.round(fTarget / Math.max(fft.binWidthHz, 1e-6));
    return Math.max(0, Math.min(freqs.length - 1, estIdx));
  };

  const hoverBin = hoverIdx !== null ? hoverIdx : null;
  const m1 = marker1Idx !== null ? { f: freqs[marker1Idx], c: rawCounts[marker1Idx] } : null;
  const m2 = marker2Idx !== null ? { f: freqs[marker2Idx], c: rawCounts[marker2Idx] } : null;

  return (
    <div className="rf-plot-wrap">
      <div className="rf-plot-legend">
        <strong>
          ADC FFT ({fft.fftSize}-pt Hann · {fft.bits}-bit, ENOB {fft.enob.toFixed(1)})
        </strong>
        <span className="rf-legend-item mono">fs={formatFreq(fft.sampleRateHz)}</span>
        <span className="rf-legend-item mono">
          Capture: {+((fft.fftSize / fft.sampleRateHz) * 1e6).toPrecision(5)} µs
        </span>
        <span className="rf-legend-item mono">
          Peak: {fmtCounts(fft.peakCounts)} cts @ {formatFreq(fft.peakFreqHz)}
        </span>
        <span className="rf-legend-item mono">
          Floor: {fmtCounts(fft.noiseFloorCounts)} cts
        </span>
        <span className="rf-legend-item mono">FS={fsCounts.toFixed(0)} cts</span>
        {fft.clipped && <span className="sim-warn-badge">CLIP</span>}
        <div style={{ display: 'inline-flex', gap: 3, marginLeft: 'auto' }}>
          {(
            [
              ['auto', 'Auto'],
              ['fs', 'Full Scale'],
              ['log', 'Log'],
            ] as const
          ).map(([mode, lbl]) => (
            <button
              key={mode}
              className={`mini-pill ${yMode === mode ? 'active' : ''}`}
              onClick={() => setYMode(mode)}
            >
              {lbl}
            </button>
          ))}
          {isZoomed && (
            <button
              className="mini-pill"
              title="Reset frequency axis zoom (double-click plot)"
              onClick={resetX}
            >
              Reset X
            </button>
          )}
        </div>
      </div>

      {m1 && m2 && (
        <div className="rf-delta-readout mono" style={{ fontSize: 10.5, marginLeft: 0 }}>
          M1→M2: Δf = {formatFreq(Math.abs(m2.f - m1.f))} | Δ ={' '}
          {fmtCounts(m2.c - m1.c)} cts (
          {(20 * Math.log10(Math.max(m2.c, 1e-12) / Math.max(m1.c, 1e-12))).toFixed(2)} dB)
        </div>
      )}

      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="rf-plot-svg"
        onMouseDown={handleMouseDown}
        onMouseMove={(e) => setHoverIdx(findNearestBin(e.clientX))}
        onMouseLeave={() => setHoverIdx(null)}
        onClick={(e) => {
          if (consumeClickSuppression()) return;
          const idx = findNearestBin(e.clientX);
          if (idx === null) return;
          if (marker1Idx === null || marker2Idx !== null) {
            setMarker1Idx(idx);
            setMarker2Idx(null);
          } else {
            setMarker2Idx(idx);
          }
        }}
        onDoubleClick={resetX}
        style={{ cursor: isDragging ? 'grabbing' : isZoomed ? 'grab' : 'crosshair' }}
      >
        <defs>
          <clipPath id={clipId}>
            <rect x={pad.l} y={pad.t} width={innerW} height={innerH} />
          </clipPath>
        </defs>

        {yTicks.map((tk, i) => (
          <g key={i}>
            <line x1={pad.l} y1={tk.y} x2={W - pad.r} y2={tk.y} stroke="#30303a" strokeWidth={1} />
            <text x={pad.l - 6} y={tk.y + 4} textAnchor="end" fontSize={10} fill="#9ca3af">
              {fmtCounts(tk.val)}
            </text>
          </g>
        ))}
        {xTicks.map((f, i) => (
          <g key={i}>
            <line x1={xOf(f)} y1={pad.t} x2={xOf(f)} y2={H - pad.b} stroke="#282832" strokeWidth={1} />
            <text x={xOf(f)} y={H - 12} textAnchor="middle" fontSize={10} fill="#9ca3af">
              {formatFreq(f)}
            </text>
          </g>
        ))}

        <g clipPath={`url(#${clipId})`}>
          {visiblePath.areaD && (
            <path d={visiblePath.areaD} fill="rgba(52, 211, 153, 0.14)" stroke="none" />
          )}
          {visiblePath.lineD && (
            <path d={visiblePath.lineD} fill="none" stroke="#34d399" strokeWidth={1.6} />
          )}

          {hoverBin !== null && (
            <g style={{ pointerEvents: 'none' }}>
              <line
                x1={xOf(freqs[hoverBin])}
                y1={pad.t}
                x2={xOf(freqs[hoverBin])}
                y2={yBase}
                stroke="#64748b"
                strokeDasharray="3 3"
                strokeWidth={1}
              />
              <circle
                cx={xOf(freqs[hoverBin])}
                cy={yOf(rawCounts[hoverBin])}
                r={3.5}
                fill="#34d399"
                stroke="#09090b"
                strokeWidth={1}
              />
            </g>
          )}

          {m1 && (
            <g style={{ pointerEvents: 'none' }}>
              <circle cx={xOf(m1.f)} cy={yOf(m1.c)} r={4.5} fill="#fef08a" stroke="#09090b" strokeWidth={1} />
              <text x={xOf(m1.f)} y={Math.max(pad.t + 10, yOf(m1.c) - 7)} textAnchor="middle" fontSize={10} fontWeight={700} fill="#fef08a">
                M1
              </text>
            </g>
          )}
          {m2 && (
            <g style={{ pointerEvents: 'none' }}>
              <circle cx={xOf(m2.f)} cy={yOf(m2.c)} r={4.5} fill="#38bdf8" stroke="#09090b" strokeWidth={1} />
              <text x={xOf(m2.f)} y={Math.max(pad.t + 10, yOf(m2.c) - 7)} textAnchor="middle" fontSize={10} fontWeight={700} fill="#38bdf8">
                M2
              </text>
            </g>
          )}
        </g>

        <text x={pad.l + 4} y={pad.t + 12} fontSize={9.5} fill="#94a3b8">
          {yMode === 'log' ? 'ADC Counts (log)' : 'ADC Counts'}
        </text>
        <rect x={pad.l} y={pad.t} width={innerW} height={innerH} fill="none" stroke="#3f3f46" strokeWidth={1} />
      </svg>

      {hoverBin !== null && (
        <div className="rf-hover-bar mono">
          <span>{formatFreq(freqs[hoverBin])}</span>
          <span style={{ color: '#34d399' }}>
            {fmtCounts(rawCounts[hoverBin])} counts
          </span>
          <span>{((rawCounts[hoverBin] / fsCounts) * 100).toFixed(3)}% FS</span>
          <span>
            {(20 * Math.log10(Math.max(rawCounts[hoverBin], 1e-12) / fsCounts)).toFixed(2)} dBFS
          </span>
        </div>
      )}
    </div>
  );
};

export const CascadeWaterfall: React.FC<{ rows: SimCascadeRowUi[] }> = ({ rows }) => {
  if (rows.length === 0) return <div className="hint-text">No cascade stages.</div>;
  const W = 760;
  const H = 165;
  const pad = { l: 48, r: 18, t: 18, b: 36 };
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;

  const vals = rows.flatMap((r) => [r.cumGainDb, r.cumNfDb]);
  const yMin = Math.min(0, ...vals) - 5;
  const yMax = Math.max(10, ...vals) + 5;
  const xStep = innerW / Math.max(rows.length, 1);
  const ty = (v: number) => pad.t + (1 - (v - yMin) / Math.max(yMax - yMin, 1)) * innerH;
  // Lift the pen where a new signal path starts: totals restart at each source or RX antenna.
  const trace = (value: (r: SimCascadeRowUi) => number) =>
    rows
      .map((r, i) => {
        const cmd = i === 0 || r.origin !== rows[i - 1].origin ? 'M' : 'L';
        return `${cmd} ${pad.l + (i + 0.5) * xStep} ${ty(value(r))}`;
      })
      .join(' ');

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="rf-plot-svg">
      <line x1={pad.l} y1={ty(0)} x2={W - pad.r} y2={ty(0)} stroke="#475569" strokeWidth={1} />
      <path
        d={trace((r) => r.cumGainDb)}
        fill="none"
        stroke="#38bdf8"
        strokeWidth={2}
      />
      <path
        d={trace((r) => r.cumNfDb)}
        fill="none"
        stroke="#f97316"
        strokeWidth={2}
      />
      {rows.map((r, i) => {
        const cx = pad.l + (i + 0.5) * xStep;
        return (
          <g key={`${i}-${r.nodeId}`}>
            <circle cx={cx} cy={ty(r.cumGainDb)} r={3} fill="#38bdf8" />
            <circle cx={cx} cy={ty(r.cumNfDb)} r={3} fill="#f97316" />
            <text x={cx} y={H - 12} textAnchor="middle" fontSize={9.5} fill="#cbd5e1">
              {r.nodeId}
            </text>
          </g>
        );
      })}
      <rect x={pad.l} y={pad.t} width={innerW} height={innerH} fill="none" stroke="#3f3f46" strokeWidth={1} />
    </svg>
  );
};
