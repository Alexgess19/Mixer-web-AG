export function beatGridCacheKey(buffer, trimStart, analyzeEnd, gridEnd = analyzeEnd) {
    if (!buffer) return '';
    const ch = buffer.numberOfChannels;
    const d0 = buffer.getChannelData(0);
    const n = d0.length;
    let sig = 0;
    const step = Math.max(1, Math.floor(n / 128));
    for (let i = 0; i < n; i += step) sig = (sig * 31 + Math.abs(d0[i] * 1000) | 0) >>> 0;
    return [
        'bg',
        PRO_BEAT_GRID_ENGINE_VERSION,
        buffer.sampleRate,
        buffer.duration.toFixed(3),
        ch,
        trimStart.toFixed(3),
        analyzeEnd.toFixed(3),
        gridEnd.toFixed(3),
        sig
    ].join('|');
}