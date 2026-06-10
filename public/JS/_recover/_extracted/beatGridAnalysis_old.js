/**
 * Pipeline: transientes → tempo (BPM) → downbeats → rejilla 4/4 completa.
 *
 * Correcciones aplicadas (2026-06):
 *  1. buildTransientEnvelope: ventana reducida 42 ms → 12 ms (captura ataques reales)
 *  2. buildTransientEnvelope: flux y peak separados; flux puro para onset, peak solo como guardia
 *  3. detectTransients: banda baja (< 280 Hz / kick drum) incluida como flujo adicional
 *  4. estimateRoughBpm: normalización de octava + desempate por error de rejilla
 *  5. refineAnchorFromOnsetResiduals: guardia |residual| < beatSec * 0.25 antes de aplicar
 *  6. buildBeatGridFromAnchor: snap dinámico proporcional a beatSec
 */
import { splitThreeBands } from './audioBands.js';
import { normalizeGrafemaBpm } from './grafemaModel.js';
import {
    analyzeEventBasedBeatGrid,
    eventBeatGridToMusicalGrid
} from './djBeatTracker.js';

export const BEATS_PER_BAR = 4;
const ANALYZE_SAMPLE_RATE = 11025;
const HOP_SEC = 0.01;
const MIN_ANALYZE_SEC = 2;
const MIN_CONFIDENCE = 0.07;

/**
 * @typedef {object} BeatGridResult
 * @property {number} bpm
 * @property {number} confidence
 * @property {number[]} onsetsSec
 * @property {number} downbeatAnchorSec
 * @property {MusicalBeatGrid} grid
 */

/**
 * @typedef {object} MusicalBeatGrid
 * @property {number[]} times segundos de fuente por pulso
 * @property {number[]} beatInBar 1–4 en cada time
 * @property {boolean[]} isDownbeat
 * @property {number[]} barNumber 1-based compás
 * @property {number} anchorSec downbeat de referencia
 * @property {number} beatSec
 * @property {number} barSec
 */

/**
 * Transientes rítmicos en segundos absolutos.
 * @param {AudioBuffer} buffer
 * @param {{ trimStart?: number, trimEnd?: number | null }} [opts]
 * @returns {number[]}
 */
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
    const transient = detectTransients(buffer, trimStart, trimEnd);
    return transient.onsetsRel.map((t) => trimStart + t);
}

/**
 * Análisis completo para un fragmento de AudioBuffer.
 * @param {AudioBuffer} buffer
 * @param {{ trimStart?: number, trimEnd?: number | null, maxAnalyzeSec?: number, minBpm?: number, maxBpm?: number }} [opts]
 * @returns {BeatGridResult | null}
 */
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

/** Fallback si el tracker por eventos no obtiene suficientes onsets. */
function analyzeMusicalBeatGridLegacy(buffer, opts = {}) {