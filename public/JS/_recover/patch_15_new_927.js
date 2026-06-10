    const { flux, kickFlux, hopSec } = computeSpectralFlux(samples, sampleRate);
    let rawOnsets = detectSpectralOnsets(flux, hopSec, opts);
    rawOnsets = refineOnsetsToPcmAttacks(samples, sampleRate, rawOnsets, hopSec);

    const onsetsLocal = rawOnsets.map((o) => ({
        time: trimStart + o.time,
        strength: o.strength
    }));

    const { bpm, confidence: bpmConfidence } = estimateBpmFromOnsets(
        rawOnsets,
        duration,
        { fallbackBpm: opts.fallbackBpm ?? 128 }
    );

    let relDownbeat = detectFirstDownbeat(
        rawOnsets,
        bpm,
        kickFlux,
        hopSec,
        duration
    ).firstDownbeat;
    relDownbeat = optimizeDownbeatPhase(relDownbeat, bpm, rawOnsets, duration);
    const phaseConfidence = Math.min(
        0.98,
        0.4 + scoreGridPhase(relDownbeat, bpm, rawOnsets, duration) * 0.25
    );
    const firstDownbeatLocal = trimStart + relDownbeat;