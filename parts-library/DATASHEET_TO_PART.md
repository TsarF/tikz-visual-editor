# Datasheet → RF Part JSON Guide (LLM Instructions)

Use this guide to convert any RF component datasheet PDF (Mini-Circuits, Analog Devices, Qorvo, TI, RF-Lambda, etc.) into a validated Visual TikZ Studio part JSON file under `parts-library/<category>/<id>.json`.

## 1. File Location & Naming

- Directory by category:
  - `sources/` — LOs, VCOs, PLL/VCOs, FMCW chirp generators
  - `amps/` — LNAs, drivers, PAs, VGAs, baseband/IF amps
  - `mixers/` — Double-balanced, I/Q, image-reject mixers
  - `filters/` — LPF, BPF, HPF, BSF (analytical or Touchstone)
  - `couplers/` — Directional couplers
  - `splitters/` — Power splitters / combiners
  - `attenuators/` — Fixed or variable attenuators
  - `antennas/` — Antennas
  - `adcs/` / `dacs/` — Mixed-signal converters
  - `s-params/` — Touchstone `.s1p`/`.s2p`/`.s3p`/`.s4p` files
- File name: lowercase kebab-case matching `id` (e.g. `minicircuits-sim-83-plus.json`).

## 2. Unit & Sign Conventions

| Field | Unit | Sign / Convention |
| :--- | :--- | :--- |
| Frequencies (`freqHz`, `cutoffHz`, `fLowHz`, `fHighHz`, `sampleRateHz`) | **Hz** | Always Hz (e.g. `5.8e9`, not `5.8 GHz`). |
| Power (`powerDbm`, `p1dbOutDbm`, `p1dbInDbm`, `psatDbm`, `oip2Dbm`, `oip3Dbm`, `iip2Dbm`, `iip3Dbm`, `fullScaleDbm`) | **dBm** | Always dBm. |
| Gain / Loss / Attenuation / Isolation / NF | **dB** | `gainDb` positive for gain; `lossDb`/`conversionLossDb`/`attenuationDb`/`isolationDb`/`returnLossDb` **positive** magnitudes! |
| S-parameters (`s11Db`, `s22Db`, `s12Db`) | **dB** | **Negative** values for passive match/isolation (e.g. `s11Db: -14` means 14 dB return loss). |
| Phase noise mask (`phaseNoise`) | `[[offsetHz, dBcPerHz], ...]` | Sorted ascending by `offsetHz`; `dBcPerHz` negative (e.g. `[10000, -95]`). |
| Delay / Jitter | **seconds** | e.g. `150e-15` for 150 fs RMS aperture jitter. |
| Impedance (`z0Ohm`, `rnOhm`) | **Ω** | Usually `50`. |

## 3. Category-Specific Parameter Schemas

### `amp`
```json
{
  "gainDb": 18.0,
  "nfDb": 1.4,
  "p1dbOutDbm": 14.0,
  "psatDbm": 16.0,
  "oip3Dbm": 28.0,
  "oip2Dbm": 40.0,
  "amPmDegPerDb": 1.5,
  "s11Db": -14.0,
  "s22Db": -15.0,
  "s12Db": -32.0,
  "rappP": 2.5,
  "noiseParams": {
    "fMinDb": 1.1,
    "gammaOptMag": 0.28,
    "gammaOptDeg": 145.0,
    "rnOhm": 12.0
  }
}
```
Note: `noiseParams` is optional; when provided, the Bosma noise-wave solver computes exact mismatch-dependent $F(\Gamma_s)$.

### `mixer`
```json
{
  "conversionLossDb": 6.5,
  "loDriveNominalDbm": 7.0,
  "loDriveMinDbm": 4.0,
  "loDriveMaxDbm": 13.0,
  "loDriveSensitivityDbPerDb": 0.5,
  "p1dbInDbm": 1.0,
  "iip3Dbm": 14.0,
  "iip2Dbm": 45.0,
  "nfDb": 7.0,
  "loToRfIsolationDb": 34.0,
  "loToIfIsolationDb": 28.0,
  "rfToIfIsolationDb": 25.0,
  "imageRejectionDb": 0.0,
  "rfReturnLossDb": 12.0,
  "loReturnLossDb": 12.0,
  "ifReturnLossDb": 14.0,
  "spurTable": {
    "description": "dBc relative to desired (1x1) IF at nominal RF & LO drive; keys are 'm,n' for |m*fRF +/- n*fLO|",
    "refRfDbm": -10.0,
    "entries": {
      "1,1": 0,
      "2,1": -52,
      "1,2": -40,
      "2,2": -60,
      "3,1": -55,
      "3,3": -64,
      "0,1": -28,
      "1,0": -25
    }
  }
}
```
**Converting Mini-Circuits spur tables**: Datasheets tabulate spurious levels as `-dBc` below desired IF (e.g., `60` dBc down → enter `-60` under `"m,n"`).

### `filter`
```json
{
  "filterType": "lowpass",
  "topology": "chebyshev1",
  "order": 5,
  "cutoffHz": 5.2e9,
  "rippleDb": 0.5,
  "insertionLossDb": 1.2,
  "returnLossDb": 15.0
}
```
For `bandpass` / `bandstop`, specify `fLowHz` and `fHighHz` instead of `cutoffHz`. Supported `topology` values: `butterworth`, `chebyshev1`, `chebyshev2`, `elliptic`, `bessel`.

### `source`
```json
{
  "freqHz": 1.25e9,
  "powerDbm": 7.0,
  "outputReturnLossDb": 14.0,
  "chirpBandwidthHz": 500e6,
  "chirpDurationS": 100e-6,
  "phaseNoise": [
    [1e3, -82],
    [10e3, -102],
    [100e3, -120],
    [1e6, -138],
    [10e6, -152]
  ]
}
```
Alternatively, supply `leeson: { f0Hz, qLoaded, noiseFloorDbcHz, flickerCornerHz, fDb }`.

### `coupler`
```json
{
  "couplingDb": 10.0,
  "insertionLossDb": 0.8,
  "directivityDb": 20.0,
  "returnLossDb": 18.0
}
```

### `attenuator`
```json
{
  "attenuationDb": 6.0,
  "returnLossDb": 22.0
}
```

### `adc`
```json
{
  "sampleRateHz": 40e6,
  "bits": 12,
  "enob": 10.8,
  "sfdrDb": 76.0,
  "fullScaleDbm": 10.0,
  "apertureJitterS": 150e-15,
  "inputReturnLossDb": 14.0
}
```

## 4. Validation Checklist & Commands

After creating a part JSON file, validate it using either the MCP tool `sim_validate_part` or CLI:

```bash
node packages/mcp-server/dist/index.js sim-validate-part parts-library/mixers/my-mixer.json
```

Verify:
1. No missing required fields (`id`, `name`, `category`, `ports`, `model`).
2. `id` matches the filename stem.
3. For amplifiers, `psatDbm >= p1dbOutDbm` and `oip3Dbm >= p1dbOutDbm`.
4. For mixers, `loToRfIsolationDb > 0`, `loToIfIsolationDb > 0`, and `conversionLossDb >= 0`.
5. If `sParams.touchstonePath` is set, the file exists under `parts-library/s-params/` and port count matches `sParams.portOrder.length`.
6. Check `provenance.notes` records exact datasheet revision and test condition (e.g., `Vdd=5V, 25C, LO=+7dBm`).
