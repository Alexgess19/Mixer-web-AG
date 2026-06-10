/**
 * Motor espectral de BPM + beat grid para el editor web.
 * Pipeline: flux → BPM → song events (intro/stable/drop) → downbeat musical → grid.
 */
import { detectMusicalDownbeat } from './songEventsScan.js';

export const PRO_BEAT_GRID_ENGINE_VERSION = 14;

export const BEATS_PER_BAR = 4;
export const TARGET_SR = 44100;
export const FFT_SIZE = 2048;
export const HOP_SIZE = 512;
export const MIN_BPM = 60;
export const MAX_BPM = 220;

/** Análisis por chunks en pistas largas (onsets en todo el trim). */
const CHUNK_SEC = 120;
const CHUNK_OVERLAP_SEC = 2.5;
const SINGLE_PASS_MAX_SEC = 420;
const BPM_ONSET_SAMPLE_MAX = 2400;
const PHASE_SCORE_MAX_BEATS = 512;

/** Tempos habituales en software DJ (snap fino tras autocorrelación). */
const DJ_BPM_ANCHORS = Object.freeze([
    60, 62, 63, 65, 67, 70, 72, 74, 75, 76, 80, 82, 84, 85, 87, 88, 90, 92, 94, 95,
    96, 98, 100, 102, 105, 108, 110, 112, 115, 118, 120, 122, 124, 125, 126, 128,
    130, 132, 135, 138, 140, 142, 145, 148, 150, 152, 155, 160, 165, 170, 174, 175,
    180, 185, 190, 200, 205, 210, 220
]);

const _hann = hannWindow(FFT_SIZE);

// ─── Utilidades DSP ───────────────────────────────────────────────────────────

function bpmToLagSec(bpm) {
    return 60 / bpm;
}

function lagSecToBpm(lagSec) {
    return lagSec > 0 ? 60 / lagSec : 0;
}

function binForFreq(freqHz, sampleRate, fftSize) {
    return Math.min(fftSize / 2 - 1, Math.max(0, Math.round((freqHz * fftSize) / sampleRate)));
}

/** Energía espectral en banda de frecuencias (estilo Prueba BPM — kick 20–120 Hz). */
function bandEnergyFromMag(mag, minFreq, maxFreq, sampleRate, fftSize) {
    const binSize = sampleRate / fftSize;
    const startBin = Math.max(1, Math.floor(minFreq / binSize));
    const endBin = Math.min(mag.length - 1, Math.floor(maxFreq / binSize));
    let energy = 0;
    for (let i = startBin; i <= endBin; i++) energy += mag[i];
    return energy;
}

function smoothMovingAverage(arr, win) {
    if (win <= 1 || arr.length < 2) return;
    const half = Math.floor(win / 2);
    const tmp = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i++) {
        let sum = 0;
        let c = 0;
        for (let j = i - half; j <= i + half; j++) {
            if (j < 0 || j >= arr.length) continue;
            sum += arr[j];
            c++;
        }
        tmp[i] = c ? sum / c : arr[i];
    }
    arr.set(tmp);
}

function normalizePeak(arr) {
    let pk = 0;
    for (let i = 0; i < arr.length; i++) if (arr[i] > pk) pk = arr[i];
    if (pk > 1e-9) {
        for (let i = 0; i < arr.length; i++) arr[i] /= pk;
    }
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
        const frac = src - i0;
        out[i] = samples[i0] * (1 - frac) + samples[i1] * frac;
    }
    return out;
}

function hannWindow(n) {
    const w = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / Math.max(1, n - 1)));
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

function nearestOnset(time, onsets, windowSec) {
    let best = null;
    let bestD = windowSec;
    for (const o of onsets) {
        const d = Math.abs(o.time - time);
        if (d <= bestD) {
            bestD = d;
            best = o;
        }
    }
    return best;
}

function mergeNearbyOnsets(onsets, minGapSec) {
    if (!onsets.length) return onsets;
    const sorted = [...onsets].sort((a, b) => a.time - b.time);
    /** @type {{ time: number, strength: number }[]} */
    const out = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
        const o = sorted[i];
        const last = out[out.length - 1];
        if (o.time - last.time < minGapSec) {
            if (o.strength > last.strength) out[out.length - 1] = o;
        } else {
            out.push(o);
        }
    }
    return out;
}

function subsampleOnsets(onsets, maxCount) {
    if (onsets.length <= maxCount) return onsets;
    const step = onsets.length / maxCount;
    /** @type {{ time: number, strength: number }[]} */
    const out = [];
    for (let i = 0; i < maxCount; i++) {
        out.push(onsets[Math.floor(i * step)]);
    }
    return out;
}

function mergeKickAndFluxOnsets(kickOnsets, fluxOnsets, hopSec) {
    const gap = Math.max(hopSec * 2.2, 0.06);
    const merged = fluxOnsets.map((o) => ({ ...o }));
    for (const k of kickOnsets) {
        let found = false;
        for (const m of merged) {
            if (Math.abs(m.time - k.time) < gap) {
                m.strength = Math.max(m.strength, k.strength * 1.18);
                found = true;
                break;
            }
        }
        if (!found) merged.push({ time: k.time, strength: k.strength * 1.12 });
    }
    merged.sort((a, b) => a.time - b.time);
    return mergeNearbyOnsets(merged, gap * 0.85);
}

/** Primer ataque fuerte al inicio del PCM (el flux FFT suele omitir el primer kick). */
function prependLeadingOnset(samples, sampleRate, onsets) {
    if (!samples.length) return onsets;
    const scanLen = Math.min(samples.length, Math.floor(sampleRate * 2.5));
    let peakIdx = 0;
    let peakE = 0;
    for (let i = 0; i < scanLen; i++) {
        const e = samples[i] * samples[i];
        if (e > peakE) {
            peakE = e;
            peakIdx = i;
        }
    }
    if (peakE < 1e-9) return onsets;
    const t0 = peakIdx / sampleRate;
    if (onsets.length && onsets[0].time <= t0 + 0.06) return onsets;
    return [{ time: t0, strength: 1.05 }, ...onsets];
}

/**
 * Onsets espectrales + kick flux sobre todo el trim (chunks si la pista es larga).
 * Tiempos de onsets relativos al inicio del trim (0 = trimStart en archivo).
 */
function detectFullTrackRhythm(buffer, trimStart, trimEnd, opts = {}) {
    const duration = trimEnd - trimStart;
    const pcmAlreadyTrimmed = opts.pcmAlreadyTrimmed === true
        || (opts.globalOffset > 0 && trimStart === 0 && buffer?.duration <= duration + 0.05);

    if (pcmAlreadyTrimmed || duration <= SINGLE_PASS_MAX_SEC) {
        const samples = pcmAlreadyTrimmed
            ? buffer.getChannelData(0)
            : preparePcmMono44100(buffer, trimStart, trimEnd).samples;
        const sampleRate = pcmAlreadyTrimmed ? (buffer.sampleRate ?? TARGET_SR) : TARGET_SR;
        if (samples.length < FFT_SIZE) {
            return {
                rawOnsets: [],
                kickBandOnsets: [],
                kickFlux: new Float32Array(0),
                hopSec: HOP_SIZE / TARGET_SR,
                duration: samples.length / sampleRate
            };
        }

        const { flux, kickFlux, kickBandFlux, hopSec } = computeSpectralFlux(samples, sampleRate);
        const kickBandOnsets = detectKickBandOnsets(kickBandFlux, hopSec);
        const kickOnsets = detectSpectralOnsets(kickFlux, hopSec, {
            ...opts,
            sensitivity: (opts.sensitivity ?? 1) * 0.9,
            minGapSec: opts.minGapSec ?? Math.max(0.06, hopSec * 2)
        });
        let rawOnsets = detectSpectralOnsets(flux, hopSec, opts);
        rawOnsets = mergeKickAndFluxOnsets(kickBandOnsets, rawOnsets, hopSec);
        rawOnsets = mergeKickAndFluxOnsets(kickOnsets, rawOnsets, hopSec);
        rawOnsets = refineOnsetsToPcmAttacks(samples, sampleRate, rawOnsets, hopSec);
        rawOnsets = prependLeadingOnset(samples, sampleRate, rawOnsets);

        return {
            rawOnsets,
            kickBandOnsets,
            kickFlux,
            hopSec,
            duration: samples.length / sampleRate
        };
    }

    /** @type {{ time: number, strength: number }[]} */
    let allOnsets = [];
    /** @type {{ time: number, strength: number }[]} */
    let allKickBandOnsets = [];
    const hopSec = HOP_SIZE / TARGET_SR;
    const totalFrames = Math.ceil(duration / hopSec) + 4;
    const kickFluxFull = new Float32Array(totalFrames);
    let firstChunkSamples = null;
    let firstChunkSr = TARGET_SR;

    for (let chunkStart = trimStart; chunkStart < trimEnd; chunkStart += CHUNK_SEC - CHUNK_OVERLAP_SEC) {
        const chunkEnd = Math.min(trimEnd, chunkStart + CHUNK_SEC);
        const { samples, sampleRate } = preparePcmMono44100(buffer, chunkStart, chunkEnd);
        if (samples.length < FFT_SIZE) continue;
        if (!firstChunkSamples) {
            firstChunkSamples = samples;
            firstChunkSr = sampleRate;
        }

        const { flux, kickFlux, kickBandFlux, hopSec: hs } = computeSpectralFlux(samples, sampleRate);
        const kickBandOnsets = detectKickBandOnsets(kickBandFlux, hs);
        const kickOnsets = detectSpectralOnsets(kickFlux, hs, {
            ...opts,
            sensitivity: (opts.sensitivity ?? 1) * 0.9
        });
        let raw = detectSpectralOnsets(flux, hs, opts);
        raw = mergeKickAndFluxOnsets(kickBandOnsets, raw, hs);
        raw = mergeKickAndFluxOnsets(kickOnsets, raw, hs);
        raw = refineOnsetsToPcmAttacks(samples, sampleRate, raw, hs);

        const relBase = chunkStart - trimStart;
        const overlapSkip = chunkStart > trimStart ? CHUNK_OVERLAP_SEC * 0.5 : 0;

        for (const o of raw) {
            if (chunkStart > trimStart && o.time < overlapSkip) continue;
            allOnsets.push({ time: relBase + o.time, strength: o.strength });
        }

        for (const o of kickBandOnsets) {
            if (chunkStart > trimStart && o.time < overlapSkip) continue;
            allKickBandOnsets.push({ time: relBase + o.time, strength: o.strength });
        }

        const frameOff = Math.round(relBase / hs);
        for (let f = 0; f < kickFlux.length; f++) {
            const idx = frameOff + f;
            if (idx < kickFluxFull.length) {
                kickFluxFull[idx] = Math.max(kickFluxFull[idx], kickFlux[f]);
            }
        }
    }

    if (firstChunkSamples) {
        allOnsets = prependLeadingOnset(firstChunkSamples, firstChunkSr, allOnsets);
        allKickBandOnsets = prependLeadingOnset(firstChunkSamples, firstChunkSr, allKickBandOnsets);
    }
    allOnsets = mergeNearbyOnsets(allOnsets, hopSec * 1.8);
    allKickBandOnsets = mergeNearbyOnsets(allKickBandOnsets, hopSec * 2.5);
    return { rawOnsets: allOnsets, kickBandOnsets: allKickBandOnsets, kickFlux: kickFluxFull, hopSec, duration };
}

function snapToDjAnchor(bpm) {
    let best = bpm;
    let bestD = Infinity;
    for (const anchor of DJ_BPM_ANCHORS) {
        for (const mult of [1, 2, 0.5]) {
            const cand = anchor * mult;
            if (cand < MIN_BPM || cand > MAX_BPM) continue;
            const d = Math.abs(cand - bpm);
            if (d < bestD) {
                bestD = d;
                best = cand;
            }
        }
    }
    return bestD <= 1.5 ? best : bpm;
}

function emptyResult(trimStart, trimEnd, opts = {}) {
    const fb = opts.fallbackBpm ?? 128;
    return {
        analysisVersion: PRO_BEAT_GRID_ENGINE_VERSION,
        engine: 'proBeatGridEngine',
        bpm: fb,
        bpmConfidence: 0.05,
        confidence: 0.05,
        firstDownbeat: trimStart,
        downbeat: trimStart,
        beatInterval: 60 / fb,
        beatsPerBar: BEATS_PER_BAR,
        onsets: [],
        tempoCurve: [],
        beats: [],
        beatGrid: [],
        trimStart,
        trimEnd,
        sampleRate: TARGET_SR,
        fftSize: FFT_SIZE,
        hopSize: HOP_SIZE
    };
}

// ─── PCM @ 44100 ──────────────────────────────────────────────────────────────

/**
 * Decodifica / recorta / mezcla a mono y remuestrea a TARGET_SR.
 * @param {AudioBuffer} buffer
 * @param {number} trimStart
 * @param {number} trimEnd
 */
export function preparePcmMono44100(buffer, trimStart = 0, trimEnd = null) {
    const end = trimEnd ?? buffer?.duration ?? 0;
    const srcRate = buffer?.sampleRate ?? TARGET_SR;
    const startIdx = Math.max(0, Math.floor(trimStart * srcRate));
    const endIdx = Math.max(startIdx, Math.floor(end * srcRate));
    const len = endIdx - startIdx;
    let mono = new Float32Array(len);
    const nCh = buffer?.numberOfChannels ?? 1;

    for (let ch = 0; ch < nCh; ch++) {
        const d = buffer.getChannelData(ch);
        for (let i = 0; i < len; i++) {
            mono[i] += (d[startIdx + i] ?? 0) / nCh;
        }
    }

    if (srcRate !== TARGET_SR) {
        mono = resampleLinear(mono, srcRate, TARGET_SR);
    }

    return {
        samples: mono,
        sampleRate: TARGET_SR,
        duration: mono.length / TARGET_SR
    };
}

// ─── Spectral flux + envolvente PCM ───────────────────────────────────────────

/**
 * Flux espectral (kick + snare) mezclado con envolvente temporal PCM.
 * @param {Float32Array} samples
 * @param {number} sampleRate
 */
export function computeSpectralFlux(samples, sampleRate) {
    const hopSec = HOP_SIZE / sampleRate;
    const frameCount = Math.max(1, Math.floor((samples.length - FFT_SIZE) / HOP_SIZE) + 1);
    const flux = new Float32Array(frameCount);
    const kickFlux = new Float32Array(frameCount);
    const kickBandFlux = new Float32Array(frameCount);

    const kickHi = binForFreq(250, sampleRate, FFT_SIZE);
    const snareLo = binForFreq(200, sampleRate, FFT_SIZE);
    const snareHi = binForFreq(2000, sampleRate, FFT_SIZE);
    let prevMag = null;
    let prevKickBandEnergy = 0;

    for (let f = 0; f < frameCount; f++) {
        const off = f * HOP_SIZE;
        const frame = new Float32Array(FFT_SIZE);
        for (let i = 0; i < FFT_SIZE; i++) {
            frame[i] = (samples[off + i] ?? 0) * _hann[i];
        }
        if (off + FFT_SIZE > samples.length) break;

        const mag = magnitudeSpectrum(frame);
        let sum = 0;
        let kickSum = 0;
        let snareSum = 0;

        for (let k = 1; k < mag.length; k++) {
            const prev = prevMag?.[k] ?? 0;
            const d = mag[k] - prev;
            if (d > 0) sum += d;
            if (k <= kickHi) {
                if (d > 0) kickSum += d * 1.35;
            }
            if (k >= snareLo && k <= snareHi) {
                if (d > 0) snareSum += d * 1.1;
            }
        }

        const kickBandEnergy = bandEnergyFromMag(mag, 20, 120, sampleRate, FFT_SIZE);
        kickBandFlux[f] = Math.max(
            0,
            (kickBandEnergy - prevKickBandEnergy) / (prevKickBandEnergy + 1)
        );
        prevKickBandEnergy = kickBandEnergy;

        flux[f] = sum * 0.45 + kickSum * 0.35 + snareSum * 0.2;
        kickFlux[f] = kickSum;
        prevMag = mag;
    }

    smoothMovingAverage(flux, 5);
    smoothMovingAverage(kickFlux, 5);
    smoothMovingAverage(kickBandFlux, 3);

    const envFlux = computeEnvelopeOnsetFlux(samples, frameCount);
    for (let f = 0; f < frameCount; f++) {
        flux[f] = flux[f] * 0.55 + envFlux[f] * 0.45;
        kickFlux[f] = kickFlux[f] * 0.45 + envFlux[f] * 0.55;
    }

    normalizePeak(flux);
    normalizePeak(kickFlux);
    normalizePeak(kickBandFlux);

    return { flux, kickFlux, kickBandFlux, hopSec, frameCount };
}

/** Ataques rítmicos en PCM (envolvente por hop) — complementa flux cuando el espectro se repite. */
function computeEnvelopeOnsetFlux(samples, frameCount) {
    const hop = HOP_SIZE;
    const env = new Float32Array(frameCount);
    for (let f = 0; f < frameCount; f++) {
        const off = f * hop;
        let e = 0;
        let c = 0;
        for (let i = off; i < off + hop && i < samples.length; i++) {
            e += samples[i] * samples[i];
            c++;
        }
        env[f] = c ? Math.sqrt(e / c) : 0;
    }
    smoothMovingAverage(env, 3);
    const envFlux = new Float32Array(frameCount);
    for (let f = 1; f < frameCount; f++) {
        envFlux[f] = Math.max(0, env[f] - env[f - 1]);
    }
    smoothMovingAverage(envFlux, 3);
    normalizePeak(envFlux);
    return envFlux;
}

/**
 * Onsets desde flux de banda kick (20–120 Hz) — umbral relativo avg×5 como Prueba BPM.
 * Más fiel al pulso rítmico principal que el flux espectral completo.
 */
function detectKickBandOnsets(kickBandFlux, hopSec) {
    if (!kickBandFlux?.length) return [];

    const avg = kickBandFlux.reduce((a, b) => a + b, 0) / kickBandFlux.length;
    const threshold = Math.max(0.04, avg * 5);
    /** @type {{ time: number, strength: number }[]} */
    const onsets = [];
    const minGapSec = Math.max(0.08, hopSec * 2.5);

    for (let f = 1; f < kickBandFlux.length - 1; f++) {
        const current = kickBandFlux[f];
        if (current <= kickBandFlux[f - 1] || current <= kickBandFlux[f + 1]) continue;
        if (current < threshold) continue;

        const time = f * hopSec;
        if (onsets.length && time - onsets[onsets.length - 1].time < minGapSec) {
            const last = onsets[onsets.length - 1];
            if (current > last.strength) onsets[onsets.length - 1] = { time, strength: current };
            continue;
        }
        onsets.push({ time, strength: current * 1.15 });
    }

    return onsets;
}

// ─── Onsets espectrales ───────────────────────────────────────────────────────

/**
 * Picos adaptativos sobre flux normalizado.
 * @param {Float32Array} flux
 * @param {number} hopSec
 * @param {object} [opts]
 * @returns {{ time: number, strength: number }[]}
 */
export function detectSpectralOnsets(flux, hopSec, opts = {}) {
    const sensitivity = opts.sensitivity ?? 1.0;
    const minGapSec = opts.minGapSec ?? Math.max(0.06, hopSec * 2);

    const sorted = Float32Array.from(flux).sort();
    const mid = sorted[Math.floor(sorted.length * 0.5)] || 0;
    const p75 = sorted[Math.floor(sorted.length * 0.75)] || mid;
    const threshold = Math.max(0.04, mid + (p75 - mid) * (0.95 * sensitivity));

    /** @type {{ time: number, strength: number }[]} */
    const onsets = [];

    for (let f = 1; f < flux.length - 1; f++) {
        if (flux[f] < threshold) continue;
        if (flux[f] <= flux[f - 1] || flux[f] <= flux[f + 1]) continue;

        const time = f * hopSec;
        if (onsets.length && time - onsets[onsets.length - 1].time < minGapSec) {
            const last = onsets[onsets.length - 1];
            if (flux[f] > last.strength) {
                onsets[onsets.length - 1] = { time, strength: flux[f] };
            }
            continue;
        }
        onsets.push({ time, strength: flux[f] });
    }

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

/** Puntuación de fase: beats alineados a onsets; penaliza kicks entre tiempos. */
function scoreGridPhase(anchor, bpm, onsets, durationSec) {
    const beatSec = 60 / bpm;
    if (anchor < -0.05 || anchor >= durationSec) return -Infinity;

    let score = 0;
    let hits = 0;
    let offbeat = 0;
    const win = beatSec * 0.18;
    const startN = Math.max(0, Math.ceil(-anchor / beatSec));
    const endN = Math.floor((durationSec - anchor) / beatSec);
    const total = endN - startN + 1;
    const step = total > PHASE_SCORE_MAX_BEATS
        ? Math.max(1, Math.ceil(total / PHASE_SCORE_MAX_BEATS))
        : 1;

    for (let n = startN; n <= endN; n += step) {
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

    for (const o of onsets) {
        const rel = (o.time - anchor) / beatSec;
        const frac = Math.abs(rel - Math.round(rel));
        if (frac > 0.14 && frac < 0.86) offbeat += o.strength;
    }

    const hitRate = hits / Math.max(1, Math.ceil(total / step));
    if (hits < 5 || hitRate < 0.45) return -Infinity;
    return score / hits - offbeat * 0.35;
}

/** Elige la octava de BPM que mejor alinea el grid a los onsets en toda la pista. */
function resolveBpmOctave(bpm, onsets, durationSec) {
    const intervalBpm = bpmFromAdjacentIntervals(onsets);
    const seed = onsets[0]?.time ?? 0;
    /** @type {number[]} */
    const rawCandidates = [];
    for (const base of [bpm, intervalBpm]) {
        if (!base) continue;
        for (const mult of [1, 2, 0.5]) {
            const cand = base * mult;
            if (cand >= MIN_BPM && cand <= MAX_BPM) {
                if (!rawCandidates.some((c) => Math.abs(c - cand) < 1.5)) rawCandidates.push(cand);
            }
        }
    }
    if (!rawCandidates.length) rawCandidates.push(bpm);

    let bestBpm = snapToDjAnchor(bpm);
    let bestCombined = -Infinity;

    for (const cand of rawCandidates) {
        const snapped = snapToDjAnchor(cand);
        const anchor = optimizeDownbeatPhase(seed, snapped, onsets, durationSec);
        const phaseScore = scoreGridPhase(anchor, snapped, onsets, durationSec);
        const intervalBonus = intervalBpm ? -Math.abs(snapped - intervalBpm) * 0.02 : 0;
        const anchorBonus = snappedToDjAnchor(snapped) ? 0.02 : 0;
        const combined = phaseScore + intervalBonus + anchorBonus;
        if (combined > bestCombined) {
            bestCombined = combined;
            bestBpm = snapped;
        }
    }

    return bestBpm;
}

function snappedToDjAnchor(bpm) {
    for (const anchor of DJ_BPM_ANCHORS) {
        if (Math.abs(anchor - bpm) < 0.6) return true;
    }
    return false;
}

/** Estabilidad de tempo 0..1. Grid fijo cuando estabilidad ≥ 0.65. */
function computeTempoStability(onsets, bpm, tempoCurve) {
    const beatSec = 60 / bpm;
    /** @type {number[]} */
    const iois = [];
    for (let i = 1; i < onsets.length; i++) {
        const dt = onsets[i].time - onsets[i - 1].time;
        if (dt >= beatSec * 0.42 && dt <= beatSec * 2.4) iois.push(dt);
    }
    if (iois.length < 6) return 0.45;

    iois.sort((a, b) => a - b);
    const median = iois[Math.floor(iois.length / 2)];
    let variance = 0;
    for (const dt of iois) variance += (dt - median) ** 2;
    variance /= iois.length;
    const cv = median > 1e-6 ? Math.sqrt(variance) / median : 1;
    const ioiRigid = Math.max(0, Math.min(1, 1 - cv * 7.5));

    let curveRigid = 1;
    if (tempoCurve?.length) {
        let spread = 0;
        for (const s of tempoCurve) spread = Math.max(spread, Math.abs(s.bpm - bpm));
        curveRigid = Math.max(0, Math.min(1, 1 - spread / 5.5));
    }

    return Math.min(0.99, Math.round((ioiRigid * 0.62 + curveRigid * 0.38) * 1000) / 1000);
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

// ─── BPM (histograma + autocorrelación + anclas DJ suaves) ────────────────────

/** BPM por histograma de intervalos entre onsets (Prueba BPM — robusto al pulso real). */
function estimateBpmFromHistogram(onsets, opts = {}) {
    const fb = opts.fallbackBpm ?? 128;
    const times = onsets.map((o) => o.time).sort((a, b) => a - b);
    if (times.length < 5) return { bpm: fb, confidence: 0.1, peakCount: 0 };

    /** @type {Record<number, number>} */
    const histogram = {};

    for (let i = 0; i < times.length; i++) {
        for (let j = i + 1; j < Math.min(i + 8, times.length); j++) {
            const interval = times[j] - times[i];
            if (interval < 0.25 || interval > 2) continue;

            let bpm = 60 / interval;
            while (bpm < 70) bpm *= 2;
            while (bpm > 140) bpm /= 2;
            bpm = Math.round(bpm);
            if (bpm < MIN_BPM || bpm > MAX_BPM) continue;

            histogram[bpm] = (histogram[bpm] || 0) + 1;
        }
    }

    let bestBpm = fb;
    let bestCount = 0;
    let secondCount = 0;

    for (const [bpmStr, count] of Object.entries(histogram)) {
        const bpm = Number(bpmStr);
        if (count > bestCount) {
            secondCount = bestCount;
            bestCount = count;
            bestBpm = bpm;
        } else if (count > secondCount) {
            secondCount = count;
        }
    }

    const totalPairs = Object.values(histogram).reduce((a, b) => a + b, 0);
    const dominance = bestCount / Math.max(1, totalPairs);
    const confidence = totalPairs > 0
        ? Math.min(0.95, 0.2 + dominance * 2.8 + (bestCount > secondCount * 1.35 ? 0.12 : 0))
        : 0.1;

    return { bpm: bestBpm, confidence, peakCount: bestCount };
}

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
function estimateBpmAutocorrelation(onsets, durationSec, opts = {}) {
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
            .reduce(
                (best, c) => (Math.abs(c - intervalBpm) < Math.abs(best - intervalBpm) ? c : best),
                bpm
            );
        if (Math.abs(octaveMatch - intervalBpm) < 6) bpm = octaveMatch;
        else if (Math.abs(bpm - intervalBpm) > 10) bpm = intervalBpm;
    }

    bpm = snapToDjAnchor(bpm);

    const confidence = Math.min(0.98, 0.22 + peakV * 0.72 + (intervalBpm ? 0.06 : 0));
    return { bpm: Math.round(bpm * 10) / 10, confidence };
}

/**
 * Combina histograma (pulso real) + autocorrelación (validación).
 * @returns {{ bpm: number, confidence: number }}
 */
export function estimateBpmFromOnsets(onsets, durationSec, opts = {}) {
    if (!onsets.length || durationSec < 2) {
        return { bpm: opts.fallbackBpm ?? 128, confidence: 0.1 };
    }

    const hist = estimateBpmFromHistogram(onsets, opts);
    const ac = estimateBpmAutocorrelation(onsets, durationSec, opts);

    let bpm;
    let confidence;

    if (hist.peakCount >= 4 && hist.confidence >= 0.42) {
        bpm = hist.bpm;
        confidence = hist.confidence;
        if (Math.abs(bpm - ac.bpm) <= 6) {
            confidence = Math.min(0.98, confidence + 0.08);
        } else if (Math.abs(bpm - ac.bpm) > 12 && ac.confidence > 0.55) {
            bpm = ac.bpm;
            confidence = ac.confidence * 0.88;
        }
    } else {
        bpm = ac.bpm;
        confidence = ac.confidence;
        if (Math.abs(bpm - hist.bpm) <= 4 && hist.peakCount >= 2) {
            bpm = hist.bpm;
            confidence = Math.min(0.98, confidence + 0.06);
        }
    }

    bpm = snapToDjAnchor(bpm);
    if (hist.confidence < 0.55) {
        bpm = resolveBpmOctave(bpm, onsets, durationSec);
    }

    confidence = Math.min(0.98, confidence);
    return { bpm: Math.round(bpm * 10) / 10, confidence };
}

// ─── Downbeat / fase 4/4 ──────────────────────────────────────────────────────

/**
 * Primer downbeat (beat 1) en tiempo relativo al trim.
 * @param {{ time: number, strength: number }[]} onsets
 * @param {number} bpm
 * @param {Float32Array} kickFlux
 * @param {number} hopSec
 * @param {number} durationSec
 */
export function detectFirstDownbeat(onsets, bpm, kickFlux, hopSec, durationSec) {
    return detectMusicalDownbeat(onsets, bpm, kickFlux, hopSec, durationSec);
}

// ─── Tempo local (opcional) ───────────────────────────────────────────────────

function computeLocalTempoCurve(onsets, globalBpm, durationSec) {
    if (!onsets?.length || durationSec < 4) return [];
    const beatSec = 60 / globalBpm;
    const win = 8;
    /** @type {{ time: number, bpm: number }[]} */
    const curve = [];

    for (let i = win; i < onsets.length; i++) {
        const slice = [];
        for (let j = i - win; j < i; j++) {
            const dt = onsets[j + 1].time - onsets[j].time;
            if (dt >= beatSec * 0.45 && dt <= beatSec * 2.2) slice.push(dt);
        }
        if (slice.length < 4) continue;
        slice.sort((a, b) => a - b);
        const med = slice[Math.floor(slice.length / 2)];
        const localBpm = Math.max(MIN_BPM, Math.min(MAX_BPM, 60 / med));
        curve.push({ time: onsets[i].time, bpm: Math.round(localBpm * 10) / 10 });
    }
    return curve;
}

function detectVariableTempo(tempoCurve, globalBpm) {
    if (!tempoCurve?.length) return false;
    let spread = 0;
    for (const s of tempoCurve) {
        spread = Math.max(spread, Math.abs(s.bpm - globalBpm));
    }
    return spread > 2.5;
}

function localBpmAt(tempoCurve, relTimeSec, fallbackBpm) {
    if (!tempoCurve?.length) return fallbackBpm;
    let best = tempoCurve[0];
    let bestD = Math.abs(best.time - relTimeSec);
    for (const s of tempoCurve) {
        const d = Math.abs(s.time - relTimeSec);
        if (d < bestD) {
            bestD = d;
            best = s;
        }
    }
    return best.bpm ?? fallbackBpm;
}

// ─── Grid 4/4 dinámico ────────────────────────────────────────────────────────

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

function snapBeatToOnsets(theoreticalTime, onsets, beatSec) {
    const maxWin = Math.max(beatSec * 0.28, 0.035);
    let bestTime = theoreticalTime;
    let bestScore = -Infinity;

    for (const o of onsets) {
        const dt = o.time - theoreticalTime;
        if (dt < -maxWin * 0.4 || dt > maxWin) continue;
        const earlyBonus = dt <= 0.012 ? 1.32 : dt > 0.045 ? 0.62 : 1;
        const score = o.strength * (1 - Math.abs(dt) / maxWin) * earlyBonus;
        if (score > bestScore) {
            bestScore = score;
            bestTime = o.time;
        }
    }

    if (bestScore > 0.12) return bestTime;
    return theoreticalTime;
}

/**
 * Grid 4/4 estricto: índice entero n → compás siempre 4 tiempos entre downbeats.
 * Snap local a onsets espectrales (PCM, no waveform visual).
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
        const localBeatSec = dynamicTempo && tempoCurve?.length
            ? 60 / localBpmAt(tempoCurve, theoretical - trimStart, bpm)
            : globalBeatSec;
        // Grid fijo: el tempo no se deforma beat a beat salvo en tempo variable.
        // Solo en tempo variable se permite snap local a onsets.
        const beatTime = dynamicTempo
            ? snapBeatToOnsets(theoretical, onsets, localBeatSec)
            : theoretical;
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

// ─── API principal ────────────────────────────────────────────────────────────

/**
 * Análisis completo: flux → BPM → downbeat → grid 4/4.
 * @param {AudioBuffer} buffer
 * @param {object} [opts]
 */
export function analyzeProfessionalBeatGrid(buffer, opts = {}) {
    const trimStart = opts.trimStart ?? 0;
    const trimEnd = opts.trimEnd ?? buffer?.duration ?? 0;
    const gridEnd = opts.gridEnd ?? trimEnd;
    const fileOffset = opts.globalOffset ?? 0;

    const rhythm = detectFullTrackRhythm(buffer, trimStart, trimEnd, opts);
    const { rawOnsets, kickBandOnsets, kickFlux, hopSec, duration } = rhythm;

    if (rawOnsets.length < 3) {
        return emptyResult(trimStart + fileOffset, gridEnd + fileOffset, opts);
    }

    const onsetsLocal = rawOnsets.map((o) => ({
        time: trimStart + o.time,
        strength: o.strength
    }));

    const bpmSource = kickBandOnsets?.length >= 5 ? kickBandOnsets : rawOnsets;
    const bpmOnsets = subsampleOnsets(bpmSource, BPM_ONSET_SAMPLE_MAX);
    const { bpm, confidence: bpmConfidence } = estimateBpmFromOnsets(
        bpmOnsets,
        duration,
        { fallbackBpm: opts.fallbackBpm ?? 128 }
    );

    const musical = detectMusicalDownbeat(rawOnsets, bpm, kickFlux, hopSec, duration);
    const relDownbeat = musical.firstDownbeat;
    const phaseConfidence = Math.min(0.98, musical.phaseConfidence);
    const firstDownbeatLocal = trimStart + relDownbeat;

    const tempoCurve = computeLocalTempoCurve(rawOnsets, bpm, duration);
    const tempoStability = computeTempoStability(rawOnsets, bpm, tempoCurve);
    const dynamicTempo = opts.dynamicTempo ?? (
        tempoStability < 0.55 && detectVariableTempo(tempoCurve, bpm)
    );

    const gridTrimStart = fileOffset > 0 ? 0 : trimStart;
    const gridTrimEnd = fileOffset > 0 ? (gridEnd - trimStart) : gridEnd;

    let beats = buildDynamicBeatGrid({
        firstDownbeat: firstDownbeatLocal,
        bpm,
        trimStart: gridTrimStart,
        trimEnd: gridTrimEnd,
        onsets: onsetsLocal,
        tempoCurve,
        dynamicTempo,
        globalOffset: fileOffset
    });

    const scoringOnsets = musical.songEvents.scoringOnsets.length
        ? musical.songEvents.scoringOnsets
        : rawOnsets.filter((o) => o.time < duration * 0.4);
    const gridPhaseScore = scoreGridPhase(
        relDownbeat,
        bpm,
        scoringOnsets,
        Math.min(duration, relDownbeat + (60 / bpm) * 16)
    );
    if (tempoStability < 0.55 && gridPhaseScore < 0.25) {
        beats = consensusPhaseNudge(
            beats,
            onsetsLocal.map((o) => ({ time: o.time + fileOffset, strength: o.strength })),
            bpm
        );
    }

    const beatInterval = 60 / bpm;
    const firstDownbeat = firstDownbeatLocal + fileOffset;
    const onsets = onsetsLocal.map((o) => ({
        time: o.time + fileOffset,
        strength: o.strength
    }));

    return {
        analysisVersion: PRO_BEAT_GRID_ENGINE_VERSION,
        engine: 'proBeatGridEngine',
        bpm,
        bpmConfidence,
        confidence: Math.min(0.99, (bpmConfidence + phaseConfidence) / 2),
        firstDownbeat,
        downbeat: firstDownbeat,
        beatInterval,
        beatsPerBar: BEATS_PER_BAR,
        onsets,
        tempoCurve,
        dynamicTempo,
        beats,
        beatGrid: beats,
        trimStart: trimStart + fileOffset,
        trimEnd: gridEnd + fileOffset,
        sampleRate: TARGET_SR,
        fftSize: FFT_SIZE,
        hopSize: HOP_SIZE
    };
}

/**
 * Onsets espectrales para un trim (misma detección que analyzeProfessionalBeatGrid).
 */
export function detectRhythmOnsetsFromBuffer(buffer, trimStart, trimEnd, opts = {}) {
    const rhythm = detectFullTrackRhythm(buffer, trimStart, trimEnd, opts);
    return rhythm.rawOnsets.map((o) => ({
        time: trimStart + o.time,
        strength: o.strength
    }));
}

/**
 * Reconstruye la rejilla tras mover downbeat o cambiar BPM manualmente.
 */
export function rebuildGridFromAnchor(
    anchorSec,
    bpm,
    trimStart,
    trimEnd,
    onsets = [],
    tempoCurve = [],
    opts = {}
) {
    const dynamicTempo = opts.dynamicTempo ?? (tempoCurve?.length > 0);
    let beats = buildDynamicBeatGrid({
        firstDownbeat: anchorSec,
        bpm,
        trimStart,
        trimEnd,
        onsets,
        tempoCurve,
        dynamicTempo,
        globalOffset: 0
    });

    const durationSec = trimEnd - trimStart;
    const phaseScore = scoreGridPhase(anchorSec, bpm, onsets, durationSec);
    if (phaseScore < 0.25 && !opts.skipPhaseNudge) {
        beats = consensusPhaseNudge(beats, onsets, bpm);
    }

    return {
        analysisVersion: PRO_BEAT_GRID_ENGINE_VERSION,
        engine: 'proBeatGridEngine',
        bpm,
        bpmConfidence: opts.confidence ?? 0.85,
        confidence: opts.confidence ?? 0.85,
        firstDownbeat: anchorSec,
        downbeat: anchorSec,
        beatInterval: 60 / bpm,
        beatsPerBar: BEATS_PER_BAR,
        onsets,
        tempoCurve,
        beats,
        beatGrid: beats,
        trimStart,
        trimEnd,
        sampleRate: TARGET_SR,
        fftSize: FFT_SIZE,
        hopSize: HOP_SIZE
    };
}

/** Convierte beats del motor a marcadores visuales del editor. */
export function beatsToVisualMarkers(beats, opts = {}) {
    const scale = opts.strengthScale ?? 1;
    return (beats ?? []).map((b) => ({
        time: b.time,
        beat: b.beat ?? b.beatNumber ?? 1,
        bar: b.bar ?? b.measure ?? b.measureNumber ?? 1,
        isDownbeat: !!b.isDownbeat,
        strength: (b.strength ?? 0.5) * scale
    }));
}
