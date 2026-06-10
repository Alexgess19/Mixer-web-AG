/**
 * Detecta si un blob de audio contiene señal significativa (para descartar capítulos vacíos).
 */
export async function hasSignificantAudio(blob, {
    minActiveRatio = 0.02,
    rmsThreshold = 0.008,
    sampleWindowSec = 0.5
} = {}) {
    if (!blob || blob.size < 1024) return false;

    try {
        const ctx = new AudioContext();
        const arrayBuf = await blob.arrayBuffer();
        const audioBuf = await ctx.decodeAudioData(arrayBuf.slice(0));
        await ctx.close();

        const channel = audioBuf.getChannelData(0);
        const sampleRate = audioBuf.sampleRate;
        const windowSamples = Math.max(1, Math.floor(sampleRate * sampleWindowSec));
        let activeWindows = 0;
        let totalWindows = 0;

        for (let i = 0; i < channel.length; i += windowSamples) {
            let sumSq = 0;
            const end = Math.min(i + windowSamples, channel.length);
            const len = end - i;
            for (let j = i; j < end; j++) sumSq += channel[j] * channel[j];
            const rms = Math.sqrt(sumSq / len);
            totalWindows++;
            if (rms >= rmsThreshold) activeWindows++;
        }

        const ratio = totalWindows ? activeWindows / totalWindows : 0;
        return ratio >= minActiveRatio;
    } catch (e) {
        console.warn('[audioAnalysis] No se pudo analizar, se asume con audio:', e);
        return true;
    }
}
