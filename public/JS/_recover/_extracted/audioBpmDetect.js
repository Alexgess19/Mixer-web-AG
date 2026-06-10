/**
 * API del editor para escaneo BPM (delega en djBeatGrid.js).
 */
import {
    analyzeBeatGrid,
    analyzeProBeatGrid,
    getRhythmOnsetsForTrim
} from './djBeatGrid.js';

export { analyzeBeatGrid, analyzeProBeatGrid, getRhythmOnsetsForTrim };

/**
 * Resultado listo para el editor tras escanear un clip.
 * @param {AudioBuffer} buffer
 * @param {Parameters<typeof analyzeBeatGrid>[1]} [opts]
 */
export async function detectBpmFromAudioBuffer(buffer, opts = {}) {
    const pro = analyzeBeatGrid(buffer, opts);
    if (!pro) return null;
    return {
        bpm: pro.bpm,
        confidence: pro.confidence,
        onsetsSec: pro.onsetsSec,
        downbeatAnchorSec: pro.anchorSec,
        grid: {
            times: pro.beats.map((b) => b.time),
            beatInBar: pro.beats.map((b) => b.beat),
            isDownbeat: pro.beats.map((b) => b.isDownbeat),
            barNumber: pro.beats.map((b) => b.bar),
            anchorSec: pro.anchorSec,
            beatSec: pro.beatSec,
            barSec: pro.beatSec * pro.beatsPerBar,
            beats: pro.beats
        },
        proBeatGrid: pro
    };
}
