"""Gain / noise budget, followed along the path the signal really takes."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Callable

from .models import NOISE_REF_TEMP_K, RfBlock, RfNetlist, Tone, db_to_lin_pow, lin_pow_to_db, safe_vswr
from .sparam import GlobalNetworkMatrix
from .topology import Port, exit_roles, port_links, reachable_entries

NO_SIGNAL_DBM = -100.0


@dataclass(frozen=True)
class _PathState:
    origin: str
    gain_db: float = 0.0
    noise_factor: float = 1.0
    freq_hz: float | None = None  # the wanted signal here; None if it cannot be told
    hops: int = 0


class _CascadeBuilder:
    """
    Walks from every source, then from every receive antenna, in signal direction. Cumulative gain
    and NF restart at each origin and split at couplers and splitters, so branches never mix. A
    signal entering a mixer's LO port ends there: it is not part of the RF path.
    """

    def __init__(
        self,
        netlist: RfNetlist,
        incident: dict[Port, list[Tone]],
        outgoing: dict[Port, list[Tone]],
        link_tones: dict[Port, list[Tone]],
        stage_metrics: dict[str, dict[str, Any]],
        get_net: Callable[[float], GlobalNetworkMatrix],
    ) -> None:
        self.nl = netlist
        self.incident = incident
        self.outgoing = outgoing
        self.link_tones = link_tones
        self.metrics = stage_metrics
        self.get_net = get_net
        self.links = port_links(netlist)
        self.rows: list[dict[str, Any]] = []
        self.hops: list[int] = []
        self.visited: set[Port] = set()

    def run(self) -> tuple[list[dict[str, Any]], dict[str, Any] | None]:
        for nid, blk in self.nl.blocks.items():
            if blk.rf_model == "source":
                p_out = float(blk.params.get("powerDbm", 0.0))
                freq = float(blk.params.get("freqHz", 1.0e9))
                self._origin(nid, blk, "out", freq, p_out)
        receivers = {link.get("rxNodeId") for link in self.nl.wireless_links}
        for nid, blk in self.nl.blocks.items():
            if blk.rf_model == "antenna" and (nid in receivers or (nid, "rf") not in self.visited):
                echo = max(self.link_tones.get((nid, "rf"), []), key=lambda t: t.power_w, default=None)
                self._origin(nid, blk, "rf", echo.freq_hz if echo else None, echo.power_dbm if echo else NO_SIGNAL_DBM)
        return self.rows, self._summary_row()

    def _summary_row(self) -> dict[str, Any] | None:
        """The stage the headline figures describe: an ADC if there is one, else the longest path's end."""
        for row in self.rows:
            if row["model"] == "adc":
                return row
        return max(zip(self.hops, range(len(self.rows)), self.rows), default=(0, 0, None))[2]

    def _origin(self, nid: str, blk: RfBlock, role: str, freq: float | None, p_out: float) -> None:
        state = _PathState(origin=nid, freq_hz=freq)
        self._add(nid, blk, role, state, gain_db=0.0, nf_db=0.0, p_out=p_out, warnings=[])
        for port in self.links.get((nid, role), []):
            self._enter(port, state)

    def _enter(self, port: Port, up: _PathState) -> None:
        nid, entry = port
        blk = self.nl.blocks[nid]
        if port in self.visited or (blk.rf_model == "mixer" and entry != "rf") or blk.rf_model == "source":
            return
        self.visited.add(port)
        if blk.rf_model == "antenna":
            return
        if blk.rf_model == "adc":
            m = self.metrics.get(nid, {})
            warnings = ["CLIP"] if m.get("clipped") else []
            p_in = float(m.get("pInTotalDbm", NO_SIGNAL_DBM))
            self._add(nid, blk, entry, _PathState(**{**up.__dict__, "hops": up.hops + 1}), 0.0, 0.0, p_in, warnings)
            return

        exits = []
        for role in exit_roles(blk, entry):
            gain_db, nf_db, freq = self._stage(nid, blk, entry, role, up.freq_hz)
            gain_up = db_to_lin_pow(up.gain_db)
            down = _PathState(
                origin=up.origin,
                gain_db=up.gain_db + gain_db,
                noise_factor=up.noise_factor + (db_to_lin_pow(nf_db) - 1.0) / max(gain_up, 1e-30),
                freq_hz=freq,
                hops=up.hops + 1,
            )
            exits.append((gain_db, nf_db, role, down))
        if not exits:
            return
        # The table shows the main output; a coupled or split branch carries its own totals on.
        exits.sort(key=lambda item: item[0], reverse=True)
        gain_db, nf_db, role, down = exits[0]
        m = self.metrics.get(nid, {})
        warnings = [flag for key, flag in (("loLow", "LO_LOW"), ("compressed", "COMP")) if m.get(key)]
        self._add(nid, blk, entry, down, gain_db, nf_db, self._power((nid, role), down.freq_hz), warnings, up.freq_hz)
        for _g, _n, role, down in exits:
            for nxt in self.links.get((nid, role), []):
                self._enter(nxt, down)

    def _stage(self, nid: str, blk: RfBlock, entry: str, exit_: str, freq: float | None) -> tuple[float, float, float | None]:
        """(gain dB, NF dB, output signal frequency) between two ports at the signal frequency."""
        p = blk.params
        m = self.metrics.get(nid, {})
        model = blk.rf_model
        if model == "mixer":
            loss = float(m.get("conversionLossDb", p.get("conversionLossDb", 6.5))) + float(m.get("compressionDb", 0.0))
            return -loss, float(m.get("noiseFigureDb", loss + 0.5)), self._converted_freq(nid, freq)
        if model == "freq_mult":
            loss = float(p.get("conversionLossDb", 6.0))
            return -loss, max(0.0, loss), freq * max(2, int(p.get("multiplier", 2))) if freq else None
        if model == "dac":
            return 0.0, 0.0, freq

        net = self.get_net(freq if freq else self._strongest_freq((nid, entry)))
        i, j = net.port_index[(nid, exit_)], net.port_index[(nid, entry)]
        gain_db = 20.0 * math.log10(max(abs(net.s_blk[i, j]), 1e-15)) - float(m.get("compressionDb", 0.0))
        if model == "amp" or "nfDb" in p:
            nf_db = max(0.0, float(p.get("nfDb", 3.0)))
        else:  # passive at ambient temperature: F = 1 + (L - 1) * T / T0
            loss = max(1.0, db_to_lin_pow(-gain_db))
            nf_db = lin_pow_to_db(1.0 + (loss - 1.0) * self.nl.temperature_k / NOISE_REF_TEMP_K)
        return gain_db, nf_db, freq

    def _converted_freq(self, nid: str, freq: float | None) -> float | None:
        """Of f_RF +/- f_LO, the product that arrives strongest where the IF path ends."""
        lo = max(self.incident.get((nid, "lo"), []), key=lambda t: t.power_w, default=None)
        if freq is None or lo is None:
            return None
        ends = reachable_entries(self.nl, self.links, (nid, "if"))
        candidates = [f for f in (abs(freq - lo.freq_hz), freq + lo.freq_hz) if f >= 1.0]
        for port in reversed(ends):  # farthest stage first: it has seen all the filtering
            levels = [(self._power(port, f, self.incident, strict=True), f) for f in candidates]
            if levels and max(levels)[0] > NO_SIGNAL_DBM * 10:
                return max(levels)[1]
        return candidates[0] if candidates else None

    def _strongest_freq(self, port: Port) -> float:
        tones = self.incident.get(port, [])
        return max(tones, key=lambda t: t.power_w).freq_hz if tones else 1.0e9

    def _power(
        self, port: Port, freq: float | None, where: dict[Port, list[Tone]] | None = None, strict: bool = False
    ) -> float:
        """Level of the wanted signal at a port; the strongest tone there if it is not known."""
        tones = (self.outgoing if where is None else where).get(port, [])
        at_freq = [t.power_dbm for t in tones if freq is not None and abs(t.freq_hz - freq) < 15.0]
        if at_freq:
            return max(at_freq)
        if strict:
            return -math.inf
        return max((t.power_dbm for t in tones), default=NO_SIGNAL_DBM) if freq is None else NO_SIGNAL_DBM

    def _add(
        self,
        nid: str,
        blk: RfBlock,
        entry: str,
        state: _PathState,
        gain_db: float,
        nf_db: float,
        p_out: float,
        warnings: list[str],
        freq_in: float | None = None,
    ) -> None:
        net = self.get_net(freq_in or state.freq_hz or self._strongest_freq((nid, entry)))
        i = net.port_index[(nid, entry)]
        row: dict[str, Any] = {
            "nodeId": nid,
            "model": blk.rf_model,
            "origin": state.origin,
            "gainDb": gain_db,
            "nfDb": nf_db,
            "pOutDbm": p_out,
            "cumGainDb": state.gain_db,
            "cumNfDb": lin_pow_to_db(state.noise_factor),
            "vswr": safe_vswr(abs(net.s_blk[i, i])),
            "warnings": warnings,
        }
        if blk.rf_model == "amp":
            row["pInDbm"] = p_out - gain_db
            row["oip3Dbm"] = float(blk.params.get("oip3Dbm", 30.0))
            row["compressionDb"] = float(self.metrics.get(nid, {}).get("compressionDb", 0.0))
        self.rows.append(row)
        self.hops.append(state.hops)


def build_cascade(
    netlist: RfNetlist,
    incident: dict[Port, list[Tone]],
    outgoing: dict[Port, list[Tone]],
    link_tones: dict[Port, list[Tone]],
    stage_metrics: dict[str, dict[str, Any]],
    get_net: Callable[[float], GlobalNetworkMatrix],
) -> tuple[list[dict[str, Any]], dict[str, Any] | None]:
    """Cascade rows in signal order, and the row the summary figures come from."""
    return _CascadeBuilder(netlist, incident, outgoing, link_tones, stage_metrics, get_net).run()


def stage_badges(netlist: RfNetlist, stage_metrics: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Short label and warning flags drawn on each block. Passive parts show their nominal value."""
    badges: dict[str, dict[str, Any]] = {}
    for nid, blk in netlist.blocks.items():
        p, m, model = blk.params, stage_metrics.get(nid, {}), blk.rf_model
        flags: list[str] = []
        if model == "source":
            metric = f"{float(p.get('powerDbm', 0.0)):+.1f} dBm"
        elif model == "amp":
            metric = f"{float(m.get('gainEffectiveDb', p.get('gainDb', 0.0))):+.1f} dB"
            if m.get("compressed"):
                flags.append("COMP")
            if safe_vswr(10.0 ** (float(p.get("s11Db", -14.0)) / 20.0)) > 2.0:
                flags.append("VSWR")
        elif model == "mixer":
            metric = f"-{float(m.get('conversionLossDb', p.get('conversionLossDb', 6.5))):.1f} dB"
            flags += [flag for key, flag in (("loLow", "LO_LOW"), ("compressed", "COMP")) if m.get(key)]
        elif model == "attenuator":
            metric = f"-{float(p.get('attenuationDb', 3.0)):.1f} dB"
        elif model == "filter":
            metric = f"-{float(p.get('insertionLossDb', 0.6)):.1f} dB"
        elif model == "s_param" and "gainDb" in p:
            metric = f"{float(p['gainDb']):+.1f} dB"
        elif model == "adc":
            metric = f"SNR {float(m.get('effectiveSnrDb', 0.0)):.1f}dB"
            if m.get("clipped"):
                flags.append("CLIP")
        elif model == "coupler":
            metric = f"CPL -{float(p.get('couplingDb', 10.0)):.0f}dB"
        elif model == "antenna":
            metric = f"{float(p.get('gainDbi', 0.0)):+.1f} dBi"
        else:
            continue
        badges[nid] = {"metric": metric, "warnings": flags}
    return badges
