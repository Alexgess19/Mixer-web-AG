    return onsets;
}

/**
 * Refina cada onset al ataque PCM (pico de energía) — el flux FFT suele ir 1–3 frames tarde.
 */
function refineOnsetsToPcmAttacks(samples, sampleRate, onsets, hopSec) {
    if (!onsets.length || !samples.length) return onsets;
    const lookBack = Math.max(0.025, hopSec * 2.2);
    const lookFwd = Math.min(0.012, hopSec * 0.6);

    return onsets.map((o) => {
        const center = Math.floor(o.time * sampleRate);
        const i0 = Math.max(0, Math.floor((o.time - lookBack) * sampleRate));
        const i1 = Math.min(samples.length - 1, Math.ceil((o.time + lookFwd) * sampleRate));
        let bestIdx = center;
        let bestE = 0;
        for (let i = i0; i <= i1; i++) {
            const e = samples[i] * samples[i];
            if (e > bestE) {
                bestE = e;
                bestIdx = i;
            }
        }
        return {
            ...o,
            time: bestIdx / sampleRate,
            strength: o.strength * (bestE > 1e-10 ? 1 : 0.85)
        };
    });
}

/** Puntuación de fase: beats alineados a onsets (penaliza marcas tardías). */
function scoreGridPhase(anchor, bpm, onsets, durationSec) {
    const beatSec = 60 / bpm;
    if (anchor < -0.05 || anchor >= durationSec) return -Infinity;

    let score = 0;
    let hits = 0;
    const win = beatSec * 0.16;
    const startN = Math.max(0, Math.ceil(-anchor / beatSec));
    const endN = Math.floor((durationSec - anchor) / beatSec);

    for (let n = startN; n <= endN && n < 640; n++) {
        const t = anchor + n * beatSec;
        let bestS = -1;
        for (const o of onsets) {
            const dt = o.time - t;
            if (Math.abs(dt) > win) continue;
            const earlyBonus = dt <= 0.008 ? 1.22 : dt > 0.035 ? 0.65 : 1;
            const s = o.strength * (1 - Math.abs(dt) / win) * earlyBonus;
            if (s > bestS) bestS = s;
        }
        if (bestS > 0) {
            score += bestS;
            hits++;
        }
    }
    return hits >= 5 ? score / hits : -Infinity;
}

/** Ajuste fino de fase del downbeat (±½ beat) maximizando coincidencia con onsets. */
function optimizeDownbeatPhase(anchor, bpm, onsets, durationSec) {
    const beatSec = 60 / bpm;
    const steps = Math.max(80, Math.ceil(beatSec / 0.0015));
    let best = anchor;
    let bestScore = scoreGridPhase(anchor, bpm, onsets, durationSec);

    for (let si = 0; si <= steps; si++) {
        const a = anchor - beatSec * 0.5 + (si / steps) * beatSec;
        const sc = scoreGridPhase(a, bpm, onsets, durationSec);
        if (sc > bestScore) {
            bestScore = sc;
            best = a;
        }
    }
    return best;
}

/** Desplazamiento global si hay consenso de fase (corrige offset sistemático). */
function consensusPhaseNudge(beats, onsets, bpm) {
    if (!beats.length || !onsets.length) return beats;
    const beatSec = 60 / bpm;
    const win = beatSec * 0.14;
    /** @type {number[]} */
    const deltas = [];

    for (const b of beats) {
        let bestDt = null;
        let bestS = -1;
        for (const o of onsets) {
            const dt = o.time - b.time;
            if (Math.abs(dt) > win) continue;
            const s = o.strength * (1 - Math.abs(dt) / win);
            if (s > bestS) {
                bestS = s;
                bestDt = dt;
            }
        }
        if (bestDt != null) deltas.push(bestDt);
    }

    if (deltas.length < 6) return beats;
    deltas.sort((a, b) => a - b);
    const med = deltas[Math.floor(deltas.length / 2)];
    if (Math.abs(med) < 0.002 || Math.abs(med) > beatSec * 0.38) return beats;

    return beats.map((b) => ({ ...b, time: b.time + med }));
}