import { HOP_SIZE } from './featureExtractor.js';

export function smooth(signal, size = 3) {
    const out = new Float32Array(signal.length);
    for (let i = 0; i < signal.length; i++) {
        let sum = 0;
        for (let j = -size; j <= size; j++) {
            sum += signal[i + j] || 0;
        }
        out[i] = sum / (size * 2 + 1);
    }
    return out;
}

function mean(signal) {
    if (!signal.length) return 0;
    return signal.reduce((a, b) => a + b, 0) / signal.length;
}

function stdDev(signal, avg) {
    if (!signal.length) return 0;
    const m = avg ?? mean(signal);
    const v = signal.reduce((s, x) => s + (x - m) ** 2, 0) / signal.length;
    return Math.sqrt(v);
}

function normalizeSignal(signal) {
    let max = 1e-9;
    for (const v of signal) if (v > max) max = v;
    return signal.map((v) => v / max);
}

export function buildOnsetFunction(kickFlux, snareFlux, hihatFlux) {
    const len = kickFlux.length;
    const raw = new Float32Array(len);

    for (let i = 0; i < len; i++) {
        const combined =
            Math.log1p(kickFlux[i] || 0) * 1.6 +
            Math.log1p(snareFlux[i] || 0) * 1.0 +
            Math.log1p(hihatFlux[i] || 0) * 0.6;
        raw[i] = combined;
    }

    const normalized = normalizeSignal(Array.from(raw));
    return smooth(normalized, 3);
}

export function detectPeaks(signal) {
    const peaks = [];
    const windowSize = 8;
    const m = mean(signal);
    const s = stdDev(signal, m);
    const threshold = m + 1.5 * s;

    if (signal.length < windowSize * 2 + 1) return peaks;

    for (let i = windowSize; i < signal.length - windowSize; i++) {
        let localMax = true;

        for (let j = -windowSize; j <= windowSize; j++) {
            if (j !== 0 && signal[i] < signal[i + j]) {
                localMax = false;
                break;
            }
        }

        if (localMax && signal[i] > threshold) {
            peaks.push(i);
        }
    }

    return peaks;
}

export function trackBeats(onsets) {
    const beatCandidates = [];

    for (let i = 0; i < onsets.length; i++) {
        let score = 0;
        for (let j = i + 1; j < i + 50 && j < onsets.length; j++) {
            const diff = j - i;
            score += onsets[j] / diff;
        }
        beatCandidates.push(score);
    }

    return beatCandidates;
}

export function extractBeatPath(onsets, sampleRate, hopSize = HOP_SIZE) {
    const candidates = trackBeats(onsets);
    const peaks = detectPeaks(onsets);
    if (!peaks.length) return [];

    const minSpacing = Math.max(1, Math.floor((0.28 * sampleRate) / hopSize));
    const scored = peaks.map((i) => ({
        i,
        s: candidates[i] * (onsets[i] || 0)
    }));
    scored.sort((a, b) => b.s - a.s);

    const picked = [];
    for (const { i } of scored) {
        if (picked.every((p) => Math.abs(p - i) >= minSpacing)) {
            picked.push(i);
        }
    }

    picked.sort((a, b) => a - b);
    return picked.map((i) => (i * hopSize) / sampleRate);
}

export function peakIndicesToTimes(indices, sampleRate, hopSize = HOP_SIZE) {
    return indices.map((i) => (i * hopSize) / sampleRate);
}
