import { BeatModel, analyzeAudio } from './beatModel.js';
import { profileAsync } from '../core/logger.js';

/** Pipeline incremental: init → processFrames → finalize (vía BeatModel). */
export class AudioAnalysisPipeline {
    constructor() {
        this.model = null;
    }

    async run(audio, sampleRate, duration, onProgress) {
        this.model = new BeatModel(audio, sampleRate, duration);
        return profileAsync('pipeline', () => this.model.fit(onProgress));
    }

    getModel() {
        return this.model;
    }
}

export { analyzeAudio, BeatModel };
