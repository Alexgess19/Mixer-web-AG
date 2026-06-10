    smoothMovingAverage(flux, 5);
    smoothMovingAverage(kickFlux, 5);
    normalizePeak(flux);
    normalizePeak(kickFlux);

    return { flux, kickFlux, hopSec, frameCount };
}