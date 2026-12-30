"""Persistent warm NDJSON JSON-RPC worker over stdin/stdout."""

from __future__ import annotations

import contextlib
import json
import sys
import traceback
from pathlib import Path
from typing import Any

# Pre-warm heavy scientific stack once on worker startup
import numpy as np  # noqa: F401
import scipy.signal  # noqa: F401
import skrf  # noqa: F401

from .domain_registry import SimContext, create_default_registry
from .parts_loader import PartsLibrary, find_default_parts_dir, validate_part_dict


class WorkerServer:
    def __init__(self) -> None:
        self.registry = create_default_registry()
        self.repo_root = str(find_default_parts_dir().parent)
        self.parts = PartsLibrary(find_default_parts_dir(self.repo_root))

    def handle(self, method: str, params: dict[str, Any]) -> Any:
        if method == "ping":
            return {
                "ok": True,
                "python": sys.version.split()[0],
                "numpy": np.__version__,
                "skrf": skrf.__version__,
                "domains": list(self.registry.list_capabilities().keys()),
            }

        if method == "capabilities":
            return self.registry.list_capabilities()

        if method == "list_parts":
            return {
                "partsDir": str(self.parts.parts_dir),
                "parts": self.parts.list_parts(
                    category=params.get("category"),
                    query=params.get("query"),
                    refresh=bool(params.get("refresh", False)),
                ),
            }

        if method == "validate_part":
            part_path = params.get("partPath")
            part_json = params.get("partJson")
            expected_stem = None
            base_dir = self.parts.parts_dir
            if part_path:
                p = Path(part_path).resolve()
                data = json.loads(p.read_text(encoding="utf-8"))
                expected_stem = p.stem
                base_dir = self.parts.parts_dir
            elif part_json is not None:
                data = part_json if isinstance(part_json, dict) else json.loads(str(part_json))
            else:
                raise ValueError("validate_part requires 'partPath' or 'partJson'.")
            return validate_part_dict(data, base_dir=base_dir, expected_stem=expected_stem)

        if method in ("validate", "run"):
            diagram = params.get("diagram")
            if not isinstance(diagram, dict):
                raise ValueError(f"{method} requires 'diagram' dict.")
            diagram_sim = diagram.get("diagramSim") or {}
            domain_id = str(diagram_sim.get("activeDomain", "rf"))
            domain = self.registry.get(domain_id)
            ctx = SimContext(
                repo_root=params.get("repoRoot") or self.repo_root,
                diagram_dir=params.get("diagramDir"),
                parts_library_dir=params.get("partsLibraryDir") or str(self.parts.parts_dir),
                sweep_override=params.get("sweepOverride"),
                probe_filter=params.get("probeFilter"),
            )
            if method == "validate":
                return domain.validate(diagram, ctx)
            return domain.run(diagram, ctx)

        raise ValueError(f"Unknown RPC method: {method!r}")


def _write_json_line(stream: Any, payload: dict[str, Any]) -> None:
    stream.write(json.dumps(payload, allow_nan=False) + "\n")
    stream.flush()


def main() -> None:
    server = WorkerServer()
    real_stdout = sys.stdout
    # Announce readiness once heavy imports finished
    _write_json_line(real_stdout, {"event": "ready", "domains": list(server.registry.list_capabilities().keys())})

    for line in sys.stdin:
        raw = line.strip()
        if not raw:
            continue
        req_id: Any = None
        try:
            msg = json.loads(raw)
            req_id = msg.get("id")
            method = str(msg.get("method", ""))
            params = msg.get("params") or {}
            # Redirect stray print() calls inside custom Python blocks to stderr
            with contextlib.redirect_stdout(sys.stderr):
                result = server.handle(method, params)
            _write_json_line(real_stdout, {"id": req_id, "ok": True, "result": result})
        except Exception as exc:
            _write_json_line(
                real_stdout,
                {
                    "id": req_id,
                    "ok": False,
                    "error": str(exc),
                    "traceback": traceback.format_exc(),
                },
            )


if __name__ == "__main__":
    main()
