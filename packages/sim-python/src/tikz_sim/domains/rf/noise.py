"""Network noise including what mixers do to it: conversion from both sidebands, excess and LO noise."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable

import numpy as np

from .models import BOLTZMANN_K, NOISE_REF_TEMP_K, RfNetlist, Tone, db_to_lin_pow, tone_bucket_hz
from .phase_noise import reciprocal_mixing_density_w_hz
from .sparam import GlobalNetworkMatrix, solve_noise_cov
from .topology import port_links, reachable_entries

MAX_SKIRT_TONES = 16


@dataclass
class MixerNoiseState:
    """Operating point of one driven mixer."""

    lo_tone: Tone
    rf_tones: list[Tone]
    conversion_loss_db: float  # including compression
    noise_figure_db: float  # single sideband
    image_rejection_db: float = 0.0


class NoiseSolver:
    """
    Noise covariance at any frequency. A linear solve alone cannot move noise between frequencies,
    so every mixer IF port gets an extra source: noise arriving at its RF port at f_LO +/- f_IF
    times the conversion gain, the mixer's own excess noise, and reciprocal mixing.
    """

    def __init__(
        self,
        netlist: RfNetlist,
        get_net: Callable[[float], GlobalNetworkMatrix],
        mixers: dict[str, MixerNoiseState],
        source_pn_evals: dict[str, Any],
    ) -> None:
        self._get_net = get_net
        self._mixers = mixers
        self._pn = source_pn_evals
        self._kt = BOLTZMANN_K * netlist.temperature_k
        self._cache: dict[tuple[int, frozenset[str]], tuple[GlobalNetworkMatrix, np.ndarray, np.ndarray]] = {}
        # Mixers whose output can reach each mixer's RF port: only those matter when recursing.
        links = port_links(netlist)
        self._upstream: dict[str, frozenset[str]] = {m: frozenset() for m in mixers}
        for src in mixers:
            for node_id, role in reachable_entries(netlist, links, (src, "if"), through_mixers=True):
                if node_id in mixers and role == "rf" and node_id != src:
                    self._upstream[node_id] |= {src}

    def solve(self, freq_hz: float, active: frozenset[str] | None = None) -> tuple[GlobalNetworkMatrix, np.ndarray, np.ndarray]:
        """(network, incident covariance C_a, outgoing covariance C_b) in W/Hz at freq_hz."""
        active = frozenset(self._mixers) if active is None else active
        freq_hz = max(freq_hz, 1.0)
        key = (tone_bucket_hz(freq_hz, tol_hz=10.0), active)
        if key not in self._cache:
            net = self._get_net(freq_hz)
            c_s = net.c_s
            if active:
                c_s = c_s.copy()
                for node_id in active:
                    i_if = net.port_index[(node_id, "if")]
                    c_s[i_if, :] = 0.0
                    c_s[:, i_if] = 0.0
                    c_s[i_if, i_if] = self._mixer_output(node_id, freq_hz, net, active)
            self._cache[key] = (net, *solve_noise_cov(net, c_s))
        return self._cache[key]

    def _mixer_output(self, node_id: str, f_if: float, net: GlobalNetworkMatrix, active: frozenset[str]) -> float:
        st = self._mixers[node_id]
        gain = db_to_lin_pow(-st.conversion_loss_db)
        f_lo = st.lo_tone.freq_hz
        # Same rule as the tones: with RF below LO, the difference product is the rejected one.
        lower = gain * db_to_lin_pow(-st.image_rejection_db) if f_if < f_lo else gain
        upstream = self._upstream[node_id] & (active - {node_id})
        converted = 0.0
        for f_rf, g in ((f_lo + f_if, gain), (abs(f_lo - f_if), lower)):
            net_rf, c_a, _c_b = self.solve(f_rf, upstream)
            i_rf = net_rf.port_index[(node_id, "rf")]
            converted += g * max(float(c_a[i_rf, i_rf].real), 0.0)
        # The noise figure fixes the total output with all ports at T0; what the terminations
        # already contribute (both sidebands and leakage) is taken off to leave the mixer's own.
        i_if = net.port_index[(node_id, "if")]
        kt0 = BOLTZMANN_K * NOISE_REF_TEMP_K
        terminations = kt0 * (gain + lower) + kt0 * float(np.sum(np.abs(net.s_blk[i_if, :]) ** 2))
        own = max(0.0, kt0 * gain * db_to_lin_pow(st.noise_figure_db) - terminations)
        return converted + own + self.reciprocal_w_hz(node_id, f_if)

    def reciprocal_w_hz(self, node_id: str, f_if: float) -> float:
        st = self._mixers[node_id]
        strongest = sorted(st.rf_tones, key=lambda t: t.power_w, reverse=True)[:MAX_SKIRT_TONES]
        return reciprocal_mixing_density_w_hz(strongest, st.lo_tone, st.conversion_loss_db, self._pn, f_if)

    def incident_w_hz(self, port: tuple[str, str], freq_hz: float) -> float | None:
        net, c_a, _c_b = self.solve(freq_hz)
        i = net.port_index.get(port)
        return None if i is None else float(c_a[i, i].real)

    def outgoing_w_hz(self, port: tuple[str, str], freq_hz: float) -> float | None:
        net, _c_a, c_b = self.solve(freq_hz)
        i = net.port_index.get(port)
        return None if i is None else float(c_b[i, i].real)
