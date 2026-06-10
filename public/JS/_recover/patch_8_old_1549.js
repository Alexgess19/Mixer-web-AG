/**
 * Autocorrelación sobre tren de impulsos de onsets.
 * @returns {{ bpm: number, confidence: number }}
 */
export function estimateBpmFromOnsets(onsets, durationSec, opts = {}) {
    if (!onsets.length || durationSec < 2) {
        return { bpm: opts.fallbackBpm ?? 128, confidence: 0.1 };
    }

    const minLag = bpmToLagSec(MAX_BPM);
    const maxLag = bpmToLagSec(MIN_BPM);
    const step = 0.002;
    const bins = Math.ceil((maxLag - minLag) / step);

    /** @type {Float32Array} */
    const ac = new Float32Array(bins);
    const weights = onsets.map((o) => o.strength);

    for (let b = 0; b < bins; b++) {
        const lag = minLag + b * step;
        let sum = 0;
        let count = 0;
        for (let i = 0; i < onsets.length; i++) {
            for (let j = i + 1; j < onsets.length; j++) {
                const dt = onsets[j].time - onsets[i].time;
                const k = Math.round(dt / lag);
                if (k < 1 || k > 8) continue;
                const err = Math.abs(dt - k * lag);
                if (err < 0.025) {
                    sum += weights[i] * weights[j] * (1 - err / 0.025);
                    count++;
                }
            }
        }
        ac[b] = count > 0 ? sum / count : 0;
    }

    let peakB = 0;
    let peakV = 0;
    for (let b = 1; b < bins - 1; b++) {
        if (ac[b] > ac[b - 1] && ac[b] >= ac[b + 1] && ac[b] > peakV) {
            peakV = ac[b];
            peakB = b;
        }
    }

    const coarseLag = minLag + peakB * step;
    let bpm = lagSecToBpm(coarseLag);