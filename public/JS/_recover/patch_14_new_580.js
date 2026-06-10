function snapBeatToOnsets(theoreticalTime, onsets, beatSec) {
    const maxWin = Math.max(beatSec * 0.18, 0.04);
    let bestTime = theoreticalTime;
    let bestScore = -Infinity;

    for (const o of onsets) {
        const dt = o.time - theoreticalTime;
        if (Math.abs(dt) > maxWin) continue;
        const earlyBonus = dt <= 0.01 ? 1.25 : dt > 0.04 ? 0.68 : 1;
        const score = o.strength * (1 - Math.abs(dt) / maxWin) * earlyBonus;
        if (score > bestScore) {
            bestScore = score;
            bestTime = o.time;
        }
    }
    return bestTime;
}