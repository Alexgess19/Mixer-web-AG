/**
 * Utilidades de rejilla musical (snap, ancla, construcción desde BPM).
 * El análisis completo vive en djBeatGrid.js → analyzeBeatGrid().
 */
import { analyzeEventBasedBeatGrid, eventBeatGridToMusicalGrid } from './djBeatTracker.js';

export const BEATS_PER_BAR = 4;
const MIN_ANALYZE_SEC = 2;

/**
 * @typedef {object} MusicalBeatGrid
 * @property {number[]} times
 * @property {number[]} beatInBar
 * @property {boolean[]} isDownbeat
 * @property {number[]} barNumber
 * @property {number} anchorSec
 * @property {number} beatSec
 * @property {number} barSec
 */

/**
 * Fallback legacy (solo si el tracker por eventos falla).
 * @returns {{ bpm: number, confidence: number, onsetsSec: number[], downbeatAnchorSec: number, grid: MusicalBeatGrid } | null}
 */
export function legacyBeatGridFallback(buffer, opts = {}) {
    return analyzeMusicalBeatGridLegacy(buffer, opts);
}

export function detectRhythmTransients(buffer, opts = {}) {
    if (!buffer) return [];
    const trimStart = Math.max(0, opts.trimStart ?? 0);
    const trimEnd = opts.trimEnd != null
        ? Math.min(buffer.duration, opts.trimEnd)
        : buffer.duration;
    if (trimEnd - trimStart < 0.12) return [];

    const event = analyzeEventBasedBeatGrid(buffer, {
        trimStart,
        trimEnd,
        maxAnalyzeSec: opts.maxAnalyzeSec ?? 90
    });
    if (event?.onsetsSec?.length) return event.onsetsSec;
    return [];
}

export function analyzeMusicalBeatGrid(buffer, opts = {}) {
    const trimStart = Math.max(0, opts.trimStart ?? 0);
    const trimEnd = opts.trimEnd != null
        ? Math.min(buffer.duration, opts.trimEnd)
        : buffer.duration;
    if (!buffer || trimEnd - trimStart < MIN_ANALYZE_SEC) return null;

    const event = analyzeEventBasedBeatGrid(buffer, {
        ...opts,
        trimStart,
        trimEnd,
        refineWindowMs: opts.refineWindowMs ?? 50
    });
    if (event?.beats?.length) {
        const grid = eventBeatGridToMusicalGrid(event, trimStart, trimEnd);
        return {
            bpm: event.bpm,
            confidence: event.confidence,
            onsetsSec: event.onsetsSec,
            downbeatAnchorSec: event.downbeatAnchorSec,
            grid
        };
    }

    return analyzeMusicalBeatGridLegacy(buffer, opts);
}

function analyzeMusicalBeatGridLegacy(buffer, opts = {}) {
    if (!buffer) return null;
    const trimStart = Math.max(0, opts.trimStart ?? 0);
    const trimEnd = opts.trimEnd != null
        ? Math.min(buffer.duration, opts.trimEnd)
        : buffer.duration;
    if (trimEnd - trimStart < MIN_ANALYZE_SEC) return null;

    const bpm = opts.fallbackBpm ?? 128;
    const beatSec = 60 / bpm;
    const anchor = detectDownbeatAnchor([], null, beatSec, trimStart, trimEnd);
    return {
        bpm,
        confidence: 0.08,
        onsetsSec: [],
        downbeatAnchorSec: anchor,
        grid: buildBeatGridFromAnchor(anchor, beatSec, trimStart, trimEnd, [])
    };
}

export function buildBeatGridFromAnchor(anchorSec, beatSec, trimStart, trimEnd, onsetsSec = []) {
    const times = [];
    const beatInBar = [];
    const isDownbeat = [];
    const barNumber = [];
    const beats = [];
    if (!Number.isFinite(anchorSec) || !beatSec || trimEnd <= trimStart) {
        return {
            times,
            beatInBar,
            isDownbeat,
            barNumber,
            anchorSec,
            beatSec,
            barSec: 0,
            beats
        };
    }

    const startN = Math.ceil((trimStart - anchorSec - 0.001) / beatSec);
    const endN = Math.floor((trimEnd - anchorSec + 0.001) / beatSec);
    const snapWindow = Math.max(0.035, beatSec * 0.18);

    for (let n = startN; n <= endN && beats.length < 16384; n++) {
        const theoretical = anchorSec + n * beatSec;
        const t = snapTimeToNearestOnset(theoretical, onsetsSec, snapWindow);
        if (t < trimStart - 0.001 || t > trimEnd + 0.001) continue;
        const inBar = ((n % BEATS_PER_BAR) + BEATS_PER_BAR) % BEATS_PER_BAR;
        const beat = inBar + 1;
        const bar = Math.floor(n / BEATS_PER_BAR) + 1;
        const down = inBar === 0;
        times.push(t);
        beatInBar.push(beat);
        isDownbeat.push(down);
        barNumber.push(bar);
        beats.push({ time: t, beat, bar, isDownbeat: down });
    }

    return {
        times,
        beatInBar,
        isDownbeat,
        barNumber,
        anchorSec,
        beatSec,
        barSec: beatSec * BEATS_PER_BAR,
        beats
    };
}

export function detectDownbeatAnchor(onsetsSec = [], strengths = null, beatSec, trimStart = 0, trimEnd = Infinity) {
    if (!beatSec) return trimStart;
    const beatsPerBar = BEATS_PER_BAR;
    if (!onsetsSec?.length) return trimStart;

    const barSec = beatSec * beatsPerBar;
    let bestAnchor = Math.max(trimStart, onsetsSec[0]);
    let bestScore = -Infinity;
    const steps = Math.max(96, Math.ceil(barSec / 0.0025));

    for (let i = 0; i <= steps; i++) {
        const phaseAnchor = trimStart + (i / steps) * barSec;
        let score = 0;
        for (const onset of onsetsSec) {
            if (onset < trimStart - 0.01 || onset > trimEnd + 0.01) continue;
            const phase = (onset - phaseAnchor) / beatSec;
            const nearest = Math.round(phase);
            const residue = Math.abs(phase - nearest);
            if (residue > 0.18) continue;
            const inBar = ((nearest % beatsPerBar) + beatsPerBar) % beatsPerBar;
            const weight = inBar === 0 ? 2.2 : (inBar === 2 ? 0.55 : 0.28);
            const strength = strengths?.get?.(Math.round(onset * 1000) / 1000) ?? 0.6;
            score += weight * strength * (1 - residue / 0.18);
        }
        if (score > bestScore) {
            bestScore = score;
            bestAnchor = phaseAnchor;
        }
    }

    return Math.max(trimStart, Math.min(trimEnd, bestAnchor));
}

export function findBestBarAnchor(onsetsSec = [], beatSec, trimStart = 0, trimEnd = Infinity) {
    return detectDownbeatAnchor(onsetsSec, null, beatSec, trimStart, trimEnd);
}

function snapTimeToNearestOnset(timeSec, onsetsSec = [], maxShiftSec = 0.04) {
    let best = timeSec;
    let bestD = maxShiftSec;
    for (const onset of onsetsSec) {
        const d = Math.abs(onset - timeSec);
        if (d < bestD) {
            best = onset;
            bestD = d;
        }
    }
    return best;
}
