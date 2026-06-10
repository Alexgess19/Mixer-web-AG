/**
 * Beat tracking basado en eventos (estilo VirtualDJ / Serato).
 * Pipeline: FFT → flux espectral → onsets → tempo → beats reales → downbeats → refinamiento ±ventana.
 */
import { splitDjBands } from './dspBands.js';
import { buildVisualRhythmSignal, detectVisualRhythmPeaks } from './audioBands.js';

export const BEATS_PER_BAR = 4;
const ANALYZE_SR = 11025;
const HOP_SEC = 0.01;
const FFT_SIZE = 2048;
const HOP_SAMPLES = Math.floor(ANALYZE_SR * HOP_SEC);
const MIN_ANALYZE_SEC = 2;
const DEFAULT_REFINE_MS = 50;

/** Ventana de snap al kick: ~22% del beat (45–130 ms). */
function snapWindowSec(beatSec) {
    return Math.max(0.045, Math.min(0.13, beatSec * 0.22));
}

/**
 * @typedef {object} TrackedBeat
 * @property {number} time — segundos absolutos en el AudioBuffer
 * @property {number} beat — 1..beatsPerBar
 * @property {number} bar — número de compás (1-based)
 * @property {boolean} isDownbeat
 * @property {number} confidence — 0..1
 */

/**
 * @typedef {object} EventBeatGridResult
 * @property {number} bpm — tempo global medio
 * @property {number} confidence
 * @property {TrackedBeat[]} beats
 * @property {number} downbeatAnchorSec
 * @property {number} beatSec
 * @property {number[]} onsetsSec
 * @property {{ bpm: number, time: number }[]} [tempoCurve] — muestras de tempo local
 */

// ─── Decodificación (Web Audio) ─────────────────────────────────────────────

/**
 * Decodifica audio con OfflineAudioContext (útil fuera del hilo principal de reproducción).
 * @param {ArrayBuffer} arrayBuffer
 * @param {number} [sampleRate]
 */
export async function decodeAudioOffline(arrayBuffer, sampleRate = 44100) {
    const ctx = new OfflineAudioContext(1, 1, sampleRate);
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
    return audioBuffer;
}

// ─── API principal ────────────────────────────────────────────────────────────

/**
 * Análisis completo orientado a eventos musicales reales.
 * @param {AudioBuffer} buffer
 * @param {{
 *   trimStart?: number,
 *   trimEnd?: number | null,
 *   maxAnalyzeSec?: number,
 *   minBpm?: number,
 *   maxBpm?: number,
 *   beatsPerBar?: number,
 *   refineWindowMs?: number
 * }} [opts]
 * @returns {EventBeatGridResult | null}
 */
export function analyzeEventBasedBeatGrid(buffer, opts = {}) {
    const trimStart = Math.max(0, opts.trimStart ?? 0);
    const trimEnd = opts.trimEnd != null
        ? Math.min(buffer.duration, opts.trimEnd)
        : buffer.duration;
    const maxAnalyzeSec = opts.maxAnalyzeSec ?? 120;
    const analyzeEnd = Math.min(trimEnd, trimStart + maxAnalyzeSec);
    const minBpm = opts.minBpm ?? 55;
    const maxBpm = opts.maxBpm ?? 210;
    const beatsPerBar = opts.beatsPerBar ?? BEATS_PER_BAR;
    const refineWindowSec = (opts.refineWindowMs ?? DEFAULT_REFINE_MS) / 1000;

    if (!buffer || analyzeEnd - trimStart < MIN_ANALYZE_SEC) return null;

    const { mono, sampleRate } = prepareMono(buffer, trimStart, analyzeEnd);
    const visualRhythm = buildVisualRhythmSignal(mono, sampleRate);
    const visualPeaks = detectVisualRhythmPeaks(visualRhythm, sampleRate, {
        minGapSec: 0.08
    });

    const bands = splitDjBands(mono, sampleRate);
    const kickRs = resampleLinear(bands.kick, sampleRate, ANALYZE_SR);
    const midRs = resampleLinear(bands.mid, sampleRate, ANALYZE_SR);
    const highRs = resampleLinear(bands.high, sampleRate, ANALYZE_SR);

    const onsetData = detectOnsetEvents(kickRs, midRs, highRs, ANALYZE_SR);
    const onsetsRel = onsetData.times;
    const resampledVisual = resampleLinear(visualRhythm, sampleRate, ANALYZE_SR);
    const resampledPeaks = detectKickOnsetsForGrid(resampledVisual, ANALYZE_SR);
    const kickRel = visualPeaks.times.length >= 4
        ? visualPeaks.times
        : (resampledPeaks.times.length >= 4 ? resampledPeaks.times : onsetsRel);
    const kickStrengths = visualPeaks.times.length >= 4
        ? visualPeaks.strengths
        : (resampledPeaks.times.length >= 4 ? resampledPeaks.strengths : onsetData.strengths);
    if (kickRel.length < 4) return null;
    const onsetsSec = kickRel.map((t) => trimStart + t);

    const tempo = estimateTempoWithLocalVariation(
        kickRel,
        kickStrengths,
        minBpm,
        maxBpm,
        onsetsRel,
        onsetData.strengths
    );
    if (!tempo?.bpm) return null;

    let bpm = tempo.bpm;
    const beatKicksForBpm = thinKicksToBeatLevel(kickRel, kickStrengths, 60 / bpm);
    if (beatKicksForBpm.length >= 4) {
        const iois = [];
        for (let i = 1; i < beatKicksForBpm.length; i++) iois.push(beatKicksForBpm[i] - beatKicksForBpm[i - 1]);
        iois.sort((a, b) => a - b);
        const med = iois[Math.floor(iois.length / 2)];
        const refined = Math.max(minBpm, Math.min(maxBpm, 60 / med));
        if (Math.abs(refined - bpm) < 5) bpm = Math.round(refined * 10) / 10;
    }

    const beatSec = 60 / bpm;
    const refineWin = Math.max(refineWindowSec, snapWindowSec(beatSec));
    const beatKicks = thinKicksToBeatLevel(kickRel, kickStrengths, beatSec);
    const snapOnsets = beatKicks.length >= 3 ? beatKicks : kickRel;
    const snapStrengths = beatKicks.length >= 3 ? kickStrengths : onsetData.strengths;

    let anchorRel = detectDownbeatPhase(snapOnsets, snapStrengths, beatSec, beatsPerBar);
    anchorRel = refineAnchorOnKicks(snapOnsets, snapStrengths, beatSec, anchorRel);
    anchorRel = skipLeadingSilenceAnchor(snapOnsets, snapStrengths, anchorRel, beatSec);
    const anchorSec = trimStart + anchorRel;

    const onsetsAbs = snapOnsets.map((t) => trimStart + t);
    const beats = buildStrictFourFourGrid(
        anchorSec,
        beatSec,
        trimStart,
        trimEnd,
        onsetsAbs,
        refineWin,
        snapStrengths
    );

    const downbeat = beats.find((b) => b.isDownbeat) ?? beats[0];

    return {
        bpm: Math.round(bpm * 10) / 10,
        confidence: tempo.confidence,
        beats,
        downbeatAnchorSec: downbeat?.time ?? anchorSec,
        beatSec,
        onsetsSec,
        tempoCurve: tempo.localSamples
    };
}

// ─── Onset detection (spectral flux + energy difference) ───────────────────

/**
 * @param {Float32Array} kick
 * @param {Float32Array} mid
 * @param {Float32Array} high
 * @param {number} sampleRate
 */
function detectOnsetEvents(kick, mid, high, sampleRate) {
    const kickFlux = computeSpectralFluxEnvelope(kick, sampleRate, FFT_SIZE, HOP_SAMPLES);
    const midFlux = computeSpectralFluxEnvelope(mid, sampleRate, FFT_SIZE, HOP_SAMPLES);
    const highFlux = computeSpectralFluxEnvelope(high, sampleRate, FFT_SIZE, HOP_SAMPLES);

    const kickEd = computeEnergyDifferenceEnvelope(kick, sampleRate, HOP_SAMPLES);
    const midEd = computeEnergyDifferenceEnvelope(mid, sampleRate, HOP_SAMPLES);

    const frames = Math.min(kickFlux.length, midFlux.length, highFlux.length);
    const combined = new Float32Array(frames);
    for (let f = 0; f < frames; f++) {
        combined[f] =
            (kickFlux[f] ?? 0) * 0.50 +
            (kickEd[f] ?? 0) * 0.25 +
            (midFlux[f] ?? 0) * 0.12 +
            (midEd[f] ?? 0) * 0.08 +
            (highFlux[f] ?? 0) * 0.05;
    }
    normalizePeak(combined);

    const hopSec = HOP_SAMPLES / sampleRate;
    const minGapKick = 0.09;
    let peaks = findPeaksAdaptive(combined, hopSec, minGapKick, 1.0);

    if (peaks.length < 4) {
        peaks = findPeaksAdaptive(combined, hopSec, 0.07, 1.25);
    }

    peaks = peaks.map((t) => refinePeakSubsample(kick, t, sampleRate));

    const strengths = new Map();
    for (const t of peaks) {
        const fi = Math.min(frames - 1, Math.round(t / hopSec));
        strengths.set(roundMs(t), combined[fi] ?? 0);
    }

    return { times: peaks, strengths };
}

/**
 * Kicks alineados con la waveform (graves < 280 Hz, ventana 12 ms).
 * @param {Float32Array} kickVisual
 * @param {number} sampleRate
 */
function detectKickOnsetsForGrid(kickVisual, sampleRate) {
    const hop = HOP_SAMPLES;
    const win = Math.max(1, Math.floor(sampleRate * 0.012));
    const frames = Math.max(1, Math.floor((kickVisual.length - win) / hop));
    const env = new Float32Array(frames);
    let prev = 0;
    for (let f = 0; f < frames; f++) {
        const off = f * hop;
        let sum = 0;
        for (let i = 0; i < win; i++) sum += (kickVisual[off + i] ?? 0) ** 2;
        const rms = Math.sqrt(sum / win);
        env[f] = Math.max(0, rms - prev);
        prev = rms;
    }
    normalizePeak(env);

    const hopSec = hop / sampleRate;
    let peaks = findPeaksAdaptive(env, hopSec, 0.08, 1.02);
    if (peaks.length < 4) {
        peaks = findPeaksAdaptive(env, hopSec, 0.06, 1.18);
    }
    peaks = peaks.map((t) => refineKickPeak(kickVisual, t, sampleRate));

    const strengths = new Map();
    for (const t of peaks) {
        const fi = Math.min(frames - 1, Math.round(t / hopSec));
        strengths.set(roundMs(t), env[fi] ?? 0);
    }
    return { times: peaks, strengths };
}

/** Deja un kick por pulso (~1 por beat). */
function thinKicksToBeatLevel(kickOnsets, strengths, beatSec) {
    if (!kickOnsets?.length || !beatSec) return kickOnsets || [];
    const sorted = [...kickOnsets].sort((a, b) => a - b);
    const minGap = beatSec * 0.52;
    const out = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
        const t = sorted[i];
        const last = out[out.length - 1];
        if (t - last < minGap) {
            const sNew = strengths.get(roundMs(t)) ?? 0;
            const sOld = strengths.get(roundMs(last)) ?? 0;
            if (sNew > sOld) out[out.length - 1] = t;
        } else {
            out.push(t);
        }
    }
    return out;
}

/** STFT magnitude spectral flux (L2 norm of positive spectrum difference). */
function computeSpectralFluxEnvelope(samples, sampleRate, fftSize, hop) {
    const half = fftSize / 2;
    const frames = Math.max(1, Math.floor((samples.length - fftSize) / hop));
    const env = new Float32Array(frames);
    const window = hannWindow(fftSize);
    const prevMag = new Float32Array(half);
    let hasPrev = false;

    for (let f = 0; f < frames; f++) {
        const off = f * hop;
        const frame = new Float32Array(fftSize);
        for (let i = 0; i < fftSize; i++) {
            frame[i] = (samples[off + i] ?? 0) * window[i];
        }
        const mag = magnitudeSpectrum(frame);
        let flux = 0;
        for (let k = 0; k < half; k++) {
            const d = mag[k] - prevMag[k];
            if (d > 0) flux += d * d;
        }
        env[f] = hasPrev ? Math.sqrt(flux) : 0;
        prevMag.set(mag);
        hasPrev = true;
    }
    normalizePeak(env);
    return env;
}

function computeEnergyDifferenceEnvelope(samples, sampleRate, hop) {
    const win = Math.max(1, Math.floor(sampleRate * 0.012));
    const frames = Math.max(1, Math.floor((samples.length - win) / hop));
    const env = new Float32Array(frames);
    let prev = 0;
    for (let f = 0; f < frames; f++) {
        const off = f * hop;
        let sum = 0;
        for (let i = 0; i < win; i++) sum += (samples[off + i] ?? 0) ** 2;
        const e = Math.sqrt(sum / win);
        env[f] = Math.max(0, e - prev);
        prev = e;
    }
    normalizePeak(env);
    return env;
}

// ─── Tempo (periodicidad + variación local) ───────────────────────────────────

function estimateTempoWithLocalVariation(
    kickOnsets,
    kickStrengths,
    minBpm,
    maxBpm,
    fallbackOnsets = [],
    fallbackStrengths = null
) {
    const candidates = [];
    const primary = kickOnsets.length >= 4 ? kickOnsets : fallbackOnsets;
    const primaryStr = kickOnsets.length >= 4 ? kickStrengths : fallbackStrengths;

    const hist = bpmFromIntervalHistogram(primary, minBpm, maxBpm);
    if (hist) candidates.push(hist);

    const impulse = buildImpulseTrain(primary, primaryStr);
    const ac = bpmFromAutocorrelation(impulse, HOP_SEC, minBpm, maxBpm);
    if (ac) candidates.push(ac);

    const comb = bpmFromCombFilter(impulse, HOP_SEC, minBpm, maxBpm);
    if (comb) candidates.push(comb);

    if (!candidates.length && fallbackOnsets.length >= 4) {
        return estimateTempoWithLocalVariation(
            fallbackOnsets,
            fallbackStrengths ?? new Map(),
            minBpm,
            maxBpm
        );
    }
    if (!candidates.length) return null;

    let best = candidates[0];
    let bestScore = -Infinity;
    for (const c of expandOctaveCandidates(candidates, minBpm, maxBpm)) {
        const alignErr = scoreBeatAlignment(c.bpm, primary, primaryStr);
        const score = c.confidence * 0.45 + (1 - Math.min(1, alignErr * 6)) * 0.55;
        if (score > bestScore) {
            bestScore = score;
            best = { ...c, confidence: score };
        }
    }

    const localSamples = computeLocalTempoSamples(primary, best.bpm, minBpm, maxBpm);
    return { bpm: best.bpm, confidence: Math.min(1, best.confidence), localSamples };
}

function computeLocalTempoSamples(onsetsRel, globalBpm, minBpm, maxBpm) {
    const out = [];
    const win = 8;
    for (let i = win; i < onsetsRel.length; i++) {
        const slice = [];
        for (let j = i - win; j < i; j++) {
            const dt = onsetsRel[j + 1] - onsetsRel[j];
            if (dt > 0) slice.push(dt);
        }
        if (slice.length < 4) continue;
        slice.sort((a, b) => a - b);
        const med = slice[Math.floor(slice.length / 2)];
        const bpm = Math.max(minBpm, Math.min(maxBpm, 60 / med));
        out.push({ time: onsetsRel[i], bpm: Math.round(bpm * 10) / 10 });
    }
    return out;
}

// ─── Rejilla 4/4 estricta (estilo apps profesionales) ───────────────────────

/**
 * Rejilla rígida: siempre 4 pulsos por compás.
 * Índice entero n → tiempo anchor + n·beatSec (snap opcional, sin cambiar n).
 */
export function buildStrictFourFourGrid(
    anchorSec,
    beatSec,
    trimStart,
    trimEnd,
    onsetsSec = [],
    snapWindowSec = null,
    strengths = null
) {
    if (!Number.isFinite(anchorSec) || !beatSec || trimEnd <= trimStart) return [];

    const beatsPerBar = BEATS_PER_BAR;
    const win = snapWindowSec ?? Math.max(0.04, beatSec * 0.32);
    const str = strengths ?? new Map();
    const startN = Math.ceil((trimStart - anchorSec - 0.001) / beatSec);
    const endN = Math.floor((trimEnd - anchorSec + 0.001) / beatSec);
    const beats = [];

    for (let n = startN; n <= endN && beats.length < 8192; n++) {
        let t = anchorSec + n * beatSec;
        if (onsetsSec.length) {
            t = snapBeatToOnset(t, onsetsSec, str, win);
        }
        const mod = ((n % beatsPerBar) + beatsPerBar) % beatsPerBar;
        beats.push({
            time: t,
            beat: mod + 1,
            bar: Math.floor(n / beatsPerBar) + 1,
            isDownbeat: mod === 0,
            confidence: 0.8
        });
    }
    return beats;
}

// ─── Beat tracking (encadenado a kicks) ──────────────────────────────────────

/**
 * Rejilla completa: cada beat se ancla al kick más cercano y el siguiente pulso
 * avanza desde el kick ajustado (no desde beat matemático fijo).
 */
function buildBeatGridKickAligned(
    kicks,
    strengths,
    anchor,
    rangeStart,
    rangeEnd,
    beatSec,
    beatsPerBar,
    refineWindowSec
) {
    const beats = [];
    const win = refineWindowSec;

    let t = anchor;
    let guard = 0;
    while (t <= rangeEnd + 0.001 && guard < 4096) {
        const snapped = snapBeatToOnset(t, kicks, strengths, win);
        const str = onsetStrengthAt(snapped, kicks, strengths);
        beats.push(makeBeat(
            snapped,
            anchor,
            beatSec,
            beatsPerBar,
            str,
            Math.abs(snapped - t) <= win * 0.98
        ));
        t = snapped + beatSec;
        guard += 1;
    }

    let tb = anchor;
    guard = 0;
    const head = [];
    tb -= beatSec;
    while (tb >= rangeStart - 0.001 && guard < 4096) {
        const snapped = snapBeatToOnset(tb, kicks, strengths, win);
        const str = onsetStrengthAt(snapped, kicks, strengths);
        head.unshift(makeBeat(
            snapped,
            anchor,
            beatSec,
            beatsPerBar,
            str,
            Math.abs(snapped - tb) <= win * 0.98
        ));
        tb = snapped - beatSec;
        guard += 1;
    }

    const merged = dedupeBeatTimes([...head, ...beats], beatSec * 0.38);
    return relabelBeatsFromAnchor(merged, anchor, beatSec, beatsPerBar);
}

function relabelBeatsFromAnchor(beats, anchor, beatSec, beatsPerBar) {
    return beats.map((b) => {
        const m = makeBeat(b.time, anchor, beatSec, beatsPerBar, b.confidence ?? 0.5, b.confidence > 0.4);
        return { ...b, beat: m.beat, bar: m.bar, isDownbeat: m.isDownbeat };
    });
}

/** Segunda pasada: fuerza alineación al kick más cercano en ventana. */
function refineBeatTimesToKicks(beats, kicks, strengths, anchor, beatSec, beatsPerBar, refineWindowSec) {
    if (!kicks.length || !beats.length) return beats;
    const win = refineWindowSec;
    const out = beats.map((b) => ({ ...b }));
    for (let i = 0; i < out.length; i++) {
        const expected = out[i].time;
        const snapped = snapBeatToOnset(expected, kicks, strengths, win);
        if (Math.abs(snapped - expected) <= win) {
            const str = onsetStrengthAt(snapped, kicks, strengths);
            out[i].time = snapped;
            out[i].confidence = Math.min(1, 0.6 + str * 0.4);
        }
    }
    out.sort((a, b) => a.time - b.time);
    return relabelBeatsFromAnchor(dedupeBeatTimes(out, beatSec * 0.36), anchor, beatSec, beatsPerBar);
}

function refineAnchorOnKicks(kicks, strengths, beatSec, initialAnchor) {
    if (!kicks.length) return initialAnchor;
    const span = beatSec;
    const steps = Math.max(40, Math.ceil(span / 0.002));
    let best = initialAnchor;
    let bestErr = Infinity;
    for (let i = 0; i <= steps; i++) {
        const a = initialAnchor - span * 0.5 + (i / steps) * span;
        let err = 0;
        for (const k of kicks) {
            const phase = (k - a) / beatSec;
            const dist = Math.abs(phase - Math.round(phase));
            const circular = Math.min(dist, 1 - dist) * beatSec;
            const str = strengths.get(roundMs(k)) ?? 0.4;
            err += circular / (0.15 + str);
        }
        if (err < bestErr) {
            bestErr = err;
            best = a;
        }
    }
    return best;
}

function makeBeat(t, anchor, beatSec, beatsPerBar, strength, fromOnset) {
    const relBeat = Math.round((t - anchor) / beatSec);
    const inBar = ((relBeat % beatsPerBar) + beatsPerBar) % beatsPerBar;
    return {
        time: t,
        beat: inBar + 1,
        bar: Math.floor(relBeat / beatsPerBar) + 1,
        isDownbeat: inBar === 0,
        confidence: fromOnset ? Math.min(1, 0.55 + strength * 0.45) : 0.35
    };
}

function snapBeatToOnset(expected, onsets, strengths, windowSec) {
    let best = expected;
    let bestScore = -1;
    for (let i = 0; i < onsets.length; i++) {
        const o = onsets[i];
        const d = o - expected;
        const ad = Math.abs(d);
        if (ad > windowSec) continue;
        const str = strengths.get(roundMs(o)) ?? 0.5;
        const proximity = 1 - ad / windowSec;
        const score = str * proximity * proximity;
        if (score > bestScore) {
            bestScore = score;
            best = o;
        }
    }
    if (bestScore < 0.08) {
        let near = expected;
        let nearD = windowSec * 1.15;
        for (const o of onsets) {
            const ad = Math.abs(o - expected);
            if (ad < nearD) {
                nearD = ad;
                near = o;
            }
        }
        if (nearD <= windowSec * 1.1) best = near;
    }
    return best;
}

function localBeatPeriod(beats, fallback) {
    if (beats.length < 3) return fallback;
    const iois = [];
    for (let i = beats.length - 1; i >= Math.max(1, beats.length - 6); i--) {
        iois.push(beats[i].time - beats[i - 1].time);
    }
    iois.sort((a, b) => a - b);
    return iois[Math.floor(iois.length / 2)] || fallback;
}

function detectDownbeatPhase(onsets, strengths, beatSec, beatsPerBar) {
    const barSec = beatSec * beatsPerBar;
    if (!onsets.length) return 0;

    let bestAnchor = onsets[0];
    let bestScore = -Infinity;
    const steps = Math.max(100, Math.ceil(barSec / 0.0008));

    for (let i = 0; i <= steps; i++) {
        const anchor = (i / steps) * barSec;
        let score = 0;
        for (const o of onsets) {
            const phase = (o - anchor) / beatSec;
            const near = Math.abs(phase - Math.round(phase));
            if (near > 0.16) continue;
            const inBar = ((Math.round(phase) % beatsPerBar) + beatsPerBar) % beatsPerBar;
            const str = strengths.get(roundMs(o)) ?? 0.3;
            const weight = inBar === 0 ? 2.2 : (inBar === 2 ? 0.5 : 0.28);
            score += str * weight * (1 - near / 0.16);
        }
        if (score > bestScore) {
            bestScore = score;
            bestAnchor = anchor;
        }
    }
    return bestAnchor;
}

/** Evita anclar el grid en silencio introductorio (estilo VirtualDJ «first beat»). */
function skipLeadingSilenceAnchor(onsets, strengths, anchorRel, beatSec) {
    if (!onsets?.length || !beatSec) return anchorRel;
    const first = onsets[0];
    if (anchorRel >= first - beatSec * 0.15) return anchorRel;
    const shifted = refineAnchorOnKicks(onsets, strengths, beatSec, first);
    return Math.max(0, shifted);
}

// ─── FFT / utilidades ─────────────────────────────────────────────────────────

function hannWindow(n) {
    const w = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    }
    return w;
}

function magnitudeSpectrum(frame) {
    const n = frame.length;
    const re = fftReal(frame);
    const half = n / 2;
    const mag = new Float32Array(half);
    for (let k = 0; k < half; k++) {
        const r = re[k * 2];
        const im = re[k * 2 + 1];
        mag[k] = Math.sqrt(r * r + im * im);
    }
    return mag;
}

/** FFT radix-2 in-place Cooley–Tukey, returns interleaved re/im. */
function fftReal(input) {
    const n = input.length;
    const out = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
        out[i * 2] = input[i];
        out[i * 2 + 1] = 0;
    }
    bitReversePermute(out, n);
    for (let size = 2; size <= n; size *= 2) {
        const halfSize = size / 2;
        const angle = (-2 * Math.PI) / size;
        const wR = Math.cos(angle);
        const wI = Math.sin(angle);
        for (let i = 0; i < n; i += size) {
            let wr = 1;
            let wi = 0;
            for (let j = 0; j < halfSize; j++) {
                const a = i + j;
                const b = a + halfSize;
                const ar = out[a * 2];
                const ai = out[a * 2 + 1];
                const br = out[b * 2];
                const bi = out[b * 2 + 1];
                const tr = wr * br - wi * bi;
                const ti = wr * bi + wi * br;
                out[b * 2] = ar - tr;
                out[b * 2 + 1] = ai - ti;
                out[a * 2] = ar + tr;
                out[a * 2 + 1] = ai + ti;
                const nwr = wr * wR - wi * wI;
                wi = wr * wI + wi * wR;
                wr = nwr;
            }
        }
    }
    return out;
}

function bitReversePermute(complex, n) {
    let j = 0;
    for (let i = 0; i < n - 1; i++) {
        if (i < j) {
            const ti = complex[i * 2];
            const tq = complex[i * 2 + 1];
            complex[i * 2] = complex[j * 2];
            complex[i * 2 + 1] = complex[j * 2 + 1];
            complex[j * 2] = ti;
            complex[j * 2 + 1] = tq;
        }
        let k = n >> 1;
        while (k <= j) {
            j -= k;
            k >>= 1;
        }
        j += k;
    }
}

function prepareMono(buffer, trimStart, trimEnd) {
    const sr = buffer.sampleRate;
    const start = Math.floor(trimStart * sr);
    const end = Math.floor(trimEnd * sr);
    const len = Math.max(0, end - start);
    const mono = new Float32Array(len);
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
        const d = buffer.getChannelData(ch);
        for (let i = 0; i < len; i++) mono[i] += d[start + i] / buffer.numberOfChannels;
    }
    return { mono, sampleRate: sr };
}

function resampleLinear(samples, fromRate, toRate) {
    if (!samples.length || fromRate === toRate) return samples;
    const ratio = fromRate / toRate;
    const len = Math.max(1, Math.floor(samples.length / ratio));
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
        const src = i * ratio;
        const i0 = Math.floor(src);
        const i1 = Math.min(i0 + 1, samples.length - 1);
        out[i] = samples[i0] * (1 - (src - i0)) + samples[i1] * (src - i0);
    }
    return out;
}

function normalizePeak(arr) {
    let pk = 0;
    for (let i = 0; i < arr.length; i++) if (arr[i] > pk) pk = arr[i];
    if (pk > 1e-9) for (let i = 0; i < arr.length; i++) arr[i] /= pk;
}

function findPeaksAdaptive(env, hopSec, minGapSec, sensitivity) {
    const sorted = Float32Array.from(env).sort();
    const mid = sorted[Math.floor(sorted.length * 0.5)] || 0;
    const p75 = sorted[Math.floor(sorted.length * 0.75)] || mid;
    const th = Math.max(0.05, mid + (p75 - mid) * (1.05 * sensitivity));
    const minGap = Math.max(1, Math.floor(minGapSec / hopSec));
    const peaks = [];
    for (let i = 1; i < env.length - 1; i++) {
        if (env[i] < th) continue;
        if (env[i] <= env[i - 1] || env[i] <= env[i + 1]) continue;
        const last = peaks.length ? peaks[peaks.length - 1] : -minGap;
        if (i - last < minGap) {
            if (env[i] > env[last]) peaks[peaks.length - 1] = i;
            continue;
        }
        peaks.push(i);
    }
    return peaks.map((f) => f * hopSec);
}

function refineToVisualOnset(samples, roughSec, sampleRate, searchHalfSec = 0.02) {
    const center = Math.round(roughSec * sampleRate);
    const half = Math.floor(sampleRate * searchHalfSec);
    const startI = Math.max(0, center - half);
    const endI = Math.min(samples.length - 1, center + half);
    
    if (startI >= endI) return roughSec;

    let peakV = 0;
    let peakI = center;
    for (let i = startI; i <= endI; i++) {
        const v = Math.abs(samples[i]);
        if (v > peakV) {
            peakV = v;
            peakI = i;
        }
    }
    if (peakV < 1e-4) return roughSec;

    const threshold = peakV * 0.15;
    const win = Math.max(1, Math.floor(sampleRate * 0.002));
    let bestOnsetI = startI;

    for (let i = peakI; i >= startI + win; i--) {
        let isQuiet = true;
        for (let j = 0; j < win; j++) {
            if (Math.abs(samples[i - j]) >= threshold) {
                isQuiet = false;
                break;
            }
        }
        if (isQuiet) {
            bestOnsetI = i + 1;
            break;
        }
    }

    return bestOnsetI / sampleRate;
}

function refineKickPeak(samples, roughSec, sampleRate) {
    return refineToVisualOnset(samples, roughSec, sampleRate, 0.022);
}

function refinePeakSubsample(samples, roughSec, sampleRate) {
    return refineToVisualOnset(samples, roughSec, sampleRate, 0.015);
}

function roundMs(t) {
    return Math.round(t * 1000) / 1000;
}

function onsetStrengthAt(t, onsets, strengths) {
    let best = 0;
    for (const o of onsets) {
        const d = Math.abs(o - t);
        if (d < 0.03) best = Math.max(best, strengths.get(roundMs(o)) ?? 0);
    }
    return best;
}

function dedupeBeatTimes(beats, minGap) {
    const out = [];
    for (const b of beats) {
        if (!out.length || b.time - out[out.length - 1].time >= minGap) out.push(b);
    }
    return out;
}

function buildImpulseTrain(onsets, strengths) {
    const maxT = onsets.length ? onsets[onsets.length - 1] + 0.5 : 1;
    const frames = Math.max(1, Math.ceil(maxT / HOP_SEC));
    const impulse = new Float32Array(frames);
    for (const t of onsets) {
        const i = Math.min(frames - 1, Math.round(t / HOP_SEC));
        impulse[i] = Math.max(impulse[i], strengths.get(roundMs(t)) ?? 1);
    }
    return impulse;
}

function scoreBeatAlignment(bpm, onsets, strengths) {
    const beatSec = 60 / bpm;
    const anchor = detectDownbeatPhase(onsets, strengths, beatSec, BEATS_PER_BAR);
    let err = 0;
    let n = 0;
    for (const o of onsets) {
        const idx = Math.round((o - anchor) / beatSec);
        err += Math.abs(o - (anchor + idx * beatSec));
        n += 1;
    }
    return n ? err / n : 1;
}

function expandOctaveCandidates(candidates, minBpm, maxBpm) {
    const out = [];
    const seen = new Set();
    for (const c of candidates) {
        for (const mult of [0.5, 1, 2]) {
            const bpm = c.bpm * mult;
            if (bpm < minBpm || bpm > maxBpm) continue;
            const k = Math.round(bpm * 2);
            if (seen.has(k)) continue;
            seen.add(k);
            out.push({ bpm, confidence: c.confidence * (mult === 1 ? 1 : 0.75) });
        }
    }
    return out;
}

function bpmFromIntervalHistogram(onsets, minBpm, maxBpm) {
    const intervals = [];
    for (let i = 1; i < onsets.length; i++) {
        const dt = onsets[i] - onsets[i - 1];
        if (dt >= 60 / maxBpm && dt <= 60 / minBpm) intervals.push(dt);
    }
    if (intervals.length < 3) return null;
    const hist = new Map();
    for (const dt of intervals) {
        const base = 60 / dt;
        for (const mult of [0.5, 1, 2, 4]) {
            const bpm = base * mult;
            if (bpm >= minBpm && bpm <= maxBpm) {
                const key = Math.round(bpm * 2) / 2;
                hist.set(key, (hist.get(key) || 0) + 1);
            }
        }
    }
    let bestBpm = null;
    let bestScore = 0;
    for (const [bpm, score] of hist) {
        if (score > bestScore) {
            bestScore = score;
            bestBpm = bpm;
        }
    }
    return bestBpm != null
        ? { bpm: bestBpm, confidence: Math.min(1, bestScore / intervals.length) }
        : null;
}

function bpmFromAutocorrelation(env, hopSec, minBpm, maxBpm) {
    const minLag = Math.max(2, Math.round((60 / maxBpm) / hopSec));
    const maxLag = Math.min(env.length - 2, Math.round((60 / minBpm) / hopSec));
    if (maxLag <= minLag) return null;
    let mean = 0;
    for (let i = 0; i < env.length; i++) mean += env[i];
    mean /= env.length || 1;
    let bestBpm = null;
    let bestScore = -Infinity;
    for (let lag = minLag; lag <= maxLag; lag++) {
        let sum = 0;
        for (let i = 0; i < env.length - lag; i++) {
            sum += (env[i] - mean) * (env[i + lag] - mean);
        }
        const bpm = 60 / (lag * hopSec);
        if (bpm >= minBpm && bpm <= maxBpm && sum > bestScore) {
            bestScore = sum;
            bestBpm = Math.round(bpm * 2) / 2;
        }
    }
    return bestBpm != null ? { bpm: bestBpm, confidence: Math.min(1, Math.abs(bestScore) * 3) } : null;
}

function bpmFromCombFilter(env, hopSec, minBpm, maxBpm) {
    let bestBpm = null;
    let bestScore = 0;
    for (let bpm = minBpm; bpm <= maxBpm; bpm += 0.5) {
        const lag = Math.round((60 / bpm) / hopSec);
        if (lag < 2 || lag >= env.length) continue;
        let sum = 0;
        let n = 0;
        for (let i = 0; i < env.length - lag; i += lag) {
            sum += env[i] + (env[i + lag] ?? 0) * 0.9;
            n += 1;
        }
        if (n && sum > bestScore) {
            bestScore = sum;
            bestBpm = bpm;
        }
    }
    return bestBpm != null ? { bpm: bestBpm, confidence: Math.min(1, bestScore) } : null;
}

// ─── Reconstrucción manual (downbeat / BPM editado) ───────────────────────────

/**
 * Rejilla basada en eventos tras cambiar ancla o BPM (refinamiento ±ventana).
 * @param {number} anchorSec — downbeat absoluto
 * @param {number} bpm
 * @param {number} trimStart
 * @param {number} trimEnd
 * @param {number[]} onsetsSec — transientes absolutos
 * @param {{ beatsPerBar?: number, refineWindowMs?: number }} [opts]
 * @returns {EventBeatGridResult | null}
 */
export function rebuildEventBeatGridFromAnchor(
    anchorSec,
    bpm,
    trimStart,
    trimEnd,
    onsetsSec = [],
    opts = {}
) {
    if (!bpm || trimEnd - trimStart < 0.05) return null;
    const beatSec = 60 / bpm;
    const refineWindowSec = (opts.refineWindowMs ?? DEFAULT_REFINE_MS) / 1000;
    const refineWin = Math.max(refineWindowSec, snapWindowSec(beatSec));
    const onsetsAbs = onsetsSec.filter((t) => t >= trimStart - 0.02 && t <= trimEnd + 0.02);
    const strengths = new Map();
    for (const t of onsetsAbs) strengths.set(roundMs(t), 0.6);

    const beats = buildStrictFourFourGrid(
        anchorSec,
        beatSec,
        trimStart,
        trimEnd,
        onsetsAbs,
        refineWin,
        strengths
    );

    return {
        bpm: Math.round(bpm * 10) / 10,
        confidence: 0.85,
        beats,
        downbeatAnchorSec: anchorSec,
        beatSec,
        onsetsSec
    };
}

/**
 * @param {EventBeatGridResult} event
 * @param {number} trimStart
 * @param {number} trimEnd
 */
export function eventBeatGridToMusicalGrid(event, trimStart, trimEnd) {
    const beatSec = event.beatSec;
    const barSec = beatSec * BEATS_PER_BAR;
    const beats = (event.beats || []).filter(
        (b) => b.time >= trimStart - 0.001 && b.time <= trimEnd + 0.001
    );
    return {
        times: beats.map((b) => b.time),
        beatInBar: beats.map((b) => b.beat),
        isDownbeat: beats.map((b) => b.isDownbeat),
        barNumber: beats.map((b) => b.bar),
        anchorSec: event.downbeatAnchorSec,
        beatSec,
        barSec,
        beats
    };
}
