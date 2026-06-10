/**
 * Utilidades de rejilla musical (snap, ancla, construcción desde BPM).
 * El análisis completo vive en djBeatGrid.js → analyzeBeatGrid().
 */
import { splitThreeBands } from './audioBands.js';
import { normalizeGrafemaBpm } from './grafemaModel.js';

export const BEATS_PER_BAR = 4;
const ANALYZE_SAMPLE_RATE = 11025;
const HOP_SEC = 0.01;
const MIN_ANALYZE_SEC = 2;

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
 * Fallback legacy (solo si el tracker por eventos falla).
 * @returns {{ bpm: number, confidence: number, onsetsSec: number[], downbeatAnchorSec: number, grid: MusicalBeatGrid } | null}
 */
export function legacyBeatGridFallback(buffer, opts = {}) {
    return analyzeMusicalBeatGridLegacy(buffer, opts);
}