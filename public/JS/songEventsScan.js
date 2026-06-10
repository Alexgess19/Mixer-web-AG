/**
 * Capa de estructura musical (intro / beat estable / drop).
 * Separa señal bruta (transientes) de anclas rítmicas válidas para el downbeat.
 *
 * Modelo VirtualDJ-style:
 *   1. Escanear zonas → 2. candidatos de ancla → 3. score local temprano → 4. grid
 */

export const BEATS_PER_BAR = 4;
export const LOCAL_SCORE_BARS = 12;

const INTRO_MAX_SEC = 32;
const EARLY_ANCHOR_RATIO = 0.38;
const DROP_MIN_BARS_FROM_START = 2;

/**
 * @typedef {'intro' | 'stableBeat' | 'drop' | 'body'} SongZoneKind
 */

/**
 * @typedef {object} SongZone
 * @property {SongZoneKind} kind
 * @property {number} start
 * @property {number} end
 * @property {number} [onsetDensity]
 * @property {number} [kickFluxMean]
 * @property {number} [ioiRegularity]
 */

/**
 * @typedef {object} AnchorCandidate
 * @property {number} time
 * @property {number} strength
 * @property {SongZoneKind} zone
 * @property {string} source
 */

/**
 * @typedef {object} SongEventsScan
 * @property {SongZone[]} zones
 * @property {AnchorCandidate[]} anchorCandidates
 * @property {{ time: number, strength: number }[]} scoringOnsets
 * @property {number} [stableBeatStart]
 * @property {number} [dropStart]
 * @property {number} [introEnd]
 */

/** Primer instante con energía rítmica sostenida (evita anclar en silencio/intro vacía). */
function detectAudibleContentStart(kickFlux, hopSec, onsets, durationSec) {
    if (kickFlux?.length > 8) {
        const introLen = Math.max(4, Math.floor(kickFlux.length * 0.08));
        const introMed = median(Array.from(kickFlux.slice(0, introLen)));
        const minRun = 3;
        let run = 0;

        for (let f = introLen; f < kickFlux.length; f++) {
            const e = kickFlux[f] ?? 0;
            if (e > introMed * 2.2 + 0.03) {
                run++;
                if (run >= minRun) return Math.max(0, (f - minRun + 1) * hopSec);
            } else {
                run = 0;
            }
        }
    }

    const p55 = percentile(onsets.map((o) => o.strength), 0.55);
    const strong = onsets.find((o) => o.time >= 0.4 && o.strength >= p55 * 0.9);
    if (strong) return Math.max(0, strong.time - hopSec * 2);

    return onsets[0]?.time ?? 0;
}

function kickAt(kickFlux, hopSec, timeSec) {
    const frame = Math.round(timeSec / hopSec);
    if (!kickFlux?.length || frame < 0 || frame >= kickFlux.length) return 0;
    let e = kickFlux[frame] ?? 0;
    if (frame > 0) e = Math.max(e, (kickFlux[frame - 1] ?? 0) * 0.85);
    if (frame + 1 < kickFlux.length) e = Math.max(e, (kickFlux[frame + 1] ?? 0) * 0.85);
    return e;
}

/** Ventanas de 1 compás: densidad de onsets, flux kick, regularidad IOI vs BPM. */
function computeBarFeatures(onsets, kickFlux, hopSec, bpm, durationSec) {
    const beatSec = 60 / bpm;
    const barSec = beatSec * BEATS_PER_BAR;
    const barCount = Math.max(1, Math.ceil(durationSec / barSec));
    /** @type {{ start: number, end: number, density: number, flux: number, regularity: number, onsetCount: number }[]} */
    const bars = [];

    for (let b = 0; b < barCount; b++) {
        const start = b * barSec;
        const end = Math.min(durationSec, start + barSec);
        const inBar = onsets.filter((o) => o.time >= start - 0.02 && o.time < end + 0.02);

        let fluxSum = 0;
        let fluxN = 0;
        for (let t = start; t < end; t += hopSec) {
            fluxSum += kickAt(kickFlux, hopSec, t);
            fluxN++;
        }
        const flux = fluxN ? fluxSum / fluxN : 0;
        const density = inBar.length / Math.max(0.05, end - start);

        /** @type {number[]} */
        const iois = [];
        for (let i = 1; i < inBar.length; i++) {
            const dt = inBar[i].time - inBar[i - 1].time;
            if (dt >= beatSec * 0.42 && dt <= beatSec * 2.4) iois.push(dt);
        }
        let regularity = 0;
        if (iois.length >= 2) {
            const med = iois.sort((a, b) => a - b)[Math.floor(iois.length / 2)];
            let varSum = 0;
            for (const dt of iois) varSum += (dt - med) ** 2;
            const cv = med > 1e-6 ? Math.sqrt(varSum / iois.length) / med : 1;
            regularity = Math.max(0, Math.min(1, 1 - cv * 6));
        }

        bars.push({
            start,
            end,
            density,
            flux,
            regularity,
            onsetCount: inBar.length
        });
    }

    return { bars, barSec, beatSec };
}

/**
 * Detecta intro, zona de beat estable y drop (pico energético tardío).
 * @param {{ time: number, strength: number }[]} onsets
 * @param {Float32Array} kickFlux
 * @param {number} hopSec
 * @param {number} bpm
 * @param {number} durationSec
 * @returns {SongEventsScan}
 */
export function scanSongEvents(onsets, kickFlux, hopSec, bpm, durationSec) {
    if (!onsets?.length || !bpm || durationSec < 1) {
        return {
            zones: [],
            anchorCandidates: [],
            scoringOnsets: onsets ?? []
        };
    }

    const { bars, barSec } = computeBarFeatures(onsets, kickFlux, hopSec, bpm, durationSec);
    const beatSec = 60 / bpm;

    const fluxVals = bars.map((b) => b.flux);
    const densVals = bars.map((b) => b.density);
    const densMed = median(densVals);

    let dropBarIdx = -1;
    let dropScore = -1;
    for (let i = DROP_MIN_BARS_FROM_START; i < bars.length; i++) {
        const b = bars[i];
        const combined = b.flux * 1.2 + b.density * 0.8 + b.regularity * 0.5;
        if (combined > dropScore) {
            dropScore = combined;
            dropBarIdx = i;
        }
    }

    let stableBarIdx = 0;
    for (let i = 0; i < bars.length; i++) {
        const b = bars[i];
        if (b.regularity >= 0.45 && b.onsetCount >= 2 && b.density >= densMed * 0.35) {
            stableBarIdx = i;
            break;
        }
    }

    const dropStart = dropBarIdx >= 0 ? bars[dropBarIdx].start : durationSec * 0.7;
    const stableBeatStart = bars[stableBarIdx]?.start ?? 0;
    const introEnd = Math.min(
        INTRO_MAX_SEC,
        stableBeatStart > 0.05 ? stableBeatStart : Math.min(dropStart * 0.85, durationSec * 0.22)
    );

    /** @type {SongZone[]} */
    const zones = [];
    if (introEnd > 0.08) {
        zones.push({
            kind: 'intro',
            start: 0,
            end: introEnd,
            onsetDensity: mean(bars.filter((b) => b.end <= introEnd).map((b) => b.density)),
            kickFluxMean: mean(bars.filter((b) => b.end <= introEnd).map((b) => b.flux))
        });
    }

    const stableEnd = Math.min(dropStart, durationSec);
    if (stableEnd > stableBeatStart + barSec * 0.5) {
        const stableBars = bars.filter((b) => b.start >= stableBeatStart && b.start < stableEnd);
        zones.push({
            kind: 'stableBeat',
            start: stableBeatStart,
            end: stableEnd,
            onsetDensity: mean(stableBars.map((b) => b.density)),
            kickFluxMean: mean(stableBars.map((b) => b.flux)),
            ioiRegularity: mean(stableBars.map((b) => b.regularity))
        });
    }

    if (dropBarIdx >= 0 && dropStart < durationSec - barSec) {
        const dropEnd = Math.min(durationSec, dropStart + barSec * 8);
        zones.push({
            kind: 'drop',
            start: dropStart,
            end: dropEnd,
            onsetDensity: bars[dropBarIdx].density,
            kickFluxMean: bars[dropBarIdx].flux,
            ioiRegularity: bars[dropBarIdx].regularity
        });
    }

    if (zones.length && zones[zones.length - 1].end < durationSec - 0.5) {
        zones.push({
            kind: 'body',
            start: zones[zones.length - 1].end,
            end: durationSec
        });
    }

    const anchorWindowEnd = Math.min(
        durationSec * EARLY_ANCHOR_RATIO,
        dropStart - beatSec * 0.5,
        stableEnd + barSec * 2
    );
    const searchEnd = Math.max(beatSec * 2, anchorWindowEnd);

    const strengthP75 = percentile(onsets.map((o) => o.strength), 0.72);

    /** @type {AnchorCandidate[]} */
    const anchorCandidates = [];

    const addCandidate = (time, strength, zone, source) => {
        if (time < -0.05 || time > searchEnd + 0.05) return;
        if (anchorCandidates.some((c) => Math.abs(c.time - time) < beatSec * 0.12)) return;
        anchorCandidates.push({
            time: Math.max(0, time),
            strength,
            zone,
            source
        });
    };

    for (const o of onsets) {
        if (o.time > searchEnd) continue;
        if (o.time >= dropStart - beatSec * 0.25) continue;
        if (o.strength >= strengthP75 * 0.85) {
            const zone = o.time < introEnd ? 'intro' : 'stableBeat';
            addCandidate(o.time, o.strength, zone, 'strongOnset');
        }
    }

    for (let k = 0; k < BEATS_PER_BAR; k++) {
        const base = stableBeatStart > 0.05 ? stableBeatStart : (onsets[0]?.time ?? 0);
        addCandidate(base - k * beatSec, 0.9 - k * 0.05, 'stableBeat', 'stablePhase');
    }

    const firstStrong = onsets.find((o) => o.time <= searchEnd && o.strength >= strengthP75);
    if (firstStrong) {
        for (let k = 0; k < BEATS_PER_BAR; k++) {
            addCandidate(firstStrong.time - k * beatSec, firstStrong.strength, 'intro', 'firstStrong');
        }
    }

    anchorCandidates.sort((a, b) => a.time - b.time);

    const scoringEnd = Math.min(
        durationSec,
        stableBeatStart + LOCAL_SCORE_BARS * beatSec + barSec,
        dropStart + beatSec
    );
    const scoringOnsets = onsets.filter(
        (o) => o.time <= scoringEnd && o.time < dropStart + beatSec * 0.5
    );

    return {
        zones,
        anchorCandidates,
        scoringOnsets,
        stableBeatStart,
        dropStart,
        introEnd
    };
}

/**
 * Score de fase solo en los primeros compases (no en todo el track).
 */
function scoreAnchorLocal(anchor, bpm, scoringOnsets, kickFlux, hopSec, durationSec) {
    const beatSec = 60 / bpm;
    if (anchor < -0.05 || anchor >= durationSec) return -Infinity;

    const maxBars = LOCAL_SCORE_BARS;
    const win = beatSec * 0.2;
    let score = 0;
    let hits = 0;

    const maxScoreSec = maxBars * barSecFrom(bpm);
    for (let n = 0; n < maxBars * BEATS_PER_BAR; n++) {
        const t = anchor + n * beatSec;
        if (t > anchor + maxScoreSec) break;

        const inBar = ((n % BEATS_PER_BAR) + BEATS_PER_BAR) % BEATS_PER_BAR;
        const weight = inBar === 0 ? 2.4 : inBar === 2 ? 0.5 : 0.28;

        let bestS = 0;
        for (const o of scoringOnsets) {
            const dt = o.time - t;
            if (Math.abs(dt) > win) continue;
            const earlyBonus = dt <= 0.01 ? 1.35 : dt > 0.04 ? 0.6 : 1;
            bestS = Math.max(bestS, o.strength * (1 - Math.abs(dt) / win) * earlyBonus);
        }
        const kickS = kickAt(kickFlux, hopSec, t) * 0.5;
        const combined = Math.max(bestS, kickS);
        if (combined > 0.08) {
            score += weight * combined;
            hits++;
        }
    }

    if (hits < 4) return -Infinity;

    const lateRatio = anchor / Math.max(1, durationSec);
    const latePenalty = lateRatio * lateRatio * 2.8;

    return score / hits - latePenalty;
}

function barSecFrom(bpm) {
    return (60 / bpm) * BEATS_PER_BAR;
}

/**
 * Downbeat musical: candidatos de zona intro/stable, score local, preferencia temprana.
 * @returns {{ firstDownbeat: number, phaseConfidence: number, songEvents: SongEventsScan }}
 */
export function detectMusicalDownbeat(onsets, bpm, kickFlux, hopSec, durationSec) {
    const songEvents = scanSongEvents(onsets, kickFlux, hopSec, bpm, durationSec);

    if (!onsets?.length) {
        return { firstDownbeat: 0, phaseConfidence: 0.1, songEvents };
    }

    const beatSec = 60 / bpm;
    const audibleStart = detectAudibleContentStart(kickFlux, hopSec, onsets, durationSec);

    if ((onsets[0]?.time ?? 1) < 0.2) {
        const seed = estimateDownbeatEarlyFallback(onsets, bpm, durationSec);
        const scoring = songEvents.scoringOnsets.length ? songEvents.scoringOnsets : onsets;
        const fine = fineTuneMusicalAnchor(seed, bpm, scoring, kickFlux, hopSec, durationSec, 0);
        return {
            firstDownbeat: fine,
            phaseConfidence: 0.72,
            songEvents
        };
    }
    const { anchorCandidates, scoringOnsets, dropStart = durationSec } = songEvents;
    const hasLateContentStart = audibleStart > 0.85;
    const minAnchor = hasLateContentStart ? Math.max(0, audibleStart - beatSec * 0.5) : 0;

    /** @type {{ anchor: number, score: number, candidate: AnchorCandidate | null }[]} */
    const scored = [];

    const candidates = anchorCandidates.length
        ? anchorCandidates
        : [{ time: onsets[0].time, strength: onsets[0].strength, zone: 'intro', source: 'fallback' }];

    for (const cand of candidates) {
        for (let k = 0; k < BEATS_PER_BAR; k++) {
            const anchor = cand.time - k * beatSec;
            if (anchor < minAnchor - 0.02 || anchor >= durationSec) continue;
            if (dropStart < durationSec * 0.5 && anchor >= dropStart - beatSec * 0.15) continue;

            const sc = scoreAnchorLocal(
                anchor,
                bpm,
                scoringOnsets.length ? scoringOnsets : onsets.filter((o) => o.time < durationSec * 0.35),
                kickFlux,
                hopSec,
                durationSec
            );
            if (!Number.isFinite(sc)) continue;

            const zoneBonus = cand.zone === 'intro' ? 0.12 : cand.zone === 'stableBeat' ? 0.08 : 0;
            const earlyBonus = anchor <= (songEvents.introEnd ?? durationSec * 0.2) ? 0.1 : 0;
            const contentBonus = hasLateContentStart
                ? (
                    anchor >= audibleStart - beatSec && anchor <= audibleStart + beatSec * 2
                        ? 0.18
                        : anchor < audibleStart - beatSec * 0.5
                          ? -0.35
                          : 0
                )
                : 0;
            scored.push({
                anchor,
                score: sc + zoneBonus + earlyBonus + contentBonus,
                candidate: cand
            });
        }
    }

    if (!scored.length) {
        const fallback = Math.max(
            minAnchor,
            estimateDownbeatEarlyFallback(onsets, bpm, durationSec)
        );
        return {
            firstDownbeat: fallback,
            phaseConfidence: 0.35,
            songEvents
        };
    }

    scored.sort((a, b) => b.score - a.score);
    const topScore = scored[0].score;
    const threshold = topScore * 0.9;

    let bestAnchor = scored[0].anchor;
    const firstOnset = onsets[0].time;

    for (const { anchor, score } of scored) {
        if (score < threshold) continue;
        const earlier = anchor < bestAnchor - 0.02;
        const nearStart = Math.abs(anchor - firstOnset) < Math.abs(bestAnchor - firstOnset) - 0.03;
        if (earlier || (nearStart && score >= topScore * 0.97)) {
            bestAnchor = anchor;
        }
    }

    bestAnchor = Math.max(minAnchor, bestAnchor);

    const fineTuned = fineTuneMusicalAnchor(
        bestAnchor,
        bpm,
        scoringOnsets.length ? scoringOnsets : onsets.filter((o) => o.time < durationSec * 0.4),
        kickFlux,
        hopSec,
        durationSec,
        minAnchor
    );

    return {
        firstDownbeat: fineTuned,
        phaseConfidence: Math.min(0.98, 0.38 + topScore * 0.15),
        songEvents
    };
}

/** Ajuste fino ±½ beat usando solo score local (no re-score global). */
export function fineTuneMusicalAnchor(
    anchor,
    bpm,
    scoringOnsets,
    kickFlux,
    hopSec,
    durationSec,
    minAnchor = 0
) {
    const beatSec = 60 / bpm;
    const steps = Math.max(40, Math.ceil(beatSec / 0.004));
    let best = Math.max(minAnchor, anchor);
    let bestScore = scoreAnchorLocal(best, bpm, scoringOnsets, kickFlux, hopSec, durationSec);

    for (let si = 0; si <= steps; si++) {
        const a = anchor - beatSec * 0.5 + (si / steps) * beatSec;
        if (a < minAnchor - 0.02 || a >= durationSec) continue;
        const sc = scoreAnchorLocal(a, bpm, scoringOnsets, kickFlux, hopSec, durationSec);
        if (sc > bestScore) {
            bestScore = sc;
            best = a;
        }
    }
    return Math.max(minAnchor, Math.max(0, best));
}

/** Respaldo: primeros transientes en ventana temprana (Prueba BPM). */
function estimateDownbeatEarlyFallback(onsets, bpm, durationSec) {
    const beatInterval = 60 / bpm;
    const times = onsets.map((o) => o.time);
    const candidates = times.filter((t) => t < durationSec * 0.28);
    if (!candidates.length) return onsets[0].time;

    let bestTime = candidates[0];
    let bestError = Infinity;
    for (const t of candidates) {
        let error = 0;
        for (let k = 0; k < 8; k++) {
            const expected = t + k * beatInterval;
            let closest = Infinity;
            for (const tr of candidates) {
                closest = Math.min(closest, Math.abs(tr - expected));
            }
            error += closest;
        }
        if (error < bestError) {
            bestError = error;
            bestTime = t;
        }
    }
    return bestTime;
}

function median(arr) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
}

function mean(arr) {
    if (!arr.length) return 0;
    return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function percentile(arr, p) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const idx = Math.min(s.length - 1, Math.floor(p * s.length));
    return s[idx];
}
