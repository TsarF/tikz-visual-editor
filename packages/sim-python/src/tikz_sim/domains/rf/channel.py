"""Wireless Friis free-space and FMCW radar point-target channel links."""

from __future__ import annotations

import math
from typing import Any

from .models import (
    SPEED_OF_LIGHT,
    Tone,
    combine_tones,
    db_to_lin_mag,
    watts_to_dbm,
)


def compute_link_propagation(
    link: dict[str, Any],
    tx_tones: list[Tone],
    tx_gain_dbi: float,
    rx_gain_dbi: float,
    floor_dbm: float = -150.0,
) -> tuple[list[Tone], dict[str, Any]]:
    """
    Propagate tones across a named TX->RX wireless link:
    - 'friis': free-space path loss = (4*pi*d / lambda)^2
    - 'radar_target': monostatic/quasi-monostatic radar equation
        Pr/Pt = (Gt*Gr*lambda^2*sigma) / ((4*pi)^3 * R^4)
      plus round-trip delay tau = 2R/c, Doppler f_d = 2v/lambda,
      and FMCW beat frequency shift f_beat = S*tau + f_d (applied as RF frequency offset
      while preserving coherent oscillator lineage with +tau delay!).
    """
    mode = str(link.get("mode", "friis"))
    extra_loss_db = float(link.get("extraLossDb", 0.0))
    link_id = str(link.get("id", "link"))

    rx_tones: list[Tone] = []
    summary: dict[str, Any] = {
        "id": link_id,
        "name": link.get("name", link_id),
        "mode": mode,
        "txNodeId": link.get("txNodeId"),
        "rxNodeId": link.get("rxNodeId"),
    }

    if not tx_tones:
        return [], summary

    primary_tx = max(tx_tones, key=lambda t: t.power_w)
    f0 = max(primary_tx.freq_hz, 1.0)
    lam0 = SPEED_OF_LIGHT / f0

    if mode == "radar_target":
        r_m = max(0.01, float(link.get("rangeM", 50.0)))
        rcs_m2 = max(1e-6, float(link.get("rcsM2", 1.0)))
        vel_mps = float(link.get("velocityMps", 0.0))
        chirp_slope = float(link.get("chirpSlopeHzPerS", 0.0))

        tau_s = 2.0 * r_m / SPEED_OF_LIGHT
        doppler_hz = 2.0 * vel_mps / lam0
        beat_shift_hz = chirp_slope * tau_s + doppler_hz

        num = (10.0 ** ((tx_gain_dbi + rx_gain_dbi) / 10.0)) * (lam0 ** 2) * rcs_m2
        den = ((4.0 * math.pi) ** 3) * (r_m ** 4)
        path_gain_db = 10.0 * math.log10(max(num / den, 1e-30)) - extra_loss_db

        for t in tx_tones:
            lam = SPEED_OF_LIGHT / max(t.freq_hz, 1.0)
            fd = 2.0 * vel_mps / lam
            f_shift = chirp_slope * tau_s + fd
            num_t = (10.0 ** ((tx_gain_dbi + rx_gain_dbi) / 10.0)) * (lam ** 2) * rcs_m2
            pg_db = 10.0 * math.log10(max(num_t / den, 1e-30)) - extra_loss_db
            w_rx = t.wave * db_to_lin_mag(pg_db) * complex(math.cos(-2.0 * math.pi * t.freq_hz * tau_s), math.sin(-2.0 * math.pi * t.freq_hz * tau_s))
            if watts_to_dbm(abs(w_rx) ** 2) >= floor_dbm:
                rx_tones.append(
                    Tone(
                        freq_hz=max(1.0, t.freq_hz - f_shift if chirp_slope > 0 else t.freq_hz + f_shift),
                        wave=w_rx,
                        category="wireless",
                        provenance=f"radar({link_id}) R={r_m:.1f}m",
                        lineage=t.with_shift(tau_s),
                    )
                )

        summary.update(
            {
                "rangeM": r_m,
                "rcsM2": rcs_m2,
                "velocityMps": vel_mps,
                "roundTripDelayS": tau_s,
                "dopplerHz": doppler_hz,
                "chirpSlopeHzPerS": chirp_slope,
                "beatFreqHz": abs(beat_shift_hz),
                "netPathGainDb": path_gain_db,
            }
        )
    else:
        d_m = max(0.01, float(link.get("distanceM", 10.0)))
        tau_s = d_m / SPEED_OF_LIGHT
        fspl_db = 20.0 * math.log10(4.0 * math.pi * d_m / lam0)
        path_gain_db = tx_gain_dbi + rx_gain_dbi - fspl_db - extra_loss_db

        for t in tx_tones:
            lam = SPEED_OF_LIGHT / max(t.freq_hz, 1.0)
            fspl_t = 20.0 * math.log10(4.0 * math.pi * d_m / lam)
            pg_db = tx_gain_dbi + rx_gain_dbi - fspl_t - extra_loss_db
            w_rx = t.wave * db_to_lin_mag(pg_db) * complex(math.cos(-2.0 * math.pi * t.freq_hz * tau_s), math.sin(-2.0 * math.pi * t.freq_hz * tau_s))
            if watts_to_dbm(abs(w_rx) ** 2) >= floor_dbm:
                rx_tones.append(
                    Tone(
                        freq_hz=t.freq_hz,
                        wave=w_rx,
                        category="wireless",
                        provenance=f"friis({link_id}) d={d_m:.1f}m",
                        lineage=t.with_shift(tau_s),
                    )
                )

        summary.update(
            {
                "distanceM": d_m,
                "delayS": tau_s,
                "fsplDb": fspl_db,
                "netPathGainDb": path_gain_db,
            }
        )

    return combine_tones(rx_tones, floor_dbm=floor_dbm), summary
