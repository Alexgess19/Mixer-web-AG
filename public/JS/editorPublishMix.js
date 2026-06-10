/**
 * Genera y sube la mezcla final oficial (solo tras votación 50%+1 en el editor).
 */
import { getStorage, ref, uploadBytesResumable, getDownloadURL } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-storage.js';
import { getMasterPublishedMixPath } from './capituloRoutes.js';
import { exportEditedMixWav, getTimelineDurationSec } from './editor.js';

export async function uploadFinalMixFromEditor(app, programId, folderSlug, wavBlob) {
    const storage = getStorage(app);
    const path = getMasterPublishedMixPath(programId, folderSlug);
    const storageRef = ref(storage, path);
    await new Promise((resolve, reject) => {
        uploadBytesResumable(storageRef, wavBlob, { contentType: 'audio/wav' })
            .on('state_changed', null, reject, resolve);
    });
    return getDownloadURL(storageRef);
}

/** Mezcla a partir de los extractos editados en el timeline (no usa mezcla previa). */
export async function buildFinalMixForChapter(app, programId, folderSlug) {
    const wavBlob = await exportEditedMixWav();
    const url = await uploadFinalMixFromEditor(app, programId, folderSlug, wavBlob);
    return {
        url,
        duracion_ms: Math.round(getTimelineDurationSec() * 1000)
    };
}
