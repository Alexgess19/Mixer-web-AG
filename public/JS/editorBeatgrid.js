import { normalizeGrafemaBpm } from './grafemaModel.js';
import {
    BEATS_PER_BAR,
    buildBeatGridFromAnchor,
    detectDownbeatAnchor,
    findBestBarAnchor as findBestBarAnchorBase
} from './beatGridAnalysis.js';
import {
    proBeatGridIsCurrent,
    proBeatGridToMusicalGrid,
    rebuildBeatGridFromAnchor,
    musicalGridToProBeatGrid
} from './djBeatGrid.js';

function proBeatGridMatchesClip(clip) {
    if (!clip?.proBeatGrid?.beats?.length || clip.bpmOriginal == null) return false;
    const bpm = normalizeGrafemaBpm(clip.bpmOriginal);
    return proBeatGridIsCurrent(clip.proBeatGrid, bpm, clip.beatAnchorSec);
}

export function getClipBeatIntervalSec(clip) {
    const bpm = clip?.bpmOriginal ?? clip?.proBeatGrid?.bpm;
    return bpm ? 60 / bpm : 0;
}

function filterMusicalGridToTrim(musical, trimStart, trimEnd) {
    const times = [];
    const beatInBar = [];
    const isDownbeat = [];
    const barNumber = [];
    const beats = [];
    for (let i = 0; i < (musical.times?.length ?? 0); i++) {
        const t = musical.times[i];
        if (t < trimStart - 0.001 || t > trimEnd + 0.001) continue;
        times.push(t);
        beatInBar.push(musical.beatInBar?.[i] ?? 1);
        isDownbeat.push(!!(musical.isDownbeat?.[i] ?? (musical.beatInBar?.[i] === 1)));
        barNumber.push(musical.barNumber?.[i] ?? 1);
        if (musical.beats?.[i]) beats.push(musical.beats[i]);
    }
    return {
        times,
        beatInBar,
        isDownbeat,
        barNumber,
        anchorSec: musical.anchorSec,
        beatSec: musical.beatSec,
        barSec: musical.barSec,
        beats
    };
}

export function buildStraightBeatgrid(clip, onsetsSec = null) {
    const beatSec = getClipBeatIntervalSec(clip);
    const trimStart = clip.trimStart ?? 0;
    const trimEnd = clip.trimEnd ?? clip.durationSec ?? trimStart;
    const onsets = onsetsSec ?? clip.rhythmOnsetsSec ?? [];

    if (!beatSec || trimEnd - trimStart < 0.05) {
        return {
            times: [],
            anchorSec: trimStart,
            beatSec: beatSec ?? 0,
            barSec: 0,
            beatInBar: [],
            isDownbeat: [],
            barNumber: [],
            beats: []
        };
    }

    if (proBeatGridMatchesClip(clip)) {
        const musical = filterMusicalGridToTrim(
            proBeatGridToMusicalGrid(clip.proBeatGrid),
            trimStart,
            trimEnd
        );
        return {
            ...musical,
            beats: clip.proBeatGrid.beats.filter(
                (b) => b.time >= trimStart - 0.001 && b.time <= trimEnd + 0.001
            ),
            beatsPerBar: clip.proBeatGrid.beatsPerBar ?? BEATS_PER_BAR,
            locked: !!clip.proBeatGrid.locked
        };
    }

    const bpm = normalizeGrafemaBpm(clip.bpmOriginal);
    let anchor = clip.beatAnchorSec != null
        ? Math.max(trimStart, Math.min(trimEnd, clip.beatAnchorSec))
        : detectDownbeatAnchor(onsets, null, beatSec, trimStart, trimEnd);

    const pro = rebuildBeatGridFromAnchor(
        bpm,
        anchor,
        trimStart,
        trimEnd,
        onsets,
        { locked: !!clip.beatGridLocked }
    );

    if (pro?.beats?.length) {
        const musical = proBeatGridToMusicalGrid(pro);
        return {
            ...filterMusicalGridToTrim(musical, trimStart, trimEnd),
            beats: pro.beats.filter(
                (b) => b.time >= trimStart - 0.001 && b.time <= trimEnd + 0.001
            ),
            beatsPerBar: pro.beatsPerBar ?? BEATS_PER_BAR,
            locked: !!pro.locked,
            proBeatGrid: pro
        };
    }

    const musical = buildBeatGridFromAnchor(anchor, beatSec, trimStart, trimEnd, onsets);
    const fallback = musicalGridToProBeatGrid(bpm, musical, {
        beatsPerBar: BEATS_PER_BAR,
        locked: !!clip.beatGridLocked
    });
    return {
        ...musical,
        beats: fallback.beats,
        beatsPerBar: fallback.beatsPerBar,
        locked: fallback.locked
    };
}

export function canvasXToSourceSec(canvasX, trimStart, sourceSpanSec, canvasWidth) {
    if (canvasWidth <= 0) return trimStart;
    return trimStart + (canvasX / canvasWidth) * sourceSpanSec;
}

export function snapAnchorFromSourceSec(clip, sourceSec, onsetsSec = []) {
    const trimStart = clip?.trimStart ?? 0;
    const trimEnd = clip?.trimEnd ?? clip?.durationSec ?? trimStart;
    let best = Math.max(trimStart, Math.min(trimEnd, sourceSec));
    let bestD = Math.max(0.04, getClipBeatIntervalSec(clip) * 0.18 || 0.08);
    for (const onset of onsetsSec) {
        const d = Math.abs(onset - sourceSec);
        if (d < bestD) {
            best = onset;
            bestD = d;
        }
    }
    return best;
}

export function ensureClipBeatAnchor(clip, onsetsSec = []) {
    if (clip?.beatAnchorSec != null) return clip.beatAnchorSec;
    const beatSec = getClipBeatIntervalSec(clip);
    const trimStart = clip?.trimStart ?? 0;
    const trimEnd = clip?.trimEnd ?? clip?.durationSec ?? trimStart;
    const anchor = detectDownbeatAnchor(onsetsSec, null, beatSec, trimStart, trimEnd);
    clip.beatAnchorSec = anchor;
    return anchor;
}

export function findBestBeatAnchor(onsetsSec = [], beatSec, trimStart = 0, trimEnd = Infinity) {
    if (!onsetsSec.length) return trimStart;
    const win = Math.max(0.04, beatSec * 0.18);
    let best = onsetsSec[0];
    let bestScore = -Infinity;
    for (const onset of onsetsSec) {
        if (onset < trimStart - 0.01 || onset > trimEnd + 0.01) continue;
        let score = 0;
        for (const other of onsetsSec) {
            const beatsAway = Math.abs(other - onset) / beatSec;
            const residue = Math.abs(beatsAway - Math.round(beatsAway)) * beatSec;
            if (residue <= win) score += 1 - residue / win;
        }
        if (score > bestScore) {
            bestScore = score;
            best = onset;
        }
    }
    return best;
}

export function findBestBarAnchor(onsetsSec = [], beatSec, trimStart = 0, trimEnd = Infinity) {
    return findBestBarAnchorBase(onsetsSec, beatSec, trimStart, trimEnd);
}

export function rebuildClipBeatgrid(clip, anchorSec = null, onsetsSec = null) {
    const bpm = clip?.bpmOriginal != null
        ? normalizeGrafemaBpm(clip.bpmOriginal)
        : normalizeGrafemaBpm(clip?.proBeatGrid?.bpm ?? 0);
    if (!bpm) return null;
    const trimStart = clip?.trimStart ?? 0;
    const trimEnd = clip?.trimEnd ?? clip?.durationSec ?? trimStart;
    const onsets = onsetsSec ?? clip?.rhythmOnsetsSec ?? [];
    const anchor = anchorSec ?? ensureClipBeatAnchor(clip, onsets);
    const pro = rebuildBeatGridFromAnchor(bpm, anchor, trimStart, trimEnd, onsets, {
        locked: !!clip?.beatGridLocked,
        confidence: clip?.proBeatGrid?.confidence
    });
    if (!pro) return null;
    const musical = filterMusicalGridToTrim(proBeatGridToMusicalGrid(pro), trimStart, trimEnd);
    return {
        ...musical,
        beats: pro.beats.filter((b) => b.time >= trimStart - 0.001 && b.time <= trimEnd + 0.001),
        beatsPerBar: pro.beatsPerBar ?? BEATS_PER_BAR,
        locked: !!pro.locked,
        proBeatGrid: pro
    };
}

export function realignClipBeatgridToCompas(clip, onsetsSec = null) {
    const beatSec = getClipBeatIntervalSec(clip);
    if (!beatSec) return null;
    const trimStart = clip?.trimStart ?? 0;
    const trimEnd = clip?.trimEnd ?? clip?.durationSec ?? trimStart;
    const onsets = onsetsSec ?? clip?.rhythmOnsetsSec ?? [];
    const anchor = findBestBarAnchor(onsets, beatSec, trimStart, trimEnd);
    clip.beatAnchorSec = anchor;
    return rebuildClipBeatgrid(clip, anchor, onsets);
}

export function wrapPhaseDelta(delta, cycle = 4) {
    let out = delta % cycle;
    if (out > cycle / 2) out -= cycle;
    if (out < -cycle / 2) out += cycle;
    return out;
}

export function playbackSourceNudgeForCompas(clip, refClip, atSec, clipStretch = 1, refStretch = 1, cycle = 4) {
    if (!clip || !refClip) return 0;
    const clipGrid = buildStraightBeatgrid(clip);
    const refGrid = buildStraightBeatgrid(refClip);
    if (!clipGrid.beatSec || !refGrid.beatSec) return 0;

    const clipTrim = clip.trimStart ?? 0;
    const refTrim = refClip.trimStart ?? 0;
    const clipRel = atSec - (clip.startSec ?? 0);
    const refRel = atSec - (refClip.startSec ?? 0);
    if (clipRel < -0.02 || refRel < -0.02) return 0;

    const clipSource = clipTrim + clipRel / clipStretch;
    const refSource = refTrim + refRel / refStretch;
    const clipPhase = (clipSource - clipGrid.anchorSec) / clipGrid.beatSec;
    const refPhase = (refSource - refGrid.anchorSec) / refGrid.beatSec;
    return wrapPhaseDelta(refPhase - clipPhase, cycle) * clipGrid.beatSec;
}
