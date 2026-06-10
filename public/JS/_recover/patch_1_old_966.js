    const kickHi = binForFreq(250, sampleRate, FFT_SIZE);
    let prevMag = null;
    let prevKick = null;

    for (let f = 0; f < frameCount; f++) {
        const off = f * HOP_SIZE;
        const frame = samples.subarray(off, off + FFT_SIZE);
        if (frame.length < FFT_SIZE) break;

        const mag = magnitudeSpectrum(frame);
        let sum = 0;
        let kickSum = 0;

        for (let k = 1; k < mag.length; k++) {
            const d = mag[k] - (prevMag?.[k] ?? 0);
            if (d > 0) sum += d;
            if (k <= kickHi) {
                const kd = mag[k] - (prevKick?.[k] ?? 0);
                if (kd > 0) kickSum += kd * 1.4;
            }
        }

        flux[f] = sum;
        kickFlux[f] = kickSum;
        prevMag = mag;
        prevKick = mag;
    }

    smoothMovingAverage(flux, 5);
    smoothMovingAverage(kickFlux, 5);
    normalizePeak(flux);
    normalizePeak(kickFlux);

    return { flux, kickFlux, hopSec, frameCount };
}