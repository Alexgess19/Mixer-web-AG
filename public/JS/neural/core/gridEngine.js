import { HOP_SIZE } from './fftEngine.js';

function kickWeightAt(kickFlux, timeSec, sampleRate) {
    const idx = Math.floor((timeSec * sampleRate) / HOP_SIZE);
    return kickFlux[idx] || 0;
}

function scoreDownbeatOffset(offset, beats, beatInterval, kickFlux, sampleRate) {
    let score = 0;
    for (let i = 0; i < beats.length; i++) {
        const expected = offset + i * beatInterval;
        const dist = Math.abs(beats[i] - expected);
        const w = kickWeightAt(kickFlux, expected, sampleRate);
        score += w * Math.exp(-dist * 10);
    }
    return score;
}

export function findDownbeat(beats, bpm, kickFlux, sampleRate) {
    if (!beats.length || !bpm) return 0;

    const beatInterval = 60 / bpm;
    let bestOffset = 0;
    let bestScore = -Infinity;

    for (let offset = 0; offset < beatInterval; offset += 0.05) {
        const score = scoreDownbeatOffset(
            offset,
            beats,
            beatInterval,
            kickFlux,
            sampleRate
        );
        if (score > bestScore) {
            bestScore = score;
            bestOffset = offset;
        }
    }

    const fineStart = Math.max(0, bestOffset - 0.05);
    const fineEnd = Math.min(beatInterval, bestOffset + 0.05);

    for (let offset = fineStart; offset <= fineEnd; offset += 0.005) {
        const score = scoreDownbeatOffset(
            offset,
            beats,
            beatInterval,
            kickFlux,
            sampleRate
        );
        if (score > bestScore) {
            bestScore = score;
            bestOffset = offset;
        }
    }

    return bestOffset;
}

export function buildLockedGrid(beats, downbeat, bpm) {
    const interval = 60 / bpm;
    const grid = [];
    let phaseOffset = 0;

    for (let i = 0; i < beats.length; i++) {
        const expected = downbeat + i * interval + phaseOffset;
        const error = beats[i] - expected;
        phaseOffset = phaseOffset * 0.98 + error * 0.02;
        const corrected = beats[i] * 0.2 + expected * 0.8;
        grid.push(corrected);
    }

    return grid;
}

export function lockedGridToBeatGrid(times) {
    const grid = [];
    let beatNumber = 1;
    let measure = 1;

    for (const time of times) {
        grid.push({ time, beat: beatNumber, measure });
        beatNumber++;
        if (beatNumber > 4) {
            beatNumber = 1;
            measure++;
        }
    }

    return grid;
}

export function computeGroove(trackedBeats, beatGrid) {
    if (trackedBeats.length < 4 || !beatGrid.length) return null;

    let totalError = 0;
    let matches = 0;

    for (const beat of beatGrid) {
        let closest = Infinity;
        for (const t of trackedBeats) {
            closest = Math.min(closest, Math.abs(t - beat.time));
        }
        if (closest < 0.12) {
            totalError += closest;
            matches++;
        }
    }

    if (!matches) return 0;
    return Math.max(0, 100 - (totalError / matches) * 1000);
}

export function estimateTimeSignature(groove) {
    if (groove < 40) return 'Posible 6/8';
    if (groove < 60) return 'Posible 3/4';
    return '4/4';
}
