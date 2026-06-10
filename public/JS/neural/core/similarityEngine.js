/**
 * similarityEngine.js
 * ===================
 * Calcula similitud entre vectores de canciones.
 */

function cosineSimilarity(vecA, vecB) {
    if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < vecA.length; i++) {
        dot += vecA[i] * vecB[i];
        normA += vecA[i] * vecA[i];
        normB += vecB[i] * vecB[i];
    }
    if (normA === 0 || normB === 0) return 0;
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function rankMatches(targetSong, library) {
    const matches = [];
    for (const song of library) {
        if (song.id === targetSong.id) continue;
        
        const bpmRatio = Math.max(targetSong.bpm, song.bpm) / Math.min(targetSong.bpm, song.bpm);
        let bpmMatch = 0;
        
        // Exact match (+- 5%)
        if (bpmRatio < 1.05) bpmMatch = 1;
        // Double/half time match
        else if (Math.abs(bpmRatio - 2.0) < 0.1) bpmMatch = 0.8;
        
        if (bpmMatch === 0) continue; // Demasiado distinto

        const cosSim = cosineSimilarity(targetSong.embedding, song.embedding);
        const grooveDiff = Math.abs(targetSong.groove - song.groove) / 100;
        const grooveMatch = 1 - grooveDiff;

        const mixScore = 0.5 * cosSim + 0.3 * bpmMatch + 0.2 * grooveMatch;

        matches.push({
            song,
            score: mixScore,
            metrics: { cosSim, bpmMatch, grooveMatch }
        });
    }

    return matches.sort((a, b) => b.score - a.score);
}
