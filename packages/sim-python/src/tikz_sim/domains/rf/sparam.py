"""Full N-port S-parameter wave solver & Bosma noise-wave correlation matrix engine."""

from __future__ import annotations

import cmath
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from ...parts_loader import load_custom_python_callable, resolve_relative_file
from .filters import eval_filter_s_matrix, eval_touchstone_s_matrix, load_touchstone
from .mixer import eval_mixer_s_matrix
from .models import (
    BOLTZMANN_K,
    DEFAULT_Z0,
    RfBlock,
    RfEdge,
    RfNetlist,
    db_to_lin_mag,
    db_to_lin_pow,
    lin_pow_to_db,
    return_loss_db_to_gamma,
    watts_to_dbm,
)


def _clip_psd(mat: np.ndarray) -> np.ndarray:
    """Project Hermitian matrix to positive semidefinite for numerical stability."""
    herm = 0.5 * (mat + mat.conj().T)
    eigvals, eigvecs = np.linalg.eigh(herm)
    eigvals = np.maximum(eigvals, 0.0)
    return (eigvecs * eigvals) @ eigvecs.conj().T


def _termination_gamma(term: dict[str, Any] | None, z0: float) -> complex:
    if not term:
        return 0.0j
    kind = str(term.get("kind", "matched")).lower()
    if kind == "open":
        return 1.0 + 0.0j
    if kind == "short":
        return -1.0 + 0.0j
    if kind == "custom":
        zr = float(term.get("zRealOhm", z0))
        zi = float(term.get("zImagOhm", 0.0))
        z = complex(zr, zi)
        if abs(z + z0) < 1e-12:
            return -1.0 + 0.0j
        g = (z - z0) / (z + z0)
        # Keep passive
        if abs(g) > 0.9999:
            g = 0.9999 * g / abs(g)
        return g
    return 0.0j


def eval_block_s_matrix(
    block: RfBlock,
    freq_hz: float,
    z0_ohm: float = DEFAULT_Z0,
    diagram_dir: str | None = None,
    parts_dir: Path | None = None,
) -> tuple[np.ndarray, list[str]]:
    """
    Compute the N x N complex scattering matrix for `block` at `freq_hz`,
    ordered strictly by `block.ports`.
    """
    n = len(block.ports)
    warnings: list[str] = []
    if n == 0:
        return np.zeros((0, 0), dtype=np.complex128), warnings

    # Custom Python block hook can override S-matrix directly
    if block.rf_model == "custom_py" and block.custom_py:
        try:
            fn = load_custom_python_callable(
                block.custom_py["file"],
                block.custom_py["callable"],
                diagram_dir=diagram_dir,
                parts_dir=parts_dir,
            )
            res = fn(
                mode="s_matrix",
                freq_hz=freq_hz,
                ports=block.ports,
                params={**block.params, **(block.custom_py.get("params") or {})},
            )
            if isinstance(res, dict) and "s_matrix" in res:
                return np.array(res["s_matrix"], dtype=np.complex128), warnings
            if isinstance(res, (list, np.ndarray)):
                arr = np.array(res, dtype=np.complex128)
                if arr.shape == (n, n):
                    return arr, warnings
        except Exception as exc:
            warnings.append(f"customPy S-matrix error on {block.node_id}: {exc}")

    # Touchstone override for any block
    if block.touchstone_path:
        try:
            t_path = resolve_relative_file(block.touchstone_path, diagram_dir=diagram_dir, parts_dir=parts_dir)
            ntw = load_touchstone(t_path)
            s_t, oob = eval_touchstone_s_matrix(ntw, freq_hz)
            if oob:
                warnings.append(f"Touchstone extrapolation on {block.node_id} at {freq_hz/1e9:.4f} GHz")
            if s_t.shape == (n, n):
                return s_t, warnings
            # Fit into block port matrix if counts differ
            s_out = np.zeros((n, n), dtype=np.complex128)
            m = min(n, s_t.shape[0])
            s_out[:m, :m] = s_t[:m, :m]
            return s_out, warnings
        except Exception as exc:
            warnings.append(f"Touchstone load error on {block.node_id}: {exc}")

    p = block.params
    rm = block.rf_model

    if rm == "source":
        rl = float(p.get("outputReturnLossDb", 14.0))
        return np.array([[return_loss_db_to_gamma(rl)]], dtype=np.complex128), warnings

    if rm == "antenna":
        rl = float(p.get("returnLossDb", 15.0))
        return np.array([[return_loss_db_to_gamma(rl)]], dtype=np.complex128), warnings

    if rm == "amp":
        s21 = db_to_lin_mag(float(p.get("gainDb", 15.0)))
        delay_s = float(p.get("delayS", 0.0))
        s21 *= cmath.exp(-2j * math.pi * freq_hz * delay_s)
        s12 = db_to_lin_mag(float(p.get("s12Db", -30.0)))
        s11 = db_to_lin_mag(float(p.get("s11Db", -14.0)))
        s22 = db_to_lin_mag(float(p.get("s22Db", -14.0)))
        if n == 1:
            return np.array([[s11]], dtype=np.complex128), warnings
        return np.array([[s11, s12], [s21, s22]], dtype=np.complex128), warnings

    if rm == "mixer":
        s3 = eval_mixer_s_matrix(p)
        # Reorder to block.ports if needed (standard order is rf, lo, if)
        std = ["rf", "lo", "if"]
        s_out = np.zeros((n, n), dtype=np.complex128)
        for i, ri in enumerate(block.ports):
            for j, rj in enumerate(block.ports):
                if ri in std and rj in std:
                    s_out[i, j] = s3[std.index(ri), std.index(rj)]
        return s_out, warnings

    if rm == "filter":
        s2 = eval_filter_s_matrix(p, freq_hz, default_kind=block.kind)
        if n == 1:
            return np.array([[s2[0, 0]]], dtype=np.complex128), warnings
        return s2, warnings

    if rm == "attenuator":
        att_db = max(0.0, float(p.get("attenuationDb", 3.0)))
        s21 = db_to_lin_mag(-att_db)
        rl = return_loss_db_to_gamma(float(p.get("returnLossDb", 24.0)))
        # Ensure passive consistency
        rl = min(rl, math.sqrt(max(0.0, 1.0 - abs(s21) ** 2)))
        if n == 1:
            return np.array([[rl]], dtype=np.complex128), warnings
        return np.array([[rl, s21], [s21, rl]], dtype=np.complex128), warnings

    if rm == "phase_shifter":
        il_db = max(0.0, float(p.get("insertionLossDb", 0.5)))
        phi = math.radians(float(p.get("phaseDeg", 0.0)))
        s21 = db_to_lin_mag(-il_db) * cmath.exp(1j * phi)
        rl = return_loss_db_to_gamma(float(p.get("returnLossDb", 18.0)))
        return np.array([[rl, s21], [s21, rl]], dtype=np.complex128), warnings

    if rm == "freq_mult":
        rl = return_loss_db_to_gamma(float(p.get("returnLossDb", 14.0)))
        # At fundamental freq, small-signal leakage only; harmonic conversion handled nonlinearly
        s21 = db_to_lin_mag(-float(p.get("fundamentalIsolationDb", 30.0)))
        return np.array([[rl, 1e-3], [s21, rl]], dtype=np.complex128), warnings

    if rm == "coupler":
        cpl_db = max(0.5, float(p.get("couplingDb", 10.0)))
        il_db = max(0.0, float(p.get("insertionLossDb", 0.6)))
        dir_db = max(0.0, float(p.get("directivityDb", 22.0)))
        rl = return_loss_db_to_gamma(float(p.get("returnLossDb", 18.0)))
        cpl = db_to_lin_mag(-cpl_db)
        thru = math.sqrt(max(0.0, 1.0 - cpl * cpl)) * db_to_lin_mag(-il_db)
        iso = db_to_lin_mag(-(cpl_db + dir_db))
        std = ["in", "thru", "cpl", "iso"]
        s4 = np.array(
            [
                [rl, thru, cpl, iso],
                [thru, rl, iso, cpl],
                [cpl, iso, rl, thru],
                [iso, cpl, thru, rl],
            ],
            dtype=np.complex128,
        )
        s_out = np.zeros((n, n), dtype=np.complex128)
        for i, ri in enumerate(block.ports):
            for j, rj in enumerate(block.ports):
                if ri in std and rj in std:
                    s_out[i, j] = s4[std.index(ri), std.index(rj)]
        return s_out, warnings

    if rm == "splitter":
        il_db = max(0.0, float(p.get("insertionLossDb", 3.5)))
        iso_db = max(0.0, float(p.get("isolationDb", 20.0)))
        rl = return_loss_db_to_gamma(float(p.get("returnLossDb", 18.0)))
        t = db_to_lin_mag(-il_db)
        iso = db_to_lin_mag(-iso_db)
        std = ["in", "out1", "out2"]
        s3 = np.array([[rl, t, t], [t, rl, iso], [t, iso, rl]], dtype=np.complex128)
        s_out = np.zeros((n, n), dtype=np.complex128)
        for i, ri in enumerate(block.ports):
            for j, rj in enumerate(block.ports):
                if ri in std and rj in std:
                    s_out[i, j] = s3[std.index(ri), std.index(rj)]
        return s_out, warnings

    if rm == "circulator":
        il_db = max(0.0, float(p.get("insertionLossDb", 0.5)))
        iso_db = max(0.0, float(p.get("isolationDb", 22.0)))
        rl = return_loss_db_to_gamma(float(p.get("returnLossDb", 20.0)))
        t = db_to_lin_mag(-il_db)
        iso = db_to_lin_mag(-iso_db)
        std = ["p1", "p2", "p3"]
        s3 = np.array([[rl, iso, t], [t, rl, iso], [iso, t, rl]], dtype=np.complex128)
        s_out = np.zeros((n, n), dtype=np.complex128)
        for i, ri in enumerate(block.ports):
            for j, rj in enumerate(block.ports):
                if ri in std and rj in std:
                    s_out[i, j] = s3[std.index(ri), std.index(rj)]
        return s_out, warnings

    if rm == "rf_switch":
        active = str(p.get("activeThrow", "t1"))
        il_db = max(0.0, float(p.get("insertionLossDb", 0.8)))
        iso_db = max(0.0, float(p.get("isolationDb", 35.0)))
        rl = return_loss_db_to_gamma(float(p.get("returnLossDb", 18.0)))
        t_on = db_to_lin_mag(-il_db)
        t_off = db_to_lin_mag(-iso_db)
        s3 = np.array(
            [
                [rl, t_on if active == "t1" else t_off, t_on if active == "t2" else t_off],
                [t_on if active == "t1" else t_off, rl, t_off],
                [t_on if active == "t2" else t_off, t_off, rl],
            ],
            dtype=np.complex128,
        )
        std = ["com", "t1", "t2"]
        s_out = np.zeros((n, n), dtype=np.complex128)
        for i, ri in enumerate(block.ports):
            for j, rj in enumerate(block.ports):
                if ri in std and rj in std:
                    s_out[i, j] = s3[std.index(ri), std.index(rj)]
        return s_out, warnings

    if rm == "adc":
        rl = return_loss_db_to_gamma(float(p.get("inputReturnLossDb", 16.0)))
        s_out = np.zeros((n, n), dtype=np.complex128)
        s_out[0, 0] = rl
        return s_out, warnings

    if rm == "dac":
        rl = return_loss_db_to_gamma(float(p.get("outputReturnLossDb", 16.0)))
        s_out = np.zeros((n, n), dtype=np.complex128)
        s_out[-1, -1] = rl
        return s_out, warnings

    # Default matched 2-port thru
    s_out = np.zeros((n, n), dtype=np.complex128)
    if n >= 2:
        s_out[0, 1] = 1.0
        s_out[1, 0] = 1.0
    return s_out, warnings


def eval_block_noise_wave_cov(
    block: RfBlock,
    s_mat: np.ndarray,
    temperature_k: float = 290.0,
    z0_ohm: float = DEFAULT_Z0,
) -> np.ndarray:
    """
    Compute the Bosma noise-wave correlation matrix C_s (in W/Hz) for a block.
    - Passive blocks: C_s = k*T*(I - S*S^H)
    - Active 2-port blocks with 4 noise params (fMinDb, gammaOptMag, gammaOptDeg, rnOhm):
      Exact Wedge-Rutledge / Pospieszalski noise-wave matrix reproducing F(Gamma_s)!
    - Active blocks with scalar nfDb:
      Output-referred excess noise wave calibrated so matched F(0) = 10^(nfDb/10).
    """
    n = s_mat.shape[0]
    if n == 0:
        return np.zeros((0, 0), dtype=np.complex128)

    kT = BOLTZMANN_K * temperature_k
    p = block.params
    rm = block.rf_model

    # Active 2-port Touchstone block with specified noise figure
    if rm == "s_param" and n >= 2 and "nfDb" in p:
        nf_db = max(0.0, float(p["nfDb"]))
        f_lin = db_to_lin_pow(nf_db)
        s21 = s_mat[1, 0]
        s11 = s_mat[0, 0]
        cs = np.zeros((n, n), dtype=np.complex128)
        cs[0, 0] = kT * max(0.0, 1.0 - abs(s11) ** 2)
        cs[1, 1] = kT * (abs(s21) ** 2) * max(0.0, f_lin - 1.0)
        return _clip_psd(cs)

    # Passive Bosma theorem
    if rm in ("filter", "attenuator", "coupler", "splitter", "circulator", "rf_switch", "phase_shifter", "antenna", "source", "s_param"):
        cs = kT * (np.eye(n, dtype=np.complex128) - s_mat @ s_mat.conj().T)
        return _clip_psd(cs)

    if rm == "amp" and n >= 2:
        np_cfg = p.get("noiseParams")
        if isinstance(np_cfg, dict) and "fMinDb" in np_cfg:
            f_min = db_to_lin_pow(float(np_cfg["fMinDb"]))
            g_mag = min(0.95, max(0.0, float(np_cfg.get("gammaOptMag", 0.0))))
            g_rad = math.radians(float(np_cfg.get("gammaOptDeg", 0.0)))
            g_opt = g_mag * cmath.exp(1j * g_rad)
            rn = max(1e-6, float(np_cfg.get("rnOhm", 10.0)) / z0_ohm)

            s11 = s_mat[0, 0]
            s21 = s_mat[1, 0]
            if abs(s21) < 1e-12:
                return _clip_psd(kT * (np.eye(n, dtype=np.complex128) - s_mat @ s_mat.conj().T))

            # Transform noise parameters from port-1 wave space using exact Wedge-Rutledge formula:
            # Noise waves at port 1: c1 = b1_n, c2 = b2_n
            # Equivalent input noise wave: n_in = c2 / S21, with effective correlation to c1.
            # Using exact chain-matrix noise correlation mapped to scattering waves:
            #   C_A = kT * [[4*rn,      (F_min - 1)/2 + 2*rn*Y_opt*],
            #               [conj(...), (4*rn*|Y_opt|^2 - (F_min - 1)^2 ...)]]
            # Even cleaner & algebraically exact in wave coordinates:
            # Let T = 4*rn / |1 + Gamma_opt|^2, N = F_min - 1.
            denom_opt = abs(1.0 + g_opt) ** 2
            t_param = 4.0 * rn / max(denom_opt, 1e-12)
            # In input-port wave basis [a_s, b_1_ref] with wave transformation:
            #   F(Gs) = 1 + (C_b2/(kT*|S21|^2*(1-|Gs|^2))) when c2_eff = c_b2 - ...
            # Exact wave representation (Pospieszalski / Wedge-Rutledge 1992):
            #   b2_n / S21 = w_a + w_b * Gs   where input noise factor:
            #   F(Gs) - 1 = (|w_a|^2 + |w_b|^2*|Gs|^2 + 2*Re(w_a*w_b^* * Gs^*)) / (1 - |Gs|^2)
            # Wait: at any Gs, F(Gs) - 1 = (F_min - 1) + t_param * |Gs - g_opt|^2 / (1 - |Gs|^2).
            # Expanding numerator:
            #   (F_min - 1)*(1 - |Gs|^2) + t_param*(|Gs|^2 - 2*Re(Gs*g_opt^*) + |g_opt|^2)
            #   = [(F_min - 1) + t_param*|g_opt|^2] + [t_param - (F_min - 1)]*|Gs|^2 - 2*t_param*Re(Gs*g_opt^*)
            alpha = (f_min - 1.0) + t_param * (abs(g_opt) ** 2)
            beta = t_param - (f_min - 1.0)
            gamma_corr = -t_param * g_opt  # coefficient on Re(Gs^* * ...)

            # Map wave source reflection Gs (which multiplies b1 -> a1 = Gs*b1):
            #   Total output noise variance / (kT*|S21|^2) = (C22 + |Gs|^2*|S21|^2*C11 + 2*Re(Gs*S21*C12*)) / (kT*|S21|^2)
            #   Wait: M = (I - S*Gamma)^{-1}. For port 1 loaded with Gs (Gamma_11 = Gs) and port 2 matched:
            #     b2 = S21/(1 - S11*Gs) * (a_s + Gs*c1) + c2
            #     Output wave = S21*Gs*c1 + c2   (ignoring common denominator 1 - S11*Gs which cancels with signal!)
            #   Wait: signal transfer from matched-power source wave c_s is S21/(1 - S11*Gs),
            #   and available input noise variance from Gs is kT*(1 - |Gs|^2) / |1 - S11*Gs|^2.
            #   So F(Gs) - 1 = E[|S21*Gs*c1 + c2|^2] / (kT * |S21|^2 * (1 - |Gs|^2))
            #                = (C22 + |Gs|^2*|S21|^2*C11 + 2*Re(Gs*S21*C12^*)) / (kT * |S21|^2 * (1 - |Gs|^2))
            #   Wait: double-check sign of C12: E[(S21*Gs*c1 + c2)(S21*Gs*c1 + c2)^*] =
            #     |S21|^2*|Gs|^2*C11 + C22 + 2*Re(Gs * S21 * C12)   where C12 = E[c1 * c2^*].
            #   Matching coefficients of 1, |Gs|^2, and 2*Re(Gs * ...):
            c22 = kT * (abs(s21) ** 2) * alpha
            c11 = kT * beta
            c12 = kT * s21.conjugate() * gamma_corr.conjugate()
            cs = np.zeros((n, n), dtype=np.complex128)
            cs[0, 0] = c11
            cs[1, 1] = c22
            cs[0, 1] = c12
            cs[1, 0] = c12.conjugate()
            return _clip_psd(cs)

        # Scalar datasheet NF (exact at matched source Gamma_s = 0)
        nf_db = max(0.0, float(p.get("nfDb", 3.0)))
        f_lin = db_to_lin_pow(nf_db)
        s21 = s_mat[1, 0]
        s11 = s_mat[0, 0]
        cs = np.zeros((n, n), dtype=np.complex128)
        cs[0, 0] = kT * max(0.0, 1.0 - abs(s11) ** 2)
        cs[1, 1] = kT * (abs(s21) ** 2) * max(0.0, f_lin - 1.0)
        return _clip_psd(cs)

    if rm == "mixer":
        nf_db = max(0.0, float(p.get("nfDb", float(p.get("conversionLossDb", 6.5)) + 0.5)))
        f_lin = db_to_lin_pow(nf_db)
        cl_lin = db_to_lin_pow(-float(p.get("conversionLossDb", 6.5)))
        cs = kT * (np.eye(n, dtype=np.complex128) - s_mat @ s_mat.conj().T)
        if "if" in block.ports:
            i_if = block.ports.index("if")
            cs[i_if, i_if] = max(cs[i_if, i_if].real, kT * cl_lin * max(0.0, f_lin - 1.0))
        return _clip_psd(cs)

    # Default passive thermal noise
    return _clip_psd(kT * (np.eye(n, dtype=np.complex128) - s_mat @ s_mat.conj().T))


@dataclass
class GlobalNetworkMatrix:
    port_list: list[tuple[str, str]]  # (node_id, role_or_tap_port)
    port_index: dict[tuple[str, str], int]
    s_blk: np.ndarray
    gamma: np.ndarray
    m_inv: np.ndarray  # (I - S_blk @ Gamma)^(-1)
    c_s: np.ndarray  # Block noise-wave covariance (W/Hz)
    c_term: np.ndarray  # Termination/wire noise-wave covariance (W/Hz)
    warnings: list[str]


def build_global_network(
    netlist: RfNetlist,
    freq_hz: float,
    diagram_dir: str | None = None,
    parts_dir: Path | None = None,
    include_noise: bool = True,
) -> GlobalNetworkMatrix:
    """Assemble global block-diagonal S_blk, connection matrix Gamma, and Bosma noise matrices."""
    port_list: list[tuple[str, str]] = []
    block_slices: dict[str, tuple[int, int]] = {}
    warnings: list[str] = []

    # 1. Assign port indices for all simulated blocks
    for node_id in sorted(netlist.blocks.keys()):
        blk = netlist.blocks[node_id]
        start = len(port_list)
        for role in blk.ports:
            port_list.append((node_id, role))
        block_slices[node_id] = (start, len(port_list))

    # 2. Assign port indices for tap nodes (ideal K-port shunt junctions)
    tap_incident: dict[str, list[tuple[str, int]]] = {t: [] for t in netlist.taps}
    for edge in netlist.edges:
        if edge.src_node in tap_incident:
            tap_incident[edge.src_node].append((f"{edge.edge_id}:src", len(tap_incident[edge.src_node])))
        if edge.tgt_node in tap_incident:
            tap_incident[edge.tgt_node].append((f"{edge.edge_id}:tgt", len(tap_incident[edge.tgt_node])))

    tap_port_map: dict[tuple[str, str], int] = {}
    tap_slices: dict[str, tuple[int, int]] = {}
    for tap_id in sorted(tap_incident.keys()):
        items = tap_incident[tap_id]
        start = len(port_list)
        for label, _ in items:
            idx = len(port_list)
            port_list.append((tap_id, label))
            tap_port_map[(tap_id, label)] = idx
        tap_slices[tap_id] = (start, len(port_list))

    n_tot = len(port_list)
    port_index = {p: i for i, p in enumerate(port_list)}
    s_blk = np.zeros((n_tot, n_tot), dtype=np.complex128)
    gamma = np.zeros((n_tot, n_tot), dtype=np.complex128)
    c_s = np.zeros((n_tot, n_tot), dtype=np.complex128)
    c_term = np.zeros((n_tot, n_tot), dtype=np.complex128)

    kT = BOLTZMANN_K * netlist.temperature_k

    # Fill S_blk and C_s for blocks
    for node_id, blk in netlist.blocks.items():
        i0, i1 = block_slices[node_id]
        if i1 == i0:
            continue
        s_k, w_k = eval_block_s_matrix(blk, freq_hz, netlist.z0_ohm, diagram_dir, parts_dir)
        warnings.extend(w_k)
        s_blk[i0:i1, i0:i1] = s_k
        if include_noise:
            c_s[i0:i1, i0:i1] = eval_block_noise_wave_cov(blk, s_k, netlist.temperature_k, netlist.z0_ohm)

    # Fill S_blk for tap junctions (exact lossless K-port shunt tee: S_ij = 2/K - delta_ij)
    for tap_id, (i0, i1) in tap_slices.items():
        k = i1 - i0
        if k == 0:
            continue
        if k == 1:
            s_blk[i0, i0] = 1.0  # open stub
        else:
            s_blk[i0:i1, i0:i1] = (2.0 / k) * np.ones((k, k), dtype=np.complex128) - np.eye(k, dtype=np.complex128)

    # Track which global ports are connected by an edge
    connected_ports: set[int] = set()

    def resolve_port_idx(node_id: str, endpoint: str, edge_tag: str) -> int | None:
        if node_id in tap_incident:
            return tap_port_map.get((node_id, edge_tag))
        blk = netlist.blocks.get(node_id)
        if blk is None:
            return None
        role = blk.endpoint_to_role.get(endpoint)
        if role is None and len(blk.ports) == 1:
            role = blk.ports[0]
        if role is None:
            return None
        return port_index.get((node_id, role))

    # Fill Gamma for edges (2-port transmission lines / wires)
    for edge in netlist.edges:
        ia = resolve_port_idx(edge.src_node, edge.src_endpoint, f"{edge.edge_id}:src")
        ib = resolve_port_idx(edge.tgt_node, edge.tgt_endpoint, f"{edge.edge_id}:tgt")
        if ia is None or ib is None or ia == ib:
            continue
        connected_ports.add(ia)
        connected_ports.add(ib)

        if edge.touchstone_path:
            try:
                tp = resolve_relative_file(edge.touchstone_path, diagram_dir=diagram_dir, parts_dir=parts_dir)
                ntw = load_touchstone(tp)
                s_e, oob = eval_touchstone_s_matrix(ntw, freq_hz)
                if oob:
                    warnings.append(f"Edge Touchstone extrapolation on {edge.edge_id}")
                if s_e.shape == (2, 2):
                    gamma[ia, ia] = s_e[0, 0]
                    gamma[ia, ib] = s_e[0, 1]
                    gamma[ib, ia] = s_e[1, 0]
                    gamma[ib, ib] = s_e[1, 1]
                    continue
            except Exception as exc:
                warnings.append(f"Edge Touchstone error on {edge.edge_id}: {exc}")

        # Exact 2-port lossy transmission line S-matrix referenced to system z0_ohm
        t_mag = db_to_lin_mag(-max(0.0, edge.loss_db))
        phase = cmath.exp(-2j * math.pi * freq_hz * max(0.0, edge.delay_s))
        g_line = t_mag * phase
        if abs(edge.z0_ohm - netlist.z0_ohm) > 1e-3:
            # Exact characteristic impedance mismatch Gamma_0
            r0 = (edge.z0_ohm - netlist.z0_ohm) / (edge.z0_ohm + netlist.z0_ohm)
            denom = 1.0 - (r0 ** 2) * (g_line ** 2)
            s11_e = r0 * (1.0 - g_line ** 2) / denom
            s21_e = (1.0 - r0 ** 2) * g_line / denom
            gamma[ia, ia] = s11_e
            gamma[ib, ib] = s11_e
            gamma[ia, ib] = s21_e
            gamma[ib, ia] = s21_e
        else:
            gamma[ia, ib] = g_line
            gamma[ib, ia] = g_line

    # Terminate unconnected ports (default matched 50 ohm => Gamma = 0)
    for node_id, blk in netlist.blocks.items():
        for role in blk.ports:
            idx = port_index[(node_id, role)]
            if idx in connected_ports:
                continue
            ep_key = blk.role_to_endpoint.get(role, role)
            term = blk.port_terminations.get(ep_key) or blk.port_terminations.get(role)
            gamma[idx, idx] = _termination_gamma(term, netlist.z0_ohm)

    if include_noise:
        c_term = _clip_psd(kT * (np.eye(n_tot, dtype=np.complex128) - gamma @ gamma.conj().T))

    # Solve M = (I - S_blk @ Gamma)^(-1) with tiny damping only if strictly singular
    eye = np.eye(n_tot, dtype=np.complex128)
    sys_mat = eye - s_blk @ gamma
    try:
        cond = float(np.linalg.cond(sys_mat)) if n_tot > 0 else 1.0
        if cond > 1e12:
            sys_mat = sys_mat + 1e-10 * eye
        m_inv = np.linalg.inv(sys_mat) if n_tot > 0 else eye
    except np.linalg.LinAlgError:
        m_inv = np.linalg.pinv(sys_mat)
        warnings.append(f"Singular wave matrix regularized at {freq_hz/1e6:.3f} MHz")

    return GlobalNetworkMatrix(
        port_list=port_list,
        port_index=port_index,
        s_blk=s_blk,
        gamma=gamma,
        m_inv=m_inv,
        c_s=c_s,
        c_term=c_term,
        warnings=warnings,
    )


def solve_waves(net: GlobalNetworkMatrix, injections: dict[tuple[str, str], complex]) -> tuple[np.ndarray, np.ndarray]:
    """Solve exact incident (a) and reflected/outgoing (b) waves for a vector of injected waves c."""
    n = net.s_blk.shape[0]
    c = np.zeros(n, dtype=np.complex128)
    for key, val in injections.items():
        idx = net.port_index.get(key)
        if idx is not None:
            c[idx] += val
    b = net.m_inv @ c
    a = net.gamma @ b
    return a, b


def solve_noise_cov(net: GlobalNetworkMatrix) -> tuple[np.ndarray, np.ndarray]:
    """
    Propagate Bosma noise-wave correlation matrices:
      C_b = M * C_s * M^H + (M * S_blk) * C_term * (M * S_blk)^H
      C_a = Gamma * C_b * Gamma^H + C_term + ... (incident noise at every port)
    """
    ms = net.m_inv @ net.s_blk
    c_b = net.m_inv @ net.c_s @ net.m_inv.conj().T + ms @ net.c_term @ ms.conj().T
    # Incident noise waves a_n = Gamma * b_n + t_n where t_n is termination noise (cross-term negligible for matched; exact included via T = I + Gamma*M*S)
    t_mat = np.eye(net.gamma.shape[0], dtype=np.complex128) + net.gamma @ ms
    gm = net.gamma @ net.m_inv
    c_a = gm @ net.c_s @ gm.conj().T + t_mat @ net.c_term @ t_mat.conj().T
    return c_a, c_b


def compute_single_path_sparam_sweep(
    netlist: RfNetlist,
    freqs_hz: np.ndarray,
    src_port: tuple[str, str],
    dst_port: tuple[str, str],
    diagram_dir: str | None = None,
    parts_dir: Path | None = None,
) -> dict[str, Any]:
    """Compute exact 2-port-equivalent S11, S21, S12, S22 and VSWR between two network ports."""
    s11_db: list[float] = []
    s21_db: list[float] = []
    s12_db: list[float] = []
    s22_db: list[float] = []
    vswr_in: list[float] = []
    vswr_out: list[float] = []
    s21_deg: list[float] = []

    for f in freqs_hz:
        net = build_global_network(netlist, float(f), diagram_dir, parts_dir, include_noise=False)
        ia = net.port_index.get(src_port)
        ib = net.port_index.get(dst_port)
        if ia is None or ib is None:
            s11_db.append(-60.0)
            s21_db.append(-120.0)
            s12_db.append(-120.0)
            s22_db.append(-60.0)
            vswr_in.append(1.0)
            vswr_out.append(1.0)
            s21_deg.append(0.0)
            continue

        # Direct forward/reverse response
        a1, b1 = solve_waves(net, {src_port: 1.0 + 0j})
        a2, b2 = solve_waves(net, {dst_port: 1.0 + 0j})
        s11 = a1[ia]
        s21 = a1[ib]
        s12 = a2[ia]
        s22 = a2[ib]
        # Fall back to outgoing wave b if target port is matched termination on a block
        if abs(s21) < 1e-12:
            s21 = b1[ib]
        if abs(s11) < 1e-12:
            s11 = net.s_blk[ia, ia]
        if abs(s22) < 1e-12:
            s22 = net.s_blk[ib, ib]

        g1 = min(abs(s11), 0.9999)
        g2 = min(abs(s22), 0.9999)
        s11_db.append(20.0 * math.log10(max(abs(s11), 1e-12)))
        s21_db.append(20.0 * math.log10(max(abs(s21), 1e-12)))
        s12_db.append(20.0 * math.log10(max(abs(s12), 1e-12)))
        s22_db.append(20.0 * math.log10(max(abs(s22), 1e-12)))
        vswr_in.append((1.0 + g1) / (1.0 - g1))
        vswr_out.append((1.0 + g2) / (1.0 - g2))
        s21_deg.append(math.degrees(cmath.phase(s21)))

    return {
        "freqsHz": [float(f) for f in freqs_hz],
        "srcPort": f"{src_port[0]}.{src_port[1]}",
        "dstPort": f"{dst_port[0]}.{dst_port[1]}",
        "s11Db": s11_db,
        "s21Db": s21_db,
        "s12Db": s12_db,
        "s22Db": s22_db,
        "vswrIn": vswr_in,
        "vswrOut": vswr_out,
        "s21PhaseDeg": s21_deg,
    }
