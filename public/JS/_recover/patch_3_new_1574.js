export function analyzeProfessionalBeatGrid(buffer, opts = {}) {
    const trimStart = opts.trimStart ?? 0;
    const trimEnd = opts.trimEnd ?? buffer?.duration ?? 0;
    /** Ventana PCM para BPM/downbeat (p. ej. 120 s); el grid puede extenderse a gridEnd. */
    const gridEnd = opts.gridEnd ?? trimEnd;
    const globalOffset = opts.globalOffset ?? trimStart;

    const { samples, sampleRate, duration } = preparePcmMono44100(buffer, trimStart, trimEnd);
    if (samples.length < FFT_SIZE) {
        return emptyResult(trimStart, gridEnd, opts);
    }

    const { flux, kickFlux, hopSec } = computeSpectralFlux(samples, sampleRate);
    const rawOnsets = detectSpectralOnsets(flux, hopSec, opts);

    const onsets = rawOnsets.map((o) => ({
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
    const firstDownbeat = trimStart + relDownbeat;

    const tempoCurve = computeLocalTempoCurve(rawOnsets, bpm, duration);
    const dynamicTempo = opts.dynamicTempo ?? detectVariableTempo(tempoCurve, bpm);

    const beats = buildDynamicBeatGrid({
        firstDownbeat,
        bpm,
        trimStart,
        trimEnd: gridEnd,
        onsets,
        tempoCurve,
        dynamicTempo,
        globalOffset: 0
    });