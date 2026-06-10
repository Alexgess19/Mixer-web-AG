import { HOP_SIZE } from './featureExtractor.js';
import {
    buildOnsetFunction,
    detectPeaks,
    trackBeats
} from './onsetEngine.js';

function normalize01(v, max) {
    return max > 0 ? Math.min(1, v / max) : 0;
}

/**
 * Ritmo inferido: beats con confidence = onset × flux × consistencia.
 */
export function inferRhythm(stems, sampleRate) {
    const { kickFlux, snareFlux, hihatFlux } = stems;
    const onset = buildOnsetFunction(kickFlux, snareFlux, hihatFlux);
    const candidates = trackBeats(onset);
    const peaks = detectPeaks(onset);

    if (!peaks.length) return { onset, candidates, beats: [] };

    const minSpacing = Math.max(1, Math.floor((0.28 * sampleRate) / HOP_SIZE));
    let maxOnset = 1e-9;
    let maxFlux = 1e-9;
    let maxCand = 1e-9;

    for (const i of peaks) {
        maxOnset = Math.max(maxOnset, onset[i] || 0);
        maxFlux = Math.max(maxFlux, kickFlux[i] || 0);
        maxCand = Math.max(maxCand, candidates[i] || 0);
    }

    const scored = peaks.map((i) => {
        const onsetStrength = normalize01(onset[i], maxOnset);
        const spectralFlux = normalize01(kickFlux[i], maxFlux);
        const rhythmicConsistency = normalize01(candidates[i], maxCand);
        const confidence =
            onsetStrength * spectralFlux * (0.5 + rhythmicConsistency * 0.5);

        return {
            frame: i,
            time: (i * HOP_SIZE) / sampleRate,
            confidence,
            onsetStrength,
            spectralFlux,
            rhythmicConsistency
        };
    });

    scored.sort((a, b) => b.confidence - a.confidence);

    const picked = [];
    for (const beat of scored) {
        if (picked.every((p) => Math.abs(p.frame - beat.frame) >= minSpacing)) {
            picked.push(beat);
        }
    }

    picked.sort((a, b) => a.time - b.time);
    const beats = picked.filter((b) => b.confidence > 0.4);

    return { onset, candidates, beats };
}

export function confidenceAtFrame(onset, frame) {
    if (!onset?.length || frame < 0 || frame >= onset.length) return 0;
    let max = 1e-9;
    for (const v of onset) if (v > max) max = v;
    return Math.min(1, (onset[frame] || 0) / max);
}
