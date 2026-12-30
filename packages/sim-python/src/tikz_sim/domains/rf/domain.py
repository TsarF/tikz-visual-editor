"""RF SimDomain plugin adapter."""

from __future__ import annotations

from typing import Any

from ...domain_registry import SimContext, SimDomain
from ...parts_loader import PartsLibrary
from .solver import run_rf_simulation, validate_rf_diagram


class RfSimDomain(SimDomain):
    domain_id = "rf"

    def capabilities(self) -> dict[str, Any]:
        return {
            "domain": "rf",
            "label": "RF Frequency-Domain + N-Port S-Parameter Wave Solver",
            "implemented": True,
            "features": [
                "n_port_sparam_waves",
                "bosma_noise_waves",
                "rapp_compression_harmonics_imd",
                "mixer_mxn_spur_table",
                "coherent_phase_noise_range_correlation",
                "reciprocal_mixing",
                "analytical_filters_and_touchstone",
                "adc_dac_mixed_signal",
                "wireless_friis_and_radar_target",
                "sweeps",
                "custom_py_blocks",
            ],
            "sweepModes": ["single", "freq", "pin_pout", "two_tone_imd", "lo_chirp"],
        }

    def validate(self, diagram: dict[str, Any], ctx: SimContext) -> dict[str, Any]:
        return validate_rf_diagram(diagram)

    def run(self, diagram: dict[str, Any], ctx: SimContext) -> dict[str, Any]:
        parts_lib = PartsLibrary(ctx.parts_library_dir)
        return run_rf_simulation(
            diagram,
            parts_lib=parts_lib,
            diagram_dir=ctx.diagram_dir,
            sweep_override=ctx.sweep_override,
            probe_filter=ctx.probe_filter,
        )
