"""3-port RF mixer model: MxN spur table (Mini-Circuits style), LO drive sensitivity, isolation & image rejection."""

from __future__ import annotations

import math
from typing import Any

import numpy as np

from .models import (
    Tone,
    combine_tones,
    db_to_lin_mag,
    dbm_to_wave_amp,
    merge_lineage,
    return_loss_db_to_gamma,
    watts_to_dbm,
)


def eval_mixer_s_matrix(params: dict[str, Any]) -> np.ndarray:
    """
    Build 3x3 S-matrix ordered [rf, lo, if] encoding port return losses,
    LO-RF, LO-IF, and RF-IF isolations.
    """
    s_rf = return_loss_db_to_gamma(float(params.get("rfReturnLossDb", 12.0)))
    s_lo = return_loss_db_to_gamma(float(params.get("loReturnLossDb", 12.0)))
    s_if = return_loss_db_to_gamma(float(params.get("ifReturnLossDb", 14.0)))

    lo_rf = db_to_lin_mag(-abs(float(params.get("loToRfIsolationDb", 34.0))))
    lo_if = db_to_lin_mag(-abs(float(params.get("loToIfIsolationDb", 28.0))))
    rf_if = db_to_lin_mag(-abs(float(params.get("rfToIfIsolationDb", 25.0))))

    return np.array(
        [
            [s_rf, lo_rf, rf_if],
            [lo_rf, s_lo, lo_if],
            [rf_if, lo_if, s_if],
        ],
        dtype=np.complex128,
    )


def compute_effective_conversion_loss(params: dict[str, Any], lo_power_dbm: float) -> tuple[float, bool]:
    """Adjust mixer conversion loss based on LO drive offset from nominal."""
    cl_nom = float(params.get("conversionLossDb", 6.5))
    lo_nom = float(params.get("loDriveNominalDbm", 7.0))
    lo_min = float(params.get("loDriveMinDbm", lo_nom - 3.0))
    lo_sens = float(params.get("loDriveSensitivityDbPerDb", 0.5))

    penalty = 0.0
    lo_low = lo_power_dbm < lo_min
    if lo_power_dbm < lo_nom:
        penalty = max(0.0, (lo_nom - lo_power_dbm) * lo_sens)
        penalty = min(penalty, 25.0)
    return cl_nom + penalty, lo_low


def process_mixer_mixing(
    rf_tones: list[Tone],
    lo_tones: list[Tone],
    params: dict[str, Any],
    max_m: int = 3,
    max_n: int = 3,
    floor_dbm: float = -140.0,
    node_id: str = "mix",
) -> tuple[list[Tone], list[Tone], dict[str, Any]]:
    """
    Compute IF output tones and RF-port LO leakage from RF + LO incident tones.
    Returns (if_tones, rf_leak_tones, metrics).
    """
    if not lo_tones:
        return [], [], {"loPowerDbm": -300.0, "conversionLossDb": float(params.get("conversionLossDb", 6.5)), "loLow": True}

    primary_lo = max(lo_tones, key=lambda t: t.power_w)
    lo_power_dbm = primary_lo.power_dbm
    cl_db, lo_low = compute_effective_conversion_loss(params, lo_power_dbm)
    p1db_in_dbm = float(params.get("p1dbInDbm", 1.0))
    iip3_dbm = float(params.get("iip3Dbm", 14.0))
    iip2_dbm = float(params.get("iip2Dbm", 44.0))
    lo_to_rf_iso_db = abs(float(params.get("loToRfIsolationDb", 34.0)))
    lo_to_if_iso_db = abs(float(params.get("loToIfIsolationDb", 28.0)))
    rf_to_if_iso_db = abs(float(params.get("rfToIfIsolationDb", 25.0)))
    image_rej_db = max(0.0, float(params.get("imageRejectionDb", 0.0)))
    delay_s = float(params.get("delayS", 0.0))

    spur_cfg = params.get("spurTable") or {}
    spur_entries: dict[str, float] = spur_cfg.get("entries") or {}
    ref_rf_dbm = float(spur_cfg.get("refRfDbm", -10.0))

    # Multi-tone RF compression
    p_rf_tot_w = sum(t.power_w for t in rf_tones)
    p_rf_tot_dbm = watts_to_dbm(p_rf_tot_w) if p_rf_tot_w > 0 else -300.0
    comp_db = 0.0
    if p_rf_tot_dbm > p1db_in_dbm - 8.0:
        lin_ratio = (dbm_to_wave_amp(p_rf_tot_dbm) / max(dbm_to_wave_amp(p1db_in_dbm), 1e-15)) ** 2
        comp_db = 10.0 * math.log10(1.0 + 0.2589 * lin_ratio)

    if_tones: list[Tone] = []
    rf_leak_tones: list[Tone] = []

    # Direct LO leakage to IF and RF ports
    for lo_t in sorted(lo_tones, key=lambda t: t.power_w, reverse=True)[:4]:
        p_lo_if = lo_t.power_dbm - lo_to_if_iso_db
        if p_lo_if >= floor_dbm:
            if_tones.append(
                Tone(
                    freq_hz=lo_t.freq_hz,
                    wave=dbm_to_wave_amp(p_lo_if) * np.exp(1j * np.angle(lo_t.wave)),
                    category="lo_leak",
                    provenance=f"{node_id} LO→IF leak",
                    lineage=lo_t.with_shift(delay_s),
                )
            )
        p_lo_rf = lo_t.power_dbm - lo_to_rf_iso_db
        if p_lo_rf >= floor_dbm:
            rf_leak_tones.append(
                Tone(
                    freq_hz=lo_t.freq_hz,
                    wave=dbm_to_wave_amp(p_lo_rf) * np.exp(1j * np.angle(lo_t.wave)),
                    category="lo_leak",
                    provenance=f"{node_id} LO→RF leak",
                    lineage=lo_t.with_shift(delay_s),
                )
            )

    # Separate RF tones: always run 1x1 fundamental mixing for every tone above floor
    # (so weak radar returns are never dropped behind stronger leaked TX/LO spurs),
    # while capping higher-order MxN spurs (m > 1 or n > 1) to the top 8 strongest RF tones.
    all_rf_above_floor = sorted(
        [t for t in rf_tones if t.power_dbm >= floor_dbm],
        key=lambda t: t.power_w,
        reverse=True,
    )
    strong_rf = [t for t in all_rf_above_floor if t.power_dbm >= floor_dbm + 6.0][:8]
    strong_rf_ids = {id(t) for t in strong_rf}

    # Direct RF->IF feedthrough leakage (kept for standalone mixer calls; filtered in solver when S-matrix handles it)
    for rf_t in strong_rf:
        p_rf_if = rf_t.power_dbm - rf_to_if_iso_db
        if p_rf_if >= floor_dbm:
            if_tones.append(
                Tone(
                    freq_hz=rf_t.freq_hz,
                    wave=dbm_to_wave_amp(p_rf_if) * np.exp(1j * np.angle(rf_t.wave)),
                    category="mixer_spur",
                    provenance=f"{node_id} RF→IF leak (1×0)",
                    lineage=rf_t.with_shift(delay_s),
                )
            )

    # MxN mixing products: |m * f_RF +/- n * f_LO|
    for rf_t in all_rf_above_floor:
        rf_p = rf_t.power_dbm
        desired_if_dbm = rf_p - cl_db - comp_db
        is_strong_for_spurs = id(rf_t) in strong_rf_ids
        if not is_strong_for_spurs and desired_if_dbm < floor_dbm:
            continue
        m_limit = max_m if is_strong_for_spurs else 1
        n_limit = max_n if is_strong_for_spurs else 1
        for m in range(1, m_limit + 1):
            for n in range(1, n_limit + 1):
                key = f"{m},{n}"
                if m == 1 and n == 1:
                    spur_p_dbm = desired_if_dbm
                    base_cat = "fundamental"
                elif key in spur_entries:
                    # Mini-Circuits spur table entry is dBc relative to desired 1x1 IF at refRfDbm
                    rel_dbc = float(spur_entries[key])
                    # RF drive scaling: each extra order of m shifts spur relative to desired by +1 dB/dB
                    rf_drive_scale = (m - 1) * (rf_p - ref_rf_dbm)
                    spur_p_dbm = desired_if_dbm + rel_dbc + rf_drive_scale
                    base_cat = "mixer_spur"
                else:
                    # Fallback from IIP2 / IIP3 order estimates
                    if m + n == 2:
                        spur_p_dbm = desired_if_dbm - 40.0
                    elif m == 2 and n == 1:
                        spur_p_dbm = desired_if_dbm - max(0.0, iip2_dbm - rf_p)
                    elif m == 3 and n == 1:
                        spur_p_dbm = desired_if_dbm - 2.0 * max(0.0, iip3_dbm - rf_p)
                    else:
                        spur_p_dbm = desired_if_dbm - (18.0 * (m + n - 1))
                    base_cat = "mixer_spur"

                if spur_p_dbm < floor_dbm:
                    continue

                f_sum = m * rf_t.freq_hz + n * primary_lo.freq_hz
                f_diff = abs(m * rf_t.freq_hz - n * primary_lo.freq_hz)
                phi_rf = float(np.angle(rf_t.wave))
                phi_lo = float(np.angle(primary_lo.wave))

                for sign, f_out, tag in ((1.0, f_sum, "+"), (-1.0, f_diff, "-")):
                    if f_out < 1.0:
                        continue
                    out_p = spur_p_dbm
                    cat = base_cat
                    if m == 1 and n == 1 and image_rej_db > 0 and sign < 0 and rf_t.freq_hz < primary_lo.freq_hz:
                        out_p -= image_rej_db
                        cat = "image"
                    if out_p < floor_dbm:
                        continue
                    phi_out = m * phi_rf + sign * n * phi_lo
                    lineage = merge_lineage(
                        rf_t.with_shift(delay_s),
                        float(m),
                        primary_lo.with_shift(delay_s),
                        sign * float(n),
                    )
                    if_tones.append(
                        Tone(
                            freq_hz=f_out,
                            wave=dbm_to_wave_amp(out_p) * complex(math.cos(phi_out), math.sin(phi_out)),
                            category=cat,
                            provenance=f"{node_id} {m}×RF{tag}{n}×LO",
                            lineage=lineage,
                        )
                    )

    metrics = {
        "loPowerDbm": lo_power_dbm,
        "rfPowerTotalDbm": p_rf_tot_dbm,
        "conversionLossDb": cl_db,
        "compressionDb": comp_db,
        "loLow": lo_low,
        "compressed": comp_db >= 1.0,
    }
    return combine_tones(if_tones, floor_dbm=floor_dbm), combine_tones(rf_leak_tones, floor_dbm=floor_dbm), metrics
