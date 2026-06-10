import { logger } from './logger.js';

export class AudioLoader {
    static mixToMono(buffer) {
        if (buffer.numberOfChannels === 1) {
            return buffer.getChannelData(0);
        }
        const mono = new Float32Array(buffer.length);
        for (let c = 0; c < buffer.numberOfChannels; c++) {
            const data = buffer.getChannelData(c);
            for (let i = 0; i < buffer.length; i++) {
                mono[i] += data[i] / buffer.numberOfChannels;
            }
        }
        return mono;
    }

    async loadFile(file) {
        const arrayBuffer = await file.arrayBuffer();
        const ctx = new AudioContext();
        const buffer = await ctx.decodeAudioData(arrayBuffer);
        const mono = AudioLoader.mixToMono(buffer);
        logger.info(
            'Audio loaded',
            buffer.duration.toFixed(2) + 's',
            '@',
            buffer.sampleRate
        );
        return {
            buffer,
            mono,
            sampleRate: buffer.sampleRate,
            duration: buffer.duration
        };
    }
}
