/**
 * featureEncoder.js
 * =================
 * Convierte el resultado del análisis (BPM, beats, groove, etc.)
 * en un vector numérico de tamaño fijo (32 dims) para Firebase.
 */

export function encodeFeatures(analysisResult) {
    const vector = new Float32Array(32);
    
    // 0: BPM normalizado (60 a 200)
    const bpm = analysisResult.bpm || 120;
    vector[0] = Math.max(0, Math.min(1, (bpm - 60) / 140));
    
    // 1: BPM / 2 normalizado
    vector[1] = Math.max(0, Math.min(1, ((bpm / 2) - 60) / 140));
    
    // 2: Groove
    vector[2] = (analysisResult.groove || 0) / 100;
    
    // 3-10: Histograma de intervalos de beats (simplificado)
    const beats = analysisResult.beats || [];
    let beatSum = 0;
    for(let i=1; i<Math.min(beats.length, 8); i++) {
        vector[2 + i] = (beats[i].time - beats[i-1].time) / 2; // normalizado aprox a 2 sec
    }

    // 11-18: Envelope de onset (simplificado, promedios)
    const onset = analysisResult.onset || [];
    if (onset.length > 0) {
        const step = Math.max(1, Math.floor(onset.length / 8));
        for(let i=0; i<8; i++) {
            let sum = 0;
            for(let j=0; j<step && (i*step + j) < onset.length; j++) {
                sum += onset[i*step + j];
            }
            vector[11 + i] = Math.min(1, sum / step);
        }
    }

    // 19-22: Structure distrib
    const struct = analysisResult.structure;
    if (struct && struct.regions) {
        let total = 0;
        let dist = { intro: 0, drop: 0, break: 0, outro: 0 };
        struct.regions.forEach(r => {
            const duration = r.endTime - r.startTime;
            total += duration;
            if (dist[r.label] !== undefined) dist[r.label] += duration;
            else if (r.label === 'breakdown') dist.break += duration;
        });
        if (total > 0) {
            vector[19] = dist.intro / total;
            vector[20] = dist.drop / total;
            vector[21] = dist.break / total;
            vector[22] = dist.outro / total;
        }
    }

    // 23-26: Tempo stability (simplificado)
    vector[23] = analysisResult.tempoMap ? Math.min(1, analysisResult.tempoMap.length / 10) : 0;
    
    // 27: Downbeat strength
    vector[27] = analysisResult.phase ? analysisResult.phase.confidence : 0;

    // 28-31: Spectral energy (si están disponibles)
    if (analysisResult.stems) {
        const { kickFlux, snareFlux, hihatFlux } = analysisResult.stems;
        vector[28] = avgFlux(kickFlux);
        vector[29] = avgFlux(snareFlux);
        vector[30] = avgFlux(hihatFlux);
        vector[31] = (vector[28] + vector[29] + vector[30]) / 3;
    }

    return Array.from(vector);
}

function avgFlux(arr) {
    if (!arr || !arr.length) return 0;
    let sum = 0;
    for (let i = 0; i < arr.length; i++) sum += arr[i];
    return Math.min(1, sum / arr.length);
}
