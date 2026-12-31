"""Source-owned chirps: definition, per-tone slope, multiple sources, radar signs and RCS."""

from __future__ import annotations

import copy
import math
from typing import Any

import pytest

from tikz_sim.domains.rf.channel import compute_link_propagation
from tikz_sim.domains.rf.chirp import ChirpSpec, merge_chirp_layers, resolve_chirps, tone_slope_hz_per_s
from tikz_sim.domains.rf.mixer import process_mixer_mixing
from tikz_sim.domains.rf.models import SPEED_OF_LIGHT, SourcePathTerm, Tone, combine_tones, dbm_to_wave_amp
from tikz_sim.domains.rf.solver import run_rf_simulation
from tikz_sim.parts_loader import PartsLibrary, find_default_parts_dir

S1 = 1.0e11
CHIRP_A = {"startHz": 1.0e9, "stopHz": 1.1e9, "rampS": 1e-3}


@pytest.fixture(scope="module")
def parts_lib() -> PartsLibrary:
    return PartsLibrary(find_default_parts_dir())


def node(nid: str, model: str, params: dict[str, Any] | None = None, roles: dict[str, str] | None = None, **sim: Any) -> dict[str, Any]:
    return {"id": nid, "kind": "text_block", "label": nid, "sim": {"domain": "rf", "rfModel": model, "params": params or {}, "portRoles": roles or {}, **sim}}


def wire(src: str, dst: str) -> dict[str, Any]:
    (s, sa), (d, da) = src.split("."), dst.split(".")
    return {"id": f"{s}_{d}", "source": {"nodeId": s, "anchor": sa}, "target": {"nodeId": d, "anchor": da}}


THRU = {"west": "in", "east": "out"}


def homodyne(tx: dict[str, Any], lo: dict[str, Any] | None = None, link: dict[str, Any] | None = None, **rf: Any) -> dict[str, Any]:
    """Source -> splitter -> antenna, with the split (or a second source) driving the RX mixer LO."""
    nodes = [
        node("tx", "source", {"powerDbm": 15, **tx}, {"east": "out"}),
        node("sp", "splitter", {}, {"west": "in", "north": "out1", "south": "out2"}),
        node("ant_tx", "antenna", {"gainDbi": 10}, {"west": "rf"}),
        node("ant_rx", "antenna", {"gainDbi": 10}, {"west": "rf"}),
        node("mix", "mixer", {}, {"east": "rf", "north": "lo", "west": "if"}),
        node("lpf", "filter", {"filterType": "lowpass", "order": 7, "cutoffHz": 3e6}, {"east": "in", "west": "out"}),
        node("adc", "adc", {"sampleRateHz": 10e6, "bits": 14, "fullScaleDbm": -80}, {"east": "in"}),
    ]
    edges = [wire("tx.east", "sp.west"), wire("sp.north", "ant_tx.west"), wire("ant_rx.west", "mix.east"), wire("mix.west", "lpf.east"), wire("lpf.west", "adc.east")]
    if lo is None:
        edges.append(wire("sp.south", "mix.north"))
    else:
        nodes.append(node("lo2", "source", {"powerDbm": 10, **lo}, {"east": "out"}))
        edges.append(wire("lo2.east", "mix.north"))
    target = {"id": "t1", "txNodeId": "ant_tx", "rxNodeId": "ant_rx", "mode": "radar_target", "rangeM": 300, "rcsM2": 1.0, "velocityMps": 0, **(link or {})}
    return {"nodes": nodes, "edges": edges, "diagramSim": {"activeDomain": "rf", "rf": {"spurFloorDbm": -170, "wirelessLinks": [target], **rf}}}


def run(diagram: dict[str, Any], parts_lib: PartsLibrary) -> dict[str, Any]:
    res = run_rf_simulation(diagram, parts_lib)
    assert res["ok"], res.get("error")
    return res


def adc_tone_near(res: dict[str, Any], freq_hz: float, tol: float = 50.0) -> dict[str, Any]:
    tones = [t for t in res["probes"]["edge:lpf_adc"]["tones"] if abs(t["freqHz"] - freq_hz) < tol]
    assert tones, f"no tone near {freq_hz}"
    return max(tones, key=lambda t: t["powerDbm"])


# --- definition -------------------------------------------------------------------------------


def test_chirp_state_over_time() -> None:
    saw = ChirpSpec(1e9, 1.1e9, 1e-3, idle_s=0.5e-3, start_delay_s=1e-4)
    assert saw.state_at(1e-4) == pytest.approx((1e9, S1))
    assert saw.state_at(6e-4) == pytest.approx((1.05e9, S1))
    assert saw.state_at(1.1e-3) == pytest.approx((1.1e9, S1))
    assert saw.state_at(1.3e-3) == (1e9, 0.0)
    assert saw.state_at(6e-4 + 3 * saw.period_s) == pytest.approx((1.05e9, S1))

    tri = ChirpSpec(1e9, 1.1e9, 1e-3, shape="triangle")
    assert tri.state_at(0.25e-3) == pytest.approx((1.025e9, S1))
    assert tri.state_at(1.25e-3) == pytest.approx((1.075e9, -S1))

    down = ChirpSpec(1.1e9, 1e9, 1e-3)
    assert down.slope_hz_per_s == pytest.approx(-S1)
    # End of ramp is the stop frequency, not the restart
    assert down.state_at(1e-3)[0] == pytest.approx(1e9)


def test_node_overrides_part_key_by_key_and_legacy_params_convert() -> None:
    part = {"freqHz": 1.05e9, "chirp": CHIRP_A}
    assert merge_chirp_layers([part, {"chirp": {"rampS": 1e-2}}]) == {**CHIRP_A, "rampS": 1e-2}
    assert merge_chirp_layers([part, {"chirp": None}]) is None
    assert merge_chirp_layers([part, {"chirpDurationS": 1e-2}]) == {**CHIRP_A, "rampS": 1e-2}
    legacy = {"freqHz": 1.25e9, "chirpBandwidthHz": 500e6, "chirpDurationS": 100e-6, "chirpSlopeHzPerS": 5e12}
    assert merge_chirp_layers([legacy]) == {"startHz": 1.0e9, "stopHz": 1.5e9, "rampS": 100e-6}
    assert merge_chirp_layers([{"freqHz": 1e9}]) is None


def test_sync_follows_leader_timing_and_survives_loops() -> None:
    warnings: list[dict[str, Any]] = []
    out = resolve_chirps(
        {"b": {"startHz": 2e9, "stopHz": 2.2e9, "startDelayS": 1e-5, "syncTo": "a"}, "a": {**CHIRP_A, "startDelayS": 2e-5}}, warnings
    )
    assert not warnings
    assert out["b"].ramp_s == 1e-3 and out["b"].start_delay_s == pytest.approx(3e-5)
    assert out["b"].slope_hz_per_s == pytest.approx(2e11)

    looped = resolve_chirps({"a": {**CHIRP_A, "syncTo": "b"}, "b": {**CHIRP_A, "syncTo": "a"}}, warnings)
    assert set(looped) == {"a", "b"}
    assert any(w["code"] == "CHIRP_SYNC_LOOP" for w in warnings)


# --- speed control ----------------------------------------------------------------------------


@pytest.mark.parametrize("ramp_s", [1e-3, 1e-2, 1e-4])
def test_ramp_time_sets_beat(parts_lib: PartsLibrary, ramp_s: float) -> None:
    res = run(homodyne({"chirp": {**CHIRP_A, "rampS": ramp_s}}), parts_lib)
    expected = (0.1e9 / ramp_s) * 2 * 300 / SPEED_OF_LIGHT
    assert res["wirelessLinks"][0]["beatFreqHz"] == pytest.approx(expected)
    beat = adc_tone_near(res, expected)
    assert beat["slopeHzPerS"] == pytest.approx(0.0, abs=1.0)


def test_unconnected_chirp_does_not_change_the_result(parts_lib: PartsLibrary) -> None:
    base = homodyne({"chirp": CHIRP_A})
    other = copy.deepcopy(base)
    other["nodes"].insert(0, node("aaa", "source", {"chirp": {"startHz": 1e9, "stopHz": 2e9, "rampS": 1e-5}}))
    r0, r1 = run(base, parts_lib), run(other, parts_lib)
    assert r1["chirp"]["snapshotS"] == r0["chirp"]["snapshotS"]
    assert r1["wirelessLinks"][0]["beatFreqHz"] == pytest.approx(r0["wirelessLinks"][0]["beatFreqHz"])


def test_link_slope_is_ignored_with_a_warning(parts_lib: PartsLibrary) -> None:
    res = run(homodyne({"chirp": CHIRP_A}, link={"chirpSlopeHzPerS": 9e12}), parts_lib)
    assert res["wirelessLinks"][0]["chirpSlopeHzPerS"] == pytest.approx(S1)
    assert any(d["code"] == "LINK_SLOPE_IGNORED" for d in res["validation"]["diagnostics"])


def test_part_limits_warn(parts_lib: PartsLibrary) -> None:
    d = homodyne({"chirp": {"stopHz": 1.6e9, "rampS": 1e-6}})
    d["nodes"][0]["sim"]["partId"] = "crystek-cvco55be-1000-1500"
    codes = {w["code"] for w in run(d, parts_lib)["warnings"]}
    assert {"CHIRP_OUT_OF_RANGE", "CHIRP_FASTER_THAN_LOOP"} <= codes


# --- several sources --------------------------------------------------------------------------


def two_chirp_chain(snapshot_s: float) -> dict[str, Any]:
    """Low-side mixing of two different chirps, then an amp (harmonics/IM), doubler and ADC."""
    return {
        "nodes": [
            node("a", "source", {"powerDbm": -5, "chirp": CHIRP_A}, {"east": "out"}),
            node("b", "source", {"powerDbm": 7, "chirp": {"startHz": 3.0e9, "stopHz": 2.8e9, "rampS": 0.7e-3, "startDelayS": 1e-5}}, {"east": "out"}),
            node("mix", "mixer", {}, {"west": "rf", "south": "lo", "east": "if"}),
            node("amp", "amp", {"gainDb": 15, "p1dbOutDbm": 5, "psatDbm": 7, "oip3Dbm": 15}, THRU),
            node("x2", "freq_mult", {"multiplier": 2}, THRU),
            node("adc", "adc", {"sampleRateHz": 1.7e9}, {"west": "in"}),
        ],
        "edges": [wire("a.east", "mix.west"), wire("b.east", "mix.south"), wire("mix.east", "amp.west"), wire("amp.east", "x2.west"), wire("x2.east", "adc.west")],
        "diagramSim": {"activeDomain": "rf", "rf": {"snapshotS": snapshot_s, "spurFloorDbm": -110}},
    }


def test_reported_slope_matches_actual_frequency_motion(parts_lib: PartsLibrary) -> None:
    """Independent check of every sign: move time by 1 ns and compare each tone's real shift."""
    t0, dt = 0.31e-3, 1e-9
    r0, r1 = run(two_chirp_chain(t0), parts_lib), run(two_chirp_chain(t0 + dt), parts_lib)
    checked: set[str] = set()
    for key, p0 in r0["probes"].items():
        def ident(t: dict[str, Any]) -> tuple[Any, ...]:
            return tuple(sorted((x["sourceId"], round(x["mult"], 6)) for x in t["lineage"]))

        later: dict[tuple[Any, ...], list[dict[str, Any]]] = {}
        for t in r1["probes"][key]["tones"]:
            later.setdefault(ident(t), []).append(t)
        for t in p0["tones"]:
            expected = t["freqHz"] + t["slopeHzPerS"] * dt
            twins = later.get(ident(t), [])
            if t["powerDbm"] < -100 or not t["lineage"]:
                continue  # may drop below the spur floor between runs
            assert twins and min(abs(x["freqHz"] - expected) for x in twins) < 1.0, (key, t)
            checked.add(t["category"])
    assert {"fundamental", "harmonic", "im", "alias"} <= checked, checked

    s_a, s_b = 1e11, -0.2e9 / 0.7e-3
    if_tones = r0["probes"]["edge:mix_amp"]["tones"]
    diff = next(t for t in if_tones if t["provenance"] == "mix 1×RF-1×LO")
    total = next(t for t in if_tones if t["provenance"] == "mix 1×RF+1×LO")
    assert diff["slopeHzPerS"] == pytest.approx(s_b - s_a)  # RF below LO: spectrum inverted
    assert total["slopeHzPerS"] == pytest.approx(s_a + s_b)
    doubled = [t for t in r0["probes"]["edge:x2_adc"]["tones"] if t["provenance"] == "x2 ×2"]
    assert any(t["slopeHzPerS"] == pytest.approx(2 * (s_a + s_b)) for t in doubled)


def test_lo_from_a_different_chirp_leaves_a_sweeping_beat(parts_lib: PartsLibrary) -> None:
    same = run(homodyne({"chirp": CHIRP_A}, lo={"chirp": {**CHIRP_A, "syncTo": "tx"}}), parts_lib)
    fast = {"startHz": 1.0e9, "stopHz": 1.1e9, "rampS": 0.9e-3}
    diff = run(homodyne({"chirp": CHIRP_A}, lo={"chirp": fast}, snapshotS=1e-6), parts_lib)

    beat = S1 * 600 / SPEED_OF_LIGHT
    assert adc_tone_near(same, beat)["slopeHzPerS"] == pytest.approx(0.0, abs=1.0)
    swept = [t for t in diff["probes"]["edge:lpf_adc"]["tones"] if "1×RF-1×LO" in t["provenance"] and t["category"] != "mixer_spur"]
    assert swept and all(abs(t["slopeHzPerS"]) == pytest.approx(0.1e9 / 0.9e-3 - S1) for t in swept)
    # The ADC FFT shows the sweep as a smear, not as a clean peak.
    peak = lambda r: r["probes"]["node:adc:digital"]["adcFft"]["peakCounts"]  # noqa: E731
    assert peak(diff) < 0.5 * peak(same)


def test_crossing_chirps_are_not_summed_but_multipath_is() -> None:
    w = dbm_to_wave_amp(0.0)
    a = Tone(1e9, w, lineage=(SourcePathTerm("a", 1.0),))
    a_late = Tone(1e9, w, lineage=(SourcePathTerm("a", 1.0, 5e-9),))
    b = Tone(1e9, w, lineage=(SourcePathTerm("b", 1.0),))
    assert len(combine_tones([a, b])) == 2
    merged = combine_tones([a, a_late])
    assert len(merged) == 1 and merged[0].power_dbm == pytest.approx(6.02, abs=0.01)


def test_second_lo_mixes_at_its_relative_level() -> None:
    rf = [Tone(5.0e9, dbm_to_wave_amp(-30), lineage=(SourcePathTerm("rx", 1.0),))]
    main = Tone(4.0e9, dbm_to_wave_amp(7), lineage=(SourcePathTerm("a", 1.0),))
    second = Tone(4.2e9, dbm_to_wave_amp(-3), lineage=(SourcePathTerm("b", 1.0),))
    own_spur = Tone(4.4e9, dbm_to_wave_amp(-3), lineage=(SourcePathTerm("a", 2.0),))
    out, _leak, _m = process_mixer_mixing(rf, [main, second, own_spur], {}, node_id="m")
    level = {round(t.freq_hz / 1e6): t.power_dbm for t in out if t.category == "fundamental"}
    assert level[800] == pytest.approx(level[1000] - 10.0, abs=0.01)
    assert 600 not in level


# --- radar link -------------------------------------------------------------------------------


@pytest.mark.parametrize("slope", [2e11, -2e11, 0.0])
@pytest.mark.parametrize("velocity", [0.0, 100.0, -100.0])
def test_received_frequency_signs(slope: float, velocity: float) -> None:
    f, r = 5.8e9, 500.0
    tones = [Tone(f, 1 + 0j, lineage=(SourcePathTerm("c", 1.0), SourcePathTerm("lo", 1.0))), Tone(4.5e9, 0.5 + 0j, lineage=(SourcePathTerm("lo", 1.0),))]
    link = {"mode": "radar_target", "rangeM": r, "velocityMps": velocity}
    out, summary = compute_link_propagation(link, tones, 10, 10, source_slopes={"c": slope})
    tau, doppler = 2 * r / SPEED_OF_LIGHT, 2 * velocity * f / SPEED_OF_LIGHT
    chirped = max(out, key=lambda t: t.freq_hz)
    leak = min(out, key=lambda t: t.freq_hz)
    assert chirped.freq_hz - f == pytest.approx(-slope * tau + doppler, abs=0.01)
    assert summary["beatFreqHz"] == pytest.approx(abs(chirped.freq_hz - f), abs=0.01)
    # The fixed LO leaking out of the TX antenna is only Doppler-shifted
    assert leak.freq_hz - 4.5e9 == pytest.approx(2 * velocity * 4.5e9 / SPEED_OF_LIGHT, abs=0.01)
    assert tone_slope_hz_per_s(chirped, {"c": slope}) == pytest.approx(slope)


def test_rcs_scales_the_return(parts_lib: PartsLibrary) -> None:
    beat = S1 * 600 / SPEED_OF_LIGHT
    p1 = adc_tone_near(run(homodyne({"chirp": CHIRP_A}), parts_lib), beat)["powerDbm"]
    p2 = adc_tone_near(run(homodyne({"chirp": CHIRP_A}, link={"rcsM2": 0.01}), parts_lib), beat)["powerDbm"]
    assert p1 - p2 == pytest.approx(20.0, abs=0.05)
    bad = run_rf_simulation(homodyne({"chirp": CHIRP_A}, link={"rcsM2": 0}), parts_lib)
    assert bad["ok"] is False


# --- sweep ------------------------------------------------------------------------------------


def test_chirp_sweep_steps_time_for_all_sources(parts_lib: PartsLibrary) -> None:
    d = homodyne({"chirp": CHIRP_A}, sweep={"mode": "lo_chirp", "targetNodeId": "tx", "points": 5})
    sw = run(d, parts_lib)["sweep"]
    assert sw["xLabel"] == "Chirp Time (s)"
    assert sw["x"][0] == 0.0 and sw["x"][-1] == pytest.approx(1e-3)
    assert all(math.isfinite(v) for v in sw["series"]["pOutDbm"])

    d["diagramSim"]["rf"]["sweep"].update({"start": 1e9, "stop": 2e9})  # saved in Hz by older versions
    res = run(d, parts_lib)
    assert res["sweep"]["x"][-1] == pytest.approx(1e-3)
    assert any(w["code"] == "SWEEP_UNITS" for w in res["warnings"])


# --- ADC capture length -----------------------------------------------------------------------


def with_capture(n: Any, **tx: Any) -> dict[str, Any]:
    d = homodyne({"chirp": {**CHIRP_A, **tx}})
    adc = next(x for x in d["nodes"] if x["id"] == "adc")
    adc["sim"]["params"]["fftSize"] = n
    return d


@pytest.mark.parametrize("n", [1000, 2500, 10000, 250_000])
def test_capture_length_is_used_exactly_and_sets_bin_width(parts_lib: PartsLibrary, n: int) -> None:
    res = run(with_capture(n, rampS=0.05), parts_lib)
    fft = res["probes"]["node:adc:digital"]["adcFft"]
    assert fft["fftSize"] == n and len(fft["counts"]) == n // 2 + 1
    assert fft["binWidthHz"] == pytest.approx(10e6 / n)
    assert not [w for w in res["warnings"] if w["code"].startswith("ADC_CAPTURE")]


def test_longer_capture_lowers_noise_but_not_the_beat(parts_lib: PartsLibrary) -> None:
    # 1 ms ramp, 10 MSPS: pick a range whose beat sits on a bin for both lengths
    beat = 200e3
    link = {"rangeM": beat / S1 * SPEED_OF_LIGHT / 2}
    ffts = []
    for n in (1000, 10_000):
        d = with_capture(n)
        d["diagramSim"]["rf"]["wirelessLinks"][0].update(link)
        ffts.append(run(d, parts_lib)["probes"]["node:adc:digital"]["adcFft"])
    short, long = ffts
    assert short["peakFreqHz"] == long["peakFreqHz"] == pytest.approx(beat)
    assert long["peakCounts"] == pytest.approx(short["peakCounts"], rel=0.15)
    assert short["noiseFloorCounts"] / long["noiseFloorCounts"] == pytest.approx(math.sqrt(10), rel=0.15)


def test_capture_warnings(parts_lib: PartsLibrary) -> None:
    def codes(n: Any) -> set[str]:
        return {w["code"] for w in run(with_capture(n), parts_lib)["warnings"]}

    assert codes(10_000) == set()  # exactly one 1 ms ramp at 10 MSPS
    assert codes(10_001) == {"ADC_CAPTURE_EXCEEDS_RAMP"}
    assert codes(3) == {"ADC_CAPTURE_ADJUSTED"}
    assert "ADC_CAPTURE_ADJUSTED" in codes("lots")


# --- antenna isolation ------------------------------------------------------------------------


def with_isolation(iso_db: float | None, lna: dict[str, Any] | None = None, **iso: Any) -> dict[str, Any]:
    d = homodyne({"chirp": CHIRP_A})
    if lna is not None:
        d["nodes"].append(node("lna", "amp", {"gainDb": 20, **lna}, {"east": "in", "west": "out"}))
        d["edges"] = [e for e in d["edges"] if e["id"] != "ant_rx_mix"] + [wire("ant_rx.west", "lna.east"), wire("lna.west", "mix.east")]
    if iso_db is not None:
        d["diagramSim"]["rf"]["wirelessLinks"].append(
            {"id": "iso1", "txNodeId": "ant_tx", "rxNodeId": "ant_rx", "mode": "isolation", "distanceM": 3.0, **{"isolationDb": iso_db, **iso}}
        )
    return d


def test_isolation_is_port_to_port_and_ignores_antenna_gain(parts_lib: PartsLibrary) -> None:
    levels = []
    for gain in (0.0, 13.0):
        d = with_isolation(35.0)
        for n in d["nodes"]:
            if n["id"].startswith("ant_"):
                n["sim"]["params"]["gainDbi"] = gain
        res = run(d, parts_lib)
        tx = max(t["powerDbm"] for t in res["probes"]["edge:sp_ant_tx"]["tones"])
        leak = next(x for x in res["wirelessLinks"] if x["id"] == "iso1")
        assert leak["rxPowerDbm"] == pytest.approx(tx - 35.0, abs=0.01)
        levels.append(leak["rxPowerDbm"])
    assert levels[0] == pytest.approx(levels[1], abs=0.01)


def test_leak_beats_at_its_own_short_delay(parts_lib: PartsLibrary) -> None:
    res = run(with_isolation(40.0), parts_lib)
    leak, echo = S1 * 3.0 / SPEED_OF_LIGHT, S1 * 600 / SPEED_OF_LIGHT  # one way, and there and back
    assert adc_tone_near(res, leak)["powerDbm"] > adc_tone_near(res, echo)["powerDbm"] + 30


def test_poor_isolation_desensitises_the_lna(parts_lib: PartsLibrary) -> None:
    echo = S1 * 600 / SPEED_OF_LIGHT
    lna = {"p1dbOutDbm": 5, "psatDbm": 7}

    def result(iso_db: float | None) -> tuple[float, float]:
        res = run(with_isolation(iso_db, lna), parts_lib)
        return res["stageMetrics"]["lna"]["compressionDb"], adc_tone_near(res, echo)["powerDbm"]

    (comp_none, p_none), (comp_good, p_good), (comp_poor, p_poor) = result(None), result(70.0), result(15.0)
    assert comp_good < 0.01 and p_good == pytest.approx(p_none, abs=0.05)
    assert comp_poor > 3.0 and p_poor < p_none - 3.0


def test_cascade_budget_follows_the_echo_not_the_leak(parts_lib: PartsLibrary) -> None:
    def rows(iso_db: float | None) -> dict[str, float]:
        return {r["nodeId"]: r["pOutDbm"] for r in run(with_isolation(iso_db), parts_lib)["cascade"]}

    assert rows(60.0)["ant_rx"] == pytest.approx(rows(None)["ant_rx"], abs=0.01)


def test_bad_isolation_is_rejected(parts_lib: PartsLibrary) -> None:
    for bad in ({"isolationDb": None}, {"isolationDb": -5}, {"rxNodeId": "ant_tx"}):
        assert run_rf_simulation(with_isolation(40.0, **bad), parts_lib)["ok"] is False
