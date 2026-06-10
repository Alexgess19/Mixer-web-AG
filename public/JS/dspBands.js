/**
 * Separación ligera por bandas para waveform/editor y beat tracking.
 * Mantiene la firma del antiguo módulo pero evita depender del master roto.
 */

function lowPass(signal, sampleRate, cutoffHz) {
    const out = new Float32Array(signal.length);
    if (!signal?.length || sampleRate <= 0 || cutoffHz <= 0) return out;
    const dt = 1 / sampleRate;
    const rc = 1 / (2 * Math.PI * cutoffHz);
    const alpha = dt / (rc + dt);
    let y = 0;
    for (let i = 0; i < signal.length; i++) {
        y += alpha * (signal[i] - y);
        out[i] = y;
    }
    return out;
}

function subtractSignals(a, b) {
    const len = Math.min(a.length, b.length);
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) out[i] = a[i] - b[i];
    return out;
}

function peakNormalizeBands(...bands) {
    let peak = 0;
    for (const band of bands) {
        for (let i = 0; i < band.length; i++) {
            peak = Math.max(peak, Math.abs(band[i]));
        }
    }
    if (peak < 1e-9) return;
    for (const band of bands) {
        for (let i = 0; i < band.length; i++) {
            band[i] /= peak;
        }
    }
}

/**
 * Bandas visuales low / mid / high para waveform y análisis legacy.
 * @param {Float32Array} samples
 * @param {number} sampleRate
 */
export function splitThreeBands(samples, sampleRate) {
    const low = lowPass(samples, sampleRate, 220);
    const lowMid = lowPass(samples, sampleRate, 2400);
    const mid = subtractSignals(lowMid, low);
    const high = subtractSignals(samples, lowMid);
    peakNormalizeBands(low, mid, high);
    return { low, mid, high };
}

/**
 * Bandas orientadas a DJ beat tracking.
 * kick: bombo / graves, mid: caja-cuerpo, high: hats/transientes.
 * @param {Float32Array} samples
 * @param {number} sampleRate
 */
export function splitDjBands(samples, sampleRate) {
    const kick = lowPass(samples, sampleRate, 280);
    const kickAndMid = lowPass(samples, sampleRate, 2200);
    const mid = subtractSignals(kickAndMid, kick);
    const high = subtractSignals(samples, kickAndMid);
    peakNormalizeBands(kick, mid, high);
    return { kick, mid, high };
}
