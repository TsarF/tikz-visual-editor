"""Wireless Friis free-space, FMCW radar point-target and antenna-leakage channel links."""

from __future__ import annotations

import math
from typing import Any

from .chirp import tone_slope_hz_per_s
from .models import (
    SPEED_OF_LIGHT,
    Tone,
    combine_tones,
    db_to_lin_mag,
    positive_frequency,
    watts_to_dbm,
)


def _delayed_tone(
    t: Tone, path_gain_db: float, tau_s: float, doppler_hz: float, slope_hz_per_s: float, provenance: str
) -> Tone:
    """
    Tone as received after tau_s. The receiver sees what was transmitted tau_s ago, so a tone
    sweeping at S arrives S*tau below the one being sent now (above it for a down-chirp).
    """
    phase = -2.0 * math.pi * t.freq_hz * tau_s
    freq_hz, wave, lineage = positive_frequency(
        t.freq_hz - slope_hz_per_s * tau_s + doppler_hz,
        t.wave * db_to_lin_mag(path_gain_db) * complex(math.cos(phase), math.sin(phase)),
        t.with_shift(tau_s),
    )
    return Tone(freq_hz=max(1.0, freq_hz), wave=wave, category="wireless", provenance=provenance, lineage=lineage)


def compute_link_propagation(
    link: dict[str, Any],
    tx_tones: list[Tone],
    tx_gain_dbi: float,
    rx_gain_dbi: float,
    floor_dbm: float = -150.0,
    source_slopes: dict[str, float] | None = None,
) -> tuple[list[Tone], dict[str, Any]]:
    """
    Propagate tones across a named TX->RX wireless link:
    - 'friis': free-space path loss = (4*pi*d / lambda)^2
    - 'radar_target': monostatic/quasi-monostatic radar equation
        Pr/Pt = (Gt*Gr*lambda^2*sigma) / ((4*pi)^3 * R^4)
      plus round-trip delay tau = 2R/c and Doppler f_d = 2v/lambda (v > 0 = closing).
    - 'isolation': direct TX->RX leakage, isolationDb below the TX port at every frequency. It is a
      port-to-port figure (|S21| of the antenna pair), so antenna gains are already part of it.
      distanceM is the length of the leakage path and sets its delay.

    Each tone arrives at f_tx - S*tau + f_d, where S is that tone's own slope, derived from its
    oscillator lineage and source_slopes (Hz/s per source). A fixed LO leaking to the antenna
    therefore gets no chirp offset. Coherent lineage is preserved with +tau delay. The reported
    beat |f_d - S*tau| is for the strongest TX tone against an undelayed copy of itself.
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
    primary_slope = tone_slope_hz_per_s(primary_tx, source_slopes)

    if mode == "radar_target":
        r_m = max(0.01, float(link.get("rangeM", 50.0)))
        rcs_m2 = max(1e-6, float(link.get("rcsM2", 1.0)))
        vel_mps = float(link.get("velocityMps", 0.0))

        tau_s = 2.0 * r_m / SPEED_OF_LIGHT
        doppler_hz = 2.0 * vel_mps / lam0

        num = (10.0 ** ((tx_gain_dbi + rx_gain_dbi) / 10.0)) * (lam0 ** 2) * rcs_m2
        den = ((4.0 * math.pi) ** 3) * (r_m ** 4)
        path_gain_db = 10.0 * math.log10(max(num / den, 1e-30)) - extra_loss_db

        for t in tx_tones:
            lam = SPEED_OF_LIGHT / max(t.freq_hz, 1.0)
            fd = 2.0 * vel_mps / lam
            num_t = (10.0 ** ((tx_gain_dbi + rx_gain_dbi) / 10.0)) * (lam ** 2) * rcs_m2
            pg_db = 10.0 * math.log10(max(num_t / den, 1e-30)) - extra_loss_db
            if t.power_dbm + pg_db >= floor_dbm:
                rx_tones.append(
                    _delayed_tone(t, pg_db, tau_s, fd, tone_slope_hz_per_s(t, source_slopes), f"radar({link_id}) R={r_m:.1f}m")
                )

        summary.update(
            {
                "rangeM": r_m,
                "rcsM2": rcs_m2,
                "velocityMps": vel_mps,
                "roundTripDelayS": tau_s,
                "dopplerHz": doppler_hz,
                "chirpSlopeHzPerS": primary_slope,
                "beatFreqHz": abs(doppler_hz - primary_slope * tau_s),
                "netPathGainDb": path_gain_db,
            }
        )
    elif mode == "isolation":
        path_gain_db = -abs(float(link.get("isolationDb", 40.0))) - extra_loss_db
        d_m = max(0.0, float(link.get("distanceM") or 0.0))
        tau_s = d_m / SPEED_OF_LIGHT
        for t in tx_tones:
            if t.power_dbm + path_gain_db >= floor_dbm:
                rx_tones.append(
                    _delayed_tone(t, path_gain_db, tau_s, 0.0, tone_slope_hz_per_s(t, source_slopes), f"leakage({link_id})")
                )
        summary.update(
            {
                "isolationDb": -path_gain_db,
                "distanceM": d_m,
                "delayS": tau_s,
                "chirpSlopeHzPerS": primary_slope,
                "beatFreqHz": abs(primary_slope * tau_s),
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
            if t.power_dbm + pg_db >= floor_dbm:
                rx_tones.append(
                    _delayed_tone(t, pg_db, tau_s, 0.0, tone_slope_hz_per_s(t, source_slopes), f"friis({link_id}) d={d_m:.1f}m")
                )

        summary.update(
            {
                "distanceM": d_m,
                "delayS": tau_s,
                "chirpSlopeHzPerS": primary_slope,
                "beatFreqHz": abs(primary_slope * tau_s),
                "fsplDb": fspl_db,
                "netPathGainDb": path_gain_db,
            }
        )

    summary["rxPowerDbm"] = primary_tx.power_dbm + float(summary["netPathGainDb"])
    return combine_tones(rx_tones, floor_dbm=floor_dbm), summary
