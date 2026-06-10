    for (const clip of withBpm) {
        const grid = buildStraightBeatgrid(clip);
        const beatPoints = grid.beats?.length
            ? grid.beats
            : (grid.times ?? []).map((t, i) => ({
                time: t,
                isDownbeat: grid.isDownbeat?.[i] ?? (grid.beatInBar?.[i] === 1)
            }));
        if (!beatPoints.length) continue;
        const hue = clipRhythmHue(clip.id);
        const clipEnd = ctx.clipTimelineEndSec(clip);

        for (const b of beatPoints) {
            const sourceT = b.time ?? b;
            const timelineSec = ctx.sourceBeatToTimelineSec(clip, sourceT);
            if (timelineSec < clip.startSec - 0.02 || timelineSec > clipEnd + 0.02) continue;
            const isDown = b.isDownbeat ?? false;