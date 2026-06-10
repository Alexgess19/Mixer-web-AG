/**
 * Historial local del editor (máx. 15 puntos por capítulo en este navegador).
 * Deshacer / rehacer y panel «Restablecer hasta…».
 */
import { parseTrackGrafema } from './grafemaModel.js';
import { deserializeProBeatGrid, serializeProBeatGrid } from './djBeatGrid.js';

export const MAX_HISTORY = 15;
const STORAGE_PREFIX = 'radiocola_editor_journal_v1';

let myLocutorIdRef = null;
let myEmailRef = '';
let myNameRef = '';
let storageKeyRef = '';
let journal = [];
let journalCursor = -1;
let isRestoring = false;

function storageKey(programId, capId) {
    if (!programId || !capId) return null;
    return `${STORAGE_PREFIX}_${programId}_${capId}`;
}

function serializeClip(c) {
    return {
        id: c.id,
        trackId: c.trackId,
        grafemaId: c.grafemaId,
        label: c.label,
        kind: c.kind,
        startSec: c.startSec,
        trimStart: c.trimStart ?? 0,
        trimEnd: c.trimEnd ?? c.durationSec,
        durationSec: c.durationSec,
        stackOrder: c.stackOrder ?? 0,
        audioUrl: c.audioUrl || null,
        storagePath: c.storagePath || null,
        volumePoints: c.volumePoints
            ? JSON.parse(JSON.stringify(c.volumePoints))
            : null,
        bpmOriginal: c.bpmOriginal ?? null,
        bpmTarget: c.bpmTarget ?? null,
        beatAnchorSec: c.beatAnchorSec ?? null,
        beatGridLocked: !!c.beatGridLocked,
        beatGrid: c.proBeatGrid ? serializeProBeatGrid(c.proBeatGrid) : null,
        syncRefTrackId: c.syncRefTrackId ?? null,
        syncGroupId: c.syncGroupId ?? null
    };
}

function isMyTrack(trackId) {
    if (!myLocutorIdRef || !trackId) return false;
    const { locutorId, kind } = parseTrackGrafema(trackId);
    return locutorId === myLocutorIdRef && kind !== 'mix';
}

export function captureEditorSnapshot(clips, viewportBpm, totalDurationSec) {
    return {
        myClips: clips.filter((c) => isMyTrack(c.trackId)).map(serializeClip),
        viewportBpm,
        totalDurationSec
    };
}

function restoreSnapshot(clips, snapshot) {
    const buffers = new Map();
    clips.forEach((c) => {
        if (c.audioBuffer) buffers.set(c.id, c.audioBuffer);
    });

    const others = clips.filter((c) => !isMyTrack(c.trackId));
    const restored = (snapshot?.myClips || []).map((s) => ({
        ...s,
        audioBuffer: buffers.get(s.id) || null,
        trimEnd: s.trimEnd ?? s.durationSec,
        stackOrder: s.stackOrder ?? 0,
        audioUrl: s.audioUrl || null,
        storagePath: s.storagePath || null,
        volumePoints: s.volumePoints || [{ t: 0, gain: 1 }, { t: 1, gain: 1 }],
        bpmOriginal: s.bpmOriginal ?? null,
        bpmTarget: s.bpmTarget ?? null,
        beatAnchorSec: s.beatAnchorSec ?? null,
        beatGridLocked: !!s.beatGridLocked,
        proBeatGrid: deserializeProBeatGrid(s.beatGrid),
        syncRefTrackId: s.syncRefTrackId ?? null,
        syncGroupId: s.syncGroupId ?? null
    }));

    return { clips: [...others, ...restored], snapshot };
}

function persistJournal() {
    if (!storageKeyRef) return;
    try {
        localStorage.setItem(
            storageKeyRef,
            JSON.stringify({ journal, journalCursor })
        );
    } catch (err) {
        console.warn('[editorHistory] persist:', err.message);
    }
}

function loadJournalFromStorage() {
    if (!storageKeyRef) return false;
    try {
        const raw = localStorage.getItem(storageKeyRef);
        if (!raw) return false;
        const data = JSON.parse(raw);
        if (!Array.isArray(data?.journal) || data.journal.length === 0) return false;
        journal = data.journal.slice(-MAX_HISTORY);
        journalCursor = Math.min(
            Math.max(0, data.journalCursor ?? journal.length - 1),
            journal.length - 1
        );
        return true;
    } catch (_) {
        return false;
    }
}

function newEntryId() {
    return `h_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function formatEntryLabel(entry) {
    return entry?.label || 'Edición';
}

export function initEditorHistory({
    getMyLocutorId,
    myEmail = '',
    myName = '',
    programId = null,
    capId = null
} = {}) {
    myLocutorIdRef = getMyLocutorId?.() ?? getMyLocutorId ?? null;
    myEmailRef = myEmail || '';
    myNameRef = myName || '';
    storageKeyRef = storageKey(programId, capId);
    journal = [];
    journalCursor = -1;
    loadJournalFromStorage();
}

export function clearEditorHistory() {
    journal = [];
    journalCursor = -1;
    if (storageKeyRef) {
        try {
            localStorage.removeItem(storageKeyRef);
        } catch (_) { /* ignore */ }
    }
}

/** Punto inicial al cargar el capítulo (no dispara guardado en nube). */
export function seedEditorHistoryBaseline(clips, viewportBpm, totalDurationSec) {
    if (!myLocutorIdRef) return;
    const snap = captureEditorSnapshot(clips, viewportBpm, totalDurationSec);
    journal = [{
        id: newEntryId(),
        ts: Date.now(),
        authorEmail: myEmailRef,
        authorName: myNameRef || myEmailRef || 'Tú',
        label: 'Estado al abrir',
        snapshot: snap
    }];
    journalCursor = 0;
    persistJournal();
}

/** @deprecated Usar commitEditorHistory; mantiene compatibilidad con gestos en curso. */
export function pushUndoHistory(clips, viewportBpm, totalDurationSec) {
    if (isRestoring || !myLocutorIdRef) return;
    const snap = captureEditorSnapshot(clips, viewportBpm, totalDurationSec);
    if (journal.length === 0) {
        seedEditorHistoryBaseline(clips, viewportBpm, totalDurationSec);
        return;
    }
    const last = journal[journalCursor]?.snapshot;
    if (last && JSON.stringify(last) === JSON.stringify(snap)) return;
}

/**
 * Registra un cambio confirmado (después de editar).
 * @param {object} clips
 * @param {number} viewportBpm
 * @param {number} totalDurationSec
 * @param {{ label?: string, authorEmail?: string, authorName?: string, remote?: boolean }} meta
 */
export function commitEditorHistory(clips, viewportBpm, totalDurationSec, meta = {}) {
    if (isRestoring || !myLocutorIdRef) return;
    const snap = captureEditorSnapshot(clips, viewportBpm, totalDurationSec);
    const last = journal[journalCursor]?.snapshot;
    if (last && JSON.stringify(last) === JSON.stringify(snap)) return;

    if (journalCursor < journal.length - 1) {
        journal = journal.slice(0, journalCursor + 1);
    }

    journal.push({
        id: newEntryId(),
        ts: Date.now(),
        authorEmail: meta.authorEmail || myEmailRef,
        authorName: meta.authorName || myNameRef || myEmailRef || 'Editor',
        label: meta.label || 'Edición',
        remote: !!meta.remote,
        snapshot: snap
    });

    while (journal.length > MAX_HISTORY) {
        journal.shift();
    }
    journalCursor = journal.length - 1;
    persistJournal();
}

/** Entrada remota (otro editor guardó en la nube). */
export function pushRemoteEditorHistory(clips, viewportBpm, totalDurationSec, {
    authorEmail = '',
    authorName = '',
    label = 'Cambio de otro editor'
} = {}) {
    if (isRestoring || !myLocutorIdRef) return;
    if (authorEmail && authorEmail === myEmailRef) return;
    commitEditorHistory(clips, viewportBpm, totalDurationSec, {
        label,
        authorEmail,
        authorName: authorName || authorEmail || 'Otro editor',
        remote: true
    });
}

export function canUndo() {
    return journalCursor > 0;
}

export function canRedo() {
    return journalCursor >= 0 && journalCursor < journal.length - 1;
}

export function listHistoryEntries({ scope = 'all' } = {}) {
    return journal.map((entry, index) => ({
        index,
        id: entry.id,
        ts: entry.ts,
        authorEmail: entry.authorEmail,
        authorName: entry.authorName,
        label: formatEntryLabel(entry),
        remote: !!entry.remote,
        isCurrent: index === journalCursor,
        isMine: !entry.authorEmail || entry.authorEmail === myEmailRef
    })).filter((row) => {
        if (scope === 'mine') return row.isMine;
        return true;
    }).reverse();
}

export function restoreHistoryToIndex(index, clips, viewportBpm, totalDurationSec) {
    if (index < 0 || index >= journal.length) return { clips, viewportBpm, totalDurationSec, ok: false };
    isRestoring = true;
    const entry = journal[index];
    const { clips: nextClips, snapshot } = restoreSnapshot(clips, entry.snapshot);
    journal = journal.slice(0, index + 1);
    journalCursor = index;
    persistJournal();
    isRestoring = false;
    return {
        clips: nextClips,
        viewportBpm: snapshot.viewportBpm ?? viewportBpm,
        totalDurationSec: snapshot.totalDurationSec ?? totalDurationSec,
        ok: true,
        label: entry.label
    };
}

export function undoEdit(clips, viewportBpm, totalDurationSec) {
    if (!canUndo()) return { clips, viewportBpm, totalDurationSec, ok: false };
    return restoreHistoryToIndex(journalCursor - 1, clips, viewportBpm, totalDurationSec);
}

export function redoEdit(clips, viewportBpm, totalDurationSec) {
    if (!canRedo()) return { clips, viewportBpm, totalDurationSec, ok: false };
    return restoreHistoryToIndex(journalCursor + 1, clips, viewportBpm, totalDurationSec);
}

export function getHistoryCursor() {
    return journalCursor;
}

export function getHistoryLength() {
    return journal.length;
}
