/**
 * API del editor para escaneo BPM (delega en djBeatGrid.js).
 * Motor: BeatModel neuronal (neural/analysis/beatModel.js).
 */
import {
    analyzeBeatGrid,
    analyzeBeatGridAsync,
    analyzeProBeatGrid,
    getRhythmOnsetsForTrim
} from './djBeatGrid.js';

export { analyzeBeatGrid, analyzeProBeatGrid, getRhythmOnsetsForTrim };

/**
 * Resultado listo para el editor tras escanear un clip con el modelo neuronal.
 * Siempre async — el modelo FFT+BeatModel no puede ejecutarse síncronamente.
 * @param {AudioBuffer} buffer
 * @param {object} [opts]
 */
export async function detectBpmFromAudioBuffer(buffer, opts = {}) {
    const pro = await analyzeBeatGridAsync(buffer, opts);

    if (!pro) return null;
    return {
        bpm: pro.bpm,
        confidence: pro.confidence,
        onsetsSec: pro.onsetsSec ?? [],
        downbeatAnchorSec: pro.anchorSec,
        structure: pro.structure ?? null,
        embedding: pro.embedding ?? null,
        grid: {
            times:      pro.beats.map((b) => b.time),
            beatInBar:  pro.beats.map((b) => b.beat),
            isDownbeat: pro.beats.map((b) => b.isDownbeat),
            barNumber:  pro.beats.map((b) => b.bar),
            anchorSec:  pro.anchorSec,
            beatSec:    pro.beatSec,
            barSec:     pro.beatSec * pro.beatsPerBar,
            beats:      pro.beats
        },
        proBeatGrid: pro
    };
}

