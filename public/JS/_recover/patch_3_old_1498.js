export function analyzeProfessionalBeatGrid(buffer, opts = {}) {
    const trimStart = opts.trimStart ?? 0;
    const trimEnd = opts.trimEnd ?? buffer?.duration ?? 0;
    const globalOffset = opts.globalOffset ?? trimStart;

    const { samples, sampleRate, duration } = preparePcmMono44100(buffer, trimStart, trimEnd);
    if (samples.length < FFT_SIZE) {
        return emptyResult(trimStart, trimEnd, opts);
    }

    const { flux, kickFlux, hopSec } = computeSpectralFlux(samples, sampleRate);
    const rawOnsets = detectSpectralOnsets(flux, hopSec, opts);

    // Onsets en tiempo absoluto del clip
    const onsets = rawOnsets.map((o) => ({
        time: trimStart + o.time,
        strength: o.strength
    }));

    const { bpm, confidence: bpmConfidence } = estimateBpmFromOnsets(
        rawOnsets,
        duration,
        { fallbackBpm: opts.fallbackBpm ?? 128 }
    );

    const relKick = kickFlux;
    const { firstDownbeat: relDownbeat, phaseConfidence } = detectFirstDownbeat(
        rawOnsets,
        bpm,
        relKick,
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
        trimEnd,
        onsets,
        tempoCurve,
        dynamicTempo,
        globalOffset: 0
    });