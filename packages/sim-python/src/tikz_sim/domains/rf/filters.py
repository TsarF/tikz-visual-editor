"""Analytical filter synthesis (scipy.signal) and Touchstone S-parameter loader (scikit-rf)."""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

import numpy as np
from scipy import signal
import skrf as rf

from .models import db_to_lin_mag, return_loss_db_to_gamma

_TOUCHSTONE_CACHE: dict[str, rf.Network] = {}


def load_touchstone(path: Path) -> rf.Network:
    key = str(path.resolve())
    cached = _TOUCHSTONE_CACHE.get(key)
    if cached is not None:
        return cached
    ntw = rf.Network(key)
    _TOUCHSTONE_CACHE[key] = ntw
    return ntw


def eval_touchstone_s_matrix(
    ntw: rf.Network,
    freq_hz: float,
    port_order_indices: list[int] | None = None,
) -> tuple[np.ndarray, bool]:
    """Interpolate complex S-matrix at freq_hz (Hz). Returns (S, out_of_band)."""
    freqs = ntw.f
    out_of_band = bool(freq_hz < freqs[0] or freq_hz > freqs[-1])
    f_clamped = float(np.clip(freq_hz, freqs[0], freqs[-1]))

    n = ntw.nports
    s_mat = np.zeros((n, n), dtype=np.complex128)
    for i in range(n):
        for j in range(n):
            vals = ntw.s[:, i, j]
            re = float(np.interp(f_clamped, freqs, np.real(vals)))
            im = float(np.interp(f_clamped, freqs, np.imag(vals)))
            s_mat[i, j] = complex(re, im)

    if port_order_indices is not None:
        idx = np.array(port_order_indices, dtype=int)
        s_mat = s_mat[np.ix_(idx, idx)]

    return s_mat, out_of_band


def _design_analog_filter_ba(params: dict[str, Any]) -> tuple[np.ndarray, np.ndarray]:
    filter_type = str(params.get("filterType", "lowpass")).lower()
    topology = str(params.get("topology", "butterworth")).lower()
    order = max(1, min(int(params.get("order", 5)), 12))
    ripple_db = max(0.01, float(params.get("rippleDb", 0.5)))
    stopband_db = max(10.0, float(params.get("stopbandDb", 45.0)))

    btype_map = {
        "lowpass": "low",
        "lpf": "low",
        "highpass": "high",
        "hpf": "high",
        "bandpass": "band",
        "bpf": "band",
        "bandstop": "bandstop",
        "bsf": "bandstop",
    }
    btype = btype_map.get(filter_type, "low")

    if btype in ("band", "bandstop"):
        f_low = max(1.0, float(params.get("fLowHz", 5.6e9)))
        f_high = max(f_low * 1.001, float(params.get("fHighHz", 6.1e9)))
        wn: Any = [2.0 * math.pi * f_low, 2.0 * math.pi * f_high]
    else:
        fc = max(1.0, float(params.get("cutoffHz", 1.0e9)))
        wn = 2.0 * math.pi * fc

    if topology in ("cheby1", "chebyshev1", "chebyshev"):
        return signal.cheby1(order, ripple_db, wn, btype=btype, analog=True, output="ba")
    if topology in ("cheby2", "chebyshev2"):
        return signal.cheby2(order, stopband_db, wn, btype=btype, analog=True, output="ba")
    if topology in ("ellip", "elliptic", "cauer"):
        return signal.ellip(order, ripple_db, stopband_db, wn, btype=btype, analog=True, output="ba")
    if topology == "bessel":
        return signal.bessel(order, wn, btype=btype, analog=True, output="ba", norm="phase")
    return signal.butter(order, wn, btype=btype, analog=True, output="ba")


def _design_analog_filter_zpk(params: dict[str, Any]) -> tuple[np.ndarray, np.ndarray, float]:
    filter_type = str(params.get("filterType", "lowpass")).lower()
    topology = str(params.get("topology", "butterworth")).lower()
    order = max(1, min(int(params.get("order", 5)), 12))
    ripple_db = max(0.01, float(params.get("rippleDb", 0.5)))
    stopband_db = max(10.0, float(params.get("stopbandDb", 45.0)))

    btype_map = {
        "lowpass": "low",
        "lpf": "low",
        "highpass": "high",
        "hpf": "high",
        "bandpass": "band",
        "bpf": "band",
        "bandstop": "bandstop",
        "bsf": "bandstop",
    }
    btype = btype_map.get(filter_type, "low")

    if btype in ("band", "bandstop"):
        f_low = max(1.0, float(params.get("fLowHz", 5.6e9)))
        f_high = max(f_low * 1.001, float(params.get("fHighHz", 6.1e9)))
        wn: Any = [2.0 * math.pi * f_low, 2.0 * math.pi * f_high]
    else:
        fc = max(1.0, float(params.get("cutoffHz", 1.0e9)))
        wn = 2.0 * math.pi * fc

    if topology in ("cheby1", "chebyshev1", "chebyshev"):
        return signal.cheby1(order, ripple_db, wn, btype=btype, analog=True, output="zpk")
    if topology in ("cheby2", "chebyshev2"):
        return signal.cheby2(order, stopband_db, wn, btype=btype, analog=True, output="zpk")
    if topology in ("ellip", "elliptic", "cauer"):
        return signal.ellip(order, ripple_db, stopband_db, wn, btype=btype, analog=True, output="zpk")
    if topology == "bessel":
        return signal.bessel(order, wn, btype=btype, analog=True, output="zpk", norm="phase")
    return signal.butter(order, wn, btype=btype, analog=True, output="zpk")


def _eval_zpk(z: np.ndarray, p: np.ndarray, k: float, w: float) -> complex:
    """Numerically stable evaluation of analog ZPK transfer function at s = j*w (even at 10+ GHz)."""
    # Normalize frequency to avoid overflow in high-order GHz polynomials
    scale = max(float(np.max(np.abs(p))) if len(p) else 1.0, w, 1.0)
    s_n = 1j * (w / scale)
    num = complex(1.0, 0.0)
    for zi in z:
        num *= (s_n - zi / scale)
    den = complex(1.0, 0.0)
    for pi in p:
        den *= (s_n - pi / scale)
    if abs(den) < 1e-30:
        return complex(1.0, 0.0)
    # Apply exact scale power: k * scale^(len(z) - len(p))
    power = len(z) - len(p)
    log_mag = math.log(max(abs(k), 1e-300)) + power * math.log(scale) + math.log(max(abs(num), 1e-300)) - math.log(max(abs(den), 1e-300))
    mag = math.exp(min(max(log_mag, -300.0), 30.0))
    phase = np.angle(num) - np.angle(den) + (0.0 if k >= 0 else math.pi)
    return mag * np.exp(1j * phase)


def eval_filter_s_matrix(params: dict[str, Any], freq_hz: float, default_kind: str = "lpf") -> np.ndarray:
    """Return passive-consistent 2x2 S-matrix [in, out] for an analytical filter at freq_hz."""
    p = dict(params)
    if "filterType" not in p:
        if default_kind == "hpf":
            p["filterType"] = "highpass"
        elif default_kind == "bpf":
            p["filterType"] = "bandpass"
        else:
            p["filterType"] = "lowpass"

    z, poles, k = _design_analog_filter_zpk(p)
    f = max(float(freq_hz), 1.0)
    w = 2.0 * math.pi * f
    h = _eval_zpk(z, poles, float(k), w)

    # Clamp transfer magnitude to passive <= 1.0
    if abs(h) > 1.0:
        h = h / abs(h)

    il_db = max(0.0, float(p.get("insertionLossDb", 0.5)))
    il_lin = db_to_lin_mag(-il_db)
    rl_pass_mag = return_loss_db_to_gamma(float(p.get("returnLossDb", 15.0)))

    s21 = h * il_lin
    s21_mag = min(abs(s21), 0.9999)
    # Reflective passive consistency: |S11|^2 + |S21|^2 <= 1, floored at passband return loss
    diss_loss = max(0.0, 1.0 - il_lin * il_lin)
    s11_max_passive = math.sqrt(max(0.0, 1.0 - s21_mag * s21_mag))
    s11_mag_refl = math.sqrt(max(0.0, 1.0 - s21_mag * s21_mag - diss_loss * (abs(h) ** 2)))
    s11_mag = min(s11_max_passive, max(rl_pass_mag, s11_mag_refl))

    # Construct unitary-consistent reflection phase (orthogonal to S21 phase for passive reciprocity)
    phi21 = np.angle(s21)
    s11 = s11_mag * np.exp(1j * (phi21 + math.pi / 2.0))
    s22 = s11

    return np.array([[s11, s21], [s21, s22]], dtype=np.complex128)


def eval_filter_group_delay_s(params: dict[str, Any], freq_hz: float, default_kind: str = "lpf") -> float:
    """Estimate filter group delay (s) via finite difference of S21 phase."""
    f = max(float(freq_hz), 1e3)
    df = max(f * 1e-4, 1.0)
    s_lo = eval_filter_s_matrix(params, max(1.0, f - df), default_kind)[1, 0]
    s_hi = eval_filter_s_matrix(params, f + df, default_kind)[1, 0]
    dphi = np.angle(s_hi / s_lo) if abs(s_lo) > 1e-12 and abs(s_hi) > 1e-12 else 0.0
    tau = -dphi / (2.0 * math.pi * (2.0 * df))
    return float(max(0.0, min(tau, 1e-4)))
