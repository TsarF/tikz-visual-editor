"""Coupled RF frequency-domain behavioral + N-port S-parameter wave solver & sweep runner."""

from __future__ import annotations

import copy
import math
from pathlib import Path
from typing import Any

import numpy as np

from ...parts_loader import PartsLibrary, load_custom_python_callable, resolve_relative_file
from .channel import compute_link_propagation
from .filters import eval_filter_group_delay_s
from .mixed_signal import compute_adc_fft, process_adc, process_dac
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
    lin_pow_to_db,
    safe_vswr,
    tone_bucket_hz,
    watts_to_dbm,
)
from .nonlinear import process_amp_nonlinear
from .phase_noise import (
    compute_reciprocal_mixing_noise_dbm_hz,
    eval_coherent_phase_noise_dbc_hz,
    eval_source_phase_noise_dbc_hz,
    integrate_phase_jitter,
    load_phase_noise_csv,
)
from .sparam import build_global_network, solve_noise_cov, solve_waves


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

    if source_count == 0:
        diagnostics.append(
            {
                "severity": "error",
                "code": "NO_RF_SOURCE",
                "message": "RF diagram has no active signal source.",
            }
        )

    rf_cfg = (diagram.get("diagramSim") or {}).get("rf") or {}
    for link in rf_cfg.get("wirelessLinks") or []:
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
        return {"gainDb": 15.0, "nfDb": 3.0, "p1dbOutDbm": 18.0, "psatDbm": 20.0, "oip3Dbm": 30.0, "s11Db": -14.0, "s22Db": -14.0, "s12Db": -30.0}
    if model == "mixer":
        return {"conversionLossDb": 6.5, "loDriveNominalDbm": 7.0, "p1dbInDbm": 1.0, "iip3Dbm": 14.0, "nfDb": 7.0, "loToRfIsolationDb": 34.0, "loToIfIsolationDb": 28.0, "rfToIfIsolationDb": 25.0}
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
        if part_data and isinstance((part_data.get("model") or {}).get("params"), dict):
            merged_params.update(copy.deepcopy(part_data["model"]["params"]))
        if isinstance(sim.get("params"), dict):
            merged_params.update(copy.deepcopy(sim["params"]))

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

    return RfNetlist(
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
    )


def _solve_operating_point(
    netlist: RfNetlist,
    diagram_dir: str | None = None,
    parts_dir: Path | None = None,
) -> dict[str, Any]:
    """
    Core iterative spectral + full N-port S-parameter wave solver with Bosma noise waves,
    nonlinear amps, MxN mixers, ADC/DAC, custom Python blocks, wireless/radar links,
    and coherent source-ID phase-noise tracking.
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
            cached = build_global_network(netlist, max(freq_hz, 1.0), diagram_dir, parts_dir, include_noise=True)
            net_cache[key] = cached
        return cached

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
    block_extra_noise_dbm_hz: dict[tuple[str, str], float] = {}
    max_iters = 10

    def _propagate_waves(
        nl_inj: dict[tuple[str, str], list[Tone]],
    ) -> tuple[dict[tuple[str, str], list[Tone]], dict[tuple[str, str], list[Tone]]]:
        combined_inj: dict[tuple[str, str], list[Tone]] = {}
        for k, v in injections.items():
            combined_inj.setdefault(k, []).extend(v)
        for k, v in nl_inj.items():
            combined_inj.setdefault(k, []).extend(v)

        # Group injections by frequency bucket and run EXACT N-port wave solver at each frequency
        freq_buckets: dict[int, tuple[float, dict[tuple[str, str], Tone]]] = {}
        for port_key, tone_list in combined_inj.items():
            for t in tone_list:
                bk = tone_bucket_hz(t.freq_hz, tol_hz=10.0)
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
            wave_inj = {pk: t.wave for pk, t in port_tone_map.items()}
            # Representative provenance & lineage for this frequency bucket from dominant injector
            dom_tone = max(port_tone_map.values(), key=lambda t: t.power_w)
            a_vec, b_vec = solve_waves(net, wave_inj)
            for idx, pk in enumerate(net.port_list):
                pa = watts_to_dbm(abs(a_vec[idx]) ** 2)
                if pa >= floor:
                    new_incident.setdefault(pk, []).append(
                        Tone(f_hz, a_vec[idx], dom_tone.category, dom_tone.provenance, dom_tone.lineage)
                    )
                pb = watts_to_dbm(abs(b_vec[idx]) ** 2)
                if pb >= floor:
                    new_outgoing.setdefault(pk, []).append(
                        Tone(f_hz, b_vec[idx], dom_tone.category, dom_tone.provenance, dom_tone.lineage)
                    )

        return (
            {k: combine_tones(v, floor_dbm=floor, tol_hz=10.0) for k, v in new_incident.items()},
            {k: combine_tones(v, floor_dbm=floor, tol_hz=10.0) for k, v in new_outgoing.items()},
        )

    def _nl_max_delta_db(
        prev_map: dict[tuple[str, str], list[Tone]],
        next_map: dict[tuple[str, str], list[Tone]],
    ) -> float:
        if set(prev_map.keys()) != set(next_map.keys()):
            return float("inf")
        max_delta = 0.0
        for pk, next_tones in next_map.items():
            prev_by_bk = {tone_bucket_hz(t.freq_hz, 10.0): t.power_dbm for t in prev_map.get(pk, [])}
            next_by_bk = {tone_bucket_hz(t.freq_hz, 10.0): t.power_dbm for t in next_tones}
            if set(prev_by_bk.keys()) != set(next_by_bk.keys()):
                return float("inf")
            for bk, p_next in next_by_bk.items():
                max_delta = max(max_delta, abs(p_next - prev_by_bk[bk]))
        return max_delta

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
                out_tones, m = process_amp_nonlinear(
                    in_tones,
                    blk.params,
                    max_harmonic_order=netlist.max_harmonic_order,
                    max_im_order=netlist.max_im_order,
                    floor_dbm=floor,
                    node_id=nid,
                )
                stage_metrics[nid] = m
                # Inject delta (nonlinear output - small-signal S21 * in_tones) so linear S-matrix is not double-counted
                delta_tones: list[Tone] = []
                in_by_bk = {tone_bucket_hz(t.freq_hz, 10.0): t for t in in_tones}
                delay_s = float(blk.params.get("delayS", 0.0))
                g0_mag = 10.0 ** (float(blk.params.get("gainDb", 15.0)) / 20.0)
                for ot in out_tones:
                    bk = tone_bucket_hz(ot.freq_hz, 10.0)
                    if bk in in_by_bk:
                        it = in_by_bk[bk]
                        phase = -2.0 * math.pi * ot.freq_hz * delay_s
                        lin_wave = it.wave * g0_mag * complex(math.cos(phase), math.sin(phase))
                        diff = ot.wave - lin_wave
                        if abs(diff) > 1e-12:
                            delta_tones.append(Tone(ot.freq_hz, diff, ot.category, ot.provenance, ot.lineage))
                    else:
                        delta_tones.append(ot)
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

                # Reciprocal mixing noise density from off-channel blockers against LO phase noise skirt
                if lo_in and len(rf_in) > 1:
                    dom_lo = max(lo_in, key=lambda t: t.power_w)
                    dom_rf = max(rf_in, key=lambda t: t.power_w)
                    blockers = [t for t in rf_in if abs(t.freq_hz - dom_rf.freq_hz) > 100.0]
                    # Pick primary LO source id
                    lo_src_id = dom_lo.lineage[0].source_id if dom_lo.lineage else None
                    pn_fn = source_pn_fns.get(lo_src_id) if lo_src_id else None
                    if blockers and pn_fn is not None:
                        recip_dbm_hz = compute_reciprocal_mixing_noise_dbm_hz(
                            blockers,
                            dom_lo.freq_hz,
                            float(m.get("conversionLossDb", 6.5)),
                            pn_fn,
                            desired_rf_freq_hz=dom_rf.freq_hz,
                        )
                        if recip_dbm_hz > -250.0:
                            block_extra_noise_dbm_hz[(nid, "if")] = recip_dbm_hz
                            m["reciprocalNoiseDbmHz"] = recip_dbm_hz

            elif rm == "freq_mult":
                in_tones = port_incident.get((nid, "in"), [])
                mult = max(2, int(blk.params.get("multiplier", 2)))
                cl_db = float(blk.params.get("conversionLossDb", 6.0))
                out_t: list[Tone] = []
                for t in in_tones:
                    p_out = t.power_dbm - cl_db
                    if p_out >= floor:
                        lin = tuple(SourcePathTerm(s.source_id, s.mult * mult, s.delay_s) for s in t.lineage)
                        out_t.append(Tone(t.freq_hz * mult, dbm_to_wave_amp(p_out), "harmonic", f"{nid} ×{mult}", lin))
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
                        tones=[{"freqHz": t.freq_hz, "waveReal": t.wave.real, "waveImag": t.wave.imag, "powerDbm": t.power_dbm, "provenance": t.provenance} for t in in_tones],
                        params={**blk.params, **(blk.custom_py.get("params") or {})},
                    )
                    if isinstance(res, dict) and isinstance(res.get("tones"), list):
                        out_t = [
                            Tone(
                                freq_hz=float(rt["freqHz"]),
                                wave=complex(float(rt.get("waveReal", dbm_to_wave_amp(float(rt.get("powerDbm", -100))))), float(rt.get("waveImag", 0.0))),
                                category=str(rt.get("category", "fundamental")),
                                provenance=str(rt.get("provenance", f"{nid} custom")),
                            )
                            for rt in res["tones"]
                        ]
                        next_nl[(nid, "out")] = out_t
                        if isinstance(res.get("metrics"), dict):
                            stage_metrics[nid] = res["metrics"]
                except Exception as exc:
                    netlist.warnings.append({"severity": "warning", "code": "CUSTOM_PY_ERROR", "nodeId": nid, "message": str(exc)})

        # Propagate wireless & radar links from TX antenna incident tones -> RX antenna injections
        link_summaries = []
        for link in netlist.wireless_links:
            tx_id = link.get("txNodeId")
            rx_id = link.get("rxNodeId")
            if tx_id not in netlist.blocks or rx_id not in netlist.blocks:
                continue
            tx_blk = netlist.blocks[tx_id]
            rx_blk = netlist.blocks[rx_id]
            tx_tones = port_incident.get((tx_id, "rf"), [])
            # Auto-inherit chirpSlopeHzPerS from diagram source if radar link omitted it
            link_eff = dict(link)
            if link_eff.get("mode") == "radar_target" and not link_eff.get("chirpSlopeHzPerS"):
                for s_blk in netlist.blocks.values():
                    if s_blk.rf_model == "source" and s_blk.params.get("chirpSlopeHzPerS"):
                        link_eff["chirpSlopeHzPerS"] = float(s_blk.params["chirpSlopeHzPerS"])
                        break
            rx_tones, lsum = compute_link_propagation(
                link_eff,
                tx_tones,
                tx_gain_dbi=float(tx_blk.params.get("gainDbi", 0.0)),
                rx_gain_dbi=float(rx_blk.params.get("gainDbi", 0.0)),
                floor_dbm=floor,
            )
            link_summaries.append(lsum)
            if rx_tones:
                next_nl.setdefault((rx_id, "rf"), []).extend(rx_tones)

        # Check full-port convergence across all tones
        max_delta = _nl_max_delta_db(nonlinear_injections, next_nl)
        nonlinear_injections = next_nl
        if _iter >= 2 and max_delta < 0.02:
            converged = True
            break

    # Always propagate final nonlinear injections through the N-port wave solver
    # (so tones created on the last iteration, e.g. RX homodyne IF beat, reach downstream probes & ADC)
    if not converged:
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

    # Bosma noise wave analysis at reference frequency of dominant tone per block/edge
    # Determine primary carrier frequency for each node
    def pick_ref_freq(tones: list[Tone], fallback: float = 1e9) -> float:
        if not tones:
            return fallback
        return max(tones, key=lambda t: t.power_w).freq_hz

    # Build probe spectra for every edge and key ports
    probes: dict[str, dict[str, Any]] = {}
    cascade_rows: list[dict[str, Any]] = []
    stage_badges: dict[str, dict[str, Any]] = {}

    def serialize_tones(tones: list[Tone], f_noise_dbm_hz: float) -> list[dict[str, Any]]:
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
                    "snrDb": float(t.power_dbm - (f_noise_dbm_hz + 10.0 * math.log10(bw_hz))),
                }
            )
        return out

    # Solve Bosma noise once per distinct dominant frequency
    noise_cov_cache: dict[int, tuple[Any, np.ndarray, np.ndarray]] = {}

    def get_noise_solution(freq_hz: float):
        bk = tone_bucket_hz(max(freq_hz, 1.0), tol_hz=1000.0)
        if bk not in noise_cov_cache:
            net = get_net(max(freq_hz, 1.0))
            c_a, c_b = solve_noise_cov(net)
            noise_cov_cache[bk] = (net, c_a, c_b)
        return noise_cov_cache[bk]

    # Populate edge probes
    for edge in netlist.edges:
        probe_key = f"edge:{edge.edge_id}"
        src_blk = netlist.blocks.get(edge.src_node)
        tgt_blk = netlist.blocks.get(edge.tgt_node)

        # Pick incident tones at target or outgoing from source
        tones: list[Tone] = []
        src_role = src_blk.endpoint_to_role.get(edge.src_endpoint) if src_blk else None
        tgt_role = tgt_blk.endpoint_to_role.get(edge.tgt_endpoint) if tgt_blk else None
        if tgt_blk and tgt_role:
            tones = port_incident.get((tgt_blk.node_id, tgt_role), [])
        if not tones and src_blk and src_role:
            tones = port_outgoing.get((src_blk.node_id, src_role), [])

        ref_f = pick_ref_freq(tones, 1.0e9)
        net, c_a, c_b = get_noise_solution(ref_f)
        noise_dbm_hz = kT_dbm_hz
        vswr_val = 1.0
        if src_blk and src_role and (src_blk.node_id, src_role) in net.port_index:
            pi = net.port_index[(src_blk.node_id, src_role)]
            noise_dbm_hz = watts_to_dbm(max(float(c_b[pi, pi].real), 1e-30))
            vswr_val = safe_vswr(abs(net.s_blk[pi, pi]))
        elif tgt_blk and tgt_role and (tgt_blk.node_id, tgt_role) in net.port_index:
            pi = net.port_index[(tgt_blk.node_id, tgt_role)]
            noise_dbm_hz = watts_to_dbm(max(float(c_a[pi, pi].real), 1e-30))
            vswr_val = safe_vswr(abs(net.s_blk[pi, pi]))

        # Fold in reciprocal mixing noise density if this edge exits a mixer IF port
        if src_blk and src_role and (src_blk.node_id, src_role) in block_extra_noise_dbm_hz:
            recip_dbm_hz = block_extra_noise_dbm_hz[(src_blk.node_id, src_role)]
            total_w_hz = 10.0 ** ((noise_dbm_hz - 30.0) / 10.0) + 10.0 ** ((recip_dbm_hz - 30.0) / 10.0)
            noise_dbm_hz = watts_to_dbm(total_w_hz)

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
            "tones": serialize_tones(tones, noise_dbm_hz),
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

            # Look up upstream Bosma analog noise PSD at ADC input
            in_ref_f = pick_ref_freq(in_tones, 1.0e6)
            in_net, in_c_a, _in_c_b = get_noise_solution(in_ref_f)
            in_noise_dbm_hz = kT_dbm_hz
            if (nid, "in") in in_net.port_index:
                pi = in_net.port_index[(nid, "in")]
                in_noise_dbm_hz = watts_to_dbm(max(float(in_c_a[pi, pi].real), 1e-30))

            adc_fft = compute_adc_fft(
                in_tones,
                blk.params,
                input_noise_dbm_hz=in_noise_dbm_hz,
            )
            serialized_dt = serialize_tones(dt, nf_dbm_hz)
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

    # Build stage metrics, warnings, and cascade budget rows
    cum_gain_db = 0.0
    cum_nf_lin = 1.0
    prev_gain_lin = 1.0
    ordered_ids = _topological_stage_order(netlist)
    for nid in ordered_ids:
        blk = netlist.blocks[nid]
        m = stage_metrics.get(nid, {})
        warnings_list: list[str] = []

        if blk.rf_model == "source":
            p_out = float(blk.params.get("powerDbm", 0.0))
            stage_badges[nid] = {"metric": f"{p_out:+.1f} dBm", "warnings": []}
            cascade_rows.append({"nodeId": nid, "model": "source", "gainDb": 0.0, "nfDb": 0.0, "pOutDbm": p_out, "cumGainDb": 0.0, "cumNfDb": 0.0, "vswr": 1.0, "warnings": []})
            continue

        if blk.rf_model == "amp":
            g_db = float(m.get("gainEffectiveDb", blk.params.get("gainDb", 0.0)))
            nf_db = float(blk.params.get("nfDb", 3.0))
            in_t = port_incident.get((nid, "in"), [])
            p_in_dbm = watts_to_dbm(sum(t.power_w for t in in_t)) if in_t else -100.0
            p_out_dbm = p_in_dbm + g_db
            if m.get("compressed"):
                warnings_list.append("COMP")
            vswr_val = safe_vswr(10.0 ** (float(blk.params.get("s11Db", -14.0)) / 20.0))
            if vswr_val > 2.0:
                warnings_list.append("VSWR")
            stage_badges[nid] = {"metric": f"{g_db:+.1f} dB", "warnings": warnings_list}
            f_stage = 10.0 ** (nf_db / 10.0)
            cum_nf_lin += (f_stage - 1.0) / max(prev_gain_lin, 1e-12)
            cum_gain_db += g_db
            prev_gain_lin *= 10.0 ** (g_db / 10.0)
            cascade_rows.append(
                {
                    "nodeId": nid,
                    "model": "amp",
                    "gainDb": g_db,
                    "nfDb": nf_db,
                    "pInDbm": p_in_dbm,
                    "pOutDbm": p_out_dbm,
                    "oip3Dbm": float(blk.params.get("oip3Dbm", 30.0)),
                    "compressionDb": float(m.get("compressionDb", 0.0)),
                    "cumGainDb": cum_gain_db,
                    "cumNfDb": lin_pow_to_db(cum_nf_lin),
                    "vswr": vswr_val,
                    "warnings": warnings_list,
                }
            )
        elif blk.rf_model == "mixer":
            cl = float(m.get("conversionLossDb", blk.params.get("conversionLossDb", 6.5)))
            nf_db = float(blk.params.get("nfDb", cl + 0.5))
            if m.get("loLow"):
                warnings_list.append("LO_LOW")
            if m.get("compressed"):
                warnings_list.append("COMP")
            if_t = nonlinear_injections.get((nid, "if"), [])
            p_out_dbm = watts_to_dbm(max(t.power_w for t in if_t)) if if_t else -100.0
            stage_badges[nid] = {"metric": f"-{cl:.1f} dB", "warnings": warnings_list}
            f_stage = 10.0 ** (nf_db / 10.0)
            cum_nf_lin += (f_stage - 1.0) / max(prev_gain_lin, 1e-12)
            cum_gain_db -= cl
            prev_gain_lin *= 10.0 ** (-cl / 10.0)
            cascade_rows.append(
                {
                    "nodeId": nid,
                    "model": "mixer",
                    "gainDb": -cl,
                    "nfDb": nf_db,
                    "pOutDbm": p_out_dbm,
                    "cumGainDb": cum_gain_db,
                    "cumNfDb": lin_pow_to_db(cum_nf_lin),
                    "vswr": safe_vswr(10.0 ** (-float(blk.params.get("rfReturnLossDb", 12.0)) / 20.0)),
                    "warnings": warnings_list,
                }
            )
        elif blk.rf_model == "attenuator":
            att = float(blk.params.get("attenuationDb", 3.0))
            in_t = port_incident.get((nid, "in"), [])
            p_out_dbm = (watts_to_dbm(sum(t.power_w for t in in_t)) - att) if in_t else -100.0
            stage_badges[nid] = {"metric": f"-{att:.1f} dB", "warnings": []}
            f_stage = 10.0 ** (att / 10.0)
            cum_nf_lin += (f_stage - 1.0) / max(prev_gain_lin, 1e-12)
            cum_gain_db -= att
            prev_gain_lin *= 10.0 ** (-att / 10.0)
            cascade_rows.append({"nodeId": nid, "model": "attenuator", "gainDb": -att, "nfDb": att, "pOutDbm": p_out_dbm, "cumGainDb": cum_gain_db, "cumNfDb": lin_pow_to_db(cum_nf_lin), "vswr": 1.1, "warnings": []})
        elif blk.rf_model == "filter":
            il = float(blk.params.get("insertionLossDb", 0.6))
            in_t = port_incident.get((nid, "in"), [])
            out_t = port_outgoing.get((nid, "out"), [])
            p_out_dbm = watts_to_dbm(max(t.power_w for t in out_t)) if out_t else ((watts_to_dbm(max(t.power_w for t in in_t)) - il) if in_t else -100.0)
            stage_badges[nid] = {"metric": f"-{il:.1f} dB", "warnings": []}
            f_stage = 10.0 ** (il / 10.0)
            cum_nf_lin += (f_stage - 1.0) / max(prev_gain_lin, 1e-12)
            cum_gain_db -= il
            prev_gain_lin *= 10.0 ** (-il / 10.0)
            cascade_rows.append({"nodeId": nid, "model": "filter", "gainDb": -il, "nfDb": il, "pOutDbm": p_out_dbm, "cumGainDb": cum_gain_db, "cumNfDb": lin_pow_to_db(cum_nf_lin), "vswr": 1.4, "warnings": []})
        elif blk.rf_model == "s_param":
            in_t = port_incident.get((nid, "in"), [])
            out_t = port_outgoing.get((nid, "out"), [])
            p_in_dbm = watts_to_dbm(max(t.power_w for t in in_t)) if in_t else -100.0
            p_out_dbm = watts_to_dbm(max(t.power_w for t in out_t)) if out_t else -100.0
            g_db = float(blk.params["gainDb"]) if "gainDb" in blk.params else (p_out_dbm - p_in_dbm)
            nf_db = float(blk.params.get("nfDb", max(0.0, -g_db)))
            stage_badges[nid] = {"metric": f"{g_db:+.1f} dB", "warnings": []}
            f_stage = 10.0 ** (nf_db / 10.0)
            cum_nf_lin += (f_stage - 1.0) / max(prev_gain_lin, 1e-12)
            cum_gain_db += g_db
            prev_gain_lin *= 10.0 ** (g_db / 10.0)
            cascade_rows.append(
                {
                    "nodeId": nid,
                    "model": "s_param",
                    "gainDb": g_db,
                    "nfDb": nf_db,
                    "pInDbm": p_in_dbm,
                    "pOutDbm": p_out_dbm,
                    "cumGainDb": cum_gain_db,
                    "cumNfDb": lin_pow_to_db(cum_nf_lin),
                    "vswr": 1.1,
                    "warnings": [],
                }
            )
        elif blk.rf_model == "adc":
            if m.get("clipped"):
                warnings_list.append("CLIP")
            snr = float(m.get("effectiveSnrDb", 0.0))
            stage_badges[nid] = {"metric": f"SNR {snr:.1f}dB", "warnings": warnings_list}
            cascade_rows.append({"nodeId": nid, "model": "adc", "gainDb": 0.0, "nfDb": 0.0, "pOutDbm": float(m.get("pInTotalDbm", -100.0)), "cumGainDb": cum_gain_db, "cumNfDb": lin_pow_to_db(cum_nf_lin), "vswr": 1.4, "warnings": warnings_list})
        elif blk.rf_model == "coupler":
            cpl = float(blk.params.get("couplingDb", 10.0))
            stage_badges[nid] = {"metric": f"CPL -{cpl:.0f}dB", "warnings": []}
        elif blk.rf_model == "antenna":
            g = float(blk.params.get("gainDbi", 0.0))
            stage_badges[nid] = {"metric": f"{g:+.1f} dBi", "warnings": []}

    return {
        "probes": probes,
        "cascade": cascade_rows,
        "stageBadges": stage_badges,
        "stageMetrics": stage_metrics,
        "wirelessLinks": link_summaries,
        "warnings": netlist.warnings,
    }


def _topological_stage_order(netlist: RfNetlist) -> list[str]:
    adj: dict[str, list[str]] = {nid: [] for nid in netlist.blocks}
    indeg: dict[str, int] = {nid: 0 for nid in netlist.blocks}
    for e in netlist.edges:
        if e.src_node in adj and e.tgt_node in adj:
            adj[e.src_node].append(e.tgt_node)
            indeg[e.tgt_node] += 1
    q = sorted([nid for nid, d in indeg.items() if d == 0])
    out: list[str] = []
    seen: set[str] = set()
    while q:
        cur = q.pop(0)
        if cur in seen:
            continue
        seen.add(cur)
        out.append(cur)
        for nxt in adj.get(cur, []):
            indeg[nxt] -= 1
            if indeg[nxt] <= 0 and nxt not in seen:
                q.append(nxt)
    for nid in sorted(netlist.blocks.keys()):
        if nid not in seen:
            out.append(nid)
    return out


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
            res = _solve_operating_point(nl, diagram_dir, parts_dir)
            pr = res["probes"].get(probe_key or "")
            p_max = max((t["powerDbm"] for t in pr["tones"]), default=-140.0) if pr else -140.0
            p_out_list.append(p_max)
            gain_list.append(p_max - p_in)
            nf_list.append(float(res["cascade"][-1]["cumNfDb"]) if res["cascade"] else 0.0)
        series = {"pOutDbm": p_out_list, "gainDb": gain_list, "cumNfDb": nf_list}

    elif mode == "pin_pout":
        p_out_list = []
        gain_list = []
        comp_list: list[float] = []
        for x in xs:
            nl = copy.deepcopy(netlist)
            nl.blocks[target_id].params["powerDbm"] = float(x)
            res = _solve_operating_point(nl, diagram_dir, parts_dir)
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
            res = _solve_operating_point(nl, diagram_dir, parts_dir)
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
        "sParams": sparam_sweep,
        "sweep": sweep_res,
        "warnings": base["warnings"],
        "summary": {
            "nodeCount": len(netlist.blocks),
            "edgeCount": len(netlist.edges),
            "probeCount": len(probes),
            "cascadedGainDb": base["cascade"][-1]["cumGainDb"] if base["cascade"] else 0.0,
            "cascadedNfDb": base["cascade"][-1]["cumNfDb"] if base["cascade"] else 0.0,
            "wirelessLinkCount": len(base["wirelessLinks"]),
        },
    }
