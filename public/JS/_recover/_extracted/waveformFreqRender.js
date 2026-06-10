    normalizeColumnPeaks(low, mid, high);
    return { low, mid, high };
}

/**
 * Tiempo (relativo al inicio del slice) del pico de energía visible en cada columna del canvas.
 * Usa la misma ponderación low/mid/high que el ojo ve en la waveform.
 * @returns {Float32Array} segundos desde el inicio del slice, uno por columna
 */
export function getVisualPeakTimesPerColumn(slice, sampleRate, width) {
    const w = Math.max(1, width);
    const bands = splitThreeBands(slice, sampleRate);
    const step = Math.max(1, Math.ceil(slice.length / w));
    const times = new Float32Array(w);

    for (let col = 0; col < w; col++) {
        const off = col * step;
        let bestI = off;
        let bestE = 0;
        for (let j = 0; j < step && off + j < slice.length; j++) {
            const li = off + j;
            const e =
                Math.abs(bands.low[li]) * 0.42 +
                Math.abs(bands.mid[li]) * 0.38 +
                Math.abs(bands.high[li]) * 0.20;
            if (e > bestE) {
                bestE = e;
                bestI = li;
            }
        }
        times[col] = bestI / sampleRate;
    }
    return times;
}

/**
 * Ajusta tiempos de beats al pico visible más cercano (solo para dibujo).
 * @param {Array<{ time: number, [key: string]: unknown }>} beats
 * @param {Float32Array} visualPeakTimesRel — por columna, segundos desde trimStart
 * @param {number} trimStart
 * @param {number} trimDur
 * @param {number} canvasWidth
 * @param {number} maxShiftSec
 */
export function snapBeatsToVisualPeaks(
    beats,
    visualPeakTimesRel,
    trimStart,
    trimDur,
    canvasWidth,
    maxShiftSec
) {
    if (!beats?.length || !visualPeakTimesRel?.length || trimDur <= 0 || canvasWidth <= 0) {
        return beats;
    }
    const w = visualPeakTimesRel.length;
    return beats.map((b) => {
        const rel = b.time - trimStart;
        const col = Math.max(0, Math.min(w - 1, Math.round((rel / trimDur) * canvasWidth)));
        let bestT = b.time;
        let bestD = maxShiftSec;
        for (let c = Math.max(0, col - 2); c <= Math.min(w - 1, col + 2); c++) {
            const peakRel = visualPeakTimesRel[c];
            const peakAbs = trimStart + peakRel;
            const d = Math.abs(peakAbs - b.time);
            if (d < bestD) {
                bestD = d;
                bestT = peakAbs;
            }
        }
        return bestT === b.time ? b : { ...b, time: bestT };
    });
}