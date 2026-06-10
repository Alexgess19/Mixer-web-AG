import { StreamingFeatureExtractor } from '../core/featureExtractor.js';
import { processFrames, yieldToUI } from '../core/streaming.js';
import { inferRhythm } from '../core/rhythmLayer.js';
import {
    estimateTempoOverTime,
    averageBpm
} from '../core/tempoModel.js';
import {
    findDownbeatPhase,
    buildElasticGrid,
    elasticGridToBeatGrid,
    computeGroove
} from '../core/alignmentLayer.js';
import { detectStructure } from './structure.js';
import { detectPeaks } from '../core/onsetEngine.js';
import { logger, profile } from '../core/logger.js';
import { encodeFeatures } from '../core/featureEncoder.js';

function estimateTimeSignature(groove) {
    if (groove < 40) return 'Posible 6/8';
    if (groove < 60) return 'Posible 3/4';
    return '4/4';
}

export class BeatModel {
    constructor(audio, sampleRate, duration = 0) {
        this.audio = audio;
        this.sampleRate = sampleRate;
        this.duration = duration || (audio.length / sampleRate);
        this._ctx = null;
        this.prediction = null;
    }

    initPipeline() {
        this._ctx = {
            extractor: new StreamingFeatureExtractor(this.sampleRate),
            stems: null,
            onset: null,
            peaks: [],
            beats: [],
            tempoMap: [],
            phase: null,
            grid: [],
            beatGrid: [],
            structure: null,
            bpm: 120,
            groove: 0,
            timeSignature: '4/4'
        };
        return this._ctx;
    }

    processChunk(chunk, globalOffset) {
        this._ctx.extractor.processChunk(chunk, globalOffset);
    }

    async processFrames(chunkSize = 4096, onProgress = null) {
        const ctx = this._ctx;
        const samples = this.audio;

        await processFrames(
            samples,
            this.sampleRate,
            (chunk, offset) => this.processChunk(chunk, offset),
            chunkSize,
            onProgress
        );
    }

    _runAlgorithmicPipeline(onProgress) {
        const ctx = this._ctx;
        const sr = this.sampleRate;

        profile('algorithmic-pipeline', () => {
            ctx.stems = ctx.extractor.flush();

            const rhythm = inferRhythm(ctx.stems, sr);
            ctx.onset = rhythm.onset;
            ctx.beats = rhythm.beats;
            ctx.peaks = detectPeaks(ctx.onset);

            ctx.tempoMap = estimateTempoOverTime(ctx.beats);
            ctx.bpm = averageBpm(ctx.tempoMap);
        });

        onProgress?.(0.85, 'pipeline algorítmico completado');
    }

    _runAlignmentPhase() {
        const ctx = this._ctx;
        const sr = this.sampleRate;

        return profile('alignment', () => {
            if (!ctx.onset?.length) {
                if (!ctx.stems) ctx.stems = ctx.extractor.flush();
                const rhythm = inferRhythm(ctx.stems, sr);
                ctx.onset = rhythm.onset;
                if (!ctx.beats?.length) ctx.beats = rhythm.beats;
                ctx.peaks = detectPeaks(ctx.onset);
            }

            ctx.phase = findDownbeatPhase(
                ctx.beats,
                ctx.tempoMap,
                ctx.stems?.kickFlux || [],
                sr
            );

            ctx.grid = buildElasticGrid(
                ctx.beats,
                ctx.phase,
                ctx.tempoMap,
                ctx.onset,
                this.duration,
                sr
            );

            ctx.beatGrid = elasticGridToBeatGrid(ctx.grid);
            ctx.structure = detectStructure(ctx.onset, sr);
            ctx.groove = computeGroove(ctx.beats, ctx.beatGrid);
            ctx.timeSignature = estimateTimeSignature(ctx.groove);

            if (!ctx.stems) {
                ctx.stems = { kickFlux: [], snareFlux: [], hihatFlux: [] };
            }

            this.prediction = {
                stems: ctx.stems,
                onset: ctx.onset,
                peaks: ctx.peaks,
                beats: ctx.beats,
                tempoMap: ctx.tempoMap,
                bpm: ctx.bpm,
                phase: ctx.phase,
                downbeat: ctx.phase?.offset ?? 0,
                grid: ctx.grid,
                beatGrid: ctx.beatGrid,
                structure: ctx.structure,
                groove: ctx.groove,
                timeSignature: ctx.timeSignature
            };

            // Calculate embedding
            this.prediction.embedding = encodeFeatures(this.prediction);

            logger.info('BeatModel fit complete', {
                bpm: ctx.bpm,
                tempoSegments: ctx.tempoMap.length,
                beats: ctx.beats.length
            });

            return this.prediction;
        });
    }

    async fit(onProgress) {
        this.initPipeline();
        onProgress?.(0, 'Iniciando análisis…');

        await this.processFrames(4096, (pct) => {
            onProgress?.(pct * 0.15, 'Extrayendo features');
        });
        
        onProgress?.(0.15, 'Features extraídas');
        await yieldToUI();

        onProgress?.(0.5, 'Analizando ritmo…');
        this._runAlgorithmicPipeline(onProgress);

        onProgress?.(0.88, 'Alineando beat grid…');
        await yieldToUI();

        const result = this._runAlignmentPhase();
        onProgress?.(1, 'Análisis completo');
        return result;
    }

    predict() {
        if (!this.prediction) {
            throw new Error('BeatModel: call fit() before predict()');
        }
        return this.prediction;
    }
}

export async function analyzeAudio(audio, sampleRate, duration) {
    const model = new BeatModel(audio, sampleRate, duration);
    await model.fit();
    return model.predict();
}
