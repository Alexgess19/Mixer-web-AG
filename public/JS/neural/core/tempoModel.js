function foldBpm(bpm) {
    let b = bpm;
    while (b < 70) b *= 2;
    while (b > 140) b /= 2;
    return b;
}

function median(arr) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
}

export function slidingWindow(items, size) {
    const windows = [];
    for (let i = 0; i <= items.length - size; i++) {
        windows.push(items.slice(i, i + size));
    }
    return windows;
}

/** tempoMap: [{ bpm, start, end }, ...] */
export function estimateTempoOverTime(beats, windowSize = 8) {
    const times = beats.map((b) => (typeof b === 'number' ? b : b.time));
    if (times.length < windowSize) {
        const bpm = times.length >= 2
            ? foldBpm(60 / median(diffArray(times)))
            : 120;
        const end = times[times.length - 1] ?? 0;
        return [{ bpm: Math.round(bpm), start: times[0] ?? 0, end }];
    }

    const windows = slidingWindow(times, windowSize);
    const map = windows.map((w) => {
        const diffs = diffArray(w);
        const med = median(diffs);
        const bpm = med > 0 ? Math.round(foldBpm(60 / med)) : 120;
        return {
            bpm,
            start: w[0],
            end: w[w.length - 1]
        };
    });

    return mergeTempoSegments(map);
}

function diffArray(times) {
    const d = [];
    for (let i = 1; i < times.length; i++) {
        const dt = times[i] - times[i - 1];
        if (dt > 0.2 && dt < 2.5) d.push(dt);
    }
    return d;
}

function mergeTempoSegments(segments) {
    if (!segments.length) return [{ bpm: 120, start: 0, end: 0 }];
    const merged = [segments[0]];
    for (let i = 1; i < segments.length; i++) {
        const prev = merged[merged.length - 1];
        const cur = segments[i];
        if (cur.bpm === prev.bpm) {
            prev.end = cur.end;
        } else {
            merged.push({ ...cur });
        }
    }
    return merged;
}

export function getBpmAtTime(tempoMap, timeSec) {
    if (!tempoMap?.length) return 120;
    for (const seg of tempoMap) {
        if (timeSec >= seg.start && timeSec <= seg.end + 0.001) {
            return seg.bpm;
        }
    }
    return tempoMap[tempoMap.length - 1].bpm;
}

export function averageBpm(tempoMap) {
    if (!tempoMap?.length) return 120;
    let sum = 0;
    let dur = 0;
    for (const s of tempoMap) {
        const d = Math.max(0.001, s.end - s.start);
        sum += s.bpm * d;
        dur += d;
    }
    return dur > 0 ? Math.round(sum / dur) : tempoMap[0].bpm;
}
