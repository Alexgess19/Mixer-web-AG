    let bestAnchor = onsets[0].time;
    let bestScore = -Infinity;

    const scoreCandidates = [];

    // Barrido de fase sub-beat (no solo onsets discretos)
    const phaseSteps = Math.max(48, Math.ceil(beatSec / 0.003));
    const t0 = Math.max(0, onsets[0].time - beatSec);
    for (let si = 0; si <= phaseSteps; si++) {
        const anchor = t0 + (si / phaseSteps) * beatSec;
        if (anchor >= durationSec) break;
        scoreCandidates.push({ anchor, score: scoreAnchor(anchor) });
    }

    for (const cand of onsets.slice(0, 32)) {
        for (let k = 0; k < BEATS_PER_BAR; k++) {
            const anchor = cand.time - k * beatSec;
            if (anchor < -0.05 || anchor >= durationSec) continue;
            scoreCandidates.push({ anchor, score: scoreAnchor(anchor) });
        }
    }

    for (const { anchor, score } of scoreCandidates) {
        if (score > bestScore) {
            bestScore = score;
            bestAnchor = anchor;
        }
    }

    // Empate (house/techno con kick en cada beat): fase más temprana alineada al primer onset.
    const topScore = bestScore > 0 ? bestScore : 0;
    const threshold = topScore * 0.97;
    const firstOnset = onsets[0].time;
    let refined = bestAnchor;
    for (const { anchor, score } of scoreCandidates) {
        if (score < threshold) continue;
        const closerToStart = Math.abs(anchor - firstOnset) < Math.abs(refined - firstOnset) - 0.02;
        const earlier = anchor < refined - 0.02 && score >= topScore * 0.99;
        if (closerToStart || earlier) refined = anchor;
    }
    bestAnchor = Math.max(0, refined);

    return {
        firstDownbeat: bestAnchor,
        phaseConfidence: Math.min(0.98, 0.35 + bestScore * 0.02)
    };
}