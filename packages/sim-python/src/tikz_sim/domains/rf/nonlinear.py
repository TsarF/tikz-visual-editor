"""Nonlinear amplifier compression (Rapp AM-AM / AM-PM), harmonics, and IM2/IM3 spurs."""

from __future__ import annotations

import cmath
import math
from functools import lru_cache
from typing import Any

from .models import (
    Tone,
    combine_tones,
    db_to_lin_mag,
    db_to_lin_pow,
    dbm_to_wave_amp,
    lin_pow_to_db,
    merge_lineage,
    positive_frequency,
    watts_to_dbm,
)


@lru_cache(maxsize=256)
def rapp_exponent(p1db_out_dbm: float, psat_dbm: float) -> float:
    """
    Rapp smoothness p for which gain is compressed by exactly 1 dB at the datasheet P1dB:
    solves 1 + r^(2p) = 10^(p/10) with r^2 = 10^((P1dB + 1 - Psat) / 10).
    """
    r2 = 10.0 ** ((p1db_out_dbm + 1.0 - psat_dbm) / 10.0)
    lo, hi = 1e-3, 50.0
    for _ in range(80):
        mid = 0.5 * (lo + hi)
        if 1.0 + r2 ** mid > 10.0 ** (mid / 10.0):
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def psat_from_rapp(p1db_out_dbm: float, rapp_p: float) -> float:
    """Psat implied by P1dB and a given Rapp smoothness (inverse of rapp_exponent)."""
    p = max(0.5, min(rapp_p, 8.0))
    return p1db_out_dbm + 1.0 - (10.0 / p) * math.log10(10.0 ** (p / 10.0) - 1.0)


def compute_rapp_compression(
    p_in_total_w: float,
    gain_db: float,
    p1db_out_dbm: float,
    psat_dbm: float,
    rapp_p: float | None = None,
    am_pm_deg_per_db: float = 0.0,
) -> tuple[float, float, float]:
    """
    Compute effective large-signal power gain compression using the smooth Rapp model.
    The smoothness is derived so compression is exactly 1 dB at P1dB; pass rapp_p to override it.
    Returns (effective_voltage_gain_ratio, compression_db, am_pm_phase_rad).
    """
    g0_pow = db_to_lin_pow(gain_db)
    p_lin_out_w = p_in_total_w * g0_pow
    if p_lin_out_w <= 1e-30:
        return math.sqrt(g0_pow), 0.0, 0.0

    # Ensure Psat >= P1dB
    psat_eff_dbm = max(psat_dbm, p1db_out_dbm + 0.5)
    v_sat = dbm_to_wave_amp(psat_eff_dbm)
    v_lin = math.sqrt(p_lin_out_w)

    p = rapp_exponent(p1db_out_dbm, psat_eff_dbm) if rapp_p is None else max(0.5, min(rapp_p, 8.0))
    ratio = v_lin / max(v_sat, 1e-15)
    denom = (1.0 + (ratio ** (2.0 * p))) ** (1.0 / (2.0 * p))
    v_out = v_lin / denom
    comp_ratio = v_out / v_lin
    comp_db = max(0.0, -20.0 * math.log10(max(comp_ratio, 1e-12)))
    am_pm_rad = math.radians(am_pm_deg_per_db * comp_db)
    return math.sqrt(g0_pow) * comp_ratio, comp_db, am_pm_rad


def process_amp_nonlinear(
    input_tones: list[Tone],
    params: dict[str, Any],
    max_harmonic_order: int = 3,
    max_im_order: int = 3,
    floor_dbm: float = -140.0,
    node_id: str = "amp",
) -> tuple[list[Tone], dict[str, Any]]:
    """
    Apply multi-tone RMS-driven Rapp AM-AM/AM-PM compression and generate
    harmonics (2f, 3f, ...) & intermodulation products (IM2, IM3) calibrated to
    datasheet OIP2 / OIP3.

    P1dB and Psat fix the Rapp curve. `rappP` is only used to estimate Psat when that is missing.
    Products carry the phase of the tones that made them (2*phi, 2*phi1 - phi2, ...); third-order
    ones are in antiphase because the cubic term of a compressing amplifier is negative.
    """
    gain_db = float(params.get("gainDb", 15.0))
    p1db_out_dbm = float(params.get("p1dbOutDbm", 20.0))
    if params.get("psatDbm") is not None:
        psat_dbm = float(params["psatDbm"])
    elif params.get("rappP") is not None:
        psat_dbm = psat_from_rapp(p1db_out_dbm, float(params["rappP"]))
    else:
        psat_dbm = p1db_out_dbm + 2.0
    oip3_dbm = float(params.get("oip3Dbm", p1db_out_dbm + 10.0))
    oip2_dbm = float(params.get("oip2Dbm", oip3_dbm + 14.0))
    am_pm_deg_per_db = float(params.get("amPmDegPerDb", 0.0))
    delay_s = float(params.get("delayS", 0.0))

    p_in_total_w = sum(t.power_w for t in input_tones)
    g0_mag = db_to_lin_mag(gain_db)
    g_eff_mag, comp_db, am_pm_rad = compute_rapp_compression(
        p_in_total_w=p_in_total_w,
        gain_db=gain_db,
        p1db_out_dbm=p1db_out_dbm,
        psat_dbm=psat_dbm,
        am_pm_deg_per_db=am_pm_deg_per_db,
    )
    comp_factor = (g_eff_mag / g0_mag) * complex(math.cos(am_pm_rad), math.sin(am_pm_rad))

    def product_wave(p_dbm: float, phase_rad: float, f_signed_hz: float) -> complex:
        return cmath.rect(dbm_to_wave_amp(p_dbm), phase_rad - 2.0 * math.pi * f_signed_hz * delay_s)

    out_tones: list[Tone] = []
    # Fundamental / existing tones scaled by gain & shared multi-tone compression
    for t in input_tones:
        out_wave = t.wave * g0_mag * comp_factor * cmath.exp(-2j * math.pi * t.freq_hz * delay_s)
        out_tones.append(
            Tone(
                freq_hz=t.freq_hz,
                wave=out_wave,
                category=t.category,
                provenance=t.provenance or f"{node_id} fundamental",
                lineage=t.with_shift(delay_s),
            )
        )

    # Sort strongest input tones to limit combinatorial spur explosion
    strong = sorted([t for t in input_tones if t.power_dbm >= floor_dbm + 10.0], key=lambda t: t.power_w, reverse=True)[:10]

    # Harmonics from OIP2 / OIP3 (linear-extrapolated small-signal intercept model with compression clamping)
    if max_harmonic_order >= 2:
        for t in strong:
            p_out_fund_dbm = t.power_dbm + gain_db - comp_db
            if p_out_fund_dbm < floor_dbm + 5.0:
                continue
            # 2nd harmonic: P_H2 = 2*P_out - OIP2 - 6 dB (classic 6 dB offset vs IM2)
            p_h2_dbm = min(psat_dbm - 6.0, 2.0 * p_out_fund_dbm - oip2_dbm - 6.0)
            if p_h2_dbm >= floor_dbm and t.freq_hz > 0:
                out_tones.append(
                    Tone(
                        freq_hz=2.0 * t.freq_hz,
                        wave=product_wave(p_h2_dbm, 2.0 * cmath.phase(t.wave), 2.0 * t.freq_hz),
                        category="harmonic",
                        provenance=f"{node_id} 2×{t.freq_hz/1e6:.3f}MHz",
                        lineage=merge_lineage(t.with_shift(delay_s), 2.0, (), 0.0),
                    )
                )
            # 3rd harmonic: P_H3 = 3*P_out - 2*OIP3 - 9.54 dB
            if max_harmonic_order >= 3 and t.freq_hz > 0:
                p_h3_dbm = min(psat_dbm - 9.5, 3.0 * p_out_fund_dbm - 2.0 * oip3_dbm - 9.542)
                if p_h3_dbm >= floor_dbm:
                    out_tones.append(
                        Tone(
                            freq_hz=3.0 * t.freq_hz,
                            wave=product_wave(p_h3_dbm, 3.0 * cmath.phase(t.wave) + math.pi, 3.0 * t.freq_hz),
                            category="harmonic",
                            provenance=f"{node_id} 3×{t.freq_hz/1e6:.3f}MHz",
                            lineage=merge_lineage(t.with_shift(delay_s), 3.0, (), 0.0),
                        )
                    )

    # Intermodulation products (IM2 and IM3)
    if max_im_order >= 2 and len(strong) >= 2:
        for i in range(len(strong)):
            for j in range(i + 1, len(strong)):
                t1, t2 = strong[i], strong[j]
                p1_out = t1.power_dbm + gain_db - comp_db
                p2_out = t2.power_dbm + gain_db - comp_db
                # IM2: f1 + f2 and |f1 - f2|
                p_im2 = min(psat_dbm - 6.0, p1_out + p2_out - oip2_dbm)
                if p_im2 >= floor_dbm:
                    for sgn, f_signed, label in (
                        (1.0, t1.freq_hz + t2.freq_hz, "f1+f2"),
                        (-1.0, t1.freq_hz - t2.freq_hz, "|f1-f2|"),
                    ):
                        if f_signed != 0:
                            f_im, w_im, lineage = positive_frequency(
                                f_signed,
                                product_wave(p_im2, cmath.phase(t1.wave) + sgn * cmath.phase(t2.wave), f_signed),
                                merge_lineage(t1.with_shift(delay_s), 1.0, t2.with_shift(delay_s), sgn),
                            )
                            out_tones.append(
                                Tone(
                                    freq_hz=f_im,
                                    wave=w_im,
                                    category="im",
                                    provenance=f"{node_id} IM2 ({label})",
                                    lineage=lineage,
                                )
                            )
                # IM3: exact +3 dB/dB slope: P_IM3(2f1-f2) = 2*P1_out + P2_out - 2*OIP3
                if max_im_order >= 3:
                    candidates = (
                        (2.0, -1.0, 2.0 * t1.freq_hz - t2.freq_hz, 2.0 * p1_out + p2_out - 2.0 * oip3_dbm, "2f1-f2"),
                        (-1.0, 2.0, 2.0 * t2.freq_hz - t1.freq_hz, 2.0 * p2_out + p1_out - 2.0 * oip3_dbm, "2f2-f1"),
                        (2.0, 1.0, 2.0 * t1.freq_hz + t2.freq_hz, 2.0 * p1_out + p2_out - 2.0 * oip3_dbm, "2f1+f2"),
                        (1.0, 2.0, 2.0 * t2.freq_hz + t1.freq_hz, 2.0 * p2_out + p1_out - 2.0 * oip3_dbm, "2f2+f1"),
                    )
                    for m1, m2, f_signed, p_im3_raw, label in candidates:
                        # Clamp only when deeply compressed well past saturation
                        p_im3 = min(psat_dbm - 6.0, p_im3_raw) if comp_db > 3.0 else p_im3_raw
                        if f_signed != 0 and p_im3 >= floor_dbm:
                            f_im, w_im, lineage = positive_frequency(
                                f_signed,
                                product_wave(
                                    p_im3,
                                    m1 * cmath.phase(t1.wave) + m2 * cmath.phase(t2.wave) + math.pi,
                                    f_signed,
                                ),
                                merge_lineage(t1.with_shift(delay_s), m1, t2.with_shift(delay_s), m2),
                            )
                            out_tones.append(
                                Tone(
                                    freq_hz=f_im,
                                    wave=w_im,
                                    category="im",
                                    provenance=f"{node_id} IM3 ({label})",
                                    lineage=lineage,
                                )
                            )

    metrics = {
        "pInTotalDbm": watts_to_dbm(p_in_total_w) if p_in_total_w > 0 else -300.0,
        "gainSmallSignalDb": gain_db,
        "gainEffectiveDb": gain_db - comp_db,
        "compressionDb": comp_db,
        "amPmDeg": math.degrees(am_pm_rad),
        "p1dbOutDbm": p1db_out_dbm,
        "oip3Dbm": oip3_dbm,
        "psatDbm": psat_dbm,
        "compressed": comp_db >= 1.0,
    }
    return combine_tones(out_tones, floor_dbm=floor_dbm), metrics
