/**
 * Nombres de capítulo según grilla: si no se renombra en los 15 min pre-emisión,
 * se usa "ProgramaX, Capítulo N".
 */
import { LOCUTOR_PRESHOW_MIN, isInPreShowWindow, getChapterTargetOccurrence } from './scheduleRoute.js';

export function defaultChapterName(programTitle, chapterNumber) {
    const title = (programTitle || 'Programa').trim();
    return `${title}, Capítulo ${chapterNumber}`;
}

export function shouldApplyDefaultChapterName({
    programs,
    programId,
    now = new Date(),
    currentName,
    userEditedManually
}) {
    if (userEditedManually) return false;
    const trimmed = (currentName || '').trim();
    if (trimmed && !/^Capítulo\s+\d+$/i.test(trimmed)) return false;

    const target = getChapterTargetOccurrence(programs, now);
    if (!target.occurrence || target.occurrence.id !== programId) return false;
    if (target.mode === 'live') {
        return !trimmed || /^Capítulo\s+\d+$/i.test(trimmed);
    }
    return target.mode === 'next' && isInPreShowWindow(now, target.occurrence);
}

export { LOCUTOR_PRESHOW_MIN };
