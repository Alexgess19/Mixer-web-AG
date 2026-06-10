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