/**
 * Worker mínimo: delega en spectrogramBeatGridMaster.js (PCM → beat grid en hilo secundario).
 */
import { analyzeProfessionalBeatGrid } from './spectrogramBeatGridMaster.js';

self.onmessage = async (ev) => {
    const { id, pcm, sampleRate, trimStart, trimEnd, gridEnd, opts } = ev.data ?? {};
    try {
        if (!pcm?.length) {
            self.postMessage({ id, error: 'PCM vacío' });
            return;
        }
        const sr = sampleRate ?? 44100;
        const pcmDuration = pcm.length / sr;
        const buffer = {
            sampleRate: sr,
            duration: pcmDuration,
            length: pcm.length,
            numberOfChannels: 1,
            getChannelData: () => pcm
        };
        const result = analyzeProfessionalBeatGrid(buffer, {
            trimStart: 0,
            trimEnd: pcmDuration,
            gridEnd: (gridEnd ?? trimEnd ?? pcmDuration) - (trimStart ?? 0),
            globalOffset: trimStart ?? 0,
            maxAnalyzeSec: opts.maxAnalyzeSec,
            dynamicTempo: opts.dynamicTempo,
            fallbackBpm: opts.fallbackBpm,
            sensitivity: opts.sensitivity
        });
        self.postMessage({ id, result });
    } catch (err) {
        self.postMessage({ id, error: String(err?.message ?? err) });
    }
};
