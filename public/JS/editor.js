/**
 * Editor multipista — pergamino / espectrogramas por locutor.
 * Reloj atómico sincronizado, playhead animado, zoom y waveform por locutor.
 */
import {
    buildTrackId,
    createTrozoAtPergamino,
    newTrozoId,
    parseTrackGrafema,
    PRINCIPAL_GRAFEMA_ID,
    DEFAULT_GRAFEMA_BPM,
    normalizeGrafemaBpm,
    getGrafemaTempoRate,
    resolveClipTempoRate,
    clipTimelineDurationSec,
    getClipTimelineStretch,
    normalizeLocutoresList
} from './grafemaModel.js';
import {
    canRedo,
    canUndo,
    clearEditorHistory,
    commitEditorHistory,
    initEditorHistory,
    pushRemoteEditorHistory,
    redoEdit,
    restoreHistoryToIndex,
    seedEditorHistoryBaseline,
    undoEdit,
    getHistoryLength
} from './editorHistory.js';
import { applyEditorPlaybackSink } from './editorAudioDevices.js';
import {
    BEAT_GRID_ANALYSIS_VERSION,
    deserializeProBeatGrid,
    getRhythmOnsetsForTrim,
    serializeProBeatGrid
} from './djBeatGrid.js';
import {
    drawFrequencyBandWaveform,
    getBandPeaksPerColumn,
    drawClipBeatgrid,
    getWaveformSourceSpanSec,
    renderLaneRhythmOverlay,
    findBeatAnchorNearCanvasX
} from './spectrogramGridRender.js';
import {
    invalidateWaveformCache,
    drawWaveformFromCache
} from './waveformCache.js';
import {
    buildStraightBeatgrid,
    canvasXToSourceSec,
    ensureClipBeatAnchor,
    findBestBeatAnchor,
    findBestBarAnchor,
    realignClipBeatgridToCompas,
    rebuildClipBeatgrid,
    getClipBeatIntervalSec,
    playbackSourceNudgeForCompas,
    snapAnchorFromSourceSec,
    wrapPhaseDelta
} from './editorBeatgrid.js';
import {
    closeSyncPanel,
    initSyncPanel,
    isSyncPanelOpen,
    openSyncPanel
} from './editorSyncPick.js';
import {
    initEditorBpmModule,
    closeClipBpmPopover,
    openClipBpmPopover,
    getClipEffectiveWorkBpm,
    scanClipBpm,
    syncClipTempoToReference
} from './editorBpmUi.js';
import { getStorage, ref, getBytes, getDownloadURL } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-storage.js';

let firebaseStorageApp = null;

const AUDIO_FETCH_TIMEOUT_MS = 12_000;

function fetchWithTimeout(url, options = {}, label = 'audio') {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), AUDIO_FETCH_TIMEOUT_MS);
    return fetch(url, { ...options, signal: ctrl.signal })
        .finally(() => clearTimeout(timer))
        .catch((err) => {
            if (err.name === 'AbortError') {
                throw new Error(`Tiempo agotado cargando ${label}`);
            }
            throw err;
        });
}

// ============================================================
// ESTADO GLOBAL
// ============================================================

/** @type {Array<{ id, trackId, label, kind, locutorId, audioBuffer, durationSec, startSec, trimStart, trimEnd }>} */
let clips = [];
/** Marcas de tiempo (mensajes, mic on/off) para regla y duración total */
let timelineMarcas = [];
/** @type {Array<{ id, label, kind, locutorId }>} */
let trackDefs = [];

let pixelsPerSecond = 24;
const MIN_PIXELS_PER_SECOND = 2;
const MAX_PIXELS_PER_SECOND = 120;
/** Sensibilidad del gesto vertical en trackpad: arriba = menos px/s, abajo = más. */
const TIMELINE_WHEEL_ZOOM_SENS = 0.0018;
/** Umbral mínimo (px) para pan horizontal o zoom vertical. */
const TIMELINE_WHEEL_AXIS_THRESHOLD = 0.5;
let totalDurationSec = 60;
/** BPM de trabajo del pergamino (viewport). */
let viewportBpm = DEFAULT_GRAFEMA_BPM;
let selectedClipId = null;
let dragState = null;

// Transporte
let audioCtx = null;
let activeSources = [];
/** Fuentes Web Audio activas por clip (solo suena lo que está bajo el playhead). */
const clipActiveNodes = new Map();
const playingClipIds = new Set();
/** Última posición del playhead con la que se programaron las fuentes activas. */
let lastPlayheadSyncSec = null;
/** Invalida arranques async de reproducción obsoletos (p. ej. al cambiar parlante). */
let playbackGeneration = 0;
let isPlaying = false;
let playStartAudioTime = 0;  // audioCtx.currentTime cuando se dio Play
let playStartOffset = 0;     // segundos desde inicio de sesión donde empezamos a reproducir
let playheadSec = 0;         // posición visual del playhead
let playheadClockRaf = null;
let playheadClockAnchor = null;
let rafId = null;

// Referencia de programa (hora inicio) para el reloj atómico
let programStartISO = null;

let editorReadOnly = false;
let myLocutorId = null;
let pergaminoStripHandlers = null;
let undoRedoUiCallback = null;
/** Etiqueta del próximo commitEdit (p. ej. «BPM del pergamino»). */
let pendingEditLabel = 'Edición';
/** Portapapeles de segmentos entre franjas del locutor actual. */
let clipClipboard = null;
/** Última franja propia seleccionada (clic o menú) para pegar con Ctrl+V. */
let lastPergaminoTrackId = null;
let timelineRenderQueued = false;
/** grafemaId → audible en salida (por defecto: propios sí, ajenos no). */
const grafemaAudible = new Map();
let loopPlayback = false;
let previewInSec = 0;
let previewOutSec = null;
let volumeEditClipId = null;
let beatgridEditClipId = null;
const VOLUME_EDIT_COL_W = 96;
let syncPickMode = false;
/** @type {Set<string>} */
let syncPickTrackIds = new Set();
/** Seguir playhead: línea centrada en el viewport y el pergamino se desplaza (toggle en transporte). */
let playheadFollowLocked = false;
let playheadScrollSyncing = false;
let playheadScrollSyncGen = 0;
let lastTimelineScrollLeft = 0;
const PLAYHEAD_VIEW_MARGIN = 48;
const PLAYHEAD_CENTER_FRAC = 0.5;
const TIMELINE_TAP_MOVE_PX = 6;
const TIMELINE_SUPPRESS_CLICK_MS = 450;
let suppressTimelineClickUntil = 0;
/** @type {{ x: number, y: number, moved: boolean, pointerId: number } | null} */
let timelineTapCandidate = null;
/** @type {{ pointerId: number, startX: number, startScrollLeft: number } | null} */
let timelinePanState = null;

/** Grabación en vivo sobre un espectrograma (visualización + playhead). */
let liveRecording = null;

// ============================================================
// ELEMENTOS DOM
// ============================================================
const timelineViewport = document.getElementById('timeline-viewport');
const timelineScroll = document.getElementById('timeline-scroll');
const timelineInner  = document.getElementById('timeline-inner');
const timelineRuler  = document.getElementById('timeline-ruler');
const timelineBody   = document.getElementById('timeline-body');
const trackLabelRows = document.getElementById('track-label-rows');
const zoomSlider     = document.getElementById('zoom-slider');
const zoomLabel      = document.getElementById('zoom-label');
const editorMain     = document.getElementById('editor-main');
const loadPanel      = document.getElementById('load-panel');
const editorStatus   = document.getElementById('editor-status');
const playPauseBtn   = document.getElementById('btn-play-pause');
const stopBtn        = document.getElementById('btn-stop');
const atomicClock    = document.getElementById('atomic-clock');
const loadingOverlay = document.getElementById('editor-loading');
const loadingMessageEl = document.getElementById('editor-loading-message');
const editorWorkspace  = document.querySelector('.editor-workspace');
const playheadLine   = document.getElementById('playhead-line');
const loopBtn        = document.getElementById('btn-loop');
const playheadFollowBtn = document.getElementById('btn-playhead-follow');
const previewMarkerIn  = document.getElementById('preview-marker-in');
const previewMarkerOut = document.getElementById('preview-marker-out');
const previewRangeFill = document.getElementById('preview-range-fill');
const previewRangeBar  = document.getElementById('preview-range-bar');
const previewPlayheadMarker = document.getElementById('preview-playhead-marker');
const timelineDurationInput = document.getElementById('timeline-duration-input');
const clipContextMenu  = document.getElementById('clip-context-menu');
const clipLayerFlyout  = document.getElementById('clip-layer-flyout');
const clipMoveFlyout   = document.getElementById('clip-move-flyout');
const clipBpmFlyout    = document.getElementById('clip-bpm-flyout');
const trackContextMenu = document.getElementById('track-context-menu');

if (clipContextMenu) clipContextMenu.hidden = true;
if (trackContextMenu) trackContextMenu.hidden = true;

// ============================================================
// HELPERS
// ============================================================
function setStatus(msg) {
    if (editorStatus) editorStatus.textContent = msg;
}

export function setEditorStatus(msg) {
    setStatus(msg);
}

function secToPx(sec) { return sec * pixelsPerSecond; }
function pxToSec(px)  { return px / pixelsPerSecond; }

function fmtTime(sec) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    const ms = Math.floor((sec % 1) * 10);
    return h > 0
        ? `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`
        : `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}.${ms}`;
}

/** División mínima del espectrograma (segundos entre líneas de cuadrícula). Vista amplia: 1 s. */
function getTimelineGridStepSec() {
    const raw = Math.ceil(30 / Math.max(1, pixelsPerSecond));
    return Math.max(1, pickNiceTimeStepSec(raw));
}

const NICE_TIME_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

function pickNiceTimeStepSec(targetSec) {
    const t = Math.max(1, targetSec);
    for (const n of NICE_TIME_STEPS) {
        if (n >= t) return n;
    }
    return NICE_TIME_STEPS[NICE_TIME_STEPS.length - 1];
}

/** Intervalo entre etiquetas de la regla (~80 px); nunca menos de 1 s. */
function getRulerLabelStepSec() {
    const targetPx = 80;
    const raw = Math.ceil(targetPx / Math.max(1, pixelsPerSecond));
    return Math.max(1, pickNiceTimeStepSec(raw));
}

function fmtRulerTime(sec) {
    const s = Math.round(sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = s % 60;
    if (h > 0) {
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
    }
    return `${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

/** Duración del pergamino en hh:mm:ss (segundos enteros). */
function fmtHms(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = s % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

function parseHmsToSec(str) {
    const t = String(str || '').trim();
    if (!t) return null;
    const parts = t.split(':').map((p) => p.trim());
    if (parts.length < 1 || parts.length > 3) return null;
    if (parts.some((p) => p === '' || !/^\d+$/.test(p))) return null;
    const nums = parts.map(Number);
    if (parts.length === 1) return nums[0];
    if (parts.length === 2) return nums[0] * 60 + nums[1];
    return nums[0] * 3600 + nums[1] * 60 + nums[2];
}

const MAX_TIMELINE_DURATION_SEC = 24 * 3600;

function getMinTimelineDurationSec() {
    let contentEnd = 0;
    for (const c of clips) {
        contentEnd = Math.max(contentEnd, clipTimelineEndSec(c));
    }
    const out = previewOutSec ?? 0;
    return Math.max(10, contentEnd + 5, out, previewInSec + 1, playheadSec + 1);
}

function syncTimelineDurationInput() {
    if (!timelineDurationInput || document.activeElement === timelineDurationInput) return;
    timelineDurationInput.value = fmtHms(totalDurationSec);
}

function applyTimelineDurationSec(sec, { announce = true } = {}) {
    const min = getMinTimelineDurationSec();
    const next = Math.max(min, Math.min(MAX_TIMELINE_DURATION_SEC, Math.floor(sec)));
    const changed = next !== totalDurationSec;
    const viewAnchorSec = changed ? captureTimelineViewAnchorSec() : null;
    totalDurationSec = next;
    if (previewOutSec != null && previewOutSec > totalDurationSec) {
        previewOutSec = totalDurationSec;
    }
    if (playheadSec > totalDurationSec) playheadSec = totalDurationSec;
    syncTimelineDurationInput();
    if (changed) {
        scheduleRenderTimeline({ anchorSec: viewAnchorSec });
        updatePreviewRangeVisual();
        if (announce) {
            setStatus(
                next > sec
                    ? `Duración mínima del pergamino: ${fmtHms(next)} (hay audio o marcadores más allá)`
                    : `Duración del pergamino: ${fmtHms(next)}`
            );
        }
    }
    return next;
}

function commitTimelineDurationFromInput() {
    if (!timelineDurationInput || editorReadOnly) return;
    const parsed = parseHmsToSec(timelineDurationInput.value);
    if (parsed == null || parsed < 1) {
        syncTimelineDurationInput();
        setStatus('Duración inválida. Usa hh:mm:ss (ej. 00:05:30).');
        return;
    }
    const prev = totalDurationSec;
    recordEditBeforeChange();
    applyTimelineDurationSec(parsed);
    if (totalDurationSec !== prev) commitEdit();
    else updateUndoRedoUi();
}

/** Huella para guardado en tiempo real (clips + duración del pergamino). */
export function getEditorSaveFingerprint() {
    return JSON.stringify({
        clips: getEditorTimeline(),
        durationSec: Math.floor(totalDurationSec),
        viewportBpm
    });
}

/** Aplica duración guardada en Firestore (snapshot remoto o recarga). */
export function applyRemoteTimelineDuration(durationSec) {
    if (editorReadOnly) return;
    const sec = Number(durationSec);
    if (!Number.isFinite(sec) || sec < 10) return;
    if (document.activeElement === timelineDurationInput) return;
    applyTimelineDurationSec(sec, { announce: false });
}

function initTimelineDurationInput() {
    if (!timelineDurationInput || timelineDurationInput.dataset.bound) return;
    timelineDurationInput.dataset.bound = '1';
    syncTimelineDurationInput();
    timelineDurationInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            timelineDurationInput.blur();
        }
    });
    timelineDurationInput.addEventListener('blur', () => commitTimelineDurationFromInput());
    timelineDurationInput.addEventListener('change', () => commitTimelineDurationFromInput());
}

function timelineGridGradient(gridPx) {
    const g = Math.max(2, Math.round(gridPx));
    return `repeating-linear-gradient(90deg, transparent 0, transparent ${g - 1}px, rgba(255,255,255,0.05) ${g - 1}px, rgba(255,255,255,0.05) ${g}px)`;
}

function applyTimelineGridBackground() {
    const gridPx = secToPx(getTimelineGridStepSec());
    const grad = timelineGridGradient(gridPx);
    if (timelineRuler) {
        timelineRuler.style.backgroundImage = grad;
        timelineRuler.style.backgroundColor = 'var(--panel-alt)';
    }
    if (timelineBody) {
        timelineBody.style.backgroundImage = grad;
    }
}

// ============================================================
// RULER
// ============================================================
let rulerPlaybackEls = null;

function ensureRulerPlaybackEls() {
    if (!timelineRuler) return null;
    if (rulerPlaybackEls) return rulerPlaybackEls;
    const zone = document.createElement('div');
    zone.className = 'ruler-playback-zone';
    const pinIn = document.createElement('div');
    pinIn.className = 'ruler-playback-pin ruler-playback-pin--in';
    pinIn.title = 'Inicio de escucha';
    const pinOut = document.createElement('div');
    pinOut.className = 'ruler-playback-pin ruler-playback-pin--out';
    pinOut.title = 'Fin de escucha';
    timelineRuler.prepend(zone);
    timelineRuler.appendChild(pinIn);
    timelineRuler.appendChild(pinOut);
    const dragPin = (pin, isOut) => {
        let dragging = false;
        pin.addEventListener('pointerdown', (e) => {
            e.stopPropagation();
            dragging = true;
            pin.setPointerCapture(e.pointerId);
        });
        pin.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            const rect = timelineRuler.getBoundingClientRect();
            const sec = Math.max(0, Math.min(totalDurationSec, pxToSec(e.clientX - rect.left)));
            if (isOut) previewOutSec = Math.max(previewInSec + 0.5, sec);
            else previewInSec = Math.min(sec, (previewOutSec ?? totalDurationSec) - 0.5);
            updatePreviewRangeVisual();
            updateRulerPlaybackMarkers();
        });
        pin.addEventListener('pointerup', () => { dragging = false; });
    };
    dragPin(pinIn, false);
    dragPin(pinOut, true);
    rulerPlaybackEls = { zone, pinIn, pinOut };
    return rulerPlaybackEls;
}

function updateRulerPlaybackMarkers() {
    const els = ensureRulerPlaybackEls();
    if (!els || totalDurationSec <= 0) return;
    const out = getPreviewOutSec();
    const left = secToPx(previewInSec);
    const width = secToPx(out - previewInSec);
    els.zone.style.left = `${left}px`;
    els.zone.style.width = `${Math.max(0, width)}px`;
    els.pinIn.style.left = `${left}px`;
    els.pinOut.style.left = `${secToPx(out)}px`;
}

function renderRuler() {
    if (!timelineRuler) return;
    rulerPlaybackEls = null;
    timelineRuler.innerHTML = '';
    const width = secToPx(totalDurationSec);
    timelineRuler.style.width = `${width}px`;

    applyTimelineGridBackground();

    const labelStep = getRulerLabelStepSec();

    for (let t = 0; t <= totalDurationSec + 0.001; t += labelStep) {
        const tick = document.createElement('div');
        tick.className = 'ruler-tick';
        tick.style.left = `${secToPx(t)}px`;
        tick.textContent = fmtRulerTime(t);
        timelineRuler.appendChild(tick);
    }

    ensureRulerPlaybackEls();
    updateRulerPlaybackMarkers();

    timelineRuler.onclick = (e) => {
        if (e.target.classList.contains('ruler-playback-pin')) return;
        if (shouldSuppressTimelineTap()) return;
        const rect = timelineRuler.getBoundingClientRect();
        seekAndPlayFromSec(Math.max(0, pxToSec(e.clientX - rect.left)));
    };
}

// ============================================================
// ENVOLVENTE DE GANANCIA (pergamino: abajo 0% · arriba 120% = +20%)
// ============================================================
export const GAIN_MIN = 0;
export const GAIN_MAX = 1.2;
/** Ganancia nominal 100 %. */
export const GAIN_UNIT = 1;
const VOLUME_ENVELOPE_PAD = 3;
const VOLUME_EDGE_SNAP_PX = 12;

function defaultVolumePoints() {
    return [{ t: 0, gain: 1 }, { t: 1, gain: 1 }];
}

function ensureVolumePoints(clip) {
    if (!clip.volumePoints?.length) clip.volumePoints = defaultVolumePoints();
    return clip.volumePoints;
}

function clampGain(g) {
    if (!Number.isFinite(g)) return GAIN_UNIT;
    return Math.max(GAIN_MIN, Math.min(GAIN_MAX, g));
}

/** Ajusta a 0 %, 100 % o 120 % si el puntero queda cerca del borde. */
function snapGainValue(g) {
    const c = clampGain(g);
    if (c <= 0.01) return 0;
    if (c >= GAIN_MAX - 0.01) return GAIN_MAX;
    if (Math.abs(c - GAIN_UNIT) <= 0.02) return GAIN_UNIT;
    return Math.round(c * 400) / 400;
}

function gainToPercentLabel(gain) {
    const g = clampGain(gain);
    if (g <= 0.001) return '0%';
    return `${Math.round(g * 100)}%`;
}

function gainToY(gain, height, pad = VOLUME_ENVELOPE_PAD) {
    const range = GAIN_MAX - GAIN_MIN;
    const norm = (clampGain(gain) - GAIN_MIN) / range;
    return height - pad - norm * (height - pad * 2);
}

function gainFromPointerY(y, height, pad = VOLUME_ENVELOPE_PAD) {
    const inner = Math.max(1, height - pad * 2);
    if (y >= height - pad - VOLUME_EDGE_SNAP_PX) return 0;
    if (y <= pad + VOLUME_EDGE_SNAP_PX) return GAIN_MAX;
    if (Math.abs(y - gainToY(GAIN_UNIT, height, pad)) <= VOLUME_EDGE_SNAP_PX) return GAIN_UNIT;
    const clampedY = Math.max(pad, Math.min(height - pad, y));
    const norm = 1 - (clampedY - pad) / inner;
    return snapGainValue(GAIN_MIN + norm * (GAIN_MAX - GAIN_MIN));
}

function sortedVolumePoints(volumePoints) {
    return [...(volumePoints || defaultVolumePoints())].sort((a, b) => a.t - b.t);
}

function gainAtNormalizedT(volumePoints, t) {
    const pts = sortedVolumePoints(volumePoints);
    for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        if (t >= a.t && t <= b.t) {
            const span = b.t - a.t || 1;
            return a.gain + (b.gain - a.gain) * ((t - a.t) / span);
        }
    }
    return pts[pts.length - 1]?.gain ?? 1;
}

/** Dibuja la zona de ganancia (relleno + línea + puntos opcionales). */
function drawGainEnvelope(ctx, w, h, volumePoints, opts = {}) {
    const pts = sortedVolumePoints(volumePoints);
    const { fill = true, line = true, points = false, grid = false } = opts;
    const pad = 4;

    if (grid) {
        ctx.strokeStyle = 'rgba(255,255,255,0.06)';
        ctx.lineWidth = 1;
        [GAIN_MIN, GAIN_UNIT, GAIN_MAX].forEach((g) => {
            const y = gainToY(g, h, pad);
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
        });
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.font = '10px JetBrains Mono, monospace';
        ctx.fillText('0%', 4, h - 6);
        ctx.fillText('100%', 4, gainToY(GAIN_UNIT, h, pad) + 4);
        ctx.fillText('120%', 4, 12);
    }

    if (fill && pts.length) {
        ctx.fillStyle = 'rgba(124, 92, 255, 0.22)';
        ctx.beginPath();
        ctx.moveTo(0, h);
        const fillSteps = Math.max(2, Math.min(w, 1200));
        for (let i = 0; i <= fillSteps; i++) {
            const t = i / fillSteps;
            const x = t * w;
            const y = gainToY(gainAtNormalizedT(volumePoints, t), h, pad);
            ctx.lineTo(x, y);
        }
        ctx.lineTo(w, h);
        ctx.closePath();
        ctx.fill();
    }

    if (line && pts.length) {
        ctx.strokeStyle = 'rgba(200, 180, 255, 0.95)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        const steps = Math.max(2, Math.min(w, 1200));
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const x = t * w;
            const y = gainToY(gainAtNormalizedT(volumePoints, t), h, pad);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.stroke();
    }

    if (points) {
        pts.forEach((p, i) => {
            const x = p.t * w;
            const y = gainToY(p.gain, h, pad);
            ctx.fillStyle = i === 0 || i === pts.length - 1 ? '#7c5cff' : '#e8e8f0';
            ctx.beginPath();
            ctx.arc(x, y, 7, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#0c0c18';
            ctx.lineWidth = 1.5;
            ctx.stroke();
        });
    }
}

function downmixBufferRange(buffer, startSample, endSample) {
    const len = Math.max(0, endSample - startSample);
    const out = new Float32Array(len);
    const ch = buffer.numberOfChannels;
    for (let c = 0; c < ch; c++) {
        const data = buffer.getChannelData(c);
        for (let i = 0; i < len; i++) {
            out[i] += (data[startSample + i] || 0) / ch;
        }
    }
    return out;
}

function drawWaveform(canvas, audioBuffer, trimStart = 0, trimEnd = null, volumePoints = null, opts = {}) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const sr = audioBuffer.sampleRate;
    const tempoRate = Math.max(0.25, Math.min(4, opts.tempoRate ?? 1));
    const trimEndSec = trimEnd != null ? trimEnd : audioBuffer.duration;
    const trimDur = Math.max(0, trimEndSec - trimStart);
    const sourceSpanSec = trimDur;
    const start = Math.floor(trimStart * sr);
    const visEndSec = Math.min(trimEndSec, trimStart + sourceSpanSec);
    const end = Math.floor(visEndSec * sr);
    const slice = downmixBufferRange(audioBuffer, start, Math.min(end, audioBuffer.length));

    if (opts.noClear !== true) ctx.clearRect(0, 0, w, h);
    const step = Math.max(1, Math.ceil(slice.length / Math.max(1, w)));
    const mid  = h / 2;

    if (volumePoints) {
        drawGainEnvelope(ctx, w, h, volumePoints, {
            fill: true,
            line: opts.envelopeLine !== false,
            points: false
        });
    }

    const useFreqStyle = !volumePoints;

    if (useFreqStyle && slice.length > 32) {
        if (!volumePoints && opts.clip) {
            // Fast path: render using cached OffscreenCanvas
            if (opts.noClear !== true) ctx.clearRect(0, 0, w, h);
            drawWaveformFromCache(ctx, w, h, opts.clip);
        } else {
            // Fallback for when volume envelopes are present (gain applied)
            const bandCols = getBandPeaksPerColumn(slice, sr, w);
            if (volumePoints) {
                for (let i = 0; i < w; i++) {
                    const g = gainAtNormalizedT(volumePoints, i / Math.max(1, w - 1));
                    bandCols.low[i] *= g;
                    bandCols.mid[i] *= g;
                    bandCols.high[i] *= g;
                }
            }
            if (opts.noClear !== true) ctx.clearRect(0, 0, w, h);
            drawFrequencyBandWaveform(ctx, w, h, bandCols);
        }
        
        if (opts.beatgrid && (opts.beatgrid.beats?.length || opts.beatgrid.times?.length)) {
            const sourceSpanSec = getWaveformSourceSpanSec(trimDur, tempoRate);
            drawClipBeatgrid(ctx, w, h, opts.clip, trimStart, sourceSpanSec, opts.beatgrid, {
                editing: !!opts.beatgridEditing,
                anchorSec: opts.beatgrid.anchorSec
            });
        }
        return;
    } else if (useFreqStyle) {
        for (let i = 0; i < w; i++) {
            let min = 1;
            let max = -1;
            const off = i * step;
            for (let j = 0; j < step && off + j < slice.length; j++) {
                const v = slice[off + j];
                if (v < min) min = v;
                if (v > max) max = v;
            }
            const peak = Math.max(Math.abs(min), Math.abs(max));
            const bodyH = Math.max(1, peak * mid);
            ctx.fillStyle = 'rgba(178, 32, 52, 0.94)';
            ctx.fillRect(i, mid - bodyH, 1, bodyH * 2);
        }
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        ctx.fillRect(0, mid - 0.5, w, 1);
    } else {
        for (let i = 0; i < w; i++) {
            let min = 1;
            let max = -1;
            const off = i * step;
            for (let j = 0; j < step && off + j < slice.length; j++) {
                const v = slice[off + j];
                if (v < min) min = v;
                if (v > max) max = v;
            }
            const g = gainAtNormalizedT(volumePoints, i / Math.max(1, w - 1));
            if (g <= 0) continue;
            const barH = Math.max(1, (max - min) * mid * g);
            ctx.fillStyle = 'rgba(255,255,255,0.22)';
            ctx.fillRect(i, mid + min * mid * g, 1, barH);
        }
        ctx.fillStyle = 'rgba(255,255,255,0.06)';
        ctx.fillRect(0, mid - 0.5, w, 1);
    }

    if (opts.beatgrid && (opts.beatgrid.beats?.length || opts.beatgrid.times?.length)) {
        const sourceSpanSec = getWaveformSourceSpanSec(trimDur, tempoRate);
        drawClipBeatgrid(ctx, w, h, opts.clip, trimStart, sourceSpanSec, opts.beatgrid, {
            editing: !!opts.beatgridEditing,
            anchorSec: opts.beatgrid.anchorSec
        });
    }
}

function drawLiveRecordingWaveform(canvas, peaks = []) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const mid = h / 2;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(46, 204, 113, 0.12)';
    ctx.fillRect(0, 0, w, h);
    if (!peaks.length) {
        ctx.fillStyle = 'rgba(46, 204, 113, 0.5)';
        ctx.fillRect(0, mid - 1, w, 2);
        return;
    }
    const step = Math.max(1, peaks.length / w);
    ctx.fillStyle = 'rgba(120, 255, 180, 0.85)';
    for (let i = 0; i < w; i++) {
        const idx = Math.min(peaks.length - 1, Math.floor(i * step));
        const amp = peaks[idx] || 0;
        const barH = Math.max(2, amp * (h * 0.42));
        ctx.fillRect(i, mid - barH, 1, barH * 2);
    }
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.fillRect(0, mid - 0.5, w, 1);
}

function peakFromAnalyserData(data) {
    let peak = 0;
    for (let i = 0; i < data.length; i++) {
        const v = Math.abs(data[i] - 128) / 128;
        if (v > peak) peak = v;
    }
    return peak;
}

function updateLiveRecordingClipDom(clip) {
    if (!clip?.isLiveRecording) return;
    let el = document.querySelector(`[data-clip-id="${clip.id}"]`);
    if (!el) {
        scheduleRenderTimeline();
        el = document.querySelector(`[data-clip-id="${clip.id}"]`);
    }
    if (!el) return;
    const trimDur = Math.max(0.05, (clip.trimEnd ?? clip.durationSec) - (clip.trimStart || 0));
    el.style.left = `${secToPx(clip.startSec)}px`;
    el.style.width = `${Math.max(secToPx(trimDur), 20)}px`;

    const labelWrap = el.parentElement?.querySelector(`.clip-label-wrapper[data-clip-id=${clip.id}]`);
    if (labelWrap) {
        labelWrap.style.left = `${secToPx(clip.startSec)}px`;
        labelWrap.style.width = `${Math.max(secToPx(trimDur), 20)}px`;
        const inner = labelWrap.querySelector('.clip-label-sticky');
        if (inner) inner.textContent = formatClipDurationLabel(clip);
    }

    const canvas = el.querySelector('.clip-waveform');
    if (canvas) {
        canvas.width = Math.max(40, Math.floor(secToPx(trimDur)));
        drawLiveRecordingWaveform(canvas, liveRecording?.peaks || []);
    }
    const durEl = el.querySelector('.clip-duration');
    if (durEl) durEl.textContent = formatClipDurationLabel(clip);
}

function tickLiveRecordingViz() {
    if (!liveRecording) return;
    const clip = clips.find((c) => c.id === liveRecording.clipId);
    if (!clip) {
        liveRecording = null;
        return;
    }
    if (!isPlaying && liveRecording.freezePlayhead != null) {
        playheadSec = liveRecording.freezePlayhead;
    }
    const relDur = Math.max(0.05, playheadSec - liveRecording.startSec);
    clip.durationSec = relDur;
    clip.trimStart = 0;
    clip.trimEnd = relDur;
    totalDurationSec = Math.max(totalDurationSec, playheadSec + 15, liveRecording.startSec + relDur + 10);

    if (liveRecording.analyser && liveRecording.timeData) {
        liveRecording.analyser.getByteTimeDomainData(liveRecording.timeData);
        liveRecording.peaks.push(peakFromAnalyserData(liveRecording.timeData));
        if (liveRecording.peaks.length > 8000) {
            liveRecording.peaks = liveRecording.peaks.slice(-4000);
        }
    }

    updatePlayhead();
    updateLiveRecordingClipDom(clip);
    liveRecording.raf = requestAnimationFrame(tickLiveRecordingViz);
}

// ============================================================
// GRABACIÓN EN VIVO (espectrograma)
// ============================================================
export async function decodeBlobToAudioBuffer(blob) {
    await ensureAudioContext();
    const arrayBuf = await blob.arrayBuffer();
    return audioCtx.decodeAudioData(arrayBuf.slice(0));
}

export async function decodeFileToAudioBuffer(file) {
    return decodeBlobToAudioBuffer(file);
}

export function cancelGrafemaLiveRecording() {
    if (liveRecording?.raf) cancelAnimationFrame(liveRecording.raf);
    if (liveRecording?.clipId) {
        clips = clips.filter((c) => c.id !== liveRecording.clipId);
    }
    liveRecording = null;
    stopPlayback();
    stopPlayheadClock();
    scheduleRenderTimeline();
}

export function beginGrafemaLiveRecording({ trackId, grafemaId, label, kind, startSec }) {
    cancelGrafemaLiveRecording();
    recordEditBeforeChange();
    stopPlayback();
    const clipId = `live_rec_${grafemaId}_${Date.now()}`;
    const clip = {
        id: clipId,
        trackId,
        grafemaId,
        label: label || trackId,
        kind: kind || 'mic',
        audioBuffer: null,
        durationSec: 0.05,
        startSec: Math.max(0, startSec),
        trimStart: 0,
        trimEnd: 0.05,
        volumePoints: [{ t: 0, gain: 1 }, { t: 1, gain: 1 }],
        isLiveRecording: true
    };
    clips.push(clip);
    liveRecording = {
        clipId,
        trackId,
        grafemaId,
        startSec: clip.startSec,
        startedAt: performance.now(),
        freezePlayhead: clip.startSec,
        peaks: [],
        analyser: null,
        timeData: null,
        raf: null
    };
    playheadSec = clip.startSec;
    totalDurationSec = Math.max(totalDurationSec, playheadSec + 15);
    scheduleRenderTimeline();
    updatePlayhead();
    tickLiveRecordingViz();
    setStatus('Grabando… reproduciendo pistas activas (parlante verde).');
    void startPlayback().catch((err) => {
        console.warn('[editor] playback al grabar:', err.message);
        setStatus('Grabando… (sin reproducción de fondo: inicia transporte manualmente)');
    });
}

export async function attachLiveRecordingStream(stream) {
    if (!liveRecording || !stream) return;
    await ensureAudioContext();
    try {
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);
        liveRecording.analyser = analyser;
        liveRecording.timeData = new Uint8Array(analyser.fftSize);
    } catch (err) {
        console.warn('[editor] live analyser:', err.message);
    }
}

export async function finalizeGrafemaLiveRecording(blob) {
    if (!liveRecording) return null;
    if (liveRecording.raf) cancelAnimationFrame(liveRecording.raf);
    const rec = liveRecording;
    liveRecording = null;
    stopPlayback();
    stopPlayheadClock();

    const clip = clips.find((c) => c.id === rec.clipId);
    if (!clip) return null;

    let audioBuf = null;
    if (blob?.size) {
        try {
            audioBuf = await decodeBlobToAudioBuffer(blob);
        } catch (err) {
            console.warn('[editor] decode grabación:', err.message);
        }
    }

    if (audioBuf) {
        clip.audioBuffer = audioBuf;
        clip.durationSec = audioBuf.duration;
        clip.trimStart = 0;
        clip.trimEnd = audioBuf.duration;
        playheadSec = Math.min(rec.startSec + audioBuf.duration, totalDurationSec);
    }

    delete clip.isLiveRecording;
    totalDurationSec = Math.max(
        totalDurationSec,
        clip.startSec + (clip.durationSec || 0) + 10
    );
    scheduleRenderTimeline();
    updatePlayhead();
    commitEdit();
    return clip;
}

/** Muestra el audio en el pergamino antes de terminar la subida a Firebase. */
export async function previewGrafemaAudioOnTimeline({
    trackId,
    grafemaId,
    label,
    kind,
    audioBuffer,
    startSec
}) {
    if (!audioBuffer) return;
    clips = clips.filter(
        (c) => !c.isLiveRecording && !(String(c.id).startsWith('preview_') && c.trackId === trackId)
    );
    const trimDur = audioBuffer.duration;
    clips.push({
        id: `preview_${grafemaId}_${Date.now()}`,
        trackId,
        grafemaId,
        label: label || trackId,
        kind: kind || 'mic',
        audioBuffer,
        durationSec: trimDur,
        startSec: Math.max(0, startSec),
        trimStart: 0,
        trimEnd: trimDur,
        stackOrder: getNextStackOrder(trackId),
        volumePoints: [{ t: 0, gain: 1 }, { t: 1, gain: 1 }]
    });
    totalDurationSec = Math.max(totalDurationSec, startSec + trimDur + 10);
    renderTrackLabels();
    scheduleRenderTimeline();
    updatePlayhead();
}

// ============================================================
// TRACK LABELS COLUMN (sticky izquierda)
// ============================================================
function trackHasAudio(trackId) {
    return clips.some((c) => c.trackId === trackId && c.audioBuffer);
}

function isOwnPergaminoTrack(track) {
    return (
        !editorReadOnly
        && track.locutorId === myLocutorId
        && track.kind !== 'mix'
        && track.id !== 'mix_ref'
    );
}

function pergaminoTrackShortName(track) {
    if (!track) return 'espectrograma';
    return (track.label || '')
        .replace(/ — (Pergamino|Mic|Música|Espectrograma.*)$/i, '')
        .trim() || track.label || 'espectrograma';
}

export function getViewportBpm() {
    return viewportBpm;
}

export function setViewportBpm(bpm, { commit = false } = {}) {
    viewportBpm = normalizeGrafemaBpm(bpm);
    scheduleRenderTimeline();
    if (isPlaying && audioCtx) {
        stopAllClipPlayback();
        lastPlayheadSyncSec = null;
        syncPlaybackToPlayhead();
    }
    if (commit) commitEdit();
}

export function applyRemoteViewportBpm(_bpm) {
    /* BPM global del viewport eliminado: cada pista usa bpmOriginal / bpmTarget. */
    if (isPlaying && audioCtx) {
        stopAllClipPlayback();
        lastPlayheadSyncSec = null;
        syncPlaybackToPlayhead();
    }
}

function getClipTempoRate(clip) {
    return resolveClipTempoRate(clip);
}

function setClipBpm(clipId, bpmOriginal, bpmTarget = null, opts = {}) {
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) return;
    clip.bpmOriginal = bpmOriginal != null ? normalizeGrafemaBpm(bpmOriginal) : null;
    clip.bpmTarget = bpmTarget != null ? normalizeGrafemaBpm(bpmTarget) : null;
    clip._rhythmOnsetsKey = null;
    if (!opts.preserveBeatGrid) {
        clip.proBeatGrid = null;
    }
}

function getClipSourceTrim(clip) {
    if (!clip?.audioBuffer) return { trimStart: 0, trimEnd: 0 };
    const dur = clip.audioBuffer.duration;
    let trimStart = Math.max(0, clip.trimStart ?? 0);
    let trimEnd = clip.trimEnd ?? clip.durationSec ?? dur;
    if (!Number.isFinite(trimEnd) || trimEnd <= 0) trimEnd = dur;
    trimEnd = Math.min(dur, Math.max(trimStart + MIN_CLIP_TRIM_SEC, trimEnd));
    if (trimEnd <= trimStart + MIN_CLIP_TRIM_SEC) {
        trimStart = 0;
        trimEnd = dur;
    }
    return { trimStart, trimEnd };
}

function setClipProBeatGrid(clipId, proBeatGrid) {
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) return;
    clip.proBeatGrid = proBeatGrid ?? null;
    if (proBeatGrid?.bpm != null) {
        clip.bpmOriginal = normalizeGrafemaBpm(proBeatGrid.bpm);
    }
    if (proBeatGrid?.anchorSec != null) {
        clip.beatAnchorSec = proBeatGrid.anchorSec;
    } else {
        const downbeat = proBeatGrid?.beats?.find((b) => b.isDownbeat);
        if (downbeat) clip.beatAnchorSec = downbeat.time;
    }
    clip._rhythmOnsetsKey = null;
}

function syncClipBeatGrid(clipId) {
    const clip = clips.find((c) => c.id === clipId);
    if (!clip?.bpmOriginal) return;
    const onsets = ensureClipRhythmOnsets(clip);
    const trimStart = clip.trimStart ?? 0;
    const trimEnd = clip.trimEnd ?? clip.durationSec ?? trimStart;
    let anchor = clip.beatAnchorSec;
    const beatSec = 60 / normalizeGrafemaBpm(clip.bpmOriginal);
    if (anchor == null && onsets.length) {
        anchor = findBestBarAnchor(onsets, beatSec, trimStart, trimEnd);
        clip.beatAnchorSec = anchor;
    }
    if (anchor == null) return;
    const grid = rebuildClipBeatgrid(clip, anchor, onsets);
    if (grid?.proBeatGrid) clip.proBeatGrid = grid.proBeatGrid;
}

function setClipRhythmOnsets(clipId, onsetsSec, realignAnchor = false) {
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) return;
    clip.rhythmOnsetsSec = Array.isArray(onsetsSec) ? onsetsSec : [];
    clip._rhythmOnsetsKey = rhythmOnsetsCacheKey(clip);
    if (
        clip.rhythmOnsetsSec.length
        && clip.bpmOriginal != null
        && realignAnchor
        && !clip.proBeatGrid
    ) {
        const trimStart = clip.trimStart ?? 0;
        let trimEnd = clip.trimEnd ?? clip.durationSec ?? trimStart;
        if (clip.audioBuffer && trimEnd <= trimStart + 0.05) {
            trimEnd = clip.audioBuffer.duration;
        }
        realignClipBeatgridToCompas(clip, clip.rhythmOnsetsSec);
        syncClipBeatGrid(clip.id);
    } else if (clip.beatAnchorSec == null && clip.rhythmOnsetsSec.length) {
        ensureClipBeatAnchor(clip, clip.rhythmOnsetsSec);
    }
}

function setClipBeatAnchor(clipId, anchorSec, opts = {}) {
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) return;
    if (clip.beatGridLocked && !opts.force) {
        setStatus('Beat grid bloqueado (tecla L para desbloquear en edición).');
        return;
    }
    const trimStart = clip.trimStart ?? 0;
    const trimEnd = clip.trimEnd ?? clip.durationSec ?? trimStart;
    const next = Math.max(trimStart, Math.min(trimEnd, anchorSec));
    clip.beatAnchorSec = next;
    if (opts.rebuild !== false && clip.bpmOriginal != null) {
        const grid = rebuildClipBeatgrid(clip, next, clip.rhythmOnsetsSec);
        if (grid?.proBeatGrid) clip.proBeatGrid = grid.proBeatGrid;
    }
}

function toggleClipBeatGridLock(clipId) {
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) return false;
    clip.beatGridLocked = !clip.beatGridLocked;
    setStatus(clip.beatGridLocked ? 'Beat grid bloqueado.' : 'Beat grid desbloqueado.');
    refreshClipDisplay(clipId);
    return clip.beatGridLocked;
}

function rhythmOnsetsCacheKey(clip) {
    return `pro|v${BEAT_GRID_ANALYSIS_VERSION}|${clip.trimStart ?? 0}|${clip.trimEnd ?? ''}|${clip.durationSec ?? 0}|${clip.bpmOriginal ?? ''}`;
}

function ensureClipRhythmOnsets(clip) {
    if (!clip?.audioBuffer) return [];
    const key = rhythmOnsetsCacheKey(clip);
    if (clip._rhythmOnsetsKey === key && clip.rhythmOnsetsSec?.length) {
        return clip.rhythmOnsetsSec;
    }
    if (clip.proBeatGrid?.onsetsSec?.length) {
        clip.rhythmOnsetsSec = clip.proBeatGrid.onsetsSec;
        clip._rhythmOnsetsKey = key;
        return clip.rhythmOnsetsSec;
    }
    if (!clip.bpmOriginal) {
        return clip.rhythmOnsetsSec ?? [];
    }
    let trimStart = clip.trimStart ?? 0;
    let trimEnd = clip.trimEnd ?? clip.durationSec ?? clip.audioBuffer.duration;
    if (trimEnd <= trimStart + 0.05) trimEnd = clip.audioBuffer.duration;
    const beatSec = 60 / normalizeGrafemaBpm(clip.bpmOriginal);
    const onsets = getRhythmOnsetsForTrim(clip.audioBuffer, {
        trimStart,
        trimEnd,
        beatSec
    });
    clip.rhythmOnsetsSec = onsets;
    clip._rhythmOnsetsKey = key;
    return onsets;
}

function restartClipPlaybackIfActive(clipId) {
    if (!isPlaying || !audioCtx) return;
    const clip = clips.find((c) => c.id === clipId);
    if (!clip || !playingClipIds.has(clipId)) return;
    stopClipPlayback(clipId);
    if (isPlayheadOverClip(clip, playheadSec)) {
        startClipSourceAtPlayhead(clip, playheadSec);
    }
}

function drawClipWaveformNow(canvas, clip) {
    if (!clip?.audioBuffer || !canvas) return;
    const { trimStart, trimEnd } = getClipSourceTrim(clip);
    const beatgrid = clip.bpmOriginal != null ? buildStraightBeatgrid(clip) : null;
    drawWaveform(
        canvas,
        clip.audioBuffer,
        trimStart,
        trimEnd,
        null,
        {
            tempoRate: getClipTempoRate(clip),
            bpmOriginal: clip.bpmOriginal ?? null,
            clip,
            beatgrid,
            beatgridEditing: clip.id === beatgridEditClipId
        }
    );
}

function refreshClipDisplay(clipId) {
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) return;
    const el = document.querySelector(`[data-clip-id="${clipId}"]`);
    if (el) {
        const canvas = el.querySelector('.clip-waveform');
        if (canvas && clip.audioBuffer) drawClipWaveformNow(canvas, clip);
        updateClipPhaseBadge(el, clip);
        const lane = el.closest('.track-lane');
        if (lane) {
            const trackClips = clips
                .filter((c) => c.trackId === clip.trackId)
                .sort((a, b) => (a.stackOrder ?? 0) - (b.stackOrder ?? 0));
            lane.querySelector('.lane-rhythm-overlay')?.remove();
            renderLaneRhythmOverlay(lane, trackClips, {
                secToPx,
                sourceBeatToTimelineSec,
                clipTimelineEndSec
            });
        }
    } else {
        refreshTrackLaneClips(clip.trackId);
    }
    clips
        .filter((c) => c.trackId === clip.trackId && c.id !== clipId)
        .forEach((other) => {
            const otherEl = document.querySelector(`[data-clip-id="${other.id}"]`);
            if (otherEl) updateClipPhaseBadge(otherEl, other);
        });
    restartClipPlaybackIfActive(clipId);
}

function populateClipBpmFlyout(clip) {
    if (!clipBpmFlyout) return;
    clipBpmFlyout.innerHTML = '';
    if (!clipBelongsToMyPergamino(clip) || !clip.audioBuffer) return;

    const addItem = (action, label, opts = {}) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.action = action;
        btn.className = 'clip-layer-flyout__item';
        btn.textContent = label;
        if (opts.title) btn.title = opts.title;
        if (opts.disabled) btn.disabled = true;
        clipBpmFlyout.appendChild(btn);
    };

    addItem(
        'bpm-analyze',
        'Analizar BPM',
        { title: 'Detecta tempo, compás y asigna el beat grid al espectrograma' }
    );
    addItem('bpm-edit', 'Editar BPM', {
        title: 'Cambiar BPM de trabajo del fragmento (tempo en el pergamino)'
    });

    const refAbove = getLaneRhythmRefClip(clip, 'above');
    const refBelow = getLaneRhythmRefClip(clip, 'below');
    const syncRef = refAbove || refBelow;
    addItem('bpm-sync', 'Sincronizar BPM', {
        title: syncRef
            ? `Iguala tempo y compás con «${syncRef.label || 'otra capa'}»`
            : 'Necesitas otra capa de audio en la misma franja',
        disabled: !syncRef
    });
}

function updateClipContextMenuBpmAction(clip) {
    const wrap = clipContextMenu?.querySelector('.clip-context-menu__bpm-wrap');
    const toggle = wrap?.querySelector('[data-action="bpm-toggle"]');
    const show = !editorReadOnly && clipBelongsToMyPergamino(clip) && clip.audioBuffer;
    if (wrap) wrap.hidden = !show;
    if (toggle) {
        const bpmLabel = clip?.bpmOriginal != null
            ? `BPM · ${Math.round(normalizeGrafemaBpm(clip.bpmOriginal))}`
            : 'BPM';
        toggle.textContent = bpmLabel;
    }
    populateClipBpmFlyout(clip);
}

function getMyPergaminoTracks() {
    return trackDefs.filter((t) => isOwnPergaminoTrack(t));
}

function clipBelongsToMyPergamino(clip) {
    if (!clip?.trackId || clip.isLiveRecording || !clip.audioBuffer) return false;
    const track = trackDefs.find((t) => t.id === clip.trackId);
    return !!track && isOwnPergaminoTrack(track);
}

function setLastPergaminoTrackId(trackId) {
    const track = trackDefs.find((t) => t.id === trackId);
    if (track && isOwnPergaminoTrack(track)) lastPergaminoTrackId = trackId;
}

function hasClipClipboard() {
    return !!(clipClipboard?.items?.length);
}

function serializeClipboardEntry(clip) {
    return {
        sourceClipId: clip.id,
        startSec: clip.startSec ?? 0,
        trimStart: clip.trimStart ?? 0,
        trimEnd: clip.trimEnd ?? clip.durationSec ?? 0,
        durationSec: clip.durationSec,
        stackOrder: clip.stackOrder ?? 0,
        audioUrl: clip.audioUrl || null,
        storagePath: clip.storagePath || null,
        volumePoints: clip.volumePoints?.length
            ? JSON.parse(JSON.stringify(clip.volumePoints))
            : [{ t: 0, gain: 1 }, { t: 1, gain: 1 }],
        label: clip.label,
        kind: clip.kind,
        bpmOriginal: clip.bpmOriginal ?? null,
        bpmTarget: clip.bpmTarget ?? null,
        beatAnchorSec: clip.beatAnchorSec ?? null,
        beatGridLocked: !!clip.beatGridLocked,
        beatGrid: serializeProBeatGrid(clip.proBeatGrid),
        syncRefTrackId: clip.syncRefTrackId ?? null,
        syncGroupId: clip.syncGroupId ?? null
    };
}

function copyClipsToClipboard(clipIds, { cut = false } = {}) {
    const items = clipIds
        .map((id) => clips.find((c) => c.id === id))
        .filter((c) => clipBelongsToMyPergamino(c));
    if (!items.length) return false;
    clipClipboard = {
        mode: cut ? 'cut' : 'copy',
        sourceTrackId: items[0].trackId,
        items: items.map(serializeClipboardEntry),
        buffers: items.map((c) => c.audioBuffer)
    };
    return true;
}

function removeClipsByIds(ids) {
    const idSet = new Set(ids);
    for (let i = clips.length - 1; i >= 0; i--) {
        if (idSet.has(clips[i].id)) clips.splice(i, 1);
    }
}

function pasteClipboardToTrack(targetTrackId, atSec = playheadSec) {
    if (!hasClipClipboard() || editorReadOnly) return false;
    const track = trackDefs.find((t) => t.id === targetTrackId);
    if (!track || !isOwnPergaminoTrack(track)) return false;

    recordEditBeforeChange();
    const baseStart = Math.min(...clipClipboard.items.map((i) => i.startSec));
    const pasteAt = Math.max(0, atSec);
    const affected = new Set([targetTrackId]);

    clipClipboard.items.forEach((item, idx) => {
        const offset = item.startSec - baseStart;
        const startSec = Math.max(0, pasteAt + offset);
        const trimStart = item.trimStart ?? 0;
        const trimEnd = item.trimEnd ?? item.durationSec ?? 0;
        const timelineDur = clipTimelineDurationSec({
            trimStart,
            trimEnd,
            durationSec: item.durationSec,
            bpmOriginal: item.bpmOriginal ?? null,
            bpmTarget: item.bpmTarget ?? null
        });
        const durationMs = Math.max(1, Math.round(timelineDur * 1000));
        const trozo = createTrozoAtPergamino(startSec, durationMs, 0, {
            id: newTrozoId(),
            audioUrl: item.audioUrl,
            storagePath: item.storagePath
        });
        trozo.trimStart = trimStart;
        trozo.trimEnd = trimEnd;
        trozo.volumePoints = item.volumePoints;
        trozo.startSec = startSec;
        trozo.bpm_original = item.bpmOriginal ?? null;
        trozo.bpm_target = item.bpmTarget ?? null;
        if (item.beatAnchorSec != null) {
            trozo.beat_anchor_ms = Math.round(item.beatAnchorSec * 1000);
        }
        if (item.beatGrid) trozo.beat_grid = item.beatGrid;
        if (item.syncRefTrackId) trozo.sync_ref_track_id = item.syncRefTrackId;
        if (item.syncGroupId) trozo.sync_group_id = item.syncGroupId;
        pushClipFromTrozo({
            trackId: targetTrackId,
            label: track.label,
            kind: track.kind || 'mic',
            grafemaId: track.grafemaId,
            audioBuf: clipClipboard.buffers[idx],
            trozo,
            stackOrder: getNextStackOrder(targetTrackId)
        });
    });

    if (clipClipboard.mode === 'cut') {
        affected.add(clipClipboard.sourceTrackId);
        removeClipsByIds(clipClipboard.items.map((i) => i.sourceClipId));
        clipClipboard.mode = 'copy';
        selectedClipId = null;
    }

    affected.forEach((tid) => refreshTrackLaneClips(tid));
    scheduleRenderTimeline();
    commitEdit();
    setStatus(
        `Audio pegado en «${pergaminoTrackShortName(track)}» desde ${fmtTime(pasteAt)}`
        + (clipClipboard.items.length > 1 ? ` (${clipClipboard.items.length} capas)` : '')
    );
    return true;
}

function moveClipToTrack(clipId, targetTrackId) {
    const clip = clips.find((c) => c.id === clipId);
    const track = trackDefs.find((t) => t.id === targetTrackId);
    if (!clip || !track || !clipBelongsToMyPergamino(clip) || !isOwnPergaminoTrack(track)) return false;
    if (clip.trackId === targetTrackId) return false;

    recordEditBeforeChange();
    const fromTrack = clip.trackId;
    clip.trackId = targetTrackId;
    clip.grafemaId = track.grafemaId;
    clip.label = track.label;
    clip.kind = track.kind || 'mic';
    clip.stackOrder = getNextStackOrder(targetTrackId);
    refreshTrackLaneClips(fromTrack);
    refreshTrackLaneClips(targetTrackId);
    scheduleRenderTimeline();
    commitEdit();
    setStatus(`Segmento movido a «${pergaminoTrackShortName(track)}».`);
    return true;
}

function copySelectedClip() {
    if (!selectedClipId || !copyClipsToClipboard([selectedClipId])) {
        setStatus('Selecciona un segmento tuyo para copiar.');
        return false;
    }
    setStatus('Segmento copiado. Clic derecho en otra franja → Pegar, o Ctrl+V.');
    return true;
}

function cutClipById(clipId) {
    if (!copyClipsToClipboard([clipId], { cut: true })) return false;
    recordEditBeforeChange();
    removeClipsByIds([clipId]);
    if (selectedClipId === clipId) selectedClipId = null;
    scheduleRenderTimeline();
    commitEdit();
    setStatus('Segmento cortado. Elige franja y pega (Ctrl+V o menú).');
    return true;
}

function cutSelectedClip() {
    if (!selectedClipId) return false;
    if (!cutClipById(selectedClipId)) {
        setStatus('Selecciona un segmento tuyo para cortar.');
        return false;
    }
    return true;
}

function pasteToPergaminoTrack(targetTrackId) {
    if (!hasClipClipboard()) {
        setStatus('No hay audio en el portapapeles. Copia o corta un segmento primero.');
        return false;
    }
    const trackId = targetTrackId || lastPergaminoTrackId || getMyPergaminoTracks()[0]?.id;
    if (!trackId) {
        setStatus('No hay franjas tuyas para pegar.');
        return false;
    }
    return pasteClipboardToTrack(trackId, playheadSec);
}

const GRAFEMA_SPEAKER_SVG =
    '<svg viewBox="0 0 24 24" width="18" height="18" focusable="false" aria-hidden="true">'
    + '<path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/>'
    + '</svg>';

function defaultGrafemaAudible(track) {
    if (!track?.grafemaId) return true;
    if (!myLocutorId) return true;
    return track.locutorId === myLocutorId;
}

function isGrafemaAudible(grafemaId, track) {
    if (!grafemaId) return true;
    if (!grafemaAudible.has(grafemaId)) {
        const def = track || trackDefs.find((t) => t.grafemaId === grafemaId);
        grafemaAudible.set(grafemaId, defaultGrafemaAudible(def));
    }
    return grafemaAudible.get(grafemaId);
}

function clipIsAudible(clip) {
    if (clip.isLiveRecording) return false;
    const gf = clip.grafemaId || parseTrackGrafema(clip.trackId).grafemaId;
    if (!gf) return true;
    return isGrafemaAudible(gf);
}

function createGrafemaListenButton(track) {
    const on = isGrafemaAudible(track.grafemaId, track);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn-grafema-listen${on ? ' btn-grafema-listen--on' : ''}`;
    btn.dataset.grafemaId = track.grafemaId;
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute(
        'aria-label',
        on ? 'Silenciar espectrograma en la salida' : 'Escuchar espectrograma en la salida'
    );
    btn.title = on ? 'Silenciar en la salida' : 'Escuchar en la salida';
    btn.innerHTML = GRAFEMA_SPEAKER_SVG;
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleGrafemaAudible(track.grafemaId);
    });
    return btn;
}

function updateGrafemaListenButtons() {
    document.querySelectorAll('.btn-grafema-listen[data-grafema-id]').forEach((btn) => {
        const id = btn.dataset.grafemaId;
        const track = trackDefs.find((t) => t.grafemaId === id);
        const on = isGrafemaAudible(id, track);
        btn.classList.toggle('btn-grafema-listen--on', on);
        btn.setAttribute('aria-pressed', String(on));
        btn.title = on ? 'Silenciar en la salida' : 'Escuchar en la salida';
        btn.setAttribute(
            'aria-label',
            on ? 'Silenciar espectrograma en la salida' : 'Escuchar espectrograma en la salida'
        );
    });
}

function toggleGrafemaAudible(grafemaId) {
    const track = trackDefs.find((t) => t.grafemaId === grafemaId);
    const next = !isGrafemaAudible(grafemaId, track);
    grafemaAudible.set(grafemaId, next);
    updateGrafemaListenButtons();
    if (isPlaying || liveRecording) {
        void restartTransportPlayback();
    }
    setStatus(next ? 'Espectrograma audible en la salida.' : 'Espectrograma silenciado en la salida.');
}

function sortTrackDefsInPlace() {
    const kindOrder = { mix: 0, mic: 1, music: 2 };
    trackDefs.sort((a, b) => {
        const oa = kindOrder[a.kind] ?? 9;
        const ob = kindOrder[b.kind] ?? 9;
        if (oa !== ob) return oa - ob;
        if (a.locutorId !== b.locutorId) {
            return String(a.locutorId || '').localeCompare(String(b.locutorId || ''));
        }
        return String(a.grafemaId || '').localeCompare(String(b.grafemaId || ''));
    });
}

export function trackDefFromGrafema(gf, locutorId, locutores = []) {
    const locList = normalizeLocutoresList(locutores);
    const locName = locList.find((l) => l.id === locutorId)?.nombre || locutorId;
    const isPrincipal = gf.id === PRINCIPAL_GRAFEMA_ID;
    return {
        id: buildTrackId(locutorId, gf.id, gf.kind || 'mic'),
        label: gf.nombre || (isPrincipal ? `${locName} — Pergamino` : `${locName} — Espectrograma`),
        kind: gf.kind || 'mic',
        locutorId,
        grafemaId: gf.id,
        grafemaTipo: gf.tipo || (isPrincipal ? 'principal' : 'anadido')
    };
}

function createTrackLabelRow(track) {
    const row = document.createElement('div');
    row.className = `track-label-row track-label-row--${track.kind}`;
    row.dataset.trackId = track.id;
    row.dataset.locutorId = track.locutorId || '';
    row.dataset.grafemaId = track.grafemaId || '';

    if (isOwnPergaminoTrack(track)) {
        row.classList.add('track-label-row--pergamino');
        if (syncPickMode) row.classList.add('track-label-row--sync-pick');
        if (syncPickTrackIds.has(track.id)) row.classList.add('track-label-row--sync-selected');
        if (!editorReadOnly) {
            row.style.cursor = syncPickMode ? 'pointer' : '';
            row.addEventListener('pointerdown', (e) => {
                if (e.button !== 0 || !syncPickMode) return;
                if (e.target.closest('input, button, a')) return;
                e.preventDefault();
                e.stopPropagation();
                toggleSyncPickTrack(track.id);
            });
        }
        const head = document.createElement('div');
        head.className = 'track-label-pergamino-head';
        if (track.grafemaId) {
            head.appendChild(createGrafemaListenButton(track));
        }

        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.className = 'track-rename-input';
        nameInput.value = track.label.replace(/ — (Pergamino|Mic|Música|Espectrograma.*)$/i, '').trim() || track.label;
        nameInput.placeholder = 'Nombre del espectrograma';
        nameInput.maxLength = 80;
        nameInput.addEventListener('change', () => {
            pergaminoStripHandlers?.onRename?.({
                locutorId: track.locutorId,
                grafemaId: track.grafemaId,
                nombre: nameInput.value.trim() || 'Espectrograma'
            });
        });
        head.appendChild(nameInput);
        row.appendChild(head);

        const actions = document.createElement('div');
        actions.className = 'track-label-strip-actions';

        const loadBtn = document.createElement('button');
        loadBtn.type = 'button';
        loadBtn.className = 'btn-strip-audio';
        loadBtn.textContent = 'Añadir/Cargar';
        loadBtn.title = 'Añadir o cargar audio desde un archivo en el ordenador (en el playhead)';
        loadBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            pergaminoStripHandlers?.onLoad?.({
                locutorId: track.locutorId,
                grafemaId: track.grafemaId
            });
        });

        const recBtn = document.createElement('button');
        recBtn.type = 'button';
        recBtn.className = 'btn-strip-audio btn-strip-audio--record';
        recBtn.textContent = 'Grabar';
        recBtn.title = 'Grabar desde el micrófono (entrada) en el playhead';
        recBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            pergaminoStripHandlers?.onRecord?.({
                locutorId: track.locutorId,
                grafemaId: track.grafemaId,
                button: recBtn
            });
        });

        actions.append(loadBtn, recBtn);

        if (trackHasAudio(track.id)) {
            const expBtn = document.createElement('button');
            expBtn.type = 'button';
            expBtn.className = 'btn-strip-audio btn-strip-audio--export';
            expBtn.textContent = '⬇';
            expBtn.title = 'Exportar espectrograma (WAV)';
            expBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                pergaminoStripHandlers?.onExport?.({
                    locutorId: track.locutorId,
                    grafemaId: track.grafemaId
                });
            });
            actions.appendChild(expBtn);
        }

        if (track.grafemaTipo === 'anadido') {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'btn-strip-audio btn-strip-audio--delete';
            delBtn.textContent = '✕';
            delBtn.title = 'Eliminar espectrograma';
            delBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                pergaminoStripHandlers?.onDelete?.({
                    locutorId: track.locutorId,
                    grafemaId: track.grafemaId
                });
            });
            actions.appendChild(delBtn);
        }

        row.appendChild(actions);
    } else {
        if (track.grafemaId) {
            row.appendChild(createGrafemaListenButton(track));
        }
        const icon = track.kind === 'mix' ? '🎛️' : track.kind === 'music' ? '🎵' : '📜';
        const iconSpan = document.createElement('span');
        iconSpan.className = 'track-label-icon';
        iconSpan.textContent = icon;
        const nameSpan = document.createElement('span');
        nameSpan.className = 'track-label-name';
        nameSpan.textContent = track.label;
        row.append(iconSpan, nameSpan);
    }

    return row;
}

function getTimelineLayoutContext() {
    const width = secToPx(totalDurationSec);
    const inlineEditId = volumeEditClipId || beatgridEditClipId;
    const extraW = inlineEditId ? VOLUME_EDIT_COL_W : 0;
    if (timelineInner) timelineInner.style.minWidth = `${width + 20 + extraW}px`;
    editorMain?.classList.toggle('editor-volume-editing', !!volumeEditClipId);
    editorMain?.classList.toggle('editor-beatgrid-editing', !!beatgridEditClipId);
    editorMain?.classList.toggle('editor-sync-picking', syncPickMode);
    return {
        width,
        laneGridGrad: timelineGridGradient(secToPx(getTimelineGridStepSec())),
        editClip: inlineEditId ? clips.find((c) => c.id === inlineEditId) : null,
        volumeEdit: !!volumeEditClipId,
        beatgridEdit: !!beatgridEditClipId,
        syncPick: syncPickMode
    };
}

function getLastOwnPergaminoTrackId() {
    const list = trackDefs.filter((t) => isOwnPergaminoTrack(t));
    return list.length ? list[list.length - 1].id : null;
}

function syncPickTrackLabel(track) {
    return pergaminoTrackShortName(track);
}

function enterSyncPickMode() {
    if (editorReadOnly) return;
    setStatus(
        'Ritmo por franja: escanea BPM en cada capa, revisa las marcas de compás y usa «Alinear ritmo con capa superior/inferior» en el menú del clip.'
    );
    return;
    if (syncPickMode) return;
    const eligible = getSyncPickEligibleTracks();
    if (eligible.length < 2) {
        setStatus('Necesitas al menos dos espectrogramas en el capítulo.');
        return;
    }
    if (volumeEditClipId) exitInlineVolumeEdit(false);
    if (beatgridEditClipId) exitInlineBeatgridEdit(false);
    stopGrafemaSyncPreview();
    syncPickMode = true;
    syncPickTrackIds = new Set();
    const btn = document.getElementById('btn-grafema-sync');
    btn?.classList.add('active');
    btn?.setAttribute('aria-pressed', 'true');
    updateSyncToolbarStepUi();
    scheduleRenderTimeline();
    renderTrackLabels();
    setStatus(
        'Selecciona franjas: clic en el espectrograma o en la etiqueta izquierda (verde = incluida). Luego Aceptar.'
    );
}

function exitSyncPickMode() {
    if (!syncPickMode && !isSyncPanelOpen()) return;
    syncPickMode = false;
    syncPickTrackIds.clear();
    const panel = document.getElementById('grafema-sync-panel');
    if (panel) {
        panel.hidden = true;
        panel.setAttribute('aria-hidden', 'true');
    }
    updateSyncToolbarStepUi();
    const btn = document.getElementById('btn-grafema-sync');
    btn?.classList.remove('active');
    btn?.setAttribute('aria-pressed', 'false');
    scheduleRenderTimeline();
    renderTrackLabels();
    setStatus('Sincronización cancelada.');
}

function updateSyncToolbarStepUi() {
    const step = document.getElementById('sync-toolbar-step');
    const acceptBtn = document.getElementById('btn-sync-pick-accept');
    const hint = document.getElementById('sync-toolbar-hint');
    if (!step) return;
    const show = syncPickMode && !isSyncPanelOpen();
    step.hidden = !show;
    if (acceptBtn) {
        acceptBtn.disabled = syncPickTrackIds.size < 2;
    }
    if (hint && show) {
        const n = syncPickTrackIds.size;
        hint.textContent = n > 0
            ? `${n} franja(s) seleccionada(s). Pulsa Aceptar para elegir la pista de referencia.`
            : 'Clic en cada espectrograma o etiqueta izquierda. Verde = incluida.';
    }
}

function confirmSyncPickSelection() {
    if (!syncPickMode) return;
    if (syncPickTrackIds.size < 2) {
        setStatus('Marca al menos dos franjas (verde) antes de aceptar.');
        return;
    }
    const withAudio = [...syncPickTrackIds].filter((id) => trackHasSyncableAudio(id));
    if (withAudio.length < 2) {
        setStatus('Al menos dos franjas seleccionadas deben tener audio cargado.');
        return;
    }
    updateSyncToolbarStepUi();
    renderTrackLabels();
    openSyncPanel();
    setStatus('Elige la pista de referencia en el panel. El resto se adaptará a su tempo y compás.');
}

function toggleSyncPickTrack(trackId) {
    const track = trackDefs.find((t) => t.id === trackId);
    if (!track || !isOwnPergaminoTrack(track)) return;
    if (!syncPickMode) {
        enterSyncPickMode();
        if (!syncPickMode) return;
    }
    if (syncPickTrackIds.has(trackId)) syncPickTrackIds.delete(trackId);
    else syncPickTrackIds.add(trackId);
    updateSyncToolbarStepUi();
    scheduleRenderTimeline();
    renderTrackLabels();
    const n = syncPickTrackIds.size;
    setStatus(
        n > 0
            ? `${n} franja(s) marcada(s). Pulsa Aceptar (debajo de Sincronizar) para continuar.`
            : 'Ninguna franja marcada. Clic en espectrogramas o etiquetas izquierdas.'
    );
}

function getSyncTrackDetailForPanel(trackId) {
    const track = trackDefs.find((t) => t.id === trackId);
    const trackClips = clips.filter(
        (c) => c.trackId === trackId && c.audioBuffer && !c.isLiveRecording
    );
    const atSec = playheadSec;
    const playheadClip = getTopClipAtPlayheadOnTrack(trackId, atSec);
    const withBpm = trackClips.find((c) => c.bpmOriginal != null);
    const bpmOriginal = playheadClip?.bpmOriginal ?? withBpm?.bpmOriginal ?? null;
    const workBpm = playheadClip
        ? getClipEffectiveWorkBpm(playheadClip)
        : (withBpm ? getClipEffectiveWorkBpm(withBpm) : null);

    return {
        label: syncPickTrackLabel(track || { label: trackId }),
        bpmOriginal,
        workBpm,
        hasPlayheadClip: !!playheadClip,
        segmentCount: trackClips.length,
        segments: trackClips.map((c) => ({
            label: c.label || 'Audio',
            range: `${fmtTime(c.startSec)}–${fmtTime(clipTimelineEndSec(c))}`,
            bpm: c.bpmOriginal != null ? `${Math.round(c.bpmOriginal)} BPM` : ''
        }))
    };
}

function getSyncPickSelectedTracks() {
    return trackDefs
        .filter((t) => syncPickTrackIds.has(t.id))
        .map((t) => ({ id: t.id, label: syncPickTrackLabel(t) }));
}

function formatSyncBpm(bpm) {
    return bpm != null && Number.isFinite(bpm) ? `${Math.round(bpm)} BPM` : 'sin BPM';
}

async function applySyncPickFromModal(refTrackId, targetTrackIds) {
    const ok = await applyGrafemaBatchSync(refTrackId, targetTrackIds, {
        mode: 'chapter',
        atSec: playheadSec
    });
    exitSyncPickMode();
    return ok;
}

function createTrackLaneRow(track, layout) {
    const { width, laneGridGrad, editClip, volumeEdit, beatgridEdit, syncPick } = layout;
    const row = document.createElement('div');
    row.className = 'track-lane-row';
    row.dataset.trackId = track.id;

    const lane = document.createElement('div');
    lane.className = `track-lane track-lane--${track.kind}`;
    if (isOwnPergaminoTrack(track)) {
        lane.classList.add('track-lane--pergamino');
        if (syncPick) {
            row.classList.add('track-lane-row--sync-pick');
            if (syncPickTrackIds.has(track.id)) row.classList.add('track-lane-row--sync-selected');
        }
    }
    lane.style.width = `${width}px`;
    lane.style.backgroundImage = laneGridGrad;
    lane.dataset.trackId = track.id;
    if (isOwnPergaminoTrack(track)) {
        lane.addEventListener('pointerdown', (e) => {
            setLastPergaminoTrackId(track.id);
            if (syncPickMode && e.button === 0) {
                if (e.target.closest('.clip-trim-handle, .clip-volume-overlay')) return;
                e.preventDefault();
                e.stopPropagation();
                toggleSyncPickTrack(track.id);
            }
        });
        if (syncPick) lane.style.cursor = 'pointer';
    }

    const trackClips = clips
        .filter((c) => c.trackId === track.id)
        .sort((a, b) => (a.stackOrder ?? 0) - (b.stackOrder ?? 0));
    if (trackClips.length) {
        trackClips.forEach((clip) => {
            lane.appendChild(createClipEl(clip));
            lane.appendChild(createClipLabelWrapper(clip));
            lane.appendChild(createClipLabelWrapper(clip));
        });
    } else if (isOwnPergaminoTrack(track)) {
        const ph = document.createElement('div');
        ph.className = 'track-lane-placeholder';
        ph.textContent = 'Coloca el playhead y añade o graba audio ←';
        lane.appendChild(ph);
    }

    row.appendChild(lane);

    if (editClip && editClip.trackId === track.id) {
        const actions = document.createElement('div');
        actions.className = 'track-volume-edit-actions';
        actions.setAttribute('role', 'group');

        if (volumeEdit) {
            row.classList.add('track-lane-row--volume-edit');
            actions.setAttribute('aria-label', 'Confirmar edición de volumen');
            const acceptBtn = document.createElement('button');
            acceptBtn.type = 'button';
            acceptBtn.className = 'btn-volume-edit-apply btn-publish';
            acceptBtn.textContent = 'Aceptar';
            acceptBtn.addEventListener('click', () => exitInlineVolumeEdit(true));
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'btn-volume-edit-cancel';
            cancelBtn.textContent = 'Cancelar';
            cancelBtn.addEventListener('click', () => exitInlineVolumeEdit(false));
            actions.append(cancelBtn, acceptBtn);
        } else if (beatgridEdit) {
            row.classList.add('track-lane-row--beatgrid-edit');
            actions.setAttribute('aria-label', 'Confirmar edición de beatgrid');
            const acceptBtn = document.createElement('button');
            acceptBtn.type = 'button';
            acceptBtn.className = 'btn-volume-edit-apply btn-publish';
            acceptBtn.textContent = 'Aceptar';
            acceptBtn.addEventListener('click', () => exitInlineBeatgridEdit(true));
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'btn-volume-edit-cancel';
            cancelBtn.textContent = 'Cancelar';
            cancelBtn.addEventListener('click', () => exitInlineBeatgridEdit(false));
            actions.append(cancelBtn, acceptBtn);
        }
        row.appendChild(actions);
    }

    return row;
}

function insertTrackDomAtIndex(track, index) {
    if (!trackLabelRows || !timelineBody) return;
    const layout = getTimelineLayoutContext();
    const labelRow = createTrackLabelRow(track);
    const laneRow = createTrackLaneRow(track, layout);
    const labelRef = trackLabelRows.children[index] || null;
    const laneRef = timelineBody.children[index] || null;
    if (labelRef) trackLabelRows.insertBefore(labelRow, labelRef);
    else trackLabelRows.appendChild(labelRow);
    if (laneRef) timelineBody.insertBefore(laneRow, laneRef);
    else timelineBody.appendChild(laneRow);
}

/** Añade una franja vacía sin recargar audio del resto del pergamino. */
export function appendGrafemaTrackToEditor(grafema, locutorId, locutores = []) {
    const track = trackDefFromGrafema(grafema, locutorId, locutores);
    if (trackDefs.some((t) => t.id === track.id)) return track.id;
    trackDefs.push(track);
    sortTrackDefsInPlace();
    const idx = trackDefs.findIndex((t) => t.id === track.id);
    insertTrackDomAtIndex(track, idx);
    updateAddPergaminoButton(true);
    const shortName = track.label.replace(/ — .*$/, '').trim() || track.label;
    setStatus(`Espectrograma «${shortName}» listo. Añade o graba audio en la nueva franja.`);
    return track.id;
}

export function removeGrafemaTrackFromEditor(trackId) {
    if (volumeEditClipId) {
        const editing = clips.find((c) => c.id === volumeEditClipId);
        if (editing?.trackId === trackId) exitInlineVolumeEdit(false);
    }
    if (beatgridEditClipId) {
        const editing = clips.find((c) => c.id === beatgridEditClipId);
        if (editing?.trackId === trackId) exitInlineBeatgridEdit(false);
    }
    syncPickTrackIds.delete(trackId);
    trackDefs = trackDefs.filter((t) => t.id !== trackId);
    clips = clips.filter((c) => c.trackId !== trackId);
    document.querySelector(`.track-label-row[data-track-id="${trackId}"]`)?.remove();
    timelineBody?.querySelector(`.track-lane-row[data-track-id="${trackId}"]`)?.remove();
    scheduleRenderTimeline();
}

export function updateGrafemaTrackLabel(locutorId, grafemaId, nombre) {
    const trackId = buildTrackId(locutorId, grafemaId, 'mic');
    const track = trackDefs.find((t) => t.id === trackId);
    if (track) track.label = nombre;
    const row = document.querySelector(`.track-label-row[data-track-id="${trackId}"]`);
    const input = row?.querySelector('.track-rename-input');
    if (input) input.value = nombre;
}

function refreshTrackLaneRhythm(trackId) {
    const lane = timelineBody?.querySelector(`.track-lane[data-track-id="${trackId}"]`);
    if (!lane) return;
    const trackClips = clips
        .filter((c) => c.trackId === trackId)
        .sort((a, b) => (a.stackOrder ?? 0) - (b.stackOrder ?? 0));
    lane.querySelector('.lane-rhythm-overlay')?.remove();
    if (trackClips.length) {
        renderLaneRhythmOverlay(lane, trackClips, {
            secToPx,
            sourceBeatToTimelineSec,
            clipTimelineEndSec
        });
    }
}

/** Actualiza clips de una pista sin destruir el DOM (evita parpadeo). */
function refreshTrackLaneInPlace(trackId) {
    const track = trackDefs.find((t) => t.id === trackId);
    const lane = timelineBody?.querySelector(`.track-lane[data-track-id="${trackId}"]`);
    if (!lane || !track) return false;

    const layout = getTimelineLayoutContext();
    lane.style.width = `${layout.width}px`;
    lane.style.backgroundImage = layout.laneGridGrad;

    const trackClips = clips
        .filter((c) => c.trackId === trackId)
        .sort((a, b) => (a.stackOrder ?? 0) - (b.stackOrder ?? 0));
    const clipIds = new Set(trackClips.map((c) => c.id));

    lane.querySelectorAll('.audio-clip').forEach((el) => {
        if (!clipIds.has(el.dataset.clipId)) el.remove();
    });
    lane.querySelector('.track-lane-placeholder')?.remove();

    if (!trackClips.length) {
        if (isOwnPergaminoTrack(track)) {
            const ph = document.createElement('div');
            ph.className = 'track-lane-placeholder';
            ph.textContent = 'Coloca el playhead y añade o graba audio ←';
            lane.appendChild(ph);
        }
        lane.querySelector('.lane-rhythm-overlay')?.remove();
        return true;
    }

    const trackTopOrder = Math.max(...trackClips.map((c) => c.stackOrder ?? 0));
    for (const clip of trackClips) {
        let el = lane.querySelector(`[data-clip-id="${clip.id}"]`);
        if (!el) {
            lane.appendChild(createClipEl(clip));
            lane.appendChild(createClipLabelWrapper(clip));
        } else {
            updateClipElInPlace(el, clip);
            el.style.zIndex = String(2 + (clip.stackOrder ?? 0));
            el.classList.toggle('audio-clip--layer-front', (clip.stackOrder ?? 0) >= trackTopOrder);
            el.classList.toggle('selected', clip.id === selectedClipId);
            el.classList.toggle('audio-clip--volume-edit', clip.id === volumeEditClipId);
            el.classList.toggle('audio-clip--beatgrid-edit', clip.id === beatgridEditClipId);
        }
    }
    refreshTrackLaneRhythm(trackId);
    return true;
}

export function refreshTrackLaneClips(trackId) {
    if (refreshTrackLaneInPlace(trackId)) return;
    scheduleRenderTimeline();
}

/** Tras arrastrar/recortar: actualiza solo la pista afectada, sin reconstruir el timeline. */
function finalizeClipDrag(clip, clipEl) {
    if (!clip) return;
    const prevDuration = totalDurationSec;
    applyTimelineDurationSec(getMinTimelineDurationSec(), { announce: false });
    if (totalDurationSec !== prevDuration) {
        scheduleRenderTimeline();
        return;
    }
    const el = clipEl?.isConnected ? clipEl : findClipEl(clip);
    if (el) updateClipElInPlace(el, clip);
    refreshTrackLaneInPlace(clip.trackId);
    renderSyncVisualOverlay();
}

function getNextStackOrder(trackId) {
    const onTrack = clips.filter((c) => c.trackId === trackId);
    if (!onTrack.length) return 0;
    return Math.max(...onTrack.map((c) => c.stackOrder ?? 0)) + 1;
}

function clipTimelineEndSec(clip) {
    return clip.startSec + clipTrimDuration(clip);
}

function sourceBeatToTimelineSec(clip, sourceBeatSec) {
    const trimStart = clip.trimStart ?? 0;
    const stretch = getClipTimelineStretch(clip);
    return clip.startSec + Math.max(0, sourceBeatSec - trimStart) * stretch;
}

/** Tiempos de beat (rejilla recta) en segundos de pergamino dentro del rango. */
function getTimelineBeatsInRange(clip, rangeStart, rangeEnd) {
    if (!clip?.bpmOriginal) return [];
    ensureClipRhythmOnsets(clip);
    const grid = buildStraightBeatgrid(clip);
    if (!grid.times.length) return [];
    return grid.times
        .map((t) => sourceBeatToTimelineSec(clip, t))
        .filter((t) => t >= rangeStart - 0.04 && t <= rangeEnd + 0.04);
}

/** Ajusta la ancla del beatgrid del objetivo para coincidir con la fase de la referencia en el solape. */
function alignTargetBeatAnchorFromRef(target, ref) {
    const overlapStart = Math.max(target.startSec, ref.startSec);
    const refStretch = getClipTimelineStretch(ref);
    const tgtStretch = getClipTimelineStretch(target);
    const refTrim = ref.trimStart ?? 0;
    const tgtTrim = target.trimStart ?? 0;
    const refRel = overlapStart - ref.startSec;
    const tgtRel = overlapStart - target.startSec;
    if (refRel < -0.02 || tgtRel < -0.02) return;

    const refSource = refTrim + refRel / refStretch;
    const tgtSource = tgtTrim + tgtRel / tgtStretch;
    const refGrid = buildStraightBeatgrid(ref);
    const tgtBeatSec = getClipBeatIntervalSec(target);
    if (!refGrid.beatSec || !tgtBeatSec) return;

    const refBeatIdx = (refSource - refGrid.anchorSec) / refGrid.beatSec;
    const tgtDownbeat = tgtSource - refBeatIdx * tgtBeatSec;
    const newAnchor = snapAnchorFromSourceSec(
        target,
        tgtDownbeat,
        target.rhythmOnsetsSec
    );
    setClipBeatAnchor(target.id, newAnchor);
}

/** Desplaza el clip en el pergamino para alinear beats con la referencia en la zona solapada. */
function alignClipPhaseToReference(target, ref) {
    const overlapStart = Math.max(target.startSec, ref.startSec);
    const overlapEnd = Math.min(clipTimelineEndSec(target), clipTimelineEndSec(ref));
    if (overlapEnd - overlapStart < 0.08) return 0;

    const refOn = getTimelineBeatsInRange(ref, overlapStart, overlapEnd);
    const tgtOn = getTimelineBeatsInRange(target, overlapStart, overlapEnd);
    if (!refOn.length || !tgtOn.length) return 0;

    const beatSecTimeline = 60 / getClipEffectiveWorkBpm(ref);
    const barSecTimeline = beatSecTimeline * 4;

    let bestDelta = refOn[0] - tgtOn[0];
    let bestScore = Infinity;
    const refSample = refOn.slice(0, 16);
    const tgtSample = tgtOn.slice(0, 16);

    for (const r of refSample) {
        for (const t of tgtSample) {
            const raw = r - t;
            const k = Math.round(raw / barSecTimeline);
            for (let kk = k - 1; kk <= k + 1; kk++) {
                const d = raw - kk * barSecTimeline;
                if (Math.abs(d) >= bestScore) continue;
                let score = Math.abs(d);
                for (let i = 1; i < Math.min(4, refSample.length); i++) {
                    const r2 = refSample[i];
                    const expect = t + d + (r2 - r);
                    let local = Infinity;
                    for (const t2 of tgtSample) {
                        local = Math.min(local, Math.abs(t2 - expect));
                    }
                    score += local * 0.35;
                }
                if (score < bestScore) {
                    bestScore = score;
                    bestDelta = d;
                }
            }
        }
    }

    if (bestScore > barSecTimeline * 0.4) return 0;
    return bestDelta;
}

function pickSyncTargetWorkBpm(target, ref, refWork) {
    const orig = normalizeGrafemaBpm(target.bpmOriginal);
    const candidates = [refWork, refWork / 2, refWork * 2]
        .filter((w) => w >= 20 && w <= 300);
    let bestWork = refWork;
    let bestScore = Infinity;
    const overlapStart = Math.max(target.startSec, ref.startSec);
    const overlapEnd = Math.min(clipTimelineEndSec(target), clipTimelineEndSec(ref));
    const refOn = getTimelineBeatsInRange(ref, overlapStart, overlapEnd);

    for (const work of candidates) {
        const stretch = orig / work;
        const tgtGrid = buildStraightBeatgrid(target);
        const tgtTrim = target.trimStart ?? 0;
        const tgtOn = tgtGrid.times.map((t) => target.startSec + Math.max(0, t - tgtTrim) * stretch)
            .filter((t) => t >= overlapStart && t <= overlapEnd);
        if (!refOn.length || !tgtOn.length) continue;
        let score = 0;
        const beatSec = 60 / work;
        for (const r of refOn.slice(0, 8)) {
            let local = Infinity;
            for (const t of tgtOn) {
                const raw = Math.abs(((r - t) % beatSec + beatSec) % beatSec);
                const wrapped = Math.min(raw, beatSec - raw);
                local = Math.min(local, wrapped);
            }
            score += local;
        }
        if (score < bestScore) {
            bestScore = score;
            bestWork = work;
        }
    }
    return Math.abs(bestWork - orig) < 0.05 ? null : bestWork;
}

function clipsOverlapOnTimeline(a, b) {
    return a.startSec < clipTimelineEndSec(b) && b.startSec < clipTimelineEndSec(a);
}

function getTopClipAtPlayheadOnTrack(trackId, sec = playheadSec) {
    return clips
        .filter((c) => {
            if (c.trackId !== trackId || c.isLiveRecording || !c.audioBuffer) return false;
            return isPlayheadOverClip(c, sec);
        })
        .sort((a, b) => (b.stackOrder ?? 0) - (a.stackOrder ?? 0))[0] ?? null;
}

function getSyncablePergaminoTracks() {
    return getMyPergaminoTracks().filter((t) =>
        clips.some((c) => c.trackId === t.id && c.audioBuffer && !c.isLiveRecording)
    );
}

/** Franjas propias del locutor (para elegir cuáles sincronizar, con o sin audio aún). */
function getSyncPickEligibleTracks() {
    return getMyPergaminoTracks();
}

function trackHasSyncableAudio(trackId) {
    return clips.some(
        (c) => c.trackId === trackId && c.audioBuffer && !c.isLiveRecording
    );
}

/** Desfase de compás (ms) en la zona donde dos clips se solapan. */
function getOverlapPhaseOffsetMs(targetClip, refClip) {
    if (!targetClip || !refClip) return null;
    const overlapStart = Math.max(targetClip.startSec, refClip.startSec);
    const overlapEnd = Math.min(
        clipTimelineEndSec(targetClip),
        clipTimelineEndSec(refClip)
    );
    if (overlapEnd - overlapStart < 0.05) return null;
    const mid = (overlapStart + overlapEnd) / 2;
    return getPlayheadPhaseOffsetMs(targetClip, refClip, mid);
}

/** Capa de referencia en la misma franja (arriba = menor índice en getOverlappingClipsOnTrack). */
function getLaneRhythmRefClip(anchorClip, role = 'below') {
    const layers = getOverlappingClipsOnTrack(anchorClip).filter(
        (c) => c.audioBuffer && !c.isLiveRecording
    );
    const idx = layers.findIndex((c) => c.id === anchorClip.id);
    if (idx < 0) return null;
    if (role === 'below') return layers[idx + 1] ?? null;
    return layers[idx - 1] ?? null;
}

/** Desfase de compás (ms) entre dos clips en el playhead; null si no hay beatgrid. */
function getPlayheadPhaseOffsetMs(targetClip, refClip, atSec = playheadSec) {
    if (!targetClip || !refClip) return null;
    const refStretch = getClipTimelineStretch(refClip);
    const tgtStretch = getClipTimelineStretch(targetClip);
    const refTrim = refClip.trimStart ?? 0;
    const tgtTrim = targetClip.trimStart ?? 0;
    const refRel = atSec - refClip.startSec;
    const tgtRel = atSec - targetClip.startSec;
    if (refRel < -0.02 || tgtRel < -0.02) return null;

    const refSource = refTrim + refRel / refStretch;
    const tgtSource = tgtTrim + tgtRel / tgtStretch;
    const refGrid = buildStraightBeatgrid(refClip);
    const tgtGrid = buildStraightBeatgrid(targetClip);
    if (!refGrid.beatSec || !tgtGrid.beatSec) return null;

    const refPhase = (refSource - refGrid.anchorSec) / refGrid.beatSec;
    const tgtPhase = (tgtSource - tgtGrid.anchorSec) / tgtGrid.beatSec;
    const beatSec = 60 / getClipEffectiveWorkBpm(refClip);
    const deltaBeats = wrapPhaseDelta(refPhase - tgtPhase, 4);
    return Math.round(deltaBeats * beatSec * 1000);
}

function getTrackSyncStatus(trackId, refTrackId, atSec = playheadSec) {
    if (trackId === refTrackId) {
        return { code: 'ref', label: 'Referencia' };
    }
    const clip = getTopClipAtPlayheadOnTrack(trackId, atSec);
    const refClip = getTopClipAtPlayheadOnTrack(refTrackId, atSec);
    if (!refClip) {
        return { code: 'no_ref', label: 'Sin ref. en playhead' };
    }
    if (!clip) {
        return { code: 'no_clip', label: 'Sin audio en playhead' };
    }
    if (clip.bpmOriginal == null) {
        return { code: 'no_bpm', label: 'BPM pendiente' };
    }
    const refWork = getClipEffectiveWorkBpm(refClip);
    const tgtWork = getClipEffectiveWorkBpm(clip);
    if (Math.abs(refWork - tgtWork) > 0.05) {
        return {
            code: 'tempo',
            label: `Tempo ${Math.round(tgtWork)}→${Math.round(refWork)} BPM`
        };
    }
    const offsetMs = getPlayheadPhaseOffsetMs(clip, refClip, atSec);
    if (offsetMs == null) {
        return { code: 'no_bpm', label: 'Beatgrid pendiente' };
    }
    if (Math.abs(offsetMs) < 40) {
        return { code: 'aligned', label: 'Alineado' };
    }
    return {
        code: 'offset',
        label: `Desfase ${offsetMs >= 0 ? '+' : ''}${offsetMs} ms`
    };
}

/**
 * Iguala tempo y, si solapan en el pergamino, fase/beatgrid con la referencia.
 * @returns {Promise<boolean>}
 */
async function applyClipRhythmSync(targetClip, refClip) {
    if (!targetClip || !refClip) return false;
    let target = targetClip;
    let ref = refClip;

    if (!ref.audioBuffer || !target.audioBuffer) return false;

    if (ref.bpmOriginal == null) {
        if (await scanClipBpm(ref.id) == null) return false;
        ref = clips.find((c) => c.id === ref.id) || ref;
    }
    if (target.bpmOriginal == null) {
        if (await scanClipBpm(target.id) == null) return false;
        target = clips.find((c) => c.id === target.id) || target;
    }

    const refWork = getClipEffectiveWorkBpm(ref);
    const targetWork = getClipEffectiveWorkBpm(target);
    const alignPhase = clipsOverlapOnTimeline(target, ref);

    if (Math.abs(refWork - targetWork) < 0.05) {
        if (alignPhase) {
            const phaseOnly = alignClipPhaseToReference(target, ref);
            if (Math.abs(phaseOnly) > 0.01) {
                target.startSec = Math.max(0, target.startSec + phaseOnly);
                target = clips.find((c) => c.id === target.id) || target;
            }
            alignTargetBeatAnchorFromRef(target, ref);
        }
        return true;
    }

    const orig = normalizeGrafemaBpm(target.bpmOriginal);
    const octaveWork = pickSyncTargetWorkBpm(target, ref, refWork);
    const workToApply = octaveWork ?? refWork;
    const nextTarget = Math.abs(workToApply - orig) < 0.05 ? null : workToApply;

    setClipBpm(target.id, orig, nextTarget);
    target = clips.find((c) => c.id === target.id) || target;
    ensureClipRhythmOnsets(target);
    ensureClipRhythmOnsets(ref);

    if (alignPhase) {
        const phaseDelta = alignClipPhaseToReference(target, ref);
        if (Math.abs(phaseDelta) > 0.01) {
            target.startSec = Math.max(0, target.startSec + phaseDelta);
            target = clips.find((c) => c.id === target.id) || target;
        }
        alignTargetBeatAnchorFromRef(target, ref);
    }
    return true;
}

function getEffectivePreviewOutSec() {
    return previewOutSec != null ? previewOutSec : totalDurationSec;
}

function normalizeGrafemaSyncOptions(options) {
    if (typeof options === 'number') {
        return { atSec: options, mode: 'playhead' };
    }
    return {
        atSec: playheadSec,
        mode: 'playhead',
        ...(options && typeof options === 'object' ? options : {})
    };
}

/** @returns {{ start: number, end: number } | null} */
function getSyncTimelineRange(mode) {
    if (mode === 'range') {
        const end = getEffectivePreviewOutSec();
        if (end - previewInSec < 0.1) return null;
        return { start: previewInSec, end };
    }
    if (mode === 'chapter') {
        return { start: 0, end: totalDurationSec };
    }
    return null;
}

function clipIntersectsTimelineRange(clip, rangeStart, rangeEnd) {
    return clip.startSec < rangeEnd && clipTimelineEndSec(clip) > rangeStart;
}

function newSyncGroupId(refTrackId) {
    return `sg_${refTrackId}_${Date.now()}`;
}

function stampClipSyncGroup(clip, refTrackId, syncGroupId) {
    clip.syncRefTrackId = refTrackId;
    clip.syncGroupId = syncGroupId;
}

/** Tono estable por grupo de sincronización (0–359). */
function syncGroupHue(syncGroupId) {
    if (!syncGroupId) return 200;
    let h = 0;
    for (let i = 0; i < syncGroupId.length; i++) {
        h = (h * 31 + syncGroupId.charCodeAt(i)) >>> 0;
    }
    return h % 360;
}

function syncGroupAccentColor(syncGroupId, alpha = 0.88) {
    return `hsla(${syncGroupHue(syncGroupId)}, 72%, 58%, ${alpha})`;
}

let highlightedSyncGroupId = null;

function setHighlightedSyncGroup(groupId) {
    if (highlightedSyncGroupId === groupId) return;
    highlightedSyncGroupId = groupId;
    document.querySelectorAll('.audio-clip[data-sync-group]').forEach((el) => {
        el.classList.toggle(
            'audio-clip--sync-group-active',
            !!groupId && el.dataset.syncGroup === groupId
        );
    });
}

function ensureTimelineSyncOverlay() {
    if (!timelineBody) return null;
    let el = document.getElementById('timeline-sync-overlay');
    if (!el) {
        el = document.createElement('div');
        el.id = 'timeline-sync-overlay';
        el.className = 'timeline-sync-overlay';
        el.setAttribute('aria-hidden', 'true');
        timelineBody.appendChild(el);
    }
    return el;
}

function renderSyncVisualOverlay() {
    const layer = ensureTimelineSyncOverlay();
    if (!layer) return;
    layer.innerHTML = '';

    if (!syncPickMode || syncPickTrackIds.size === 0) {
        layer.hidden = true;
        return;
    }

    const refTrackId = [...syncPickTrackIds][0];
    const state = {
        refTrackId,
        targetTrackIds: [...syncPickTrackIds].filter((id) => id !== refTrackId),
        atSec: playheadSec,
        mode: 'playhead'
    };

    if (!state.refTrackId) {
        layer.hidden = true;
        return;
    }

    const range = getSyncTimelineRange(state.mode);
    const refClip = pickFallbackRefClip(state.refTrackId, state.atSec, range);
    if (!refClip?.bpmOriginal) {
        layer.hidden = true;
        return;
    }

    const grid = buildStraightBeatgrid(refClip);
    if (!grid.beatSec || !grid.times.length) {
        layer.hidden = true;
        return;
    }

    const stretch = getClipTimelineStretch(refClip);
    const trimStart = refClip.trimStart ?? 0;
    let spanStart;
    let spanEnd;
    if (state.mode === 'range' && range) {
        spanStart = range.start;
        spanEnd = range.end;
    } else if (state.mode === 'chapter') {
        spanStart = 0;
        spanEnd = totalDurationSec;
    } else {
        const barSec = (60 / getClipEffectiveWorkBpm(refClip)) * 4;
        const windowSec = barSec * 8;
        spanStart = Math.max(refClip.startSec, state.atSec - windowSec * 0.5);
        spanEnd = Math.min(clipTimelineEndSec(refClip), state.atSec + windowSec * 0.5);
    }

    for (const beatSrc of grid.times) {
        const timelineSec = refClip.startSec + (beatSrc - trimStart) * stretch;
        if (timelineSec < spanStart - 0.02 || timelineSec > spanEnd + 0.02) continue;
        const beatIndex = Math.round((beatSrc - grid.anchorSec) / grid.beatSec);
        const line = document.createElement('div');
        line.className = 'timeline-sync-beat-line';
        if (beatIndex % 4 === 0) line.classList.add('timeline-sync-beat-line--bar');
        line.style.left = `${secToPx(timelineSec)}px`;
        layer.appendChild(line);
    }

    layer.hidden = layer.childElementCount === 0;
}

function findBestRefClipForTarget(targetClip, refTrackId, fallbackRefClip, range = null) {
    let refClips = clips.filter(
        (c) => c.trackId === refTrackId && c.audioBuffer && !c.isLiveRecording
    );
    if (range) {
        refClips = refClips.filter((c) =>
            clipIntersectsTimelineRange(c, range.start, range.end)
        );
    }
    let best = null;
    let bestOverlap = 0;
    for (const ref of refClips) {
        const overlapStart = Math.max(targetClip.startSec, ref.startSec);
        const overlapEnd = Math.min(clipTimelineEndSec(targetClip), clipTimelineEndSec(ref));
        const overlap = overlapEnd - overlapStart;
        if (overlap > bestOverlap) {
            bestOverlap = overlap;
            best = ref;
        }
    }
    if (bestOverlap >= 0.05) return best;
    if (range) return null;
    return fallbackRefClip;
}

function pickFallbackRefClip(refTrackId, atSec, range) {
    if (range) {
        const inRange = clips.filter(
            (c) =>
                c.trackId === refTrackId &&
                c.audioBuffer &&
                !c.isLiveRecording &&
                clipIntersectsTimelineRange(c, range.start, range.end)
        );
        if (!inRange.length) return null;
        const mid = (range.start + range.end) * 0.5;
        return getTopClipAtPlayheadOnTrack(refTrackId, mid) || inRange[0];
    }
    const atPlayhead = getTopClipAtPlayheadOnTrack(refTrackId, atSec);
    if (atPlayhead) return atPlayhead;
    const onTrack = clips.filter(
        (c) => c.trackId === refTrackId && c.audioBuffer && !c.isLiveRecording
    );
    if (!onTrack.length) return null;
    return onTrack.reduce((best, c) =>
        clipTimelineDurationSec(c) > clipTimelineDurationSec(best)
            ? c
            : best
    );
}

async function syncAllClipsOnTrackToReference(
    targetTrackId,
    refTrackId,
    fallbackRefClip,
    { range = null, syncGroupId = null } = {}
) {
    const list = clips.filter(
        (c) =>
            c.trackId === targetTrackId &&
            c.audioBuffer &&
            !c.isLiveRecording &&
            (!range || clipIntersectsTimelineRange(c, range.start, range.end))
    );
    let ok = 0;
    for (const clip of list) {
        const refClip = findBestRefClipForTarget(clip, refTrackId, fallbackRefClip, range);
        if (!refClip) continue;
        if (await applyClipRhythmSync(clip, refClip)) {
            if (syncGroupId) stampClipSyncGroup(clip, refTrackId, syncGroupId);
            ok += 1;
        }
    }
    return ok;
}

/** @type {{ previewInSec: number, previewOutSec: number | null, loopPlayback: boolean, playheadSec: number } | null} */
let grafemaSyncPreviewRestore = null;

function computeSyncPreviewLoopForMode(refTrackId, targetTrackIds, atSec, mode, bars = 4) {
    if (mode === 'range') {
        const end = getEffectivePreviewOutSec();
        if (end - previewInSec < 0.12) return null;
        const mid = (previewInSec + end) * 0.5;
        const refClip =
            getTopClipAtPlayheadOnTrack(refTrackId, mid) ||
            clips.find(
                (c) =>
                    c.trackId === refTrackId &&
                    c.audioBuffer &&
                    !c.isLiveRecording &&
                    clipIntersectsTimelineRange(c, previewInSec, end)
            );
        if (!refClip?.bpmOriginal) return null;
        const workBpm = getClipEffectiveWorkBpm(refClip);
        const barSec = (60 / workBpm) * 4;
        const spanBars = Math.max(1, Math.round((end - previewInSec) / barSec));
        return {
            start: previewInSec,
            end,
            bars: spanBars,
            barSec,
            workBpm,
            hasOverlap: true,
            isRange: true
        };
    }
    return computeSyncPreviewLoopRange(refTrackId, targetTrackIds, atSec, bars);
}

function computeSyncPreviewLoopRange(refTrackId, targetTrackIds, atSec, bars = 4) {
    const refClip = getTopClipAtPlayheadOnTrack(refTrackId, atSec);
    if (!refClip?.bpmOriginal) return null;

    const workBpm = getClipEffectiveWorkBpm(refClip);
    const barSec = (60 / workBpm) * 4;
    const loopDur = barSec * bars;

    let overlapStart = refClip.startSec;
    let overlapEnd = clipTimelineEndSec(refClip);
    let hasTargetClip = false;

    for (const trackId of targetTrackIds) {
        const tc = getTopClipAtPlayheadOnTrack(trackId, atSec);
        if (!tc) continue;
        hasTargetClip = true;
        overlapStart = Math.max(overlapStart, tc.startSec);
        overlapEnd = Math.min(overlapEnd, clipTimelineEndSec(tc));
    }

    const hasOverlap = hasTargetClip && overlapEnd - overlapStart >= 0.08;
    if (!hasOverlap) {
        overlapStart = Math.max(refClip.startSec, atSec - loopDur * 0.5);
        overlapEnd = Math.min(clipTimelineEndSec(refClip), overlapStart + loopDur);
    }

    let start = Math.max(overlapStart, atSec - loopDur * 0.5);
    let end = start + loopDur;
    if (end > overlapEnd) {
        end = overlapEnd;
        start = Math.max(overlapStart, end - loopDur);
    }
    if (end - start < 0.12) return null;

    return {
        start,
        end,
        bars,
        barSec,
        workBpm,
        hasOverlap
    };
}

export function getGrafemaSyncPreviewSummary(refTrackId, targetTrackIds, options = {}) {
    const { atSec, mode } = normalizeGrafemaSyncOptions(options);
    const range = getSyncTimelineRange(mode);
    const evalSec = range ? (range.start + range.end) * 0.5 : atSec;
    const refClip = pickFallbackRefClip(refTrackId, atSec, range)
        || getTopClipAtPlayheadOnTrack(refTrackId, evalSec);
    const loop = computeSyncPreviewLoopForMode(refTrackId, targetTrackIds, atSec, mode);
    const targets = targetTrackIds
        .filter((id) => id !== refTrackId)
        .map((trackId) => {
            const track = trackDefs.find((t) => t.id === trackId);
            const clip = getTopClipAtPlayheadOnTrack(trackId, evalSec);
            const status = getTrackSyncStatus(trackId, refTrackId, evalSec);
            const offsetMs = clip && refClip
                ? getPlayheadPhaseOffsetMs(clip, refClip, evalSec)
                : null;
            const refForPair = clip && refClip
                ? findBestRefClipForTarget(clip, refTrackId, refClip)
                : refClip;
            const pairOverlap = clip && refForPair
                ? clipsOverlapOnTimeline(clip, refForPair)
                : false;
            return {
                trackId,
                label: pergaminoTrackShortName(track || { label: trackId }),
                status,
                offsetMs,
                pairOverlap,
                hasClip: !!clip
            };
        });

    return {
        refClip: !!refClip,
        refBpm: refClip?.bpmOriginal != null
            ? getClipEffectiveWorkBpm(refClip)
            : null,
        loop,
        targets,
        mode,
        range
    };
}

export function isGrafemaSyncPreviewActive() {
    return grafemaSyncPreviewRestore != null;
}

export function startGrafemaSyncPreview(refTrackId, targetTrackIds, options = {}) {
    if (grafemaSyncPreviewRestore) stopGrafemaSyncPreview();

    const { atSec, mode } = normalizeGrafemaSyncOptions(options);
    const range = getSyncTimelineRange(mode);
    const refClip = pickFallbackRefClip(refTrackId, atSec, range);
    if (!refClip) {
        if (mode === 'range') {
            return {
                ok: false,
                message: 'No hay audio de referencia en el rango In/Out. Ajusta los marcadores o la franja de referencia.'
            };
        }
        if (mode === 'chapter') {
            return { ok: false, message: 'La franja de referencia no tiene segmentos con audio.' };
        }
        return { ok: false, message: 'Coloca el playhead sobre audio en la franja de referencia.' };
    }

    const loop = computeSyncPreviewLoopForMode(refTrackId, targetTrackIds, atSec, mode);
    if (!loop) {
        if (mode === 'range') {
            return { ok: false, message: 'Define un rango In/Out válido (mín. ~0,1 s) con BPM en la referencia.' };
        }
        return { ok: false, message: 'No hay tramo suficiente para preescuchar (BPM o solape).' };
    }

    grafemaSyncPreviewRestore = {
        previewInSec,
        previewOutSec,
        loopPlayback,
        playheadSec
    };

    previewInSec = loop.start;
    previewOutSec = loop.end;
    loopPlayback = true;
    playheadSec = loop.start;
    updatePlayhead({ snapScroll: true });
    updatePreviewRangeVisual();

    if (isPlaying) stopPlayback();
    loopBtn?.classList.add('active');
    loopBtn?.setAttribute('aria-pressed', 'true');
    void startPlayback();

    const refTrack = trackDefs.find((t) => t.id === refTrackId);
    const loopLabel = loop.isRange
        ? `rango In/Out (${fmtTime(loop.start)}–${fmtTime(loop.end)})`
        : `${loop.bars} compases (${fmtTime(loop.start)}–${fmtTime(loop.end)})`;
    setStatus(
        `Preescucha: ${loopLabel} · ref. «${pergaminoTrackShortName(refTrack || { label: refTrackId })}».`
    );
    return {
        ok: true,
        start: loop.start,
        end: loop.end,
        bars: loop.bars,
        workBpm: loop.workBpm
    };
}

export function stopGrafemaSyncPreview() {
    if (!grafemaSyncPreviewRestore) return;
    const saved = grafemaSyncPreviewRestore;
    grafemaSyncPreviewRestore = null;

    if (isPlaying) stopPlayback();

    previewInSec = saved.previewInSec;
    previewOutSec = saved.previewOutSec;
    loopPlayback = saved.loopPlayback;
    playheadSec = saved.playheadSec;
    updatePlayhead();
    updatePreviewRangeVisual();
    loopBtn?.classList.toggle('active', loopPlayback);
    loopBtn?.setAttribute('aria-pressed', String(loopPlayback));
}

/** Sincroniza espectrogramas según modo: playhead, rango In/Out o capítulo completo. */
export async function applyGrafemaBatchSync(refTrackId, targetTrackIds, options = {}) {
    if (editorReadOnly) return false;
    const { atSec, mode } = normalizeGrafemaSyncOptions(options);
    const range = getSyncTimelineRange(mode);
    const fallbackRefClip = pickFallbackRefClip(refTrackId, atSec, range);

    if (!fallbackRefClip) {
        if (mode === 'range') {
            setStatus('No hay audio de referencia en el rango In/Out.');
        } else if (mode === 'chapter') {
            setStatus('La franja de referencia no tiene segmentos con audio.');
        } else {
            setStatus('Coloca el playhead sobre audio en el espectrograma de referencia.');
        }
        return false;
    }

    const refTrack = trackDefs.find((t) => t.id === refTrackId);
    const modeLabel =
        mode === 'range'
            ? `rango ${fmtTime(previewInSec)}–${fmtTime(getEffectivePreviewOutSec())}`
            : mode === 'chapter'
              ? 'capítulo completo'
              : fmtTime(atSec);
    setStatus(`Sincronizando (${modeLabel}) al tempo de «${pergaminoTrackShortName(refTrack || { label: refTrackId })}»…`);

    recordEditBeforeChange('Sincronizar espectrogramas');
    let total = 0;
    const affected = new Set([refTrackId]);
    const syncGroupId = newSyncGroupId(refTrackId);

    for (const trackId of targetTrackIds) {
        if (trackId === refTrackId) continue;
        total += await syncAllClipsOnTrackToReference(trackId, refTrackId, fallbackRefClip, {
            range,
            syncGroupId
        });
        affected.add(trackId);
    }

    affected.forEach((tid) => refreshTrackLaneClips(tid));
    scheduleRenderTimeline();
    commitEdit({ label: 'Sincronizar espectrogramas' });

    setStatus(
        total > 0
            ? `${total} segmento(s) ajustados (${modeLabel}) al tempo de «${pergaminoTrackShortName(refTrack || { label: refTrackId })}».`
            : mode === 'range'
              ? 'No había segmentos en el rango In/Out que sincronizar.'
              : 'No había segmentos que sincronizar en las franjas marcadas.'
    );
    stopGrafemaSyncPreview();
    if (isPlaying && audioCtx) {
        stopAllClipPlayback();
        lastPlayheadSyncSec = null;
        syncPlaybackToPlayhead();
    }
    return total > 0;
}

/** Iguala tempo de trabajo y alinea pulsos con la pista de referencia (dos segmentos). */
export async function syncClipRhythmToReference(targetClip, refClip) {
    if (editorReadOnly || !targetClip || !refClip) return false;

    if (!refClip.audioBuffer || !targetClip.audioBuffer) {
        setStatus('Faltan datos de audio para sincronizar ritmo.');
        return false;
    }

    setStatus('Detectando tempo si hace falta…');
    recordEditBeforeChange('Sincronizar ritmo');
    const ok = await applyClipRhythmSync(targetClip, refClip);
    if (!ok) {
        setStatus('No se pudo sincronizar (falta BPM o audio).');
        return false;
    }

    const target = clips.find((c) => c.id === targetClip.id) || targetClip;
    const ref = clips.find((c) => c.id === refClip.id) || refClip;
    const laneGroup = `lane_${ref.trackId}`;
    stampClipSyncGroup(target, ref.trackId, laneGroup);
    if (target.trackId === ref.trackId) {
        stampClipSyncGroup(ref, ref.trackId, laneGroup);
        refreshTrackLaneClips(target.trackId);
    } else {
        refreshTrackLaneClips(target.trackId);
        refreshTrackLaneClips(ref.trackId);
    }
    scheduleRenderTimeline();
    commitEdit();

    const work = getClipEffectiveWorkBpm(target);
    setStatus(
        `Compás alineado en la franja: «${target.label || 'Fragmento'}» → ${work} BPM (ref. «${ref.label || 'Fragmento'}»).`
    );
    if (isPlaying && audioCtx) {
        stopAllClipPlayback();
        lastPlayheadSyncSec = null;
        syncPlaybackToPlayhead();
    }
    return true;
}

/** Alinea tempo y fase de un clip con otra capa en la misma franja. */
async function alignClipRhythmInLane(targetClip, refClip) {
    if (!targetClip || !refClip || targetClip.trackId !== refClip.trackId) return false;
    recordEditBeforeChange('Alinear ritmo en franja');
    const ok = await applyClipRhythmSync(targetClip, refClip);
    if (!ok) {
        setStatus('No se pudo alinear (escanea BPM en ambas capas).');
        return false;
    }
    refreshTrackLaneClips(targetClip.trackId);
    scheduleRenderTimeline();
    commitEdit();
    return true;
}

/** Capas con BPM audibles bajo el playhead (referencia = la de arriba). */
function getRhythmSyncGroupAt(trackId, sec = playheadSec) {
    return clips
        .filter((c) => {
            if (c.trackId !== trackId || !c.bpmOriginal || c.isLiveRecording) return false;
            if (!clipIsAudible(c) || !isPlayheadOverClip(c, sec)) return false;
            return true;
        })
        .sort((a, b) => (b.stackOrder ?? 0) - (a.stackOrder ?? 0));
}

function getStackedClipsAtPlayhead(trackId, sec = playheadSec) {
    return clips
        .filter((c) => {
            if (c.trackId !== trackId || c.isLiveRecording) return false;
            const end = clipTimelineEndSec(c);
            return sec >= c.startSec && sec < end;
        })
        .sort((a, b) => (b.stackOrder ?? 0) - (a.stackOrder ?? 0));
}

/** Par anterior/posterior (por tiempo) entre clips solapados en la misma franja. */
function getOverlapSyncPair(anchorClip) {
    const overlapping = getOverlappingClipsOnTrack(anchorClip)
        .filter((c) => !c.isLiveRecording && c.audioBuffer && clipBelongsToMyPergamino(c));
    if (overlapping.length < 2) return null;
    const byStart = [...overlapping].sort((a, b) => a.startSec - b.startSec);
    const left = byStart[0];
    const right = byStart[byStart.length - 1];
    if (left.id === right.id) return null;
    return {
        left,
        right,
        anterior: left,
        posterior: right,
        sorted: overlapping,
        anchorClip,
        anchorIsLeft: anchorClip.id === left.id,
        anchorIsRight: anchorClip.id === right.id
    };
}

/** Todas las capas que comparten tiempo con el clip (p. ej. cortas detrás de una pista larga). */
function getOverlappingClipsOnTrack(anchorClip) {
    const aStart = anchorClip.startSec;
    const aEnd = clipTimelineEndSec(anchorClip);
    return clips
        .filter((c) => {
            if (c.trackId !== anchorClip.trackId || c.isLiveRecording) return false;
            const bStart = c.startSec;
            const bEnd = clipTimelineEndSec(c);
            return bStart < aEnd && bEnd > aStart;
        })
        .sort((a, b) => (b.stackOrder ?? 0) - (a.stackOrder ?? 0));
}

function secFromTimelineClientX(clientX) {
    const rect = timelineInner?.getBoundingClientRect();
    if (!rect) return playheadSec;
    return Math.max(0, Math.min(totalDurationSec, pxToSec(clientX - rect.left)));
}

function layerLabelForClip(clip, indexFromTop) {
    const start = fmtTime(clip.startSec);
    const end = fmtTime(clipTimelineEndSec(clip));
    const tag = indexFromTop === 0 ? 'Encima' : `Capa ${indexFromTop + 1}`;
    return `${tag} · ${start}–${end}`;
}

function findClipEl(clip) {
    const lane = timelineBody?.querySelector(`.track-lane[data-track-id="${clip.trackId}"]`);
    return lane?.querySelector(`.audio-clip[data-clip-id="${clip.id}"]`) ?? null;
}

function isClipTopLayer(clip) {
    const trackTopOrder = Math.max(
        0,
        ...clips.filter((c) => c.trackId === clip.trackId).map((c) => c.stackOrder ?? 0)
    );
    return (clip.stackOrder ?? 0) >= trackTopOrder;
}

export function bringClipToFront(clipId) {
    const clip = clips.find((c) => c.id === clipId);
    if (!clip || editorReadOnly) return;
    recordEditBeforeChange();
    clip.stackOrder = getNextStackOrder(clip.trackId);
    selectedClipId = clipId;
    refreshTrackLaneClips(clip.trackId);
    scheduleRenderTimeline();
    commitEdit();
    setStatus('Capa al frente del espectrograma.');
}

function pushClipFromTrozo({
    trackId,
    label,
    kind,
    grafemaId,
    audioBuf,
    trozo,
    stackOrder
}) {
    const trimStart = trozo.trimStart ?? (trozo.fuente_inicio_ms || 0) / 1000;
    let trimEnd = trozo.trimEnd ?? (trozo.fuente_fin_ms != null ? trozo.fuente_fin_ms / 1000 : null);
    if (trimEnd == null && audioBuf) trimEnd = audioBuf.duration;
    if (audioBuf && (trimEnd == null || trimEnd <= trimStart + 0.05)) {
        trimEnd = audioBuf.duration;
    }
    const trimDur = Math.max(0, (trimEnd ?? 0) - trimStart);
    const startSec = trozo.startSec ?? (trozo.pergamino_inicio_ms || 0) / 1000;
    const id = trozo.id || `clip_${trackId}_${startSec}_${Date.now()}`;

    const existing = clips.find((c) => c.id === id);
    const legacyBpm = trozo.bpm_original != null
        ? normalizeGrafemaBpm(trozo.bpm_original)
        : null;
    const legacyTarget = trozo.bpm_target != null
        ? normalizeGrafemaBpm(trozo.bpm_target)
        : null;
    const payload = {
        id,
        trackId,
        grafemaId: grafemaId || parseTrackGrafema(trackId).grafemaId,
        label: label || trackId,
        kind,
        audioBuffer: audioBuf,
        durationSec: audioBuf ? audioBuf.duration : trimDur,
        startSec: Math.max(0, startSec),
        trimStart,
        trimEnd: trimEnd ?? trimDur,
        stackOrder: stackOrder ?? existing?.stackOrder ?? getNextStackOrder(trackId),
        audioUrl: trozo.audio_url || existing?.audioUrl || null,
        storagePath: trozo.storage_path || existing?.storagePath || null,
        volumePoints: trozo.volumePoints?.length
            ? trozo.volumePoints
            : [{ t: 0, gain: 1 }, { t: 1, gain: 1 }],
        bpmOriginal: existing?.bpmOriginal ?? legacyBpm,
        bpmTarget: existing?.bpmTarget ?? legacyTarget,
        beatAnchorSec:
            trozo.beat_anchor_ms != null
                ? trozo.beat_anchor_ms / 1000
                : (existing?.beatAnchorSec ?? null),
        beatGridLocked: !!(trozo.beat_grid_locked ?? existing?.beatGridLocked),
        proBeatGrid:
            deserializeProBeatGrid(trozo.beat_grid)
            ?? existing?.proBeatGrid
            ?? null,
        syncRefTrackId:
            trozo.sync_ref_track_id ?? existing?.syncRefTrackId ?? null,
        syncGroupId: trozo.sync_group_id ?? existing?.syncGroupId ?? null,
        rhythmOnsetsSec: existing?.rhythmOnsetsSec ?? [],
        _rhythmOnsetsKey: existing?._rhythmOnsetsKey ?? null
    };

    if (existing) {
        Object.assign(existing, payload);
    } else {
        clips.push(payload);
    }
    if (audioBuf) {
        const clipRef = existing || clips.find((c) => c.id === id);
        const timelineDur = clipTimelineDurationSec(clipRef || payload);
        totalDurationSec = Math.max(totalDurationSec, startSec + timelineDur + 10);
        queueClipBpmAutoScan(id);
    }
}

/** Detecta BPM en segundo plano para mostrar marcadores de pulso en el clip. */
function queueClipBpmAutoScan(clipId) {
    const run = async () => {
        const clip = clips.find((c) => c.id === clipId);
        if (!clip?.audioBuffer || clip.bpmOriginal != null || !clipBelongsToMyPergamino(clip)) return;
        const bpm = await scanClipBpm(clipId);
        if (bpm != null) refreshClipDisplay(clipId);
    };
    if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => { void run(); }, { timeout: 4000 });
    } else {
        setTimeout(() => { void run(); }, 800);
    }
}

/** Añade o actualiza un trozo en la pista sin borrar otras capas. */
export async function upsertClipFromTrozo({
    grafema,
    trackId,
    label,
    kind,
    trozo,
    audioBuffer = null,
    refresh = true
}) {
    const url = trozo.audio_url || grafema?.audio_url || null;
    const path = trozo.storage_path || grafema?.storage_path || null;
    let audioBuf = audioBuffer;
    if (!audioBuf && (url || path)) {
        audioBuf = await fetchAudioBuffer(url, label, path);
    }
    pushClipFromTrozo({
        trackId,
        label,
        kind,
        grafemaId: grafema?.id,
        audioBuf,
        trozo
    });
    if (refresh) {
        refreshTrackLaneClips(trackId);
        renderTrackLabels();
        scheduleRenderTimeline();
        updatePlayhead();
    }
}

/** Sincroniza todos los trozos del grafema con la pista (sin eliminar capas ajenas al modelo). */
export async function mergeTrackClipsFromGrafema(grafema, trackId, label, kind) {
    const trozos = Array.isArray(grafema?.trozos) && grafema.trozos.length
        ? [...grafema.trozos].sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0))
        : [];
    const trozoIds = new Set(trozos.map((t) => t.id));
    clips = clips.filter(
        (c) => c.trackId !== trackId || trozoIds.has(c.id) || c.isLiveRecording
    );
    const legacyOrig = grafema?.bpm_original != null
        ? normalizeGrafemaBpm(grafema.bpm_original)
        : null;
    for (const tz of trozos) {
        const trozoWithBpm = legacyOrig != null && tz.bpm_original == null
            ? { ...tz, bpm_original: legacyOrig, bpm_target: grafema.bpm_target ?? null }
            : tz;
        await upsertClipFromTrozo({
            grafema,
            trackId,
            label,
            kind,
            trozo: trozoWithBpm,
            refresh: false
        });
    }
    refreshTrackLaneClips(trackId);
    renderTrackLabels();
    scheduleRenderTimeline();
    updatePlayhead();
}

/** Recarga pista completa desde el modelo (p. ej. capítulo recién abierto). */
export async function replaceTrackAudioFromGrafema(grafema, trackId, label, kind) {
    clips = clips.filter((c) => c.trackId !== trackId);
    await loadGrafemaClips(grafema, trackId, label, kind);
    refreshTrackLaneClips(trackId);
    renderTrackLabels();
    scheduleRenderTimeline();
    updatePlayhead();
}

function renderTrackLabels() {
    if (!trackLabelRows) return;
    trackLabelRows.innerHTML = '';
    trackDefs.forEach((track) => {
        trackLabelRows.appendChild(createTrackLabelRow(track));
    });
}

export function setPergaminoStripHandlers(handlers) {
    pergaminoStripHandlers = handlers;
}

export function updateAddPergaminoButton(enabled) {
    const btn = document.getElementById('btn-add-pergamino-franja');
    if (btn) btn.disabled = !enabled;
}

export function setUndoRedoUiCallback(fn) {
    undoRedoUiCallback = fn;
}

function updateUndoRedoUi() {
    undoRedoUiCallback?.(canUndo(), canRedo());
}

/**
 * Notifica guardado en tiempo real (debounce en editorProgram).
 * @param {{ label?: string, skipJournal?: boolean }} [meta]
 */
export function commitEdit(meta = {}) {
    if (editorReadOnly) return;
    if (!meta.skipJournal) {
        commitEditorHistory(clips, viewportBpm, totalDurationSec, {
            label: meta.label || pendingEditLabel
        });
    }
    pendingEditLabel = 'Edición';
    updateUndoRedoUi();
    document.dispatchEvent(new CustomEvent('editor-edit-committed'));
}

/** Marca el tipo de edición antes de modificar (para el historial local). */
export function recordEditBeforeChange(label = 'Edición') {
    if (editorReadOnly) return;
    pendingEditLabel = label;
}

function applyRestoredEditorState(result) {
    if (!result?.ok) return false;
    clips = result.clips;
    viewportBpm = normalizeGrafemaBpm(result.viewportBpm);
    applyTimelineDurationSec(result.totalDurationSec, { announce: false });
    return true;
}

export function restoreToHistoryIndex(index) {
    if (editorReadOnly) return;
    const result = restoreHistoryToIndex(index, clips, viewportBpm, totalDurationSec);
    if (!applyRestoredEditorState(result)) return;
    if (volumeEditClipId) volumeEditClipId = null;
    if (beatgridEditClipId) beatgridEditClipId = null;
    selectedClipId = null;
    stopAllClipPlayback();
    lastPlayheadSyncSec = null;
    scheduleRenderTimeline();
    updateUndoRedoUi();
    commitEdit({ skipJournal: true, label: `Restablecido: ${result.label || 'punto anterior'}` });
    setStatus(`Restablecido hasta: ${result.label || 'punto seleccionado'}. Los cambios posteriores se eliminaron del historial local.`);
}

export function seedChapterEditorHistory() {
    if (getHistoryLength() > 0) {
        updateUndoRedoUi();
        return;
    }
    seedEditorHistoryBaseline(clips, viewportBpm, totalDurationSec);
    updateUndoRedoUi();
}

export function notifyRemoteChapterHistory(meta = {}) {
    pushRemoteEditorHistory(clips, viewportBpm, totalDurationSec, meta);
    updateUndoRedoUi();
}

export function performUndo() {
    if (editorReadOnly || !canUndo()) return;
    if (volumeEditClipId) volumeEditClipId = null;
    if (beatgridEditClipId) beatgridEditClipId = null;
    stopAllClipPlayback();
    lastPlayheadSyncSec = null;
    const prevSelected = selectedClipId;
    const result = undoEdit(clips, viewportBpm, totalDurationSec);
    if (!applyRestoredEditorState(result)) return;
    if (!clips.some((c) => c.id === prevSelected)) selectedClipId = null;
    scheduleRenderTimeline();
    updateUndoRedoUi();
    if (isPlaying && audioCtx) syncPlaybackToPlayhead();
    commitEdit({ skipJournal: true });
    setStatus('Edición deshecha.');
}

export function performRedo() {
    if (editorReadOnly || !canRedo()) return;
    if (volumeEditClipId) volumeEditClipId = null;
    if (beatgridEditClipId) beatgridEditClipId = null;
    stopAllClipPlayback();
    lastPlayheadSyncSec = null;
    const prevSelected = selectedClipId;
    const result = redoEdit(clips, viewportBpm, totalDurationSec);
    if (!applyRestoredEditorState(result)) return;
    if (!clips.some((c) => c.id === prevSelected)) selectedClipId = null;
    scheduleRenderTimeline();
    updateUndoRedoUi();
    if (isPlaying && audioCtx) syncPlaybackToPlayhead();
    commitEdit({ skipJournal: true });
    setStatus('Edición rehecha.');
}

function applyGrafemaBranchToTimeline(locutorId, branch) {
    if (!branch?.grafemas?.length) return;
    for (const gf of branch.grafemas) {
        const trackId = buildTrackId(locutorId, gf.id, gf.kind || 'mic');
        const trozos = [...(gf.trozos || [])].sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0));
        if (!trozos.length) continue;

        const trozoIds = new Set(trozos.map((t) => t.id));
        clips = clips.filter((c) => c.trackId !== trackId || trozoIds.has(c.id));

        const sampleClip = clips.find((c) => c.trackId === trackId);
        const sharedBuffer = sampleClip?.audioBuffer || null;

        trozos.forEach((tz) => {
            const clip = clips.find((c) => c.id === tz.id && c.trackId === trackId);
            const trimStart = tz.trimStart ?? (tz.fuente_inicio_ms || 0) / 1000;
            const trimEnd = tz.trimEnd ?? (tz.fuente_fin_ms != null ? tz.fuente_fin_ms / 1000 : null);
            const startSec = tz.startSec ?? (tz.pergamino_inicio_ms || 0) / 1000;

            if (clip) {
                clip.startSec = startSec;
                clip.trimStart = trimStart;
                clip.trimEnd = trimEnd ?? clip.trimEnd;
                if (tz.volumePoints?.length) clip.volumePoints = tz.volumePoints;
                if (tz.bpm_original != null) {
                    clip.bpmOriginal = normalizeGrafemaBpm(tz.bpm_original);
                    clip.bpmTarget = tz.bpm_target != null
                        ? normalizeGrafemaBpm(tz.bpm_target)
                        : null;
                }
                if (tz.beat_anchor_ms != null) {
                    clip.beatAnchorSec = tz.beat_anchor_ms / 1000;
                }
                if (tz.beat_grid_locked != null) {
                    clip.beatGridLocked = !!tz.beat_grid_locked;
                }
                if (tz.beat_grid?.beats?.length) {
                    clip.proBeatGrid = deserializeProBeatGrid(tz.beat_grid);
                }
            } else if (sharedBuffer) {
                pushClipFromTrozo({
                    trackId,
                    label: gf.nombre || trackId,
                    kind: gf.kind || 'mic',
                    grafemaId: gf.id,
                    audioBuf: sharedBuffer,
                    trozo: { ...tz, id: tz.id || `clip_${trackId}_${startSec}` }
                });
            }
        });

        if (!clips.some((c) => c.trackId === trackId) && gf.audio_url && !sharedBuffer) {
            void loadGrafemaClips(gf, trackId, gf.nombre || trackId, gf.kind || 'mic').then(() => {
                scheduleRenderTimeline();
            });
        }
    }
}

/**
 * Aplica grafemas remotos (otros locutores y, si aplica, tu pista guardada por otro editor).
 * La reproducción (play) nunca se sincroniza entre sesiones.
 */
export function applyRemoteGrafemas(grafemasLocutor, myLocutorId, { includeMyBranch = false } = {}) {
    if (!grafemasLocutor || !myLocutorId) return;

    for (const [locutorId, branch] of Object.entries(grafemasLocutor)) {
        if (locutorId === myLocutorId && !includeMyBranch) continue;
        applyGrafemaBranchToTimeline(locutorId, branch);
    }
    scheduleRenderTimeline();
}

export function getTrackDefs() {
    return trackDefs;
}

export function getEditorClips() {
    return clips;
}

// ============================================================
// TIMELINE TRACKS
// ============================================================
/** @type {{ anchorSec?: number, anchorViewportX?: number | null, preserveView?: boolean } | null} */
let pendingTimelineRenderOpts = null;

export function scheduleRenderTimeline(opts = {}) {
    pendingTimelineRenderOpts = {
        preserveView: opts.preserveView ?? pendingTimelineRenderOpts?.preserveView,
        anchorSec: opts.anchorSec ?? pendingTimelineRenderOpts?.anchorSec,
        anchorViewportX: opts.anchorViewportX ?? pendingTimelineRenderOpts?.anchorViewportX
    };
    if (timelineRenderQueued) return;
    timelineRenderQueued = true;
    requestAnimationFrame(() => {
        timelineRenderQueued = false;
        const renderOpts = pendingTimelineRenderOpts || {};
        pendingTimelineRenderOpts = null;
        renderTimeline(renderOpts);
    });
}

function scheduleClipWaveform(canvas, clip) {
    requestAnimationFrame(() => {
        if (!clip.audioBuffer || !canvas.isConnected) return;
        drawClipWaveformNow(canvas, clip);
    });
}

function renderTimeline(opts = {}) {
    if (!timelineBody) return;
    const preserveView = opts.preserveView !== false;
    const anchorSec = preserveView
        ? (opts.anchorSec ?? captureTimelineViewAnchorSec())
        : null;
    const anchorViewportX = preserveView ? (opts.anchorViewportX ?? null) : null;

    timelineBody.innerHTML = '';
    const layout = getTimelineLayoutContext();

    trackDefs.forEach((track) => {
        timelineBody.appendChild(createTrackLaneRow(track, layout));
    });

    ensureTimelineSyncOverlay();
    renderSyncVisualOverlay();

    renderRuler();
    renderMarcaMarkers();
    updatePlayhead();
    requestAnimationFrame(() => {
        requestAnimationFrame(() => finishTimelineLayoutAfterChange(anchorSec, anchorViewportX));
    });
    syncTimelineDurationInput();
}

function renderMarcaMarkers() {
    if (!timelineRuler || !timelineMarcas.length) return;
    timelineRuler.querySelectorAll('.ruler-marca').forEach((el) => el.remove());
    timelineMarcas.forEach((m) => {
        const sec = (m.ms || 0) / 1000;
        const el = document.createElement('div');
        el.className = `ruler-marca ruler-marca--${(m.tipo || 'evento').replace(/_/g, '-')}`;
        el.style.left = `${secToPx(sec)}px`;
        el.title = m.label ? `${m.tipo}: ${m.label}` : (m.tipo || '');
        timelineRuler.appendChild(el);
    });
}

function createClipEl(clip) {
    const el = document.createElement('div');
    el.className = `audio-clip audio-clip--${clip.kind}`;
    if (clip.isLiveRecording) el.classList.add('audio-clip--recording');
    el.dataset.clipId = clip.id;
    if (clip.id === selectedClipId) el.classList.add('selected');
    if (clip.id === volumeEditClipId) el.classList.add('audio-clip--volume-edit');
    if (clip.id === beatgridEditClipId) el.classList.add('audio-clip--beatgrid-edit');

    const trimDur = clipTrimDuration(clip);
    const left = secToPx(clip.startSec);
    const w    = secToPx(trimDur);

    el.style.left  = `${left}px`;
    el.style.width = `${Math.max(w, 20)}px`;
    el.style.zIndex = String(2 + (clip.stackOrder ?? 0));
    const trackTopOrder = Math.max(
        0,
        ...clips.filter((c) => c.trackId === clip.trackId).map((c) => c.stackOrder ?? 0)
    );
    if ((clip.stackOrder ?? 0) >= trackTopOrder) {
        el.classList.add('audio-clip--layer-front');
    }

    if (clip.syncGroupId) {
        el.classList.add('audio-clip--sync-group');
        el.dataset.syncGroup = clip.syncGroupId;
        el.style.setProperty('--sync-accent', syncGroupAccentColor(clip.syncGroupId));
        const refTrack = trackDefs.find((t) => t.id === clip.syncRefTrackId);
        const badge = document.createElement('span');
        badge.className = 'clip-sync-badge';
        badge.textContent = '◎';
        badge.title = clip.syncGroupId?.startsWith('lane_')
            ? 'Compás alineado con otra capa en esta franja'
            : refTrack
              ? `Sincronizado con «${pergaminoTrackShortName(refTrack)}»`
              : 'Segmento sincronizado en grupo';
        el.appendChild(badge);
    }

    const canvas = document.createElement('canvas');
    canvas.className = 'clip-waveform';
    canvas.width  = Math.max(40, Math.floor(w));
    canvas.height = 52;
    canvas.title = 'Graves (rojo) · Medios (naranja) · Agudos (rosa)';
    if (clip.isLiveRecording) {
        drawLiveRecordingWaveform(canvas, liveRecording?.clipId === clip.id ? liveRecording.peaks : []);
    } else if (clip.audioBuffer) {
        scheduleClipWaveform(canvas, clip);
    }
    if (clip.id === beatgridEditClipId) {
        canvas.classList.add('clip-waveform--beatgrid-edit');
        bindClipBeatgridInteraction(canvas, clip);
    }
    el.appendChild(canvas);

    const handleL = document.createElement('div');
    handleL.className = 'clip-trim-handle clip-trim-handle--left';
    const handleR = document.createElement('div');
    handleR.className = 'clip-trim-handle clip-trim-handle--right';
    el.appendChild(handleL);
    el.appendChild(handleR);


    const phaseBadge = document.createElement('span');
    phaseBadge.className = 'clip-phase-badge';
    phaseBadge.hidden = true;
    el.appendChild(phaseBadge);
    updateClipPhaseBadge(el, clip);

    ensureVolumePoints(clip);
    drawVolumeOverlay(el, clip);
    const volOverlay = el.querySelector('.clip-volume-overlay');
    if (clip.id === volumeEditClipId && volOverlay) {
        bindClipVolumeOverlayInteraction(volOverlay, clip);
    }

    el.addEventListener('pointerdown', (e) => onClipPointerDown(e, clip, el));
    el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (editorReadOnly) return;
        selectedClipId = clip.id;
        showClipContextMenu(e.clientX, e.clientY, clip);
    });
    handleL.addEventListener('pointerdown', (e) => onTrimPointerDown(e, clip, 'left', handleL, el));
    handleR.addEventListener('pointerdown', (e) => onTrimPointerDown(e, clip, 'right', handleR, el));
    return el;
}

function volumeOverlaySizePx(clip, el) {
    const trimDur = clipTrimDuration(clip);
    const w = Math.max(40, Math.floor(secToPx(trimDur)));
    const layoutH = el?.offsetHeight || 0;
    const h = layoutH > 0 ? Math.max(48, Math.min(layoutH, 96)) : 56;
    return { w, h };
}

function drawVolumeOverlay(el, clip) {
    let overlay = el.querySelector('.clip-volume-overlay');
    if (!overlay) {
        overlay = document.createElement('canvas');
        overlay.className = 'clip-volume-overlay';
        el.appendChild(overlay);
    }
    const { w, h } = volumeOverlaySizePx(clip, el);
    overlay.width = w;
    overlay.height = h;
    const ctx = overlay.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    const editing = clip.id === volumeEditClipId;
    drawGainEnvelope(ctx, w, h, ensureVolumePoints(clip), {
        fill: false,
        line: true,
        points: editing,
        grid: editing
    });
    overlay.classList.toggle('clip-volume-overlay--editing', editing);
}

function redrawClipVolumeUi(clip) {
    const el = document.querySelector(`[data-clip-id="${clip.id}"]`);
    if (!el) return;
    drawVolumeOverlay(el, clip);
    const wf = el.querySelector('.clip-waveform');
    if (wf && clip.audioBuffer) scheduleClipWaveform(wf, clip);
}

function getClipPhaseBadgeText(clip) {
    if (!clip?.bpmOriginal || !clipBelongsToMyPergamino(clip)) return '';
    const layers = getOverlappingClipsOnTrack(clip).filter(
        (c) => c.audioBuffer && !c.isLiveRecording && c.bpmOriginal
    );
    if (layers.length < 2) return '';
    const top = layers[0];
    if (clip.id === top.id) return '';
    const ms = getOverlapPhaseOffsetMs(clip, top);
    if (ms == null) return '';
    if (Math.abs(ms) < 35) return '✓ compás';
    return `${ms >= 0 ? '+' : ''}${ms} ms`;
}

function updateClipPhaseBadge(el, clip) {
    const badge = el?.querySelector('.clip-phase-badge');
    if (!badge) return;
    const text = getClipPhaseBadgeText(clip);
    badge.textContent = text;
    badge.hidden = !text;
    badge.classList.toggle('clip-phase-badge--ok', text === '✓ compás');
    badge.classList.toggle('clip-phase-badge--warn', !!text && text !== '✓ compás');
}

function populateClipLayerFlyout(anchorClip, probeSec) {
    if (!clipLayerFlyout) return false;
    clipLayerFlyout.innerHTML = '';
    const overlapping = getOverlappingClipsOnTrack(anchorClip);
    const atClick = getStackedClipsAtPlayhead(anchorClip.trackId, probeSec);
    const layers = overlapping.length > 1
        ? overlapping
        : atClick.length > 1
            ? atClick
            : overlapping;
    const wrap = clipContextMenu?.querySelector('.clip-context-menu__layers-wrap');
    const layersBtn = wrap?.querySelector('[data-action="layers-toggle"]');
    const showLayers = !editorReadOnly && layers.length > 1;
    if (wrap) wrap.hidden = !showLayers;
    if (layersBtn) {
        const hiddenCount = layers.length - 1;
        layersBtn.textContent = hiddenCount > 0
            ? `Seleccionar capa (${hiddenCount} detrás)`
            : 'Seleccionar capa';
    }

    if (!showLayers) return false;

    const hint = document.createElement('p');
    hint.className = 'clip-layer-flyout__hint';
    hint.textContent = 'Elige una capa para traerla al frente:';
    clipLayerFlyout.appendChild(hint);

    layers.forEach((c, i) => {
        const row = document.createElement('div');
        row.className = 'clip-layer-flyout__row';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.clipId = c.id;
        btn.className = 'clip-layer-flyout__item'
            + (i === 0 ? ' clip-layer-flyout__item--top' : '')
            + (c.id === anchorClip.id ? ' clip-layer-flyout__item--active' : '');
        const bpmPart = c.bpmOriginal != null
            ? ` · ${Math.round(normalizeGrafemaBpm(c.bpmOriginal))} BPM`
            : ' · sin BPM';
        const label = layerLabelForClip(c, i);
        btn.textContent = i === 0 ? `${label}${bpmPart}` : `${label}${bpmPart} → al frente`;
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            bringClipToFront(c.id);
            hideClipContextMenu();
        });
        row.appendChild(btn);

        if (
            c.id === anchorClip.id
            && i > 0
            && c.bpmOriginal
            && layers[i - 1]?.bpmOriginal
        ) {
            const alignBtn = document.createElement('button');
            alignBtn.type = 'button';
            alignBtn.className = 'clip-layer-flyout__align';
            alignBtn.textContent = `Alinear ritmo con capa superior`;
            alignBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                hideClipContextMenu();
                void alignClipRhythmInLane(c, layers[i - 1]);
            });
            row.appendChild(alignBtn);
        }

        clipLayerFlyout.appendChild(row);
    });
    return true;
}

function populateClipMoveFlyout(anchorClip) {
    if (!clipMoveFlyout) return false;
    clipMoveFlyout.innerHTML = '';
    const targets = getMyPergaminoTracks().filter((t) => t.id !== anchorClip.trackId);
    const wrap = clipContextMenu?.querySelector('.clip-context-menu__move-wrap');
    const show = !editorReadOnly && clipBelongsToMyPergamino(anchorClip) && targets.length > 0;
    if (wrap) wrap.hidden = !show;
    if (!show) return false;

    const hint = document.createElement('p');
    hint.className = 'clip-layer-flyout__hint';
    hint.textContent = 'Mover este segmento a:';
    clipMoveFlyout.appendChild(hint);

    targets.forEach((t) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.trackId = t.id;
        btn.className = 'clip-layer-flyout__item';
        btn.textContent = pergaminoTrackShortName(t);
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            moveClipToTrack(anchorClip.id, t.id);
            hideEditorContextMenus();
        });
        clipMoveFlyout.appendChild(btn);
    });
    return true;
}

function updateClipContextMenuTransferActions(clip) {
    const wrap = clipContextMenu?.querySelector('.clip-context-menu__transfer-wrap');
    const canTransfer = !editorReadOnly && clipBelongsToMyPergamino(clip);
    if (wrap) wrap.hidden = !canTransfer;
    const pasteBtn = clipContextMenu?.querySelector('[data-action="paste-here"]');
    if (pasteBtn) {
        pasteBtn.hidden = !canTransfer || !hasClipClipboard();
        pasteBtn.disabled = !hasClipClipboard();
    }
}

function showClipContextMenu(x, y, clip) {
    if (!clipContextMenu) return;
    if (trackContextMenu) {
        trackContextMenu.hidden = true;
        resetContextMenuPosition(trackContextMenu);
    }
    const grafemaMenu = document.getElementById('grafema-context-menu');
    if (grafemaMenu) {
        grafemaMenu.hidden = true;
        resetContextMenuPosition(grafemaMenu);
    }
    hideClipContextMenusOnly();
    setLastPergaminoTrackId(clip.trackId);
    clipContextMenu.dataset.clipId = clip.id;
    clipContextMenu.dataset.trackId = clip.trackId;
    const probeSec = secFromTimelineClientX(x);
    const hasLayers = populateClipLayerFlyout(clip, probeSec);
    if (clipLayerFlyout) clipLayerFlyout.hidden = !hasLayers;
    populateClipMoveFlyout(clip);
    if (clipMoveFlyout) clipMoveFlyout.hidden = true;
    updateClipContextMenuTransferActions(clip);
    updateClipContextMenuBpmAction(clip);
    if (clipBpmFlyout) clipBpmFlyout.hidden = true;
    positionFixedContextMenu(clipContextMenu, x, y);
}

function hideClipContextMenusOnly() {
    if (clipContextMenu) {
        clipContextMenu.hidden = true;
        resetContextMenuPosition(clipContextMenu);
    }
    if (clipLayerFlyout) clipLayerFlyout.hidden = true;
    if (clipMoveFlyout) clipMoveFlyout.hidden = true;
    if (clipBpmFlyout) clipBpmFlyout.hidden = true;
}

function resolveTrackFromTimelineBodyTarget(el) {
    const lane = el?.closest?.('#timeline-body .track-lane-row, #timeline-body .track-lane');
    const trackId = lane?.dataset?.trackId;
    if (!trackId) return null;
    return trackDefs.find((t) => t.id === trackId) ?? null;
}

function onTrackAreaContextMenu(e) {
    if (editorReadOnly) return;
    if (!timelineBody?.contains(e.target)) return;
    if (e.target.closest('.track-labels-col, .track-label-row, .track-label-rows')) return;
    if (e.target.closest('.audio-clip, .clip-trim-handle, .clip-volume-overlay')) return;
    const track = resolveTrackFromTimelineBodyTarget(e.target);
    if (!track || !isOwnPergaminoTrack(track)) return;
    e.preventDefault();
    e.stopPropagation();
    setLastPergaminoTrackId(track.id);
    showTrackContextMenu(e.clientX, e.clientY, track);
}

function showTrackContextMenu(x, y, track) {
    if (!trackContextMenu || !isOwnPergaminoTrack(track)) return;
    hideClipContextMenusOnly();
    const grafemaMenu = document.getElementById('grafema-context-menu');
    if (grafemaMenu) {
        grafemaMenu.hidden = true;
        resetContextMenuPosition(grafemaMenu);
    }
    trackContextMenu.dataset.trackId = track.id;
    trackContextMenu.querySelector('[data-action="sync-pick-toggle"]')?.remove();
    const pasteBtn = trackContextMenu.querySelector('[data-action="paste"]');
    const ok = hasClipClipboard();
    if (pasteBtn) {
        pasteBtn.hidden = false;
        pasteBtn.disabled = !ok;
        pasteBtn.textContent = ok
            ? 'Pegar audio aquí (playhead)'
            : 'Pegar (copia un segmento antes)';
    }
    positionFixedContextMenu(trackContextMenu, x, y);
}

const CONTEXT_MENU_MARGIN = 8;
const CONTEXT_MENU_FLYOUT_EST_W = 290;

function resetContextMenuPosition(menuEl) {
    if (!menuEl) return;
    menuEl.classList.remove('clip-context-menu--flip-up', 'clip-context-menu--flip-flyout-left');
    menuEl.style.visibility = '';
    menuEl.querySelectorAll('.clip-layer-flyout').forEach((f) => {
        f.style.position = '';
        f.style.top = '';
        f.style.bottom = '';
        f.style.left = '';
        f.style.right = '';
        f.style.maxHeight = '';
        f.style.visibility = '';
    });
}

/** Coloca un menú fixed evitando que quede fuera de la ventana (abajo/arriba y derecha). */
function positionFixedContextMenu(menuEl, clientX, clientY) {
    if (!menuEl) return;
    resetContextMenuPosition(menuEl);
    menuEl.hidden = false;
    menuEl.style.visibility = 'hidden';
    menuEl.style.left = `${clientX}px`;
    menuEl.style.top = `${clientY}px`;

    const rect = menuEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = CONTEXT_MENU_MARGIN;

    let left = clientX;
    let top = clientY;

    if (top + rect.height + margin > vh) {
        top = Math.max(margin, clientY - rect.height);
        menuEl.classList.add('clip-context-menu--flip-up');
    }
    if (top < margin) top = margin;

    if (left + rect.width + margin > vw) {
        left = Math.max(margin, vw - rect.width - margin);
    }
    if (left < margin) left = margin;

    if (left + rect.width + CONTEXT_MENU_FLYOUT_EST_W + margin > vw) {
        menuEl.classList.add('clip-context-menu--flip-flyout-left');
    }

    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top = `${Math.round(top)}px`;
    menuEl.style.visibility = '';
}

/** Ajusta un flyout (position:fixed) para que no quede fuera de la ventana. */
function positionContextMenuFlyout(menuEl, flyoutEl, anchorBtn) {
    if (!menuEl || !flyoutEl || flyoutEl.hidden) return;
    const anchor = anchorBtn
        || flyoutEl.closest('.clip-context-menu__layers-wrap, .clip-context-menu__sync-wrap, .clip-context-menu__move-wrap')
            ?.querySelector('.clip-context-menu__layers-btn');
    if (!anchor) return;

    flyoutEl.style.position = 'fixed';
    flyoutEl.style.top = '';
    flyoutEl.style.bottom = '';
    flyoutEl.style.left = '';
    flyoutEl.style.right = '';
    flyoutEl.style.maxHeight = '';
    menuEl.classList.remove('clip-context-menu--flip-flyout-left');

    const ar = anchor.getBoundingClientRect();
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const margin = CONTEXT_MENU_MARGIN;
    const gap = 6;

    flyoutEl.hidden = false;
    flyoutEl.style.visibility = 'hidden';
    flyoutEl.style.left = `${ar.right + gap}px`;
    flyoutEl.style.top = `${ar.top}px`;

    let fr = flyoutEl.getBoundingClientRect();
    let left = ar.right + gap;
    let top = ar.top;

    if (left + fr.width + margin > vw) {
        left = Math.max(margin, ar.left - fr.width - gap);
        menuEl.classList.add('clip-context-menu--flip-flyout-left');
    }
    if (top + fr.height + margin > vh) {
        top = Math.max(margin, vh - fr.height - margin);
    }
    if (top < margin) top = margin;

    flyoutEl.style.left = `${Math.round(left)}px`;
    flyoutEl.style.top = `${Math.round(top)}px`;
    const maxH = Math.max(120, vh - margin * 2);
    if (fr.height > maxH) flyoutEl.style.maxHeight = `${maxH}px`;

    flyoutEl.style.visibility = '';
}

function hideEditorContextMenus() {
    if (clipContextMenu) {
        clipContextMenu.hidden = true;
        resetContextMenuPosition(clipContextMenu);
    }
    if (clipLayerFlyout) clipLayerFlyout.hidden = true;
    if (clipMoveFlyout) clipMoveFlyout.hidden = true;
    if (trackContextMenu) {
        trackContextMenu.hidden = true;
        resetContextMenuPosition(trackContextMenu);
    }
    const grafemaMenu = document.getElementById('grafema-context-menu');
    if (grafemaMenu) {
        grafemaMenu.hidden = true;
        resetContextMenuPosition(grafemaMenu);
    }
    closeSyncPanel();
}

function hideClipContextMenu() {
    hideEditorContextMenus();
}

function splitClipAtPlayhead(clipId) {
    const clip = clips.find((c) => c.id === clipId);
    if (!clip || !clip.audioBuffer) return;
    const trimStart = clip.trimStart || 0;
    const trimEnd = clip.trimEnd ?? clip.durationSec;
    const timelineDur = clipTrimDuration(clip);
    const rate = getClipTempoRate(clip);
    const rel = playheadSec - clip.startSec;
    if (rel <= 0.2 || rel >= timelineDur - 0.2) {
        setStatus('Coloca el playhead dentro del segmento para subdividir.');
        return;
    }
    recordEditBeforeChange();
    const splitAt = trimStart + rel * rate;
    const id2 = `${clip.id}_split_${Date.now()}`;
    const clip2 = {
        ...clip,
        id: id2,
        startSec: clip.startSec + rel,
        trimStart: splitAt,
        trimEnd,
        stackOrder: getNextStackOrder(clip.trackId),
        volumePoints: [{ t: 0, gain: 1 }, { t: 1, gain: 1 }]
    };
    clip.trimEnd = splitAt;
    clips.push(clip2);
    renderTimeline();
    setStatus('Pista subdividida en dos archivos.');
    commitEdit();
}

function deleteClipById(clipId) {
    const idx = clips.findIndex((c) => c.id === clipId);
    if (idx < 0) return;
    if (clips[idx].trackId === 'mix' || clips[idx].trackId === 'mix_ref') {
        setStatus('No se puede eliminar la pista de referencia o mezcla publicada.');
        return;
    }
    recordEditBeforeChange('Eliminar fragmento');
    clips.splice(idx, 1);
    selectedClipId = null;
    renderTimeline();
    setStatus('Segmento eliminado.');
    commitEdit();
}

function gainAtTime(clip, relSec) {
    const trimDur = clipTrimDuration(clip);
    const t = trimDur > 0 ? Math.max(0, Math.min(1, relSec / trimDur)) : 0;
    return gainAtNormalizedT(ensureVolumePoints(clip), t);
}

/** Puntos de quiebre de la envolvente (inicio/fin de reproducción + nodos de volumen). */
function volumeEnvelopeBreaksSec(clip, relStart, relEnd) {
    const trimDur = clipTrimDuration(clip);
    const breaks = [relStart];
    if (trimDur > 0) {
        for (const p of sortedVolumePoints(ensureVolumePoints(clip))) {
            const rel = p.t * trimDur;
            if (rel > relStart + 1e-6 && rel < relEnd - 1e-6) breaks.push(rel);
        }
    }
    if (relEnd > breaks[breaks.length - 1] + 1e-6) breaks.push(relEnd);
    return breaks;
}

/**
 * Programa la envolvente igual que la línea del overlay (rampas lineales entre nodos).
 * Solo linearRampToValueAtTime: evita solapes setValueCurve/setValueAtTime del navegador.
 */
function scheduleClipGainEnvelope(gainNode, clip, relStart, timelinePlayDur, t0) {
    if (timelinePlayDur <= 0 || !audioCtx) return;
    const relEnd = relStart + timelinePlayDur;
    const scheduleAt = Math.max(t0, audioCtx.currentTime);
    const breaks = volumeEnvelopeBreaksSec(clip, relStart, relEnd);

    gainNode.gain.cancelScheduledValues(scheduleAt);
    const startWhen = Math.max(t0, scheduleAt);
    gainNode.gain.setValueAtTime(gainAtTime(clip, breaks[0]), startWhen);
    for (let i = 1; i < breaks.length; i++) {
        const when = t0 + (breaks[i] - relStart);
        if (when <= startWhen + 0.00001) continue;
        gainNode.gain.linearRampToValueAtTime(gainAtTime(clip, breaks[i]), when);
    }
}

// ============================================================
// DRAG & TRIM
// ============================================================
const MIN_CLIP_TRIM_SEC = 0.05;

function clipTrimDuration(clip) {
    return clipTimelineDurationSec(clip);
}

function formatClipDurationLabel(clip) {
    const dur = fmtTime(clipTrimDuration(clip));
    if (clip.isLiveRecording) return `${dur} · GRABANDO`;
    if (!clipBelongsToMyPergamino(clip) && clip.bpmOriginal == null) return dur;
    if (clip.bpmOriginal == null) return dur;
    const orig = normalizeGrafemaBpm(clip.bpmOriginal);
    const work = clip.bpmTarget ?? orig;
    if (Math.abs(work - orig) < 0.05) return `${dur} · ${work} BPM`;
    return `${dur} · ${orig}→${work} BPM`;
}

function clipCanDragOnTimeline(clip) {
    if (editorReadOnly || !clip) return false;
    if (clip.isLiveRecording) return false;
    if (volumeEditClipId === clip.id) return false;
    if (beatgridEditClipId === clip.id) return false;
    if (clip.trackId === 'mix' || clip.trackId === 'mix_ref') return false;
    return true;
}

function updateClipElInPlace(el, clip) {
    if (!el || !clip) return;
    const trimDur = clipTrimDuration(clip);
    el.style.left = `${secToPx(clip.startSec)}px`;
    el.style.width = `${Math.max(20, secToPx(trimDur))}px`;
    const dur = el.querySelector('.clip-duration');
    if (dur) dur.textContent = formatClipDurationLabel(clip);
    updateClipPhaseBadge(el, clip);
    const wf = el.querySelector('.clip-waveform');
    if (wf) {
        const w = Math.max(40, Math.floor(secToPx(trimDur)));
        if (wf.width !== w) wf.width = w;
        if (clip.isLiveRecording) {
            drawLiveRecordingWaveform(
                wf,
                liveRecording?.clipId === clip.id ? liveRecording.peaks : []
            );
        } else if (clip.audioBuffer) {
            scheduleClipWaveform(wf, clip);
        }
    }
    drawVolumeOverlay(el, clip);
}

function attachDragPointerListeners() {
    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('pointercancel', onPointerUp);
}

function detachDragPointerListeners() {
    document.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('pointerup', onPointerUp);
    document.removeEventListener('pointercancel', onPointerUp);
}

function beginClipDrag(e, clip, el, mode, captureEl) {
    const origTrimStart = clip.trimStart ?? 0;
    const origTrimEnd = clip.trimEnd ?? clip.durationSec;
    const origStart = clip.startSec;
    const stretch = getClipTimelineStretch(clip);
    const sourceDur0 = origTrimEnd - origTrimStart;
    const timelineDur0 = sourceDur0 * stretch;
    dragState = {
        clip,
        mode,
        clipEl: el,
        captureEl,
        startX: e.clientX,
        origStart,
        origTrimStart,
        origTrimEnd,
        origTimelineDur: timelineDur0,
        origTimelineEnd: origStart + timelineDur0,
        timelineStretch: stretch,
        sourceDurationSec: clip.durationSec ?? origTrimEnd
    };
    captureEl.setPointerCapture(e.pointerId);
    pausePlayheadFollowDuringEdit();
    attachDragPointerListeners();
}

function shouldSuppressTimelineTap() {
    return Date.now() < suppressTimelineClickUntil || !!dragState;
}

function markTimelineDragInteraction() {
    suppressTimelineClickUntil = Date.now() + TIMELINE_SUPPRESS_CLICK_MS;
    timelineTapCandidate = null;
}

/** Salto del playhead durante reproducción: reinicia reloj y audio en la nueva posición. */
function seekTransportToSec(sec) {
    const next = Math.max(0, Math.min(sec, totalDurationSec));
    playheadSec = next;
    if (isPlaying && audioCtx) {
        playStartOffset = next;
        playStartAudioTime = audioCtx.currentTime;
        stopAllClipPlayback();
        lastPlayheadSyncSec = null;
        syncPlaybackToPlayhead();
        lastPlayheadSyncSec = next;
    }
    updatePlayhead({ snapScroll: true });
}

function seekAndPlayFromSec(sec) {
    if (isPlaying) {
        seekTransportToSec(sec);
        return;
    }
    playheadSec = Math.max(0, Math.min(sec, totalDurationSec));
    updatePlayhead({ snapScroll: true });
    void startPlayback();
}

function onClipPointerDown(e, clip, el) {
    if (e.button !== 0) return;
    if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();
        if (selectedClipId && selectedClipId !== clip.id) {
            const refClip = clips.find(c => c.id === selectedClipId);
            if (refClip) {
                syncClipTempoToReference(clip, refClip).then((didSync) => {
                    if (didSync) {
                        selectedClipId = clip.id;
                        renderTimeline();
                    }
                });
            }
        } else {
            selectedClipId = clip.id;
            renderTimeline();
            setStatus('Pista seleccionada como referencia. Usa Cmd/Ctrl + clic en otra pista para sincronizarla.');
        }
        return;
    }
    if (syncPickMode) {
        e.preventDefault();
        e.stopPropagation();
        toggleSyncPickTrack(clip.trackId);
        return;
    }
    if (beatgridEditClipId === clip.id) return;
    if (!clipCanDragOnTimeline(clip)) return;
    if (e.target.classList.contains('clip-trim-handle')) return;
    if (e.target.classList.contains('clip-volume-overlay')) return;
    e.stopPropagation();
    timelineTapCandidate = null;
    e.preventDefault();
    recordEditBeforeChange();
    selectedClipId = clip.id;
    if (!isClipTopLayer(clip)) {
        clip.stackOrder = getNextStackOrder(clip.trackId);
        refreshTrackLaneClips(clip.trackId);
        el = findClipEl(clip);
    }
    if (!el) return;
    el.classList.add('audio-clip--dragging');
    beginClipDrag(e, clip, el, 'move', el);
}

function onTrimPointerDown(e, clip, side, handleEl, clipEl) {
    if (e.button !== 0) return;
    if (beatgridEditClipId) return;
    if (!clipCanDragOnTimeline(clip)) return;
    e.stopPropagation();
    timelineTapCandidate = null;
    e.preventDefault();
    recordEditBeforeChange();
    selectedClipId = clip.id;
    clipEl.classList.add('selected', 'audio-clip--trimming');
    beginClipDrag(e, clip, clipEl, side === 'left' ? 'trimL' : 'trimR', handleEl);
}

function onPointerMove(e) {
    if (!dragState) return;
    pausePlayheadFollowDuringEdit();
    const dx = e.clientX - dragState.startX;
    const dSec = pxToSec(dx);
    const { clip, mode, clipEl } = dragState;
    const timelineDur0 = dragState.origTimelineDur;
    const srcDur = dragState.sourceDurationSec;
    const stretch = dragState.timelineStretch || 1;
    const minSourceTrim = MIN_CLIP_TRIM_SEC / stretch;

    if (mode === 'move') {
        const maxStart = Math.max(0, totalDurationSec - timelineDur0);
        clip.startSec = Math.max(0, Math.min(dragState.origStart + dSec, maxStart));
        clip.trimStart = dragState.origTrimStart;
        clip.trimEnd = dragState.origTrimEnd;
    } else if (mode === 'trimL') {
        // Recorte al inicio: el fin en el timeline queda fijo; solo cambia qué parte del archivo se oye.
        const newTrimStart = Math.max(
            0,
            Math.min(
                dragState.origTrimStart + dSec / stretch,
                dragState.origTrimEnd - minSourceTrim
            )
        );
        const newTimelineDur = (dragState.origTrimEnd - newTrimStart) * stretch;
        clip.trimStart = newTrimStart;
        clip.trimEnd = dragState.origTrimEnd;
        clip.startSec = Math.max(0, dragState.origTimelineEnd - newTimelineDur);
    } else if (mode === 'trimR') {
        // Recorte al final: el inicio en el timeline queda fijo.
        clip.startSec = dragState.origStart;
        clip.trimStart = dragState.origTrimStart;
        clip.trimEnd = Math.min(
            srcDur,
            Math.max(
                dragState.origTrimStart + minSourceTrim,
                dragState.origTrimEnd + dSec / stretch
            )
        );
    }

    let el = clipEl;
    if (!el?.isConnected) {
        el = findClipEl(clip);
        if (el) dragState.clipEl = el;
    }
    if (el?.isConnected) updateClipElInPlace(el, clip);
    if (mode === 'move' && isPlaying) {
        syncDraggedClipPlaybackAtPlayhead(clip);
    }
    const srcStart = clip.trimStart || 0;
    const srcEnd = clip.trimEnd ?? clip.durationSec;
    setStatus(
        mode === 'move'
            ? `${clip.label}: posición ${clip.startSec.toFixed(1)}s en el pergamino`
            : `${clip.label}: pergamino ${clip.startSec.toFixed(1)}s–${clipTimelineEndSec(clip).toFixed(1)}s`
                + ` · fuente ${fmtTime(srcStart)}–${fmtTime(srcEnd)} de ${fmtTime(srcDur)}`
    );
}

function onPointerUp(e) {
    if (!dragState) return;
    const { captureEl, clipEl, mode, clip } = dragState;
    const playheadBefore = playheadSec;
    const wasPlaying = isPlaying;
    detachDragPointerListeners();
    try {
        captureEl?.releasePointerCapture?.(e.pointerId);
    } catch (_) { /* ya liberado */ }
    clipEl?.classList.remove('audio-clip--dragging', 'audio-clip--trimming');
    dragState = null;
    markTimelineDragInteraction();
    finalizeClipDrag(clip, clipEl);
    commitEdit();
    if (mode === 'move' && wasPlaying) {
        playStartOffset = playheadSec;
        if (audioCtx) playStartAudioTime = audioCtx.currentTime;
        lastPlayheadSyncSec = null;
        stopAllClipPlayback();
        syncPlaybackToPlayhead();
    }
    if (mode === 'trimL' || mode === 'trimR') {
        playheadSec = playheadBefore;
        if (wasPlaying) {
            playStartOffset = playheadSec;
            if (audioCtx) playStartAudioTime = audioCtx.currentTime;
            lastPlayheadSyncSec = null;
            updatePlayhead();
            syncPlaybackToPlayhead();
        } else {
            applyPlayheadManualLayout();
            if (playheadLine) playheadLine.style.display = 'block';
        }
    }
}

// ============================================================
// PLAYHEAD & RELOJ ATÓMICO
// ============================================================
function getTimelineViewportWidth() {
    const anchor = timelineViewport || timelineScroll;
    return anchor?.clientWidth || timelineScroll?.clientWidth || 800;
}

function getTimelineScrollMetrics() {
    if (!timelineScroll) return null;
    const viewportW = getTimelineViewportWidth();
    const clientW = timelineScroll.clientWidth;
    const scrollW = timelineScroll.scrollWidth;
    const maxScroll = Math.max(0, scrollW - clientW);
    const centerX = Math.max(
        PLAYHEAD_VIEW_MARGIN,
        Math.min(viewportW - PLAYHEAD_VIEW_MARGIN, viewportW * PLAYHEAD_CENTER_FRAC)
    );
    return { viewportW, clientW, scrollW, maxScroll, centerX };
}

/** Tiempo (s) bajo el centro del viewport (foco visual del usuario). */
function captureTimelineViewAnchorSec() {
    const m = getTimelineScrollMetrics();
    if (!m || !timelineScroll) return playheadSec;
    if (m.maxScroll <= 1 || m.scrollW <= m.clientW + 1) {
        return Math.max(0, Math.min(totalDurationSec, playheadSec));
    }
    const anchorPx = timelineScroll.scrollLeft + m.centerX;
    return Math.max(0, Math.min(totalDurationSec, pxToSec(anchorPx)));
}

/** Tiempo (s) y posición X en el viewport bajo el cursor del ratón. */
function captureTimelineAnchorAtClientX(clientX) {
    const m = getTimelineScrollMetrics();
    if (!m || !timelineScroll) {
        return { anchorSec: playheadSec, anchorViewportX: m?.centerX ?? 0 };
    }
    const rect = timelineScroll.getBoundingClientRect();
    const anchorViewportX = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const anchorPx = timelineScroll.scrollLeft + anchorViewportX;
    const anchorSec = Math.max(0, Math.min(totalDurationSec, pxToSec(anchorPx)));
    return { anchorSec, anchorViewportX };
}

function timelineFocusViewportX(m, anchorViewportX = null) {
    if (anchorViewportX == null) return m.centerX;
    return Math.max(
        PLAYHEAD_VIEW_MARGIN,
        Math.min(m.viewportW - PLAYHEAD_VIEW_MARGIN, anchorViewportX)
    );
}

/** Tras cambiar duración/zoom: el instante anchorSec queda bajo focusX en el viewport. */
function applyTimelineViewAnchorSec(anchorSec, anchorViewportX = null) {
    const m = getTimelineScrollMetrics();
    if (!m || !timelineScroll || !playheadLine) return;
    const sec = Math.max(0, Math.min(totalDurationSec, anchorSec));
    const contentX = secToPx(sec);
    const focusX = timelineFocusViewportX(m, anchorViewportX);

    const playheadPx = secToPx(playheadSec);

    if (m.maxScroll <= 1 || m.scrollW <= m.clientW + 1) {
        setTimelineScrollLeft(0);
        playheadLine.style.left = `${Math.max(0, Math.min(playheadPx, m.viewportW - 2))}px`;
        return;
    }

    const scroll = Math.max(0, Math.min(m.maxScroll, contentX - focusX));
    setTimelineScrollLeft(scroll);
    playheadLine.style.left = `${playheadPx - scroll}px`;
}

function setTimelineZoom(
    nextPxPerSec,
    { anchorSec = null, anchorViewportX = null, preserveView = true } = {}
) {
    const clamped = Math.max(MIN_PIXELS_PER_SECOND, Math.min(MAX_PIXELS_PER_SECOND, nextPxPerSec));
    if (Math.abs(clamped - pixelsPerSecond) < 0.01 && anchorSec == null && preserveView) return;
    pixelsPerSecond = clamped;
    if (zoomSlider) zoomSlider.value = String(Math.round(pixelsPerSecond));
    if (zoomLabel) zoomLabel.textContent = `${Math.round(pixelsPerSecond)} px/s`;
    renderTimeline({
        preserveView,
        anchorSec: preserveView ? (anchorSec ?? captureTimelineViewAnchorSec()) : null,
        anchorViewportX: preserveView ? anchorViewportX : null
    });
}

function applyTimelineZoomFactorAtClientX(clientX, factor) {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const { anchorSec, anchorViewportX } = captureTimelineAnchorAtClientX(clientX);
    setTimelineZoom(pixelsPerSecond * factor, { anchorSec, anchorViewportX });
}

function finishTimelineLayoutAfterChange(anchorSec, anchorViewportX = null) {
    if (playheadFollowLocked) {
        applyPlayheadCenteredLayout();
        return;
    }
    if (anchorSec != null) {
        applyTimelineViewAnchorSec(anchorSec, anchorViewportX);
        return;
    }
    applyPlayheadManualLayout();
}

function setTimelineScrollLeft(left) {
    if (!timelineScroll) return;
    const gen = ++playheadScrollSyncGen;
    playheadScrollSyncing = true;
    timelineScroll.scrollLeft = left;
    lastTimelineScrollLeft = left;
    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            if (gen === playheadScrollSyncGen) playheadScrollSyncing = false;
        });
    });
}

function isProgrammaticTimelineScroll() {
    return playheadScrollSyncing;
}

/**
 * Centra la línea roja en el viewport y desplaza el pergamino (modo seguir activo).
 */
function applyPlayheadCenteredLayout() {
    const m = getTimelineScrollMetrics();
    if (!m || !playheadLine || !timelineScroll) return;

    const contentX = secToPx(playheadSec);
    const fitsInView = m.maxScroll <= 1 || m.scrollW <= m.clientW + 1;

    if (fitsInView) {
        setTimelineScrollLeft(0);
        playheadLine.style.left = `${Math.max(0, Math.min(contentX, m.viewportW - 2))}px`;
        return;
    }

    const { centerX, maxScroll } = m;

    if (contentX <= centerX) {
        setTimelineScrollLeft(0);
        playheadLine.style.left = `${contentX}px`;
        return;
    }

    const scrollForCenter = contentX - centerX;
    if (scrollForCenter >= maxScroll) {
        setTimelineScrollLeft(maxScroll);
        playheadLine.style.left = `${contentX - maxScroll}px`;
        return;
    }

    setTimelineScrollLeft(scrollForCenter);
    playheadLine.style.left = `${centerX}px`;
}

/**
 * Reproducción: (1) línea recorre el viewport si el timeline cabe entero;
 * (2) si es más ancho, la línea avanza hasta el centro, queda fija y el pergamino se desplaza;
 * (3) al final el scroll se detiene y la línea sigue hasta salir por la derecha.
 */
function applyPlayheadPlaybackLayout() {
    const m = getTimelineScrollMetrics();
    if (!m || !playheadLine || !timelineScroll) return;

    if (playheadFollowLocked) {
        applyPlayheadCenteredLayout();
        return;
    }

    const contentX = secToPx(playheadSec);
    const fitsInView = m.maxScroll <= 1 || m.scrollW <= m.clientW + 1;

    if (fitsInView) {
        setTimelineScrollLeft(0);
        playheadLine.style.left = `${Math.max(0, Math.min(contentX, m.viewportW - 2))}px`;
        return;
    }

    playheadLine.style.left = `${contentX - timelineScroll.scrollLeft}px`;
}

/** Tras cambiar zoom, duración o tamaño del viewport sin re-render completo. */
function refreshPlayheadFollowAfterLayoutChange() {
    if (!playheadLine || playheadLine.style.display === 'none') return;
    finishTimelineLayoutAfterChange(captureTimelineViewAnchorSec());
}

/** Pausa: el usuario desplaza el pergamino libremente; la línea sigue el tiempo sin mover el scroll. */
function applyPlayheadManualLayout() {
    const m = getTimelineScrollMetrics();
    if (!m || !playheadLine || !timelineScroll) return;

    const contentX = secToPx(playheadSec);
    if (m.maxScroll <= 1) {
        playheadLine.style.left = `${Math.max(0, Math.min(contentX, m.viewportW - 2))}px`;
        return;
    }
    playheadLine.style.left = `${contentX - timelineScroll.scrollLeft}px`;
}

/** Tras seek explícito: acercar la línea sin imponer el modo reproducción. */
function applyPlayheadScrollIntoView() {
    const m = getTimelineScrollMetrics();
    if (!m || !playheadLine || !timelineScroll) return;

    const contentX = secToPx(playheadSec);
    if (m.maxScroll <= 1) {
        setTimelineScrollLeft(0);
        playheadLine.style.left = `${Math.max(0, Math.min(contentX, m.viewportW - 2))}px`;
        return;
    }

    let scroll = timelineScroll.scrollLeft;
    const visibleX = contentX - scroll;
    if (visibleX < PLAYHEAD_VIEW_MARGIN) {
        scroll = Math.max(0, contentX - PLAYHEAD_VIEW_MARGIN);
    } else if (visibleX > m.clientW - PLAYHEAD_VIEW_MARGIN) {
        scroll = Math.min(m.maxScroll, contentX - m.clientW + PLAYHEAD_VIEW_MARGIN);
    }
    setTimelineScrollLeft(scroll);
    lastTimelineScrollLeft = scroll;
    playheadLine.style.left = `${contentX - scroll}px`;
}

/** Recorte, mover clip, volumen inline o pan manual del pergamino. */
function isSpectrogramEditActive() {
    return !!(dragState || volumeEditClipId || beatgridEditClipId || syncPickMode || timelinePanState);
}

/** Mantiene el audio del clip movido alineado con el playhead sin cortar otras pistas. */
function syncDraggedClipPlaybackAtPlayhead(clip) {
    if (!isPlaying || !audioCtx || !clip) return;
    if (playingClipIds.has(clip.id)) stopClipPlayback(clip.id);
    if (isPlayheadOverClip(clip, playheadSec)) {
        startClipSourceAtPlayhead(clip, playheadSec);
    }
}

function syncPlayheadFollowUi() {
    playheadFollowBtn?.classList.toggle('active', playheadFollowLocked);
    playheadFollowBtn?.setAttribute('aria-pressed', String(playheadFollowLocked));
}

function setPlayheadFollowLocked(on) {
    playheadFollowLocked = !!on;
    syncPlayheadFollowUi();
    if (!playheadLine || playheadLine.style.display === 'none') return;
    if (playheadFollowLocked) {
        applyPlayheadCenteredLayout();
    } else if (isPlaying) {
        applyPlayheadPlaybackLayout();
    } else {
        updatePlayhead();
    }
}

function disablePlayheadFollowFromUser() {
    if (!playheadFollowLocked) return;
    setPlayheadFollowLocked(false);
}

function pausePlayheadFollowDuringEdit() {
    if (!isPlaying) return;
    disablePlayheadFollowFromUser();
}

function onTimelineUserInteraction() {
    if (!isPlaying || isProgrammaticTimelineScroll()) return;
    disablePlayheadFollowFromUser();
    applyPlayheadPlaybackLayout();
}

function updatePlayhead(opts = {}) {
    if (!playheadLine) return;
    playheadLine.style.display = 'block';
    syncPlayheadFollowUi();
    updateAtomicClock(playheadSec);
    if (playheadFollowLocked) {
        applyPlayheadCenteredLayout();
    } else if (isPlaying) {
        applyPlayheadPlaybackLayout();
    } else if (opts.snapScroll) {
        applyPlayheadScrollIntoView();
    } else {
        applyPlayheadManualLayout();
    }
    updatePreviewRangeVisual();
    if (syncPickMode) scheduleRenderTimeline();
}

function updateAtomicClock(sec) {
    if (!atomicClock) return;
    let text = fmtTime(sec);
    if (programStartISO) {
        // Hora real de emisión = inicio del programa + offset de reproducción
        const absMs = new Date(programStartISO).getTime() + sec * 1000;
        const abs = new Date(absMs);
        text = `${fmtTime(sec)} · ${abs.toLocaleTimeString('es-CL')}`;
    }
    atomicClock.textContent = text;
}

function getPreviewOutSec() {
    return previewOutSec != null ? previewOutSec : totalDurationSec;
}

function animatePlayhead() {
    if (!isPlaying || !audioCtx) { rafId = null; return; }
    const elapsed = audioCtx.currentTime - playStartAudioTime;
    const outSec = getPreviewOutSec();
    playheadSec = Math.min(playStartOffset + elapsed, outSec);
    updatePlayhead();
    syncPlaybackToPlayhead();
    if (playheadSec >= outSec) {
        if (loopPlayback) {
            seekTransportToSec(previewInSec);
            rafId = requestAnimationFrame(animatePlayhead);
            return;
        }
        stopPlayback();
        return;
    }
    rafId = requestAnimationFrame(animatePlayhead);
}

function seekTo(sec) {
    const wasPlaying = isPlaying;
    if (wasPlaying) {
        seekTransportToSec(sec);
        return;
    }
    playheadSec = Math.max(0, Math.min(sec, totalDurationSec));
    updatePlayhead({ snapScroll: true });
}

// ============================================================
// TRANSPORTE
// ============================================================
function updatePlayPauseButton() {
    if (!playPauseBtn) return;
    if (isPlaying) {
        playPauseBtn.textContent = '⏸';
        playPauseBtn.title = 'Pausar';
        playPauseBtn.setAttribute('aria-label', 'Pausar');
        playPauseBtn.classList.add('active', 'is-playing');
    } else {
        playPauseBtn.textContent = '▶';
        playPauseBtn.title = 'Reproducir';
        playPauseBtn.setAttribute('aria-label', 'Reproducir');
        playPauseBtn.classList.remove('active', 'is-playing');
    }
}

function isPlayheadOverClip(clip, sec = playheadSec) {
    if (!clip?.audioBuffer || clip.isLiveRecording) return false;
    const trimDur = clipTrimDuration(clip);
    if (trimDur <= MIN_CLIP_TRIM_SEC) return false;
    return sec >= clip.startSec && sec < clip.startSec + trimDur;
}

function stopClipPlayback(clipId) {
    const nodes = clipActiveNodes.get(clipId);
    if (!nodes?.length) return;
    const when = audioCtx ? audioCtx.currentTime : 0;
    for (const node of nodes) {
        try {
            if (node instanceof AudioBufferSourceNode) node.stop(when);
            node.disconnect();
        } catch (_) { /* ya detenido */ }
    }
    clipActiveNodes.delete(clipId);
    playingClipIds.delete(clipId);
}

function stopAllClipPlayback() {
    for (const clipId of [...clipActiveNodes.keys()]) stopClipPlayback(clipId);
    playingClipIds.clear();
}

function stopActiveSources() {
    stopAllClipPlayback();
    if (!activeSources.length) return;
    const when = audioCtx ? audioCtx.currentTime : 0;
    for (const node of activeSources) {
        try {
            if (node instanceof AudioBufferSourceNode) node.stop(when);
            node.disconnect();
        } catch (_) { /* ya detenido o desconectado */ }
    }
    activeSources = [];
}

function startClipSourceAtPlayhead(clip, atSec) {
    if (!audioCtx || !clip.audioBuffer || !clipIsAudible(clip)) return;
    const trimStart = clip.trimStart ?? 0;
    const trimEnd = clip.trimEnd ?? clip.durationSec;
    const sourceDur = trimEnd - trimStart;
    const timelineDur = clipTrimDuration(clip);
    if (sourceDur <= 0 || timelineDur <= 0) return;

    const rate = getClipTempoRate(clip);
    const rel = atSec - clip.startSec;
    if (rel < 0 || rel >= timelineDur) return;

    const outSec = getPreviewOutSec();
    if (atSec >= outSec) return;

    stopClipPlayback(clip.id);

    let audioOffset = trimStart + rel * rate;

    const rhythmGroup = getRhythmSyncGroupAt(clip.trackId, atSec);
    if (rhythmGroup.length >= 2 && clip.bpmOriginal) {
        const ref = rhythmGroup[0];
        if (ref.id !== clip.id) {
            const nudge = playbackSourceNudgeForCompas(
                clip,
                ref,
                atSec,
                getClipTimelineStretch(clip),
                getClipTimelineStretch(ref),
                4
            );
            audioOffset = Math.max(trimStart, Math.min(trimEnd - 0.005, audioOffset + nudge));
        }
    }

    let timelinePlayDur = timelineDur - rel;
    const clipEnd = clip.startSec + timelineDur;
    if (clipEnd > outSec) timelinePlayDur = Math.min(timelinePlayDur, outSec - atSec);
    if (timelinePlayDur <= 0) return;

    let sourcePlayDur = timelinePlayDur * rate;
    const maxSource = trimEnd - audioOffset;
    sourcePlayDur = Math.min(sourcePlayDur, maxSource);
    timelinePlayDur = sourcePlayDur / rate;
    if (sourcePlayDur <= 0) return;

    const t0 = audioCtx.currentTime;
    const gainNode = audioCtx.createGain();
    const src = audioCtx.createBufferSource();
    src.buffer = clip.audioBuffer;
    src.playbackRate.value = rate;
    src.connect(gainNode);
    gainNode.connect(audioCtx.destination);

    scheduleClipGainEnvelope(gainNode, clip, rel, timelinePlayDur, t0);

    src.onended = () => {
        if (playingClipIds.has(clip.id)) stopClipPlayback(clip.id);
    };
    src.start(t0, audioOffset, sourcePlayDur);
    clipActiveNodes.set(clip.id, [src, gainNode]);
    playingClipIds.add(clip.id);
}

/** Solo reproduce clips cuyo tramo audible contiene el playhead (no adelanta ni trozos recortados). */
function syncPlaybackToPlayhead() {
    if (!isPlaying || !audioCtx) return;
    const sec = playheadSec;
    const jumped = lastPlayheadSyncSec == null
        || sec < lastPlayheadSyncSec - 0.03
        || Math.abs(sec - lastPlayheadSyncSec) > 0.35;

    if (jumped) {
        stopAllClipPlayback();
    }

    const shouldPlay = new Set();

    for (const clip of clips) {
        if (isPlayheadOverClip(clip, sec)) {
            shouldPlay.add(clip.id);
            if (!playingClipIds.has(clip.id)) {
                startClipSourceAtPlayhead(clip, sec);
            }
        }
    }

    for (const clipId of [...playingClipIds]) {
        if (!shouldPlay.has(clipId)) stopClipPlayback(clipId);
    }

    lastPlayheadSyncSec = sec;
}

/** Reinicia el motor de audio sin perder la posición (cambio de parlante / salida). */
async function restartTransportPlayback() {
    if (!isPlaying && !liveRecording) return;

    const gen = ++playbackGeneration;
    const sec = playheadSec;
    const keepFollow = playheadFollowLocked;

    stopActiveSources();
    lastPlayheadSyncSec = null;
    cancelAnimationFrame(rafId);
    rafId = null;
    isPlaying = false;
    playheadSec = sec;
    playheadFollowLocked = keepFollow;
    if (liveRecording) {
        liveRecording.freezePlayhead = sec;
    }
    updatePlayPauseButton();

    await startPlaybackFromGeneration(gen);
}

async function startPlayback() {
    if (isPlaying) return;
    const gen = ++playbackGeneration;
    await startPlaybackFromGeneration(gen);
}

/** Reproducción solo en esta sesión del navegador (no se sincroniza con otros editores conectados). */
async function startPlaybackFromGeneration(gen) {
    if (gen !== playbackGeneration) return;
    if (isPlaying) return;

    if (!audioCtx) audioCtx = new AudioContext();
    await applyEditorPlaybackSink(audioCtx);
    if (gen !== playbackGeneration) return;
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    if (gen !== playbackGeneration) return;

    const outSec = getPreviewOutSec();
    if (liveRecording) {
        playheadSec = Math.max(liveRecording.startSec, playheadSec);
        if (liveRecording.freezePlayhead != null) {
            playheadSec = liveRecording.freezePlayhead;
            liveRecording.freezePlayhead = null;
        }
        if (playheadSec >= outSec) playheadSec = liveRecording.startSec;
    } else {
        if (playheadSec < previewInSec) playheadSec = previewInSec;
        if (playheadSec >= outSec) playheadSec = previewInSec;
    }

    stopActiveSources();
    if (gen !== playbackGeneration) return;

    const t0 = audioCtx.currentTime + 0.05;

    if (gen !== playbackGeneration) {
        stopActiveSources();
        return;
    }

    playStartAudioTime = t0;
    playStartOffset    = playheadSec;
    isPlaying = true;
    lastPlayheadSyncSec = null;
    if (timelineScroll) lastTimelineScrollLeft = timelineScroll.scrollLeft;
    updatePlayPauseButton();
    stopBtn?.removeAttribute('disabled');
    syncPlaybackToPlayhead();
    rafId = requestAnimationFrame(animatePlayhead);
}

function stopPlayback() {
    playbackGeneration += 1;
    isPlaying = false;
    lastPlayheadSyncSec = null;
    if (liveRecording) {
        liveRecording.freezePlayhead = playheadSec;
    }
    cancelAnimationFrame(rafId);
    rafId = null;
    stopActiveSources();
    updatePlayPauseButton();
    stopPlayheadClock();
    updatePlayhead();
}

function stopPlayheadClock() {
    if (playheadClockRaf) cancelAnimationFrame(playheadClockRaf);
    playheadClockRaf = null;
    playheadClockAnchor = null;
}

/** Avanza el playhead sin reproducir audio (p. ej. durante grabación en franja). */
export function startPlayheadClock(fromSec = playheadSec) {
    stopPlayheadClock();
    const anchorSec = Math.max(0, fromSec);
    playheadClockAnchor = { wallMs: performance.now(), sec: anchorSec };
    const tick = () => {
        if (!playheadClockAnchor) return;
        const elapsed = (performance.now() - playheadClockAnchor.wallMs) / 1000;
        const outSec = getPreviewOutSec();
        playheadSec = Math.min(playheadClockAnchor.sec + elapsed, outSec);
        updatePlayhead();
        if (playheadSec >= outSec) {
            stopPlayheadClock();
            return;
        }
        playheadClockRaf = requestAnimationFrame(tick);
    };
    playheadClockRaf = requestAnimationFrame(tick);
}

export function isTransportPlaying() {
    return isPlaying;
}

function pausePlayback() {
    if (!isPlaying) { startPlayback(); return; }
    stopPlayback();
    // Mantiene playheadSec donde quedó
}

// ============================================================
// CARGA DESDE URL (Firebase Storage)
// ============================================================
function getPistaSegments(pistaVal) {
    const pista = typeof pistaVal === 'string' ? { url: pistaVal } : pistaVal;
    if (!pista) return [];
    if (Array.isArray(pista.segments) && pista.segments.length) {
        return pista.segments.filter((s) => s?.url);
    }
    if (pista.url) {
        return [{ url: pista.url, start_ms: pista.start_ms || 0, duration_ms: pista.duration_ms }];
    }
    return [];
}

function resolvePistaMeta(sourceId, pistaVal, locutores = []) {
    const pista = typeof pistaVal === 'string' ? { url: pistaVal, kind: 'mic' } : pistaVal;
    const isMusic = pista.kind === 'music' || sourceId.startsWith('music_');
    const locutorId = pista.locutor_id || (isMusic ? sourceId.replace(/^music_/, '') : sourceId);
    const locName = pista.nombre
        || locutores.find((l) => l.id === locutorId)?.nombre
        || locutorId;
    const trackId = isMusic ? `music_${locutorId}` : `mic_${locutorId}`;
    const label = isMusic ? `${locName} — Música` : `${locName} — Mic`;
    const kind = isMusic ? 'music' : 'mic';
    return { trackId, label, kind, locutorId };
}

export function initEditorStorageApp(app) {
    firebaseStorageApp = app || null;
}

async function ensureAudioContext() {
    if (!audioCtx) {
        audioCtx = new AudioContext();
        await applyEditorPlaybackSink(audioCtx);
    }
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    return audioCtx;
}

/** Convierte la respuesta de getBytes (Uint8Array, ArrayBuffer o Blob) a ArrayBuffer. */
async function storagePayloadToArrayBuffer(payload) {
    if (!payload) return null;
    if (payload instanceof ArrayBuffer) return payload;
    if (payload instanceof Uint8Array) {
        return payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
    }
    if (typeof Blob !== 'undefined' && payload instanceof Blob) {
        return payload.arrayBuffer();
    }
    if (ArrayBuffer.isView(payload)) {
        const u8 = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
        return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
    }
    return null;
}

async function decodeToAudioBuffer(arrayBuf, label) {
    const ctx = await ensureAudioContext();
    const buf = await storagePayloadToArrayBuffer(arrayBuf);
    if (!buf || !buf.byteLength) return null;
    try {
        return await ctx.decodeAudioData(buf.slice(0));
    } catch (decodeErr) {
        console.warn(`[editor] No se pudo decodificar ${label}:`, decodeErr.message);
        return null;
    }
}

function isLocalDevHost() {
    const h = window.location.hostname;
    return h === 'localhost' || h === '127.0.0.1';
}

/** Base del API de audio en local: vacío si la app y el backend comparten origen (:5001). */
function resolveLocalStorageApiBase() {
    if (!isLocalDevHost()) return '';
    const override = window.__STORAGE_API_BASE__ || window.__API_BASE__;
    if (override) return String(override).replace(/\/$/, '');
    const port = window.location.port || (window.location.protocol === 'https:' ? '443' : '80');
    if (port === '5001' || port === '') return '';
    return 'http://localhost:5001';
}

function normalizeStoragePathForFetch(storagePath) {
    if (!storagePath) return '';
    let p = String(storagePath).trim();
    if (p.startsWith('gs://')) {
        const m = p.match(/\.googleapis\.com\/[^/]+\/(.+)$/i) || p.match(/gs:\/\/[^/]+\/(.+)$/);
        if (m) p = m[1];
    }
    try {
        for (let i = 0; i < 3 && /%[0-9a-f]{2}/i.test(p); i++) {
            p = decodeURIComponent(p);
        }
    } catch (_) { /* mantener p */ }
    return p.replace(/^\/+/, '');
}

async function fetchAudioBufferViaApiProxy(storagePath, label) {
    const pathNorm = normalizeStoragePathForFetch(storagePath);
    if (!pathNorm || !isLocalDevHost()) return null;
    try {
        const q = new URLSearchParams({ path: pathNorm });
        const apiBase = resolveLocalStorageApiBase();
        const apiUrl = `${apiBase}/api/storage-audio?${q.toString()}`;
        const res = await fetchWithTimeout(apiUrl, {}, label);
        if (!res.ok) {
            let detail = '';
            try {
                const j = await res.json();
                detail = j?.message ? `: ${j.message}` : '';
            } catch (_) { /* no json */ }
            throw new Error(`HTTP ${res.status}${detail}`);
        }
        const arrayBuf = await res.arrayBuffer();
        return decodeToAudioBuffer(arrayBuf, label);
    } catch (err) {
        const port = window.location.port || '80';
        const apiBase = resolveLocalStorageApiBase();
        let hint = '';
        if (String(err.message).includes('404') && !apiBase && port !== '5001') {
            hint = ` — la app está en :${port} sin API; usa http://localhost:5001 o ejecuta «npm start»`;
        } else if (String(err.message).includes('404')) {
            hint = ' — archivo no encontrado en Storage o ejecuta «npm start» (puerto 5001)';
        } else if (String(err.message).includes('400')) {
            hint = ' — ruta no permitida; reinicia emuladores o usa npm start';
        } else if (apiBase && String(err.message).includes('Failed to fetch')) {
            hint = ` — CORS o backend: reinicia «npm start» en :5001, o abre el editor en http://localhost:5001`;
        }
        console.warn(`[editor] proxy API (${label}):`, err.message + hint);
        return null;
    }
}

async function fetchAudioBufferViaDownloadUrl(storagePath, label) {
    if (!firebaseStorageApp || !storagePath) return null;
    try {
        const storage = getStorage(firebaseStorageApp);
        const url = await getDownloadURL(ref(storage, storagePath));
        const res = await fetchWithTimeout(url, { mode: 'cors', cache: 'no-store' }, label);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return decodeToAudioBuffer(await res.arrayBuffer(), label);
    } catch (err) {
        console.warn(`[editor] downloadURL (${label}):`, err.message);
        return null;
    }
}

async function fetchAudioBufferViaFirebaseBytes(pathNorm, label) {
    if (!firebaseStorageApp || !pathNorm) return null;
    try {
        const storage = getStorage(firebaseStorageApp);
        const payload = await Promise.race([
            getBytes(ref(storage, pathNorm)),
            new Promise((_, reject) => {
                setTimeout(
                    () => reject(new Error(`Tiempo agotado Storage (${label})`)),
                    AUDIO_FETCH_TIMEOUT_MS
                );
            })
        ]);
        return decodeToAudioBuffer(payload, label);
    } catch (err) {
        console.warn(`[editor] Storage getBytes (${label}):`, err.message);
        return null;
    }
}

async function fetchAudioBufferFromStoragePath(storagePath, label) {
    const pathNorm = normalizeStoragePathForFetch(storagePath);
    if (!pathNorm) return null;

    // SDK primero: evita CORS :5500 → :5001 cuando Live Server y npm start van separados
    const viaSdk = await fetchAudioBufferViaFirebaseBytes(pathNorm, label);
    if (viaSdk) return viaSdk;

    if (isLocalDevHost()) {
        const viaProxy = await fetchAudioBufferViaApiProxy(pathNorm, label);
        if (viaProxy) return viaProxy;
    }

    const viaUrl = await fetchAudioBufferViaDownloadUrl(pathNorm, label);
    return viaUrl;
}

async function fetchAudioBuffer(url, label, storagePath = null) {
    await ensureAudioContext();

    if (storagePath) {
        const fromStorage = await fetchAudioBufferFromStoragePath(storagePath, label);
        if (fromStorage) return fromStorage;
    }

    if (!url) return null;

    try {
        const res = await fetchWithTimeout(url, { mode: 'cors', cache: 'no-store' }, label);
        if (!res.ok) throw new Error(`HTTP ${res.status} al cargar ${label}`);
        const arrayBuf = await res.arrayBuffer();
        return decodeToAudioBuffer(arrayBuf, label);
    } catch (fetchErr) {
        if (storagePath && !isLocalDevHost() && !String(fetchErr.message).includes('404')) {
            const retry = await fetchAudioBufferFromStoragePath(storagePath, label);
            if (retry) return retry;
        }
        console.warn(`[editor] fetch (${label}):`, fetchErr.message);
        return null;
    }
}

async function loadClipFromUrl(url, trackId, label, kind, startSec = 0, storagePath = null) {
    const audioBuf = await fetchAudioBuffer(url, label, storagePath);
    pushClipFromTrozo({
        trackId,
        label,
        kind,
        audioBuf,
        trozo: {
            id: `clip_${trackId}_${startSec}_${Date.now()}`,
            startSec,
            trimStart: 0,
            trimEnd: audioBuf?.duration ?? 0,
            volumePoints: [{ t: 0, gain: 1 }, { t: 1, gain: 1 }]
        }
    });
}

async function loadGrafemaClips(grafema, trackId, label, kind) {
    const hasAudio = grafema?.audio_url || grafema?.storage_path
        || grafema?.trozos?.some((t) => t.audio_url || t.storage_path);
    if (!hasAudio) return;

    const trozos = Array.isArray(grafema.trozos) && grafema.trozos.length
        ? [...grafema.trozos].sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0))
        : [{
            id: `clip_${trackId}_0`,
            orden: 0,
            startSec: 0,
            trimStart: 0,
            trimEnd: null,
            pergamino_inicio_ms: 0,
            pergamino_fin_ms: 0,
            audio_url: grafema.audio_url,
            storage_path: grafema.storage_path
        }];

    for (const tz of trozos) {
        const url = tz.audio_url || grafema.audio_url || null;
        const path = tz.storage_path || grafema.storage_path || null;
        if (!url && !path) continue;
        const audioBuf = await fetchAudioBuffer(url, label, path);
            pushClipFromTrozo({
            trackId,
            label,
            kind,
            grafemaId: grafema.id,
            audioBuf,
            trozo: tz,
            stackOrder: tz.stackOrder ?? tz.orden ?? undefined
        });
    }
    const legacyOrig = grafema?.bpm_original != null
        ? normalizeGrafemaBpm(grafema.bpm_original)
        : null;
    if (legacyOrig != null) {
        clips.forEach((c) => {
            if (c.trackId !== trackId || c.bpmOriginal != null) return;
            c.bpmOriginal = legacyOrig;
            c.bpmTarget = grafema.bpm_target != null
                ? normalizeGrafemaBpm(grafema.bpm_target)
                : null;
        });
    }
}

function buildTrackDefsFromGrafemas(grafemasLocutor, locutores, addedTracks) {
    for (const [locutorId, branch] of Object.entries(grafemasLocutor || {})) {
        const locName = locutores.find((l) => l.id === locutorId)?.nombre || locutorId;
        for (const gf of branch.grafemas || []) {
            const trackId = buildTrackId(locutorId, gf.id, gf.kind || 'mic');
            if (addedTracks.has(trackId)) continue;
            addedTracks.add(trackId);
            const isPrincipal = gf.id === PRINCIPAL_GRAFEMA_ID;
            trackDefs.push({
                id: trackId,
                label: gf.nombre || (isPrincipal ? `${locName} — Pergamino` : `${locName} — Espectrograma`),
                kind: gf.kind || 'mic',
                locutorId,
                grafemaId: gf.id,
                grafemaTipo: gf.tipo || (isPrincipal ? 'principal' : 'anadido')
            });
        }
    }
}

// ============================================================
// API PÚBLICA
// ============================================================

/** Muestra u oculta el spinner del espacio de trabajo. */
export function setWorkspaceLoading(visible, message) {
    if (editorWorkspace) editorWorkspace.classList.toggle('is-loading', !!visible);
    if (!loadingOverlay) return;
    if (visible) {
        if (message && loadingMessageEl) loadingMessageEl.textContent = message;
        loadingOverlay.hidden = false;
        loadingOverlay.setAttribute('aria-hidden', 'false');
    } else {
        loadingOverlay.hidden = true;
        loadingOverlay.setAttribute('aria-hidden', 'true');
    }
}

/** Garantiza que el workspace del editor esté visible (panel de carga / modales). */
export function ensureEditorUiReady() {
    if (editorMain) editorMain.style.display = 'flex';
    if (loadPanel) loadPanel.style.display = 'none';
    document.querySelectorAll('.editor-modal').forEach((el) => {
        el.hidden = true;
    });
    initEditorBpmUi();
}

export function initEditorBpmUi() {
    initEditorBpmModule({
        getClips: () => clips,
        getClipById: (id) => clips.find((c) => c.id === id),
        clipBelongsToMyPergamino,
        setClipBpm,
        setClipBeatAnchor,
        setClipProBeatGrid,
        syncClipBeatGrid,
        setClipRhythmOnsets,
        syncClipRhythmToReference,
        recordEditBeforeChange,
        commitEdit,
        setStatus,
        hideEditorContextMenus,
        refreshClipDisplay,
        getLaneRhythmRefAbove: (clip) =>
            clip ? getLaneRhythmRefClip(clip, 'above') : null,
        enterBeatgridEdit: (clipId) => { void enterInlineBeatgridEdit(clipId); },
        isBeatgridEditing: (clipId) => beatgridEditClipId === clipId,
        getIsPlaying: () => isPlaying,
        syncPlaybackToPlayhead,
        isEditorReadOnly: () => editorReadOnly,
        updateClipContextMenuBpmAction
    });
}

/** Vacía timeline y detiene reproducción (al cambiar de capítulo). */
export function resetEditor() {
    stopPlayback();
    clearEditorHistory();
    updateUndoRedoUi();
    clips = [];
    trackDefs = [];
    grafemaAudible.clear();
    clipClipboard = null;
    lastPergaminoTrackId = null;
    timelineMarcas = [];
    programStartISO = null;
    totalDurationSec = 60;
    viewportBpm = DEFAULT_GRAFEMA_BPM;
    selectedClipId = null;
    playheadSec = 0;
    previewInSec = 0;
    previewOutSec = null;
    volumeEditClipId = null;
    beatgridEditClipId = null;
    if (playheadLine) playheadLine.style.display = 'none';
    renderTrackLabels();
    renderTimeline();
    updateAtomicClock(0);
}

/** Pantalla inicial del editor sin capítulo cargado. */
export function initEditorEmpty() {
    resetEditor();
    setEditorReadOnly(false);
    setWorkspaceLoading(false);
    ensureEditorUiReady();
    setStatus('Pulsa «Cargar capítulo» para abrir un proyecto.');
}

/**
 * Inicializar editor con datos del capítulo desde Firebase.
 * @param {Object} opts
 * @param {string}  opts.audioUrl           - URL mezcla ya publicada (tras 50%+1)
 * @param {string}  opts.referenceAudioUrl - Referencia de grabación (no se mezcla al publicar)
 * @param {Object}  opts.pistas        - { [sourceId]: { url, kind, nombre, locutor_id } | string }
 * @param {Array}   opts.marcas        - audio_marcas del capítulo
 * @param {Array}   opts.locutores     - locutores_activos del capítulo: [{ id, nombre, roles }]
 * @param {string}  opts.inicioISO     - capData.inicio (ISO string del inicio de grabación)
 */
function buildChapterTrackDefs({
    audioUrl,
    referenceAudioUrl,
    pistas,
    grafemasLocutor,
    locutores
}) {
    const defs = [];
    const addedTracks = new Set();
    const locList = normalizeLocutoresList(locutores);

    if (audioUrl) {
        defs.push({ id: 'mix', label: 'Mezcla final (al aire)', kind: 'mix', locutorId: null });
        addedTracks.add('mix');
    } else if (referenceAudioUrl) {
        defs.push({
            id: 'mix_ref',
            label: 'Referencia grabación (no publicada)',
            kind: 'mix',
            locutorId: null
        });
        addedTracks.add('mix_ref');
    }

    const useGrafemas = grafemasLocutor && Object.keys(grafemasLocutor).length;
    if (useGrafemas) {
        for (const [locutorId, branch] of Object.entries(grafemasLocutor)) {
            const locName = locList.find((l) => l.id === locutorId)?.nombre || locutorId;
            for (const gf of branch.grafemas || []) {
                const trackId = buildTrackId(locutorId, gf.id, gf.kind || 'mic');
                if (addedTracks.has(trackId)) continue;
                addedTracks.add(trackId);
                const isPrincipal = gf.id === PRINCIPAL_GRAFEMA_ID;
                defs.push({
                    id: trackId,
                    label: gf.nombre || (isPrincipal ? `${locName} — Pergamino` : `${locName} — Espectrograma`),
                    kind: gf.kind || 'mic',
                    locutorId,
                    grafemaId: gf.id,
                    grafemaTipo: gf.tipo || (isPrincipal ? 'principal' : 'anadido')
                });
            }
        }
    } else {
        for (const [sourceId, pistaVal] of Object.entries(pistas)) {
            const segments = getPistaSegments(pistaVal);
            if (!segments.length) continue;
            const { trackId, label, kind, locutorId } = resolvePistaMeta(sourceId, pistaVal, locList);
            if (addedTracks.has(trackId)) continue;
            addedTracks.add(trackId);
            defs.push({
                id: trackId,
                label,
                kind,
                locutorId,
                grafemaId: PRINCIPAL_GRAFEMA_ID,
                grafemaTipo: 'principal'
            });
        }
    }

    const locsForEmptyTracks = locList.length > 24 ? locList.slice(0, 24) : locList;
    locsForEmptyTracks.forEach((loc) => {
        const trackId = buildTrackId(loc.id, PRINCIPAL_GRAFEMA_ID, 'mic');
        if (!addedTracks.has(trackId)) {
            defs.push({
                id: trackId,
                label: `${loc.nombre} — Pergamino`,
                kind: 'mic',
                locutorId: loc.id,
                grafemaId: PRINCIPAL_GRAFEMA_ID,
                grafemaTipo: 'principal'
            });
            addedTracks.add(trackId);
        }
    });

    const kindOrder = { mix: 0, mic: 1, music: 2 };
    defs.sort((a, b) => {
        const oa = kindOrder[a.kind] ?? 9;
        const ob = kindOrder[b.kind] ?? 9;
        if (oa !== ob) return oa - ob;
        if (a.locutorId !== b.locutorId) {
            return String(a.locutorId || '').localeCompare(String(b.locutorId || ''));
        }
        return String(a.grafemaId || '').localeCompare(String(b.grafemaId || ''));
    });
    return { defs, useGrafemas };
}

/** Limita descargas/decodificaciones simultáneas para no bloquear el navegador. */
async function runChapterAudioLoaders(loaders, poolSize = 2, onProgress) {
    if (!loaders.length) return;
    let idx = 0;
    let done = 0;
    const total = loaders.length;
    const n = Math.min(Math.max(1, poolSize), loaders.length);
    const report = () => {
        if (onProgress) onProgress(done, total);
    };
    report();
    await Promise.all(
        Array.from({ length: n }, async () => {
            while (idx < loaders.length) {
                const i = idx++;
                try {
                    await loaders[i];
                } catch (_) {}
                done += 1;
                report();
            }
        })
    );
}

function collectChapterAudioLoaders({
    audioUrl,
    referenceAudioUrl,
    pistas,
    grafemasLocutor,
    locutores,
    useGrafemas
}) {
    const loaders = [];
    if (audioUrl) {
        loaders.push(loadClipFromUrl(audioUrl, 'mix', 'Mezcla final (al aire)', 'mix').catch((e) => {
            console.warn('mezcla:', e.message);
        }));
    } else if (referenceAudioUrl) {
        loaders.push(loadClipFromUrl(referenceAudioUrl, 'mix_ref', 'Referencia', 'mix').catch((e) => {
            console.warn('referencia:', e.message);
        }));
    }
    if (useGrafemas) {
        for (const [locutorId, branch] of Object.entries(grafemasLocutor)) {
            for (const gf of branch.grafemas || []) {
                const trackId = buildTrackId(locutorId, gf.id, gf.kind || 'mic');
                const label = gf.nombre || trackId;
                loaders.push(
                    loadGrafemaClips(gf, trackId, label, gf.kind || 'mic').catch((e) => {
                        console.warn(`grafema ${trackId}:`, e.message);
                    })
                );
            }
        }
    } else {
        for (const [sourceId, pistaVal] of Object.entries(pistas)) {
            const segments = getPistaSegments(pistaVal);
            if (!segments.length) continue;
            const { trackId, label, kind } = resolvePistaMeta(sourceId, pistaVal, locutores);
            segments.forEach((seg, idx) => {
                const startSec = (seg.start_ms || 0) / 1000;
                loaders.push(
                    loadClipFromUrl(seg.url, trackId, `${label} #${idx + 1}`, kind, startSec).catch((e) => {
                        console.warn(`stem ${trackId}@${startSec}s:`, e.message);
                    })
                );
            });
        }
    }
    return loaders;
}

export async function initEditorFromChapter({
    audioUrl = null,
    referenceAudioUrl = null,
    pistas = {},
    grafemasLocutor = null,
    marcas = [],
    locutores = [],
    inicioISO = null,
    readOnly = false,
    timelineDurationSec = null,
    viewportBpm: viewportBpmCap = null
}, { refresh = false, deferAudioLoad = false } = {}) {
    const savedPlayhead = playheadSec;
    const savedPreviewIn = previewInSec;
    const savedPreviewOut = previewOutSec;
    const savedPergaminoDuration = (
        typeof timelineDurationSec === 'number' && timelineDurationSec >= 10
    ) ? Math.floor(timelineDurationSec) : null;

    try {
        if (refresh) {
            stopPlayback();
            clips = [];
            trackDefs = [];
        } else {
            resetEditor();
        }

        setEditorReadOnly(readOnly);
        timelineMarcas = Array.isArray(marcas) ? marcas.slice() : [];
        programStartISO = inicioISO || null;
        totalDurationSec = 60;
        if (!refresh) {
            viewportBpm = DEFAULT_GRAFEMA_BPM;
        }

        ensureEditorUiReady();
        setWorkspaceLoading(
            true,
            refresh ? 'Actualizando espacio de trabajo…' : 'Preparando espacio de trabajo…'
        );
        setStatus('Preparando timeline…');

        const { defs, useGrafemas } = buildChapterTrackDefs({
            audioUrl,
            referenceAudioUrl,
            pistas,
            grafemasLocutor,
            locutores
        });
        trackDefs = defs;

        if (timelineMarcas.length) {
            const lastMs = Math.max(...timelineMarcas.map((m) => m.ms || 0));
            totalDurationSec = Math.max(totalDurationSec, lastMs / 1000 + 30);
        }
        if (savedPergaminoDuration != null) {
            totalDurationSec = Math.max(totalDurationSec, savedPergaminoDuration);
            syncTimelineDurationInput();
        }

        if (refresh) {
            playheadSec = savedPlayhead;
            previewInSec = savedPreviewIn;
            previewOutSec = savedPreviewOut;
            if (playheadLine) playheadLine.style.display = 'block';
        }

        renderTrackLabels();
        scheduleRenderTimeline();

        const loaders = collectChapterAudioLoaders({
            audioUrl,
            referenceAudioUrl,
            pistas,
            grafemasLocutor,
            locutores,
            useGrafemas
        });

        fitToScreen();
        initPreviewMarkers();
        updateAtomicClock(playheadSec);

        const refreshAfterAudioLoad = () => {
            if (savedPergaminoDuration != null) {
                applyTimelineDurationSec(savedPergaminoDuration, { announce: false });
            }
            fitToScreen();
            renderTrackLabels();
            scheduleRenderTimeline();
            updatePlayhead();
            syncTimelineDurationInput();
            const loaded = clips.filter((c) => c.audioBuffer).length;
            setStatus(`${loaded} trozo(s) · ${trackDefs.length} espectrogramas · ${fmtTime(totalDurationSec)}`);
            seedChapterEditorHistory();
        };

        if (deferAudioLoad) {
            setWorkspaceLoading(false);
            setStatus(`${trackDefs.length} espectrograma(s) · audio al pulsar Cargar o al reproducir`);
            refreshAfterAudioLoad();
        } else if (!loaders.length) {
            setWorkspaceLoading(false);
            refreshAfterAudioLoad();
        } else {
            setWorkspaceLoading(true, 'Cargando audio desde Firebase…');
            setStatus(refresh ? 'Actualizando audio…' : 'Cargando audio…');
            try {
                await runChapterAudioLoaders(loaders, 2, (done, total) => {
                    setWorkspaceLoading(true, `Cargando audio (${done}/${total})…`);
                });
            } finally {
                setWorkspaceLoading(false);
            }
            refreshAfterAudioLoad();
        }
    } catch (err) {
        console.error('[editor] initEditorFromChapter:', err);
        setStatus(`Error al cargar editor: ${err.message}`);
    } finally {
        setWorkspaceLoading(false);
        ensureEditorUiReady();
    }
}

export async function reloadGrafemasInEditor(opts) {
    await initEditorFromChapter(opts, { refresh: true });
}

/** Exponer la función de carga individual para usos externos */
export async function loadClipFromUrlPublic(url, trackId, label, kind, startSec = 0, storagePath = null) {
    return loadClipFromUrl(url, trackId, label, kind, startSec, storagePath);
}

export async function loadGrafemaFromCapPublic(grafema, trackId, label, kind) {
    await loadGrafemaClips(grafema, trackId, label, kind);
    renderTrackLabels();
    scheduleRenderTimeline();
}

/** Retorna los datos de edición (recortes, posiciones) para guardar en Firestore */
export function getEditorTimeline() {
    return clips.map((c) => ({
        clipId:    c.id,
        trackId:   c.trackId,
        grafemaId: c.grafemaId || parseTrackGrafema(c.trackId).grafemaId,
        label:     c.label,
        kind:      c.kind,
        startSec:  c.startSec,
        trimStart: c.trimStart || 0,
        trimEnd:   c.trimEnd   ?? c.durationSec,
        durationSec: c.durationSec,
        volumePoints: c.volumePoints || null,
        bpmOriginal: c.bpmOriginal ?? null,
        bpmTarget: c.bpmTarget ?? null
    }));
}

/** Solo extractos por locutor (la mezcla oficial se arma al publicar con 50%+1). */
export function getClipsForBounce() {
    return clips.filter(
        (c) => c.audioBuffer && c.trackId !== 'mix' && c.trackId !== 'mix_ref'
    );
}

export function getTimelineDurationSec() {
    return totalDurationSec;
}

export async function exportEditedMixWav() {
    const bounceClips = getClipsForBounce().filter((c) => c.audioBuffer);
    if (!bounceClips.length) throw new Error('No hay audio cargado para exportar.');
    const { bounceTimelineToBuffer, audioBufferToWavBlob } = await import('./editorMix.js');
    const buf = await bounceTimelineToBuffer(bounceClips, totalDurationSec, {
        includeMix: false
    });
    return audioBufferToWavBlob(buf);
}

export function setEditorReadOnly(locked) {
    editorReadOnly = !!locked;
    document.body.classList.toggle('editor-readonly', editorReadOnly);
    if (timelineDurationInput) timelineDurationInput.disabled = editorReadOnly;
}

export function setMyLocutorId(id) {
    myLocutorId = id || null;
}

/** Contexto del historial local (por capítulo y navegador). */
export function initEditorHistoryContext({
    programId = null,
    capId = null,
    myEmail = '',
    myName = ''
} = {}) {
    initEditorHistory({
        getMyLocutorId: () => myLocutorId,
        myEmail,
        myName,
        programId,
        capId
    });
}

export function getEditorHistoryLength() {
    return getHistoryLength();
}

export function getMyLocutorId() {
    return myLocutorId;
}

export function getPlayheadSec() {
    return playheadSec;
}

export async function startTransportPlayback() {
    return startPlayback();
}

export function stopTransportPlayback() {
    stopPlayback();
}

/** Reaplica salida de audio si ya hay un AudioContext abierto. */
export async function refreshEditorPlaybackSink() {
    if (audioCtx) await applyEditorPlaybackSink(audioCtx);
}

function previewRangeSecAtClientX(clientX) {
    const rect = previewRangeBar?.querySelector('.preview-range-track')?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || totalDurationSec <= 0) return null;
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return pct * totalDurationSec;
}

/** Clic en la barra de escucha: mueve el playhead y centra el viewport en ese instante. */
function seekFromPreviewRangeTrack(clientX) {
    const sec = previewRangeSecAtClientX(clientX);
    if (sec == null) return;
    if (isPlaying) {
        seekTransportToSec(sec);
        return;
    }
    playheadSec = sec;
    if (playheadFollowLocked) {
        updatePlayhead();
    } else {
        applyTimelineViewAnchorSec(sec);
        updatePlayhead();
    }
    setStatus(`Timeline: ${fmtTime(sec)}`);
}

function updatePreviewRangeVisual() {
    if (!previewRangeBar || totalDurationSec <= 0) return;
    const out = getPreviewOutSec();
    const leftPct = (previewInSec / totalDurationSec) * 100;
    const widthPct = ((out - previewInSec) / totalDurationSec) * 100;
    if (previewRangeFill) {
        previewRangeFill.style.left = `${leftPct}%`;
        previewRangeFill.style.width = `${Math.max(0, widthPct)}%`;
    }
    if (previewMarkerIn) previewMarkerIn.style.left = `${leftPct}%`;
    if (previewMarkerOut) previewMarkerOut.style.left = `${(out / totalDurationSec) * 100}%`;
    if (previewPlayheadMarker) {
        const playPct = Math.max(0, Math.min(100, (playheadSec / totalDurationSec) * 100));
        previewPlayheadMarker.style.left = `${playPct}%`;
        const playheadVisible = !playheadLine || playheadLine.style.display !== 'none';
        previewPlayheadMarker.hidden = !playheadVisible;
        previewPlayheadMarker.title = `Reproducción: ${fmtTime(playheadSec)}`;
    }
    updateRulerPlaybackMarkers();
}

function initPreviewMarkers() {
    initTimelineDurationInput();
    previewOutSec = null;
    previewInSec = 0;
    updatePreviewRangeVisual();
    const dragMarker = (marker, isOut) => {
        if (!previewRangeBar) return;
        let dragging = false;
        marker.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            dragging = true;
            marker.setPointerCapture(e.pointerId);
        });
        marker.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            const rect = previewRangeBar.querySelector('.preview-range-track')?.getBoundingClientRect();
            if (!rect) return;
            const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            const sec = pct * totalDurationSec;
            if (isOut) {
                previewOutSec = Math.max(previewInSec + 0.5, sec);
            } else {
                previewInSec = Math.min(sec, (previewOutSec ?? totalDurationSec) - 0.5);
            }
            updatePreviewRangeVisual();
        });
        marker.addEventListener('pointerup', () => { dragging = false; });
    };
    if (previewMarkerIn) dragMarker(previewMarkerIn, false);
    if (previewMarkerOut) dragMarker(previewMarkerOut, true);

    const previewTrack = previewRangeBar?.querySelector('.preview-range-track');
    if (previewTrack) {
        let trackTap = null;
        previewTrack.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || e.target.closest('.preview-marker')) return;
            trackTap = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
        });
        previewTrack.addEventListener('pointerup', (e) => {
            if (!trackTap || trackTap.pointerId !== e.pointerId) return;
            if (e.target.closest('.preview-marker')) {
                trackTap = null;
                return;
            }
            const moved = Math.hypot(e.clientX - trackTap.x, e.clientY - trackTap.y) > 4;
            trackTap = null;
            if (moved) return;
            seekFromPreviewRangeTrack(e.clientX);
        });
        previewTrack.addEventListener('pointercancel', () => { trackTap = null; });
    }
}

function enterInlineVolumeEdit(clipId) {
    const clip = clips.find((c) => c.id === clipId);
    if (!clip || editorReadOnly) return;
    if (beatgridEditClipId) exitInlineBeatgridEdit(false);
    if (volumeEditClipId && volumeEditClipId !== clipId) {
        exitInlineVolumeEdit(false);
    }
    if (volumeEditClipId === clipId) return;
    recordEditBeforeChange();
    volumeEditClipId = clipId;
    selectedClipId = clipId;
    pausePlayheadFollowDuringEdit();
    renderTimeline();
    setStatus(
        'Volumen: abajo 0 %, arriba 120 % (+20 %). Arrastra puntos; doble clic en un punto intermedio lo elimina.'
    );
}

function exitInlineVolumeEdit(apply) {
    if (!volumeEditClipId) return;
    if (!apply && canUndo()) {
        performUndo();
    } else if (apply) {
        commitEdit({ label: 'Volumen del segmento' });
    }
    volumeEditClipId = null;
    renderTimeline();
    setStatus(
        apply ? 'Automación de volumen guardada.' : 'Edición de volumen cancelada.'
    );
}

async function enterInlineBeatgridEdit(clipId) {
    let clip = clips.find((c) => c.id === clipId);
    if (!clip || editorReadOnly || !clipBelongsToMyPergamino(clip)) return;
    if (volumeEditClipId) exitInlineVolumeEdit(false);
    if (beatgridEditClipId && beatgridEditClipId !== clipId) {
        exitInlineBeatgridEdit(false);
    }
    if (beatgridEditClipId === clipId) return;

    if (clip.bpmOriginal == null) {
        setStatus('Detectando BPM para el beatgrid…');
        await scanClipBpm(clipId);
        clip = clips.find((c) => c.id === clipId);
    }
    if (!clip?.bpmOriginal) {
        setStatus('Escanea el BPM del segmento antes de ajustar el beatgrid.');
        return;
    }

    recordEditBeforeChange();
    ensureClipRhythmOnsets(clip);
    if (!clip.proBeatGrid && clip.beatAnchorSec == null && clip.rhythmOnsetsSec.length) {
        realignClipBeatgridToCompas(clip);
        syncClipBeatGrid(clip.id);
    }
    beatgridEditClipId = clipId;
    selectedClipId = clipId;
    pausePlayheadFollowDuringEdit();
    renderTimeline();
    setStatus(
        'Beat grid (estilo DJ): arrastra el triángulo rojo (downbeat). L = bloquear. Aceptar guarda la corrección.'
    );
}

function exitInlineBeatgridEdit(apply) {
    if (!beatgridEditClipId) return;
    if (!apply && canUndo()) {
        performUndo();
    } else if (apply) {
        commitEdit({ label: 'Beatgrid del segmento' });
    }
    beatgridEditClipId = null;
    renderTimeline();
    setStatus(
        apply ? 'Beatgrid guardado.' : 'Edición de beatgrid cancelada.'
    );
}

function bindClipBeatgridInteraction(canvas, clip) {
    if (canvas.dataset.beatgridBound === '1') return;
    canvas.dataset.beatgridBound = '1';

    let dragAnchor = false;
    let moved = false;
    let rafPending = false;

    const redraw = () => {
        if (rafPending) return;
        rafPending = true;
        requestAnimationFrame(() => {
            rafPending = false;
            const el = findClipEl(clip);
            const wf = el?.querySelector('.clip-waveform');
            if (wf && clip.audioBuffer) scheduleClipWaveform(wf, clip);
        });
    };

    const gridContext = () => {
        const trimStart = clip.trimStart ?? 0;
        const trimEnd = clip.trimEnd ?? clip.durationSec;
        const trimDur = Math.max(0, trimEnd - trimStart);
        const tempoRate = getClipTempoRate(clip);
        const sourceSpanSec = getWaveformSourceSpanSec(trimDur, tempoRate);
        const w = canvas.width;
        const onsets = ensureClipRhythmOnsets(clip);
        const grid = buildStraightBeatgrid(clip, onsets);
        return { trimStart, trimEnd, trimDur, sourceSpanSec, w, grid, onsets };
    };

    canvas.addEventListener('pointerdown', (e) => {
        if (clip.id !== beatgridEditClipId || editorReadOnly || e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        timelineTapCandidate = null;
        moved = false;
        const { x } = canvasPointerXY(e, canvas);
        const { trimStart, sourceSpanSec, w, grid } = gridContext();
        const hit = findBeatAnchorNearCanvasX(
            x,
            grid,
            trimStart,
            sourceSpanSec,
            w,
            14,
            clip.bpmOriginal ?? 120
        );
        dragAnchor = hit?.hit === 'anchor' && !clip.beatGridLocked;
        canvas.setPointerCapture(e.pointerId);
    });

    canvas.addEventListener('pointermove', (e) => {
        if (!dragAnchor || clip.id !== beatgridEditClipId || clip.beatGridLocked) return;
        moved = true;
        const { x } = canvasPointerXY(e, canvas);
        const { trimStart, sourceSpanSec, w, onsets } = gridContext();
        const sec = canvasXToSourceSec(x, trimStart, sourceSpanSec, w);
        setClipBeatAnchor(clip.id, snapAnchorFromSourceSec(clip, sec, onsets));
        redraw();
    });

    const finishPointer = (e) => {
        if (clip.id !== beatgridEditClipId) return;
        try {
            if (canvas.hasPointerCapture(e.pointerId)) {
                canvas.releasePointerCapture(e.pointerId);
            }
        } catch (_) { /* ignore */ }
        if (!dragAnchor && !moved && !clip.beatGridLocked) {
            const { x } = canvasPointerXY(e, canvas);
            const { trimStart, sourceSpanSec, w, onsets } = gridContext();
            const sec = canvasXToSourceSec(x, trimStart, sourceSpanSec, w);
            setClipBeatAnchor(clip.id, snapAnchorFromSourceSec(clip, sec, onsets));
            redraw();
        }
        dragAnchor = false;
        moved = false;
    };

    canvas.addEventListener('pointerup', finishPointer);
    canvas.addEventListener('pointercancel', finishPointer);
}

function canvasPointerXY(e, canvas) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
        x: (e.clientX - rect.left) * scaleX,
        y: (e.clientY - rect.top) * scaleY
    };
}

function hitVolumePointIndex(clip, x, y, w, h, radius = 12) {
    const pts = ensureVolumePoints(clip);
    for (let i = 0; i < pts.length; i++) {
        const px = pts[i].t * w;
        const py = gainToY(pts[i].gain, h);
        if (Math.hypot(x - px, y - py) <= radius) return i;
    }
    return -1;
}

function constrainVolumePointDrag(clip, index, tNorm, gain) {
    const pts = sortedVolumePoints(ensureVolumePoints(clip));
    const last = pts.length - 1;
    let nt = tNorm;
    const ng = snapGainValue(gain);
    if (index === 0) {
        nt = 0;
    } else if (index === last) {
        nt = 1;
    } else {
        const tMin = (pts[index - 1]?.t ?? 0) + 0.01;
        const tMax = (pts[index + 1]?.t ?? 1) - 0.01;
        nt = Math.max(tMin, Math.min(tMax, tNorm));
    }
    return { t: nt, gain: ng };
}

function bindClipVolumeOverlayInteraction(overlay, clip) {
    let dragPt = null;
    let dragPtIndex = -1;

    overlay.addEventListener('pointerdown', (e) => {
        if (clip.id !== volumeEditClipId || editorReadOnly) return;
        pausePlayheadFollowDuringEdit();
        e.stopPropagation();
        e.preventDefault();
        const { x, y } = canvasPointerXY(e, overlay);
        const w = overlay.width;
        const h = overlay.height;

        dragPtIndex = hitVolumePointIndex(clip, x, y, w, h);
        if (dragPtIndex >= 0) {
            dragPt = ensureVolumePoints(clip)[dragPtIndex];
            overlay.setPointerCapture(e.pointerId);
            return;
        }

        const pts = ensureVolumePoints(clip);
        const newPt = {
            t: Math.max(0, Math.min(1, x / w)),
            gain: gainFromPointerY(y, h)
        };
        pts.push(newPt);
        pts.sort((a, b) => a.t - b.t);
        dragPt = newPt;
        dragPtIndex = pts.indexOf(newPt);
        overlay.setPointerCapture(e.pointerId);
        redrawClipVolumeUi(clip);
    });

    overlay.addEventListener('pointermove', (e) => {
        if (!dragPt || dragPtIndex < 0 || clip.id !== volumeEditClipId) return;
        pausePlayheadFollowDuringEdit();
        const { x, y } = canvasPointerXY(e, overlay);
        const w = overlay.width;
        const h = overlay.height;
        const tNorm = x / w;
        const { t, gain } = constrainVolumePointDrag(clip, dragPtIndex, tNorm, gainFromPointerY(y, h));
        dragPt.t = t;
        dragPt.gain = gain;
        if (dragPtIndex > 0 && dragPtIndex < ensureVolumePoints(clip).length - 1) {
            ensureVolumePoints(clip).sort((a, b) => a.t - b.t);
            dragPtIndex = ensureVolumePoints(clip).indexOf(dragPt);
        }
        setStatus(`Volumen en punto: ${gainToPercentLabel(gain)} (0–120 %)`);
        redrawClipVolumeUi(clip);
    });

    overlay.addEventListener('pointerup', () => {
        dragPt = null;
        dragPtIndex = -1;
    });

    overlay.addEventListener('dblclick', (e) => {
        if (clip.id !== volumeEditClipId || editorReadOnly) return;
        e.stopPropagation();
        const { x, y } = canvasPointerXY(e, overlay);
        const w = overlay.width;
        const h = overlay.height;
        const idx = hitVolumePointIndex(clip, x, y, w, h);
        const pts = ensureVolumePoints(clip);
        if (idx > 0 && idx < pts.length - 1 && pts.length > 2) {
            pts.splice(idx, 1);
            redrawClipVolumeUi(clip);
        }
    });
}

function splitSelectedOrPlayhead() {
    const id = selectedClipId || clips.find((c) => {
        const trimDur = clipTrimDuration(c);
        return playheadSec >= c.startSec && playheadSec < c.startSec + trimDur;
    })?.id;
    if (id) splitClipAtPlayhead(id);
    else setStatus('Selecciona un clip o coloca el playhead sobre un segmento.');
}

/** Aplica una edición colaborativa guardada (posición/recorte de clips por emisor). */
export function applyTimelineEdits(saved = []) {
    if (!Array.isArray(saved) || !saved.length) return false;
    let applied = 0;
    saved.forEach((edit) => {
        const clip = clips.find((c) => c.id === edit.clipId)
            || clips.find(
                (c) => c.trackId === edit.trackId
                    && Math.abs((c.startSec || 0) - (edit.startSec ?? 0)) < 2
            )
            || clips.find((c) => c.trackId === edit.trackId);
        if (!clip) return;
        if (typeof edit.startSec === 'number') clip.startSec = edit.startSec;
        if (typeof edit.trimStart === 'number') clip.trimStart = edit.trimStart;
        if (typeof edit.trimEnd === 'number') clip.trimEnd = edit.trimEnd;
        if (edit.volumePoints?.length) clip.volumePoints = edit.volumePoints;
        if (edit.bpmOriginal != null) clip.bpmOriginal = normalizeGrafemaBpm(edit.bpmOriginal);
        if (edit.bpmTarget != null) clip.bpmTarget = normalizeGrafemaBpm(edit.bpmTarget);
        else if (edit.bpmTarget === null && 'bpmTarget' in edit) clip.bpmTarget = null;
        applied += 1;
    });
    if (applied) {
        scheduleRenderTimeline();
        if (isPlaying && audioCtx) {
            stopAllClipPlayback();
            lastPlayheadSyncSec = null;
            syncPlaybackToPlayhead();
        }
    }
    return applied > 0;
}

// ============================================================
// SCROLL VERTICAL: labels ↔ timeline
// ============================================================
let trackScrollSyncing = false;

function syncTrackLabelScroll() {
    if (trackScrollSyncing || !trackLabelRows || !timelineScroll) return;
    trackScrollSyncing = true;
    trackLabelRows.scrollTop = timelineScroll.scrollTop;
    trackScrollSyncing = false;
}

function syncTimelineScroll() {
    if (trackScrollSyncing || !trackLabelRows || !timelineScroll) return;
    trackScrollSyncing = true;
    timelineScroll.scrollTop = trackLabelRows.scrollTop;
    trackScrollSyncing = false;
}

timelineScroll?.addEventListener('scroll', () => {
    if (!timelineScroll) return;
    const left = timelineScroll.scrollLeft;
    if (playheadFollowLocked && isPlaying) {
        lastTimelineScrollLeft = left;
        syncTrackLabelScroll();
        requestAnimationFrame(() => refreshPlayheadFollowAfterLayoutChange());
        return;
    }
    if (!isProgrammaticTimelineScroll() && left !== lastTimelineScrollLeft) {
        lastTimelineScrollLeft = left;
        onTimelineUserInteraction();
    }
    syncTrackLabelScroll();
}, { passive: true });

/** Convierte delta de wheel a píxeles (líneas / páginas / píxeles). */
function wheelDeltaToPixels(delta, deltaMode, axisSize) {
    if (deltaMode === WheelEvent.DOM_DELTA_LINE) return delta * 16;
    if (deltaMode === WheelEvent.DOM_DELTA_PAGE) return delta * axisSize;
    return delta;
}

/**
 * Trackpad / rueda sobre el pergamino:
 * - Horizontal (dos dedos izq/der): desplaza el viewport.
 * - Vertical (arriba/abajo): zoom del frecuenciómetro (arriba = más pequeño, abajo = más grande).
 * - Ctrl + vertical: pellizco (misma lógica de zoom).
 * - Shift + vertical: scroll entre franjas si hay varias filas.
 */
function handleTimelineWheel(e) {
    if (!timelineScroll) return;

    const m = getTimelineScrollMetrics();
    const deltaX = -wheelDeltaToPixels(e.deltaX, e.deltaMode, m?.clientW ?? 800);
    const deltaY = -wheelDeltaToPixels(e.deltaY, e.deltaMode, timelineScroll.clientHeight);
    const canScrollV = timelineScroll.scrollHeight > timelineScroll.clientHeight + 1;
    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);

    const applyVerticalZoom = () => {
        if (absY < TIMELINE_WHEEL_AXIS_THRESHOLD) return false;
        e.preventDefault();
        const factor = Math.exp(deltaY * TIMELINE_WHEEL_ZOOM_SENS);
        applyTimelineZoomFactorAtClientX(e.clientX, factor);
        return true;
    };

    if (e.ctrlKey) {
        applyVerticalZoom();
        return;
    }

    if (e.shiftKey && canScrollV) {
        const prevTop = timelineScroll.scrollTop;
        const maxTop = Math.max(0, timelineScroll.scrollHeight - timelineScroll.clientHeight);
        const nextTop = Math.max(0, Math.min(maxTop, prevTop + deltaY));
        if (nextTop === prevTop) return;
        e.preventDefault();
        timelineScroll.scrollTop = nextTop;
        syncTrackLabelScroll();
        onTimelineUserInteraction();
        updatePlayheadLineAfterScroll();
        return;
    }

    if (absX > absY && absX >= TIMELINE_WHEEL_AXIS_THRESHOLD) {
        e.preventDefault();
        const maxScroll = m?.maxScroll ?? 0;
        const nextLeft = Math.max(0, Math.min(maxScroll, timelineScroll.scrollLeft + deltaX));
        if (nextLeft !== timelineScroll.scrollLeft) {
            setTimelineScrollLeft(nextLeft);
            onTimelineUserInteraction();
            updatePlayheadLineAfterScroll();
        }
        return;
    }

    applyVerticalZoom();
}

timelineViewport?.addEventListener('wheel', handleTimelineWheel, { passive: false, capture: true });

timelineViewport?.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('.audio-clip, .clip-trim-handle, .clip-volume-overlay')) return;
    if (!isTimelineSeekTarget(e.target)) return;
    onTimelineUserInteraction();
});
trackLabelRows?.addEventListener('scroll', syncTimelineScroll, { passive: true });

window.addEventListener('resize', () => {
    if (playheadLine && playheadLine.style.display !== 'none') {
        const anchorSec = captureTimelineViewAnchorSec();
        updateAtomicClock(playheadSec);
        requestAnimationFrame(() => {
            requestAnimationFrame(() => finishTimelineLayoutAfterChange(anchorSec));
        });
    }
}, { passive: true });
function onPlayheadLayoutSurfaceResize() {
    if (playheadLine && playheadLine.style.display !== 'none') {
        const anchorSec = captureTimelineViewAnchorSec();
        updateAtomicClock(playheadSec);
        requestAnimationFrame(() => {
            requestAnimationFrame(() => finishTimelineLayoutAfterChange(anchorSec));
        });
    }
}

const playheadLayoutEl = timelineViewport || timelineScroll;
if (typeof ResizeObserver !== 'undefined') {
    const playheadResizeObserver = new ResizeObserver(onPlayheadLayoutSurfaceResize);
    if (playheadLayoutEl) playheadResizeObserver.observe(playheadLayoutEl);
    if (timelineInner) playheadResizeObserver.observe(timelineInner);
}

// ============================================================
// CONTROLES
// ============================================================
initTimelineDurationInput();

updatePlayPauseButton();

playPauseBtn?.addEventListener('click', () => {
    if (isPlaying) pausePlayback();
    else void startPlayback();
});
stopBtn?.addEventListener('click', () => {
    stopPlayback();
    playheadSec = previewInSec;
    updatePlayhead();
    renderTimeline();
});

loopBtn?.addEventListener('click', () => {
    loopPlayback = !loopPlayback;
    loopBtn?.classList.toggle('active', loopPlayback);
    loopBtn?.setAttribute('aria-pressed', String(loopPlayback));
    setStatus(loopPlayback ? 'Reproducción en bucle' : 'Reproducción una vez');
});

playheadFollowBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setPlayheadFollowLocked(!playheadFollowLocked);
    setStatus(
        playheadFollowLocked
            ? 'Seguir playhead: línea centrada, el pergamino se desplaza.'
            : 'Vista libre: desplaza el pergamino manualmente.'
    );
});

syncPlayheadFollowUi();

document.addEventListener('click', (e) => {
    if (e.target.closest(
        '#clip-context-menu, #track-context-menu, #grafema-context-menu, #grafema-sync-panel, #clip-layer-flyout, #clip-move-flyout, #clip-bpm-flyout'
    )) {
        return;
    }
    if (e.target.closest('#clip-bpm-popover')) return;
    hideEditorContextMenus();
    closeClipBpmPopover();
});

timelineBody?.addEventListener('contextmenu', onTrackAreaContextMenu);

timelineRuler?.addEventListener('contextmenu', (e) => {
    if (editorReadOnly || shouldSuppressTimelineTap()) return;
    if (e.target.closest('.ruler-playback-pin')) return;
    const rect = timelineRuler.getBoundingClientRect();
    const sec = Math.max(0, pxToSec(e.clientX - rect.left));
    playheadSec = sec;
    updatePlayhead({ snapScroll: true });
});

initSyncPanel({
    getSelectedTracks: getSyncPickSelectedTracks,
    getTrackDetail: getSyncTrackDetailForPanel,
    getTargetStatusLabel: (trackId, refTrackId, atSec) =>
        getTrackSyncStatus(trackId, refTrackId, atSec),
    applySync: applySyncPickFromModal,
    getPlayheadSec: () => playheadSec,
    formatTime: fmtTime,
    setStatus,
    onDismiss: () => {
        if (syncPickMode || isSyncPanelOpen()) {
            syncPickMode = false;
            syncPickTrackIds.clear();
            updateSyncToolbarStepUi();
            document.getElementById('btn-grafema-sync')?.classList.remove('active');
            document.getElementById('btn-grafema-sync')?.setAttribute('aria-pressed', 'false');
            scheduleRenderTimeline();
            renderTrackLabels();
        }
    }
});

document.getElementById('btn-sync-pick-cancel')?.addEventListener('click', () => exitSyncPickMode());
document.getElementById('btn-sync-pick-accept')?.addEventListener('click', () => confirmSyncPickSelection());

let syncGroupHoverBound = false;
function bindSyncGroupHoverOnce() {
    if (syncGroupHoverBound || !timelineBody) return;
    syncGroupHoverBound = true;
    timelineBody.addEventListener('mouseover', (e) => {
        const clipEl = e.target.closest?.('.audio-clip[data-sync-group]');
        setHighlightedSyncGroup(clipEl?.dataset.syncGroup || null);
    });
    timelineBody.addEventListener('mouseleave', () => setHighlightedSyncGroup(null));
}
bindSyncGroupHoverOnce();

document.getElementById('btn-grafema-sync')?.addEventListener('click', () => {
    if (syncPickMode || isSyncPanelOpen()) return;
    enterSyncPickMode();
});

// Delegación: los ítems del flyout BPM se crean dinámicamente en populateClipBpmFlyout.
clipContextMenu?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn || !clipContextMenu.contains(btn)) return;
    if (btn.closest('#clip-layer-flyout, #clip-move-flyout')) return;

    const clipId = clipContextMenu?.dataset.clipId;
    const action = btn.dataset.action;

    if (action === 'layers-toggle' || action === 'move-toggle' || action === 'bpm-toggle') {
        e.stopPropagation();
        return;
    }

    hideEditorContextMenus();
        if (!clipId && action !== 'paste-here') return;
        if (action === 'copy') {
            if (copyClipsToClipboard([clipId])) {
                setStatus('Segmento copiado. Clic derecho en otra franja → Pegar, o Ctrl+V.');
            }
        } else if (action === 'cut') {
            cutClipById(clipId);
        } else if (action === 'paste-here') {
            const trackId = clipContextMenu?.dataset.trackId
                || clips.find((c) => c.id === clipId)?.trackId;
            if (trackId) pasteClipboardToTrack(trackId, playheadSec);
        } else if (action === 'bpm-analyze') {
            hideEditorContextMenus();
            setStatus('Analizando BPM y compás…');
            void scanClipBpm(clipId);
        } else if (action === 'bpm-edit') {
            const clip = clips.find((c) => c.id === clipId);
            if (clip) openClipBpmPopover(clip);
        } else if (action === 'bpm-sync') {
            const clip = clips.find((c) => c.id === clipId);
            if (!clip) return;
            const ref =
                getLaneRhythmRefClip(clip, 'above')
                || getLaneRhythmRefClip(clip, 'below');
            if (ref) void alignClipRhythmInLane(clip, ref);
            else setStatus('No hay otra capa en esta franja para sincronizar BPM.');
        } else if (action === 'volume') enterInlineVolumeEdit(clipId);
        else if (action === 'trim') {
            selectedClipId = clipId;
            setStatus('Arrastra los bordes del clip para recortar.');
        } else if (action === 'split') splitClipAtPlayhead(clipId);
        else if (action === 'delete') deleteClipById(clipId);
});

// ── Hover flyouts: abrir submenú automáticamente al pasar el ratón ──
function setupHoverFlyout(wrapSelector, flyoutId, btnAction) {
    const wrap = clipContextMenu?.querySelector(wrapSelector);
    if (!wrap) return;
    const flyout = document.getElementById(flyoutId);
    const btn = wrap.querySelector('[data-action="' + btnAction + '"]');
    let closeTimer = null;

    const openFlyout = () => {
        if (!flyout) return;
        clearTimeout(closeTimer);
        const clipId = clipContextMenu?.dataset.clipId;
        if (btnAction === 'bpm-toggle') {
            const clip = clips.find((c) => c.id === clipId);
            if (clip) populateClipBpmFlyout(clip);
        }
        // Cerrar otros flyouts abiertos
        const allFlyouts = ['clip-layer-flyout', 'clip-move-flyout', 'clip-bpm-flyout'];
        allFlyouts.forEach(id => {
            if (id !== flyoutId) {
                const f = document.getElementById(id);
                if (f) f.hidden = true;
            }
        });
        flyout.hidden = false;
        requestAnimationFrame(() => {
            if (btn) positionContextMenuFlyout(clipContextMenu, flyout, btn);
        });
    };

    const scheduledClose = () => {
        closeTimer = setTimeout(() => {
            if (flyout) flyout.hidden = true;
        }, 120);
    };

    wrap.addEventListener('mouseenter', openFlyout);
    wrap.addEventListener('mouseleave', scheduledClose);

    if (flyout) {
        flyout.addEventListener('mouseenter', () => clearTimeout(closeTimer));
        flyout.addEventListener('mouseleave', () => { if (flyout) flyout.hidden = true; });
    }
}

setupHoverFlyout('.clip-context-menu__layers-wrap', 'clip-layer-flyout', 'layers-toggle');
setupHoverFlyout('.clip-context-menu__move-wrap', 'clip-move-flyout', 'move-toggle');
setupHoverFlyout('.clip-context-menu__bpm-wrap', 'clip-bpm-flyout', 'bpm-toggle');

// Cerrar todos los flyouts si el ratón sale del menú principal
clipContextMenu?.addEventListener('mouseleave', () => {
    ['clip-layer-flyout', 'clip-move-flyout', 'clip-bpm-flyout'].forEach(id => {
        const f = document.getElementById(id);
        if (f) f.hidden = true;
    });
});

trackContextMenu?.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const trackId = trackContextMenu?.dataset.trackId;
        const action = btn.dataset.action;
        if (action === 'track-bpm') return;
        hideEditorContextMenus();
        if (action === 'paste' && trackId) {
            if (!hasClipClipboard()) {
                setStatus('Copia o corta un segmento (clic derecho en el audio → Copiar).');
                return;
            }
            pasteClipboardToTrack(trackId, playheadSec);
        }
    });
});

function isEditorTypingTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const bpmPop = document.getElementById('clip-bpm-popover');
        if (bpmPop && !bpmPop.hidden) {
            closeClipBpmPopover();
            return;
        }
        if (volumeEditClipId) exitInlineVolumeEdit(false);
        if (beatgridEditClipId) exitInlineBeatgridEdit(false);
        if (syncPickMode) exitSyncPickMode();
        if (isSyncPanelOpen()) closeSyncPanel();
    }
    if (editorReadOnly || isEditorTypingTarget(e.target)) return;
    if (beatgridEditClipId && (e.key === 'l' || e.key === 'L')) {
        e.preventDefault();
        toggleClipBeatGridLock(beatgridEditClipId);
        return;
    }
    const mod = e.metaKey || e.ctrlKey;
    if (!mod) return;
    const key = e.key.toLowerCase();
    if (key === 'c') {
        e.preventDefault();
        copySelectedClip();
    } else if (key === 'x') {
        e.preventDefault();
        cutSelectedClip();
    } else if (key === 'v') {
        e.preventDefault();
        pasteToPergaminoTrack(lastPergaminoTrackId);
    }
});

zoomSlider?.addEventListener('input', () => {
    setTimelineZoom(Number(zoomSlider.value), { anchorSec: captureTimelineViewAnchorSec() });
});

document.getElementById('btn-fit')?.addEventListener('click', fitToScreen);

function fitToScreen() {
    const scrollW = timelineScroll?.clientWidth || 800;
    const usable  = Math.max(100, scrollW - 20);
    setTimelineZoom(usable / totalDurationSec, { preserveView: false });
}

document.getElementById('btn-zoom-in')?.addEventListener('click', () => {
    setTimelineZoom(pixelsPerSecond * 1.5, { anchorSec: captureTimelineViewAnchorSec() });
});

document.getElementById('btn-zoom-out')?.addEventListener('click', () => {
    setTimelineZoom(pixelsPerSecond / 1.5, { anchorSec: captureTimelineViewAnchorSec() });
});

document.getElementById('btn-undo')?.addEventListener('click', () => performUndo());
document.getElementById('btn-redo')?.addEventListener('click', () => performRedo());

document.getElementById('btn-split')?.addEventListener('click', () => splitSelectedOrPlayhead());
document.getElementById('btn-set-in')?.addEventListener('click', () => {
    previewInSec = Math.max(0, Math.min(playheadSec, (previewOutSec ?? totalDurationSec) - 0.5));
    updatePreviewRangeVisual();
    setStatus(`Inicio escucha: ${fmtTime(previewInSec)}`);
});
document.getElementById('btn-set-out')?.addEventListener('click', () => {
    previewOutSec = Math.min(totalDurationSec, Math.max(playheadSec, previewInSec + 0.5));
    updatePreviewRangeVisual();
    setStatus(`Fin escucha: ${fmtTime(previewOutSec)}`);
});

document.getElementById('btn-export-mix')?.addEventListener('click', async () => {
    if (editorReadOnly) return;
    try {
        setStatus('Generando mezcla editada…');
        const blob = await exportEditedMixWav();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `mezcla_editada_${Date.now()}.wav`;
        a.click();
        URL.revokeObjectURL(a.href);
        setStatus('Mezcla exportada (WAV).');
    } catch (err) {
        setStatus(`Exportación: ${err.message}`);
    }
});

document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea, select')) return;
    if (e.code === 'Space') {
        e.preventDefault();
        pausePlayback();
    } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        if (!editorReadOnly && selectedClipId) {
            const clip = clips.find((c) => c.id === selectedClipId);
            const ref = clip ? getLaneRhythmRefClip(clip, 'above') : null;
            if (clip && ref) void alignClipRhythmInLane(clip, ref);
            else setStatus('Selecciona un clip con otra capa encima para alinear ritmo (⇧⌘S).');
        }
    } else if (e.key === 's' || e.key === 'S') {
        splitSelectedOrPlayhead();
    } else if (e.key === 'i' || e.key === 'I') {
        previewInSec = playheadSec;
        updatePreviewRangeVisual();
    } else if (e.key === 'o' || e.key === 'O') {
        previewOutSec = playheadSec;
        updatePreviewRangeVisual();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedClipId) deleteClipById(selectedClipId);
    } else if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !e.shiftKey) {
        e.preventDefault();
        performUndo();
    } else if ((e.metaKey || e.ctrlKey) && (e.key === 'y' || (e.key === 'z' && e.shiftKey))) {
        e.preventDefault();
        performRedo();
    }
});

function isTimelineSeekTarget(el) {
    if (!el?.closest) return false;
    if (el.closest('.audio-clip, .clip-trim-handle, .track-volume-edit-actions, .btn-volume-edit')) {
        return false;
    }
    return !!el.closest('.track-lane, .timeline-ruler, .timeline-body, .timeline-inner');
}

function handleTimelineTapSeek(clientX) {
    const rect = timelineInner?.getBoundingClientRect();
    if (!rect) return;
    const x = clientX - rect.left;
    if (x <= 0) return;
    seekAndPlayFromSec(pxToSec(x));
}

function setTimelinePanningUi(active) {
    editorMain?.classList.toggle('editor-timeline-panning', active);
}

function updatePlayheadLineAfterScroll() {
    if (!playheadLine) return;
    if (isPlaying) applyPlayheadPlaybackLayout();
    else applyPlayheadManualLayout();
}


function onTimelinePanMove(e) {
    if (!timelinePanState || timelinePanState.pointerId !== e.pointerId || !timelineScroll) return;
    const dx = e.clientX - timelinePanState.startX;
    const m = getTimelineScrollMetrics();
    const maxScroll = m?.maxScroll ?? 0;
    const left = Math.max(0, Math.min(maxScroll, timelinePanState.startScrollLeft - dx));
    setTimelineScrollLeft(left);
    updatePlayheadLineAfterScroll();
}

function endTimelinePan(e) {
    if (!timelinePanState) return;
    try {
        timelineScroll?.releasePointerCapture?.(timelinePanState.pointerId);
    } catch (_) { /* ya liberado */ }
    timelinePanState = null;
    setTimelinePanningUi(false);
    document.removeEventListener('pointermove', onTimelinePanMove);
    document.removeEventListener('pointerup', endTimelinePan);
    document.removeEventListener('pointercancel', endTimelinePan);
    markTimelineDragInteraction();
    onTimelineUserInteraction();
    updatePlayheadLineAfterScroll();
}

function startTimelinePan(e) {
    if (!timelineScroll || !timelineTapCandidate) return false;
    timelinePanState = {
        pointerId: e.pointerId,
        startX: timelineTapCandidate.x,
        startScrollLeft: timelineScroll.scrollLeft
    };
    timelineTapCandidate = null;
    setTimelinePanningUi(true);
    timelineScroll.setPointerCapture(e.pointerId);
    document.addEventListener('pointermove', onTimelinePanMove);
    document.addEventListener('pointerup', endTimelinePan);
    document.addEventListener('pointercancel', endTimelinePan);
    onTimelineUserInteraction();
    onTimelinePanMove(e);
    return true;
}

timelineScroll?.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !isTimelineSeekTarget(e.target)) return;
    if (shouldSuppressTimelineTap()) return;
    timelineTapCandidate = {
        x: e.clientX,
        y: e.clientY,
        moved: false,
        pointerId: e.pointerId
    };
});

timelineScroll?.addEventListener('pointermove', (e) => {
    if (timelinePanState) {
        onTimelinePanMove(e);
        return;
    }
    if (!timelineTapCandidate || timelineTapCandidate.pointerId !== e.pointerId) return;
    const dx = e.clientX - timelineTapCandidate.x;
    const dy = e.clientY - timelineTapCandidate.y;
    if (Math.hypot(dx, dy) > TIMELINE_TAP_MOVE_PX) {
        timelineTapCandidate.moved = true;
        startTimelinePan(e);
    }
});

timelineScroll?.addEventListener('pointerup', (e) => {
    if (timelinePanState) {
        endTimelinePan(e);
        return;
    }
    if (!timelineTapCandidate || timelineTapCandidate.pointerId !== e.pointerId) return;
    const cand = timelineTapCandidate;
    timelineTapCandidate = null;
    if (shouldSuppressTimelineTap() || cand.moved) return;
    handleTimelineTapSeek(e.clientX);
});

timelineScroll?.addEventListener('pointercancel', () => {
    timelineTapCandidate = null;
    if (timelinePanState) endTimelinePan({ pointerId: timelinePanState.pointerId });
});

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initEditorBpmUi());
} else {
    initEditorBpmUi();
}

function createClipLabelWrapper(clip) {
    const wrap = document.createElement('div');
    wrap.className = 'clip-label-wrapper';
    wrap.dataset.clipId = clip.id;

    const inner = document.createElement('span');
    inner.className = 'clip-label-sticky';
    inner.textContent = formatClipDurationLabel(clip);
    wrap.appendChild(inner);

    const trimDur = clipTrimDuration(clip);
    wrap.style.left = `${secToPx(clip.startSec)}px`;
    wrap.style.width = `${Math.max(secToPx(trimDur), 20)}px`;

    return wrap;
}
