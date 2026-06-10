/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * ARCHIVO MAESTRO: ESPECTROGRAMA + BEAT GRID  (RadioCola)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Punto de entrada único. Importa desde aquí en lugar de los módulos sueltos:
 *
 *   import {
 *     analyzeBeatGrid,
 *     drawFrequencyBandWaveform,
 *     drawClipBeatgrid,
 *     detectBpmFromAudioBuffer
 *   } from './spectrogramBeatGridMaster.js';
 *
 * ─── MAPA DEL PIPELINE ───────────────────────────────────────────────────────
 *
 * 1. ESPECTROGRAMA (solo visualización, NO usar para BPM)
 *    splitThreeBands          → graves/medios/agudos del PCM
 *    getBandPeaksPerColumn    → una columna por píxel del canvas
 *    drawFrequencyBandWaveform → rojo/naranja/rosa en el clip
 *
 * 2. ANÁLISIS BEAT GRID (sobre PCM mono 44100 Hz, estilo VirtualDJ)
 *    analyzeBeatGrid          → API principal: bpm + beats + anchor + onsets
 *    analyzeBeatGridAsync     → igual en Web Worker (clips > 45 s)
 *    analyzeProfessionalBeatGrid → motor DSP interno (FFT/flux/BPM/grid)
 *
 * 3. RENDERIZADO (archivo único: spectrogramGridRender.js)
 *    getBandPeaksPerColumn    → energía por columna del canvas
 *    drawFrequencyBandWaveform → espectrograma rojo/naranja/blanco
 *    drawClipBeatgrid         → grid estilo VirtualDJ sobre el clip
 *    renderLaneRhythmOverlay  → marcas de compás en el lane del timeline
 *
 * 4. PERSISTENCIA / EDITOR
 *    serializeProBeatGrid     → guardar en Firestore (beat_grid)
 *    deserializeProBeatGrid   → cargar desde Firestore
 *    detectBpmFromAudioBuffer → scan BPM desde editorBpmUi
 *
 * ─── AJUSTES RECOMENDADOS (archivo → constante/función) ───────────────────────
 *
 * | Problema              | Dónde ajustar                                      |
 * |-----------------------|----------------------------------------------------|
 * | BPM incorrecto (octava)| proBeatGridEngine.js → DJ_BPM_ANCHORS, estimateBpmFromOnsets |
 * | Grid desfasado        | proBeatGridEngine.js → optimizeDownbeatPhase, snapBeatToOnsets |
 * | Compases 4/4 rotos    | proBeatGridEngine.js → buildDynamicBeatGrid (índice entero n) |
 * | Página lenta          | proBeatGridCache.js + analyzeBeatGridAsync (worker) |
 * | Grid visual mal       | NO usar alignBeatsToVisualPhase en datos guardados |
 * | Invalidar caché       | PRO_BEAT_GRID_ENGINE_VERSION (subir +1)            |
 *
 * Versión actual del motor: ver PRO_BEAT_GRID_ENGINE_VERSION exportado abajo.
 */

// ─── §2 Bandas DJ / análisis legacy ───────────────────────────────────────────
export {
    buildVisualRhythmSignal,
    detectVisualRhythmPeaks
} from './audioBands.js';

export {
    KICK_BAND_HZ,
    MID_BAND_HZ,
    HIGH_BAND_HZ,
    splitDjBands
} from './dspBands.js';

// ─── §3 RENDER UNIFICADO (spectrogramGridRender.js) ──────────────────────────
export {
    splitVisualBands,
    splitThreeBands,
    getBandPeaksPerColumn,
    getVisualPeakTimesPerColumn,
    snapBeatsToVisualPeaks,
    getBandColors,
    drawFrequencyBandWaveform,
    beatTimeToCanvasX,
    canvasXToBeatTime,
    getWaveformSourceSpanSec,
    getWaveformPixelsPerSecond,
    canvasXToSourceSec,
    sourceSecToCanvasX,
    drawDjBeatGrid,
    drawClipBeatgrid,
    hitTestDjBeatGrid,
    findBeatAnchorNearCanvasX,
    clipRhythmHue,
    renderLaneRhythmOverlay,
    SPECTRUM_BAND_COLORS,
    VISUAL_LOW_CUTOFF_HZ,
    VISUAL_MID_CUTOFF_HZ
} from './spectrogramGridRender.js';

// ─── §4 Utilidades rejilla legacy (fallback / edición manual) ────────────────
/** Construcción de grid desde ancla, snap, fallback si falla el motor espectral */
export {
    BEATS_PER_BAR,
    legacyBeatGridFallback,
    resolveTempoAndPhase,
    optimizeGridAnchor,
    detectDownbeatAnchor,
    buildBeatGridFromAnchor,
    thinToBeatLevel
} from './beatGridAnalysis.js';

// ─── §5 Motor DSP profesional ────────────────────────────────────────────────
/** FFT 2048, spectral flux, autocorrelación BPM, downbeat, grid dinámico 4/4 */
export {
    PRO_BEAT_GRID_ENGINE_VERSION,
    TARGET_SR,
    FFT_SIZE,
    HOP_SIZE,
    MIN_BPM,
    MAX_BPM,
    preparePcmMono44100,
    computeSpectralFlux,
    detectSpectralOnsets,
    detectRhythmOnsetsFromBuffer,
    estimateBpmFromOnsets,
    detectFirstDownbeat,
    buildDynamicBeatGrid,
    analyzeProfessionalBeatGrid,
    rebuildGridFromAnchor,
    beatsToVisualMarkers
} from './proBeatGridEngine.js';

// ─── §6 Caché ────────────────────────────────────────────────────────────────
export {
    beatGridCacheKey,
    getCachedBeatGridAnalysis,
    setCachedBeatGridAnalysis,
    clearBeatGridCache
} from './proBeatGridCache.js';

// ─── §7 Cliente Web Worker ───────────────────────────────────────────────────
export { analyzeProfessionalBeatGridAsync } from './proBeatGridClient.js';

// ─── §8 API djBeatGrid ─────────────────────────────────────────────────────────
/** analyzeBeatGrid, serialización, rebuild desde ancla, utilidades canvas */
export {
    BEAT_GRID_ANALYSIS_VERSION,
    DEFAULT_TIME_SIGNATURE,
    analyzeBeatGrid,
    analyzeProBeatGrid,
    analyzeBeatGridAsync,
    getRhythmOnsetsForTrim,
    musicalGridToProBeatGrid,
    rebuildBeatGridFromAnchor,
    rebuildProBeatGridFromAnchor,
    shiftDownbeatAndRebuild,
    getClipGridPixelsPerSecond,
    proBeatGridToMusicalGrid,
    getBeatsInTimeRange,
    findNearestDownbeat,
    proBeatGridIsCurrent,
    serializeProBeatGrid,
    deserializeProBeatGrid
} from './djBeatGrid.js';


// ─── §9 Render → ver §3 (spectrogramGridRender.js) ────────────────────────────

// ─── §10 Integración editor ───────────────────────────────────────────────────
export {
    buildStraightBeatgrid,
    rebuildClipBeatgrid,
    realignClipBeatgridToCompas,
    ensureClipBeatAnchor,
    findBestBeatAnchor,
    findBestBarAnchor,
    canvasXToSourceSec,
    snapAnchorFromSourceSec,
    wrapPhaseDelta,
    playbackSourceNudgeForCompas,
    getClipBeatIntervalSec
} from './editorBeatgrid.js';

// ─── §12 Detección BPM editor ─────────────────────────────────────────────────
export {
    detectBpmFromAudioBuffer
} from './audioBpmDetect.js';
