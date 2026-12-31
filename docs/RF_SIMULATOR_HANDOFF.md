# Project Handoff: Visual TikZ Studio — RF Frequency-Domain Simulator

## 1. Context & Target Repository

- **Repository**: `tikz-visual-editor` (`C:\Users\Nikita\Documents\Repos\tikz-visual-editor`)
- **Goal**: Extend Visual TikZ Studio **in-place** into an RF Frequency-Domain Simulator (Spectrasys / AWR VSS style, with full N-port S-parameter wave solving), architected on a pluggable multi-domain plugin interface so **Control Systems** (Phase 2) and **Flowcharts** (Phase 3) can be added cleanly later.
- **Current Repo State**: No code edits have been made yet; this handoff captures the codebase reconnaissance and all locked-in product & architecture decisions from the design interview.

### Existing Monorepo Architecture

- [`package.json`](../package.json) — npm workspaces monorepo (`npm run build`, `npm test` via Vitest, `npm run dev:electron`, `npm run dev:ui`).
- `packages/tikz-core` — Pure TypeScript diagram model ([`model.ts`](../packages/tikz-core/src/model.ts)), presets ([`presets.ts`](../packages/tikz-core/src/presets.ts)), lexer/parser/emitter ([`lexer.ts`](../packages/tikz-core/src/lexer.ts), [`parser.ts`](../packages/tikz-core/src/parser.ts), [`emitter.ts`](../packages/tikz-core/src/emitter.ts)), router, ELKjs auto-layout, LLM DSL & explainer.
  - Already defines rich RF (`rf_amp`, `vga`, `mixer`, `lo`, `vco`, `pll_vco`, `chirp`, `freq_mult`, `phase_shifter`, `lpf`, `bpf`, `hpf`, `antenna`, `circulator`, `coupler`, `splitter`, `fixed_attenuator`, `attenuator`, `rf_switch`, `adc`, `dac`), control (`block`, `gain`, `sum`, `product`, `integrator`, `delay`, `saturation`, `deadzone`, `switch`, `step`, `sine`, `mux`, `demux`), and architecture/FSM node kinds.
  - Already round-trips invisible single-line JSON comments (`% @diagram-doc: {...}` and `% @doc <id>: {...}`) in `.tikz` files.
- `packages/editor-ui` — React 18 + Zustand + Vite + KaTeX + Lucide SVG canvas editor ([`App.tsx`](../packages/editor-ui/src/App.tsx), [`editorStore.ts`](../packages/editor-ui/src/store/editorStore.ts), [`Inspector.tsx`](../packages/editor-ui/src/components/Inspector.tsx), [`Drawers.tsx`](../packages/editor-ui/src/components/Drawers.tsx), [`hostBridge.ts`](../packages/editor-ui/src/bridge/hostBridge.ts)).
- `packages/node-services` — Host-side services (`texPreview.ts`, `figureIndexer.ts`, `preamble.ts`) shared across Electron, VS Code, and MCP.
- `packages/electron-app` ([`main.ts`](../packages/electron-app/src/main.ts)), `packages/vscode-ext` ([`customEditor.ts`](../packages/vscode-ext/src/customEditor.ts)), `packages/mcp-server` ([`index.ts`](../packages/mcp-server/src/index.ts)).
- **Key Benchmark Example**: [`examples/5g-fmcw-radar-transceiver.tikz`](../examples/5g-fmcw-radar-transceiver.tikz) — Real 5 GHz FMCW homodyne radar transceiver containing two LOs (`1-1.5 GHz` + `4.6 GHz`), `SIM-83+` TX upconverter (`mix1`, LO on `.south`), filters, attenuators, driver/PA, 4-port directional coupler (`cpl1` tapping TX to RX LO), TX & RX antennas (`ant1`, `ant2`), flipped RX LNA (`amp3` with `xscale=-1` and arrowless wires), RX homodyne mixer (`mix2`, LO on `.north`), LPF, baseband amp, $s$-domain filter `K1`, `ADC`, and `MCU`.

### Local Environment Notes

- **OS / Shell**: Windows, PowerShell 5.1.
- **Python**: Python `3.13.1` is installed at `C:\Users\Nikita\AppData\Local\Programs\Python\Python313\python.exe` (and `py` launcher at `C:\Windows\py.exe`). **Pitfall**: `python3` on `PATH` resolves to the Microsoft Store `WindowsApps\python3.exe` stub — always prefer repo `.venv\Scripts\python.exe`, then `TIKZ_SIM_PYTHON`, then `python` (never `python3` first on Windows). `uv` is not installed; use standard `python -m venv` + `pip`.

---

## 2. Locked-In Design Decisions (Do Not Re-Ask)

1. **In-Place Extension & `.tikz` Single Source of Truth**:
   - Extend `tikz-visual-editor` directly.
   - Store simulation configuration in invisible `% @diagram-sim: {...}` and `% @sim <id>: {...}` single-line JSON comments in `.tikz` files (identical parsing/emitting pattern to `% @diagram-doc` / `% @doc`), keeping every `.tikz` file 100% valid LaTeX.
2. **Local Python Simulation Engine (Warm Worker)**:
   - Implement the engine in a repo-local Python package `packages/sim-python` (`pyproject.toml`, `.venv`, `numpy`, `scipy`, `scikit-rf`, `pytest`).
   - Do **not** build full-wave EM simulation.
   - Spawn and manage it from `packages/node-services/src/simWorker.ts` as a **persistent warm NDJSON JSON-RPC worker over stdio** so `numpy`/`scipy`/`scikit-rf` stay loaded across Electron, VS Code, and MCP calls.
3. **RF Solver Paradigm**:
   - **Spectral Tone & Spur-Tracking Behavioral Engine** (Spectrasys / AWR VSS style) **coupled with a Full N-Port S-Parameter Wave Solver (`scikit-rf`) everywhere** (modeling $S_{11}/S_{12}/S_{21}/S_{22}$ reflections, standing waves, mismatch ripple, and reverse isolation across all blocks).
4. **Full RF Physics Scope**:
   - **Nonlinearity (Datasheet-first)**: Smooth Rapp/Saleh AM-AM & AM-PM compression driven by total multi-tone incident RMS power (capturing blocker desensitization), plus harmonics & intermodulation calibrated from datasheet `Gain`, `P1dB`, `Psat`, `OIP2`, `OIP3` up to configurable max harmonic/IM orders and power floor cutoff.
   - **Mixers**: Explicit `rf`/`lo`/`if` ports, Mini-Circuits-style $M \times N$ spur tables (or `IIP2`/`IIP3`), LO drive sensitivity, `LO-RF` / `LO-IF` / `RF-IF` port isolation inside the 3-port $S$-matrix, and image rejection (plus optional I/Q imbalance).
   - **Phase Noise & Coherent Tracking**: Piecewise `(offset_Hz, dBc/Hz)` masks, CSV import, or Leeson parameters; residual amp/mixer phase noise; reciprocal mixing of off-channel blockers; **coherent source-ID tracking** `(source_id, harmonic_mult, group_delay_s)` enabling homodyne/FMCW range-correlation phase-noise cancellation $4\sin^2(\pi f_{\text{off}} \Delta\tau)$.
   - **Thermal Noise**: Bosma noise-wave correlation matrices ($\mathbf{C}_s = kT(\mathbf{I}-\mathbf{S}\mathbf{S}^\dagger)$ for passive blocks + active noise waves from datasheet `NF` / optional $F_{\min}, \Gamma_{\text{opt}}, R_n$) propagated through $(\mathbf{I}-\mathbf{\Gamma}\mathbf{S})^{-1}$ for mismatch-aware cascaded NF, SNR, and MDS. Mixers convert noise from both $f_{LO} \pm f_{IF}$ to the IF, so probe SNR includes image noise; the cascade table is the classical Friis budget and does not. Cascade totals follow the signal path and restart at each source and RX antenna.
   - **Filters & S-Parameters**: Analytical Butterworth / Chebyshev / Elliptic / Bessel filter synthesis (`scipy.signal`) with passive-consistent return loss, alongside Touchstone `.s1p`/`.s2p`/`.s3p`/`.s4p` files referenced by relative path in `% @sim`.
   - **ADC / DAC Mixed-Signal**: Nyquist zone folding/aliasing (`aliased (NZ k)` provenance), quantization + aperture-jitter noise floor (`ENOB`, `SFDR`), full-scale clipping detection, FFT capture length (`fftSize` samples; warns if it outlasts the chirp ramp), and DAC $\text{sinc}(f/f_s)$ image roll-off.
   - **Wireless / Radar TX→Target→RX Channel Links**: Named links in `% @diagram-sim` between TX and RX `antenna` nodes supporting Friis free-space path loss and radar point targets `(range_m, rcs_m2, velocity_mps)` computing radar-equation loss, round-trip delay $\tau = 2R/c$ and Doppler shift $f_d = 2v/\lambda$ ($v > 0$ = closing) while preserving coherent source lineage. Each tone arrives at $f_{\text{tx}} - S\tau + f_d$, with $S$ that tone's own slope.
   - **Antenna Isolation**: A link with `mode: "isolation"`, `isolationDb` and `distanceM` leaks every TX tone into RX, `isolationDb` below the TX port. It is a port-to-port figure, flat over frequency, with antenna gains already included. It drives LNA/mixer compression and reciprocal mixing like any other tone, but the cascade budget keeps following the wanted link.
   - **FMCW Chirps**: Defined once, on the source (`params.chirp: { startHz, stopHz, rampS, idleS?, startDelayS?, shape?, syncTo? }`, part defaults merged with node overrides key by key; `chirp: null` turns a part's chirp off). Slope is derived, never stored. Every downstream tone's slope is $\sum_k m_k S_k$ over its source lineage, so mixers, multipliers and several independent chirps need no extra settings. All chirps are evaluated at one common `snapshotS`; if unset, that is when the first connected chirp crosses its nominal `freqHz` (mid-ramp otherwise). `lo_chirp` sweeps step that time in seconds. Known limit: delay inside cables and blocks shifts phase and phase-noise correlation, but does not add its own $S\tau$ beat offset; only wireless links do.
   - **Sweeps**: Single operating point, Frequency sweep, $P_{\text{in}}\text{-vs-}P_{\text{out}}$ compression/IP3 sweep, 2-tone IMD test, and LO/Chirp tuning sweep.
5. **Strict Explicit Port-Role Assignment**:
   - Multi-port simulated blocks **must** have explicit manual port-role assignments (`rf`/`lo`/`if`, `in`/`out`, `in`/`thru`/`cpl`/`iso`, `p1`/`p2`/`p3`, etc.) stored in `% @sim`.
   - **Never silently guess** port roles from arrow directions or block geometry/rotation/flip; fail validation cleanly with per-node/port diagnostics until assigned.
   - Unconnected ports default to matched $50\,\Omega$ termination (configurable to open, short, or custom $Z$).
6. **Parts Library, Custom Python Blocks & MCP**:
   - Create a `parts-library/` folder with starter RF parts (including `mixers/minicircuits-sim-83-plus.json`), `part.schema.json`, `s-params/` conventions, and **`DATASHEET_TO_PART.md`** giving an LLM exact step-by-step instructions and validation commands to turn a datasheet into a part JSON file.
   - Support relative Touchstone/CSV paths and a **custom Python block plugin hook** (`customPy: { file, callable, params }`).
   - Expose MCP tools (`sim_validate`, `sim_run`, `sim_set_block`, `sim_assign_ports`, `sim_list_parts`, `sim_validate_part`) in `packages/mcp-server`.
7. **UI / UX**:
   - Dedicated **Simulation Mode** toggle in `TopToolbar` + Python worker status indicator.
   - Canvas overlays in Simulation Mode: port-role badges (`RF`, `LO`, `IF`, etc.), red error highlights on unassigned ports, optional inline stage metric/warning badges (`COMP`, `CLIP`, `VSWR`), and click-to-probe wires/ports (with multi-probe pinning).
   - Inspector Simulation tab: explicit Port Role Mapper, `parts-library/` Part Picker, parameter overrides, Touchstone/custom-`.py` selectors, and global `% @diagram-sim` sweep & radar-link editors.
   - Expandable **Simulation Bottom Drawer** in `Drawers.tsx` with interactive JS plots fed by JSON from Python: Spectrum Analyzer (color-coded spur stems, noise floor, provenance hover, $\Delta f/\Delta\text{dBc}$ markers), Phase Noise $L(f)$ (+ integrated jitter), Cascade Budget Table & Waterfall, S-Parameters/VSWR, Sweeps, and sortable Spur Table.
8. **Multi-Domain Pluggable Foundation**:
   - Implement a generic `SimDomain` registry in Python and namespaced `% @diagram-sim` / `% @sim` schemas (`activeDomain: 'rf' | 'control' | 'flowchart'`, entity `domain: 'rf' | 'control' | 'flowchart' | 'bridge'`) so **Phase 2 (Control Systems)** — LTI Bode/Nyquist/Root-Locus + nonlinear ODE + LaTeX `$G(s)$`/`$H(z)$` label parsing — and **Phase 3 (Flowcharts)** — deferred until RF & Control are solid — drop in cleanly without breaking schemas.

---

## 3. Execution Roadmap & Verification Criteria

### Milestone 1 — Core Schema, Warm Python Worker, `parts-library/`, & RF Physics Engine

1. **`packages/tikz-core`**:
   - Add `src/simModel.ts` (TypeScript types, JSON schema helpers, and explicit port-role validator).
   - Extend `lexer.ts`, `parser.ts`, `emitter.ts`, and `model.ts` to round-trip `% @diagram-sim` and `% @sim <id>`.
   - Add Vitest unit tests verifying lossless TikZ round-tripping and strict port-role validation.
2. **`parts-library/`**:
   - Create `part.schema.json`, `DATASHEET_TO_PART.md`, `s-params/README.md`, and starter parts (`minicircuits-sim-83-plus.json`, 5 GHz LNA/PA, LPF/BPF, 10 dB coupler, fixed attenuator, PLL/VCO, 12-bit 40 MSPS ADC).
3. **`packages/sim-python`**:
   - Create `pyproject.toml`, bootstrap `.venv` using `C:\Users\Nikita\AppData\Local\Programs\Python\Python313\python.exe`, install `numpy`, `scipy`, `scikit-rf`, `pytest`.
   - Implement `worker.py` (NDJSON JSON-RPC over stdio), `domain_registry.py`, `parts_loader.py` (including custom `.py` block hook), and `domains/rf/` (coupled N-port `scikit-rf` S-parameter wave solver, nonlinear amp compression/harmonics/IMD, $M \times N$ mixer + isolation, Bosma noise waves, coherent phase noise/range correlation/reciprocal mixing, analytical filters + Touchstone, ADC/DAC, wireless/radar channel links, sweeps).
   - Write comprehensive `pytest` analytical verification benchmarks (Friis NF, Bosma mismatched NF, S-param standing-wave ripple, $P_{1\text{dB}}$ & $+3\,\text{dB}/\text{dB}$ OIP3 slope, mixer $M \times N$ spurs, reciprocal mixing, homodyne $4\sin^2(\pi f_{\text{off}}\tau)$ cancellation, ADC Nyquist folding, and an end-to-end simulation of [`examples/5g-fmcw-radar-transceiver.tikz`](../examples/5g-fmcw-radar-transceiver.tikz)).
4. **`packages/node-services`**:
   - Add `src/simWorker.ts` managing the warm Python child process and export it from `src/index.ts`.
   - Add Node integration test exercising `simWorker` end-to-end.

### Milestone 2 — Workbench Simulation Mode, Port Role Mapper & Interactive Plots

1. Wire simulation messages through `packages/editor-ui/src/bridge/hostBridge.ts`, `packages/electron-app/src/main.ts`, and `packages/vscode-ext/src/customEditor.ts`.
2. Add simulation Zustand state slice, Simulation Mode toggle in `TopToolbar`, canvas port-role/warning badges and click-to-probe interaction in `TikzCanvas.tsx`.
3. Build Inspector Simulation tab (explicit Port Role Mapper, Part Picker, overrides, Touchstone/custom-`.py` selectors, global sweeps & radar links).
4. Build interactive JS plots in the new `Simulate` tab of `Drawers.tsx` (Spectrum Analyzer with provenance hover & delta markers, Phase Noise $L(f)$, Cascade Budget Table & Waterfall, S-Parameters/VSWR, Sweeps, Spur Table).
5. Verify with `npm run build && npm test` and live Electron testing on `examples/5g-fmcw-radar-transceiver.tikz`.

### Milestone 3 — MCP Simulation Tools & LLM Co-Design Loop

1. Add MCP tools & CLI subcommands in `packages/mcp-server/src/index.ts`: `sim_validate`, `sim_run`, `sim_set_block`, `sim_assign_ports`, `sim_list_parts`, `sim_validate_part`.
2. Optionally surface RF simulation specs & cascade summaries in `packages/tikz-core/src/llmExplainer.ts`.
3. Verify with an end-to-end MCP/CLI workflow test (validate part → assign ports → run sim → inspect compression/spurs).

---

## 4. Open Implementation Details (Implementer's Discretion)

- **JS Charting Library**: Choose a lightweight, interactive, dark/light-themeable option for `packages/editor-ui` (e.g., `uPlot`, `ECharts`, or purpose-built SVG/Canvas RF plots for crisp stem spectra & dual delta cursors) keeping bundle size reasonable for the VS Code webview.
- **Radar Example Copy vs In-Place**: Decide whether to annotate [`examples/5g-fmcw-radar-transceiver.tikz`](../examples/5g-fmcw-radar-transceiver.tikz) directly with `% @diagram-sim` / `% @sim` comments (since they are invisible in LaTeX) or also keep an annotated RF test fixture in `examples/`.
