function beatTimeAtGridIndex(n, firstDownbeat, bpm, tempoCurve, dynamicTempo, trimStart) {
    if (n === 0) return firstDownbeat;
    if (!dynamicTempo || !tempoCurve?.length) {
        return firstDownbeat + n * (60 / bpm);
    }
    let t = firstDownbeat;
    for (let i = 0; i < n; i++) {
        const localBpm = localBpmAt(tempoCurve, Math.max(0, t - trimStart), bpm);
        t += 60 / localBpm;
    }
    return t;
}

/**
 * Grid 4/4 estricto: índice entero n → compás siempre 4 tiempos entre downbeats.
 * Snap local ±10/20/30 ms a onsets espectrales (PCM, no waveform visual).
 */
export function buildDynamicBeatGrid({
    firstDownbeat,
    bpm,
    trimStart,
    trimEnd,
    onsets,
    tempoCurve,
    dynamicTempo = false,
    globalOffset = 0
}) {
    const globalBeatSec = 60 / bpm;
    const startN = Math.ceil((trimStart - firstDownbeat - 0.001) / globalBeatSec);
    const endN = Math.floor((trimEnd - firstDownbeat + 0.001) / globalBeatSec);
    const beats = [];

    for (let n = startN; n <= endN && beats.length < 16384; n++) {
        const theoretical = beatTimeAtGridIndex(
            n,
            firstDownbeat,
            bpm,
            tempoCurve,
            dynamicTempo,
            trimStart
        );
        const beatTime = snapBeatToOnsets(theoretical, onsets, globalBeatSec);
        const beatInBar = ((n % BEATS_PER_BAR) + BEATS_PER_BAR) % BEATS_PER_BAR;
        const beatNumber = beatInBar + 1;
        const measureNumber = Math.floor(n / BEATS_PER_BAR) + 1;
        const isDownbeat = beatInBar === 0;

        const onsetHit = nearestOnset(beatTime, onsets, 0.04);
        const strength = onsetHit?.strength ?? 0.3;

        if (beatTime >= trimStart - 0.001 && beatTime <= trimEnd + 0.001) {
            beats.push({
                time: beatTime + globalOffset,
                beat: beatNumber,
                measure: measureNumber,
                beatNumber,
                measureNumber,
                bar: measureNumber,
                isDownbeat,
                strength,
                bpm: dynamicTempo ? localBpmAt(tempoCurve, beatTime - trimStart, bpm) : bpm,
                gridIndex: n
            });
        }
    }

    return beats;
}