/**
 * Guardado en tiempo real del pergamino (debounce) y aplicación remota de otros locutores.
 */
import { getGrafemasLocutorForCap } from './grafemaModel.js';
import { saveGrafemasFromEditor } from './editorGrafema.js';
import {
    applyRemoteGrafemas,
    applyRemoteTimelineDuration,
    applyRemoteViewportBpm,
    getEditorSaveFingerprint,
    notifyRemoteChapterHistory
} from './editor.js';
import { isBrowserOnline } from './networkStatus.js';

const DEBOUNCE_MS = 450;

let ctx = null;
let autosaveTimer = null;
let saveInFlight = false;
let pendingSave = false;
let lastSavedHash = '';
let lastLocalSaveMs = 0;
let remoteApplyPausedUntil = 0;

export function initEditorRealtime(options) {
    ctx = options;
    lastSavedHash = '';
    lastLocalSaveMs = 0;
}

/** Tras cargar capítulo: no disparar guardado hasta el próximo cambio. */
export function markRealtimeSynced() {
    lastSavedHash = getEditorSaveFingerprint();
    lastLocalSaveMs = Date.now();
    ctx?.setSyncStatus?.('synced');
}

/** Tras abrir capítulo: ignorar snapshots remotos unos segundos. */
export function markChapterLoadSettled() {
    const now = Date.now();
    lastLocalSaveMs = now;
    remoteApplyPausedUntil = now + 30_000;
}

/** Tras guardar espectrogramas/audio: evitar que el snapshot remoto pise la UI recién actualizada. */
export function notifyLocalChapterMutation() {
    lastLocalSaveMs = Date.now();
    lastSavedHash = getEditorSaveFingerprint();
}

export function scheduleRealtimeSave() {
    if (!ctx?.getCapRef?.() || ctx.isReadOnly?.()) return;
    if (!isBrowserOnline()) {
        ctx.setSyncStatus?.('offline');
        return;
    }
    clearTimeout(autosaveTimer);
    ctx.setSyncStatus?.('pending');
    autosaveTimer = setTimeout(() => {
        void flushRealtimeSave();
    }, DEBOUNCE_MS);
}

export async function flushRealtimeSave(force = false) {
    if (!ctx?.getCapRef?.() || ctx.isReadOnly?.()) return;
    if (!isBrowserOnline()) {
        ctx.setSyncStatus?.('offline');
        return;
    }
    const hash = getEditorSaveFingerprint();
    if (!force && hash === lastSavedHash) {
        ctx.setSyncStatus?.('synced');
        return;
    }
    if (saveInFlight) {
        pendingSave = true;
        return;
    }
    saveInFlight = true;
    ctx.setSyncStatus?.('saving');
    try {
        await saveGrafemasFromEditor();
        lastSavedHash = hash;
        lastLocalSaveMs = Date.now();
        ctx.setSyncStatus?.('synced');
    } catch (err) {
        console.error('[realtime-save]', err);
        ctx.setSyncStatus?.(!isBrowserOnline() ? 'offline' : 'error');
    } finally {
        saveInFlight = false;
        if (pendingSave) {
            pendingSave = false;
            scheduleRealtimeSave();
        }
    }
}

export function shouldSkipRemoteApply(_capData) {
    const now = Date.now();
    if (now < remoteApplyPausedUntil) return true;
    return now - lastLocalSaveMs < 3500;
}

function remoteEditorEmail(capData) {
    const raw = capData?.edicion_timeline_por;
    if (!raw || typeof raw !== 'string') return '';
    return raw.trim().toLowerCase();
}

export function applyRemoteChapterGrafemas(capData) {
    if (!capData || shouldSkipRemoteApply(capData)) return;
    const myId = ctx.getMyLocutorId?.();
    const myEmail = (ctx.getMyEmail?.() || '').trim().toLowerCase();
    const editedBy = remoteEditorEmail(capData);
    const locutores = ctx.getLocutores?.() || [];
    const grafemas = getGrafemasLocutorForCap(capData, locutores);
    const includeMyBranch = !!(editedBy && myEmail && editedBy !== myEmail);
    applyRemoteGrafemas(grafemas, myId, { includeMyBranch });
    notifyRemoteChapterHistory({
        authorEmail: capData.edicion_timeline_por || '',
        authorName: capData.edicion_timeline_por || 'Otro editor',
        label: includeMyBranch ? 'Pistas y BPM (nube)' : 'Pistas de otros locutores (nube)'
    });
}

/** Duración y BPM del pergamino (snapshot Firestore, tiempo casi real). */
export function applyRemoteChapterTimelineMeta(capData) {
    if (!capData || shouldSkipRemoteApply(capData)) return;
    const prevBpm = capData.edicion_pergamino_bpm;
    applyRemoteTimelineDuration(capData.edicion_pergamino_duracion_sec);
    applyRemoteViewportBpm(prevBpm);
    const editedBy = remoteEditorEmail(capData);
    const myEmail = (ctx.getMyEmail?.() || '').trim().toLowerCase();
    if (editedBy && myEmail && editedBy !== myEmail && prevBpm != null) {
        notifyRemoteChapterHistory({
            authorEmail: capData.edicion_timeline_por,
            authorName: capData.edicion_timeline_por,
            label: `BPM del pergamino (${prevBpm})`
        });
    }
}
