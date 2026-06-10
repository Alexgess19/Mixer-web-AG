/**
 * Cliente async del motor beat grid: Web Worker + caché para pistas largas.
 * Decodifica en hilo principal; FFT/BPM/grid en worker (PCM Float32 @ 44100 Hz).
 * Analiza el trim completo — onsets y grid en toda la pista.
 */
import {
    analyzeProfessionalBeatGrid,
    preparePcmMono44100,
    PRO_BEAT_GRID_ENGINE_VERSION
} from './proBeatGridEngine.js';
import {
    beatGridCacheKey,
    getCachedBeatGridAnalysis,
    setCachedBeatGridAnalysis
} from './proBeatGridCache.js';

const MIN_ANALYZE_SEC = 2;
const WORKER_THRESHOLD_SEC = 45;

/** @type {Worker | null} */
let worker = null;
/** @type {Map<string, { resolve: Function, reject: Function }>} */
const pending = new Map();

function normalizeTrim(buffer, opts = {}) {
    const trimStart = Math.max(0, opts.trimStart ?? 0);
    const trimEnd = opts.trimEnd != null
        ? Math.min(buffer.duration, opts.trimEnd)
        : buffer.duration;
    return { trimStart, trimEnd };
}

function getWorker() {
    if (typeof Worker === 'undefined') return null;
    if (!worker) {
        worker = new Worker(new URL('./proBeatGridWorker.js', import.meta.url), { type: 'module' });
        worker.onmessage = (ev) => {
            const { id, result, error } = ev.data ?? {};
            const job = pending.get(id);
            if (!job) return;
            pending.delete(id);
            if (error) job.reject(new Error(error));
            else job.resolve(result);
        };
        worker.onerror = (err) => {
            for (const [, job] of pending) job.reject(err);
            pending.clear();
            worker = null;
        };
    }
    return worker;
}

function runInWorker(pcm, sampleRate, trimStart, trimEnd, opts) {
    const w = getWorker();
    if (!w) {
        const buffer = {
            sampleRate,
            duration: pcm.length / sampleRate,
            length: pcm.length,
            numberOfChannels: 1,
            getChannelData: () => pcm
        };
        return Promise.resolve(
            analyzeProfessionalBeatGrid(buffer, {
                ...opts,
                trimStart: 0,
                trimEnd: pcm.length / sampleRate,
                gridEnd: trimEnd - trimStart,
                globalOffset: trimStart,
                pcmAlreadyTrimmed: true
            })
        );
    }

    const id = crypto.randomUUID?.() ?? `bg-${Date.now()}-${Math.random()}`;
    const pcmCopy = new Float32Array(pcm);

    return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        w.postMessage(
            {
                id,
                pcm: pcmCopy,
                sampleRate,
                trimStart,
                trimEnd,
                gridEnd: trimEnd,
                opts: { ...opts, globalOffset: trimStart, pcmAlreadyTrimmed: true }
            },
            [pcmCopy.buffer]
        );
    });
}

/**
 * Análisis completo en background (recomendado para clips > 45 s).
 * Procesa todo el trim para onsets, BPM, fase y grid.
 */
export async function analyzeProfessionalBeatGridAsync(buffer, opts = {}) {
    if (!buffer) return null;
    const { trimStart, trimEnd } = normalizeTrim(buffer, opts);
    if (trimEnd - trimStart < MIN_ANALYZE_SEC) return null;

    const cacheKey = beatGridCacheKey(buffer, trimStart, trimEnd, trimEnd);

    const cached = getCachedBeatGridAnalysis(cacheKey);
    if (cached?.beats?.length && cached.analysisVersion === PRO_BEAT_GRID_ENGINE_VERSION) {
        return cached;
    }

    const duration = trimEnd - trimStart;
    const useWorker = opts.useWorker !== false
        && duration >= WORKER_THRESHOLD_SEC
        && typeof Worker !== 'undefined';

    let engineResult;
    if (useWorker) {
        const { samples, sampleRate } = preparePcmMono44100(buffer, trimStart, trimEnd);
        engineResult = await runInWorker(
            samples,
            sampleRate,
            trimStart,
            trimEnd,
            opts
        );
    } else {
        engineResult = analyzeProfessionalBeatGrid(buffer, {
            ...opts,
            trimStart,
            trimEnd,
            gridEnd: trimEnd
        });
    }

    if (engineResult?.beats?.length) {
        engineResult.analysisVersion = PRO_BEAT_GRID_ENGINE_VERSION;
        setCachedBeatGridAnalysis(cacheKey, engineResult);
    }

    return engineResult;
}
