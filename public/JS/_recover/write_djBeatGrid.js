/**
 * Motor unificado de BPM + beat grid (estilo VirtualDJ).
 * Punto único de entrada: analyzeBeatGrid, rebuildBeatGridFromAnchor, getRhythmOnsetsForTrim.
 */
import {
    BEATS_PER_BAR,
    buildBeatGridFromAnchor,
    legacyBeatGridFallback
} from './beatGridAnalysis.js';
import {
    analyzeEventBasedBeatGrid,
    eventBeatGridToMusicalGrid,
    rebuildEventBeatGridFromAnchor
} from './djBeatTracker.js';

/** Incrementar cuando cambie el algoritmo (invalida grids cacheados). */
export const BEAT_GRID_ANALYSIS_VERSION = 2;

/** @typedef {{ beatsPerBar: number, beatUnit?: number }} TimeSignature */

/** @typedef {{ time: number, beat: number, bar: number, isDownbeat: boolean, confidence?: number }} ProBeat */

/**
 * @typedef {object} ProBeatGrid
 * @property {number} bpm
 * @property {ProBeat[]} beats
 * @property {number} anchorSec — downbeat de referencia (beat 1)
 * @property {number} beatSec
 * @property {number} beatsPerBar
 * @property {boolean} locked
 * @property {number} [confidence]
 * @property {number} [analysisVersion]
 */

export const DEFAULT_TIME_SIGNATURE = Object.freeze({
    beatsPerBar: BEATS_PER_BAR,
    beatUnit: 4
});

const MIN_ANALYZE_SEC = 2;

function normalizeTrim(buffer, opts = {}) {
    const trimStart = Math.max(0, opts.trimStart ?? 0);
    const trimEnd = opts.trimEnd != null
        ? Math.min(buffer.duration, opts.trimEnd)
        : buffer.duration;
    return { trimStart, trimEnd };
}

/**
 * Convierte rejilla musical interna al formato ProBeatGrid.
 * @param {import('./beatGridAnalysis.js').MusicalBeatGrid} grid
 */
export function musicalGridToProBeatGrid(bpm, grid, opts = {}) {
    const beatsPerBar = opts.beatsPerBar ?? BEATS_PER_BAR;
    const beats = (grid.times || []).map((time, i) => ({
        time,
        beat: grid.beatInBar?.[i] ?? 1,
        bar: grid.barNumber?.[i] ?? 1,
        isDownbeat: !!(grid.isDownbeat?.[i] ?? (grid.beatInBar?.[i] === 1))
    }));
    const downbeat = beats.find((b) => b.isDownbeat);
    return {
        bpm,
        beats,
        anchorSec: downbeat?.time ?? grid.anchorSec ?? (beats[0]?.time ?? 0),
        beatSec: grid.beatSec ?? (bpm ? 60 / bpm : 0),
        beatsPerBar,
        locked: !!opts.locked,
        confidence: opts.confidence,
        analysisVersion: opts.analysisVersion ?? BEAT_GRID_ANALYSIS_VERSION
    };
}

function eventToProBeatGrid(event, trimStart, trimEnd, opts = {}) {
    const grid = eventBeatGridToMusicalGrid(event, trimStart, trimEnd);
    return musicalGridToProBeatGrid(event.bpm, grid, {
        beatsPerBar: opts.beatsPerBar ?? BEATS_PER_BAR,
        locked: !!opts.locked,
        confidence: event.confidence,
        analysisVersion: BEAT_GRID_ANALYSIS_VERSION
    });
}

function legacyToProBeatGrid(result, opts = {}) {
    return musicalGridToProBeatGrid(result.bpm, result.grid, {
        beatsPerBar: opts.beatsPerBar ?? BEATS_PER_BAR,
        locked: false,
        confidence: result.confidence,
        analysisVersion: BEAT_GRID_ANALYSIS_VERSION
    });
}

/**
 * Análisis unificado: picos visuales → BPM → rejilla 4/4 con beats reales.
 * @param {AudioBuffer} buffer
 * @param {{
 *   trimStart?: number,
 *   trimEnd?: number | null,
 *   maxAnalyzeSec?: number,
 *   minBpm?: number,
 *   maxBpm?: number,
 *   beatsPerBar?: number,
 *   refineWindowMs?: number
 * }} [opts]
 * @returns {(ProBeatGrid & { onsetsSec: number[], confidence: number }) | null}
 */
export function analyzeBeatGrid(buffer, opts = {}) {
    if (!buffer) return null;
    const { trimStart, trimEnd } = normalizeTrim(buffer, opts);
    if (trimEnd - trimStart < MIN_ANALYZE_SEC) return null;

    const event = analyzeEventBasedBeatGrid(buffer, {
        ...opts,
        trimStart,
        trimEnd,
        refineWindowMs: opts.refineWindowMs ?? 50
    });
    if (event?.beats?.length) {
        const pro = eventToProBeatGrid(event, trimStart, trimEnd, opts);
        return {
            ...pro,
            onsetsSec: event.onsetsSec,
            confidence: event.confidence
        };
    }

    const legacy = legacyBeatGridFallback(buffer, { ...opts, trimStart, trimEnd });
    if (!legacy?.grid) return null;
    const pro = legacyToProBeatGrid(legacy, opts);
    return {
        ...pro,
        onsetsSec: legacy.onsetsSec,
        confidence: legacy.confidence
    };
}

/** Alias de compatibilidad. */
export const analyzeProBeatGrid = analyzeBeatGrid;

/**
 * Onsets rítmicos (misma detección que analyzeBeatGrid).
 * @param {AudioBuffer} buffer
 * @param {{ trimStart?: number, trimEnd?: number | null, maxAnalyzeSec?: number }} [opts]
 * @returns {number[]}
 */
export function getRhythmOnsetsForTrim(buffer, opts = {}) {
    if (!buffer) return [];
    const { trimStart, trimEnd } = normalizeTrim(buffer, opts);
    if (trimEnd - trimStart < 0.12) return [];

    const event = analyzeEventBasedBeatGrid(buffer, {
        trimStart,
        trimEnd,
        maxAnalyzeSec: opts.maxAnalyzeSec ?? 90
    });
    if (event?.onsetsSec?.length) return event.onsetsSec;

    const legacy = legacyBeatGridFallback(buffer, { ...opts, trimStart, trimEnd });
    return legacy?.onsetsSec ?? [];
}

/**
 * Reconstruye la rejilla tras mover downbeat o cambiar BPM manualmente.
 * Usa el mismo pipeline de snap que el análisis inicial.
 */
export function rebuildBeatGridFromAnchor(
    bpm,
    anchorSec,
    trimStart,
    trimEnd,
    onsetsSec = [],
    opts = {}
) {
    const event = rebuildEventBeatGridFromAnchor(
        anchorSec,
        bpm,
        trimStart,
        trimEnd,
        onsetsSec,
        {
            beatsPerBar: opts.beatsPerBar ?? BEATS_PER_BAR,
            refineWindowMs: opts.refineWindowMs ?? 50
        }
    );
    if (event?.beats?.length) {
        const grid = eventBeatGridToMusicalGrid(event, trimStart, trimEnd);
        return musicalGridToProBeatGrid(bpm, grid, {
            beatsPerBar: opts.beatsPerBar ?? BEATS_PER_BAR,
            locked: !!opts.locked,
            confidence: opts.confidence ?? event.confidence,
            analysisVersion: BEAT_GRID_ANALYSIS_VERSION
        });
    }

    const beatSec = 60 / bpm;
    const grid = buildBeatGridFromAnchor(
        anchorSec,
        beatSec,
        trimStart,
        trimEnd,
        onsetsSec
    );
    return musicalGridToProBeatGrid(bpm, grid, {
        beatsPerBar: opts.beatsPerBar ?? BEATS_PER_BAR,
        locked: !!opts.locked,
        confidence: opts.confidence,
        analysisVersion: BEAT_GRID_ANALYSIS_VERSION
    });
}

/** Alias de compatibilidad. */
export const rebuildProBeatGridFromAnchor = rebuildBeatGridFromAnchor;

/**
 * Mueve el downbeat y recalcula la rejilla completa.
 */
export function shiftDownbeatAndRebuild(pro, newAnchorSec, trimStart, trimEnd, onsetsSec = []) {
    if (pro.locked) return pro;
    return rebuildBeatGridFromAnchor(
        pro.bpm,
        newAnchorSec,
        trimStart,
        trimEnd,
        onsetsSec,
        { beatsPerBar: pro.beatsPerBar, locked: false, confidence: pro.confidence }
    );
}

// ─── Canvas / modelo ─────────────────────────────────────────────────────────

export function beatTimeToCanvasX(beatTime, visibleStartTime, pixelsPerSecond) {
    return (beatTime - visibleStartTime) * pixelsPerSecond;
}

export function canvasXToBeatTime(canvasX, visibleStartTime, pixelsPerSecond) {
    if (pixelsPerSecond <= 0) return visibleStartTime;
    return visibleStartTime + canvasX / pixelsPerSecond;
}

export function getClipGridPixelsPerSecond(canvasWidth, visibleSpanSec) {
    if (visibleSpanSec <= 0) return 0;
    return canvasWidth / visibleSpanSec;
}

export function proBeatGridToMusicalGrid(pro) {
    const times = [];
    const beatInBar = [];
    const isDownbeat = [];
    const barNumber = [];
    for (const b of pro.beats) {
        times.push(b.time);
        beatInBar.push(b.beat);
        isDownbeat.push(b.isDownbeat);
        barNumber.push(b.bar);
    }
    return {
        times,
        beatInBar,
        isDownbeat,
        barNumber,
        anchorSec: pro.anchorSec,
        beatSec: pro.beatSec,
        barSec: pro.beatSec * pro.beatsPerBar,
        beats: pro.beats
    };
}

export function getBeatsInTimeRange(pro, rangeStart, rangeEnd) {
    if (!pro?.beats?.length) return [];
    return pro.beats.filter((b) => b.time >= rangeStart - 0.05 && b.time <= rangeEnd + 0.05);
}

export function findNearestDownbeat(pro, sourceSec, maxDistSec = 0.5) {
    if (!pro?.beats?.length) return null;
    let best = null;
    let bestD = maxDistSec;
    for (const b of pro.beats) {
        if (!b.isDownbeat) continue;
        const d = Math.abs(b.time - sourceSec);
        if (d < bestD) {
            bestD = d;
            best = b;
        }
    }
    return best;
}

export function proBeatGridIsCurrent(pro, bpm, anchorSec) {
    if (!pro?.beats?.length || pro.analysisVersion !== BEAT_GRID_ANALYSIS_VERSION) return false;
    const beatSec = pro.beatSec ?? (bpm ? 60 / bpm : 0);
    return Math.abs((pro.bpm ?? 0) - bpm) < 0.25
        && Math.abs((pro.anchorSec ?? 0) - (anchorSec ?? 0)) < beatSec * 0.2;
}

export function serializeProBeatGrid(pro) {
    if (!pro) return null;
    return {
        v: pro.analysisVersion ?? BEAT_GRID_ANALYSIS_VERSION,
        bpm: pro.bpm,
        anchorSec: pro.anchorSec,
        beatSec: pro.beatSec,
        beatsPerBar: pro.beatsPerBar,
        locked: pro.locked,
        beats: pro.beats.map((b) => ({
            t: Math.round(b.time * 1000) / 1000,
            b: b.beat,
            r: b.bar,
            d: b.isDownbeat ? 1 : 0
        }))
    };
}

export function deserializeProBeatGrid(data) {
    if (!data?.beats?.length) return null;
    return {
        bpm: data.bpm,
        anchorSec: data.anchorSec,
        beatSec: data.beatSec ?? 60 / data.bpm,
        beatsPerBar: data.beatsPerBar ?? BEATS_PER_BAR,
        locked: !!data.locked,
        analysisVersion: data.v ?? 1,
        beats: data.beats.map((b) => ({
            time: b.t,
            beat: b.b,
            bar: b.r,
            isDownbeat: !!b.d
        }))
    };
}
