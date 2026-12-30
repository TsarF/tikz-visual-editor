# Touchstone S-Parameter Files (`parts-library/s-params/`)

Place vendor or VNA-measured Touchstone files (`.s1p`, `.s2p`, `.s3p`, `.s4p`) in this directory and reference them by relative path from either:

- A part definition JSON's `sParams.touchstonePath` (e.g. `"s-params/my-filter.s2p"`), or
- A diagram node/edge `% @sim` comment's `touchstonePath` (resolved relative to the `.tikz` file directory first, then `parts-library/`).

## Port-Order Conventions

- **`.s1p`**: `[rf]` (antennas, loads, resonators)
- **`.s2p`**: `port 1 = in`, `port 2 = out` (amps, filters, attenuators, cables)
- **`.s3p`**:
  - Mixers: `["rf", "lo", "if"]` (override with `sParams.portOrder` if vendor uses a different ordering)
  - Splitters: `["in", "out1", "out2"]`
  - Circulators: `["p1", "p2", "p3"]`
- **`.s4p`**:
  - Directional couplers: `["in", "thru", "cpl", "iso"]` (override with `sParams.portOrder` if vendor differs)

All frequencies inside Touchstone files are automatically converted to Hz via `scikit-rf`. Outside the measured band, S-parameters clamp to the nearest band edge and emit a warning diagnostic.
