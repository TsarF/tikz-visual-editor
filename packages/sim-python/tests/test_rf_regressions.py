"""Closed-form checks for modelling errors that were found and fixed; one or more tests per error."""

from __future__ import annotations

import cmath
import math
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from tikz_sim.domains.rf.filters import eval_filter_s_matrix
from tikz_sim.domains.rf.mixed_signal import process_adc
from tikz_sim.domains.rf.models import BOLTZMANN_K, RfBlock, RfEdge, RfNetlist, Tone, dbm_to_watts, dbm_to_wave_amp
from tikz_sim.domains.rf.nonlinear import compute_rapp_compression, process_amp_nonlinear, psat_from_rapp, rapp_exponent
from tikz_sim.domains.rf.phase_noise import integrate_phase_jitter
from tikz_sim.domains.rf.solver import run_rf_simulation
from tikz_sim.domains.rf.sparam import compute_single_path_sparam_sweep, eval_block_noise_wave_cov, eval_block_s_matrix
from tikz_sim.parts_loader import PartsLibrary, find_default_parts_dir

KT0 = BOLTZMANN_K * 290.0
KT0_DBM = 10 * math.log10(KT0 * 1000)
THRU = {"west": "in", "east": "out"}
MIXER_PORTS = {"west": "rf", "south": "lo", "east": "if"}
MATCHED_AMP = {"s11Db": -80, "s22Db": -80, "s12Db": -120}
MATCHED_MIXER = {
    "conversionLossDb": 7, "nfDb": 7.5, "rfReturnLossDb": 80, "loReturnLossDb": 80, "ifReturnLossDb": 80,
    "loToRfIsolationDb": 200, "loToIfIsolationDb": 200, "rfToIfIsolationDb": 200,
}
QUIET = {"phaseNoise": [[1e3, -300], [1e8, -300]]}


def db(x: float) -> float:
    return 10 * math.log10(x)


def lin(x_db: float) -> float:
    return 10 ** (x_db / 10)


@pytest.fixture(scope="module")
def parts_lib() -> PartsLibrary:
    return PartsLibrary(find_default_parts_dir())


def node(nid: str, model: str, params: dict[str, Any] | None = None, roles: dict[str, str] | None = None, **sim: Any) -> dict[str, Any]:
    roles = roles if roles is not None else ({} if model in ("source", "antenna") else THRU)
    return {"id": nid, "kind": "block", "sim": {"domain": "rf", "rfModel": model, "params": params or {}, "portRoles": roles, **sim}}


def source(nid: str, freq: float, dbm: float, **params: Any) -> dict[str, Any]:
    return node(nid, "source", {"freqHz": freq, "powerDbm": dbm, "outputReturnLossDb": 80, **params})


def load(nid: str = "end") -> dict[str, Any]:
    return node(nid, "attenuator", {"attenuationDb": 0, "returnLossDb": 80})


def wire(src: str, dst: str, **sim: Any) -> dict[str, Any]:
    """'a>b' style wire named '<src node>_<dst node>'; anchors default to east -> west."""
    (s, _, sa), (d, _, da) = src.partition("."), dst.partition(".")
    return {"id": f"{s}_{d}", "source": {"nodeId": s, "anchor": sa or "east"}, "target": {"nodeId": d, "anchor": da or "west"}, "sim": sim}


def run(parts: PartsLibrary, nodes: list[dict[str, Any]], edges: list[dict[str, Any]], **rf: Any) -> dict[str, Any]:
    res = run_rf_simulation({"nodes": nodes, "edges": edges, "diagramSim": {"activeDomain": "rf", "rf": rf}}, parts)
    assert res["ok"], res.get("error")
    return res


def chain(parts: PartsLibrary, nodes: list[dict[str, Any]], first_wire: dict[str, Any] | None = None, **rf: Any) -> dict[str, Any]:
    ids = [n["id"] for n in nodes]
    edges = [wire(a, b) for a, b in zip(ids, ids[1:])]
    edges[0]["sim"] = first_wire or {}
    return run(parts, nodes, edges, **rf)


def tone(res: dict[str, Any], edge: str, freq: float) -> dict[str, Any]:
    return max((t for t in res["probes"][f"edge:{edge}"]["tones"] if abs(t["freqHz"] - freq) < 1e3), key=lambda t: t["powerDbm"])


def floor(res: dict[str, Any], edge: str) -> float:
    return res["probes"][f"edge:{edge}"]["noiseFloorDbmHz"]


def block(model: str, ports: list[str], params: dict[str, Any]) -> RfBlock:
    return RfBlock("b", model, model, "b", None, ports, {}, {}, {}, params)


# --- noise ------------------------------------------------------------------------------------


def receiver(rf_tones: dict[str, Any], lo: dict[str, Any], mixer: dict[str, Any]) -> tuple[list[Any], list[Any]]:
    nodes = [
        source("s", 5e9, -60, **rf_tones), source("lo", 4.9e9, 7, **lo),
        node("lna", "amp", {"gainDb": 30, "nfDb": 2, **MATCHED_AMP}),
        node("mix", "mixer", {**MATCHED_MIXER, **mixer}, MIXER_PORTS),
        node("ifa", "amp", {"gainDb": 20, "nfDb": 3, **MATCHED_AMP}), load(),
    ]
    return nodes, [wire("s", "lna"), wire("lna", "mix"), wire("lo", "mix.south"), wire("mix", "ifa"), wire("ifa", "end")]


@pytest.mark.parametrize("image_rejection_db, sidebands", [(0.0, 2), (100.0, 1)])
def test_front_end_noise_is_converted_by_the_mixer(parts_lib: PartsLibrary, image_rejection_db: float, sidebands: int) -> None:
    res = run(parts_lib, *receiver({}, QUIET, {"imageRejectionDb": image_rejection_db}))
    own = lin(-7) * (lin(7.5) - sidebands)
    f_g = sidebands * lin(2 + 30 - 7) + own
    assert floor(res, "mix_ifa") == pytest.approx(KT0_DBM + db(f_g), abs=0.01)
    assert floor(res, "ifa_end") == pytest.approx(KT0_DBM + db(f_g * lin(20) + lin(20) * (lin(3) - 1)), abs=0.01)
    snrs = [tone(res, e, f)["snrDb"] for e, f in (("s_lna", 5e9), ("lna_mix", 5e9), ("mix_ifa", 1e8), ("ifa_end", 1e8))]
    assert snrs == sorted(snrs, reverse=True), "SNR can only fall along a receiver"


def test_matched_mixer_reproduces_its_noise_figure(parts_lib: PartsLibrary) -> None:
    res = run(
        parts_lib,
        [source("s", 5e9, -60), source("lo", 4.9e9, 7, **QUIET), node("mix", "mixer", MATCHED_MIXER, MIXER_PORTS), load()],
        [wire("s", "mix"), wire("lo", "mix.south"), wire("mix", "end")],
    )
    assert floor(res, "mix_end") - KT0_DBM + 7 == pytest.approx(7.5, abs=0.01)


def test_strong_blocker_raises_floor_at_weak_wanted_signal(parts_lib: PartsLibrary) -> None:
    blocker = {"extraTones": [{"freqHz": 5.01e9, "powerDbm": -20}]}
    nodes = [
        source("s", 5e9, -80, **blocker), source("lo", 4.9e9, 7, phaseNoise=[[1e3, -110], [1e8, -110]]),
        node("mix", "mixer", MATCHED_MIXER, MIXER_PORTS), node("ifa", "amp", {"gainDb": 20, "nfDb": 3, **MATCHED_AMP}), load(),
    ]
    res = run(parts_lib, nodes, [wire("s", "mix"), wire("lo", "mix.south"), wire("mix", "ifa"), wire("ifa", "end")])
    assert res["stageMetrics"]["mix"]["reciprocalNoiseDbmHz"] == pytest.approx(-20 - 7 - 110, abs=0.01)
    for edge, expected in (("mix_ifa", -137.0), ("ifa_end", -117.0)):  # and it is amplified like any noise
        t = tone(res, edge, 1e8)
        assert t["powerDbm"] - t["snrDb"] - 60 == pytest.approx(expected, abs=0.05)


def test_wire_loss_attenuates_tone_and_noise_alike(parts_lib: PartsLibrary) -> None:
    nodes = [source("s", 1e9, -50), node("a", "amp", {"gainDb": 30, "nfDb": 3, **MATCHED_AMP}), load()]
    res = run(parts_lib, nodes, [wire("s", "a"), wire("a", "end", lossDb=20)])
    assert floor(res, "a_end") == pytest.approx(KT0_DBM + db(lin(33 - 20) + 1 - lin(-20)), abs=0.01)


@pytest.mark.parametrize("s11", [0.0, -0.28, 0.1j, 0.5])
def test_four_parameter_noise_matches_ieee_for_any_s11(s11: complex) -> None:
    f_min, g_opt, rn = lin(1.2), cmath.rect(0.35, math.radians(120)), 0.3
    params = {"noiseParams": {"fMinDb": 1.2, "gammaOptMag": 0.35, "gammaOptDeg": 120, "rnOhm": 15}}
    s = np.array([[s11, 0], [cmath.rect(10, 1.0), 0]])
    cs = eval_block_noise_wave_cov(block("amp", ["in", "out"], params), s)
    for gs in (0, 0.3, -0.5 + 0.3j, g_opt):
        ieee = f_min + 4 * rn * abs(gs - g_opt) ** 2 / ((1 - abs(gs) ** 2) * abs(1 + g_opt) ** 2)
        to_out = np.array([s[1, 0] * gs / (1 - gs * s11), 1.0])
        out_n = (to_out @ cs @ to_out.conj()).real
        assert db(1 + out_n / (KT0 * 100 * (1 - abs(gs) ** 2) / abs(1 - gs * s11) ** 2)) == pytest.approx(db(ieee), abs=1e-6)


def test_amp_excess_noise_does_not_follow_ambient_temperature() -> None:
    amp, s = block("amp", ["in", "out"], {"nfDb": 3}), np.array([[0, 0], [10, 0]], dtype=complex)
    cold, warm = (eval_block_noise_wave_cov(amp, s, temperature_k=t)[1, 1].real for t in (77.0, 290.0))
    assert cold / warm == pytest.approx(1.0)


def test_mixer_noise_figure_follows_conversion_loss(parts_lib: PartsLibrary) -> None:
    def stage(lo_dbm: float, params: dict[str, Any]) -> dict[str, Any]:
        nodes = [source("s", 5e9, -40), source("lo", 4.9e9, lo_dbm), node("mix", "mixer", params, MIXER_PORTS), load()]
        res = run(parts_lib, nodes, [wire("s", "mix"), wire("lo", "mix.south"), wire("mix", "end")])
        return next(r for r in res["cascade"] if r["nodeId"] == "mix")

    starved = stage(-13, MATCHED_MIXER)  # 20 dB low at 0.5 dB/dB -> 10 dB more loss
    assert starved["gainDb"] == pytest.approx(-17, abs=0.01) and starved["nfDb"] == pytest.approx(17.5, abs=0.01)
    assert stage(7, {"conversionLossDb": 10})["nfDb"] == pytest.approx(10.5)


# --- ADC --------------------------------------------------------------------------------------


def test_adc_jitter_noise_scales_with_signal_level() -> None:
    params = {"sampleRateHz": 250e6, "bits": 16, "enob": 16, "fullScaleDbm": 10, "apertureJitterS": 1e-12}
    jitter_db = 20 * math.log10(2 * math.pi * 100e6 * 1e-12)
    quant_dbm = 10 - (6.02 * 16 + 1.76)
    for level in (-60.0, 9.0):
        _out, m = process_adc([Tone(100e6, dbm_to_wave_amp(level))], params)
        assert 10 - m["effectiveSnrDb"] == pytest.approx(db(lin(quant_dbm) + lin(level + jitter_db)), abs=0.01)
        assert m["snrJitterDb"] == pytest.approx(-jitter_db)


def test_adc_clip_spur_comes_from_the_strongest_tone() -> None:
    out, _m = process_adc([Tone(1e6, dbm_to_wave_amp(-60)), Tone(5e6, dbm_to_wave_amp(13))], {"fullScaleDbm": 10})
    assert [t.freq_hz for t in out if "CLIP" in t.provenance] == [15e6]


def test_digital_snr_includes_noise_arriving_at_the_adc(parts_lib: PartsLibrary) -> None:
    amp = {"gainDb": 60, "nfDb": 10, "p1dbOutDbm": 40, "psatDbm": 42, "oip3Dbm": 60, **MATCHED_AMP}
    res = chain(parts_lib, [source("s", 1e6, -60), node("a", "amp", amp), node("adc", "adc", {"inputReturnLossDb": 80}, {"west": "in"})])
    digital = res["probes"]["node:adc:digital"]["tones"][0]["snrDb"]
    assert digital < tone(res, "a_adc", 1e6)["snrDb"]
    assert digital == pytest.approx(tone(res, "a_adc", 1e6)["snrDb"], abs=0.05)


# --- passive blocks, S-parameters, filters ----------------------------------------------------


@pytest.mark.parametrize(
    "model, ports, params, main",
    [
        ("coupler", ["in", "thru", "cpl", "iso"], {"couplingDb": 10, "insertionLossDb": 0.6, "directivityDb": 20}, (2, 0, -10.0)),
        ("coupler", ["in", "thru", "cpl", "iso"], {"couplingDb": 3, "insertionLossDb": 0.3, "directivityDb": 25}, None),
        ("splitter", ["in", "out1", "out2"], {"insertionLossDb": 3.5, "isolationDb": 12, "returnLossDb": 14}, (1, 0, -3.5)),
        ("splitter", ["in", "out1", "out2"], {}, (1, 0, -3.5)),
        ("circulator", ["p1", "p2", "p3"], {}, (1, 0, -0.5)),
        ("rf_switch", ["com", "t1", "t2"], {}, (1, 0, -0.8)),
        ("phase_shifter", ["in", "out"], {"phaseDeg": 40}, (1, 0, -0.5)),
        ("attenuator", ["in", "out"], {"attenuationDb": 0.5}, (1, 0, -0.5)),
    ],
)
def test_passive_blocks_have_no_gain_and_emit_exactly_ktb(model: str, ports: list[str], params: dict[str, Any], main: Any) -> None:
    blk = block(model, ports, params)
    s, _w = eval_block_s_matrix(blk, 1e9)
    assert np.linalg.svd(s, compute_uv=False)[0] <= 1 + 1e-9
    total = eval_block_noise_wave_cov(blk, s, 290.0) + KT0 * s @ s.conj().T
    assert np.diag(total).real / KT0 == pytest.approx(np.ones(len(ports)))
    if main:
        i, j, level_db = main
        assert 20 * math.log10(abs(s[i, j])) == pytest.approx(level_db, abs=0.01)


def test_hybrid_driven_from_both_sides_conserves_power(parts_lib: PartsLibrary) -> None:
    half = {"insertionLossDb": 3.0103, "isolationDb": 80, "returnLossDb": 80}
    hybrid = {"couplingDb": 3.0103, "insertionLossDb": 0, "directivityDb": 80, "returnLossDb": 80}
    nodes = [
        source("s", 1e9, 0), node("sp", "splitter", half, {"west": "in", "a": "out1", "b": "out2"}),
        node("h", "coupler", hybrid, {"in": "in", "iso": "iso", "thru": "thru", "cpl": "cpl"}), load("x"), load("y"),
    ]
    edges = [wire("s", "sp"), wire("sp.a", "h.in"), {**wire("sp.b", "h.iso"), "id": "sp_h2"}, wire("h.thru", "x"), wire("h.cpl", "y")]
    res = run(parts_lib, nodes, edges)
    assert db(sum(lin(tone(res, e, 1e9)["powerDbm"]) for e in ("h_x", "h_y"))) == pytest.approx(0.0, abs=0.01)


@pytest.mark.parametrize("source_rl, load_rl", [(14.0, 6.0), (6.0, 6.0), (6.0, 60.0)])
def test_s_parameter_sweep_ignores_the_end_blocks(source_rl: float, load_rl: float) -> None:
    src = RfBlock("s", "lo", "source", "S", None, ["out"], {"out": "e"}, {"e": "out"}, {}, {"outputReturnLossDb": source_rl})
    ant = RfBlock("l", "antenna", "antenna", "L", None, ["rf"], {"rf": "w"}, {"w": "rf"}, {}, {"returnLossDb": load_rl})
    line = RfEdge("e", "s", "e", "l", "w", loss_db=1.0, delay_s=1e-10, z0_ohm=75.0)
    sw = compute_single_path_sparam_sweep(RfNetlist(blocks={"s": src, "l": ant}, edges=[line], taps=set()), np.array([1e9]), ("s", "out"), ("l", "rf"))
    r0, g = 0.2, 10 ** (-1 / 20) * cmath.exp(-2j * math.pi * 0.1)
    den = 1 - r0**2 * g**2
    assert sw["s11Db"][0] == pytest.approx(20 * math.log10(abs(r0 * (1 - g**2) / den)))
    assert sw["s21Db"][0] == pytest.approx(20 * math.log10(abs((1 - r0**2) * g / den)))
    assert sw["s22Db"][0] == pytest.approx(sw["s11Db"][0]) and sw["s12Db"][0] == pytest.approx(sw["s21Db"][0])


@pytest.mark.parametrize("topology", ["butterworth", "chebyshev2", "bessel"])
@pytest.mark.parametrize("filter_type", ["lowpass", "highpass", "bandpass", "bandstop"])
@pytest.mark.parametrize("order", [3, 6])
def test_cutoff_is_the_3_db_point(topology: str, filter_type: str, order: int) -> None:
    p = {"topology": topology, "filterType": filter_type, "order": order, "cutoffHz": 1e9, "fLowHz": 1e9, "fHighHz": 1.4e9, "insertionLossDb": 0}
    edges = (1e9, 1.4e9) if filter_type.startswith("band") else (1e9,)
    for f in edges:
        assert 20 * math.log10(abs(eval_filter_s_matrix(p, f)[1, 0])) == pytest.approx(-3.01, abs=0.01)


# --- amplifiers, mixers, phase and delay ------------------------------------------------------


@pytest.mark.parametrize("p1db, psat", [(18, 20), (10.5, 12.5), (20, 25), (20, 20.5)])
def test_gain_drops_exactly_1_db_at_datasheet_p1db(p1db: float, psat: float) -> None:
    assert compute_rapp_compression(dbm_to_watts(p1db + 1), 0.0, p1db, psat)[1] == pytest.approx(1.0, abs=1e-6)
    assert psat_from_rapp(p1db, rapp_exponent(p1db, psat)) == pytest.approx(psat, abs=1e-6)


def test_jitter_integral_of_a_power_law() -> None:
    offsets = [1e3, 1e4, 1e5, 1e6]
    flat = integrate_phase_jitter(offsets, [-100.0] * 4, 1e9)["rmsRad"]
    assert flat == pytest.approx(math.sqrt(2 * 1e-10 * (1e6 - 1e3)))
    slope20 = integrate_phase_jitter(offsets, [-80.0, -100.0, -120.0, -140.0], 1e9)["rmsRad"]  # L = 1e-2 / f^2
    assert slope20 == pytest.approx(math.sqrt(2 * 1e-2 * (1e-3 - 1e-6)))
    slope10 = integrate_phase_jitter(offsets, [-90.0, -100.0, -110.0, -120.0], 1e9)["rmsRad"]  # L = 1e-6 / f
    assert slope10 == pytest.approx(math.sqrt(2 * 1e-6 * math.log(1e3)))


@pytest.mark.parametrize("fn, expected", [("both", [6.02]), ("tones_only", [6.02]), ("matrix_only", [6.02]), ("mute", [])])
def test_custom_python_gain_is_applied_once(parts_lib: PartsLibrary, tmp_path: Path, fn: str, expected: list[float]) -> None:
    code = tmp_path / "blk.py"
    code.write_text(
        "def _x2(k): return {'tones': [{'freqHz': t['freqHz'], 'waveReal': 2*t['waveReal'], 'waveImag': 2*t['waveImag']} for t in k['tones']]}\n"
        "def both(mode, **k): return [[0, 0], [2.0, 0]] if mode == 's_matrix' else _x2(k)\n"
        "def tones_only(mode, **k): return None if mode == 's_matrix' else _x2(k)\n"
        "def matrix_only(mode, **k): return [[0, 0], [2.0, 0]] if mode == 's_matrix' else None\n"
        "def mute(mode, **k): return None if mode == 's_matrix' else {'tones': []}\n",
        encoding="utf-8",
    )
    res = chain(parts_lib, [source("s", 1e9, 0), node("c", "custom_py", customPy={"file": str(code), "callable": fn}), load()])
    assert [t["powerDbm"] for t in res["probes"]["edge:c_end"]["tones"]] == pytest.approx(expected, abs=0.01)


@pytest.mark.parametrize("extra_stages", [0, 5])
def test_cable_and_amp_delay_are_counted_once(parts_lib: PartsLibrary, extra_stages: int) -> None:
    doublers = [node(f"x{i}", "freq_mult", {"conversionLossDb": 0, "returnLossDb": 80}) for i in range(extra_stages)]
    amp = {"gainDb": 20, "delayS": 1e-9, "p1dbOutDbm": 12, **MATCHED_AMP}  # driven into compression
    nodes = [source("s", 1.3e9, -10), node("a", "amp", amp), *doublers, load()]
    res = chain(parts_lib, nodes, first_wire={"delayS": 5e-9})
    before, after = tone(res, "s_a", 1.3e9), tone(res, f"a_{nodes[2]['id']}", 1.3e9)
    assert before["lineage"][0]["delayS"] == pytest.approx(5e-9, rel=1e-4)
    assert after["lineage"][0]["delayS"] == pytest.approx(6e-9, rel=1e-4)
    assert cmath.rect(1, math.radians(after["phaseDeg"])) == pytest.approx(cmath.exp(-2j * math.pi * 1.3e9 * 6e-9), abs=1e-6)


def test_products_carry_the_phase_of_their_parents() -> None:
    phi = 0.4
    out, _m = process_amp_nonlinear([Tone(1e9, cmath.rect(dbm_to_wave_amp(-5), phi))], {"gainDb": 20, "p1dbOutDbm": 20})
    phases = {round(t.freq_hz / 1e9): cmath.phase(t.wave) for t in out}
    assert phases[1] == pytest.approx(phi) and phases[2] == pytest.approx(2 * phi)
    assert phases[3] == pytest.approx(3 * phi - math.pi)  # cubic term is negative


def test_mixer_two_tone_products_follow_iip2_and_iip3(parts_lib: PartsLibrary) -> None:
    nodes = [
        source("s", 5e9, -10, extraTones=[{"freqHz": 5.01e9, "powerDbm": -10}]), source("lo", 4.9e9, 7),
        node("mix", "mixer", {**MATCHED_MIXER, "iip3Dbm": 10, "iip2Dbm": 40, "p1dbInDbm": 30}, MIXER_PORTS), load(),
    ]
    res = run(parts_lib, nodes, [wire("s", "mix"), wire("lo", "mix.south"), wire("mix", "end")])
    for freq in (90e6, 120e6):
        assert tone(res, "mix_end", freq)["powerDbm"] == pytest.approx(3 * -10 - 2 * 10 - 7, abs=0.05)
    assert tone(res, "mix_end", 10e6)["powerDbm"] == pytest.approx(2 * -10 - 40 - 7, abs=0.05)


def test_long_chain_of_converting_stages_settles(parts_lib: PartsLibrary) -> None:
    n = 14
    stages = [node(f"x{i}", "freq_mult", {"conversionLossDb": 0, "returnLossDb": 80, "fundamentalIsolationDb": 200}) for i in range(n)]
    res = chain(parts_lib, [source("s", 1e5, 0), *stages, load()])
    assert tone(res, f"x{n - 1}_end", 1e5 * 2**n)["powerDbm"] == pytest.approx(0.0, abs=0.01)
    assert not [w for w in res["warnings"] if w["code"] == "NOT_CONVERGED"]


# --- cascade ----------------------------------------------------------------------------------


def test_cascade_follows_the_receive_path_only(parts_lib: PartsLibrary) -> None:
    """TX chain, LO branch and RX chain must not multiply into one another."""
    nodes = [
        source("tx", 5e9, 14, chirp={"startHz": 5e9, "stopHz": 5.1e9, "rampS": 1e-3}),
        node("sp", "splitter", {}, {"west": "in", "north": "out1", "south": "out2"}),
        node("pa", "amp", {"gainDb": 15, "p1dbOutDbm": 40, "psatDbm": 42, "oip3Dbm": 60}),
        node("ant_tx", "antenna"), node("ant_rx", "antenna"),
        node("lna", "amp", {"gainDb": 20, "nfDb": 1.5}),
        node("mix", "mixer", {"conversionLossDb": 7, "nfDb": 7.5}, MIXER_PORTS),
        node("lpf", "filter", {"cutoffHz": 5e6, "insertionLossDb": 0.5}),
        node("adc", "adc", {}, {"west": "in"}),
    ]
    edges = [
        wire("tx", "sp"), wire("sp.north", "pa"), wire("pa", "ant_tx"), wire("ant_rx", "lna"),
        wire("sp.south", "mix.south"), wire("lna", "mix"), wire("mix", "lpf"), wire("lpf", "adc"),
    ]
    link = {"id": "t", "txNodeId": "ant_tx", "rxNodeId": "ant_rx", "mode": "radar_target", "rangeM": 300, "rcsM2": 10}
    res = run(parts_lib, nodes, edges, wirelessLinks=[link])
    rows = {r["nodeId"]: r for r in res["cascade"]}
    assert [r["nodeId"] for r in res["cascade"] if r["origin"] == "ant_rx"] == ["ant_rx", "lna", "mix", "lpf", "adc"]
    assert (res["summary"]["cascadeFrom"], res["summary"]["cascadeTo"]) == ("ant_rx", "adc")
    assert res["summary"]["cascadedGainDb"] == pytest.approx(20 - 7 - 0.5, abs=0.05)
    friis = lin(1.5) + (lin(7.5) - 1) / lin(20) + (lin(0.5) - 1) / lin(13)
    assert res["summary"]["cascadedNfDb"] == pytest.approx(db(friis), abs=0.02)
    assert rows["pa"]["origin"] == "tx" and rows["pa"]["cumGainDb"] == pytest.approx(-3.5 + 15, abs=0.05)
    assert rows["lpf"]["pOutDbm"] - rows["ant_rx"]["pOutDbm"] == pytest.approx(12.5, abs=2.0)  # the echo (plus mismatch), not the leakage


def test_cascade_uses_the_real_filter_loss(parts_lib: PartsLibrary) -> None:
    lpf = {"cutoffHz": 1e9, "order": 5, "insertionLossDb": 1}
    res = chain(parts_lib, [source("s", 5e9, 0), node("f", "filter", lpf), load()])
    assert res["cascade"][1]["gainDb"] == pytest.approx(-(1 + db(1 + 5**10)), abs=0.05)


def test_filter_settings_change_the_simulated_response(parts_lib: PartsLibrary) -> None:
    def out(freq: float, **params: Any) -> float:
        p = {"topology": "butterworth", "order": 3, "cutoffHz": 1e9, "insertionLossDb": 0.0, "returnLossDb": 60, **params}
        return tone(chain(parts_lib, [source("s", freq, 0), node("f", "filter", p), load()]), "f_end", freq)["powerDbm"]

    # Insertion loss shifts the passband one for one
    assert out(1e7) - out(1e7, insertionLossDb=2.5) == pytest.approx(2.5, abs=0.02)
    # A decade past cutoff: 20 dB per order (source mismatch adds a little ripple)
    assert out(1e10, order=2) - out(1e10, order=3) == pytest.approx(20.0, abs=0.5)
    # Moving the cutoff up brings the same tone back into the passband
    assert out(3e9, cutoffHz=1e10) - out(3e9) > 25


def test_node_can_switch_a_measured_part_to_its_adjustable_model(parts_lib: PartsLibrary) -> None:
    def out(**sim: Any) -> float:
        f = {**node("f", "filter", {"insertionLossDb": 6.0}), "id": "f"}
        f["sim"].update({"partId": "tdk-dea165550bt-2322a1-h", **sim})
        return tone(chain(parts_lib, [source("s", 5.6e9, 0), f, load()]), "f_end", 5.6e9)["powerDbm"]

    assert out() > -3  # file wins: the 6 dB setting has no effect
    assert out(useTouchstone=False) == pytest.approx(-6.0, abs=1.0)
