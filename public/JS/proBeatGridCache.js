import { PRO_BEAT_GRID_ENGINE_VERSION } from './proBeatGridEngine.js';

/**
 * Caché en memoria de análisis beat grid (invalida con PRO_BEAT_GRID_ENGINE_VERSION).
 */

/** @type {Map<string, object>} */
const cache = new Map();
const MAX_ENTRIES = 48;

export function beatGridCacheKey(buffer, trimStart, analyzeEnd, gridEnd = analyzeEnd) {
    if (!buffer) return '';
    const ch = buffer.numberOfChannels ?? 0;
    const d0 = typeof buffer.getChannelData === 'function'
        ? buffer.getChannelData(0)
        : new Float32Array(0);
    const n = d0.length;
    let sig = 0;
    const step = Math.max(1, Math.floor(n / 128));
    for (let i = 0; i < n; i += step) {
        sig = (sig * 31 + (Math.abs((d0[i] ?? 0) * 1000) | 0)) >>> 0;
    }
    return [
        'bg',
        PRO_BEAT_GRID_ENGINE_VERSION,
        buffer.sampleRate ?? 0,
        (buffer.duration ?? 0).toFixed(3),
        ch,
        trimStart.toFixed(3),
        analyzeEnd.toFixed(3),
        gridEnd.toFixed(3),
        sig
    ].join('|');
}

export function getCachedBeatGridAnalysis(key) {
    return cache.get(key) ?? null;
}

export function setCachedBeatGridAnalysis(key, result) {
    if (!key || !result) return;
    if (cache.size >= MAX_ENTRIES) {
        const first = cache.keys().next().value;
        if (first != null) cache.delete(first);
    }
    cache.set(key, result);
}

export function clearBeatGridCache() {
    cache.clear();
}
