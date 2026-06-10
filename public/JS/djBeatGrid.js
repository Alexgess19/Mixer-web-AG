/**
 * API unificada de Beat Grid — RadioCola Editor.
 * Motor de análisis: BeatModel neuronal (neural/analysis/beatModel.js).
 * El análisis espectral clásico (proBeatGridEngine) queda como fallback.
 */
import { BEATS_PER_BAR, buildBeatGridFromAnchor, legacyBeatGridFallback } from './beatGridAnalysis.js';
import {
    detectRhythmOnsetsFromBuffer,
    rebuildGridFromAnchor,
    PRO_BEAT_GRID_ENGINE_VERSION,
    beatsToVisualMarkers,
    analyzeProfessionalBeatGrid
} from './proBeatGridEngine.js';
import { analyzeProfessionalBeatGridAsync } from './proBeatGridClient.js';

export { PRO_BEAT_GRID_ENGINE_VERSION, beatsToVisualMarkers };

/** @deprecated use PRO_BEAT_GRID_ENGINE_VERSION */
export const BEAT_GRID_ANALYSIS_VERSION = PRO_BEAT_GRID_ENGINE_VERSION;

/** @typedef {{ time: number, beat: number, bar: number, isDownbeat: boolean, confidence?: number }} ProBeat */

/**
 * @typedef {object} ProBeatGrid
 * @property {number} bpm
 * @property {ProBeat[]} beats
 * @property {number} anchorSec
 * @property {number} beatSec
 * @property {number} beatsPerBar
 * @property {boolean} locked
 * @property {number} [confidence]
 * @property {number} [analysisVersion]
 * @property {number[]} [onsetsSec]
 * @property {object[]} [tempoCurve]
 * @property {object} [structure]
 * @property {number[]} [embedding]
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
 * analyzeBeatGrid — versión síncrona heredada.
 * Redirige al nuevo motor espectral.
 */
export function analyzeBeatGrid(buffer, opts = {}) {
    return analyzeProfessionalBeatGrid(buffer, opts);
}

export const analyzeProBeatGrid = analyzeBeatGrid;

/**
 * Análisis espectral asíncrono (Web Worker) para no congelar la UI.
 * @param {AudioBuffer} buffer
 * @param {object} [opts]
 * @returns {Promise<ProBeatGrid|null>}
 */
export async function analyzeBeatGridAsync(buffer, opts = {}) {
    if (!buffer) return null;
    const { trimStart, trimEnd } = normalizeTrim(buffer, opts);
    if (trimEnd - trimStart < MIN_ANALYZE_SEC) return null;

    try {
        const pro = await analyzeProfessionalBeatGridAsync(buffer, { ...opts, trimStart, trimEnd });
        return pro;
    } catch (err) {
        console.error('[djBeatGrid] Async analysis failed:', err);
        // Fallback al sistema legado en caso extremo
        const legacy = legacyBeatGridFallback(buffer, { ...opts, trimStart, trimEnd });
        if (!legacy?.grid) return null;
        return musicalGridToProBeatGrid(legacy.bpm, legacy.grid, {
            beatsPerBar: BEATS_PER_BAR,
            confidence: legacy.confidence,
            analysisVersion: PRO_BEAT_GRID_ENGINE_VERSION
        });
    }
}

/**
 * Onsets rítmicos (para compatibilidad con código que aún los pide por separado).
 */
export function getRhythmOnsetsForTrim(buffer, opts = {}) {
    if (!buffer) return [];
    const { trimStart, trimEnd } = normalizeTrim(buffer, opts);
    if (trimEnd - trimStart < 0.12) return [];
    const list = detectRhythmOnsetsFromBuffer(buffer, trimStart, trimEnd, {
        minGapSec: opts.beatSec ? opts.beatSec * 0.42 : 0.08
    });
    return list.map((o) => o.time);
}

export function musicalGridToProBeatGrid(bpm, grid, opts = {}) {
    const beatsPerBar = opts.beatsPerBar ?? BEATS_PER_BAR;
    const beats = (grid.times || []).map((time, i) => ({
        time,
        beat: grid.beatInBar?.[i] ?? 1,
        bar:  grid.barNumber?.[i] ?? 1,
        isDownbeat: !!(grid.isDownbeat?.[i] ?? (grid.beatInBar?.[i] === 1))
    }));
    const downbeat = beats.find((b) => b.isDownbeat);
    return {
        bpm,
        beats,
        anchorSec: downbeat?.time ?? grid.anchorSec ?? (beats[0]?.time ?? 0),
        beatSec:   grid.beatSec ?? (bpm ? 60 / bpm : 0),
        beatsPerBar,
        locked: !!opts.locked,
        confidence: opts.confidence,
        analysisVersion: opts.analysisVersion ?? PRO_BEAT_GRID_ENGINE_VERSION
    };
}

export function rebuildBeatGridFromAnchor(bpm, anchorSec, trimStart, trimEnd, onsetsSec = [], opts = {}) {
    const onsets = onsetsSec.map((t) => ({ time: t, strength: 0.75 }));
    const result = rebuildGridFromAnchor(anchorSec, bpm, trimStart, trimEnd, onsets, opts.tempoCurve ?? []);

    if (result?.beats?.length) {
        const beats = result.beats.map((b) => ({
            time: b.time,
            beat: b.beat ?? b.beatNumber ?? 1,
            bar:  b.bar ?? b.measure ?? 1,
            isDownbeat: !!b.isDownbeat,
            confidence: b.strength ?? 0.5
        }));
        const db = beats.find((b) => b.isDownbeat) ?? beats[0];
        return {
            bpm,
            beats,
            anchorSec: db?.time ?? anchorSec,
            beatSec: 60 / bpm,
            beatsPerBar: BEATS_PER_BAR,
            locked: !!opts.locked,
            confidence: opts.confidence ?? 0.85,
            analysisVersion: PRO_BEAT_GRID_ENGINE_VERSION
        };
    }

    const beatSec = 60 / bpm;
    const grid = buildBeatGridFromAnchor(anchorSec, beatSec, trimStart, trimEnd, onsetsSec);
    return musicalGridToProBeatGrid(bpm, grid, {
        beatsPerBar: BEATS_PER_BAR,
        locked: !!opts.locked,
        confidence: opts.confidence
    });
}

export const rebuildProBeatGridFromAnchor = rebuildBeatGridFromAnchor;

export function shiftDownbeatAndRebuild(pro, newAnchorSec, trimStart, trimEnd, onsetsSec = []) {
    if (pro.locked) return pro;
    return rebuildBeatGridFromAnchor(
        pro.bpm, newAnchorSec, trimStart, trimEnd, onsetsSec,
        { beatsPerBar: pro.beatsPerBar, locked: false, confidence: pro.confidence, tempoCurve: pro.tempoCurve }
    );
}

// ─── Canvas / serialización ──────────────────────────────────────────────────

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
    const times = [], beatInBar = [], isDownbeat = [], barNumber = [];
    for (const b of pro.beats) {
        times.push(b.time);
        beatInBar.push(b.beat);
        isDownbeat.push(b.isDownbeat);
        barNumber.push(b.bar);
    }
    return { times, beatInBar, isDownbeat, barNumber, anchorSec: pro.anchorSec, beatSec: pro.beatSec, barSec: pro.beatSec * pro.beatsPerBar, beats: pro.beats };
}

export function getBeatsInTimeRange(pro, rangeStart, rangeEnd) {
    if (!pro?.beats?.length) return [];
    return pro.beats.filter((b) => b.time >= rangeStart - 0.05 && b.time <= rangeEnd + 0.05);
}

export function findNearestDownbeat(pro, sourceSec, maxDistSec = 0.5) {
    if (!pro?.beats?.length) return null;
    let best = null, bestD = maxDistSec;
    for (const b of pro.beats) {
        if (!b.isDownbeat) continue;
        const d = Math.abs(b.time - sourceSec);
        if (d < bestD) { bestD = d; best = b; }
    }
    return best;
}

export function proBeatGridIsCurrent(pro, bpm, anchorSec) {
    if (!pro?.beats?.length) return false;
    if ((pro.analysisVersion ?? 0) < PRO_BEAT_GRID_ENGINE_VERSION) return false;
    const beatSec = pro.beatSec ?? (bpm ? 60 / bpm : 0);
    return Math.abs((pro.bpm ?? 0) - bpm) < 0.25
        && Math.abs((pro.anchorSec ?? 0) - (anchorSec ?? 0)) < beatSec * 0.2;
}

export function serializeProBeatGrid(pro) {
    if (!pro) return null;
    return {
        v: pro.analysisVersion ?? PRO_BEAT_GRID_ENGINE_VERSION,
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
            bar:  b.r,
            isDownbeat: !!b.d
        }))
    };
}
