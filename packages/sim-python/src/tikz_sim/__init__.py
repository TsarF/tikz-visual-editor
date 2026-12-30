"""Multi-domain simulation engine for Visual TikZ Studio."""

from .domain_registry import DomainRegistry, SimDomain, create_default_registry
from .parts_loader import PartsLibrary, validate_part_dict

__all__ = [
    "DomainRegistry",
    "PartsLibrary",
    "SimDomain",
    "create_default_registry",
    "validate_part_dict",
]
