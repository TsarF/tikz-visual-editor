"""FMCW chirp definition, snapshot resolution, and per-tone slope.

A chirp is defined once, on the source that generates it. Everything downstream derives its
slope from the tone's oscillator lineage, so mixers, multipliers and several independent chirp
sources need no extra configuration.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Iterable

from .models import Tone

LEGACY_CHIRP_KEYS = ("chirpBandwidthHz", "chirpDurationS", "chirpSlopeHzPerS")


@dataclass(frozen=True)
class ChirpSpec:
    start_hz: float
    stop_hz: float  # below start_hz = down-chirp
    ramp_s: float
    idle_s: float = 0.0
    start_delay_s: float = 0.0
    shape: str = "sawtooth"  # sawtooth | triangle
    sync_to: str | None = None

    @property
    def bandwidth_hz(self) -> float:
        return abs(self.stop_hz - self.start_hz)

    @property
    def slope_hz_per_s(self) -> float:
        """Slope of the (first) ramp. Always derived, never stored."""
        return (self.stop_hz - self.start_hz) / self.ramp_s

    @property
    def period_s(self) -> float:
        return self.ramp_s * (2.0 if self.shape == "triangle" else 1.0) + self.idle_s

    def state_at(self, t_s: float) -> tuple[float, float]:
        """Instantaneous (frequency_hz, slope_hz_per_s) at absolute time t_s; the chirp repeats."""
        since_start = t_s - self.start_delay_s
        phase = since_start % self.period_s
        # The exact end of a period belongs to the ramp that just finished, not to the restart.
        if phase < 1e-9 * self.ramp_s and since_start > 0.5 * self.period_s:
            phase = self.period_s
        elif self.period_s - phase < 1e-9 * self.ramp_s and since_start <= 0.0:
            phase = 0.0
        ramp_end = self.ramp_s * (1.0 + 1e-9)
        if phase <= ramp_end:
            return self.start_hz + self.slope_hz_per_s * min(phase, self.ramp_s), self.slope_hz_per_s
        if self.shape == "triangle" and phase <= 2.0 * ramp_end:
            back = min(phase - self.ramp_s, self.ramp_s)
            return self.stop_hz - self.slope_hz_per_s * back, -self.slope_hz_per_s
        return self.start_hz, 0.0  # idle: parked at the start frequency


def _num(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if math.isfinite(float(value)) else None


def merge_chirp_layers(layers: Iterable[dict[str, Any]]) -> dict[str, Any] | None:
    """
    Merge chirp settings key by key, later layers winning (part, then node), so a node can
    override only `rampS`. `chirp: null` turns a part's chirp off. Pre-`chirp` parameters
    (chirpBandwidthHz / chirpDurationS / chirpSlopeHzPerS) are converted on the way in.
    """
    merged: dict[str, Any] | None = None
    freq_hz: float | None = None
    for layer in layers:
        freq_hz = _num(layer.get("freqHz")) or freq_hz
        if "chirp" in layer:
            chirp = layer["chirp"]
            if isinstance(chirp, dict):
                merged = {**(merged or {}), **{k: v for k, v in chirp.items() if v is not None}}
            else:
                merged = None
            continue

        bw, dur, slope = (_num(layer.get(k)) for k in LEGACY_CHIRP_KEYS)
        if not (bw or dur or slope):
            continue
        merged = dict(merged or {})
        if bw and freq_hz:
            merged["startHz"] = freq_hz - bw / 2.0
            merged["stopHz"] = freq_hz + bw / 2.0
        if dur:
            merged["rampS"] = dur
        elif slope:
            start, stop = _num(merged.get("startHz")), _num(merged.get("stopHz"))
            if start is None or stop is None:
                if not freq_hz:
                    continue
                # Only a slope is known: assume a 1 ms ramp centred on the source frequency.
                start, stop = freq_hz - slope * 0.5e-3, freq_hz + slope * 0.5e-3
                merged.update({"startHz": start, "stopHz": stop})
            merged["rampS"] = abs(stop - start) / abs(slope)
    return merged


def resolve_chirps(
    raw: dict[str, dict[str, Any]], warnings: list[dict[str, Any]]
) -> dict[str, ChirpSpec]:
    """Turn merged per-source chirp settings into specs, following `syncTo` timing references."""
    resolved: dict[str, ChirpSpec] = {}

    def warn(nid: str, code: str, message: str) -> None:
        warnings.append({"severity": "warning", "code": code, "nodeId": nid, "message": message})

    def resolve(nid: str, chain: tuple[str, ...]) -> ChirpSpec | None:
        if nid in resolved:
            return resolved[nid]
        cfg = raw[nid]
        start, stop, ramp = (_num(cfg.get(k)) for k in ("startHz", "stopHz", "rampS"))
        idle = max(0.0, _num(cfg.get("idleS")) or 0.0)
        delay = _num(cfg.get("startDelayS")) or 0.0
        shape = "triangle" if cfg.get("shape") == "triangle" else "sawtooth"
        sync = cfg.get("syncTo") or None

        if sync:
            leader = None
            if sync in chain or sync == nid:
                warn(nid, "CHIRP_SYNC_LOOP", f"Source '{nid}': syncTo '{sync}' loops back on itself; using its own timing.")
            elif sync not in raw:
                warn(nid, "CHIRP_SYNC_MISSING", f"Source '{nid}': syncTo '{sync}' is not a chirping source; using its own timing.")
            else:
                leader = resolve(sync, (*chain, nid))
            if leader is not None:
                ramp, idle, shape = leader.ramp_s, leader.idle_s, leader.shape
                delay += leader.start_delay_s
            else:
                sync = None

        if not start or not stop or start <= 0 or stop <= 0 or not ramp or ramp <= 0:
            warn(nid, "CHIRP_INCOMPLETE", f"Source '{nid}': chirp needs startHz, stopHz and rampS above zero; simulating a fixed tone.")
            return None
        resolved[nid] = ChirpSpec(start, stop, ramp, idle, delay, shape, sync)
        return resolved[nid]

    for node_id in raw:
        resolve(node_id, ())
    return {nid: resolved[nid] for nid in raw if nid in resolved}


def check_chirp_limits(
    nid: str,
    spec: ChirpSpec,
    params: dict[str, Any],
    freq_range_hz: Any,
    warnings: list[dict[str, Any]],
) -> None:
    """Warn when a chirp asks for more than the selected part can do."""

    def warn(code: str, message: str) -> None:
        warnings.append({"severity": "warning", "code": code, "nodeId": nid, "message": message})

    if isinstance(freq_range_hz, (list, tuple)) and len(freq_range_hz) == 2:
        f_lo, f_hi = float(freq_range_hz[0]), float(freq_range_hz[1])
        c_lo, c_hi = min(spec.start_hz, spec.stop_hz), max(spec.start_hz, spec.stop_hz)
        if c_lo < f_lo or c_hi > f_hi:
            warn(
                "CHIRP_OUT_OF_RANGE",
                f"Source '{nid}': chirp {c_lo/1e9:.4g}-{c_hi/1e9:.4g} GHz exceeds the part's {f_lo/1e9:.4g}-{f_hi/1e9:.4g} GHz range.",
            )
    max_slope = _num(params.get("maxChirpSlopeHzPerS"))
    if max_slope and abs(spec.slope_hz_per_s) > max_slope:
        warn(
            "CHIRP_TOO_FAST",
            f"Source '{nid}': slope {abs(spec.slope_hz_per_s)/1e12:.4g} MHz/us exceeds the part's {max_slope/1e12:.4g} MHz/us limit.",
        )
    loop_bw = _num(params.get("loopBandwidthHz"))
    if loop_bw and spec.ramp_s < 10.0 / (2.0 * math.pi * loop_bw):
        # Rule of thumb: allow at least ten loop time constants per ramp.
        warn(
            "CHIRP_FASTER_THAN_LOOP",
            f"Source '{nid}': {spec.ramp_s*1e6:.4g} us ramp is under ten time constants of the {loop_bw/1e3:.4g} kHz PLL loop; expect a non-linear ramp.",
        )


def default_snapshot_s(
    chirps: dict[str, ChirpSpec], nominal_hz: dict[str, float], connected: set[str]
) -> float:
    """
    Default snapshot: when the first connected chirp crosses its nominal `freqHz`, or mid-ramp
    if that frequency is not part of its sweep.
    """
    order = sorted(chirps, key=lambda nid: nid not in connected)  # stable: keeps diagram order
    if not order:
        return 0.0
    spec = chirps[order[0]]
    f_nom = nominal_hz.get(order[0], 0.0)
    if spec.bandwidth_hz > 0 and min(spec.start_hz, spec.stop_hz) <= f_nom <= max(spec.start_hz, spec.stop_hz):
        return spec.start_delay_s + abs(f_nom - spec.start_hz) / abs(spec.slope_hz_per_s)
    return spec.start_delay_s + spec.ramp_s / 2.0


def apply_snapshot(netlist: Any, t_s: float) -> None:
    """Set every chirping source to its instantaneous frequency and slope at one common time."""
    netlist.snapshot_s = float(t_s)
    netlist.source_slopes = {}
    for nid, spec in netlist.chirps.items():
        freq_hz, slope = spec.state_at(t_s)
        netlist.blocks[nid].params["freqHz"] = freq_hz
        netlist.source_slopes[nid] = slope


def tone_slope_hz_per_s(tone: Tone, source_slopes: dict[str, float] | None) -> float:
    """df/dt of a tone: sum of (multiplier x source slope) over its oscillator lineage."""
    if not source_slopes:
        return 0.0
    net: dict[str, float] = {}
    for term in tone.lineage:
        net[term.source_id] = net.get(term.source_id, 0.0) + term.mult
    return sum(mult * source_slopes.get(sid, 0.0) for sid, mult in net.items() if abs(mult) > 1e-9)
