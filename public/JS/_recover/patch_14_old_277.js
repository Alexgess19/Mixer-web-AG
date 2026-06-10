function snapBeatToOnsets(theoreticalTime, onsets, beatSec) {
    let t = theoreticalTime;
    for (const win of SNAP_WINDOWS_MS) {
        const hit = nearestOnset(t, onsets, win);
        if (hit) {
            t = hit.time;
            break;
        }
    }
    return t;
}