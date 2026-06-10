/** Cede el hilo principal para evitar freeze en análisis largo. */
export function yieldToUI() {
    return new Promise((resolve) => setTimeout(resolve, 0));
}

export async function processFrames(samples, sr, processChunk, chunkSize = 4096, onProgress = null) {
    let lastYieldTime = performance.now();
    for (let i = 0; i < samples.length; i += chunkSize) {
        const end = Math.min(i + chunkSize, samples.length);
        processChunk(samples.subarray(i, end), i);
        
        // Reportar progreso y ceder CPU cada 15ms
        if (performance.now() - lastYieldTime > 15) {
            if (onProgress) {
                const pct = i / samples.length;
                onProgress(pct);
            }
            await yieldToUI();
            lastYieldTime = performance.now();
        }
    }
}
