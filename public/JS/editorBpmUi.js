/**
 * BPM por fragmento de audio (clip); cada pista usa su propio tempo.
 * Tras el análisis neuronal guarda el resultado en Firestore (songs/).
 */
import { detectBpmFromAudioBuffer } from './audioBpmDetect.js';
import {
    DEFAULT_GRAFEMA_BPM,
    normalizeGrafemaBpm,
    resolveClipTempoRate
} from './grafemaModel.js';
import { saveSongAnalysis } from './neuralSongRepository.js';

/** @type {import('./editorBpmUi.js').EditorBpmHost | null} */
let host = null;
let wired = false;

/** @type {string | null} */
let popoverClipId = null;

/**
 * @typedef {object} EditorBpmHost
 * @property {() => Array} getClips
 * @property {(clipId: string) => object | undefined} getClipById
 * @property {(clip: object) => boolean} clipBelongsToMyPergamino
 * @property {(clipId: string, bpmOriginal: number | null, bpmTarget: number | null) => void} setClipBpm
 * @property {(clipId: string, anchorSec: number) => void} [setClipBeatAnchor]
 * @property {() => void} recordEditBeforeChange
 * @property {() => void} commitEdit
 * @property {(msg: string) => void} setStatus
 * @property {() => void} hideEditorContextMenus
 * @property {(clipId: string) => void} refreshClipDisplay
 * @property {() => boolean} getIsPlaying
 * @property {() => void} syncPlaybackToPlayhead
 * @property {() => boolean} isEditorReadOnly
 * @property {(clip: object) => void} updateClipContextMenuBpmAction
 * @property {(clipId: string) => void} [enterBeatgridEdit]
 * @property {(clipId: string, onsetsSec: number[], realignAnchor?: boolean) => void} [setClipRhythmOnsets]
 * @property {(target: object, ref: object) => Promise<boolean>} [syncClipRhythmToReference]
 */

function $(id) {
    return document.getElementById(id);
}

function ensureClipBpmDom() {
    document.getElementById('grafema-bpm-popover')?.remove();
    document.getElementById('grafema-context-menu')?.remove();

    if (!$('clip-bpm-popover')) {
        const wrap = document.createElement('div');
        wrap.innerHTML = `
<div id="clip-bpm-popover" class="grafema-bpm-popover clip-bpm-popover" hidden role="dialog" aria-labelledby="clip-bpm-title" aria-modal="true">
    <div class="grafema-bpm-popover__backdrop" data-action="clip-bpm-cancel" aria-hidden="true"></div>
    <div class="grafema-bpm-popover__box">
        <h3 id="clip-bpm-title" class="grafema-bpm-popover__title">Editar BPM</h3>
        <p id="clip-bpm-fragment-name" class="grafema-bpm-popover__track"></p>
        <p id="clip-bpm-real" class="clip-bpm-popover__real"></p>
        <p class="clip-bpm-popover__analyze-hint">Para detectar tempo y compás usa el menú → <strong>BPM</strong> → <strong>Analizar BPM</strong>.</p>
        <label class="grafema-bpm-popover__field">
            <span class="grafema-bpm-popover__label">BPM de trabajo deseado</span>
            <input type="number" id="clip-bpm-target" class="grafema-bpm-popover__input" min="20" max="300" step="0.1" inputmode="decimal">
        </label>
        <p id="clip-bpm-hint" class="grafema-bpm-popover__hint"></p>
        <button type="button" id="clip-bpm-beatgrid" class="grafema-bpm-popover__btn grafema-bpm-popover__btn--secondary" hidden>Ajustar compás (beatgrid)</button>
        <div class="grafema-bpm-popover__actions">
            <button type="button" id="clip-bpm-reset" class="grafema-bpm-popover__btn grafema-bpm-popover__btn--secondary">Restablecer</button>
            <button type="button" id="clip-bpm-cancel" class="grafema-bpm-popover__btn grafema-bpm-popover__btn--secondary">Cancelar</button>
            <button type="button" id="clip-bpm-apply" class="grafema-bpm-popover__btn grafema-bpm-popover__btn--primary">Aplicar</button>
        </div>
    </div>
</div>`;
        while (wrap.firstElementChild) {
            document.body.appendChild(wrap.firstElementChild);
        }
    }
}

function formatRealBpmLabel(clip) {
    if (clip?.bpmOriginal != null) {
        return `BPM reales del audio: ${normalizeGrafemaBpm(clip.bpmOriginal)}`;
    }
    return 'BPM reales del audio: desconocido (menú BPM → Analizar BPM)';
}

function updateClipBpmHint(clip) {
    const hint = $('clip-bpm-hint');
    const targetIn = $('clip-bpm-target');
    if (!hint || !targetIn || !clip) return;
    const orig = clip.bpmOriginal;
    if (orig == null) {
        hint.textContent = 'Usa menú BPM → Analizar BPM antes de editar el tempo de trabajo.';
        return;
    }
    const target = normalizeGrafemaBpm(targetIn.value, orig);
    const rate = resolveClipTempoRate({ bpmOriginal: orig, bpmTarget: target });
    if (Math.abs(rate - 1) < 0.002) {
        hint.textContent = 'El espectrograma coincide con el tempo real del audio.';
        return;
    }
    const pct = Math.round((rate - 1) * 100);
    const dir = pct > 0 ? 'más rápido' : 'más lento';
    hint.textContent = `El fragmento se verá y sonará ${Math.abs(pct)}% ${dir} (×${rate.toFixed(3)}). La posición en el pergamino no cambia.`;
}

export function closeClipBpmPopover() {
    const pop = $('clip-bpm-popover');
    if (pop) {
        pop.hidden = true;
        pop.setAttribute('aria-hidden', 'true');
    }
    popoverClipId = null;
}

export function openClipBpmPopover(clip) {
    if (!host || !clip || !host.clipBelongsToMyPergamino(clip)) return;
    ensureClipBpmDom();
    const pop = $('clip-bpm-popover');
    if (!pop) {
        host.setStatus('No se pudo abrir el editor de BPM.');
        return;
    }
    host.hideEditorContextMenus();
    popoverClipId = clip.id;
    const nameEl = $('clip-bpm-fragment-name');
    const realEl = $('clip-bpm-real');
    const targetIn = $('clip-bpm-target');
    if (nameEl) {
        nameEl.textContent = clip.label || `Fragmento ${fmtClipTime(clip)}`;
    }
    if (realEl) realEl.textContent = formatRealBpmLabel(clip);
    if (targetIn) {
        const work = getClipEffectiveWorkBpm(clip);
        targetIn.value = String(work);
    }
    const beatgridBtn = $('clip-bpm-beatgrid');
    if (beatgridBtn) {
        beatgridBtn.hidden = clip.bpmOriginal == null;
        beatgridBtn.disabled = !!host.isBeatgridEditing?.(clip.id);
    }
    updateClipBpmHint(clip);
    pop.hidden = false;
    pop.setAttribute('aria-hidden', 'false');
}

function fmtClipTime(clip) {
    const d = (clip.trimEnd ?? clip.durationSec ?? 0) - (clip.trimStart || 0);
    const m = Math.floor(d / 60);
    const s = Math.floor(d % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
}

/** BPM de trabajo efectivo del fragmento (target o tempo real del audio). */
export function getClipEffectiveWorkBpm(clip) {
    if (!clip || clip.bpmOriginal == null) return DEFAULT_GRAFEMA_BPM;
    return clip.bpmTarget != null
        ? normalizeGrafemaBpm(clip.bpmTarget, clip.bpmOriginal)
        : normalizeGrafemaBpm(clip.bpmOriginal);
}

/**
 * Alinea el tempo de trabajo de `targetClip` al de `refClip`.
 * @returns {Promise<boolean>}
 */
export async function syncClipTempoToReference(targetClip, refClip) {
    if (!host || !targetClip || !refClip) return false;
    if (host.isEditorReadOnly()) return false;

    let ref = refClip;
    let target = targetClip;

    if (!ref.audioBuffer || !target.audioBuffer) {
        host.setStatus('Faltan datos de audio para sincronizar tempo.');
        return false;
    }

    if (ref.bpmOriginal == null) {
        host.setStatus('Detectando tempo de la pista de referencia…');
        const bpm = await scanClipBpm(ref.id);
        if (bpm == null) {
            host.setStatus('No se pudo detectar el tempo de la pista de referencia.');
            return false;
        }
        ref = host.getClipById(ref.id) || ref;
    }
    if (target.bpmOriginal == null) {
        host.setStatus('Detectando tempo del fragmento a sincronizar…');
        const bpm = await scanClipBpm(target.id);
        if (bpm == null) {
            host.setStatus('No se pudo detectar el tempo del fragmento a sincronizar.');
            return false;
        }
        target = host.getClipById(target.id) || target;
    }

    if (host.syncClipRhythmToReference) {
        return host.syncClipRhythmToReference(target, ref);
    }

    const refWork = getClipEffectiveWorkBpm(ref);
    const orig = normalizeGrafemaBpm(target.bpmOriginal);
    const nextTarget = Math.abs(refWork - orig) < 0.05 ? null : refWork;

    host.recordEditBeforeChange('Sincronizar tempo');
    host.setClipBpm(target.id, orig, nextTarget);
    host.refreshClipDisplay(target.id);
    host.commitEdit();
    host.setStatus(
        `Tempo sincronizado: «${target.label || 'Fragmento'}» → ${refWork} BPM`
            + ` (referencia: «${ref.label || 'Fragmento'}»).`
    );
    return true;
}

export async function scanClipBpm(clipId) {
    if (!host) return null;
    const clip = host.getClipById(clipId);
    if (!clip?.audioBuffer) return null;
    const dur = clip.audioBuffer.duration;
    let trimStart = Math.max(0, clip.trimStart ?? 0);
    let trimEnd = clip.trimEnd ?? clip.durationSec ?? dur;
    if (!Number.isFinite(trimEnd) || trimEnd <= trimStart + 0.5) {
        trimStart = 0;
        trimEnd = dur;
    } else {
        trimEnd = Math.min(dur, trimEnd);
    }
    const analyzeSec = Math.max(2, trimEnd - trimStart);
    host.setStatus?.('Analizando BPM y beat grid…');
    let detected = null;
    try {
        detected = await detectBpmFromAudioBuffer(clip.audioBuffer, {
            trimStart,
            trimEnd,
            useWorker: analyzeSec > 45
        });
        if (!detected?.bpm && trimStart > 0) {
            trimStart = 0;
            trimEnd = dur;
            detected = await detectBpmFromAudioBuffer(clip.audioBuffer, {
                trimStart: 0,
                trimEnd: dur,
                useWorker: dur > 45
            });
        }
    } catch (err) {
        console.error('scanClipBpm', err);
        host.setStatus('Error al analizar BPM. Recarga la página e inténtalo de nuevo.');
        return null;
    }
    if (!detected?.bpm) {
        host.setStatus(
            'No se detectó un tempo claro. Prueba con un fragmento más largo (≥2 s) o música con ritmo marcado.'
        );
        return null;
    }
    host.recordEditBeforeChange?.('Análisis BPM y beat grid');
    host.setClipRhythmOnsets?.(clipId, detected.onsetsSec || [], false);
    if (detected.proBeatGrid?.beats?.length) {
        host.setClipProBeatGrid?.(clipId, detected.proBeatGrid);
        host.setClipBpm(clipId, detected.bpm, clip.bpmTarget, { preserveBeatGrid: true });
    } else {
        host.setClipBpm(clipId, detected.bpm, clip.bpmTarget);
        if (detected.downbeatAnchorSec != null) {
            host.setClipBeatAnchor?.(clipId, detected.downbeatAnchorSec);
        }
        host.syncClipBeatGrid?.(clipId);
    }
    host.refreshClipDisplay(clipId);
    host.commitEdit?.({ label: 'Análisis BPM y beat grid' });

    // ── Guardar en Firestore de forma silenciosa ──
    try {
        const fileName = clip.label || clip.fileName || clip.name || `clip_${clipId}`;
        const dur = clip.audioBuffer?.duration ?? clip.durationSec ?? 0;
        await saveSongAnalysis(fileName, dur, detected);
    } catch (saveErr) {
        console.warn('[editorBpmUi] No se pudo guardar en Firestore:', saveErr.message);
    }

    const updated = host.getClipById(clipId);
    const refAbove = host.getLaneRhythmRefAbove?.(updated);
    let msg = `BPM ${Math.round(detected.bpm)} y beat grid asignados.`;
    if (refAbove) {
        msg += ' Hay otra capa: menú BPM → Sincronizar BPM.';
    }
    host.setStatus(msg);
    return detected.bpm;
}

function applyClipBpmFromPopover() {
    if (!host || host.isEditorReadOnly()) return;
    const clip = host.getClipById(popoverClipId);
    if (!clip) return;
    if (clip.bpmOriginal == null) {
        host.setStatus('Analiza el BPM (menú BPM → Analizar BPM) antes de aplicar cambios.');
        return;
    }
    const targetIn = $('clip-bpm-target');
    const orig = normalizeGrafemaBpm(clip.bpmOriginal);
    let bpmTarget = null;
    if (targetIn) {
        const t = normalizeGrafemaBpm(targetIn.value, orig);
        if (Math.abs(t - orig) >= 0.05) bpmTarget = t;
    }

    host.recordEditBeforeChange('BPM del fragmento');
    host.setClipBpm(clip.id, orig, bpmTarget);
    host.refreshClipDisplay(clip.id);
    closeClipBpmPopover();
    host.commitEdit();
    const work = bpmTarget ?? orig;
    host.setStatus(
        Math.abs(work - orig) < 0.05
            ? 'Fragmento al tempo real (sin cambio).'
            : `Fragmento ajustado: ${orig} → ${work} BPM de trabajo.`
    );
}

function resetClipBpmFromPopover() {
    if (!host || host.isEditorReadOnly()) return;
    const clip = host.getClipById(popoverClipId);
    if (!clip) return;
    host.recordEditBeforeChange('Restablecer BPM del fragmento');
    host.setClipBpm(clip.id, clip.bpmOriginal, null);
    host.refreshClipDisplay(clip.id);
    closeClipBpmPopover();
    host.commitEdit();
    host.setStatus('Tempo del fragmento restablecido al del audio original.');
}

/** @deprecated Ya no hay control de BPM en el viewport. */
export function syncViewportBpmUi() {}

/**
 * @param {EditorBpmHost} hostApi
 */
export function initEditorBpmModule(hostApi) {
    host = hostApi;
    ensureClipBpmDom();
    closeClipBpmPopover();

    if (wired) return !!$('clip-bpm-popover');
    wired = true;

    $('clip-bpm-target')?.addEventListener('input', () => {
        const clip = host.getClipById(popoverClipId);
        if (clip) updateClipBpmHint(clip);
    });
    $('clip-bpm-apply')?.addEventListener('click', () => applyClipBpmFromPopover());
    $('clip-bpm-reset')?.addEventListener('click', () => resetClipBpmFromPopover());
    $('clip-bpm-cancel')?.addEventListener('click', () => closeClipBpmPopover());
    $('clip-bpm-beatgrid')?.addEventListener('click', () => {
        const clipId = popoverClipId;
        if (!clipId) return;
        closeClipBpmPopover();
        host.enterBeatgridEdit?.(clipId);
    });

    document.addEventListener('click', (e) => {
        const popover = $('clip-bpm-popover');
        if (!popover || popover.hidden) return;
        if (e.target.closest('#clip-bpm-popover .grafema-bpm-popover__box')) return;
        if (e.target.closest('#clip-bpm-popover')) {
            if (e.target.closest('.grafema-bpm-popover__backdrop, #clip-bpm-cancel')) {
                closeClipBpmPopover();
            }
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        const popover = $('clip-bpm-popover');
        if (popover && !popover.hidden) closeClipBpmPopover();
    });

    return !!$('clip-bpm-popover');
}
