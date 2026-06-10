    let bestAnchor = onsets[0].time;
    let bestScore = -Infinity;

    // Barrido de fase sub-beat (no solo onsets discretos)
    const phaseSteps = Math.max(48, Math.ceil(beatSec / 0.003));
    const t0 = Math.max(0, onsets[0].time - beatSec);
    for (let si = 0; si <= phaseSteps; si++) {
        const anchor = t0 + (si / phaseSteps) * beatSec;
        if (anchor >= durationSec) break;
        const sc = scoreAnchor(anchor);
        if (sc > bestScore) {
            bestScore = sc;
            bestAnchor = anchor;
        }
    }

    for (const cand of onsets.slice(0, 32)) {
        const sc = scoreAnchor(cand.time);
        if (sc > bestScore) {
            bestScore = sc;
            bestAnchor = cand.time;
        }
    }

    return {
        firstDownbeat: bestAnchor,
        phaseConfidence: Math.min(0.98, 0.35 + bestScore * 0.02)
    };
}