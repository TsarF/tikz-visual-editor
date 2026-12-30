"""Pluggable multi-domain simulation registry (RF now; Control & Flowchart later)."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any


@dataclass
class SimContext:
    """Execution context passed to domain plugins."""

    repo_root: str | None = None
    diagram_dir: str | None = None
    parts_library_dir: str | None = None
    sweep_override: dict[str, Any] | None = None
    probe_filter: list[str] | None = None
    extra: dict[str, Any] = field(default_factory=dict)


class SimDomain(ABC):
    """Abstract interface every simulation domain implements."""

    domain_id: str

    @abstractmethod
    def capabilities(self) -> dict[str, Any]:
        """Return machine-readable capabilities for this domain."""

    @abstractmethod
    def validate(self, diagram: dict[str, Any], ctx: SimContext) -> dict[str, Any]:
        """Strictly validate a parsed DiagramDocument dict for this domain."""

    @abstractmethod
    def run(self, diagram: dict[str, Any], ctx: SimContext) -> dict[str, Any]:
        """Run simulation and return a JSON-serializable result dict."""


class _StubDomain(SimDomain):
    def __init__(self, domain_id: str, label: str, phase: str) -> None:
        self.domain_id = domain_id
        self._label = label
        self._phase = phase

    def capabilities(self) -> dict[str, Any]:
        return {
            "domain": self.domain_id,
            "label": self._label,
            "implemented": False,
            "phase": self._phase,
        }

    def validate(self, diagram: dict[str, Any], ctx: SimContext) -> dict[str, Any]:
        return {
            "valid": False,
            "domain": self.domain_id,
            "diagnostics": [
                {
                    "severity": "warning",
                    "code": "DOMAIN_NOT_IMPLEMENTED",
                    "message": f"{self._label} simulation engine is scheduled for {self._phase}.",
                }
            ],
        }

    def run(self, diagram: dict[str, Any], ctx: SimContext) -> dict[str, Any]:
        return {
            "ok": False,
            "domain": self.domain_id,
            "validation": self.validate(diagram, ctx),
            "error": f"{self._label} simulation engine is scheduled for {self._phase}.",
        }


class DomainRegistry:
    def __init__(self) -> None:
        self._domains: dict[str, SimDomain] = {}

    def register(self, domain: SimDomain) -> None:
        self._domains[domain.domain_id] = domain

    def get(self, domain_id: str) -> SimDomain:
        if domain_id not in self._domains:
            raise KeyError(f"Unknown simulation domain: {domain_id!r}")
        return self._domains[domain_id]

    def list_capabilities(self) -> dict[str, Any]:
        return {k: v.capabilities() for k, v in self._domains.items()}


def create_default_registry() -> DomainRegistry:
    from .domains.rf.domain import RfSimDomain

    reg = DomainRegistry()
    reg.register(RfSimDomain())
    reg.register(_StubDomain("control", "Control Systems", "Phase 2"))
    reg.register(_StubDomain("flowchart", "Flowcharts", "Phase 3"))
    return reg
