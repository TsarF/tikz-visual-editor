"""Parts library loader, validator, file resolver, and custom Python block hook loader."""

from __future__ import annotations

import importlib.util
import json
import os
import re
from pathlib import Path
from typing import Any, Callable

VALID_CATEGORIES = {
    "source",
    "amp",
    "mixer",
    "filter",
    "attenuator",
    "coupler",
    "splitter",
    "circulator",
    "rf_switch",
    "phase_shifter",
    "freq_mult",
    "antenna",
    "adc",
    "dac",
    "s_param",
    "custom_py",
}

ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")


def find_default_parts_dir(repo_root: str | None = None) -> Path:
    if repo_root:
        cand = Path(repo_root) / "parts-library"
        if cand.is_dir():
            return cand
    env_dir = os.environ.get("TIKZ_PARTS_LIBRARY")
    if env_dir and Path(env_dir).is_dir():
        return Path(env_dir)
    # Relative to packages/sim-python/src/tikz_sim/parts_loader.py -> repo root
    here = Path(__file__).resolve()
    for parent in here.parents:
        cand = parent / "parts-library"
        if cand.is_dir():
            return cand
    return Path.cwd() / "parts-library"


def resolve_relative_file(
    rel_path: str,
    diagram_dir: str | None = None,
    parts_dir: Path | None = None,
) -> Path:
    p = Path(rel_path)
    if p.is_absolute():
        return p
    if diagram_dir:
        cand = Path(diagram_dir) / p
        if cand.exists():
            return cand.resolve()
    if parts_dir:
        cand = parts_dir / p
        if cand.exists():
            return cand.resolve()
    return (Path(diagram_dir) / p if diagram_dir else p).resolve()


def validate_part_dict(
    part: dict[str, Any],
    base_dir: Path | None = None,
    expected_stem: str | None = None,
) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []

    if not isinstance(part, dict):
        return {"valid": False, "errors": ["Part JSON must be an object."], "warnings": []}

    for req in ("id", "name", "category", "ports", "model"):
        if req not in part:
            errors.append(f"Missing required field '{req}'.")

    pid = part.get("id")
    if isinstance(pid, str):
        if not ID_RE.match(pid):
            errors.append(f"Part id '{pid}' must match ^[a-z0-9][a-z0-9_-]*$.")
        if expected_stem and pid != expected_stem:
            warnings.append(f"Part id '{pid}' does not match filename stem '{expected_stem}'.")
    elif "id" in part:
        errors.append("Field 'id' must be a string.")

    cat = part.get("category")
    if cat is not None and cat not in VALID_CATEGORIES:
        errors.append(f"Invalid category '{cat}'. Expected one of {sorted(VALID_CATEGORIES)}.")

    ports = part.get("ports")
    if not isinstance(ports, list) or len(ports) == 0 or not all(isinstance(p, str) for p in ports):
        errors.append("Field 'ports' must be a non-empty array of strings.")

    model = part.get("model")
    params: dict[str, Any] = {}
    if not isinstance(model, dict) or not isinstance(model.get("kind"), str):
        errors.append("Field 'model' must be an object containing string 'kind'.")
    else:
        raw_params = model.get("params")
        if raw_params is not None and not isinstance(raw_params, dict):
            errors.append("Field 'model.params' must be an object.")
        else:
            params = raw_params or {}

    # Physical sanity checks by category
    if cat == "amp":
        p1db = params.get("p1dbOutDbm")
        psat = params.get("psatDbm")
        oip3 = params.get("oip3Dbm")
        nf = params.get("nfDb")
        if isinstance(p1db, (int, float)) and isinstance(psat, (int, float)) and psat < p1db:
            errors.append(f"amp psatDbm ({psat}) must be >= p1dbOutDbm ({p1db}).")
        if isinstance(p1db, (int, float)) and isinstance(oip3, (int, float)) and oip3 < p1db:
            warnings.append(f"amp oip3Dbm ({oip3}) is lower than p1dbOutDbm ({p1db}); double-check datasheet.")
        if isinstance(nf, (int, float)) and nf < 0:
            errors.append(f"amp nfDb ({nf}) cannot be negative.")
    elif cat == "mixer":
        cl = params.get("conversionLossDb")
        if isinstance(cl, (int, float)) and cl < 0:
            errors.append(f"mixer conversionLossDb ({cl}) should be a positive loss in dB.")
        for iso_key in ("loToRfIsolationDb", "loToIfIsolationDb"):
            val = params.get(iso_key)
            if isinstance(val, (int, float)) and val <= 0:
                warnings.append(f"mixer {iso_key} ({val}) should be positive dB.")
    elif cat == "attenuator":
        att = params.get("attenuationDb")
        if isinstance(att, (int, float)) and att < 0:
            errors.append(f"attenuator attenuationDb ({att}) cannot be negative.")
    elif cat == "filter":
        ft = params.get("filterType", "lowpass")
        if ft in ("bandpass", "bandstop"):
            fl = params.get("fLowHz")
            fh = params.get("fHighHz")
            if not isinstance(fl, (int, float)) or not isinstance(fh, (int, float)) or fl >= fh:
                errors.append(f"filter '{ft}' requires numeric fLowHz < fHighHz.")
        elif not isinstance(params.get("cutoffHz"), (int, float)):
            errors.append(f"filter '{ft}' requires numeric cutoffHz.")
    elif cat == "source":
        chirp = params.get("chirp")
        if chirp is not None:
            if not isinstance(chirp, dict):
                errors.append("source chirp must be an object with startHz, stopHz and rampS.")
            else:
                for key in ("startHz", "stopHz", "rampS"):
                    val = chirp.get(key)
                    if isinstance(val, bool) or not isinstance(val, (int, float)) or val <= 0:
                        errors.append(f"source chirp requires numeric {key} > 0.")
        for key in ("chirpBandwidthHz", "chirpDurationS", "chirpSlopeHzPerS"):
            if key in params:
                warnings.append(f"source {key} is superseded by chirp: {{startHz, stopHz, rampS}}.")
    elif cat == "adc":
        fs = params.get("sampleRateHz")
        if not isinstance(fs, (int, float)) or fs <= 0:
            errors.append("adc requires sampleRateHz > 0.")

    # Touchstone check
    sp = part.get("sParams")
    if isinstance(sp, dict) and sp.get("touchstonePath"):
        t_path = str(sp["touchstonePath"])
        if base_dir is not None:
            resolved = resolve_relative_file(t_path, diagram_dir=str(base_dir), parts_dir=base_dir)
            if not resolved.exists():
                errors.append(f"Referenced Touchstone file not found: {t_path} (resolved: {resolved}).")

    return {
        "valid": len(errors) == 0,
        "id": pid,
        "errors": errors,
        "warnings": warnings,
    }


class PartsLibrary:
    def __init__(self, parts_dir: str | Path | None = None) -> None:
        self.parts_dir = Path(parts_dir) if parts_dir else find_default_parts_dir()
        self._cache: dict[str, dict[str, Any]] | None = None

    def _scan(self) -> dict[str, dict[str, Any]]:
        parts: dict[str, dict[str, Any]] = {}
        if not self.parts_dir.is_dir():
            return parts
        for path in sorted(self.parts_dir.rglob("*.json")):
            if path.name.endswith(".schema.json"):
                continue
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except Exception:
                continue
            if isinstance(data, dict) and isinstance(data.get("id"), str):
                data_copy = dict(data)
                data_copy["_path"] = str(path)
                parts[data["id"]] = data_copy
        return parts

    def list_parts(
        self,
        category: str | None = None,
        query: str | None = None,
        refresh: bool = False,
    ) -> list[dict[str, Any]]:
        if self._cache is None or refresh:
            self._cache = self._scan()
        results: list[dict[str, Any]] = []
        q = query.lower().strip() if query else ""
        for p in self._cache.values():
            if category and p.get("category") != category:
                continue
            if q:
                hay = " ".join(
                    str(p.get(k, ""))
                    for k in ("id", "name", "manufacturer", "partNumber", "description", "category")
                ).lower()
                if q not in hay:
                    continue
            results.append(p)
        results.sort(key=lambda item: (item.get("category", ""), item.get("name", "")))
        return results

    def get_part(self, part_id: str) -> dict[str, Any] | None:
        if self._cache is None:
            self._cache = self._scan()
        part = self._cache.get(part_id)
        if part is None:
            self._cache = self._scan()
            part = self._cache.get(part_id)
        return part


def load_custom_python_callable(
    file_path: str,
    callable_name: str,
    diagram_dir: str | None = None,
    parts_dir: Path | None = None,
) -> Callable[..., Any]:
    resolved = resolve_relative_file(file_path, diagram_dir=diagram_dir, parts_dir=parts_dir)
    if not resolved.exists():
        raise FileNotFoundError(f"Custom Python block file not found: {file_path} (resolved: {resolved})")
    spec = importlib.util.spec_from_file_location(f"tikz_custom_{resolved.stem}_{abs(hash(str(resolved))) % 100000}", str(resolved))
    if spec is None or spec.loader is None:
        raise ImportError(f"Cannot load Python module spec from {resolved}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    fn = getattr(module, callable_name, None)
    if fn is None or not callable(fn):
        raise AttributeError(f"Callable '{callable_name}' not found in {resolved}")
    return fn
