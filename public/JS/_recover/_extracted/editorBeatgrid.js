function proBeatGridMatchesClip(clip) {
    if (!clip?.proBeatGrid?.beats?.length || clip.bpmOriginal == null) return false;
    const bpm = normalizeGrafemaBpm(clip.bpmOriginal);
    const pro = clip.proBeatGrid;
    const beatSec = pro.beatSec ?? 60 / bpm;
    return Math.abs((pro.bpm ?? 0) - bpm) < 0.25
        && Math.abs((pro.anchorSec ?? 0) - (clip.beatAnchorSec ?? 0)) < beatSec * 0.2;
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
            barNumber: []
        };
    }

    if (clip.beatGridLocked && proBeatGridMatchesClip(clip)) {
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
            locked: true
        };
    }

    const bpm = normalizeGrafemaBpm(clip.bpmOriginal);
    let anchor = clip.beatAnchorSec != null
        ? Math.max(trimStart, Math.min(trimEnd, clip.beatAnchorSec))
        : detectDownbeatAnchor(onsets, null, beatSec, trimStart, trimEnd);

    const pro = rebuildProBeatGridFromAnchor(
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