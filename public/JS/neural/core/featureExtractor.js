import { FFT } from '../fft.js';
import { logger } from './logger.js';

export const FFT_SIZE = 2048;
export const HOP_SIZE = FFT_SIZE / 2; // 50% overlap

const fft = new FFT(FFT_SIZE);
const hannWindow = new Float32Array(FFT_SIZE);
const frameBuffer = new Float32Array(FFT_SIZE);
const spectrumReuse = [];

for (let i = 0; i < FFT_SIZE; i++) {
    hannWindow[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
}

function getBandEnergy(spectrum, minFreq, maxFreq, sr) {
    const binSize = sr / FFT_SIZE;
    const startBin = Math.floor(minFreq / binSize);
    const endBin = Math.floor(maxFreq / binSize);
    let energy = 0;
    for (let b = startBin; b <= endBin && b < spectrum.length; b++) {
        energy += spectrum[b];
    }
    return energy;
}

function processFrameWindow(samples, pos, sr, state) {
    for (let i = 0; i < FFT_SIZE; i++) {
        const idx = pos + i;
        const s = idx < samples.length ? samples[idx] : 0;
        frameBuffer[i] = s * hannWindow[i];
    }

    const spec = fft.magnitude(fft.transform(frameBuffer));
    for (let i = 0; i < spec.length; i++) spectrumReuse[i] = spec[i];

    const subKick = getBandEnergy(spectrumReuse, 20, 60, sr);
    const bodyKick = getBandEnergy(spectrumReuse, 60, 140, sr);
    const kick = 0.7 * subKick + 1.3 * bodyKick;
    const snare = getBandEnergy(spectrumReuse, 120, 400, sr);
    const hihat = getBandEnergy(spectrumReuse, 2000, 8000, sr);

    state.kickFlux.push(Math.max(0, (kick - state.prevKick) / (state.prevKick + 1)));
    state.snareFlux.push(Math.max(0, (snare - state.prevSnare) / (state.prevSnare + 1)));
    state.hihatFlux.push(Math.max(0, (hihat - state.prevHihat) / (state.prevHihat + 1)));

    state.prevKick = kick;
    state.prevSnare = snare;
    state.prevHihat = hihat;
}

/**
 * Acumula muestras por chunks; FFT procesada en cada chunk (streaming real).
 */
export class StreamingFeatureExtractor {
    constructor(sampleRate) {
        this.sr = sampleRate;
        this.kickFlux = [];
        this.snareFlux = [];
        this.hihatFlux = [];
        this.prevKick = 0;
        this.prevSnare = 0;
        this.prevHihat = 0;
        this.flushed = false;

        // Buffer de solapamiento — debe ser al menos FFT_SIZE-1 para no desbordarse
        this._overlap = new Float32Array(FFT_SIZE);
        this._overlapLen = 0;
    }

    processChunk(chunk) {
        if (this.flushed) return;

        // Combinar solapamiento anterior con el nuevo chunk
        const combined = new Float32Array(this._overlapLen + chunk.length);
        combined.set(this._overlap.subarray(0, this._overlapLen), 0);
        combined.set(chunk, this._overlapLen);

        const state = {
            kickFlux: this.kickFlux,
            snareFlux: this.snareFlux,
            hihatFlux: this.hihatFlux,
            prevKick: this.prevKick,
            prevSnare: this.prevSnare,
            prevHihat: this.prevHihat
        };

        let pos = 0;
        while (pos + FFT_SIZE <= combined.length) {
            processFrameWindow(combined, pos, this.sr, state);
            pos += HOP_SIZE;
        }

        // Guardar muestras sobrantes para el siguiente chunk
        const remaining = combined.length - pos;
        if (remaining > 0) {
            this._overlap.set(combined.subarray(pos), 0);
            this._overlapLen = remaining;
        } else {
            this._overlapLen = 0;
        }

        this.prevKick = state.prevKick;
        this.prevSnare = state.prevSnare;
        this.prevHihat = state.prevHihat;
    }

    flush() {
        if (this.flushed) return this.getStems();
        this.flushed = true;
        logger.info('Feature frames:', this.kickFlux.length);
        return this.getStems();
    }

    getStems() {
        return {
            kickFlux: this.kickFlux,
            snareFlux: this.snareFlux,
            hihatFlux: this.hihatFlux
        };
    }
}

export function createStemFluxBatch(samples, sr) {
    const ex = new StreamingFeatureExtractor(sr);
    ex.processChunk(samples);
    return ex.flush();
}
