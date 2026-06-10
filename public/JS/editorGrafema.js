/**
 * Alta, baja, importación y exportación de espectrogramas en la rama del locutor.
 */
import { getStorage, ref, uploadBytesResumable, getDownloadURL, deleteObject } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-storage.js';
import { updateDoc, serverTimestamp } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';
import { getLocutorGrafemaStoragePathForScope } from './capituloRoutes.js';
import {
    appendTrozoToGrafema,
    createAnadidoGrafema,
    createTrozoAtPergamino,
    ensureGrafemasLocutorBranch,
    getGrafemasLocutorForCap,
    buildTrackId,
    newGrafemaId,
    PRINCIPAL_GRAFEMA_ID,
    normalizeGrafemaBpm,
    serializeGrafemasLocutorFromClips
} from './grafemaModel.js';
import {
    attachLiveRecordingStream,
    beginGrafemaLiveRecording,
    cancelGrafemaLiveRecording,
    decodeFileToAudioBuffer,
    finalizeGrafemaLiveRecording,
    getClipsForBounce,
    getEditorClips,
    getEditorTimeline,
    getTimelineDurationSec,
    getPlayheadSec,
    getTrackDefs,
    appendGrafemaTrackToEditor,
    loadGrafemaFromCapPublic,
    mergeTrackClipsFromGrafema,
    previewGrafemaAudioOnTimeline,
    refreshTrackLaneClips,
    removeGrafemaTrackFromEditor,
    replaceTrackAudioFromGrafema,
    upsertClipFromTrozo,
    updateGrafemaTrackLabel,
    setEditorStatus,
    stopTransportPlayback,
    recordEditBeforeChange,
    commitEdit
} from './editor.js';
import { notifyLocalChapterMutation } from './editorRealtime.js';
import { formatNetworkAwareError, isBrowserOnline, isLikelyNetworkError } from './networkStatus.js';
import { getEditorInputAudioConstraints } from './editorAudioDevices.js';

let ctx = null;
let pendingRecordingUpload = null;

export function initEditorGrafemaController(options) {
    ctx = options;
}

function getLocutorNombre(locutorId) {
    const loc = (ctx.getLocutores?.() || []).find((l) => l.id === locutorId);
    return loc?.nombre || locutorId;
}

async function probeAudioDurationMs(fileOrUrl) {
    const tmp = new Audio();
    let blobUrl = null;
    try {
        if (fileOrUrl instanceof File || fileOrUrl instanceof Blob) {
            blobUrl = URL.createObjectURL(fileOrUrl);
            tmp.src = blobUrl;
        } else {
            tmp.src = fileOrUrl;
        }
        await new Promise((res, rej) => {
            tmp.onloadedmetadata = () => res();
            tmp.onerror = () => rej(new Error('metadata'));
        });
        return Math.round((tmp.duration || 0) * 1000);
    } catch (_) {
        return 0;
    } finally {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
    }
}

async function uploadGrafemaAudio(file, grafemaId) {
    const scope = ctx.getStorageScope?.();
    const folderSlug = ctx.getFolderSlug();
    if (!scope || !folderSlug) {
        throw new Error('No hay proyecto activo para guardar audio.');
    }
    const ext = (file.name.split('.').pop() || 'webm').toLowerCase().slice(0, 5);
    const stamp = Date.now();
    const path = getLocutorGrafemaStoragePathForScope(
        scope,
        folderSlug,
        getLocutorNombre(ctx.getMyLocutorId()),
        grafemaId,
        `fuente_${stamp}.${ext}`
    );
    const storage = getStorage(ctx.app);
    const storageRef = ref(storage, path);
    await new Promise((resolve, reject) => {
        uploadBytesResumable(storageRef, file, { contentType: file.type || 'audio/webm' })
            .on('state_changed', null, reject, resolve);
    });
    const url = await getDownloadURL(storageRef);
    return { url, path };
}

async function persistGrafemasLocutor(extra = {}) {
    const capRef = ctx.getCapRef();
    const clips = getEditorClips();
    const trackDefs = getTrackDefs();
    const prev = getGrafemasLocutorForCap(ctx.getCapData(), ctx.getLocutores?.() || []);
    const grafemas_locutor = serializeGrafemasLocutorFromClips(
        clips,
        prev,
        trackDefs
    );

    await updateDoc(capRef, {
        grafemas_locutor,
        edicion_timeline: getEditorTimeline(),
        edicion_pergamino_duracion_sec: Math.floor(getTimelineDurationSec()),
        edicion_timeline_por: ctx.getMyEmail(),
        edicion_timeline_en: serverTimestamp(),
        actualizado_en: serverTimestamp(),
        ...extra
    });
    ctx.patchCapGrafemasLocutor?.(grafemas_locutor);
    notifyLocalChapterMutation();
    return grafemas_locutor;
}

let activeRecording = null;

export async function addEmptyPergaminoFranja(nombre) {
    if (!ctx?.getCapRef()) return;
    const locutorId = ctx.getMyLocutorId();
    if (!locutorId) {
        alert('No se detectó tu locutor en este programa.');
        return;
    }
    if (ctx.isReadOnly?.()) return;

    const cap = ctx.getCapData();
    const locutores = ctx.getLocutores?.() || [];
    const prev = getGrafemasLocutorForCap(cap, locutores);
    const root = JSON.parse(JSON.stringify(prev));
    ensureGrafemasLocutorBranch(root, locutorId);

    const anadidos = (root[locutorId].grafemas || []).filter((g) => g.tipo === 'anadido').length;
    const grafemaId = newGrafemaId();
    const grafema = createAnadidoGrafema({
        locutorId,
        nombre: nombre || `Espectrograma ${anadidos + 1}`,
        creadoPorUid: ctx.getMyUid(),
        creadoPorEmail: ctx.getMyEmail()
    });
    grafema.id = grafemaId;
    root[locutorId].grafemas.push(grafema);

    await updateDoc(ctx.getCapRef(), {
        grafemas_locutor: root,
        actualizado_en: serverTimestamp(),
        estado: cap.estado === 'pendiente_edicion' ? 'en_edicion' : (cap.estado || 'en_edicion')
    });

    ctx.patchCapGrafemasLocutor?.(root);
    notifyLocalChapterMutation();
    appendGrafemaTrackToEditor(grafema, locutorId, locutores);
}

export async function renameGrafema(locutorId, grafemaId, nombre) {
    if (!ctx?.getCapRef() || !nombre) return;
    const cap = ctx.getCapData();
    const locutores = ctx.getLocutores?.() || [];
    const root = JSON.parse(JSON.stringify(getGrafemasLocutorForCap(cap, locutores)));
    const gf = root[locutorId]?.grafemas?.find((g) => g.id === grafemaId);
    if (!gf) return;
    gf.nombre = nombre;
    await updateDoc(ctx.getCapRef(), {
        grafemas_locutor: root,
        actualizado_en: serverTimestamp()
    });
    ctx.patchCapGrafemasLocutor?.(root);
    notifyLocalChapterMutation();
    updateGrafemaTrackLabel(locutorId, grafemaId, nombre);
}

/** Descarga y muestra en el pergamino un espectrograma ya guardado en Firebase. */
export async function loadGrafemaAudioFromCap(locutorId, grafemaId) {
    if (!ctx?.getCapRef()) return;
    const cap = ctx.getCapData();
    const locutores = ctx.getLocutores?.() || [];
    const root = getGrafemasLocutorForCap(cap, locutores);
    const gf = root[locutorId]?.grafemas?.find((g) => g.id === grafemaId);
    if (!gf?.audio_url && !gf?.storage_path) {
        return false;
    }
    const trackId = buildTrackId(locutorId, grafemaId, gf.kind || 'mic');
    const label = gf.nombre || trackId;
    setEditorStatus('Cargando espectrograma desde Firebase…');
    await mergeTrackClipsFromGrafema(gf, trackId, label, gf.kind || 'mic');
    setEditorStatus('Espectrograma cargado. Clic derecho en un fragmento → BPM → Analizar BPM.');
    return true;
}

export async function setGrafemaAudioFromFile(locutorId, grafemaId, file, options = {}) {
    if (!file || !ctx?.getCapRef()) return;
    if (!options.skipHistory) recordEditBeforeChange();
    const grafemaIdUse = grafemaId || newGrafemaId();
    const startSec = typeof options.startSecAt === 'number'
        ? Math.max(0, options.startSecAt)
        : getPlayheadSec();
    const trackId = buildTrackId(locutorId, grafemaIdUse, 'mic');
    const locName = getLocutorNombre(locutorId);
    const grafemasRoot = getGrafemasLocutorForCap(ctx.getCapData(), ctx.getLocutores?.() || []);
    const gfExisting = grafemasRoot[locutorId]?.grafemas?.find((g) => g.id === grafemaIdUse);
    const label = gfExisting?.nombre || `${locName} — Espectrograma`;

    setEditorStatus('Decodificando audio…');
    let audioBuf = options.audioBuffer || null;
    if (!audioBuf) {
        try {
            audioBuf = await decodeFileToAudioBuffer(file);
        } catch (err) {
            console.warn('[grafema] decode:', err.message);
        }
    }
    if (audioBuf) {
        await previewGrafemaAudioOnTimeline({
            trackId,
            grafemaId: grafemaIdUse,
            label,
            kind: 'mic',
            audioBuffer: audioBuf,
            startSec
        });
    }

    setEditorStatus('Subiendo audio a Firebase…');
    const durationMsLocal = audioBuf
        ? Math.round(audioBuf.duration * 1000)
        : await probeAudioDurationMs(file);
    const { url, path } = await uploadGrafemaAudio(file, grafemaIdUse);
    const durationMs = durationMsLocal || (await probeAudioDurationMs(url));

    const cap = ctx.getCapData();
    const locutores = ctx.getLocutores?.() || [];
    const root = JSON.parse(JSON.stringify(getGrafemasLocutorForCap(cap, locutores)));
    ensureGrafemasLocutorBranch(root, locutorId);
    let gf = root[locutorId].grafemas.find((g) => g.id === grafemaIdUse);

    const trozo = durationMs > 0
        ? createTrozoAtPergamino(startSec, durationMs, 0, {
            id: options.trozoId,
            audioUrl: url,
            storagePath: path
        })
        : null;

    if (!gf) {
        gf = createAnadidoGrafema({
            locutorId,
            nombre: file.name.replace(/\.[^.]+$/, '') || 'Espectrograma',
            audioUrl: url,
            storagePath: path,
            creadoPorUid: ctx.getMyUid(),
            creadoPorEmail: ctx.getMyEmail(),
            durationMs: 0
        });
        gf.id = grafemaIdUse;
        if (trozo) appendTrozoToGrafema(gf, trozo);
        else {
            gf.audio_url = url;
            gf.storage_path = path;
        }
        root[locutorId].grafemas.push(gf);
    } else {
        gf.audio_url = url;
        gf.storage_path = path;
        if (trozo) appendTrozoToGrafema(gf, trozo);
    }

    const branch = root[locutorId];
    branch.pergamino_extento_ms = Math.max(
        branch.pergamino_extento_ms || 0,
        gf.pergamino_fin_ms || 0
    );

    await updateDoc(ctx.getCapRef(), {
        grafemas_locutor: root,
        actualizado_en: serverTimestamp(),
        estado: cap.estado === 'pendiente_edicion' ? 'en_edicion' : (cap.estado || 'en_edicion')
    });

    ctx.patchCapGrafemasLocutor?.(root);
    notifyLocalChapterMutation();
    const clips = getEditorClips();
    for (let i = clips.length - 1; i >= 0; i--) {
        if (String(clips[i].id).startsWith('preview_') && clips[i].trackId === trackId) {
            clips.splice(i, 1);
        }
    }
    if (trozo) {
        await upsertClipFromTrozo({
            grafema: gf,
            trackId,
            label,
            kind: gf.kind || 'mic',
            trozo,
            audioBuffer: audioBuf
        });
    }
    setEditorStatus('Capa añadida. Clic derecho en el fragmento → BPM → Analizar BPM si necesitas tempo.');
    if (!options.skipHistory) commitEdit();
}

export async function addGrafemaFromFile(file, nombre) {
    if (!file || !ctx?.getCapRef()) return;
    const locutorId = ctx.getMyLocutorId();
    if (!locutorId) {
        alert('No se detectó tu locutor en este programa.');
        return;
    }
    if (ctx.isReadOnly?.()) {
        alert('El capítulo está cerrado; no puedes añadir espectrogramas.');
        return;
    }

    const grafemaId = newGrafemaId();
    const startSec = getPlayheadSec();
    const durationMsLocal = await probeAudioDurationMs(file);
    const { url, path } = await uploadGrafemaAudio(file, grafemaId);
    const durationMs = durationMsLocal || (await probeAudioDurationMs(url));

    const cap = ctx.getCapData();
    const locutores = ctx.getLocutores?.() || [];
    const prev = getGrafemasLocutorForCap(cap, locutores);
    const root = JSON.parse(JSON.stringify(prev));
    ensureGrafemasLocutorBranch(root, locutorId);

    const grafema = createAnadidoGrafema({
        locutorId,
        nombre: nombre || file.name.replace(/\.[^.]+$/, '') || 'Espectrograma añadido',
        audioUrl: url,
        storagePath: path,
        creadoPorUid: ctx.getMyUid(),
        creadoPorEmail: ctx.getMyEmail(),
        durationMs: 0
    });
    grafema.id = grafemaId;
    if (durationMs > 0) {
        appendTrozoToGrafema(
            grafema,
            createTrozoAtPergamino(startSec, durationMs, 0, { audioUrl: url, storagePath: path })
        );
    }
    root[locutorId].grafemas.push(grafema);
    root[locutorId].pergamino_extento_ms = Math.max(
        root[locutorId].pergamino_extento_ms || 0,
        grafema.pergamino_fin_ms || 0
    );

    await updateDoc(ctx.getCapRef(), {
        grafemas_locutor: root,
        actualizado_en: serverTimestamp(),
        estado: cap.estado === 'pendiente_edicion' ? 'en_edicion' : (cap.estado || 'en_edicion')
    });

    ctx.patchCapGrafemasLocutor?.(root);
    notifyLocalChapterMutation();
    appendGrafemaTrackToEditor(grafema, locutorId, locutores);
    const trackId = buildTrackId(locutorId, grafemaId, 'mic');
    recordEditBeforeChange();
    await replaceTrackAudioFromGrafema(
        grafema,
        trackId,
        grafema.nombre || 'Espectrograma añadido',
        'mic'
    );
    commitEdit();
}

export async function deleteGrafema(locutorId, grafemaId) {
    if (!ctx?.getCapRef() || grafemaId === PRINCIPAL_GRAFEMA_ID) return;
    if (ctx.isReadOnly?.()) {
        alert('No se puede eliminar en modo solo lectura.');
        return;
    }
    if (!confirm('¿Eliminar este espectrograma añadido y sus trozos del pergamino?')) return;

    const cap = ctx.getCapData();
    const locutores = ctx.getLocutores?.() || [];
    const prev = getGrafemasLocutorForCap(cap, locutores);
    const root = JSON.parse(JSON.stringify(prev));
    const branch = root[locutorId];
    if (!branch) return;

    const gf = branch.grafemas.find((g) => g.id === grafemaId);
    branch.grafemas = branch.grafemas.filter((g) => g.id !== grafemaId);

    await updateDoc(ctx.getCapRef(), {
        grafemas_locutor: root,
        actualizado_en: serverTimestamp()
    });

    if (gf?.storage_path) {
        try {
            const storage = getStorage(ctx.app);
            await deleteObject(ref(storage, gf.storage_path));
        } catch (_) {}
    }

    ctx.patchCapGrafemasLocutor?.(root);
    notifyLocalChapterMutation();
    recordEditBeforeChange();
    removeGrafemaTrackFromEditor(buildTrackId(locutorId, grafemaId, 'mic'));
    commitEdit();
}

export async function exportGrafemaWav(locutorId, grafemaId) {
    const trackId = grafemaId === PRINCIPAL_GRAFEMA_ID
        ? `mic_${locutorId}`
        : `mic_${locutorId}__${grafemaId}`;
    const clips = getClipsForBounce().filter((c) => c.trackId === trackId);
    if (!clips.length) {
        alert('No hay audio cargado en este espectrograma.');
        return;
    }
    const { bounceTimelineToBuffer, audioBufferToWavBlob } = await import('./editorMix.js');
    const maxEnd = Math.max(
        ...clips.map((c) => (c.startSec || 0) + ((c.trimEnd ?? c.durationSec) - (c.trimStart || 0)))
    );
    const buf = await bounceTimelineToBuffer(clips, maxEnd + 1, { includeMix: false });
    const blob = audioBufferToWavBlob(buf);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `espectrograma_${grafemaId}.wav`;
    a.click();
    URL.revokeObjectURL(a.href);
}

export async function toggleRecordGrafema(locutorId, grafemaId, buttonEl) {
    if (!ctx?.getCapRef()) return;
    if (ctx.isReadOnly?.()) {
        alert('El capítulo está cerrado; no puedes grabar.');
        return;
    }

    if (activeRecording?.grafemaId === grafemaId) {
        const rec = activeRecording;
        activeRecording = null;
        if (buttonEl) {
            buttonEl.textContent = 'Grabar';
            buttonEl.classList.remove('is-recording');
        }
        stopTransportPlayback();
        rec.recorder.stop();
        return;
    }

    if (activeRecording) {
        alert('Ya hay una grabación en curso en otro espectrograma.');
        return;
    }

    const startPlayheadSec = getPlayheadSec();
    const trackId = buildTrackId(locutorId, grafemaId, 'mic');
    const locName = getLocutorNombre(locutorId);
    const rootPreview = getGrafemasLocutorForCap(ctx.getCapData(), ctx.getLocutores?.() || []);
    const gf = rootPreview[locutorId]?.grafemas?.find((g) => g.id === grafemaId);
    const label = gf?.nombre || `${locName} — Espectrograma`;

    try {
        const stream = await navigator.mediaDevices.getUserMedia(getEditorInputAudioConstraints());
        const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
            ? 'audio/webm;codecs=opus'
            : (MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '');
        const recorder = mimeType
            ? new MediaRecorder(stream, { mimeType })
            : new MediaRecorder(stream);
        const chunks = [];

        beginGrafemaLiveRecording({
            trackId,
            grafemaId,
            label,
            kind: 'mic',
            startSec: startPlayheadSec
        });
        await attachLiveRecordingStream(stream);

        recorder.ondataavailable = (e) => {
            if (e.data?.size) chunks.push(e.data);
        };

        recorder.onstop = async () => {
            stream.getTracks().forEach((t) => t.stop());
            stopTransportPlayback();
            const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
            if (!blob.size) {
                cancelGrafemaLiveRecording();
                alert('La grabación quedó vacía.');
                return;
            }
            setEditorStatus('Procesando grabación…');
            const savedClip = await finalizeGrafemaLiveRecording(blob);
            const file = new File([blob], `grabacion_${grafemaId}.webm`, { type: blob.type });
            try {
                let audioBuf = savedClip?.audioBuffer || null;
                if (!audioBuf) {
                    try {
                        audioBuf = await decodeFileToAudioBuffer(file);
                    } catch (_) {}
                }
                await setGrafemaAudioFromFile(locutorId, grafemaId, file, {
                    startSecAt: startPlayheadSec,
                    audioBuffer: audioBuf,
                    trozoId: savedClip?.id,
                    skipHistory: true
                });
                pendingRecordingUpload = null;
            } catch (err) {
                if (isLikelyNetworkError(err)) {
                    pendingRecordingUpload = { locutorId, grafemaId, file, startSecAt: startPlayheadSec };
                    alert(
                        'Sin conexión: la grabación se ve en el editor pero falta subirla. '
                        + 'Al recuperar internet se subirá sola; si no, usa «Cargar audio».'
                    );
                } else {
                    alert(`Error al guardar grabación: ${formatNetworkAwareError(err)}`);
                }
            }
        };

        activeRecording = { locutorId, grafemaId, recorder, stream, startPlayheadSec };
        recorder.start(250);
        if (buttonEl) {
            buttonEl.textContent = '■ Parar';
            buttonEl.classList.add('is-recording');
        }
    } catch (err) {
        cancelGrafemaLiveRecording();
        console.warn('[grafema] mic:', err);
        alert('No se pudo acceder al micrófono. Revisa el selector de entrada en la barra superior.');
    }
}

export async function retryPendingRecordingUpload() {
    if (!pendingRecordingUpload || !isBrowserOnline() || !ctx?.getCapRef()) return false;
    const job = pendingRecordingUpload;
    pendingRecordingUpload = null;
    try {
        await setGrafemaAudioFromFile(job.locutorId, job.grafemaId, job.file, {
            startSecAt: job.startSecAt
        });
        return true;
    } catch (err) {
        if (isLikelyNetworkError(err)) {
            pendingRecordingUpload = job;
        } else {
            alert(`Error al subir grabación pendiente: ${formatNetworkAwareError(err)}`);
        }
        return false;
    }
}

export async function saveGrafemasFromEditor() {
    if (!ctx?.getCapRef()) return null;
    return persistGrafemasLocutor({
        estado: ctx.getCapData()?.estado === 'pendiente_edicion'
            ? 'en_edicion'
            : (ctx.getCapData()?.estado || 'en_edicion')
    });
}
