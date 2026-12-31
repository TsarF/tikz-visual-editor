"""End-to-end tests for the 5 GHz FMCW radar transceiver example & NDJSON worker."""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

from tikz_sim.domains.rf.solver import run_rf_simulation
from tikz_sim.parts_loader import PartsLibrary, find_default_parts_dir, validate_part_dict

REPO_ROOT = Path(__file__).resolve().parents[3]
RADAR_TIKZ = REPO_ROOT / "examples" / "5g-fmcw-radar-transceiver.tikz"
# Frozen copy: examples/fmcw-5g-synth.tikz is a working design that changes all the time.
SYNTH_TIKZ = Path(__file__).parent / "fixtures" / "fmcw-5g-synth.tikz"


def _minimal_parse_annotated_radar(path: Path) -> dict:
    """Lightweight Python parser for the annotated radar example (Node tests full TS parser)."""
    text = path.read_text(encoding="utf-8")
    diagram_sim = None
    pending_sim = None
    nodes = []
    edges = []
    style_to_kind = {
        "rblock": "rounded_block",
        "rfpllvco": "pll_vco",
        "rfadc": "adc",
        "rflo": "lo",
        "rfmixer": "mixer",
        "rfamp": "rf_amp",
        "rfantenna": "antenna",
        "rflpf": "lpf",
        "rfbpf": "bpf",
        "rffixedatten": "fixed_attenuator",
        "rfcoupler": "coupler",
        "rfsplitter": "splitter",
        "gain": "gain",
    }
    edge_idx = 1
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if line.startswith("% @diagram-sim:"):
            diagram_sim = json.loads(line.split(":", 1)[1].strip())
        elif line.startswith("% @sim "):
            rest = line[len("% @sim ") :]
            tid, payload = rest.split(":", 1)
            pending_sim = (tid.strip(), json.loads(payload.strip()))
        elif line.startswith("\\node["):
            m_id = re.search(r"\]\s*\(([^)]+)\)", line)
            m_style = re.match(r"\\node\[([a-zA-Z0-9_]+)", line)
            if m_id and m_style:
                nid = m_id.group(1)
                kind = style_to_kind.get(m_style.group(1), "text")
                node = {"id": nid, "kind": kind, "label": nid}
                if pending_sim and pending_sim[0] == nid:
                    node["sim"] = pending_sim[1]
                    pending_sim = None
                nodes.append(node)
        elif line.startswith("\\draw["):
            parens = re.findall(r"\(([^()]+)\)", line)
            if len(parens) >= 2:
                def parse_ep(s: str, node_id_hint: str | None = None) -> dict:
                    s = s.strip()
                    yshift = re.search(r"yshift=([+-]?[0-9.]+)cm", s)
                    base = re.sub(r"^\[[^\]]+\]", "", s).strip()
                    if "." in base:
                        nid, anchor = base.split(".", 1)
                    else:
                        nid, anchor = base, "center"
                    ep = {"nodeId": nid, "anchor": anchor}
                    if nid in ("cpl1", "dc1") and yshift:
                        yv = float(yshift.group(1))
                        if anchor == "west":
                            ep["portId"] = "in" if yv > 0 else "iso"
                        else:
                            ep["portId"] = "thru" if yv > 0 else "cpl"
                    elif nid in ("u5", "u1") and yshift:
                        yv = float(yshift.group(1))
                        ep["portId"] = "out1" if yv > 0 else "out2"
                    return ep

                edges.append(
                    {
                        "id": f"e{edge_idx}",
                        "source": parse_ep(parens[0]),
                        "target": parse_ep(parens[-1]),
                    }
                )
                edge_idx += 1

    return {"diagramSim": diagram_sim, "nodes": nodes, "edges": edges}


def test_5g_fmcw_radar_e2e_python() -> None:
    diagram = _minimal_parse_annotated_radar(RADAR_TIKZ)
    parts_lib = PartsLibrary(find_default_parts_dir(str(REPO_ROOT)))
    res = run_rf_simulation(diagram, parts_lib, diagram_dir=str(RADAR_TIKZ.parent))
    assert res["ok"] is True, res.get("error") or res.get("validation")
    assert len(res["wirelessLinks"]) == 1
    link = res["wirelessLinks"][0]
    assert link["mode"] == "radar_target"
    # R = 50 m -> tau = 333.56 ns; S = 5e12 Hz/s -> S*tau ~ 1.668 MHz
    assert 1.5e6 < link["beatFreqHz"] < 1.9e6

    # TX output around 5.85 GHz reaches ant1
    tx_probe = next(p for p in res["probes"].values() if "ant1" in p["label"])
    assert any(abs(t["freqHz"] - 5.85e9) < 1e6 for t in tx_probe["tones"])

    # ADC digital probe exists and sees baseband beat signal
    adc_probe = res["probes"].get("node:adc1:digital")
    assert adc_probe is not None
    assert len(adc_probe["tones"]) > 0
    assert any(t["freqHz"] < 10e6 for t in adc_probe["tones"])


def test_warm_ndjson_worker_roundtrip() -> None:
    diagram = _minimal_parse_annotated_radar(RADAR_TIKZ)
    reqs = [
        {"id": 1, "method": "ping", "params": {}},
        {"id": 2, "method": "list_parts", "params": {"category": "mixer"}},
        {"id": 3, "method": "validate", "params": {"diagram": diagram}},
        {"id": 4, "method": "run", "params": {"diagram": diagram, "diagramDir": str(RADAR_TIKZ.parent)}},
    ]
    payload = "\n".join(json.dumps(r) for r in reqs) + "\n"
    proc = subprocess.run(
        [sys.executable, "-m", "tikz_sim.worker"],
        input=payload,
        capture_output=True,
        text=True,
        timeout=30,
        check=True,
    )
    lines = [json.loads(ln) for ln in proc.stdout.strip().splitlines() if ln.strip()]
    assert lines[0]["event"] == "ready"
    by_id = {m["id"]: m for m in lines[1:]}
    assert by_id[1]["ok"] is True
    assert by_id[1]["result"]["skrf"]
    assert by_id[2]["ok"] is True
    assert any(p["id"] == "minicircuits-sim-83-plus" for p in by_id[2]["result"]["parts"])
    assert by_id[3]["valid"] if "valid" in by_id[3] else by_id[3]["result"]["valid"] is True
    assert by_id[4]["ok"] is True
    assert by_id[4]["result"]["ok"] is True


def test_fmcw_5g_synth_u12_beat_and_no_leak_double_count() -> None:
    """Regression: 917.3 kHz beat tone reaches u12 IF, u29, u14, and u15 ADC; LO->IF leak is not doubled."""
    synth_tikz = SYNTH_TIKZ

    import shutil
    node_bin = shutil.which("node") or r"C:\Users\Nikita\AppData\Local\Author Software\nvm\.nodejs\node.exe"
    core_uri = (REPO_ROOT / "packages/tikz-core/dist/index.js").as_uri()
    js = (
        "import fs from 'fs'; "
        f"import {{ parseTikzPicture }} from '{core_uri}'; "
        f"console.log(JSON.stringify(parseTikzPicture(fs.readFileSync('{synth_tikz.as_posix()}','utf8'))));"
    )
    diag = json.loads(subprocess.check_output([node_bin, "--input-type=module", "-e", js], text=True, encoding="utf-8"))
    parts_lib = PartsLibrary(find_default_parts_dir(str(REPO_ROOT)))
    res = run_rf_simulation(diag, parts_lib, diagram_dir=str(synth_tikz.parent))
    assert res["ok"] is True, res.get("error")

    expected_beat_hz = res["wirelessLinks"][0]["beatFreqHz"]
    assert 900e3 < expected_beat_hz < 950e3

    # Verify beat tone appears at u12 IF (u12 → rx_if), rx_if out (rx_if → u15), and ADC digital out (u15)
    for label_substr in ("u12 → rx_if", "rx_if → u15"):
        probe = next(p for p in res["probes"].values() if label_substr in p["label"])
        beats = [t for t in probe["tones"] if abs(t["freqHz"] - expected_beat_hz) < 5e3]
        assert beats, f"Missing ~{expected_beat_hz/1e3:.1f} kHz beat tone on {probe['label']}"
    adc_probe = res["probes"]["node:u15:digital"]
    assert any(abs(t["freqHz"] - expected_beat_hz) < 5e3 for t in adc_probe["tones"])

    # Verify 5.8 GHz LO->IF leakage at u12 is NOT double-counted (~P_LO - loToIfIsolationDb)
    lo_p = float(res["stageMetrics"]["u12"]["loPowerDbm"])
    u12_if_probe = next(p for p in res["probes"].values() if "u12 → rx_if" in p["label"])
    u12_if_5p8 = [t for t in u12_if_probe["tones"] if abs(t["freqHz"] - 5.8e9) < 1e6]
    assert u12_if_5p8
    # Allow margin for RF->IF leak & mismatch, but strictly below double-counted (+6 dB) level
    assert u12_if_5p8[0]["powerDbm"] < (lo_p - 28.0) + 4.5



def test_all_parts_library_json_valid() -> None:
    import numpy as np
    import skrf as rf

    parts_dir = find_default_parts_dir(str(REPO_ROOT))
    json_files = sorted(p for p in parts_dir.rglob("*.json") if not p.name.endswith(".schema.json"))
    assert len(json_files) >= 30
    for path in json_files:
        data = json.loads(path.read_text(encoding="utf-8"))
        res = validate_part_dict(data, base_dir=parts_dir, expected_stem=path.stem)
        assert res["valid"] is True, f"{path.name}: {res['errors']}"
        assert not res["errors"], f"{path.name}: {res['errors']}"
        sp = data.get("sParams") or {}
        if sp.get("touchstonePath"):
            tpath = parts_dir / sp["touchstonePath"]
            ntw = rf.Network(str(tpath))
            if sp.get("portOrder"):
                assert ntw.nports == len(sp["portOrder"]), f"{path.name}: port count mismatch"
            if data.get("category") not in ("amp", "s_param"):
                max_sv = max(float(np.max(np.linalg.svd(ntw.s[i], compute_uv=False))) for i in range(len(ntw.f)))
                assert max_sv <= 1.001, f"{tpath.name}: non-passive max_sv={max_sv}"


def test_fmcw_5g_synth_e2e_python() -> None:
    diagram = _minimal_parse_annotated_radar(SYNTH_TIKZ)
    parts_lib = PartsLibrary(find_default_parts_dir(str(REPO_ROOT)))
    res = run_rf_simulation(diagram, parts_lib, diagram_dir=str(SYNTH_TIKZ.parent))
    assert res["ok"] is True, res.get("error") or res.get("validation")
    assert res["validation"]["valid"] is True

    # TX output around 5.80 GHz reaches ant_tx at ~+26..+31 dBm
    tx_probe = next(p for p in res["probes"].values() if "dc1 → ant_tx" in p["label"])
    tx_58 = max(
        (t for t in tx_probe["tones"] if abs(t["freqHz"] - 5.80e9) < 1e6),
        key=lambda t: t["powerDbm"],
        default=None,
    )
    assert tx_58 is not None, "Expected 5.80 GHz TX tone at ant_tx"
    assert 26.0 <= tx_58["powerDbm"] <= 31.5, f"Unexpected TX power: {tx_58['powerDbm']}"

    # RX mixer (u12) LO drive should be well-driven from DC1 coupled port (no LO_LOW)
    u12_metrics = res["stageMetrics"]["u12"]
    assert u12_metrics["loLow"] is False, f"u12 LO too low: {u12_metrics}"
    assert 5.0 <= u12_metrics["loPowerDbm"] <= 12.0, f"Unexpected u12 LO power: {u12_metrics['loPowerDbm']}"

    # Radar target link: R=500m, v=0, S=2.75e11 Hz/s (275 MHz in 1 ms) -> f_beat ~ 917.3 kHz
    assert len(res["wirelessLinks"]) == 1
    link = res["wirelessLinks"][0]
    assert link["mode"] == "radar_target"
    assert 900e3 < link["beatFreqHz"] < 950e3, f"Unexpected beatFreqHz: {link['beatFreqHz']}"

    # LTspice Touchstone RX_IF block is present with positive gain (~+33.3 dB)
    assert "rx_if" in res["stageBadges"], f"Missing rx_if badge: {res['stageBadges'].keys()}"
    assert "+33." in res["stageBadges"]["rx_if"]["metric"], f"Unexpected rx_if badge: {res['stageBadges']['rx_if']}"

    # 5.8 GHz LO leakage is strongly suppressed at the ADC input by the LTspice Touchstone
    adc_in_probe = next(p for p in res["probes"].values() if "rx_if → u15" in p["label"])
    leak_58 = [t for t in adc_in_probe["tones"] if abs(t["freqHz"] - 5.80e9) < 10e6]
    assert all(t["powerDbm"] < -60.0 for t in leak_58), f"5.8 GHz leakage not suppressed at u15 input: {leak_58}"

    # ADC (u15) sees baseband beat tone, is not clipped, and has SNR > 20 dB
    adc_probe = res["probes"].get("node:u15:digital")
    assert adc_probe is not None
    beat_tones = [t for t in adc_probe["tones"] if abs(t["freqHz"] - link["beatFreqHz"]) < 5e3]
    assert beat_tones, f"Expected ~{link['beatFreqHz']/1e3:.1f} kHz beat tone at u15, got: {[(t['freqHz'], t['powerDbm']) for t in adc_probe['tones'][:10]]}"
    u15_metrics = res["stageMetrics"]["u15"]
    assert u15_metrics["clipped"] is False, f"u15 clipped: {u15_metrics}"
    assert u15_metrics["effectiveSnrDb"] > 20.0, f"u15 SNR too low: {u15_metrics}"
