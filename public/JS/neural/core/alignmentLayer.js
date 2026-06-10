import { HOP_SIZE } from './featureExtractor.js';
import { getBpmAtTime } from './tempoModel.js';

export function createPhaseLock(baseOffset = 0) {
    return {
        baseOffset,
        offset: baseOffset,
        drift: 0,
        confidence: 0
    };
}

export function updatePhaseLock(phase, beatError, matchWeight = 1) {
    phase.drift += beatError * 0.01 * matchWeight;
    phase.offset = phase.baseOffset + phase.drift;
    phase.confidence = phase.confidence * 0.95 + matchWeight * 0.05;
}

export function findDownbeatPhase(beats, tempoMap, kickFlux, sampleRate) {
    const avgBpm =
        tempoMap?.length
            ? tempoMap.reduce((s, t) => s + t.bpm, 0) / tempoMap.length
            : 120;
    const beatInterval = 60 / avgBpm;
    const times = beats.map((b) => b.time);

    let bestBase = 0;
    let bestScore = -Infinity;

    for (let offset = 0; offset < beatInterval; offset += 0.05) {
        let score = 0;
        for (let i = 0; i < times.length; i++) {
            const expected = offset + i * beatInterval;
            const dist = Math.abs(times[i] - expected);
            const idx = Math.floor((expected * sampleRate) / HOP_SIZE);
            const w = kickFlux[idx] || 0;
            score += w * Math.exp(-dist * 10);
        }
        if (score > bestScore) {
            bestScore = score;
            bestBase = offset;
        }
    }

    const fineStart = Math.max(0, bestBase - 0.05);
    const fineEnd = Math.min(beatInterval, bestBase + 0.05);
    for (let offset = fineStart; offset <= fineEnd; offset += 0.005) {
        let score = 0;
        for (let i = 0; i < times.length; i++) {
            const expected = offset + i * beatInterval;
            const dist = Math.abs(times[i] - expected);
            const idx = Math.floor((expected * sampleRate) / HOP_SIZE);
            const w = kickFlux[idx] || 0;
            score += w * Math.exp(-dist * 10);
        }
        if (score > bestScore) {
            bestScore = score;
            bestBase = offset;
        }
    }

    const phase = createPhaseLock(bestBase);
    phase.confidence = Math.min(1, bestScore / Math.max(1, times.length));
    return phase;
}

function nearestBeat(beats, timeSec, maxDist) {
    let best = null;
    let minD = Infinity;
    for (const b of beats) {
        const d = Math.abs(b.time - timeSec);
        if (d < minD) {
            minD = d;
            best = b;
        }
    }
    return minD <= maxDist ? best : null;
}

/**
 * Grid elástico: alpha = confidence del onset en cada beat.
 */
export function buildElasticGrid(beats, phase, tempoMap, onset, duration, sampleRate) {
    if (!beats.length) return [];

    const grid = [];
    let beatIndex = 0;
    let t = phase.offset;
    const minInterval = 60 / 180;
    const maxBeats = Math.ceil(duration / minInterval) + 16;

    while (t < duration && beatIndex < maxBeats) {
        const bpm = getBpmAtTime(tempoMap, t);
        const interval = 60 / bpm;
        const frame = Math.floor((t * sampleRate) / HOP_SIZE);
        const alpha = Math.min(
            1,
            Math.max(0, (onset[frame] || 0) * 2)
        );

        const detected = nearestBeat(beats, t, interval * 0.4);
        const detectedTime = detected?.time ?? t;
        const expected = t;

        const beatError = detectedTime - expected;
        updatePhaseLock(phase, beatError, detected?.confidence ?? 0.3);

        const corrected =
            expected * (1 - alpha) + detectedTime * alpha;

        grid.push({
            time: corrected,
            expected,
            detected: detectedTime,
            alpha,
            confidence: detected?.confidence ?? alpha * 0.5,
            bpm
        });

        t += interval;
        beatIndex++;
    }

    return grid;
}

export function elasticGridToBeatGrid(elasticGrid) {
    let beatNumber = 1;
    let measure = 1;
    return elasticGrid.map((g) => {
        const entry = {
            time: g.time,
            beat: beatNumber,
            measure,
            confidence: g.confidence,
            alpha: g.alpha
        };
        beatNumber++;
        if (beatNumber > 4) {
            beatNumber = 1;
            measure++;
        }
        return entry;
    });
}

export function computeGroove(beats, beatGrid) {
    if (!beats.length || !beatGrid.length) return 0;
    let total = 0;
    let n = 0;
    for (const g of beatGrid) {
        let closest = Infinity;
        for (const b of beats) {
            closest = Math.min(closest, Math.abs(b.time - g.time));
        }
        if (closest < 0.15) {
            total += closest;
            n++;
        }
    }
    if (!n) return 0;
    return Math.max(0, 100 - (total / n) * 1000);
}
