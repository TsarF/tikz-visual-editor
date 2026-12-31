"""Coupled RF frequency-domain behavioral + N-port S-parameter wave solver & sweep runner."""

from __future__ import annotations

import cmath
import copy
import math
from pathlib import Path
from typing import Any, Callable

import numpy as np

from ...parts_loader import PartsLibrary, load_custom_python_callable, resolve_relative_file
from .channel import compute_link_propagation
from .cascade import build_cascade, stage_badges as build_stage_badges
from .mixed_signal import (
    MAX_CAPTURE_SAMPLES,
    MIN_CAPTURE_SAMPLES,
    capture_samples,
    compute_adc_fft,
    process_adc,
    process_dac,
)
from .mixer import process_mixer_mixing
from .models import (
    BOLTZMANN_K,
    DEFAULT_TEMP_K,
    DEFAULT_Z0,
    RfBlock,
    RfEdge,
    RfNetlist,
    SourcePathTerm,
    Tone,
    combine_tones,
    dbm_to_wave_amp,
    safe_vswr,
    tone_bucket_hz,
    tone_key,
    watts_to_dbm,
)
from .nonlinear import process_amp_nonlinear
from .noise import MixerNoiseState, NoiseSolver
from .phase_noise import (
    eval_coherent_phase_noise_dbc_hz,
    eval_source_phase_noise_dbc_hz,
    integrate_phase_jitter,
    load_phase_noise_csv,
)
from .chirp import (
    apply_snapshot,
    check_chirp_limits,
    default_snapshot_s,
    merge_chirp_layers,
    resolve_chirps,
    tone_slope_hz_per_s,
)
from .sparam import build_global_network


def infer_rf_model(node: dict[str, Any]) -> str | None:
    sim = node.get("sim") or {}
    if sim.get("enabled") is False:
        return None
    if sim.get("rfModel"):
        return str(sim["rfModel"])
    if sim.get("domain") in ("control", "flowchart"):
        return None
    kind = str(node.get("kind", ""))
    mapping = {
        "rf_amp": "amp",
        "vga": "amp",
        "mixer": "mixer",
        "lo": "source",
        "vco": "source",
        "pll_vco": "source",
        "chirp": "source",
        "lpf": "filter",
        "bpf": "filter",
        "hpf": "filter",
        "fixed_attenuator": "attenuator",
        "attenuator": "attenuator",
        "coupler": "coupler",
        "splitter": "splitter",
        "circulator": "circulator",
        "rf_switch": "rf_switch",
        "phase_shifter": "phase_shifter",
        "freq_mult": "freq_mult",
        "antenna": "antenna",
        "adc": "adc",
        "dac": "dac",
    }
    if kind in mapping:
        return mapping[kind]
    if sim.get("domain") in ("rf", "bridge"):
        return "amp"
    return None


def get_port_spec(model: str) -> dict[str, Any]:
    specs = {
        "source": {"multi": False, "allowed": ["out"], "required": ["out"]},
        "antenna": {"multi": False, "allowed": ["rf"], "required": ["rf"]},
        "mixer": {"multi": True, "allowed": ["rf", "lo", "if"], "required": ["rf", "lo", "if"]},
        "coupler": {"multi": True, "allowed": ["in", "thru", "cpl", "iso"], "required": ["in", "thru", "cpl"]},
        "splitter": {"multi": True, "allowed": ["in", "out1", "out2"], "required": ["in"]},
        "circulator": {"multi": True, "allowed": ["p1", "p2", "p3"], "required": ["p1", "p2"]},
        "rf_switch": {"multi": True, "allowed": ["com", "t1", "t2"], "required": ["com"]},
        "adc": {"multi": True, "allowed": ["in", "out"], "required": ["in"]},
        "dac": {"multi": True, "allowed": ["in", "out"], "required": ["out"]},
        "s_param": {"multi": True, "allowed": ["in", "out", "p1", "p2", "p3", "p4"], "required": []},
        "custom_py": {"multi": True, "allowed": ["in", "out", "p1", "p2", "p3", "p4"], "required": []},
    }
    return specs.get(model, {"multi": True, "allowed": ["in", "out"], "required": ["in", "out"]})


def _endpoint_key(ref: dict[str, Any]) -> str:
    return str(ref.get("portId") or ref.get("anchor") or "center")


def _is_number(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _validate_node_chirp(node: dict[str, Any], nodes_by_id: dict[str, Any]) -> list[dict[str, Any]]:
    """Check the chirp fields stored on the node itself (part values are merged in later)."""
    nid = node["id"]
    chirp = ((node.get("sim") or {}).get("params") or {}).get("chirp")
    if not isinstance(chirp, dict):
        return []
    out: list[dict[str, Any]] = []
    for key in ("startHz", "stopHz", "rampS"):
        v = chirp.get(key)
        if v is not None and not (_is_number(v) and v > 0):
            out.append({"severity": "error", "code": "INVALID_CHIRP", "nodeId": nid, "message": f'Source "{nid}" chirp {key} must be greater than 0.'})
    idle = chirp.get("idleS")
    if idle is not None and not (_is_number(idle) and idle >= 0):
        out.append({"severity": "error", "code": "INVALID_CHIRP", "nodeId": nid, "message": f'Source "{nid}" chirp idleS must be 0 or more.'})
    sync = chirp.get("syncTo")
    if sync and (sync == nid or sync not in nodes_by_id):
        out.append({"severity": "error", "code": "INVALID_CHIRP", "nodeId": nid, "message": f'Source "{nid}" chirp syncTo "{sync}" must name another source.'})
    return out


def validate_rf_diagram(diagram: dict[str, Any]) -> dict[str, Any]:
    """Strictly validate explicit manual port roles without guessing."""
    diagnostics: list[dict[str, Any]] = []
    nodes = diagram.get("nodes") or []
    edges = diagram.get("edges") or []
    nodes_by_id = {n["id"]: n for n in nodes}
    source_count = 0

    for node in nodes:
        nid = node["id"]
        kind = node.get("kind", "")
        if kind in ("group_fit", "text", "tap"):
            continue
        model = infer_rf_model(node)
        if not model:
            continue
        if model == "source":
            source_count += 1

        spec = get_port_spec(model)
        sim = node.get("sim") or {}
        port_roles: dict[str, str] = sim.get("portRoles") or {}
        connected: dict[str, list[str]] = {}
        for e in edges:
            if e["source"]["nodeId"] == nid:
                ep = _endpoint_key(e["source"])
                connected.setdefault(ep, []).append(e["target"]["nodeId"])
            if e["target"]["nodeId"] == nid:
                ep = _endpoint_key(e["target"])
                connected.setdefault(ep, []).append(e["source"]["nodeId"])

        role_to_eps: dict[str, list[str]] = {}
        for ep, role in port_roles.items():
            if role not in spec["allowed"]:
                diagnostics.append(
                    {
                        "severity": "error",
                        "code": "INVALID_PORT_ROLE",
                        "nodeId": nid,
                        "endpointKey": ep,
                        "message": f'Node "{nid}" ({model}) endpoint "{ep}" has invalid role "{role}".',
                        "suggestion": f"Allowed roles: {', '.join(spec['allowed'])}.",
                    }
                )
            else:
                role_to_eps.setdefault(role, []).append(ep)

        for role, eps in role_to_eps.items():
            if len(eps) > 1:
                diagnostics.append(
                    {
                        "severity": "error",
                        "code": "DUPLICATE_PORT_ROLE",
                        "nodeId": nid,
                        "endpointKey": ",".join(eps),
                        "message": f'Node "{nid}" ({model}) assigns role "{role}" to multiple endpoints: {", ".join(eps)}.',
                    }
                )

        if spec["multi"]:
            for ep, neighbors in sorted(connected.items()):
                if ep not in port_roles:
                    diagnostics.append(
                        {
                            "severity": "error",
                            "code": "UNASSIGNED_PORT_ROLE",
                            "nodeId": nid,
                            "endpointKey": ep,
                            "message": f'Node "{nid}" ({model}) endpoint "{ep}" (to {", ".join(neighbors)}) has no explicit port role.',
                            "suggestion": f"Assign one of {spec['allowed']}.",
                        }
                    )
            for req in spec["required"]:
                if req not in role_to_eps:
                    diagnostics.append(
                        {
                            "severity": "error",
                            "code": "MISSING_REQUIRED_ROLE",
                            "nodeId": nid,
                            "message": f'Node "{nid}" ({model}) is missing required port role "{req}".',
                        }
                    )

        if model == "custom_py":
            cp = sim.get("customPy") or {}
            if not cp.get("file") or not cp.get("callable"):
                diagnostics.append(
                    {
                        "severity": "error",
                        "code": "MISSING_CUSTOM_PY",
                        "nodeId": nid,
                        "message": f'Custom Python node "{nid}" requires customPy.file and customPy.callable.',
                    }
                )

        if model == "source":
            diagnostics.extend(_validate_node_chirp(node, nodes_by_id))

    if source_count == 0:
        diagnostics.append(
            {
                "severity": "error",
                "code": "NO_RF_SOURCE",
                "message": "RF diagram has no active signal source.",
            }
        )

    rf_cfg = (diagram.get("diagramSim") or {}).get("rf") or {}
    seen_link_ids: set[str] = set()
    for link in rf_cfg.get("wirelessLinks") or []:
        lid = str(link.get("id"))
        if lid in seen_link_ids:
            diagnostics.append(
                {
                    "severity": "warning",
                    "code": "DUPLICATE_LINK_ID",
                    "message": f"More than one wireless link is called '{lid}'; their tones cannot be told apart by name.",
                }
            )
        seen_link_ids.add(lid)
        if link.get("chirpSlopeHzPerS") is not None:
            diagnostics.append(
                {
                    "severity": "warning",
                    "code": "LINK_SLOPE_IGNORED",
                    "message": f"Wireless link '{lid}': chirpSlopeHzPerS is ignored; the slope now comes from the chirping source.",
                    "suggestion": "Set the chirp on the source node and remove this field.",
                }
            )
        rcs = link.get("rcsM2")
        if link.get("mode") == "radar_target" and rcs is not None and not (_is_number(rcs) and rcs > 0):
            diagnostics.append(
                {
                    "severity": "error",
                    "code": "INVALID_WIRELESS_LINK",
                    "message": f"Radar link '{lid}' requires rcsM2 > 0.",
                }
            )
        if link.get("mode") == "isolation":
            iso = link.get("isolationDb")
            if not (_is_number(iso) and iso >= 0):
                diagnostics.append(
                    {
                        "severity": "error",
                        "code": "INVALID_WIRELESS_LINK",
                        "message": f"Antenna isolation '{lid}' requires isolationDb of 0 or more.",
                    }
                )
            if link.get("txNodeId") == link.get("rxNodeId"):
                diagnostics.append(
                    {
                        "severity": "error",
                        "code": "INVALID_WIRELESS_LINK",
                        "message": f"Antenna isolation '{lid}' needs two different antennas.",
                    }
                )
        if link.get("txNodeId") not in nodes_by_id:
            diagnostics.append(
                {
                    "severity": "error",
                    "code": "INVALID_WIRELESS_LINK",
                    "message": f"Wireless link '{link.get('id')}' missing txNodeId '{link.get('txNodeId')}'.",
                }
            )
        if link.get("rxNodeId") not in nodes_by_id:
            diagnostics.append(
                {
                    "severity": "error",
                    "code": "INVALID_WIRELESS_LINK",
                    "message": f"Wireless link '{link.get('id')}' missing rxNodeId '{link.get('rxNodeId')}'.",
                }
            )

    return {
        "valid": not any(d["severity"] == "error" for d in diagnostics),
        "domain": "rf",
        "diagnostics": diagnostics,
    }


def _default_params_for_model(model: str, kind: str) -> dict[str, Any]:
    if model == "source":
        return {"freqHz": 1.0e9, "powerDbm": 0.0, "outputReturnLossDb": 14.0}
    if model == "amp":
        return {"gainDb": 15.0, "nfDb": 3.0, "p1dbOutDbm": 18.0, "oip3Dbm": 30.0, "s11Db": -14.0, "s22Db": -14.0, "s12Db": -30.0}
    if model == "mixer":
        return {"conversionLossDb": 6.5, "loDriveNominalDbm": 7.0, "p1dbInDbm": 1.0, "iip3Dbm": 14.0, "loToRfIsolationDb": 34.0, "loToIfIsolationDb": 28.0, "rfToIfIsolationDb": 25.0}
    if model == "filter":
        ft = "highpass" if kind == "hpf" else "bandpass" if kind == "bpf" else "lowpass"
        base: dict[str, Any] = {"filterType": ft, "topology": "butterworth", "order": 5, "insertionLossDb": 0.6, "returnLossDb": 16.0}
        if ft == "bandpass":
            base.update({"fLowHz": 5.5e9, "fHighHz": 6.0e9})
        else:
            base["cutoffHz"] = 2.0e9
        return base
    if model == "attenuator":
        return {"attenuationDb": 3.0, "returnLossDb": 22.0}
    if model == "coupler":
        return {"couplingDb": 10.0, "insertionLossDb": 0.6, "directivityDb": 20.0, "returnLossDb": 18.0}
    if model == "splitter":
        return {"insertionLossDb": 3.5, "isolationDb": 20.0, "returnLossDb": 18.0}
    if model == "circulator":
        return {"insertionLossDb": 0.5, "isolationDb": 22.0, "returnLossDb": 20.0}
    if model == "rf_switch":
        return {"activeThrow": "t1", "insertionLossDb": 0.8, "isolationDb": 35.0, "returnLossDb": 18.0}
    if model == "antenna":
        return {"gainDbi": 0.0, "returnLossDb": 15.0}
    if model == "adc":
        return {"sampleRateHz": 40e6, "bits": 12, "enob": 10.8, "sfdrDb": 76.0, "fullScaleDbm": 10.0, "apertureJitterS": 150e-15}
    if model == "dac":
        return {"sampleRateHz": 100e6, "images": 2}
    return {}


def build_netlist(
    diagram: dict[str, Any],
    parts_lib: PartsLibrary,
    sweep_override: dict[str, Any] | None = None,
) -> RfNetlist:
    rf_cfg = (diagram.get("diagramSim") or {}).get("rf") or {}
    blocks: dict[str, RfBlock] = {}
    taps: set[str] = set()
    warnings: list[dict[str, Any]] = []
    raw_chirps: dict[str, dict[str, Any]] = {}
    freq_ranges: dict[str, Any] = {}

    for node in diagram.get("nodes") or []:
        nid = node["id"]
        kind = str(node.get("kind", ""))
        if kind == "tap":
            taps.add(nid)
            continue
        if kind in ("group_fit", "text"):
            continue
        model = infer_rf_model(node)
        if not model:
            continue

        sim = node.get("sim") or {}
        part_id = sim.get("partId")
        part_data = parts_lib.get_part(part_id) if part_id else None
        if part_id and part_data is None:
            warnings.append({"severity": "warning", "code": "PART_NOT_FOUND", "nodeId": nid, "message": f"Part '{part_id}' not found; using defaults/overrides."})

        merged_params = _default_params_for_model(model, kind)
        param_layers: list[dict[str, Any]] = []
        if part_data and isinstance((part_data.get("model") or {}).get("params"), dict):
            param_layers.append(part_data["model"]["params"])
        if isinstance(sim.get("params"), dict):
            param_layers.append(sim["params"])
        for layer in param_layers:
            merged_params.update(copy.deepcopy(layer))
        if model == "source":
            chirp_cfg = merge_chirp_layers([{"freqHz": merged_params.get("freqHz")}, *param_layers])
            if chirp_cfg:
                raw_chirps[nid] = chirp_cfg
                freq_ranges[nid] = (part_data or {}).get("frequencyRangeHz")

        spec = get_port_spec(model)
        ep_to_role: dict[str, str] = dict(sim.get("portRoles") or {})
        role_to_ep = {r: ep for ep, r in ep_to_role.items()}

        # Canonical port ordering for S-matrix
        if not spec["multi"]:
            ports = list(spec["allowed"])
        elif model == "mixer":
            ports = ["rf", "lo", "if"]
        elif model == "coupler":
            ports = ["in", "thru", "cpl", "iso"]
        elif model == "splitter":
            ports = ["in", "out1", "out2"]
        elif model == "circulator":
            ports = ["p1", "p2", "p3"]
        elif model == "rf_switch":
            ports = ["com", "t1", "t2"]
        elif model in ("s_param", "custom_py"):
            ordered = sorted(set(ep_to_role.values()))
            ports = ordered if ordered else ["in", "out"]
        else:
            ports = ["in", "out"]

        touchstone = sim.get("touchstonePath") or ((part_data or {}).get("sParams") or {}).get("touchstonePath")
        if sim.get("useTouchstone") is False:  # simulate from params instead of the measured file
            touchstone = None

        blocks[nid] = RfBlock(
            node_id=nid,
            kind=kind,
            rf_model=model,
            label=str(node.get("label") or node.get("caption") or nid),
            part_id=part_id,
            ports=ports,
            role_to_endpoint=role_to_ep,
            endpoint_to_role=ep_to_role,
            port_terminations=dict(sim.get("portTerminations") or {}),
            params=merged_params,
            touchstone_path=touchstone,
            phase_noise_csv_path=sim.get("phaseNoiseCsvPath"),
            custom_py=sim.get("customPy"),
        )

    edges: list[RfEdge] = []
    for e in diagram.get("edges") or []:
        src_n = e["source"]["nodeId"]
        tgt_n = e["target"]["nodeId"]
        if (src_n not in blocks and src_n not in taps) or (tgt_n not in blocks and tgt_n not in taps):
            continue
        esim = e.get("sim") or {}
        delay_s = float(esim.get("delayS", 0.0))
        if delay_s == 0.0 and esim.get("lengthM"):
            vf = max(0.05, float(esim.get("velocityFactor", 0.66)))
            delay_s = float(esim["lengthM"]) / (299_792_458.0 * vf)
        edges.append(
            RfEdge(
                edge_id=e["id"],
                src_node=src_n,
                src_endpoint=_endpoint_key(e["source"]),
                tgt_node=tgt_n,
                tgt_endpoint=_endpoint_key(e["target"]),
                loss_db=float(esim.get("lossDb", 0.0)),
                delay_s=delay_s,
                z0_ohm=float(esim.get("z0Ohm", rf_cfg.get("z0Ohm", DEFAULT_Z0))),
                touchstone_path=esim.get("touchstonePath"),
                probed=bool(esim.get("probed", False)),
            )
        )

    sweep_cfg = copy.deepcopy(sweep_override if sweep_override else (rf_cfg.get("sweep") or {"mode": "single"}))

    chirps = resolve_chirps(raw_chirps, warnings)
    nominal_hz: dict[str, float] = {}
    for nid, spec in chirps.items():
        nominal_hz[nid] = float(blocks[nid].params.get("freqHz") or 0.0)
        check_chirp_limits(nid, spec, blocks[nid].params, freq_ranges.get(nid), warnings)
    snapshot = rf_cfg.get("snapshotS")
    if not _is_number(snapshot):
        connected = {n for e in edges for n in (e.src_node, e.tgt_node)}
        snapshot = default_snapshot_s(chirps, nominal_hz, connected)

    netlist = RfNetlist(
        blocks=blocks,
        edges=edges,
        taps=taps,
        z0_ohm=float(rf_cfg.get("z0Ohm", DEFAULT_Z0)),
        temperature_k=float(rf_cfg.get("temperatureK", DEFAULT_TEMP_K)),
        bandwidth_hz=float(rf_cfg.get("bandwidthHz", 1e6)),
        max_harmonic_order=int(rf_cfg.get("maxHarmonicOrder", 3)),
        max_im_order=int(rf_cfg.get("maxImOrder", 3)),
        max_mixer_m=int(rf_cfg.get("maxMixerOrderM", 3)),
        max_mixer_n=int(rf_cfg.get("maxMixerOrderN", 3)),
        spur_floor_dbm=float(rf_cfg.get("spurFloorDbm", -140.0)),
        f_min_hz=float(rf_cfg.get("fMinHz", 0.0)),
        f_max_hz=float(rf_cfg.get("fMaxHz", 20e9)),
        phase_noise_offsets_hz=list(rf_cfg.get("phaseNoiseOffsetsHz") or [100.0, 1e3, 10e3, 100e3, 1e6, 10e6]),
        wireless_links=list(rf_cfg.get("wirelessLinks") or []),
        sweep=sweep_cfg,
        warnings=warnings,
        chirps=chirps,
    )
    apply_snapshot(netlist, float(snapshot))
    return netlist


def _warn_adc_capture(netlist: RfNetlist, nid: str, params: dict[str, Any], in_tones: list[Tone]) -> None:
    """Flag captures that were adjusted, or that outlast the chirp they are meant to sample."""
    n = capture_samples(params)
    requested = params.get("fftSize")
    if requested is not None and requested != n:
        netlist.warnings.append(
            {"severity": "warning", "code": "ADC_CAPTURE_ADJUSTED", "nodeId": nid, "message": f"ADC '{nid}': {requested} samples requested, {n} used (allowed: {MIN_CAPTURE_SAMPLES} to {MAX_CAPTURE_SAMPLES})."}
        )
    source_ids = {term.source_id for t in in_tones for term in t.lineage}
    ramps = [spec.ramp_s for sid, spec in netlist.chirps.items() if sid in source_ids and spec.bandwidth_hz > 0]
    fs_hz = max(1.0, float(params.get("sampleRateHz", 40e6)))
    if ramps and n / fs_hz > min(ramps) * (1.0 + 1e-6):
        netlist.warnings.append(
            {
                "severity": "warning",
                "code": "ADC_CAPTURE_EXCEEDS_RAMP",
                "nodeId": nid,
                "message": f"ADC '{nid}': the {n / fs_hz * 1e6:.6g} us capture outlasts the {min(ramps) * 1e6:.6g} us chirp ramp. The FFT assumes the ramp keeps going, so targets look sharper than one ramp can resolve. Use {int(min(ramps) * fs_hz * (1 + 1e-9))} samples or fewer.",
            }
        )


def _solve_operating_point(
    netlist: RfNetlist,
    diagram_dir: str | None = None,
    parts_dir: Path | None = None,
    detail: bool = True,
) -> dict[str, Any]:
    """
    Core iterative spectral + full N-port S-parameter wave solver with Bosma noise waves,
    nonlinear amps, MxN mixers, ADC/DAC, custom Python blocks, wireless/radar links,
    and coherent source-ID phase-noise tracking. detail=False skips noise and the ADC FFT, which
    sweeps do not use.
    """
    floor = netlist.spur_floor_dbm
    bw_hz = max(1.0, netlist.bandwidth_hz)
    kT_dbm_hz = 10.0 * math.log10(BOLTZMANN_K * netlist.temperature_k * 1000.0)

    # Pre-cache global network matrices per frequency bucket
    net_cache: dict[int, Any] = {}

    def get_net(freq_hz: float):
        key = tone_bucket_hz(max(freq_hz, 1.0), tol_hz=10.0)
        cached = net_cache.get(key)
        if cached is None:
            cached = build_global_network(netlist, max(freq_hz, 1.0), diagram_dir, parts_dir, include_noise=detail)
            net_cache[key] = cached
        return cached

    delay_net_cache: dict[float, Any] = {}

    def path_delays(net: Any, injected: list[int], t_a: np.ndarray, t_b: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Group delay (s) from each injecting port to every port, from the phase slope of its transfer."""
        df = min(1.0e3, 1.0e-3 * net.freq_hz)
        shifted = delay_net_cache.get(net.freq_hz)
        if shifted is None:
            shifted = build_global_network(netlist, net.freq_hz + df, diagram_dir, parts_dir, include_noise=False)
            delay_net_cache[net.freq_hz] = shifted
        b2 = shifted.m_inv[:, injected]
        a2 = shifted.gamma @ b2

        def delay(t1: np.ndarray, t2: np.ndarray) -> np.ndarray:
            return np.clip(-np.angle(t2 * t1.conj()) / (2.0 * math.pi * df), 0.0, None)

        return delay(t_a, a2), delay(t_b, b2)

    # Phase noise evaluators per source
    source_pn_fns: dict[str, Any] = {}
    for nid, blk in netlist.blocks.items():
        if blk.rf_model == "source":
            csv_pts = None
            if blk.phase_noise_csv_path:
                try:
                    cp = resolve_relative_file(blk.phase_noise_csv_path, diagram_dir=diagram_dir, parts_dir=parts_dir)
                    if cp.exists():
                        csv_pts = load_phase_noise_csv(cp)
                except Exception:
                    csv_pts = None
            params_cap = blk.params
            csv_cap = csv_pts
            source_pn_fns[nid] = lambda off, p=params_cap, c=csv_cap: eval_source_phase_noise_dbc_hz(p, off, c)

    # Seed primary source injections (and optional extra tones for 2-tone IMD testing)
    injections: dict[tuple[str, str], list[Tone]] = {}
    for nid, blk in netlist.blocks.items():
        if blk.rf_model == "source":
            f0 = max(1.0, float(blk.params.get("freqHz", 1.0e9)))
            p_dbm = float(blk.params.get("powerDbm", 0.0))
            seed_tones = [
                Tone(
                    freq_hz=f0,
                    wave=dbm_to_wave_amp(p_dbm),
                    category="lo" if "lo" in nid.lower() else "fundamental",
                    provenance=f"{nid} @ {f0/1e6:.3f}MHz",
                    lineage=(SourcePathTerm(nid, 1.0, 0.0),),
                )
            ]
            # Support optional multi-tone list (e.g. 2-tone IMD or blocker injection)
            for extra in blk.params.get("extraTones") or []:
                ef = max(1.0, float(extra["freqHz"]))
                ep = float(extra["powerDbm"])
                ecat = str(extra.get("category", "fundamental"))
                eprov = str(extra.get("provenance", f"{nid} extra"))
                seed_tones.append(
                    Tone(
                        freq_hz=ef,
                        wave=dbm_to_wave_amp(ep),
                        category=ecat,
                        provenance=eprov,
                        lineage=(SourcePathTerm(nid, 1.0, 0.0),),
                    )
                )
            injections[(nid, "out")] = seed_tones

    # Iterative spectral propagation across coupled nonlinear blocks & wireless links
    port_incident: dict[tuple[str, str], list[Tone]] = {}
    port_outgoing: dict[tuple[str, str], list[Tone]] = {}
    stage_metrics: dict[str, dict[str, Any]] = {}
    link_summaries: list[dict[str, Any]] = []
    link_tones: dict[tuple[str, str], list[Tone]] = {}
    # A tone advances through one frequency-converting or nonlinear stage per pass
    staged = sum(b.rf_model in ("amp", "mixer", "freq_mult", "dac", "custom_py") for b in netlist.blocks.values())
    max_iters = max(10, staged + len(netlist.wireless_links) + 5)

    def _propagate_waves(
        nl_inj: dict[tuple[str, str], list[Tone]],
    ) -> tuple[dict[tuple[str, str], list[Tone]], dict[tuple[str, str], list[Tone]]]:
        combined_inj: dict[tuple[str, str], list[Tone]] = {}
        for k, v in injections.items():
            combined_inj.setdefault(k, []).extend(v)
        for k, v in nl_inj.items():
            combined_inj.setdefault(k, []).extend(v)

        # Group injections by frequency + lineage and run EXACT N-port wave solver for each group
        freq_buckets: dict[Any, tuple[float, dict[tuple[str, str], Tone]]] = {}
        for port_key, tone_list in combined_inj.items():
            for t in tone_list:
                bk = tone_key(t, tol_hz=10.0)
                if bk not in freq_buckets:
                    freq_buckets[bk] = (t.freq_hz, {})
                _f_rep, map_p = freq_buckets[bk]
                if port_key not in map_p:
                    map_p[port_key] = Tone(t.freq_hz, t.wave, t.category, t.provenance, t.lineage)
                else:
                    ex = map_p[port_key]
                    if t.power_w > ex.power_w:
                        ex.category = t.category
                        ex.provenance = t.provenance
                        ex.lineage = t.lineage
                    ex.wave += t.wave

        new_incident: dict[tuple[str, str], list[Tone]] = {}
        new_outgoing: dict[tuple[str, str], list[Tone]] = {}

        for _bk, (f_hz, port_tone_map) in freq_buckets.items():
            net = get_net(f_hz)
            injectors = [(net.port_index[pk], t) for pk, t in port_tone_map.items() if pk in net.port_index]
            if not injectors:
                continue
            injected = [i for i, _t in injectors]
            waves = np.array([t.wave for _i, t in injectors])
            t_b = net.m_inv[:, injected]
            t_a = net.gamma @ t_b
            tau_a, tau_b = path_delays(net, injected, t_a, t_b)
            for transfer, tau, result in ((t_a, tau_a, new_incident), (t_b, tau_b, new_outgoing)):
                parts = transfer * waves
                total = parts.sum(axis=1)
                # Each port takes name, lineage and path delay from whichever injector dominates there
                dominant = np.argmax(np.abs(parts), axis=1)
                for idx, pk in enumerate(net.port_list):
                    if watts_to_dbm(abs(total[idx]) ** 2) < floor:
                        continue
                    k = int(dominant[idx])
                    src = injectors[k][1]
                    result.setdefault(pk, []).append(
                        Tone(f_hz, complex(total[idx]), src.category, src.provenance, src.with_shift(float(tau[idx, k])))
                    )

        return (
            {k: combine_tones(v, floor_dbm=floor, tol_hz=10.0) for k, v in new_incident.items()},
            {k: combine_tones(v, floor_dbm=floor, tol_hz=10.0) for k, v in new_outgoing.items()},
        )

    def _nl_max_delta_db(
        prev_map: dict[tuple[str, str], list[Tone]],
        next_map: dict[tuple[str, str], list[Tone]],
    ) -> float:
        max_delta = 0.0
        for pk in prev_map.keys() | next_map.keys():
            prev_by_bk = {tone_key(t, 10.0): t.power_dbm for t in prev_map.get(pk, [])}
            next_by_bk = {tone_key(t, 10.0): t.power_dbm for t in next_map.get(pk, [])}
            for bk in prev_by_bk.keys() | next_by_bk.keys():
                p_prev, p_next = prev_by_bk.get(bk), next_by_bk.get(bk)
                if p_prev is not None and p_next is not None:
                    max_delta = max(max_delta, abs(p_next - p_prev))
                elif max(p_prev or -math.inf, p_next or -math.inf) > floor + 3.0:
                    return float("inf")  # a tone came or went (ones hovering at the floor do not count)
        return max_delta

    def small_signal(nid: str, freq_hz: float) -> complex:
        """The S21 the wave solver already applies between this block's in and out ports."""
        net = get_net(freq_hz)
        return complex(net.s_blk[net.port_index[(nid, "out")], net.port_index[(nid, "in")]])

    # Track per-block nonlinear residual injections separately from linear S-matrix pass-through
    nonlinear_injections: dict[tuple[str, str], list[Tone]] = {}
    converged = False

    for _iter in range(max_iters):
        port_incident, port_outgoing = _propagate_waves(nonlinear_injections)

        # Recompute nonlinear / frequency-converting / wireless / ADC injections
        next_nl: dict[tuple[str, str], list[Tone]] = {}

        for nid, blk in netlist.blocks.items():
            rm = blk.rf_model
            if rm == "amp":
                in_tones = port_incident.get((nid, "in"), [])
                if not in_tones:
                    continue
                amp_params = blk.params
                if blk.touchstone_path:  # measured gain, not the nominal one, drives compression
                    f_dom = max(in_tones, key=lambda t: t.power_w).freq_hz
                    amp_params = {**amp_params, "gainDb": 20.0 * math.log10(max(abs(small_signal(nid, f_dom)), 1e-15))}
                out_tones, m = process_amp_nonlinear(
                    in_tones,
                    amp_params,
                    max_harmonic_order=netlist.max_harmonic_order,
                    max_im_order=netlist.max_im_order,
                    floor_dbm=floor,
                    node_id=nid,
                )
                stage_metrics[nid] = m
                # The wave solver already passes S21 * input. Inject only what differs from that:
                # the change in gain and phase from compression, plus any distortion products.
                delta_tones: list[Tone] = []
                in_by_bk = {tone_key(t, 10.0): t for t in in_tones}
                delay_s = float(amp_params.get("delayS", 0.0))
                comp = cmath.rect(10.0 ** (-m["compressionDb"] / 20.0), math.radians(m["amPmDeg"]))
                g0_mag = 10.0 ** (m["gainSmallSignalDb"] / 20.0)
                for ot in out_tones:
                    it = in_by_bk.get(tone_key(ot, 10.0))
                    if it is None:
                        delta_tones.append(ot)
                        continue
                    modelled = it.wave * g0_mag * comp * cmath.exp(-2j * math.pi * it.freq_hz * delay_s)
                    diff = (ot.wave - modelled) + (comp - 1.0) * small_signal(nid, it.freq_hz) * it.wave
                    if abs(diff) > 1e-12:
                        delta_tones.append(Tone(ot.freq_hz, diff, ot.category, ot.provenance, ot.lineage))
                if delta_tones:
                    next_nl[(nid, "out")] = delta_tones

            elif rm == "mixer":
                rf_in = port_incident.get((nid, "rf"), [])
                lo_in = port_incident.get((nid, "lo"), [])
                if not rf_in and not lo_in:
                    continue
                if_tones, _rf_leak, m = process_mixer_mixing(
                    rf_in,
                    lo_in,
                    blk.params,
                    max_m=netlist.max_mixer_m,
                    max_n=netlist.max_mixer_n,
                    floor_dbm=floor,
                    node_id=nid,
                    max_im=netlist.max_im_order,
                )
                stage_metrics[nid] = m
                # Exclude linear LO->IF, LO->RF, and RF->IF leakages already propagated by the 3x3 mixer S-matrix
                nl_if_tones = [
                    t
                    for t in if_tones
                    if t.category != "lo_leak" and "RF→IF leak (1×0)" not in t.provenance
                ]
                if nl_if_tones:
                    next_nl[(nid, "if")] = nl_if_tones

            elif rm == "freq_mult":
                in_tones = port_incident.get((nid, "in"), [])
                mult = max(2, int(blk.params.get("multiplier", 2)))
                cl_db = float(blk.params.get("conversionLossDb", 6.0))
                out_t: list[Tone] = []
                for t in in_tones:
                    p_out = t.power_dbm - cl_db
                    if p_out >= floor:
                        lin = tuple(SourcePathTerm(s.source_id, s.mult * mult, s.delay_s) for s in t.lineage)
                        wave = cmath.rect(dbm_to_wave_amp(p_out), mult * cmath.phase(t.wave))
                        out_t.append(Tone(t.freq_hz * mult, wave, "harmonic", f"{nid} ×{mult}", lin))
                if out_t:
                    next_nl[(nid, "out")] = out_t
                    stage_metrics[nid] = {"multiplier": mult, "conversionLossDb": cl_db}

            elif rm == "adc":
                in_tones = port_incident.get((nid, "in"), [])
                adc_tones, m = process_adc(in_tones, blk.params, floor_dbm=floor, node_id=nid)
                stage_metrics[nid] = m
                if adc_tones:
                    next_nl[(nid, "adc_digital")] = adc_tones

            elif rm == "dac":
                in_tones = port_incident.get((nid, "in"), [])
                dac_tones, m = process_dac(in_tones, blk.params, floor_dbm=floor, node_id=nid)
                stage_metrics[nid] = m
                if dac_tones:
                    next_nl[(nid, "out")] = dac_tones

            elif rm == "custom_py" and blk.custom_py:
                in_tones = port_incident.get((nid, "in"), [])
                try:
                    fn = load_custom_python_callable(
                        blk.custom_py["file"],
                        blk.custom_py["callable"],
                        diagram_dir=diagram_dir,
                        parts_dir=parts_dir,
                    )
                    res = fn(
                        mode="process_tones",
                        tones=[{"freqHz": t.freq_hz, "waveReal": t.wave.real, "waveImag": t.wave.imag, "powerDbm": t.power_dbm, "provenance": t.provenance, "slopeHzPerS": tone_slope_hz_per_s(t, netlist.source_slopes)} for t in in_tones],
                        params={**blk.params, **(blk.custom_py.get("params") or {})},
                    )
                    if isinstance(res, dict) and isinstance(res.get("tones"), list):
                        # A tone returned at an input frequency keeps that input's oscillator lineage
                        # (and with it its chirp slope); custom blocks do not have to handle lineage.
                        in_lineage = {tone_bucket_hz(t.freq_hz, 10.0): t.lineage for t in sorted(in_tones, key=lambda t: t.power_w)}
                        out_t = [
                            Tone(
                                freq_hz=float(rt["freqHz"]),
                                wave=complex(float(rt.get("waveReal", dbm_to_wave_amp(float(rt.get("powerDbm", -100))))), float(rt.get("waveImag", 0.0))),
                                category=str(rt.get("category", "fundamental")),
                                provenance=str(rt.get("provenance", f"{nid} custom")),
                                lineage=in_lineage.get(tone_bucket_hz(float(rt["freqHz"]), 10.0), ()),
                            )
                            for rt in res["tones"]
                        ]
                        # process_tones gives the complete output, but the wave solver already passes
                        # S21 * input: take that off so it is not counted twice.
                        out_t += [
                            Tone(t.freq_hz, -small_signal(nid, t.freq_hz) * t.wave, t.category, t.provenance, t.lineage)
                            for t in in_tones
                        ]
                        next_nl[(nid, "out")] = combine_tones(out_t, floor_dbm=floor, tol_hz=10.0)
                        if isinstance(res.get("metrics"), dict):
                            stage_metrics[nid] = res["metrics"]
                except Exception as exc:
                    netlist.warnings.append({"severity": "warning", "code": "CUSTOM_PY_ERROR", "nodeId": nid, "message": str(exc)})

        # Propagate wireless & radar links from TX antenna incident tones -> RX antenna injections
        link_summaries = []
        link_tones = {}
        for link in netlist.wireless_links:
            tx_id = link.get("txNodeId")
            rx_id = link.get("rxNodeId")
            if tx_id not in netlist.blocks or rx_id not in netlist.blocks:
                continue
            tx_blk = netlist.blocks[tx_id]
            rx_blk = netlist.blocks[rx_id]
            tx_tones = port_incident.get((tx_id, "rf"), [])
            rx_tones, lsum = compute_link_propagation(
                link,
                tx_tones,
                tx_gain_dbi=float(tx_blk.params.get("gainDbi", 0.0)),
                rx_gain_dbi=float(rx_blk.params.get("gainDbi", 0.0)),
                floor_dbm=floor,
                source_slopes=netlist.source_slopes,
            )
            link_summaries.append(lsum)
            if rx_tones:
                next_nl.setdefault((rx_id, "rf"), []).extend(rx_tones)
                if link.get("mode") != "isolation":  # the budget follows the wanted signal, not the leak
                    link_tones.setdefault((rx_id, "rf"), []).extend(rx_tones)

        # Check full-port convergence across all tones
        max_delta = _nl_max_delta_db(nonlinear_injections, next_nl)
        nonlinear_injections = next_nl
        if _iter >= 2 and max_delta < 0.02:
            converged = True
            break

    # Always propagate final nonlinear injections through the N-port wave solver
    # (so tones created on the last iteration, e.g. RX homodyne IF beat, reach downstream probes & ADC)
    if not converged:
        netlist.warnings.append(
            {"severity": "warning", "code": "NOT_CONVERGED", "message": f"The tone levels had not settled after {max_iters} passes; treat this result as approximate."}
        )
        port_incident, port_outgoing = _propagate_waves(nonlinear_injections)
        for nid, blk in netlist.blocks.items():
            if blk.rf_model == "adc":
                in_tones = port_incident.get((nid, "in"), [])
                adc_tones, m = process_adc(in_tones, blk.params, floor_dbm=floor, node_id=nid)
                stage_metrics[nid] = m
                if adc_tones:
                    nonlinear_injections[(nid, "adc_digital")] = adc_tones
                else:
                    nonlinear_injections.pop((nid, "adc_digital"), None)

    # Re-attach ADC digital outputs as pseudo-port spectra
    for nid, blk in netlist.blocks.items():
        if blk.rf_model == "adc" and (nid, "adc_digital") in nonlinear_injections:
            port_outgoing[(nid, "digital")] = combine_tones(nonlinear_injections[(nid, "adc_digital")], floor_dbm=floor)

    # Noise at each probe: Bosma waves plus frequency conversion and LO noise in the mixers
    mixer_states: dict[str, MixerNoiseState] = {}
    for nid, blk in netlist.blocks.items():
        lo_in = port_incident.get((nid, "lo"), []) if blk.rf_model == "mixer" else []
        if lo_in and nid in stage_metrics:
            m = stage_metrics[nid]
            mixer_states[nid] = MixerNoiseState(
                lo_tone=max(lo_in, key=lambda t: t.power_w),
                rf_tones=port_incident.get((nid, "rf"), []),
                conversion_loss_db=float(m["conversionLossDb"]) + float(m["compressionDb"]),
                noise_figure_db=float(m["noiseFigureDb"]),
                image_rejection_db=max(0.0, float(blk.params.get("imageRejectionDb", 0.0))),
            )
    noise = NoiseSolver(netlist, get_net, mixer_states, source_pn_fns)
    if detail:
        for nid, st in mixer_states.items():
            # Worst reciprocal-mixing floor seen by any converted RF tone
            levels = [noise.reciprocal_w_hz(nid, abs(t.freq_hz - st.lo_tone.freq_hz)) for t in st.rf_tones]
            if max(levels, default=0.0) > 0.0:
                stage_metrics[nid]["reciprocalNoiseDbmHz"] = watts_to_dbm(max(levels))

    def pick_ref_freq(tones: list[Tone], fallback: float = 1e9) -> float:
        if not tones:
            return fallback
        return max(tones, key=lambda t: t.power_w).freq_hz

    # Build probe spectra for every edge and key ports
    probes: dict[str, dict[str, Any]] = {}

    def serialize_tones(tones: list[Tone], noise_at: Callable[[float], float]) -> list[dict[str, Any]]:
        out = []
        for t in tones:
            out.append(
                {
                    "freqHz": float(t.freq_hz),
                    "powerDbm": float(t.power_dbm),
                    "phaseDeg": float(math.degrees(np.angle(t.wave))),
                    "category": t.category,
                    "provenance": t.provenance,
                    "lineage": [
                        {"sourceId": s.source_id, "mult": s.mult, "delayS": s.delay_s}
                        for s in t.lineage
                    ],
                    "slopeHzPerS": tone_slope_hz_per_s(t, netlist.source_slopes),
                    "snrDb": float(t.power_dbm - (noise_at(t.freq_hz) + 10.0 * math.log10(bw_hz))),
                }
            )
        return out

    def noise_reader(port: tuple[str, str] | None, incident: bool) -> Callable[[float], float]:
        """Noise density (dBm/Hz) versus frequency at one port, on the same side as its tones."""

        def read(freq_hz: float) -> float:
            if port is None or not detail:
                return kT_dbm_hz
            w_hz = noise.incident_w_hz(port, freq_hz) if incident else noise.outgoing_w_hz(port, freq_hz)
            return kT_dbm_hz if w_hz is None else watts_to_dbm(max(w_hz, 1e-30))

        return read

    # Populate edge probes
    for edge in netlist.edges:
        probe_key = f"edge:{edge.edge_id}"
        src_blk = netlist.blocks.get(edge.src_node)
        tgt_blk = netlist.blocks.get(edge.tgt_node)

        src_role = src_blk.endpoint_to_role.get(edge.src_endpoint) if src_blk else None
        tgt_role = tgt_blk.endpoint_to_role.get(edge.tgt_endpoint) if tgt_blk else None
        if src_blk and not src_role and len(src_blk.ports) == 1:
            src_role = src_blk.ports[0]
        if tgt_blk and not tgt_role and len(tgt_blk.ports) == 1:
            tgt_role = tgt_blk.ports[0]
        src_port = (edge.src_node, src_role) if src_blk and src_role else None
        tgt_port = (edge.tgt_node, tgt_role) if tgt_blk and tgt_role else None

        # Read tones and noise at the same place: arriving at the target end of the wire, or
        # leaving the source end if nothing arrives.
        tones = port_incident.get(tgt_port, []) if tgt_port else []
        at_target = bool(tones) or src_port is None
        if not tones and src_port:
            tones = port_outgoing.get(src_port, [])
        noise_at = noise_reader(tgt_port if at_target else src_port, incident=at_target)

        ref_f = pick_ref_freq(tones, 1.0e9)
        noise_dbm_hz = noise_at(ref_f)
        net = get_net(ref_f)
        vswr_port = src_port or tgt_port
        vswr_val = safe_vswr(abs(net.s_blk[net.port_index[vswr_port], net.port_index[vswr_port]])) if vswr_port else 1.0

        # Compute phase noise curve L(f) for dominant tone at this probe
        pn_dbc: list[float] = []
        jitter = {"rmsRad": 0.0, "rmsDeg": 0.0, "rmsSeconds": 0.0}
        if tones:
            dom = max(tones, key=lambda t: t.power_w)
            pn_dbc = [
                eval_coherent_phase_noise_dbc_hz(dom, source_pn_fns, off)
                for off in netlist.phase_noise_offsets_hz
            ]
            jitter = integrate_phase_jitter(netlist.phase_noise_offsets_hz, pn_dbc, dom.freq_hz)

        probes[probe_key] = {
            "key": probe_key,
            "label": f"{edge.src_node} → {edge.tgt_node}",
            "edgeId": edge.edge_id,
            "refFreqHz": ref_f,
            "noiseFloorDbmHz": noise_dbm_hz,
            "noiseFloorDbm": noise_dbm_hz + 10.0 * math.log10(bw_hz),
            "vswr": vswr_val,
            "tones": serialize_tones(tones, noise_at),
            "phaseNoise": {
                "offsetsHz": netlist.phase_noise_offsets_hz,
                "dbcHz": pn_dbc,
                "jitter": jitter,
            },
        }

    # Add ADC digital output probes (with time-domain quantized Hann-windowed FFT in ADC counts)
    for nid, blk in netlist.blocks.items():
        if blk.rf_model == "adc":
            pk = f"node:{nid}:digital"
            dt = port_outgoing.get((nid, "digital"), [])
            in_tones = port_incident.get((nid, "in"), [])
            m = stage_metrics.get(nid, {})
            nf_dbm_hz = float(m.get("noiseFloorDbmHz", kT_dbm_hz))
            fs_counts = float(m.get("fullScaleCounts", 2 ** (int(blk.params.get("bits", 12)) - 1)))
            fs_dbm = float(m.get("fullScaleDbm", blk.params.get("fullScaleDbm", 10.0)))

            # The digital floor is the ADC's own noise plus whatever noise arrives at its input
            in_noise_dbm_hz = noise_reader((nid, "in"), incident=True)(pick_ref_freq(in_tones, 1.0e6))
            nf_dbm_hz = watts_to_dbm(10.0 ** ((nf_dbm_hz - 30.0) / 10.0) + 10.0 ** ((in_noise_dbm_hz - 30.0) / 10.0))

            adc_fft = None
            if detail:
                adc_fft = compute_adc_fft(
                    in_tones,
                    blk.params,
                    input_noise_dbm_hz=in_noise_dbm_hz,
                    tone_slopes_hz_per_s=[tone_slope_hz_per_s(t, netlist.source_slopes) for t in in_tones],
                )
                _warn_adc_capture(netlist, nid, blk.params, in_tones)
            serialized_dt = serialize_tones(dt, lambda _f, n=nf_dbm_hz: n)
            for st in serialized_dt:
                st["counts"] = float(fs_counts * (10.0 ** ((st["powerDbm"] - fs_dbm) / 20.0)))

            probes[pk] = {
                "key": pk,
                "label": f"{nid} (Digital Out)",
                "nodeId": nid,
                "refFreqHz": pick_ref_freq(dt, 1.0e6),
                "noiseFloorDbmHz": nf_dbm_hz,
                "noiseFloorDbm": nf_dbm_hz + 10.0 * math.log10(bw_hz),
                "vswr": 1.0,
                "tones": serialized_dt,
                "adcFft": adc_fft,
                "phaseNoise": {"offsetsHz": netlist.phase_noise_offsets_hz, "dbcHz": [], "jitter": {"rmsRad": 0.0, "rmsDeg": 0.0, "rmsSeconds": 0.0}},
            }

    cascade_rows, summary_row = build_cascade(netlist, port_incident, port_outgoing, link_tones, stage_metrics, get_net)

    return {
        "probes": probes,
        "cascade": cascade_rows,
        "cascadeSummary": summary_row,
        "stageBadges": build_stage_badges(netlist, stage_metrics),
        "stageMetrics": stage_metrics,
        "wirelessLinks": link_summaries,
        "warnings": netlist.warnings,
    }


def _run_chirp_time_sweep(
    netlist: RfNetlist,
    sw: dict[str, Any],
    points: int,
    target_id: str,
    probe_key: str | None,
    diagram_dir: str | None,
    parts_dir: Path | None,
) -> dict[str, Any]:
    """Step the common snapshot time, so every chirping source moves together. start/stop are seconds."""
    if target_id not in netlist.chirps:
        target_id = next(iter(netlist.chirps))
    spec = netlist.chirps[target_id]
    start = float(sw.get("start") or 0.0)
    stop = float(sw.get("stop") or 0.0)
    if stop > 1e3:  # saved when this sweep was still in Hz
        netlist.warnings.append(
            {"severity": "warning", "code": "SWEEP_UNITS", "message": "LO/Chirp sweep start and stop are now times in seconds; the saved values look like Hz, so one full ramp was swept instead."}
        )
        stop = 0.0
    if stop <= start:
        start, stop = spec.start_delay_s, spec.start_delay_s + spec.ramp_s

    xs = np.linspace(start, stop, points)
    p_out: list[float] = []
    gain: list[float] = []
    nf: list[float] = []
    for x in xs:
        nl = copy.deepcopy(netlist)
        apply_snapshot(nl, float(x))
        res = _solve_operating_point(nl, diagram_dir, parts_dir, detail=False)
        pr = res["probes"].get(probe_key or "")
        p_max = max((t["powerDbm"] for t in pr["tones"]), default=-140.0) if pr else -140.0
        p_out.append(p_max)
        gain.append(p_max - float(nl.blocks[target_id].params.get("powerDbm", 0.0)))
        nf.append(float(res["cascadeSummary"]["cumNfDb"]) if res["cascadeSummary"] else 0.0)
    return {
        "mode": "lo_chirp",
        "targetNodeId": target_id,
        "probeKey": probe_key,
        "xLabel": "Chirp Time (s)",
        "x": [float(v) for v in xs],
        "series": {"pOutDbm": p_out, "gainDb": gain, "cumNfDb": nf},
    }


def _run_sweep(
    netlist: RfNetlist,
    base_result: dict[str, Any],
    diagram_dir: str | None = None,
    parts_dir: Path | None = None,
) -> dict[str, Any] | None:
    sw = netlist.sweep or {"mode": "single"}
    mode = str(sw.get("mode", "single"))
    if mode == "single":
        return None

    points = max(2, min(int(sw.get("points", 21)), 201))
    target_id = sw.get("targetNodeId")
    if not target_id:
        for nid, blk in netlist.blocks.items():
            if blk.rf_model == "source":
                target_id = nid
                break
    if not target_id or target_id not in netlist.blocks:
        return None

    probe_key = sw.get("probeKey")
    if not probe_key and base_result["probes"]:
        probe_key = list(base_result["probes"].keys())[-1]

    if mode == "lo_chirp" and netlist.chirps:
        return _run_chirp_time_sweep(netlist, sw, points, target_id, probe_key, diagram_dir, parts_dir)

    start = float(sw.get("start", -30.0 if mode in ("pin_pout", "two_tone_imd") else 1.0e9))
    stop = float(sw.get("stop", 10.0 if mode in ("pin_pout", "two_tone_imd") else 2.0e9))
    xs = np.linspace(start, stop, points)
    series: dict[str, list[float]] = {}

    if mode in ("freq", "lo_chirp"):
        p_out_list: list[float] = []
        gain_list: list[float] = []
        nf_list: list[float] = []
        for x in xs:
            nl = copy.deepcopy(netlist)
            nl.blocks[target_id].params["freqHz"] = float(x)
            p_in = float(nl.blocks[target_id].params.get("powerDbm", 0.0))
            res = _solve_operating_point(nl, diagram_dir, parts_dir, detail=False)
            pr = res["probes"].get(probe_key or "")
            p_max = max((t["powerDbm"] for t in pr["tones"]), default=-140.0) if pr else -140.0
            p_out_list.append(p_max)
            gain_list.append(p_max - p_in)
            nf_list.append(float(res["cascadeSummary"]["cumNfDb"]) if res["cascadeSummary"] else 0.0)
        series = {"pOutDbm": p_out_list, "gainDb": gain_list, "cumNfDb": nf_list}

    elif mode == "pin_pout":
        p_out_list = []
        gain_list = []
        comp_list: list[float] = []
        for x in xs:
            nl = copy.deepcopy(netlist)
            nl.blocks[target_id].params["powerDbm"] = float(x)
            res = _solve_operating_point(nl, diagram_dir, parts_dir, detail=False)
            pr = res["probes"].get(probe_key or "")
            p_max = max((t["powerDbm"] for t in pr["tones"]), default=-140.0) if pr else -140.0
            p_out_list.append(p_max)
            gain_list.append(p_max - float(x))
            max_c = max((float(m.get("compressionDb", 0.0)) for m in res["stageMetrics"].values()), default=0.0)
            comp_list.append(max_c)
        series = {"pOutDbm": p_out_list, "gainDb": gain_list, "compressionDb": comp_list}

    elif mode == "two_tone_imd":
        spacing = float(sw.get("toneSpacingHz", 1.0e6))
        fund_list: list[float] = []
        im3_list: list[float] = []
        for x in xs:
            nl = copy.deepcopy(netlist)
            f0 = float(nl.blocks[target_id].params.get("freqHz", 1.0e9))
            nl.blocks[target_id].params["powerDbm"] = float(x)
            nl.blocks[target_id].params["extraTones"] = [{"freqHz": f0 + spacing, "powerDbm": float(x), "category": "fundamental", "provenance": "tone2"}]
            res = _solve_operating_point(nl, diagram_dir, parts_dir, detail=False)
            pr = res["probes"].get(probe_key or "")
            if pr:
                funds = [t["powerDbm"] for t in pr["tones"] if t["category"] == "fundamental"]
                ims = [t["powerDbm"] for t in pr["tones"] if t["category"] == "im" and "IM3" in t["provenance"]]
                fund_list.append(max(funds, default=-140.0))
                im3_list.append(max(ims, default=-160.0))
            else:
                fund_list.append(-140.0)
                im3_list.append(-160.0)
        series = {"fundamentalDbm": fund_list, "im3Dbm": im3_list}

    return {
        "mode": mode,
        "targetNodeId": target_id,
        "probeKey": probe_key,
        "xLabel": "Input Power (dBm)" if mode in ("pin_pout", "two_tone_imd") else "Frequency (Hz)",
        "x": [float(v) for v in xs],
        "series": series,
    }


def run_rf_simulation(
    diagram: dict[str, Any],
    parts_lib: PartsLibrary,
    diagram_dir: str | None = None,
    sweep_override: dict[str, Any] | None = None,
    probe_filter: list[str] | None = None,
) -> dict[str, Any]:
    validation = validate_rf_diagram(diagram)
    if not validation["valid"]:
        return {
            "ok": False,
            "domain": "rf",
            "validation": validation,
            "error": f"Validation failed with {sum(1 for d in validation['diagnostics'] if d['severity'] == 'error')} error(s).",
        }

    netlist = build_netlist(diagram, parts_lib, sweep_override=sweep_override)
    base = _solve_operating_point(netlist, diagram_dir=diagram_dir, parts_dir=parts_lib.parts_dir)
    sweep_res = _run_sweep(netlist, base, diagram_dir=diagram_dir, parts_dir=parts_lib.parts_dir)

    # S-parameter sweep over representative band
    sparam_sweep = None
    if netlist.edges:
        from .sparam import compute_single_path_sparam_sweep

        first_src = None
        last_dst = None
        for nid, blk in netlist.blocks.items():
            if blk.rf_model == "source" and first_src is None:
                first_src = (nid, "out")
            elif blk.rf_model in ("antenna", "adc", "amp", "filter"):
                last_dst = (nid, "rf" if blk.rf_model == "antenna" else "in")
        if first_src and last_dst:
            f_center = float(netlist.blocks[first_src[0]].params.get("freqHz", 5.0e9))
            f_lo = max(1e5, f_center * 0.5)
            f_hi = max(f_lo * 2.0, f_center * 1.5)
            sparam_sweep = compute_single_path_sparam_sweep(
                netlist,
                np.linspace(f_lo, f_hi, 61),
                first_src,
                last_dst,
                diagram_dir=diagram_dir,
                parts_dir=parts_lib.parts_dir,
            )

    probes = base["probes"]
    if probe_filter:
        allowed = set(probe_filter)
        probes = {k: v for k, v in probes.items() if k in allowed}

    return {
        "ok": True,
        "domain": "rf",
        "validation": validation,
        "probes": probes,
        "cascade": base["cascade"],
        "stageBadges": base["stageBadges"],
        "stageMetrics": base["stageMetrics"],
        "wirelessLinks": base["wirelessLinks"],
        "chirp": {
            "snapshotS": netlist.snapshot_s,
            "sources": [
                {
                    "nodeId": nid,
                    "startHz": spec.start_hz,
                    "stopHz": spec.stop_hz,
                    "rampS": spec.ramp_s,
                    "freqHz": float(netlist.blocks[nid].params["freqHz"]),
                    "slopeHzPerS": netlist.source_slopes.get(nid, 0.0),
                    "syncTo": spec.sync_to,
                }
                for nid, spec in netlist.chirps.items()
            ],
        }
        if netlist.chirps
        else None,
        "sParams": sparam_sweep,
        "sweep": sweep_res,
        "warnings": base["warnings"],
        "summary": {
            "nodeCount": len(netlist.blocks),
            "edgeCount": len(netlist.edges),
            "probeCount": len(probes),
            "cascadedGainDb": base["cascadeSummary"]["cumGainDb"] if base["cascadeSummary"] else 0.0,
            "cascadedNfDb": base["cascadeSummary"]["cumNfDb"] if base["cascadeSummary"] else 0.0,
            "cascadeFrom": base["cascadeSummary"]["origin"] if base["cascadeSummary"] else None,
            "cascadeTo": base["cascadeSummary"]["nodeId"] if base["cascadeSummary"] else None,
            "wirelessLinkCount": len(base["wirelessLinks"]),
        },
    }
