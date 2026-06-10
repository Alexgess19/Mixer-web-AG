/**
 * waveformCache.js
 * ================
 * Cache de espectrograma para clips del editor.
 *
 * Problema: getBandPeaksPerColumn() aplica 3 filtros de paso sobre el PCM completo
 * cada vez que se redibuja el canvas (scroll, resize, zoom). En pistas largas esto
 * bloquea el hilo principal y produce el efecto de "pega y continúa".
 *
 * Solución:
 *  1. Primera vez: renderizar las bandas de frecuencia a un OffscreenCanvas de
 *     resolución fija (CACHE_WIDTH = 2048 px). Guardar en clip._waveformCache.
 *  2. Renders siguientes: drawImage() del canvas cacheado → escala en GPU, sin CPU.
 *  3. Si el clip cambia (trim, audio), invalidar la caché con invalidateWaveformCache().
 *
 * El beat grid NO se cachea — siempre se dibuja encima en el canvas real
 * porque depende del scroll/zoom actual.
 */

import { getBandPeaksPerColumn, drawFrequencyBandWaveform } from './spectrogramGridRender.js';

/** Alto del canvas de caché. El ancho se calculará dinámicamente por clip. */
const CACHE_HEIGHT = 128; // escalar verticalmente con CSS, no con canvas

/**
 * Genera un string que identifica el contenido de la waveform del clip.
 * @param {object} clip
 * @returns {string}
 */
export function waveformCacheKey(clip) {
    const ts = Math.round((clip.trimStart ?? 0) * 1000);
    const te = Math.round((clip.trimEnd ?? clip.durationSec ?? clip.audioBuffer?.duration ?? 0) * 1000);
    return `${clip.id}_${ts}_${te}`;
}

/**
 * Elimina la caché de waveform de un clip (llamar si cambia el audio o el trim).
 * @param {object} clip
 */
export function invalidateWaveformCache(clip) {
    clip._waveformCache = null;
    clip._waveformCacheKey = null;
}

/**
 * Obtiene (o construye) el OffscreenCanvas cacheado con las bandas de frecuencia.
 * Nunca bloquea más de una vez por clip — subsiguientes llamadas son instantáneas.
 *
 * @param {object} clip — objeto clip del editor (debe tener audioBuffer)
 * @returns {OffscreenCanvas | HTMLCanvasElement | null}
 */
export function getWaveformCacheCanvas(clip) {
    if (!clip?.audioBuffer) return null;

    const key = waveformCacheKey(clip);
    if (clip._waveformCache && clip._waveformCacheKey === key) {
        return clip._waveformCache;
    }

    const buffer = clip.audioBuffer;
    const sr     = buffer.sampleRate;
    const trimStart = clip.trimStart ?? 0;
    const trimEnd   = clip.trimEnd ?? clip.durationSec ?? buffer.duration;
    const startSample = Math.floor(trimStart * sr);
    const endSample   = Math.min(buffer.length, Math.floor(trimEnd * sr));

    // Downmix a mono
    const numCh = buffer.numberOfChannels;
    const len   = endSample - startSample;
    if (len < 32) return null;

    const mono = new Float32Array(len);
    for (let ch = 0; ch < numCh; ch++) {
        const data = buffer.getChannelData(ch);
        for (let i = 0; i < len; i++) {
            mono[i] += (data[startSample + i] || 0) / numCh;
        }
    }
    // Calcular ancho dinámico para alta resolución: ~60 px por segundo.
    // Límite mínimo 2048px (para clips cortos), máximo 16384px (límite seguro de canvas web).
    const durSec = len / sr;
    const cacheWidth = Math.min(16384, Math.max(2048, Math.floor(durSec * 80)));

    // Calcular bandas a resolución de caché
    const bandCols = getBandPeaksPerColumn(mono, sr, cacheWidth);

    // Dibujar en OffscreenCanvas (o canvas normal si OffscreenCanvas no está disponible)
    let offscreen;
    try {
        offscreen = new OffscreenCanvas(cacheWidth, CACHE_HEIGHT);
    } catch (_) {
        offscreen = document.createElement('canvas');
        offscreen.width  = cacheWidth;
        offscreen.height = CACHE_HEIGHT;
    }

    const ctx = offscreen.getContext('2d');
    ctx.clearRect(0, 0, cacheWidth, CACHE_HEIGHT);
    drawFrequencyBandWaveform(ctx, cacheWidth, CACHE_HEIGHT, bandCols);

    clip._waveformCache    = offscreen;
    clip._waveformCacheKey = key;
    return offscreen;
}

/**
 * Dibuja la waveform del clip en el canvas destino usando la caché.
 * Si la caché no existe la crea. El beat grid se dibuja APARTE, fuera de aquí.
 *
 * @param {CanvasRenderingContext2D} ctx  — contexto del canvas destino
 * @param {number} w                     — ancho destino
 * @param {number} h                     — alto destino
 * @param {object} clip
 * @returns {boolean} true si se dibujó desde caché, false si hubo error
 */
export function drawWaveformFromCache(ctx, w, h, clip) {
    const cached = getWaveformCacheCanvas(clip);
    if (!cached) return false;
    // drawImage escala en GPU — coste de CPU ~0
    ctx.drawImage(cached, 0, 0, w, h);
    return true;
}
