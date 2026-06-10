    smoothMovingAverage(flux, 5);
    smoothMovingAverage(kickFlux, 5);

    const envFlux = computeEnvelopeOnsetFlux(samples, frameCount);
    for (let f = 0; f < frameCount; f++) {
        flux[f] = flux[f] * 0.55 + envFlux[f] * 0.45;
        kickFlux[f] = kickFlux[f] * 0.45 + envFlux[f] * 0.55;
    }

    normalizePeak(flux);
    normalizePeak(kickFlux);

    return { flux, kickFlux, hopSec, frameCount };
}

/** Ataques rítmicos en PCM (envolvente por hop) — complementa flux cuando el espectro se repite. */
function computeEnvelopeOnsetFlux(samples, frameCount) {
    const hop = HOP_SIZE;
    const env = new Float32Array(frameCount);
    for (let f = 0; f < frameCount; f++) {
        const off = f * hop;
        let e = 0;
        let c = 0;
        for (let i = off; i < off + hop && i < samples.length; i++) {
            e += samples[i] * samples[i];
            c++;
        }
        env[f] = c ? Math.sqrt(e / c) : 0;
    }
    smoothMovingAverage(env, 3);
    const envFlux = new Float32Array(frameCount);
    for (let f = 1; f < frameCount; f++) {
        envFlux[f] = Math.max(0, env[f] - env[f - 1]);
    }
    smoothMovingAverage(envFlux, 3);
    normalizePeak(envFlux);
    return envFlux;
}