import { splitThreeBands } from './dspBands.js';

/** Energía combinada igual que la waveform por bandas (picos visibles en el canvas). */
export function buildVisualRhythmSignal(samples, sampleRate) {
    const { low, mid, high } = splitThreeBands(samples, sampleRate);
    const out = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
        out[i] =
            Math.abs(low[i]) * 0.42 +
            Math.abs(mid[i]) * 0.38 +
            Math.abs(high[i]) * 0.20;
    }
    return out;
}

/**
 * Picos de energía en la señal visual (máximos locales, no ataques).
 * Alineado con lo que muestra el espectrograma del editor.
 * @param {Float32Array} signal
 * @param {number} sampleRate
 * @param {{ minGapSec?: number, thresholdRatio?: number, refineHalfSec?: number }} [opts]
 * @returns {{ times: number[], strengths: Map<number, number> }}
 */
export function detectVisualRhythmPeaks(signal, sampleRate, opts = {}) {
    const times = [];
    const strengths = new Map();
    if (!signal?.length || sampleRate <= 0) return { times, strengths };

    const minGapSec = opts.minGapSec ?? 0.09;
    const thresholdRatio = opts.thresholdRatio ?? 0.20;
    const refineHalfSec = opts.refineHalfSec ?? 0.020;
    const smoothRadius = Math.max(1, Math.floor(sampleRate * 0.004));
    const smooth = boxSmooth(signal, smoothRadius);

    let peak = 0;
    for (let i = 0; i < smooth.length; i++) peak = Math.max(peak, smooth[i]);
    if (peak < 1e-8) return { times, strengths };

    const threshold = peak * thresholdRatio;
    const candidates = [];
    for (let i = 1; i < smooth.length - 1; i++) {
        if (smooth[i] >= threshold && smooth[i] >= smooth[i - 1] && smooth[i] > smooth[i + 1]) {
            candidates.push(i);
        }
    }
    if (!candidates.length) return { times, strengths };

    candidates.sort((a, b) => smooth[b] - smooth[a]);
    const minGapSamples = minGapSec * sampleRate;
    const picked = [];
    for (const idx of candidates) {
        if (picked.some((p) => Math.abs(p - idx) < minGapSamples)) continue;
        picked.push(idx);
    }
    picked.sort((a, b) => a - b);

    const refineHalf = Math.max(1, Math.floor(sampleRate * refineHalfSec));
    for (const idx of picked) {
        let bestI = idx;
        let bestV = 0;
        for (let i = Math.max(0, idx - refineHalf); i <= Math.min(signal.length - 1, idx + refineHalf); i++) {
            const v = signal[i];
            if (v > bestV) {
                bestV = v;
                bestI = i;
            }
        }
        const t = bestI / sampleRate;
        const key = Math.round(t * 1000) / 1000;
        times.push(t);
        strengths.set(key, bestV / peak);
    }
    return { times, strengths };
}

function boxSmooth(signal, radius) {
    const out = new Float32Array(signal.length);
    for (let i = 0; i < signal.length; i++) {
        let sum = 0;
        let n = 0;
        for (let j = Math.max(0, i - radius); j <= Math.min(signal.length - 1, i + radius); j++) {
            sum += signal[j];
            n += 1;
        }
        out[i] = n ? sum / n : 0;
    }
    return out;
}

export { splitThreeBands };
