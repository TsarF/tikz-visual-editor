"""ADC/DAC mixed-signal models: Nyquist folding, quantization + jitter noise floor, clipping, DAC sinc roll-off."""

from __future__ import annotations

import math
from typing import Any

import numpy as np

from .models import (
    Tone,
    combine_tones,
    db_to_lin_mag,
    dbm_to_wave_amp,
    watts_to_dbm,
)


def fold_nyquist_zone(freq_hz: float, fs_hz: float) -> tuple[float, int]:
    """Fold tone frequency into [0, fs/2] and return (folded_freq_hz, nyquist_zone_1_indexed)."""
    if fs_hz <= 0:
        return abs(freq_hz), 1
    f = abs(freq_hz)
    half_fs = fs_hz / 2.0
    zone_idx = int(math.floor(f / half_fs))  # 0-based
    nz = zone_idx + 1
    rem = f - zone_idx * half_fs
    folded = (half_fs - rem) if (zone_idx % 2 == 1) else rem
    return folded, nz


def process_adc(
    input_tones: list[Tone],
    params: dict[str, Any],
    floor_dbm: float = -150.0,
    node_id: str = "adc",
) -> tuple[list[Tone], dict[str, Any]]:
    """Apply ADC Nyquist folding, quantization + aperture-jitter SNR/noise floor, and full-scale clipping."""
    fs_hz = max(1.0, float(params.get("sampleRateHz", 40e6)))
    bits = max(1, int(params.get("bits", 12)))
    enob = float(params.get("enob", min(float(bits), 6.02 * bits / 6.02)))
    sfdr_db = float(params.get("sfdrDb", 76.0))
    fs_dbm = float(params.get("fullScaleDbm", 10.0))
    jitter_s = max(0.0, float(params.get("apertureJitterS", 150e-15)))

    p_tot_w = sum(t.power_w for t in input_tones)
    p_tot_dbm = watts_to_dbm(p_tot_w) if p_tot_w > 0 else -300.0
    clipped = p_tot_dbm > fs_dbm

    out_tones: list[Tone] = []
    f_dom = 1.0
    max_p = 0.0
    for t in input_tones:
        folded_f, nz = fold_nyquist_zone(t.freq_hz, fs_hz)
        if t.power_w > max_p:
            max_p = t.power_w
            f_dom = max(t.freq_hz, 1.0)
        prov = t.provenance
        cat = t.category
        if nz > 1:
            prov = f"{prov} aliased (NZ {nz})".strip()
            cat = "alias"
        out_tones.append(
            Tone(
                freq_hz=folded_f,
                wave=t.wave,
                category=cat,
                provenance=prov,
                lineage=t.lineage,
            )
        )

    # Quantization SNR from ENOB: SNR_q = 6.02*ENOB + 1.76
    snr_q_db = 6.02 * enob + 1.76
    # Aperture jitter SNR limit: SNR_j = -20*log10(2*pi*f_in*t_j)
    snr_j_db = -20.0 * math.log10(max(2.0 * math.pi * f_dom * jitter_s, 1e-12)) if jitter_s > 0 else 200.0
    eff_snr_db = -10.0 * math.log10(10.0 ** (-snr_q_db / 10.0) + 10.0 ** (-snr_j_db / 10.0))
    noise_floor_total_dbm = fs_dbm - eff_snr_db
    noise_floor_dbm_hz = noise_floor_total_dbm - 10.0 * math.log10(fs_hz / 2.0)

    # Optional SFDR spur if clipped or near full scale
    if clipped and len(out_tones) > 0:
        clip_spur_dbm = fs_dbm - max(12.0, sfdr_db * 0.4)
        if clip_spur_dbm >= floor_dbm:
            f_clip, _ = fold_nyquist_zone(3.0 * out_tones[0].freq_hz, fs_hz)
            out_tones.append(
                Tone(
                    freq_hz=f_clip,
                    wave=dbm_to_wave_amp(clip_spur_dbm),
                    category="harmonic",
                    provenance=f"{node_id} CLIP spur",
                )
            )

    metrics = {
        "sampleRateHz": fs_hz,
        "bits": bits,
        "enob": enob,
        "sfdrDb": sfdr_db,
        "fullScaleDbm": fs_dbm,
        "fullScaleCounts": float(2 ** (bits - 1)),
        "pInTotalDbm": p_tot_dbm,
        "snrQuantDb": snr_q_db,
        "snrJitterDb": snr_j_db,
        "effectiveSnrDb": eff_snr_db,
        "noiseFloorDbmHz": noise_floor_dbm_hz,
        "clipped": clipped,
        "headroomDb": fs_dbm - p_tot_dbm,
    }
    return combine_tones(out_tones, floor_dbm=floor_dbm), metrics


def compute_adc_fft(
    input_tones: list[Tone],
    params: dict[str, Any],
    input_noise_dbm_hz: float | None = None,
    fft_size: int | None = None,
) -> dict[str, Any]:
    """
    Synthesize sampled time-domain ADC input, add pre-quantizer noise (ENOB + jitter + upstream Bosma thermal noise),
    quantize/saturate to signed integer ADC codes, apply a Hann window, and compute single-sided FFT magnitude
    in peak ADC counts.
    """
    fs_hz = max(1.0, float(params.get("sampleRateHz", 40e6)))
    bits = max(1, min(int(params.get("bits", 12)), 24))
    enob = float(params.get("enob", float(bits)))
    fs_dbm = float(params.get("fullScaleDbm", 10.0))
    jitter_s = max(0.0, float(params.get("apertureJitterS", 150e-15)))

    raw_n = int(params.get("fftSize", fft_size or 4096))
    # Clamp to [256, 16384] and round to nearest power of 2
    n_clamped = max(256, min(raw_n, 16384))
    n_fft = 1 << int(round(math.log2(n_clamped)))

    full_scale_counts = float(2 ** (bits - 1))
    t = np.arange(n_fft, dtype=np.float64) / fs_hz
    x_analog = np.zeros(n_fft, dtype=np.float64)

    f_dom = 1.0
    max_p = 0.0
    p_tot_w = sum(ti.power_w for ti in input_tones)
    clipped_rms = (watts_to_dbm(p_tot_w) > fs_dbm) if p_tot_w > 0 else False

    for ti in input_tones:
        folded_f, nz = fold_nyquist_zone(ti.freq_hz, fs_hz)
        if ti.power_w > max_p:
            max_p = ti.power_w
            f_dom = max(ti.freq_hz, 1.0)
        amp_counts = full_scale_counts * (10.0 ** ((ti.power_dbm - fs_dbm) / 20.0))
        phase = float(np.angle(ti.wave))
        if nz % 2 == 0:
            phase = -phase
        x_analog += amp_counts * np.cos(2.0 * math.pi * folded_f * t + phase)

    # Pre-quantizer RMS noise in ADC counts (deterministic RNG so sweeps/reruns don't jitter)
    rng = np.random.default_rng(42)
    fs_rms_counts = full_scale_counts / math.sqrt(2.0)

    # ADC ENOB + aperture jitter noise variance (subtract ideal rounding variance 1/12)
    snr_q_db = 6.02 * enob + 1.76
    snr_j_db = -20.0 * math.log10(max(2.0 * math.pi * f_dom * jitter_s, 1e-12)) if jitter_s > 0 else 200.0
    eff_snr_db = -10.0 * math.log10(10.0 ** (-snr_q_db / 10.0) + 10.0 ** (-snr_j_db / 10.0))
    adc_noise_var = max(0.0, (fs_rms_counts ** 2) * (10.0 ** (-eff_snr_db / 10.0)) - (1.0 / 12.0))

    # Upstream Bosma analog thermal noise integrated over Nyquist bandwidth [0, fs/2]
    upstream_var = 0.0
    if input_noise_dbm_hz is not None and input_noise_dbm_hz > -250.0:
        in_noise_total_dbm = input_noise_dbm_hz + 10.0 * math.log10(fs_hz / 2.0)
        upstream_var = (fs_rms_counts ** 2) * (10.0 ** ((in_noise_total_dbm - fs_dbm) / 10.0))

    total_noise_std = math.sqrt(max(0.0, adc_noise_var + upstream_var))
    if total_noise_std > 0.0:
        x_analog += rng.normal(0.0, total_noise_std, size=n_fft)

    clipped_time = bool(np.any(x_analog > (full_scale_counts - 1.0)) or np.any(x_analog < -full_scale_counts))
    x_q = np.clip(np.round(x_analog), -full_scale_counts, full_scale_counts - 1.0)

    # Hann window normalized for exact single-sided peak ADC counts
    win = np.hanning(n_fft)
    cg = float(np.mean(win))
    spec = np.abs(np.fft.rfft(x_q * win))
    counts = (2.0 * spec) / (n_fft * max(cg, 1e-12))
    counts[0] /= 2.0
    if n_fft % 2 == 0 and len(counts) > 1:
        counts[-1] /= 2.0

    freqs = np.fft.rfftfreq(n_fft, d=1.0 / fs_hz)
    if len(counts) > 1:
        peak_idx = 1 + int(np.argmax(counts[1:]))
        peak_counts = float(counts[peak_idx])
        peak_freq_hz = float(freqs[peak_idx])
        noise_floor_counts = float(np.median(counts[1:]))
    else:
        peak_counts = float(counts[0])
        peak_freq_hz = 0.0
        noise_floor_counts = 0.0

    return {
        "fftSize": n_fft,
        "sampleRateHz": fs_hz,
        "bits": bits,
        "enob": enob,
        "fullScaleCounts": full_scale_counts,
        "fullScaleDbm": fs_dbm,
        "window": "hann",
        "binWidthHz": fs_hz / n_fft,
        "clipped": bool(clipped_time or clipped_rms),
        "peakCounts": peak_counts,
        "peakFreqHz": peak_freq_hz,
        "noiseFloorCounts": noise_floor_counts,
        "freqsHz": [float(f) for f in freqs],
        "counts": [float(c) for c in counts],
    }


def process_dac(
    input_tones: list[Tone],
    params: dict[str, Any],
    floor_dbm: float = -150.0,
    node_id: str = "dac",
) -> tuple[list[Tone], dict[str, Any]]:
    """Apply DAC sinc(f/fs) aperture roll-off and Nyquist image generation."""
    fs_hz = max(1.0, float(params.get("sampleRateHz", 100e6)))
    n_images = max(0, min(int(params.get("images", 2)), 4))
    out_tones: list[Tone] = []

    for t in input_tones:
        x = t.freq_hz / fs_hz
        sinc_mag = abs(math.sin(math.pi * x) / (math.pi * x)) if x > 1e-9 else 1.0
        out_tones.append(
            Tone(
                freq_hz=t.freq_hz,
                wave=t.wave * sinc_mag,
                category=t.category,
                provenance=t.provenance,
                lineage=t.lineage,
            )
        )
        for k in range(1, n_images + 1):
            for f_img in (abs(k * fs_hz - t.freq_hz), k * fs_hz + t.freq_hz):
                xi = f_img / fs_hz
                s_img = abs(math.sin(math.pi * xi) / (math.pi * xi)) if xi > 1e-9 else 1.0
                w_img = t.wave * s_img
                if watts_to_dbm(abs(w_img) ** 2) >= floor_dbm:
                    out_tones.append(
                        Tone(
                            freq_hz=f_img,
                            wave=w_img,
                            category="image",
                            provenance=f"{node_id} image (k={k})",
                            lineage=t.lineage,
                        )
                    )

    return combine_tones(out_tones, floor_dbm=floor_dbm), {"sampleRateHz": fs_hz}
