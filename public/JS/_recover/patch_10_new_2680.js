export function analyzeProfessionalBeatGrid(buffer, opts = {}) {
    const trimStart = opts.trimStart ?? 0;
    const trimEnd = opts.trimEnd ?? buffer?.duration ?? 0;
    /** Ventana PCM para BPM/downbeat (p. ej. 120 s); el grid puede extenderse a gridEnd. */
    const gridEnd = opts.gridEnd ?? trimEnd;
    /** Desplazamiento a tiempo absoluto del archivo (p. ej. worker con PCM recortado). */
    const fileOffset = opts.globalOffset ?? 0;

    const { samples, sampleRate, duration } = preparePcmMono44100(buffer, trimStart, trimEnd);
    if (samples.length < FFT_SIZE) {
        return emptyResult(trimStart + fileOffset, gridEnd + fileOffset, opts);
    }

    const { flux, kickFlux, hopSec } = computeSpectralFlux(samples, sampleRate);
    const rawOnsets = detectSpectralOnsets(flux, hopSec, opts);

    const onsetsLocal = rawOnsets.map((o) => ({
        time: trimStart + o.time,
        strength: o.strength
    }));

    const { bpm, confidence: bpmConfidence } = estimateBpmFromOnsets(
        rawOnsets,
        duration,
        { fallbackBpm: opts.fallbackBpm ?? 128 }
    );

    const { firstDownbeat: relDownbeat, phaseConfidence } = detectFirstDownbeat(
        rawOnsets,
        bpm,
        kickFlux,
        hopSec,
        duration
    );
    const firstDownbeatLocal = trimStart + relDownbeat;

    const tempoCurve = computeLocalTempoCurve(rawOnsets, bpm, duration);
    const dynamicTempo = opts.dynamicTempo ?? detectVariableTempo(tempoCurve, bpm);

    const gridTrimStart = fileOffset > 0 ? 0 : trimStart;
    const gridTrimEnd = fileOffset > 0 ? (gridEnd - trimStart) : gridEnd;

    const beats = buildDynamicBeatGrid({
        firstDownbeat: firstDownbeatLocal,
        bpm,
        trimStart: gridTrimStart,
        trimEnd: gridTrimEnd,
        onsets: onsetsLocal,
        tempoCurve,
        dynamicTempo,
        globalOffset: fileOffset
    });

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
        beats,
        beatGrid: beats,
        trimStart: trimStart + fileOffset,
        trimEnd: gridEnd + fileOffset,
        sampleRate: TARGET_SR,
        fftSize: FFT_SIZE,
        hopSize: HOP_SIZE
    };
}