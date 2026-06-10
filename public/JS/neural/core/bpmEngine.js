import { HOP_SIZE } from './fftEngine.js';

function foldBpm(bpm) {
    let b = bpm;
    while (b < 70) b *= 2;
    while (b > 140) b /= 2;
    return b;
}

function penalizeBpm(bpm) {
    if (bpm < 60 || bpm > 180) return 0.25;
    if (bpm < 70 || bpm > 150) return 0.7;
    return 1;
}

function weightedAverage(candidates) {
    let sum = 0;
    let wSum = 0;
    for (const { value, weight } of candidates) {
        if (value == null || !Number.isFinite(value)) continue;
        const w = weight * penalizeBpm(value);
        sum += value * w;
        wSum += w;
    }
    return wSum > 0 ? Math.round(sum / wSum) : 120;
}

export function estimateBPMFromBeatSpacing(beats) {
    if (beats.length < 2) return null;

    const intervals = [];
    for (let i = 1; i < beats.length; i++) {
        const dt = beats[i] - beats[i - 1];
        if (dt > 0.2 && dt < 2.5) intervals.push(dt);
    }
    if (!intervals.length) return null;

    intervals.sort((a, b) => a - b);
    return Math.round(foldBpm(60 / intervals[Math.floor(intervals.length / 2)]));
}

export function estimateBPMFromAutocorr(onset, sampleRate) {
    if (!onset.length) return null;

    const maxLag = 200;
    const ac = new Float32Array(maxLag);

    for (let lag = 1; lag < maxLag; lag++) {
        let sum = 0;
        for (let i = 0; i < onset.length - lag; i++) {
            sum += onset[i] * onset[i + lag];
        }
        ac[lag] = sum;
    }

    let bestLag = 20;
    let bestVal = 0;
    for (let i = 20; i < maxLag; i++) {
        if (ac[i] > bestVal) {
            bestVal = ac[i];
            bestLag = i;
        }
    }

    const sec = (bestLag * HOP_SIZE) / sampleRate;
    return Math.round(foldBpm(60 / sec));
}

export function estimateBPMFromHistogram(beats) {
    if (beats.length < 5) return null;

    const histogram = {};
    for (let i = 0; i < beats.length; i++) {
        for (let j = i + 1; j < Math.min(i + 16, beats.length); j++) {
            const interval = beats[j] - beats[i];
            if (interval < 0.25 || interval > 2) continue;
            const bpm = Math.round(foldBpm(60 / interval));
            histogram[bpm] = (histogram[bpm] || 0) + 1;
        }
    }

    let best = null;
    let bestCount = 0;
    for (const [bpm, count] of Object.entries(histogram)) {
        if (count > bestCount) {
            bestCount = count;
            best = Number(bpm);
        }
    }
    return best;
}

export function estimateBPMFromOnsetDensity(onset, sampleRate) {
    const peaks = [];
    const m = onset.reduce((a, b) => a + b, 0) / (onset.length || 1);
    const thr = m * 2;
    for (let i = 1; i < onset.length - 1; i++) {
        if (onset[i] > thr && onset[i] > onset[i - 1] && onset[i] > onset[i + 1]) {
            peaks.push((i * HOP_SIZE) / sampleRate);
        }
    }
    return estimateBPMFromBeatSpacing(peaks);
}

export function estimateBPM(beats, onset, sampleRate) {
    const spacing = estimateBPMFromBeatSpacing(beats);
    const autocorr = estimateBPMFromAutocorr(onset, sampleRate);
    const histogram = estimateBPMFromHistogram(beats);
    const density = estimateBPMFromOnsetDensity(onset, sampleRate);

    return weightedAverage([
        { value: spacing, weight: 0.5 },
        { value: autocorr, weight: 0.3 },
        { value: histogram ?? density, weight: 0.2 }
    ]);
}
