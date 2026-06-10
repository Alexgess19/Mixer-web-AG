    const kickHi = binForFreq(250, sampleRate, FFT_SIZE);
    const snareLo = binForFreq(200, sampleRate, FFT_SIZE);
    const snareHi = binForFreq(2000, sampleRate, FFT_SIZE);
    let prevMag = null;

    for (let f = 0; f < frameCount; f++) {
        const off = f * HOP_SIZE;
        const frame = samples.subarray(off, off + FFT_SIZE);
        if (frame.length < FFT_SIZE) break;

        const mag = magnitudeSpectrum(frame);
        let sum = 0;
        let kickSum = 0;
        let snareSum = 0;

        for (let k = 1; k < mag.length; k++) {
            const prev = prevMag?.[k] ?? 0;
            const d = mag[k] - prev;
            if (d > 0) sum += d;
            if (k <= kickHi) {
                if (d > 0) kickSum += d * 1.35;
            }
            if (k >= snareLo && k <= snareHi) {
                if (d > 0) snareSum += d * 1.1;
            }
        }

        flux[f] = sum * 0.45 + kickSum * 0.35 + snareSum * 0.2;
        kickFlux[f] = kickSum;
        prevMag = mag;
    }

    smoothMovingAverage(flux, 5);
    smoothMovingAverage(kickFlux, 5);
    normalizePeak(flux);
    normalizePeak(kickFlux);

    return { flux, kickFlux, hopSec, frameCount };
}