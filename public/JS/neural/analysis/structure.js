import { HOP_SIZE } from '../core/featureExtractor.js';

function rms(slice) {
    if (!slice.length) return 0;
    let sum = 0;
    for (const v of slice) sum += v * v;
    return Math.sqrt(sum / slice.length);
}

function spectralCentroidProxy(onsetSlice) {
    let weighted = 0;
    let total = 0;
    for (let i = 0; i < onsetSlice.length; i++) {
        weighted += i * (onsetSlice[i] || 0);
        total += onsetSlice[i] || 0;
    }
    return total > 0 ? weighted / total : 0;
}

function repetitionScore(slice, fullOnset, startIdx) {
    if (startIdx < slice.length) return 0;
    const prev = fullOnset.slice(
        Math.max(0, startIdx - slice.length),
        startIdx
    );
    if (prev.length !== slice.length) return 0;
    let corr = 0;
    for (let i = 0; i < slice.length; i++) {
        corr += slice[i] * prev[i];
    }
    return corr / (slice.length || 1);
}

export function energySegments(onset) {
    const size = 2048;
    const segments = [];
    for (let i = 0; i < onset.length; i += size) {
        const slice = onset.slice(i, i + size);
        if (!slice.length) continue;
        segments.push({
            rms: rms(slice),
            centroid: spectralCentroidProxy(slice),
            repetition: repetitionScore(slice, onset, i),
            startFrame: i,
            endFrame: Math.min(i + size, onset.length)
        });
    }
    return segments;
}

export function detectStructure(onset, sampleRate) {
    const segments = energySegments(onset);
    if (!segments.length) {
        return { segments: [], regions: [], labels: [] };
    }

    const avgRms =
        segments.reduce((s, x) => s + x.rms, 0) / segments.length;
    const avgCent =
        segments.reduce((s, x) => s + x.centroid, 0) / segments.length;

    const regions = [];
    let prevLabel = null;

    for (const seg of segments) {
        let label = 'body';

        if (seg.rms < avgRms * 0.55) {
            label = 'intro';
        } else if (seg.rms > avgRms * 1.45 && seg.centroid > avgCent) {
            label = 'drop';
        } else if (seg.rms < avgRms * 0.8 && seg.repetition > avgRms * 0.3) {
            label = 'break';
        } else if (seg.rms > avgRms * 1.1 && seg.rms < avgRms * 1.4) {
            label = 'build';
        } else if (
            seg.startFrame > onset.length * 0.75 &&
            seg.rms < avgRms * 0.9
        ) {
            label = 'outro';
        }

        const startTime = (seg.startFrame * HOP_SIZE) / sampleRate;
        const endTime = (seg.endFrame * HOP_SIZE) / sampleRate;

        if (label !== prevLabel) {
            regions.push({
                label,
                startTime,
                endTime,
                rms: seg.rms,
                centroid: seg.centroid,
                repetition: seg.repetition
            });
            prevLabel = label;
        } else {
            regions[regions.length - 1].endTime = endTime;
        }
    }

    return {
        segments,
        regions,
        labels: regions.map((r) => r.label)
    };
}
