/**
 * Mezcla offline del timeline del editor (previsualización / exportación).
 */
import {
    clipSourceTrimDurationSec,
    clipTimelineDurationSec,
    resolveClipTempoRate
} from './grafemaModel.js';

function gainAtNormalizedT(volumePoints, t) {
    const pts = [...(volumePoints || [{ t: 0, gain: 1 }, { t: 1, gain: 1 }])].sort((a, b) => a.t - b.t);
    for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        if (t >= a.t && t <= b.t) {
            const span = b.t - a.t || 1;
            return a.gain + (b.gain - a.gain) * ((t - a.t) / span);
        }
    }
    return pts[pts.length - 1]?.gain ?? 1;
}

function scheduleVolumeGainEnvelope(gainNode, volumePoints, timelineDur, baseTime, relStart = 0, playDur = timelineDur) {
    if (playDur <= 0 || timelineDur <= 0) return;
    const relEnd = relStart + playDur;
    const tAt = (rel) => (timelineDur > 0 ? Math.max(0, Math.min(1, rel / timelineDur)) : 0);
    const pts = [...(volumePoints || [{ t: 0, gain: 1 }, { t: 1, gain: 1 }])].sort((a, b) => a.t - b.t);
    const breaks = [relStart];
    for (const p of pts) {
        const rel = p.t * timelineDur;
        if (rel > relStart + 1e-6 && rel < relEnd - 1e-6) breaks.push(rel);
    }
    if (relEnd > breaks[breaks.length - 1] + 1e-6) breaks.push(relEnd);

    gainNode.gain.setValueAtTime(gainAtNormalizedT(volumePoints, tAt(breaks[0])), baseTime);
    for (let i = 1; i < breaks.length; i++) {
        const when = baseTime + (breaks[i] - relStart);
        gainNode.gain.linearRampToValueAtTime(gainAtNormalizedT(volumePoints, tAt(breaks[i])), when);
    }
}

/**
 * @param {Array} clips — clips del editor con audioBuffer
 * @param {number} durationSec
 * @param {{ includeMix?: boolean }} opts
 */
export async function bounceTimelineToBuffer(clips, durationSec, opts = {}) {
    const includeMix = opts.includeMix !== false;
    const sampleRate = 44100;
    const channels = 2;
    const length = Math.max(1, Math.ceil(durationSec * sampleRate));
    const ctx = new OfflineAudioContext(channels, length, sampleRate);
    const t0 = ctx.currentTime;

    for (const clip of clips) {
        if (!clip.audioBuffer) continue;
        if (!includeMix && clip.trackId === 'mix') continue;

        const trimStart = clip.trimStart ?? 0;
        const sourceDur = clipSourceTrimDurationSec(clip);
        const timelineDur = clipTimelineDurationSec(clip);
        if (sourceDur <= 0 || timelineDur <= 0) continue;

        const src = ctx.createBufferSource();
        src.buffer = clip.audioBuffer;
        src.playbackRate.value = resolveClipTempoRate(clip);
        const gainNode = ctx.createGain();
        src.connect(gainNode);
        gainNode.connect(ctx.destination);

        scheduleVolumeGainEnvelope(
            gainNode,
            clip.volumePoints,
            timelineDur,
            t0 + clip.startSec
        );

        src.start(t0 + clip.startSec, trimStart, sourceDur);
    }

    return ctx.startRendering();
}

export function audioBufferToWavBlob(buffer) {
    const numCh = buffer.numberOfChannels;
    const sampleRate = buffer.sampleRate;
    const length = buffer.length;
    const bytesPerSample = 2;
    const blockAlign = numCh * bytesPerSample;
    const dataSize = length * blockAlign;
    const buf = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buf);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numCh, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, dataSize, true);

    let offset = 44;
    const chData = [];
    for (let c = 0; c < numCh; c++) chData.push(buffer.getChannelData(c));

    for (let i = 0; i < length; i++) {
        for (let c = 0; c < numCh; c++) {
            const s = Math.max(-1, Math.min(1, chData[c][i]));
            view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
            offset += 2;
        }
    }
    return new Blob([buf], { type: 'audio/wav' });
}
