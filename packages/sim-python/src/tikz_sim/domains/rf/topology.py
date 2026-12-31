"""Which port connects to which, and where a signal entering a block leaves it."""

from __future__ import annotations

from .models import RfBlock, RfNetlist

Port = tuple[str, str]  # (node_id, role)

# Entry role -> exit roles in signal direction. Passive two-way blocks also list the reverse way.
_EXITS: dict[str, dict[str, tuple[str, ...]]] = {
    "mixer": {"rf": ("if",)},
    "coupler": {"in": ("thru", "cpl"), "thru": ("in", "iso"), "cpl": ("iso", "in"), "iso": ("cpl", "thru")},
    "splitter": {"in": ("out1", "out2"), "out1": ("in",), "out2": ("in",)},
    "circulator": {"p1": ("p2",), "p2": ("p3",), "p3": ("p1",)},
    "adc": {},
    "antenna": {},
    "source": {},
}
_ONE_WAY = {"in": ("out",)}
_TWO_WAY = {"in": ("out",), "out": ("in",)}


def exit_roles(block: RfBlock, entry: str) -> tuple[str, ...]:
    if block.rf_model in _EXITS:
        roles = _EXITS[block.rf_model].get(entry, ())
    elif block.rf_model == "rf_switch":
        active = str(block.params.get("activeThrow", "t1"))
        roles = {"com": (active,), active: ("com",)}.get(entry, ())
    elif block.rf_model in ("filter", "attenuator", "phase_shifter"):
        roles = _TWO_WAY.get(entry, ())
    elif block.rf_model == "s_param" and "in" not in block.ports:
        roles = tuple(r for r in block.ports if r != entry)
    else:
        roles = _ONE_WAY.get(entry, ())
    return tuple(r for r in roles if r in block.ports)


def port_links(netlist: RfNetlist) -> dict[Port, list[Port]]:
    """Block ports joined by wires, looking through tap nodes. Drawing direction does not matter."""

    def end(node_id: str, endpoint: str) -> Port | None:
        if node_id in netlist.taps:
            return (node_id, "")
        blk = netlist.blocks.get(node_id)
        if blk is None:
            return None
        role = blk.endpoint_to_role.get(endpoint) or (blk.ports[0] if len(blk.ports) == 1 else None)
        return (node_id, role) if role else None

    direct: dict[Port, list[Port]] = {}
    for e in netlist.edges:
        a, b = end(e.src_node, e.src_endpoint), end(e.tgt_node, e.tgt_endpoint)
        if a and b and a != b:
            direct.setdefault(a, []).append(b)
            direct.setdefault(b, []).append(a)

    links: dict[Port, list[Port]] = {}
    for start in direct:
        if start[0] in netlist.taps:
            continue
        found: list[Port] = []
        seen, todo = {start}, list(direct[start])
        while todo:
            port = todo.pop(0)
            if port in seen:
                continue
            seen.add(port)
            if port[0] in netlist.taps:
                todo.extend(direct.get(port, []))
            else:
                found.append(port)
        links[start] = found
    return links


def reachable_entries(netlist: RfNetlist, links: dict[Port, list[Port]], start: Port, through_mixers: bool = False) -> list[Port]:
    """Every block port a signal leaving `start` arrives at, in walking order."""
    out: list[Port] = []
    seen: set[Port] = set()
    todo = list(links.get(start, []))
    while todo:
        entry = todo.pop(0)
        if entry in seen:
            continue
        seen.add(entry)
        out.append(entry)
        blk = netlist.blocks[entry[0]]
        if blk.rf_model == "mixer" and not through_mixers:
            continue
        for role in exit_roles(blk, entry[1]):
            todo.extend(links.get((entry[0], role), []))
    return out
