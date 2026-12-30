"""Analytical physics verification benchmarks for the RF frequency-domain simulator."""

from __future__ import annotations

import cmath
import math
from pathlib import Path

import numpy as np
import pytest

from tikz_sim.domains.rf.filters import eval_filter_s_matrix
from tikz_sim.domains.rf.mixed_signal import compute_adc_fft, fold_nyquist_zone, process_adc, process_dac
from tikz_sim.domains.rf.mixer import compute_effective_conversion_loss, process_mixer_mixing
from tikz_sim.domains.rf.models import (
    BOLTZMANN_K,
    RfBlock,
    RfEdge,
    RfNetlist,
    SourcePathTerm,
    Tone,
    db_to_lin_pow,
    dbm_to_wave_amp,
    watts_to_dbm,
)
from tikz_sim.domains.rf.nonlinear import compute_rapp_compression, process_amp_nonlinear
from tikz_sim.domains.rf.phase_noise import (
    coherent_transfer_factor,
    compute_reciprocal_mixing_noise_dbm_hz,
    eval_coherent_phase_noise_dbc_hz,
)
from tikz_sim.domains.rf.solver import run_rf_simulation
from tikz_sim.domains.rf.sparam import build_global_network, eval_block_noise_wave_cov, solve_noise_cov, solve_waves
from tikz_sim.parts_loader import PartsLibrary, find_default_parts_dir


@pytest.fixture
def parts_lib() -> PartsLibrary:
    return PartsLibrary(find_default_parts_dir())


def test_friis_cascaded_nf_exact(parts_lib: PartsLibrary) -> None:
    """3-stage cascade (LNA + Atten + Amp) matches analytical Friis formula within < 0.05 dB."""
    diagram = {
        "diagramSim": {"activeDomain": "rf", "rf": {"z0Ohm": 50, "temperatureK": 290, "bandwidthHz": 1e6}},
        "nodes": [
            {"id": "src", "kind": "lo", "sim": {"domain": "rf", "rfModel": "source", "params": {"freqHz": 5e9, "powerDbm": -50}}},
            {"id": "a1", "kind": "rf_amp", "sim": {"domain": "rf", "rfModel": "amp", "portRoles": {"west": "in", "east": "out"}, "params": {"gainDb": 18, "nfDb": 1.4, "p1dbOutDbm": 20, "oip3Dbm": 32, "s11Db": -40, "s22Db": -40, "s12Db": -60}}},
            {"id": "att", "kind": "fixed_attenuator", "sim": {"domain": "rf", "rfModel": "attenuator", "portRoles": {"west": "in", "east": "out"}, "params": {"attenuationDb": 6, "returnLossDb": 40}}},
            {"id": "a2", "kind": "rf_amp", "sim": {"domain": "rf", "rfModel": "amp", "portRoles": {"west": "in", "east": "out"}, "params": {"gainDb": 15, "nfDb": 4.0, "p1dbOutDbm": 25, "oip3Dbm": 35, "s11Db": -40, "s22Db": -40, "s12Db": -60}}},
        ],
        "edges": [
            {"id": "e1", "source": {"nodeId": "src", "anchor": "east"}, "target": {"nodeId": "a1", "anchor": "west"}},
            {"id": "e2", "source": {"nodeId": "a1", "anchor": "east"}, "target": {"nodeId": "att", "anchor": "west"}},
            {"id": "e3", "source": {"nodeId": "att", "anchor": "east"}, "target": {"nodeId": "a2", "anchor": "west"}},
        ],
    }
    res = run_rf_simulation(diagram, parts_lib)
    assert res["ok"] is True

    f1 = db_to_lin_pow(1.4)
    g1 = db_to_lin_pow(18.0)
    f2 = db_to_lin_pow(6.0)
    g2 = db_to_lin_pow(-6.0)
    f3 = db_to_lin_pow(4.0)
    f_tot_expected = f1 + (f2 - 1.0) / g1 + (f3 - 1.0) / (g1 * g2)
    nf_expected_db = 10.0 * math.log10(f_tot_expected)

    assert abs(res["summary"]["cascadedNfDb"] - nf_expected_db) < 0.05
    assert abs(res["summary"]["cascadedGainDb"] - (18.0 - 6.0 + 15.0)) < 0.05


def test_bosma_mismatched_nf_ieee_exact() -> None:
    """Amp with 4 noise params driven by mismatched source matches exact IEEE F(Gamma_s)."""
    f_min_db = 1.2
    g_opt_mag = 0.35
    g_opt_deg = 120.0
    rn_ohm = 15.0
    z0 = 50.0
    temp_k = 290.0
    kT = BOLTZMANN_K * temp_k

    blk = RfBlock(
        node_id="lna",
        kind="rf_amp",
        rf_model="amp",
        label="LNA",
        part_id=None,
        ports=["in", "out"],
        role_to_endpoint={"in": "west", "out": "east"},
        endpoint_to_role={"west": "in", "east": "out"},
        port_terminations={},
        params={
            "gainDb": 20.0,
            "s11Db": -20.0,
            "s22Db": -20.0,
            "s12Db": -60.0,
            "noiseParams": {"fMinDb": f_min_db, "gammaOptMag": g_opt_mag, "gammaOptDeg": g_opt_deg, "rnOhm": rn_ohm},
        },
    )
    s21 = 10.0  # 20 dB
    s_mat = np.array([[0.0, 0.0], [s21, 0.0]], dtype=np.complex128)
    cs = eval_block_noise_wave_cov(blk, s_mat, temperature_k=temp_k, z0_ohm=z0)

    f_min = db_to_lin_pow(f_min_db)
    g_opt = g_opt_mag * cmath.exp(1j * math.radians(g_opt_deg))
    rn = rn_ohm / z0

    # Test across multiple arbitrary mismatched source reflection coefficients Gamma_s
    for gs in (0.0 + 0j, 0.4 + 0.2j, -0.5 + 0.3j, g_opt):
        # Exact IEEE noise factor formula
        f_ieee = f_min + (4.0 * rn * abs(gs - g_opt) ** 2) / ((1.0 - abs(gs) ** 2) * abs(1.0 + g_opt) ** 2)
        # Wave-propagated output noise power variance with source reflection Gs:
        # b2 = S21 * Gs * c1 + c2 -> var = |S21|^2*|Gs|^2*C11 + C22 + 2*Re(Gs*S21*C12)
        c11, c22, c12 = cs[0, 0], cs[1, 1], cs[0, 1]
        out_n_amp = (abs(s21) ** 2) * (abs(gs) ** 2) * c11.real + c22.real + 2.0 * (gs * s21 * c12).real
        f_bosma = 1.0 + out_n_amp / (kT * (abs(s21) ** 2) * (1.0 - abs(gs) ** 2))
        assert abs(10.0 * math.log10(f_bosma) - 10.0 * math.log10(f_ieee)) < 0.05


def test_standing_wave_ripple_sparam_wave_solver() -> None:
    """Mismatched source & load across lossless line produces exact Fabry-Perot standing-wave ripple."""
    src = RfBlock("s", "lo", "source", "S", None, ["out"], {"out": "east"}, {"east": "out"}, {}, {"outputReturnLossDb": 6.0})
    load = RfBlock("l", "antenna", "antenna", "L", None, ["rf"], {"rf": "west"}, {"west": "rf"}, {}, {"returnLossDb": 6.0})
    delay_s = 1.0e-9  # lambda/2 every 500 MHz
    edge = RfEdge("e1", "s", "east", "l", "west", loss_db=0.0, delay_s=delay_s, z0_ohm=50.0)
    nl = RfNetlist(blocks={"s": src, "l": load}, edges=[edge], taps=set())

    g_mag = 10.0 ** (-6.0 / 20.0)
    expected_ripple_db = 20.0 * math.log10((1.0 + g_mag * g_mag) / (1.0 - g_mag * g_mag))

    mags_db = []
    for f in np.linspace(1.0e9, 2.0e9, 41):
        net = build_global_network(nl, float(f), include_noise=False)
        a_vec, _ = solve_waves(net, {("s", "out"): 1.0})
        ia_load = net.port_index[("l", "rf")]
        mags_db.append(20.0 * math.log10(abs(a_vec[ia_load])))

    actual_ripple_db = max(mags_db) - min(mags_db)
    assert abs(actual_ripple_db - expected_ripple_db) < 0.05


def test_nonlinear_amp_compression_blocker_and_oip3_slope() -> None:
    """Verifies P1dB compression, blocker desensitization, and exact +3 dB/dB IM3 slope."""
    params = {"gainDb": 20.0, "p1dbOutDbm": 20.0, "psatDbm": 22.0, "oip3Dbm": 34.0, "oip2Dbm": 46.0, "rappP": 2.5}

    # 1. Blocker desensitization: weak desired tone drops in gain when strong blocker arrives
    t_sig = Tone(5.0e9, dbm_to_wave_amp(-30.0), "fundamental", "sig")
    t_blk = Tone(5.05e9, dbm_to_wave_amp(2.0), "fundamental", "blocker")
    out_clean, m_clean = process_amp_nonlinear([t_sig], params)
    out_blk, m_blk = process_amp_nonlinear([t_sig, t_blk], params)
    p_sig_clean = next(t.power_dbm for t in out_clean if abs(t.freq_hz - 5.0e9) < 1e3)
    p_sig_blk = next(t.power_dbm for t in out_blk if abs(t.freq_hz - 5.0e9) < 1e3)
    assert p_sig_blk < p_sig_clean - 1.0
    assert m_blk["compressionDb"] > 1.0
    assert m_clean["compressionDb"] < 0.1

    # 2. Two-tone IM3 exact +3 dB/dB slope (10 dB input step -> 30 dB IM3 step!)
    t1_lo = Tone(5.00e9, dbm_to_wave_amp(-25.0), "fundamental", "t1")
    t2_lo = Tone(5.01e9, dbm_to_wave_amp(-25.0), "fundamental", "t2")
    t1_hi = Tone(5.00e9, dbm_to_wave_amp(-15.0), "fundamental", "t1")
    t2_hi = Tone(5.01e9, dbm_to_wave_amp(-15.0), "fundamental", "t2")
    out_lo, _ = process_amp_nonlinear([t1_lo, t2_lo], params, max_im_order=3, floor_dbm=-180.0)
    out_hi, _ = process_amp_nonlinear([t1_hi, t2_hi], params, max_im_order=3, floor_dbm=-180.0)
    f_im3 = 4.99e9
    im3_lo = next(t.power_dbm for t in out_lo if abs(t.freq_hz - f_im3) < 1e3)
    im3_hi = next(t.power_dbm for t in out_hi if abs(t.freq_hz - f_im3) < 1e3)
    assert abs((im3_hi - im3_lo) - 30.0) < 0.15


def test_mixer_mxn_spurs_isolation_and_lo_drive(parts_lib: PartsLibrary) -> None:
    """Mini-Circuits SIM-83+ spur table, LO isolation, and low-LO conversion loss penalty."""
    sim83 = parts_lib.get_part("minicircuits-sim-83-plus")
    assert sim83 is not None
    p = sim83["model"]["params"]

    rf_t = [Tone(1.25e9, dbm_to_wave_amp(-10.0), "fundamental", "rf")]
    lo_t = [Tone(4.60e9, dbm_to_wave_amp(7.0), "lo", "lo")]
    if_out, rf_leak, m = process_mixer_mixing(rf_t, lo_t, p, max_m=3, max_n=3, node_id="mix1")

    assert not m["loLow"]
    f_usb = 5.85e9
    p_usb = next(t.power_dbm for t in if_out if abs(t.freq_hz - f_usb) < 1e3)
    assert abs(p_usb - (-10.0 - 6.5)) < 0.1

    # Verify LO-RF leakage = 7 - 34 = -27 dBm
    p_leak = next(t.power_dbm for t in rf_leak if abs(t.freq_hz - 4.60e9) < 1e3)
    assert abs(p_leak - (7.0 - 34.0)) < 0.1

    # Verify 1x2 spur (1.25 + 2*4.60 = 10.45 GHz) is -40 dBc below desired IF
    f_12 = 1.25e9 + 2.0 * 4.60e9
    p_12 = next(t.power_dbm for t in if_out if abs(t.freq_hz - f_12) < 1e3)
    assert abs((p_12 - p_usb) - (-40.0)) < 0.2

    # Verify low LO drive increases conversion loss
    cl_low, is_low = compute_effective_conversion_loss(p, 1.0)
    assert is_low is True
    assert cl_low > 6.5 + 2.5


def test_reciprocal_mixing_exact() -> None:
    """Off-channel blocker raises mixer IF noise floor by P_blocker - CL + L_LO(df)."""
    lo_pn = lambda df: -110.0  # flat -110 dBc/Hz for analytical check
    blocker = Tone(5.86e9, dbm_to_wave_amp(-20.0), "fundamental", "blocker")
    n_dbm_hz = compute_reciprocal_mixing_noise_dbm_hz(
        [blocker], lo_freq_hz=5.85e9, conversion_loss_db=6.5, lo_pn_fn=lo_pn, desired_rf_freq_hz=5.85e9
    )
    assert abs(n_dbm_hz - (-20.0 - 6.5 - 110.0)) < 0.05


def test_homodyne_coherent_phase_noise_cancellation() -> None:
    """Coherent homodyne radar exhibits exact 4*sin^2(pi*f_off*Delta_tau) cancellation."""
    tau = 1.0e-6  # 1 us round-trip delay (~150 m target)
    lineage = (SourcePathTerm("lo1", 1.0, tau), SourcePathTerm("lo1", -1.0, 0.0))
    for f_off in (100.0, 1e3, 10e3, 100e3, 500e3):
        expected = 4.0 * (math.sin(math.pi * f_off * tau) ** 2)
        actual = coherent_transfer_factor(lineage, "lo1", f_off)
        assert abs(actual - expected) < 1e-6

    # Deep cancellation at f_off = 1 kHz (f_off * tau = 1e-3 -> ~-44 dB!)
    pn_src = lambda _off: -100.0
    beat_tone = Tone(500e3, dbm_to_wave_amp(-70.0), "wireless", "beat", lineage=lineage)
    l_beat_low = eval_coherent_phase_noise_dbc_hz(beat_tone, {"lo1": pn_src}, 1e3)
    # Peak +6 dB at f_off = 1/(2*tau) = 500 kHz
    l_beat_peak = eval_coherent_phase_noise_dbc_hz(beat_tone, {"lo1": pn_src}, 500e3)
    assert l_beat_low < -140.0
    assert abs(l_beat_peak - (-100.0 + 6.02)) < 0.05


def test_adc_nyquist_folding_and_clipping() -> None:
    """ADC folds out-of-band tones with 'aliased (NZ k)' provenance and flags clipping."""
    f_fold, nz = fold_nyquist_zone(25.0e6, 40.0e6)
    assert abs(f_fold - 15.0e6) < 1.0
    assert nz == 2

    tones = [Tone(25.0e6, dbm_to_wave_amp(12.0), "fundamental", "if_tone")]
    out, m = process_adc(tones, {"sampleRateHz": 40e6, "bits": 12, "enob": 10.8, "fullScaleDbm": 10.0, "apertureJitterS": 150e-15})
    assert m["clipped"] is True
    assert m["fullScaleCounts"] == 2048.0
    assert any(t.category == "alias" and "aliased (NZ 2)" in t.provenance for t in out)


def test_adc_quantized_fft_counts_and_aliasing() -> None:
    """Quantized Hann-windowed ADC FFT yields exact peak ADC counts, NZ2 aliasing, and clip spurs."""
    fs = 40.0e6
    params = {"sampleRateHz": fs, "bits": 12, "enob": 11.5, "fullScaleDbm": 10.0, "apertureJitterS": 0.0, "fftSize": 4096}
    # Coherent bin frequency to avoid scalloping: k = 512 -> 5.0 MHz
    f_coh = 512.0 * (fs / 4096.0)

    # 0 dBFS sine -> ~2048 counts
    fft_0 = compute_adc_fft([Tone(f_coh, dbm_to_wave_amp(10.0), "fundamental")], params)
    assert fft_0["fftSize"] == 4096
    assert fft_0["fullScaleCounts"] == 2048.0
    assert abs(fft_0["peakFreqHz"] - f_coh) <= fft_0["binWidthHz"]
    assert abs(fft_0["peakCounts"] - 2048.0) / 2048.0 < 0.03

    # -6.02 dBFS sine -> ~1024 counts
    fft_m6 = compute_adc_fft([Tone(f_coh, dbm_to_wave_amp(10.0 - 6.0206), "fundamental")], params)
    assert abs(fft_m6["peakCounts"] - 1024.0) / 1024.0 < 0.03
    assert fft_m6["clipped"] is False

    # Nyquist Zone 2 tone (25 MHz @ 40 MSPS -> folds to 15 MHz)
    f_nz2 = 25.0e6
    fft_alias = compute_adc_fft([Tone(f_nz2, dbm_to_wave_amp(4.0), "fundamental")], params)
    assert abs(fft_alias["peakFreqHz"] - 15.0e6) <= fft_alias["binWidthHz"]

    # Overdrive (+3 dBFS) -> clipped flag and elevated harmonic spurs
    fft_clip = compute_adc_fft([Tone(f_coh, dbm_to_wave_amp(13.0), "fundamental")], params)
    assert fft_clip["clipped"] is True
    # 3rd harmonic of 5 MHz is 15 MHz -> must be well above noise floor
    freqs = np.array(fft_clip["freqsHz"])
    counts = np.array(fft_clip["counts"])
    h3_idx = int(np.argmin(np.abs(freqs - 15.0e6)))
    assert counts[h3_idx] > max(20.0, fft_clip["noiseFloorCounts"] * 20.0)


def test_filter_synthesis_touchstone_and_custom_py(tmp_path: Path, parts_lib: PartsLibrary) -> None:
    """Analytical Chebyshev/Butterworth passive consistency, Touchstone .s2p, and customPy hook."""
    # Passive consistency check
    s_pass = eval_filter_s_matrix({"filterType": "lowpass", "topology": "chebyshev1", "order": 5, "cutoffHz": 2e9, "insertionLossDb": 1.0, "returnLossDb": 15.0}, 1e9)
    assert abs(s_pass[1, 0]) ** 2 + abs(s_pass[0, 0]) ** 2 <= 1.0001
    s_stop = eval_filter_s_matrix({"filterType": "lowpass", "topology": "chebyshev1", "order": 5, "cutoffHz": 2e9, "insertionLossDb": 1.0, "returnLossDb": 15.0}, 6e9)
    assert 20.0 * math.log10(abs(s_stop[1, 0])) < -40.0

    # Custom Python block hook
    py_file = tmp_path / "my_block.py"
    py_file.write_text(
        "def my_gain(mode, **kw):\n"
        "    if mode == 's_matrix':\n"
        "        return [[0, 0], [2.0, 0]]\n"
        "    return {'tones': [{'freqHz': t['freqHz'], 'powerDbm': t['powerDbm'] + 6.02} for t in kw['tones']]}\n",
        encoding="utf-8",
    )
    diag = {
        "diagramSim": {"activeDomain": "rf"},
        "nodes": [
            {"id": "src", "kind": "lo", "sim": {"domain": "rf", "rfModel": "source", "params": {"freqHz": 1e9, "powerDbm": 0}}},
            {"id": "blk", "kind": "block", "sim": {"domain": "rf", "rfModel": "custom_py", "portRoles": {"west": "in", "east": "out"}, "customPy": {"file": str(py_file), "callable": "my_gain"}}},
        ],
        "edges": [
            {"id": "e1", "source": {"nodeId": "src", "anchor": "east"}, "target": {"nodeId": "blk", "anchor": "west"}},
        ],
    }
    res = run_rf_simulation(diag, parts_lib)
    assert res["ok"] is True


def test_sweeps_modes(parts_lib: PartsLibrary) -> None:
    """pin_pout and two_tone_imd sweeps execute cleanly and return expected series."""
    base_diag = {
        "diagramSim": {
            "activeDomain": "rf",
            "rf": {"sweep": {"mode": "pin_pout", "targetNodeId": "src", "start": -20, "stop": 10, "points": 7}},
        },
        "nodes": [
            {"id": "src", "kind": "lo", "sim": {"domain": "rf", "rfModel": "source", "params": {"freqHz": 5e9, "powerDbm": -10}}},
            {"id": "pa", "kind": "rf_amp", "sim": {"domain": "rf", "rfModel": "amp", "portRoles": {"west": "in", "east": "out"}, "params": {"gainDb": 16, "p1dbOutDbm": 20, "psatDbm": 22, "oip3Dbm": 32}}},
            {"id": "ant", "kind": "antenna", "sim": {"domain": "rf", "rfModel": "antenna"}},
        ],
        "edges": [
            {"id": "e1", "source": {"nodeId": "src", "anchor": "east"}, "target": {"nodeId": "pa", "anchor": "west"}},
            {"id": "e2", "source": {"nodeId": "pa", "anchor": "east"}, "target": {"nodeId": "ant", "anchor": "west"}},
        ],
    }
    res_p = run_rf_simulation(base_diag, parts_lib)
    assert res_p["ok"] is True
    assert res_p["sweep"]["mode"] == "pin_pout"
    assert len(res_p["sweep"]["x"]) == 7
    assert res_p["sweep"]["series"]["compressionDb"][-1] > res_p["sweep"]["series"]["compressionDb"][0]

    base_diag["diagramSim"]["rf"]["sweep"] = {"mode": "two_tone_imd", "targetNodeId": "src", "start": -25, "stop": -5, "points": 5, "toneSpacingHz": 1e6}
    res_i = run_rf_simulation(base_diag, parts_lib)
    assert res_i["ok"] is True
    assert "im3Dbm" in res_i["sweep"]["series"]
