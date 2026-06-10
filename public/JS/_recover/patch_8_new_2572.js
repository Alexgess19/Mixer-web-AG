/** BPM aproximado desde intervalos entre onsets consecutivos (robusto ante octavas). */
function bpmFromAdjacentIntervals(onsets) {
    /** @type {number[]} */
    const dts = [];
    for (let i = 1; i < onsets.length; i++) {
        const dt = onsets[i].time - onsets[i - 1].time;
        if (dt >= 0.22 && dt <= 1.25) dts.push(dt);
    }
    if (dts.length < 4) return null;
    dts.sort((a, b) => a - b);
    const med = dts[Math.floor(dts.length / 2)];
    return lagSecToBpm(med);
}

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
                    const w = weights[i] * weights[j] * (1 - err / 0.025);
                    sum += w * (j === i + 1 ? 2.5 : 1);
                    count += j === i + 1 ? 2.5 : 1;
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

    let bpm = lagSecToBpm(minLag + peakB * step);
    const intervalBpm = bpmFromAdjacentIntervals(onsets);
    if (intervalBpm) {
        const octaveMatch = [bpm, bpm * 2, bpm / 2, bpm * 1.5, bpm / 1.5]
            .filter((c) => c >= MIN_BPM && c <= MAX_BPM)
            .reduce((best, c) =>
                Math.abs(c - intervalBpm) < Math.abs(best - intervalBpm) ? c : best, bpm);
        if (Math.abs(octaveMatch - intervalBpm) < 6) bpm = octaveMatch;
        else if (Math.abs(bpm - intervalBpm) > 10) bpm = intervalBpm;
    }