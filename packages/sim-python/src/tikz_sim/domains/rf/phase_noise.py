"""Phase noise masks (piecewise, CSV, Leeson), coherent range-correlation cancellation, and reciprocal mixing."""

from __future__ import annotations

import csv
import math
from pathlib import Path
from typing import Any

import numpy as np

from .models import SourcePathTerm, Tone, db_to_lin_pow, lin_pow_to_db, merge_lineage, watts_to_dbm


def load_phase_noise_csv(path: Path) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    with path.open("r", encoding="utf-8", newline="") as f:
        reader = csv.reader(f)
        for row in reader:
            if not row or len(row) < 2:
                continue
            try:
                off = float(row[0].strip())
                val = float(row[1].strip())
                if off > 0:
                    pts.append((off, val))
            except ValueError:
                continue
    pts.sort(key=lambda pair: pair[0])
    return pts


def eval_leeson_dbc_hz(leeson: dict[str, Any], offset_hz: float) -> float:
    f0 = max(1.0, float(leeson.get("f0Hz", 1.0e9)))
    q_l = max(1.0, float(leeson.get("qLoaded", 50.0)))
    floor_dbc = float(leeson.get("noiseFloorDbcHz", -155.0))
    fc = max(1.0, float(leeson.get("flickerCornerHz", 1e4)))
    fm = max(1.0, float(offset_hz))
    f_res = f0 / (2.0 * q_l)
    # Leeson formula: L(fm) = 10*log10( 0.5 * 10^(floor/10) * (1 + (f0/(2*Q*fm))^2) * (1 + fc/fm) )
    floor_lin = db_to_lin_pow(floor_dbc)
    s_phi = floor_lin * (1.0 + (f_res / fm) ** 2) * (1.0 + fc / fm)
    return 10.0 * math.log10(max(s_phi, 1e-30))


def eval_source_phase_noise_dbc_hz(
    params: dict[str, Any],
    offset_hz: float,
    csv_points: list[tuple[float, float]] | None = None,
) -> float:
    """Evaluate single-sideband phase noise L(f_offset) in dBc/Hz using log-log interpolation."""
    fm = max(1.0, float(offset_hz))
    if params.get("leeson"):
        return eval_leeson_dbc_hz(params["leeson"], fm)

    raw_pts = csv_points if csv_points else params.get("phaseNoise")
    if not raw_pts:
        # Reasonable default synthesized LO phase noise mask
        raw_pts = [
            [1e3, -82.0],
            [10e3, -102.0],
            [100e3, -118.0],
            [1e6, -136.0],
            [10e6, -150.0],
        ]

    pts = sorted([(float(x), float(y)) for x, y in raw_pts if float(x) > 0], key=lambda p: p[0])
    if not pts:
        return -150.0
    xs = np.log10(np.array([p[0] for p in pts], dtype=float))
    ys = np.array([p[1] for p in pts], dtype=float)
    x_q = math.log10(fm)
    return float(np.interp(x_q, xs, ys))


def coherent_transfer_factor(
    lineage: tuple[SourcePathTerm, ...],
    source_id: str,
    offset_hz: float,
) -> float:
    """
    Exact coherent phase-noise transfer magnitude squared |sum_k m_k * exp(-j*2*pi*f_off*tau_k)|^2.
    For homodyne radar with TX (+1, tau_1) and RX LO (-1, tau_2), this yields:
      |e^{-j*2*pi*f*tau_1} - e^{-j*2*pi*f*tau_2}|^2 = 4 * sin^2(pi * f * |tau_1 - tau_2|).
    """
    h = complex(0.0, 0.0)
    for term in lineage:
        if term.source_id == source_id:
            phase = -2.0 * math.pi * offset_hz * term.delay_s
            h += term.mult * complex(math.cos(phase), math.sin(phase))
    return abs(h) ** 2


def eval_coherent_phase_noise_dbc_hz(
    tone: Tone,
    source_pn_evals: dict[str, Any],
    offset_hz: float,
    residual_pn_lin: float = 0.0,
) -> float:
    """Combine coherent phase-noise contributions across all originating sources for a tone."""
    src_ids = sorted({t.source_id for t in tone.lineage})
    total_lin = max(0.0, residual_pn_lin)
    for sid in src_ids:
        tf = coherent_transfer_factor(tone.lineage, sid, offset_hz)
        if tf <= 0.0:
            continue
        pn_fn = source_pn_evals.get(sid)
        if pn_fn is None:
            continue
        l_src_lin = db_to_lin_pow(pn_fn(offset_hz))
        total_lin += l_src_lin * tf
    return lin_pow_to_db(max(total_lin, 1e-22))


def integrate_phase_jitter(
    offsets_hz: list[float],
    dbc_hz_vals: list[float],
    carrier_freq_hz: float,
) -> dict[str, float]:
    """
    Integrate L(f) over the offset range -> RMS phase & timing jitter. Between points L(f) is a
    straight line in dB versus log(f), i.e. a power law, which is integrated in closed form.
    """
    if len(offsets_hz) < 2 or len(offsets_hz) != len(dbc_hz_vals):
        return {"rmsRad": 0.0, "rmsDeg": 0.0, "rmsSeconds": 0.0}
    f_arr = np.array(offsets_hz, dtype=float)
    l_arr = 10.0 ** (np.array(dbc_hz_vals, dtype=float) / 10.0)
    # Integrated phase variance = 2 * integral L(f) df
    area = 0.0
    for f1, f2, l1, l2 in zip(f_arr[:-1], f_arr[1:], l_arr[:-1], l_arr[1:]):
        if f1 <= 0.0 or f2 <= f1 or l1 <= 0.0 or l2 <= 0.0:
            continue
        ratio = math.log(f2 / f1)
        slope = math.log(l2 / l1) / ratio + 1.0  # exponent of f after integration
        area += l1 * f1 * (ratio if abs(slope) < 1e-9 else math.expm1(slope * ratio) / slope)
    area *= 2.0
    rms_rad = math.sqrt(max(area, 0.0))
    rms_deg = math.degrees(rms_rad)
    rms_s = rms_rad / (2.0 * math.pi * max(carrier_freq_hz, 1.0))
    return {"rmsRad": rms_rad, "rmsDeg": rms_deg, "rmsSeconds": rms_s}


def compute_reciprocal_mixing_noise_dbm_hz(
    blocker_tones: list[Tone],
    lo_freq_hz: float,
    conversion_loss_db: float,
    lo_pn_fn: Any,
    desired_rf_freq_hz: float | None = None,
) -> float:
    """
    Compute mixer IF noise density (dBm/Hz) produced by reciprocal mixing of off-channel
    RF blockers against the LO phase-noise skirt:
      N_recip(dBm/Hz) = P_blocker(dBm) - CL(dB) + L_LO(|f_blocker - f_desired|)(dBc/Hz)
    """
    total_w_hz = 0.0
    for b in blocker_tones:
        delta_f = abs(b.freq_hz - desired_rf_freq_hz) if desired_rf_freq_hz else abs(b.freq_hz - lo_freq_hz)
        if delta_f < 10.0:
            continue
        l_dbc = lo_pn_fn(delta_f)
        n_dbm_hz = b.power_dbm - conversion_loss_db + l_dbc
        total_w_hz += 10.0 ** ((n_dbm_hz - 30.0) / 10.0)
    return watts_to_dbm(total_w_hz) if total_w_hz > 0 else -300.0


def reciprocal_mixing_density_w_hz(
    rf_tones: list[Tone],
    lo_tone: Tone,
    conversion_loss_db: float,
    source_pn_evals: dict[str, Any],
    if_freq_hz: float,
) -> float:
    """
    LO phase noise carried onto every RF tone, as noise density (W/Hz) at one IF frequency.

    Each RF tone converts to |f_RF +/- f_LO| with a skirt around it. No tone has to be singled out
    as "wanted": a strong blocker raises the floor at the wanted IF whatever the levels are. RF
    tones that share an oscillator with the LO keep their range-correlation cancellation.
    """
    lo_sources = {term.source_id for term in lo_tone.lineage}
    gain = db_to_lin_pow(-conversion_loss_db)
    total = 0.0
    for t in rf_tones:
        for sign in (-1.0, 1.0):
            offset = abs(if_freq_hz - abs(t.freq_hz + sign * lo_tone.freq_hz))
            if offset < 10.0 or offset > 0.5 * lo_tone.freq_hz:
                continue  # the product itself, or far outside the skirt
            product = merge_lineage(t.lineage, 1.0, lo_tone.lineage, sign)
            for sid in lo_sources:
                pn_fn = source_pn_evals.get(sid)
                if pn_fn is None:
                    continue
                total += t.power_w * gain * db_to_lin_pow(pn_fn(offset)) * coherent_transfer_factor(product, sid, offset)
    return total
