"""Core data structures & unit conversions for the RF frequency-domain simulator."""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any

BOLTZMANN_K = 1.380649e-23
SPEED_OF_LIGHT = 299_792_458.0
DEFAULT_Z0 = 50.0
DEFAULT_TEMP_K = 290.0
NOISE_REF_TEMP_K = 290.0  # IEEE reference temperature T0: noise figures are defined against it
KTB_DBM_PER_HZ_290K = 10.0 * math.log10(BOLTZMANN_K * DEFAULT_TEMP_K * 1000.0)


def dbm_to_watts(dbm: float) -> float:
    return 10.0 ** ((dbm - 30.0) / 10.0)


def watts_to_dbm(watts: float) -> float:
    return 10.0 * math.log10(max(watts, 1e-30)) + 30.0


def db_to_lin_mag(db: float) -> float:
    return 10.0 ** (db / 20.0)


def db_to_lin_pow(db: float) -> float:
    return 10.0 ** (db / 10.0)


def lin_pow_to_db(p: float) -> float:
    return 10.0 * math.log10(max(p, 1e-30))


def lin_mag_to_db(m: float) -> float:
    return 20.0 * math.log10(max(m, 1e-15))


def dbm_to_wave_amp(dbm: float) -> float:
    """Power-wave magnitude sqrt(W) for power in dBm (a = sqrt(P_W) in Kurokawa waves)."""
    return math.sqrt(max(dbm_to_watts(dbm), 0.0))


def wave_to_dbm(wave: complex) -> float:
    return watts_to_dbm(abs(wave) ** 2)


def return_loss_db_to_gamma(rl_db: float) -> float:
    """Positive return loss (e.g. 14 dB) -> reflection coefficient magnitude (10^(-14/20))."""
    return db_to_lin_mag(-abs(rl_db))


def safe_vswr(gamma_mag: float) -> float:
    g = min(max(gamma_mag, 0.0), 0.9999)
    return (1.0 + g) / (1.0 - g)


@dataclass(frozen=True)
class SourcePathTerm:
    """Tracks coherent phase-noise lineage of a tone back to its originating oscillator(s)."""

    source_id: str
    mult: float
    delay_s: float = 0.0


@dataclass
class Tone:
    """A single spectral tone / spur with complex power-wave amplitude (sqrt(W))."""

    freq_hz: float
    wave: complex
    category: str = "fundamental"  # fundamental | lo | lo_leak | harmonic | im | mixer_spur | image | alias | wireless
    provenance: str = ""
    lineage: tuple[SourcePathTerm, ...] = ()

    @property
    def power_w(self) -> float:
        return abs(self.wave) ** 2

    @property
    def power_dbm(self) -> float:
        return watts_to_dbm(self.power_w)

    def with_shift(self, extra_delay_s: float = 0.0) -> tuple[SourcePathTerm, ...]:
        if extra_delay_s == 0.0:
            return self.lineage
        return tuple(
            SourcePathTerm(t.source_id, t.mult, t.delay_s + extra_delay_s)
            for t in self.lineage
        )


def merge_lineage(
    a: tuple[SourcePathTerm, ...],
    scale_a: float,
    b: tuple[SourcePathTerm, ...],
    scale_b: float,
) -> tuple[SourcePathTerm, ...]:
    """Combine coherent oscillator lineage terms (e.g. m*f_RF + n*f_LO) merging equal (source_id, delay)."""
    merged: dict[tuple[str, int], float] = {}
    for term in a:
        key = (term.source_id, round(term.delay_s * 1e15))  # 1 fs bucket
        merged[key] = merged.get(key, 0.0) + scale_a * term.mult
    for term in b:
        key = (term.source_id, round(term.delay_s * 1e15))
        merged[key] = merged.get(key, 0.0) + scale_b * term.mult
    out = [
        SourcePathTerm(source_id=src, mult=mult, delay_s=delay_fs * 1e-15)
        for (src, delay_fs), mult in merged.items()
        if abs(mult) > 1e-12
    ]
    return tuple(out)


def positive_frequency(
    freq_hz: float, wave: complex, lineage: tuple[SourcePathTerm, ...]
) -> tuple[float, complex, tuple[SourcePathTerm, ...]]:
    """
    Express a mixing product at a positive frequency. A product such as RF - LO with RF < LO is
    spectrally inverted, so its phase and every oscillator multiplier change sign with it.
    """
    if freq_hz >= 0:
        return freq_hz, wave, lineage
    return (
        -freq_hz,
        complex(wave).conjugate(),
        tuple(SourcePathTerm(t.source_id, -t.mult, t.delay_s) for t in lineage),
    )


def tone_bucket_hz(freq_hz: float, tol_hz: float = 1.0) -> int:
    return int(round(abs(freq_hz) / max(tol_hz, 1e-3)))


def lineage_signature(lineage: tuple[SourcePathTerm, ...]) -> tuple[tuple[str, float], ...]:
    """Net multiplier per source, ignoring delay: tones that share it stay together over a sweep."""
    net: dict[str, float] = {}
    for t in lineage:
        net[t.source_id] = net.get(t.source_id, 0.0) + t.mult
    return tuple(sorted((sid, round(m, 6)) for sid, m in net.items() if abs(m) > 1e-9))


def tone_key(tone: Tone, tol_hz: float = 1.0) -> tuple[int, tuple[tuple[str, float], ...]]:
    """
    Merge key. Two chirps that merely cross at the snapshot instant have different signatures
    and must not be summed as if they were one tone.
    """
    return tone_bucket_hz(tone.freq_hz, tol_hz=tol_hz), lineage_signature(tone.lineage)


def combine_tones(tones: list[Tone], floor_dbm: float = -160.0, tol_hz: float = 1.0) -> list[Tone]:
    """Coherently sum tones with the same frequency and oscillator lineage; prune below floor_dbm."""
    buckets: dict[tuple[int, tuple[tuple[str, float], ...]], Tone] = {}
    for t in tones:
        if t.power_dbm < floor_dbm - 20.0:
            continue
        f_abs = abs(t.freq_hz)
        key = tone_key(t, tol_hz=tol_hz)
        if key not in buckets:
            buckets[key] = Tone(
                freq_hz=f_abs,
                wave=t.wave,
                category=t.category,
                provenance=t.provenance,
                lineage=t.lineage,
            )
        else:
            existing = buckets[key]
            # Preserve higher-priority / stronger tone provenance & lineage
            if t.power_w > existing.power_w:
                existing.category = t.category
                existing.provenance = t.provenance
                existing.lineage = t.lineage
                existing.freq_hz = f_abs
            existing.wave += t.wave

    out = [t for t in buckets.values() if t.power_dbm >= floor_dbm]
    out.sort(key=lambda t: t.freq_hz)
    return out


@dataclass
class RfBlock:
    node_id: str
    kind: str  # TikZ node kind
    rf_model: str  # source | amp | mixer | filter | attenuator | ...
    label: str
    part_id: str | None
    ports: list[str]  # ordered logical role names (e.g. ["in", "out"] or ["rf", "lo", "if"])
    role_to_endpoint: dict[str, str]
    endpoint_to_role: dict[str, str]
    port_terminations: dict[str, dict[str, Any]]
    params: dict[str, Any]
    touchstone_path: str | None = None
    phase_noise_csv_path: str | None = None
    custom_py: dict[str, Any] | None = None


@dataclass
class RfEdge:
    edge_id: str
    src_node: str
    src_endpoint: str
    tgt_node: str
    tgt_endpoint: str
    loss_db: float = 0.0
    delay_s: float = 0.0
    z0_ohm: float = DEFAULT_Z0
    touchstone_path: str | None = None
    probed: bool = False


@dataclass
class RfNetlist:
    blocks: dict[str, RfBlock]
    edges: list[RfEdge]
    taps: set[str]  # tap node IDs (ideal K-port shunt junctions)
    z0_ohm: float = DEFAULT_Z0
    temperature_k: float = DEFAULT_TEMP_K
    bandwidth_hz: float = 1e6
    max_harmonic_order: int = 3
    max_im_order: int = 3
    max_mixer_m: int = 3
    max_mixer_n: int = 3
    spur_floor_dbm: float = -140.0
    f_min_hz: float = 0.0
    f_max_hz: float = 20e9
    phase_noise_offsets_hz: list[float] = field(
        default_factory=lambda: [100.0, 1e3, 10e3, 100e3, 1e6, 10e6]
    )
    wireless_links: list[dict[str, Any]] = field(default_factory=list)
    sweep: dict[str, Any] = field(default_factory=lambda: {"mode": "single"})
    chirps: dict[str, Any] = field(default_factory=dict)  # source node id -> ChirpSpec
    source_slopes: dict[str, float] = field(default_factory=dict)  # Hz/s at the snapshot
    snapshot_s: float = 0.0
    warnings: list[dict[str, Any]] = field(default_factory=list)
