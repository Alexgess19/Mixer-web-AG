/**
 * Estados del capítulo en el editor y participación del locutor.
 */
import { normalizeEmail } from './scheduleRoute.js';

/** @typedef {'en_produccion'|'grabado'|'emitido'} ChapterEditorStatus */

/**
 * Emitido: salió al aire en la fecha programada.
 * Grabado: mezcla final guardada (un solo archivo), edición cerrada.
 * En producción: extractos en edición, aún sin mezcla publicada.
 */
export function getChapterEditorStatus(cap) {
    if (!cap) return 'en_produccion';
    if (cap.publicado === true || cap.estado === 'publicado') return 'emitido';
    if (
        cap.audio_url
        && (
            cap.audios_bloqueados
            || cap.mezcla_generada_en
            || cap.estado === 'aprobado_publicacion'
        )
    ) {
        return 'grabado';
    }
    return 'en_produccion';
}

export const CHAPTER_STATUS_LABELS = {
    en_produccion: 'En producción',
    grabado: 'Grabado',
    emitido: 'Emitido'
};

export function getChapterStatusBadgeClass(status) {
    const map = {
        en_produccion: 'chapter-status--produccion',
        grabado: 'chapter-status--grabado',
        emitido: 'chapter-status--emitido'
    };
    return map[status] || 'chapter-status--produccion';
}

export function userParticipatedInChapter(cap, { email, uid } = {}) {
    if (!cap) return false;
    const norm = normalizeEmail(email);
    if (uid && cap.host_uid === uid) return true;
    if (cap.proyecto_editor && norm) {
        const locsEditor = cap.locutores_activos || [];
        if (locsEditor.some((l) => normalizeEmail(l.email || l.correo) === norm)) return true;
    }
    if (norm && normalizeEmail(cap.edicion_timeline_por) === norm) return true;
    const locs = cap.locutores_activos || [];
    if (locs.some((l) => l.id === uid || normalizeEmail(l.email || l.correo) === norm)) return true;
    const editores = cap.editores_activos || {};
    for (const info of Object.values(editores)) {
        if (normalizeEmail(info?.email) === norm) return true;
    }
    return false;
}

export function chapterActivityMs(cap) {
    const candidates = [
        cap.grabado_en,
        cap.mezcla_generada_en,
        cap.guardado_en,
        cap.actualizado_en,
        cap.edicion_timeline_en,
        cap.publicado_en,
        cap.inicio,
        cap.creado_en
    ];
    let best = 0;
    for (const ts of candidates) {
        let ms = 0;
        if (ts?.toDate) ms = ts.toDate().getTime();
        else if (typeof ts === 'string') ms = new Date(ts).getTime();
        else if (typeof ts === 'number') ms = ts;
        if (!Number.isNaN(ms) && ms > best) best = ms;
    }
    if (best > 0) return best;
    return (cap.numero || 0) * 1_000_000;
}
