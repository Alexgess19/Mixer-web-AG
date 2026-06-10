/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * RENDER UNIFICADO: ESPECTROGRAMA + BEAT GRID (RadioCola)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Un solo archivo para TODO lo visual del clip y la pista:
 *   • Separación de bandas (graves / medios / agudos) para el canvas
 *   • Espectrograma por columnas (rojo / naranja / blanco)
 *   • Beat grid estilo VirtualDJ (regla, compases, downbeats rojos)
 *   • Overlay de ritmo en el lane del timeline (DOM)
 *   • Conversión tiempo ↔ píxeles y hit-test para edición
 *
 * El análisis BPM/onsets NO vive aquí — solo dibujo. Datos del grid vienen de
 * `clip.proBeatGrid` o `buildStraightBeatgrid()` en editorBeatgrid.js.
 *
 * SECCIONES (buscar "§"):
 *   §1  Constantes y colores
 *   §2  Filtros de bandas (visual)
 *   §3  Datos por columna del canvas
 *   §4  Dibujo del espectrograma
 *   §5  Matemática tiempo ↔ canvas
 *   §6  Dibujo beat grid (estilo VDJ)
 *   §7  API del clip (drawClipBeatgrid)
 *   §8  Hit-test (edición de ancla / beats)
 *   §9  Overlay de ritmo en el lane
 */

import { normalizeGrafemaBpm } from './grafemaModel.js';
import { BEATS_PER_BAR } from './beatGridAnalysis.js';
import {
    getBeatsInTimeRange,
    getClipGridPixelsPerSecond,
    musicalGridToProBeatGrid
} from './djBeatGrid.js';
import { buildStraightBeatgrid } from './editorBeatgrid.js';

// ═══════════════════════════════════════════════════════════════════════════
// §1 CONSTANTES Y COLORES
// ═══════════════════════════════════════════════════════════════════════════

/** Cortes Hz para la waveform visual del editor (no confundir con bandas DJ del motor BPM). */
export const VISUAL_LOW_CUTOFF_HZ = 220;
export const VISUAL_MID_CUTOFF_HZ = 2400;

/** Colores del espectrograma por banda (columnas del canvas). */
export const SPECTRUM_BAND_COLORS = Object.freeze({
    low: '#85D6E7',      /* Inner core (bright cyan) for kicks/bass */
    mid: '#068DB2',      /* Medium layer */
    high: '#01426A',     /* Outer background body (dark blue) for noise/hi-hats */
    centerLine: 'rgba(255,255,255,0.15)'
});

/** Paleta del beat grid (VirtualDJ / Rekordbox). */
const GRID_COLORS = Object.freeze({
    rulerBg: 'rgba(12, 16, 28, 0.92)',
    barAltA: 'rgba(255, 255, 255, 0.03)',
    barAltB: 'rgba(255, 255, 255, 0.07)',
    beatLine: 'rgba(140, 148, 170, 0.42)',
    beatLineStrong: 'rgba(170, 178, 195, 0.55)',
    downLine: 'rgba(255, 72, 92, 0.88)',
    downLineEdit: 'rgba(255, 55, 75, 0.98)',
    beatSquare: 'rgba(160, 168, 185, 0.75)',
    downSquare: 'rgba(255, 65, 85, 0.95)',
    anchorTriangle: 'rgba(255, 55, 75, 0.98)',
    beatNumber: 'rgba(180, 186, 200, 0.6)',
    lockTint: 'rgba(255, 200, 80, 0.15)',
    anchorLine: 'rgba(46, 204, 113, 0.95)',
    anchorLineIdle: 'rgba(46, 204, 113, 0.55)'
});

// ═══════════════════════════════════════════════════════════════════════════
// §2 FILTROS DE BANDAS (solo visualización)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Filtro pasa-bajos de un polo (suavizado exponencial).
 * @param {Float32Array} signal
 * @param {number} sampleRate
 * @param {number} cutoffHz
 */
function visualLowPass(signal, sampleRate, cutoffHz) {
    const out = new Float32Array(signal.length);
    if (!signal?.length || sampleRate <= 0 || cutoffHz <= 0) return out;
    const dt = 1 / sampleRate;
    const rc = 1 / (2 * Math.PI * cutoffHz);
    const alpha = dt / (rc + dt);
    let y = 0;
    for (let i = 0; i < signal.length; i++) {
        y += alpha * (signal[i] - y);
        out[i] = y;
    }
    return out;
}

/** Resta dos señales sample a sample (misma longitud). */
function subtractSignals(a, b) {
    const len = Math.min(a.length, b.length);
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) out[i] = a[i] - b[i];
    return out;
}

/** Normaliza low/mid/high al pico global para que el canvas use rango 0–1. */
function peakNormalizeBands(...bands) {
    let peak = 0;
    for (const band of bands) {
        for (let i = 0; i < band.length; i++) {
            peak = Math.max(peak, Math.abs(band[i]));
        }
    }
    if (peak < 1e-9) return;
    for (const band of bands) {
        for (let i = 0; i < band.length; i++) band[i] /= peak;
    }
}

/**
 * Divide el PCM en tres bandas para el espectrograma del clip.
 * Graves ≈ kick/bombo, medios = cuerpo, agudos = hats/brillos.
 */
export function splitVisualBands(samples, sampleRate) {
    const low = visualLowPass(samples, sampleRate, VISUAL_LOW_CUTOFF_HZ);
    const lowMid = visualLowPass(samples, sampleRate, VISUAL_MID_CUTOFF_HZ);
    const mid = subtractSignals(lowMid, low);
    const high = subtractSignals(samples, lowMid);
    peakNormalizeBands(low, mid, high);
    return { low, mid, high };
}

// Alias histórico (waveformFreqRender / audioBands).
export const splitThreeBands = splitVisualBands;

// ═══════════════════════════════════════════════════════════════════════════
// §3 DATOS POR COLUMNA DEL CANVAS
// ═══════════════════════════════════════════════════════════════════════════

/** Normaliza cada columna al máximo local para contraste uniforme. */
function normalizeColumnPeaks(low, mid, high) {
    const len = Math.min(low.length, mid.length, high.length);
    for (let i = 0; i < len; i++) {
        const peak = Math.max(low[i], mid[i], high[i], 1e-9);
        low[i] /= peak;
        mid[i] /= peak;
        high[i] /= peak;
    }
}

/**
 * Calcula la energía low/mid/high por cada columna del canvas.
 * Una columna = un rango de muestras PCM del trim visible.
 *
 * @param {Float32Array} slice — PCM mono del fragmento visible
 * @param {number} sampleRate
 * @param {number} width — ancho del canvas en píxeles
 */
export function getBandPeaksPerColumn(slice, sampleRate, width) {
    const w = Math.max(1, Math.floor(width || 1));
    const bands = splitVisualBands(slice, sampleRate);
    const step = Math.max(1, Math.ceil(slice.length / w));
    const low = new Float32Array(w);
    const mid = new Float32Array(w);
    const high = new Float32Array(w);

    for (let col = 0; col < w; col++) {
        const off = col * step;
        let l = 0;
        let m = 0;
        let h = 0;
        for (let j = 0; j < step && off + j < slice.length; j++) {
            const i = off + j;
            l = Math.max(l, Math.abs(bands.low[i]));
            m = Math.max(m, Math.abs(bands.mid[i]));
            h = Math.max(h, Math.abs(bands.high[i]));
        }
        low[col] = l;
        mid[col] = m;
        high[col] = h;
    }

    // Ya no normalizamos por columna (normalizeColumnPeaks) para preservar 
    // la envolvente de volumen real y poder ver los picos/golpes del ritmo.
    
    return { low, mid, high };
}

/**
 * Tiempo (s desde el inicio del slice) del pico de energía en cada columna.
 * Útil para depuración visual — NO usar para corregir el grid guardado.
 */
export function getVisualPeakTimesPerColumn(slice, sampleRate, width) {
    const w = Math.max(1, width);
    const bands = splitVisualBands(slice, sampleRate);
    const step = Math.max(1, Math.ceil(slice.length / w));
    const times = new Float32Array(w);

    for (let col = 0; col < w; col++) {
        const off = col * step;
        let bestI = off;
        let bestE = 0;
        for (let j = 0; j < step && off + j < slice.length; j++) {
            const li = off + j;
            const e =
                Math.abs(bands.low[li]) * 0.42 +
                Math.abs(bands.mid[li]) * 0.38 +
                Math.abs(bands.high[li]) * 0.20;
            if (e > bestE) {
                bestE = e;
                bestI = li;
            }
        }
        times[col] = bestI / sampleRate;
    }
    return times;
}

/** @deprecated Preferir datos del motor espectral; solo ajuste visual efímero. */
export function snapBeatsToVisualPeaks(beats, visualPeakTimesRel, trimStart, trimDur, canvasWidth, maxShiftSec) {
    if (!beats?.length || !visualPeakTimesRel?.length || trimDur <= 0 || canvasWidth <= 0) {
        return beats;
    }
    const w = visualPeakTimesRel.length;
    return beats.map((b) => {
        const rel = b.time - trimStart;
        const col = Math.max(0, Math.min(w - 1, Math.round((rel / trimDur) * canvasWidth)));
        let bestT = b.time;
        let bestD = maxShiftSec;
        for (let c = Math.max(0, col - 2); c <= Math.min(w - 1, col + 2); c++) {
            const peakAbs = trimStart + visualPeakTimesRel[c];
            const d = Math.abs(peakAbs - b.time);
            if (d < bestD) {
                bestD = d;
                bestT = peakAbs;
            }
        }
        return bestT === b.time ? b : { ...b, time: bestT };
    });
}

export function getBandColors() {
    return { ...SPECTRUM_BAND_COLORS };
}

// ═══════════════════════════════════════════════════════════════════════════
// §4 DIBUJO DEL ESPECTROGRAMA
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Pinta el espectrograma: rojo=graves, naranja=medios, blanco=agudos.
 * Cada columna i usa bandCols.low[i], .mid[i], .high[i] en rango ~0–1.
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} width
 * @param {number} height
 * @param {{ low: Float32Array, mid: Float32Array, high: Float32Array }} bandCols
 * @param {number} [gain=1] — multiplicador (p. ej. envolvente de volumen)
 */
export function drawFrequencyBandWaveform(ctx, width, height, bandCols, gain = 1) {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    const midY = h / 2;
    const g = Math.max(0, gain);
    const low = bandCols?.low ?? new Float32Array(w);
    const mid = bandCols?.mid ?? new Float32Array(w);
    const high = bandCols?.high ?? new Float32Array(w);
    const colors = SPECTRUM_BAND_COLORS;

    // γ < 1 comprime valores bajos y realza picos → más definido y menos difuso
    const GAMMA = 0.55;

    for (let i = 0; i < w; i++) {
        const lv = Math.pow(Math.min(1, low[i]),  GAMMA);
        const mv = Math.pow(Math.min(1, mid[i]),  GAMMA);
        const hv = Math.pow(Math.min(1, high[i]), GAMMA);

        // El cuerpo exterior es para las frecuencias altas (fondo amplio oscuro)
        const highAmp = Math.max(1, hv * midY * 0.98 * g);
        // La capa media
        const midAmp  = Math.max(1, mv * midY * 0.78 * g);
        // El núcleo interno brillante es para las bajas frecuencias (KICKS)
        const lowAmp  = Math.max(1, lv * midY * 0.55 * g);

        // Se dibuja de atrás hacia adelante (Oscuro -> Medio -> Claro)
        ctx.fillStyle = colors.high;
        ctx.fillRect(i, midY - highAmp, 1, highAmp * 2);
        
        ctx.fillStyle = colors.mid;
        ctx.fillRect(i, midY - midAmp, 1, midAmp * 2);
        
        ctx.fillStyle = colors.low;
        ctx.fillRect(i, midY - lowAmp, 1, lowAmp * 2);
    }

    ctx.fillStyle = colors.centerLine;
    ctx.fillRect(0, midY - 0.5, w, 1);
}

// ═══════════════════════════════════════════════════════════════════════════
// §5 MATEMÁTICA TIEMPO ↔ CANVAS
// ═══════════════════════════════════════════════════════════════════════════

/** Segundos de fuente → coordenada X en el canvas del clip. */
export function beatTimeToCanvasX(beatTime, visibleStartTime, pixelsPerSecond) {
    return (beatTime - visibleStartTime) * pixelsPerSecond;
}

/** Píxel X → segundos de fuente (inverso de beatTimeToCanvasX). */
export function canvasXToBeatTime(canvasX, visibleStartTime, pixelsPerSecond) {
    if (pixelsPerSecond <= 0) return visibleStartTime;
    return visibleStartTime + canvasX / pixelsPerSecond;
}

/** Píxeles por segundo del clip según ancho del canvas y duración visible. */
export function getWaveformPixelsPerSecond(canvasWidth, visibleSpanSec) {
    return getClipGridPixelsPerSecond(canvasWidth, visibleSpanSec);
}

/** Duración de fuente que ocupa el canvas (siempre es igual al trim visible, la tasa afecta el ancho en CSS). */
export function getWaveformSourceSpanSec(trimDur, tempoRate = 1) {
    return trimDur;
}

/** Clic en canvas → segundo dentro del archivo fuente. */
export function canvasXToSourceSec(canvasX, trimStart, sourceSpanSec, canvasWidth) {
    if (canvasWidth <= 0) return trimStart;
    return trimStart + (canvasX / canvasWidth) * sourceSpanSec;
}

/** Segundo fuente → píxel (sin pasar por BPM). */
export function sourceSecToCanvasX(sec, trimStart, sourceSpanSec, canvasWidth) {
    if (sourceSpanSec <= 0) return 0;
    return ((sec - trimStart) / sourceSpanSec) * canvasWidth;
}

// ═══════════════════════════════════════════════════════════════════════════
// §6 DIBUJO BEAT GRID (estilo VirtualDJ)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * @typedef {object} DjBeatGridView
 * @property {number} visibleStartTime — trimStart del fragmento (seg fuente)
 * @property {number} pixelsPerSecond — canvasWidth / sourceSpanSec
 * @property {boolean} [editing]
 * @property {boolean} [locked]
 * @property {number} [anchorSec]
 */

/**
 * Rejilla profesional: franjas de compás, líneas 1–4, cuadrados en la base (sin numerar downbeats).
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w
 * @param {number} h
 * @param {{ beats: object[], bpm?: number, anchorSec?: number, beatSec?: number, beatsPerBar?: number, locked?: boolean }} grid
 * @param {DjBeatGridView} view
 */
export function drawDjBeatGrid(ctx, w, h, grid, view) {
    if (!grid?.beats?.length || w < 4 || h < 8) return;
    const pps = view.pixelsPerSecond;
    if (pps <= 0) return;

    const visibleStart = view.visibleStartTime;
    const visibleEnd = visibleStart + w / pps;
    const editing = !!view.editing;
    const locked = !!view.locked;
    const rulerH = editing ? 22 : 18;
    const waveTop = rulerH;
    const anchorSec = view.anchorSec ?? grid.anchorSec;

    const beats = getBeatsInTimeRange(grid, visibleStart, visibleEnd);
    if (!beats.length) return;

    ctx.save();

    if (locked) {
        ctx.fillStyle = GRID_COLORS.lockTint;
        ctx.fillRect(0, 0, w, h);
    }

    // Franjas alternas entre downbeats (compases)
    for (let i = 0; i < beats.length; i++) {
        const b = beats[i];
        if (!b.isDownbeat) continue;
        const x0 = beatTimeToCanvasX(b.time, visibleStart, pps);
        let x1 = w;
        for (let j = i + 1; j < beats.length; j++) {
            if (beats[j].isDownbeat) {
                x1 = beatTimeToCanvasX(beats[j].time, visibleStart, pps);
                break;
            }
        }
        if (x1 - x0 < 2) continue;
        ctx.fillStyle = (b.bar % 2 === 0) ? GRID_COLORS.barAltA : GRID_COLORS.barAltB;
        ctx.fillRect(x0, waveTop, x1 - x0, h - waveTop);
    }

    // Regla superior
    ctx.fillStyle = GRID_COLORS.rulerBg;
    ctx.fillRect(0, 0, w, rulerH);
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.moveTo(0, rulerH - 0.5);
    ctx.lineTo(w, rulerH - 0.5);
    ctx.stroke();

    const fontBeat = '8px JetBrains Mono, Consolas, monospace';

    let avgBeatPx = pps * (grid.beatSec || 0.5);
    if (!grid.beatSec && beats.length > 1) {
        avgBeatPx = (beats[1].time - beats[0].time) * pps;
    }
    const hideNonDownbeats = avgBeatPx < 12;
    const hideSomeDownbeats = avgBeatPx < 3;
    let downbeatCount = 0;

    for (const b of beats) {
        const x = Math.round(beatTimeToCanvasX(b.time, visibleStart, pps)) + 0.5;
        if (x < -4 || x > w + 4) continue;

        const isDown = b.isDownbeat;
        const isAnchor = Math.abs(b.time - anchorSec) < (grid.beatSec ?? 0.5) * 0.08;

        if (hideNonDownbeats && !isDown && !isAnchor) continue;
        if (isDown) downbeatCount++;
        if (hideSomeDownbeats && isDown && !isAnchor && (downbeatCount % 4 !== 0)) continue;

        ctx.beginPath();
        ctx.moveTo(x, waveTop);
        ctx.lineTo(x, h);
        if (isAnchor && editing) {
            ctx.strokeStyle = GRID_COLORS.downLineEdit;
            ctx.lineWidth = 3;
        } else if (isDown) {
            ctx.strokeStyle = GRID_COLORS.downLine;
            ctx.lineWidth = 2;
        } else {
            ctx.strokeStyle = b.beat === 2 ? GRID_COLORS.beatLineStrong : GRID_COLORS.beatLine;
            ctx.lineWidth = 1;
        }
        ctx.stroke();

        const sqSize = isDown ? 7 : 4;
        const sqY = h - sqSize - 2;
        ctx.fillStyle = isDown ? GRID_COLORS.downSquare : GRID_COLORS.beatSquare;
        ctx.fillRect(x - sqSize / 2, sqY, sqSize, sqSize);

        if (editing && w > 48 && !isDown && !hideNonDownbeats) {
            ctx.font = fontBeat;
            ctx.fillStyle = GRID_COLORS.beatNumber;
            ctx.fillText(String(b.beat), x + 2, h - 3);
        }
    }

    if (editing && !locked) {
        const ax = beatTimeToCanvasX(anchorSec, visibleStart, pps);
        ctx.fillStyle = GRID_COLORS.anchorTriangle;
        ctx.beginPath();
        ctx.moveTo(ax - 7, 4);
        ctx.lineTo(ax + 7, 4);
        ctx.lineTo(ax, 14);
        ctx.closePath();
        ctx.fill();
    }

    if (locked && editing) {
        ctx.font = '9px JetBrains Mono, monospace';
        ctx.fillStyle = 'rgba(255, 200, 90, 0.9)';
        ctx.fillText('🔒', w - 18, 12);
    }

    ctx.restore();
}

// ═══════════════════════════════════════════════════════════════════════════
// §7 API DEL CLIP — dibujo integrado waveform + grid
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Dibuja el beat grid sobre el canvas del clip (llamado desde drawWaveform en editor.js).
 *
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w
 * @param {number} h
 * @param {object} clip
 * @param {number} trimStart
 * @param {number} sourceSpanSec
 * @param {object} grid — resultado de buildStraightBeatgrid o proBeatGrid
 * @param {{ editing?: boolean, anchorSec?: number }} [opts]
 */
const STRUCTURE_COLORS = {
    intro: 'rgba(80, 80, 120, 0.28)',
    build: 'rgba(120, 180, 80, 0.22)',
    drop: 'rgba(255, 60, 100, 0.22)',
    break: 'rgba(60, 120, 200, 0.22)',
    breakdown: 'rgba(60, 120, 200, 0.22)',
    body: 'rgba(40, 40, 40, 0.12)',
    outro: 'rgba(100, 80, 140, 0.2)'
};

function drawStructureLayer(ctx, w, h, structure, visibleStart, pps) {
    if (!structure?.regions?.length) return;
    for (const region of structure.regions) {
        const x0 = (region.startTime - visibleStart) * pps;
        const x1 = (region.endTime - visibleStart) * pps;
        if (x1 < 0 || x0 > w) continue;
        ctx.fillStyle = STRUCTURE_COLORS[region.label] || STRUCTURE_COLORS.body;
        ctx.fillRect(Math.max(0, x0), 0, Math.max(1, x1 - x0), h);
    }
}

function drawOnsetLayer(ctx, w, h, onsetsSec, visibleStart, pps) {
    if (!onsetsSec?.length) return;
    
    const bandH = h * 0.2;
    const baseY = h - bandH;

    ctx.fillStyle = 'rgba(255, 160, 60, 0.75)';
    for (const t of onsetsSec) {
        const x = (t - visibleStart) * pps;
        if (x < 0 || x > w) continue;
        ctx.fillRect(x, baseY, 1, bandH);
    }
}

export function drawClipBeatgrid(ctx, w, h, clip, trimStart, sourceSpanSec, grid, opts = {}) {
    const beats = grid?.beats ?? [];
    if (!beats.length && !grid?.times?.length) return;
    if (sourceSpanSec <= 0 || w < 4) return;

    const pps = getClipGridPixelsPerSecond(w, sourceSpanSec);

    // Dibujar estructura y onsets si están disponibles del modelo neuronal
    if (grid?.structure) {
        drawStructureLayer(ctx, w, h, grid.structure, trimStart, pps);
    }
    if (grid?.onsetsSec) {
        drawOnsetLayer(ctx, w, h, grid.onsetsSec, trimStart, pps);
    }

    const proGrid = beats.length
        ? {
            bpm: normalizeGrafemaBpm(clip?.bpmOriginal ?? grid.bpm ?? 120),
            beats,
            anchorSec: beats.find((b) => b.isDownbeat)?.time ?? grid.anchorSec,
            beatSec: grid.beatSec,
            beatsPerBar: grid.beatsPerBar ?? BEATS_PER_BAR,
            locked: !!grid.locked
        }
        : musicalGridToProBeatGrid(
            normalizeGrafemaBpm(clip?.bpmOriginal ?? 120),
            grid,
            { locked: !!grid.locked }
        );

    drawDjBeatGrid(ctx, w, h, proGrid, {
        visibleStartTime: trimStart,
        pixelsPerSecond: pps,
        editing: !!opts.editing,
        locked: !!proGrid.locked,
        anchorSec: opts.anchorSec ?? proGrid.anchorSec
    });
}

// ═══════════════════════════════════════════════════════════════════════════
// §8 HIT-TEST — edición de ancla y beats con el ratón
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Modo edición: detecta si el clic cae sobre la ancla o un beat cercano.
 */
export function hitTestDjBeatGrid(x, grid, view, pxTol = 10) {
    const pps = view.pixelsPerSecond;
    const visibleStart = view.visibleStartTime;
    const anchorSec = view.anchorSec ?? grid.anchorSec;
    const ax = beatTimeToCanvasX(anchorSec, visibleStart, pps);
    if (Math.abs(x - ax) <= pxTol) {
        return { hit: 'anchor', sec: anchorSec };
    }
    let best = null;
    let bestD = pxTol;
    for (const b of grid.beats ?? []) {
        const bx = beatTimeToCanvasX(b.time, visibleStart, pps);
        const d = Math.abs(x - bx);
        if (d < bestD) {
            bestD = d;
            best = { hit: b.isDownbeat ? 'downbeat' : 'beat', sec: b.time, beat: b };
        }
    }
    return best;
}

/**
 * Variante simplificada usada por editor.js (compatibilidad).
 */
export function findBeatAnchorNearCanvasX(
    canvasX,
    grid,
    trimStart,
    sourceSpanSec,
    canvasWidth,
    hitRadiusPx = 14,
    bpm = 120
) {
    if (!grid) return null;
    const pps = getClipGridPixelsPerSecond(canvasWidth, sourceSpanSec);
    const proGrid = grid.beats?.length
        ? { beats: grid.beats, anchorSec: grid.anchorSec, beatSec: grid.beatSec }
        : musicalGridToProBeatGrid(bpm, grid);
    return hitTestDjBeatGrid(canvasX, proGrid, {
        visibleStartTime: trimStart,
        pixelsPerSecond: pps,
        anchorSec: grid.anchorSec
    }, hitRadiusPx) ?? null;
}

// ═══════════════════════════════════════════════════════════════════════════
// §9 OVERLAY DE RITMO EN EL LANE (DOM, no canvas)
// ═══════════════════════════════════════════════════════════════════════════

/** Tono HSL estable por clip para distinguir capas en la misma franja. */
export function clipRhythmHue(clipId) {
    if (!clipId) return 200;
    let h = 0;
    for (let i = 0; i < clipId.length; i++) {
        h = (h * 31 + clipId.charCodeAt(i)) >>> 0;
    }
    return h % 360;
}

/**
 * Marca vertical de downbeats/pulsos detrás de los clips en una pista del timeline.
 * Reemplaza el contenido previo de `.lane-rhythm-overlay` si existe.
 *
 * @param {HTMLElement} laneEl
 * @param {object[]} trackClips
 * @param {{ secToPx: (n:number)=>number, sourceBeatToTimelineSec: Function, clipTimelineEndSec: Function }} ctx
 */
export function renderLaneRhythmOverlay(laneEl, trackClips, ctx) {
    if (!laneEl) return null;

    laneEl.querySelector('.lane-rhythm-overlay')?.remove();

    const withBpm = (trackClips || []).filter(
        (c) => (c.bpmOriginal || c.proBeatGrid?.beats?.length) && c.audioBuffer && !c.isLiveRecording
    );
    if (!withBpm.length) return null;

    const overlay = document.createElement('div');
    overlay.className = 'lane-rhythm-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.position = 'absolute';
    overlay.style.inset = '0';
    overlay.style.pointerEvents = 'none';

    for (const clip of withBpm) {
        const grid = buildStraightBeatgrid(clip);
        const beatPoints = grid.beats?.length
            ? grid.beats
            : (grid.times ?? []).map((t, i) => ({
                time: t,
                isDownbeat: grid.isDownbeat?.[i] ?? (grid.beatInBar?.[i] === 1)
            }));
        if (!beatPoints.length) continue;

        const hue = clipRhythmHue(String(clip.id ?? 'clip'));
        const clipEnd = ctx.clipTimelineEndSec(clip);

        for (const b of beatPoints) {
            const sourceT = b.time ?? b;
            const timelineSec = ctx.sourceBeatToTimelineSec(clip, sourceT);
            if (timelineSec < clip.startSec - 0.02 || timelineSec > clipEnd + 0.02) continue;

            const line = document.createElement('div');
            line.className = 'lane-rhythm-beat';
            line.classList.add(b.isDownbeat ? 'lane-rhythm-beat--down' : 'lane-rhythm-beat--pulse');
            line.style.left = `${ctx.secToPx(timelineSec)}px`;
            line.style.setProperty('--rhythm-hue', String(hue));
            overlay.appendChild(line);
        }
    }

    laneEl.insertBefore(overlay, laneEl.firstChild);
    return overlay;
}
