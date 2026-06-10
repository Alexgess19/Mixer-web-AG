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