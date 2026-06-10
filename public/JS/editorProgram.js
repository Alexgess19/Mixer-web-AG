/**
 * Editor de capítulo: rutas/carpetas, chat, voz, guardar proyecto con votación.
 */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js';
import { getAuth, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js';
import {
    getFirestore, doc, getDoc, setDoc, updateDoc, onSnapshot, serverTimestamp, collection, getDocs, deleteField, increment, query, where, deleteDoc
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';
import { createEditorChatController, editorPresenceKey, isEditorOnline } from './editorChat.js';
import { formatProgramScheduleLabel, isEmailAuthorizedForProgram, normalizeEmail } from './scheduleRoute.js';
import { countApprovalVotes } from './capituloRecording.js';
import {
    buildRutasAnterioresLabel,
    formatCountdown,
    formatDateDMY,
    msUntilAir,
    getNextProgramAirMs,
    chapterHasStemTracks,
    slugifyCapituloNombre,
    formatProximaEmisionLabel
} from './capituloRoutes.js';
import {
    migrateStorageFolder,
    rewriteGrafemasAfterStorageMigrate
} from './editorStorageMigrate.js';
import { buildFinalMixForChapter } from './editorPublishMix.js';
import {
    CHAPTER_STATUS_LABELS,
    chapterActivityMs,
    getChapterEditorStatus,
    getChapterStatusBadgeClass,
    userParticipatedInChapter
} from './editorChapterStatus.js';
import { getGrafemasLocutorForCap, normalizeLocutoresList } from './grafemaModel.js';
import {
    addEmptyPergaminoFranja,
    deleteGrafema,
    exportGrafemaWav,
    initEditorGrafemaController,
    renameGrafema,
    saveGrafemasFromEditor,
    setGrafemaAudioFromFile,
    toggleRecordGrafema
} from './editorGrafema.js';
import {
    applyRemoteChapterGrafemas,
    applyRemoteChapterTimelineMeta,
    flushRealtimeSave,
    initEditorRealtime,
    markRealtimeSynced,
    markChapterLoadSettled,
    scheduleRealtimeSave
} from './editorRealtime.js';
import { isBrowserOnline } from './networkStatus.js';
import { retryPendingRecordingUpload } from './editorGrafema.js';
import {
    getEditorInputAudioConstraints,
    initEditorAudioDeviceSelectors
} from './editorAudioDevices.js';
import {
    initEditorFromChapter,
    ensureEditorUiReady,
    initEditorBpmUi,
    setWorkspaceLoading,
    initEditorEmpty,
    initEditorStorageApp,
    getEditorTimeline,
    setMyLocutorId,
    getMyLocutorId,
    setPergaminoStripHandlers,
    updateAddPergaminoButton,
    setUndoRedoUiCallback,
    performUndo,
    performRedo,
    refreshEditorPlaybackSink,
    initEditorHistoryContext,
    seedChapterEditorHistory,
    restoreToHistoryIndex,
    getEditorHistoryLength
} from './editor.js';
import { initEditorHistoryPanel } from './editorHistoryPanel.js';

const firebaseConfig = {
    apiKey: 'AIzaSyAW1h7AEYIKegBM6qODoFNRSwSv8m8Tp7I',
    authDomain: 'radio-cola.firebaseapp.com',
    projectId: 'radio-cola',
    storageBucket: 'radio-cola.firebasestorage.app'
};

const app  = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db   = getFirestore(app);

const params = new URLSearchParams(location.search);
let programId = params.get('program');
let capId     = params.get('cap');
let tempProjectId = params.get('temp');

const editorTitle   = document.getElementById('editor-chapter-title');
const editorMeta    = document.getElementById('editor-chapter-meta');
const editorRutas   = document.getElementById('editor-rutas-anteriores');
const lockedBanner  = document.getElementById('editor-locked-banner');
const countdownEl   = document.getElementById('editor-countdown');
const presenceEl    = document.getElementById('edit-presence-avatars');
const saveModal     = document.getElementById('save-project-modal');
const saveModalVote = document.getElementById('save-modal-vote-status');
const btnSaveProject = document.getElementById('btn-save-project');
const btnPublish    = document.getElementById('btn-publish-chapter');
const modalVoteYes  = document.getElementById('modal-vote-yes');
const modalVoteNo   = document.getElementById('modal-vote-no');
const modalCancel   = document.getElementById('modal-cancel');
const voiceStatus   = document.getElementById('voice-status');
const btnVoice      = document.getElementById('btn-voice-call');
const btnLoadChapter = document.getElementById('btn-load-chapter');
const btnNewProject = document.getElementById('btn-new-project');
const btnProjectMenu = document.getElementById('btn-project-menu');
const projectMenuDropdown = document.getElementById('editor-project-menu-dropdown');
const loadChapterModal = document.getElementById('load-chapter-modal');
const chapterPickerList = document.getElementById('chapter-picker-list');
const chapterPickerLoading = document.getElementById('chapter-picker-loading');
const chapterPickerEmpty = document.getElementById('chapter-picker-empty');
const newProjectModal = document.getElementById('new-project-modal');
const newProjectNameInput = document.getElementById('new-project-name');
const newProjectProgramSelect = document.getElementById('new-project-program');
const newProjectChaptersList = document.getElementById('new-project-chapters-list');
const newProjectChaptersLoading = document.getElementById('new-project-chapters-loading');
const newProjectChaptersEmpty = document.getElementById('new-project-chapters-empty');
const newProjectAcceptBtn = document.getElementById('new-project-accept');
const newProjectCancelBtn = document.getElementById('new-project-cancel');
const btnAssignEmision = document.getElementById('btn-assign-emision');
const assignEmisionModal = document.getElementById('assign-emision-modal');
const assignEmisionProgramSelect = document.getElementById('assign-emision-program');
const assignEmisionDetails = document.getElementById('assign-emision-details');
const assignEmisionCapituloNum = document.getElementById('assign-emision-capitulo-num');
const assignEmisionHorario = document.getElementById('assign-emision-horario');
const assignEmisionRuta = document.getElementById('assign-emision-ruta');
const assignEmisionProjectName = document.getElementById('assign-emision-project-name');
const assignEmisionAcceptBtn = document.getElementById('assign-emision-accept');
const assignEmisionCancelBtn = document.getElementById('assign-emision-cancel');

// Collab settings
const btnProjectSettings = document.getElementById('btn-project-settings');
const projectSettingsModal = document.getElementById('project-settings-modal');
const btnCloseProjectSettings = document.getElementById('btn-close-project-settings');
const projectSettingsAuthor = document.getElementById('project-settings-author');
const collabList = document.getElementById('collab-list');
const btnToggleAddCollab = document.getElementById('btn-toggle-add-collab');
const collabAddForm = document.getElementById('collab-add-form');
const collabAddEmail = document.getElementById('collab-add-email');
const collabAddUserInfo = document.getElementById('collab-add-user-info');
const collabFoundName = document.querySelector('.collab-found-name');
const collabAddRole = document.getElementById('collab-add-role');
const btnSaveCollab = document.getElementById('btn-save-collab');
const collabAddError = document.getElementById('collab-add-error');
let collabFoundUser = null;


let myEmail      = '';
let myName       = '';
let myUid        = '';
let myPhotoURL   = '';
let programData  = null;
let capData      = null;
let capRef       = null;
let allCaps      = [];
let editPeer     = null;
const editCalls  = new Map();
let localVoiceStream = null;
let voiceCallActive = false;
let countdownTimer = null;
let heartbeatTimer = null;
let speakingRaf = null;
let editorChat = null;
let prevChatMessages = [];
let scheduledPublishTimer = null;
let capSnapshotUnsub = null;
let loadChapterPromise = null;
let chapterLoadGen = 0;
let loadedChapterKey = '';
let lastChatSyncFp = '';
let lastEditoresSyncFp = '';
let lastGrafemasSyncFp = '';
let syncChatUiTimer = null;
let capSnapshotTimer = null;
let snapshotHandlerEnabled = false;

function isChapterLocked() {
    if (!capData) return true;
    const isProd = getChapterEditorStatus(capData) === 'en_produccion';
    if (!isProd) return true;

    if (capData.colaboradores) {
        const myEmailKey = myEmail.replace(/[.#$\\[\\]]/g, '_');
        const collab = capData.colaboradores[myEmailKey];
        if (collab && collab.rol === 'visualizacion') {
            return true;
        }
    }
    return false;
}

function canEditTimeline() {
    return capRef && !isChapterLocked() && capData?.estado !== 'aprobado_publicacion';
}

function isTempProjectActive() {
    return !!tempProjectId && !programId;
}

function getStorageScope() {
    if (isTempProjectActive() && capData) {
        return { type: 'temp', ownerUid: capData.owner_uid || myUid };
    }
    if (programId && capData) {
        return { type: 'program', programId };
    }
    return null;
}

function mapOwnerAsLocutorActivo() {
    const id = myUid || slugifyCapituloNombre(myEmail) || 'locutor';
    return [{
        id,
        nombre: myName || 'Locutor',
        email: myEmail,
        es_invitado: false,
        roles: []
    }];
}

function updateAssignEmisionMenuState() {
    if (!btnAssignEmision) return;
    const canAssign = isTempProjectActive() && capRef && capData?.proyecto_temporal;
    btnAssignEmision.disabled = !canAssign;
}

function teardownChapterSession() {
    chapterLoadGen += 1;
    tempProjectId = null;
    snapshotHandlerEnabled = false;
    if (syncChatUiTimer) {
        clearTimeout(syncChatUiTimer);
        syncChatUiTimer = null;
    }
    if (capSnapshotTimer) {
        clearTimeout(capSnapshotTimer);
        capSnapshotTimer = null;
    }
    stopPresenceHeartbeat();
    stopSpeakingMonitorLoop();
    editorChat?.clearAllSpeakingMonitors?.();
    if (capSnapshotUnsub) {
        capSnapshotUnsub();
        capSnapshotUnsub = null;
    }
    if (scheduledPublishTimer) {
        clearInterval(scheduledPublishTimer);
        scheduledPublishTimer = null;
    }
    if (countdownTimer) {
        clearInterval(countdownTimer);
        countdownTimer = null;
    }
    capRef = null;
    capData = null;
    programData = null;
    allCaps = [];
    prevChatMessages = [];
    editCalls.forEach((entry) => {
        try { entry.call?.close?.(); } catch (_) {}
    });
    editCalls.clear();
    voiceCallActive = false;
    localVoiceStream?.getTracks().forEach((t) => t.stop());
    localVoiceStream = null;
    if (editPeer) {
        try { editPeer.destroy(); } catch (_) {}
        editPeer = null;
    }
}

function normalizePistas(cap) {
    const pistasNorm = {};
    for (const [sid, val] of Object.entries(cap.audio_pistas || {})) {
        if (typeof val === 'string') {
            pistasNorm[sid] = {
                url: val,
                kind: sid.startsWith('music_') ? 'music' : 'mic',
                segments: [{ url: val, start_ms: 0 }]
            };
        } else if (val?.url || val?.segments?.length) {
            const segments = Array.isArray(val.segments) && val.segments.length
                ? val.segments
                : [{ url: val.url, start_ms: val.start_ms || 0, duration_ms: val.duration_ms }];
            pistasNorm[sid] = { ...val, segments };
        }
    }
    return pistasNorm;
}

function getChapterAudioLoadOpts(cap) {
    const status = getChapterEditorStatus(cap);
    if (status === 'en_produccion') {
        return {
            audioUrl: null,
            referenceAudioUrl: cap.audio_borrador_url || cap.audio_referencia_vivo || null,
            readOnly: false
        };
    }
    return {
        audioUrl: cap.audio_url || null,
        referenceAudioUrl: cap.audio_url
            ? null
            : (cap.audio_borrador_url || cap.audio_referencia_vivo || null),
        readOnly: true
    };
}

function getMyIdentity() {
    return { email: myEmail, uid: myUid, nombre: myName, photoURL: myPhotoURL };
}

function initEditorChatModule() {
    if (editorChat) return editorChat;
    editorChat = createEditorChatController({
        getCapData: () => capData,
        getMyIdentity,
        onSpeakingMonitorsChanged,
        onSendMessage: async (msg, { quoted, previous }) => {
            if (!capRef) return;
            const prev = capData?.edit_chat || [];
            await updateDoc(capRef, {
                edit_chat: [...prev, msg],
                estado: capData?.estado === 'pendiente_edicion' ? 'en_edicion' : capData?.estado,
                actualizado_en: serverTimestamp()
            });
            if (quoted && (quoted.uid === myUid || normalizeEmail(quoted.email) === myEmail)) return;
            if (quoted?.uid && quoted.uid !== myUid) {
                const notif = {
                    target_uid: quoted.uid,
                    target_email: normalizeEmail(quoted.email),
                    from_nombre: myName,
                    from_email: myEmail,
                    message_id: msg.id,
                    reply_text_preview: (msg.texto || '').slice(0, 80),
                    ts: Date.now(),
                    dismissed: false
                };
                const prevNotif = capData?.edit_chat_notifications || [];
                await updateDoc(capRef, {
                    edit_chat_notifications: [...prevNotif, notif].slice(-40)
                }).catch(() => {});
            }
        },
        elements: {
            presenceEl,
            presenceHintEl: null,
            chatList: document.getElementById('edit-chat-list'),
            chatInput: document.getElementById('edit-chat-input'),
            chatSend: document.getElementById('edit-chat-send'),
            chatCounter: document.getElementById('edit-chat-counter'),
            replyPreviewEl: document.getElementById('edit-chat-reply-preview'),
            replyPreviewTextEl: document.getElementById('edit-chat-reply-preview-text'),
            replyPreviewCancelEl: document.getElementById('edit-chat-reply-preview-cancel'),
            notificationsEl: document.getElementById('edit-chat-notifications')
        }
    });
    return editorChat;
}

function fingerprintChatMessages(messages) {
    if (!messages.length) return '0';
    const last = messages[messages.length - 1];
    return `${messages.length}:${last.id}:${last.ts ?? 0}`;
}

function fingerprintEditores(editores = {}) {
    return Object.keys(editores)
        .sort()
        .map((k) => {
            const e = editores[k] || {};
            return `${k}:${normalizeEmail(e.email)}:${e.last_seen ?? e.ts ?? 0}:${e.peer_id ?? ''}:${e.nombre ?? ''}`;
        })
        .join('|');
}

function fingerprintGrafemasCap(cap) {
    const raw = cap?.grafemas_locutor;
    if (raw && Object.keys(raw).length) {
        try {
            return `g:${JSON.stringify(raw)}`;
        } catch {
            return 'g:err';
        }
    }
    const tl = cap?.edicion_timeline;
    if (Array.isArray(tl) && tl.length) {
        const last = tl[tl.length - 1];
        return `tl:${tl.length}:${last?.clipId ?? ''}:${last?.startSec ?? ''}:${last?.trimEnd ?? ''}`;
    }
    const pistas = cap?.audio_pistas || {};
    const keys = Object.keys(pistas).sort();
    return `p:${keys.length}:${keys.join(',')}`;
}

function handleCapSnapshot(loadGen) {
    if (loadGen !== chapterLoadGen || !capData) return;
    updateChapterHeader();
    debouncedSyncChatUi();
    updateVoteUI();
    applyLockedUI();
    void tryPublishScheduledChapter();

    const hasStoredGrafemas = capData?.grafemas_locutor
        && Object.keys(capData.grafemas_locutor).length > 0;
    if (hasStoredGrafemas) {
        const nextFp = fingerprintGrafemasCap(capData);
        if (nextFp !== lastGrafemasSyncFp) {
            lastGrafemasSyncFp = nextFp;
            applyRemoteChapterGrafemas(capData);
        }
    }

    applyRemoteChapterTimelineMeta(capData);

    if (voiceCallActive) void connectToEditorPeers();
}

function syncChatUiNow() {
    const chat = initEditorChatModule();
    const rawChat = capData?.edit_chat;
    const rawLen = Array.isArray(rawChat) ? rawChat.length : 0;
    const sliceStart = rawLen > 200 ? rawLen - 200 : 0;
    const slice = Array.isArray(rawChat) ? rawChat.slice(sliceStart) : [];
    const messages = slice.map((m, i) => ({
        ...m,
        id: m.id || `legacy_${sliceStart + i}_${m.ts || 0}`
    }));
    const chatFp = `${rawLen}:${fingerprintChatMessages(messages)}`;
    const editoresFp = fingerprintEditores(capData?.editores_activos || {});

    chat.onIncomingMessages(prevChatMessages, messages);
    prevChatMessages = messages;

    if (chatFp !== lastChatSyncFp) {
        lastChatSyncFp = chatFp;
        chat.renderChat();
        chat.refreshPresenceMessageStats();
    }

    if (editoresFp !== lastEditoresSyncFp) {
        lastEditoresSyncFp = editoresFp;
        chat.renderPresence(capData?.editores_activos || {});
    } else {
        chat.refreshPresenceSpeaking();
    }

    chat.renderNotifications();
}

function syncChatUi() {
    syncChatUiNow();
}

function debouncedSyncChatUi() {
    if (syncChatUiTimer) clearTimeout(syncChatUiTimer);
    syncChatUiTimer = setTimeout(() => {
        syncChatUiTimer = null;
        syncChatUiNow();
    }, 120);
}

async function fetchAllCapsForProgram(progId, loadGen) {
    try {
        const capsSnap = await getDocs(collection(db, 'programas', progId, 'capitulos'));
        if (loadGen !== chapterLoadGen) return;
        allCaps = [];
        capsSnap.forEach((d) => allCaps.push({ id: d.id, ...d.data() }));
        updateChapterHeader();
    } catch (err) {
        console.warn('[editorProgram] lista capítulos:', err.message);
    }
}

async function touchEditorPresence(peerId = editPeer?.id) {
    if (!capRef || !myEmail || !isBrowserOnline()) return;
    const key = editorPresenceKey(myEmail);
    await updateDoc(capRef, {
        [`editores_activos.${key}`]: {
            peer_id: peerId || editPeer?.id || null,
            nombre: myName,
            email: myEmail,
            photoURL: myPhotoURL || null,
            last_seen: Date.now(),
            en_llamada: voiceCallActive
        }
    }).catch(() => {});
}

function startPresenceHeartbeat() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => { void touchEditorPresence(); }, 12_000);
    window.setTimeout(() => { void touchEditorPresence(); }, 4000);
}

function stopPresenceHeartbeat() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
}

function stopSpeakingMonitorLoop() {
    if (speakingRaf) cancelAnimationFrame(speakingRaf);
    speakingRaf = null;
}

function startSpeakingMonitorLoop() {
    if (speakingRaf) return;
    const loop = () => {
        if (!editorChat?.hasSpeakingMonitors?.()) {
            stopSpeakingMonitorLoop();
            return;
        }
        editorChat.tickSpeakingDetection();
        speakingRaf = requestAnimationFrame(loop);
    };
    loop();
}

function onSpeakingMonitorsChanged(count) {
    if (count > 0) startSpeakingMonitorLoop();
    else stopSpeakingMonitorLoop();
}

// ============================================================
// COUNTDOWN EMISIÓN
// ============================================================
function startCountdownTicker() {
    if (countdownTimer) clearInterval(countdownTimer);
    const tick = () => {
        if (!countdownEl || !programData) return;
        const ms = msUntilAir(programData);
        if (ms == null) {
            countdownEl.textContent = 'Sin horario en grilla';
            return;
        }
        countdownEl.textContent = formatCountdown(ms);
        if (ms <= 0) countdownEl.textContent = 'En horario de emisión';
    };
    tick();
    countdownTimer = setInterval(tick, 1000);
}

// ============================================================
// VOTACIÓN (modal al guardar proyecto)
// ============================================================
function updateVoteUI() {
    if (!capData || isTempProjectActive()) return;
    const locutores = programData?.locutores_autorizados || [];
    const emails    = locutores.map((l) => normalizeEmail(l.email || l.correo));
    const { si, required, total } = countApprovalVotes(capData.votos || {}, emails);
    const stemsOk = chapterHasStemTracks(capData);
    let txt = `${si} / ${required} votos conformes (${total} locutores en grilla)`;
    if (!stemsOk) txt += ' · Faltan extractos por locutor en la grabación';
    if (saveModalVote) saveModalVote.textContent = txt;
    const published = capData.estado === 'publicado' || capData.publicado;
    if (btnPublish) btnPublish.disabled = si < required || published || !stemsOk;
    if (modalVoteYes) modalVoteYes.disabled = published;
    if (modalVoteNo) modalVoteNo.disabled = published;
}

async function castVote(value) {
    if (!capRef || !myEmail) return;
    const votos = { ...(capData?.votos || {}), [myEmail]: value };
    await updateDoc(capRef, {
        votos,
        estado: 'votacion',
        votacion_solicitada: true,
        actualizado_en: serverTimestamp()
    });
    updateVoteUI();
}

function buildLocutoresDisplayName(cap) {
    if (Array.isArray(cap?.locutores_activos) && cap.locutores_activos.length) {
        return cap.locutores_activos.map((l) => l.nombre).filter(Boolean).join(', ');
    }
    return myName || 'Locutor';
}

function setSyncStatus(state) {
    const el = document.getElementById('editor-sync-status');
    if (!el) return;
    const labels = {
        pending: 'Pendiente…',
        saving: 'Guardando…',
        synced: 'En línea',
        offline: 'Sin conexión',
        error: 'Error al guardar'
    };
    el.textContent = labels[state] || '—';
    el.className = `editor-sync-status editor-sync-status--${state || ''}`;
}

let networkWatchBound = false;

function initNetworkStatusWatch() {
    if (networkWatchBound) return;
    networkWatchBound = true;
    const onOffline = () => setSyncStatus('offline');
    const onOnline = () => {
        if (capRef) {
            setSyncStatus('synced');
            void retryPendingRecordingUpload();
            void flushRealtimeSave(true);
        }
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    if (!isBrowserOnline()) onOffline();
}

async function saveEdicionTimeline() {
    if (!capRef || !canEditTimeline()) return;
    await flushRealtimeSave(true);
    const timeline = getEditorTimeline();
    const statusEl = document.getElementById('editor-status');
    if (statusEl) {
        statusEl.textContent = `${timeline.length} trozos en pergamino · sincronizado con el equipo.`;
    }
}

function wireRealtimeAndUndo() {
    initEditorHistoryContext({
        programId,
        capId,
        myEmail,
        myName
    });

    initEditorRealtime({
        getCapRef: () => capRef,
        getCapData: () => capData,
        getMyLocutorId,
        getMyEmail: () => myEmail,
        getLocutores: () => capData?.locutores_activos || [],
        isReadOnly: () => isChapterLocked(),
        setSyncStatus
    });

    setUndoRedoUiCallback((undoOk, redoOk) => {
        const locked = isChapterLocked();
        const btnUndo = document.getElementById('btn-undo');
        const btnRedo = document.getElementById('btn-redo');
        const btnHist = document.getElementById('btn-editor-history');
        if (btnUndo) btnUndo.disabled = locked || !undoOk;
        if (btnRedo) btnRedo.disabled = locked || !redoOk;
        if (btnHist) btnHist.disabled = locked || getEditorHistoryLength() < 2;
    });

    initEditorHistoryPanel({
        restoreToHistoryIndex: (index) => restoreToHistoryIndex(index),
        getHistoryLength: () => getEditorHistoryLength(),
        isReadOnly: () => isChapterLocked()
    });
}

function getFolderSlug() {
    return capData?.ruta_carpeta
        || slugifyCapituloNombre(capData?.nombre || `capitulo_${capData?.numero}`);
}

let grafemaUiWired = false;

function wireGrafemaUi() {
    initEditorBpmUi();
    const stripFileInput = document.getElementById('grafema-strip-file-input');
    let pendingStripTarget = null;

    setPergaminoStripHandlers({
        onLoad: (payload) => {
            pendingStripTarget = payload;
            stripFileInput?.click();
        },
        onRecord: (payload) => {
            void toggleRecordGrafema(payload.locutorId, payload.grafemaId, payload.button);
        },
        onExport: (payload) => {
            void exportGrafemaWav(payload.locutorId, payload.grafemaId);
        },
        onDelete: (payload) => {
            void deleteGrafema(payload.locutorId, payload.grafemaId);
        },
        onRename: (payload) => {
            void renameGrafema(payload.locutorId, payload.grafemaId, payload.nombre);
        }
    });

    if (!grafemaUiWired) {
        grafemaUiWired = true;
        stripFileInput?.addEventListener('change', async () => {
            const file = stripFileInput.files?.[0];
            stripFileInput.value = '';
            if (!file || !pendingStripTarget) return;
            try {
                await setGrafemaAudioFromFile(
                    pendingStripTarget.locutorId,
                    pendingStripTarget.grafemaId,
                    file
                );
            } catch (e) {
                alert(`No se pudo cargar el audio: ${e.message}`);
            }
            pendingStripTarget = null;
        });

        document.getElementById('btn-add-pergamino-franja')?.addEventListener('click', () => {
            if (!canEditTimeline()) {
                alert('El capítulo está cerrado.');
                return;
            }
            void addEmptyPergaminoFranja();
        });
    }
}

function openSaveProjectModal() {
    if (isTempProjectActive()) {
        alert('Los proyectos temporales se guardan automáticamente. Usa «Asignar a emisión» cuando quieras publicarlo en un programa.');
        return;
    }
    if (!canEditTimeline()) {
        alert('Este capítulo ya está guardado; solo puedes visualizarlo.');
        return;
    }
    void flushRealtimeSave(true);
    updateVoteUI();
    if (saveModal) saveModal.hidden = false;
}

async function publishChapter() {
    if (!capRef || !programData) return;
    const locutores = programData.locutores_autorizados || [];
    const emails    = locutores.map((l) => normalizeEmail(l.email || l.correo));
    const { si, required } = countApprovalVotes(capData.votos || {}, emails);
    if (si < required) {
        alert(`Se requieren al menos ${required} votos a favor (50%+1 de ${emails.length} locutores).`);
        return;
    }
    if (!chapterHasStemTracks(capData)) {
        alert('No hay extractos por locutor guardados. Graba el capítulo en el transmisor (pistas separadas) antes de publicar.');
        return;
    }

    if (!confirm(
        '¿Generar la mezcla final desde los extractos editados y publicar con el voto del equipo (50%+1)?'
    )) return;

    await saveGrafemasFromEditor();

    const statusEl = document.getElementById('editor-status');
    if (statusEl) statusEl.textContent = 'Generando mezcla final desde extractos…';

    const folderSlug = capData.ruta_carpeta
        || slugifyCapituloNombre(capData.nombre || `capitulo_${capData.numero}`);
    let masterUrl;
    let duracionMs = capData.duracion_ms || 0;
    try {
        const built = await buildFinalMixForChapter(app, programId, folderSlug);
        masterUrl = built.url;
        duracionMs = built.duracion_ms || duracionMs;
    } catch (err) {
        console.error(err);
        alert(`No se pudo generar la mezcla: ${err.message}`);
        return;
    }

    const airMs = getNextProgramAirMs(programData) || Date.now();
    const publishNow = Date.now() >= airMs;

    await updateDoc(capRef, {
        estado: publishNow ? 'publicado' : 'aprobado_publicacion',
        publicado: publishNow,
        publicado_en: publishNow ? serverTimestamp() : null,
        publicar_programado_en: new Date(airMs).toISOString(),
        audio_url: masterUrl,
        mezcla_generada_en: serverTimestamp(),
        duracion_ms: duracionMs,
        audios_bloqueados: true,
        guardado_en: serverTimestamp(),
        actualizado_en: serverTimestamp()
    });

    const programaLabel = formatProgramScheduleLabel(programData);
    const grabId = `${programId}_cap_${capData.numero || capId}`;
    const compactPublic = {
        programa_id: programId,
        programa_titulo: programData.titulo || programId,
        programa_horario: programData.inicio && programData.fin
            ? `${programData.inicio} – ${programData.fin}`
            : null,
        programa_label: programaLabel,
        capitulo_doc_id: capId,
        capitulo_numero: capData.numero,
        capitulo_nombre: capData.nombre,
        ruta_carpeta: capData.ruta_carpeta,
        capitulo_descripcion: capData.descripcion || '',
        fecha_emision: capData.inicio || new Date().toISOString(),
        duracion_ms: duracionMs,
        locutor_nombre: buildLocutoresDisplayName(capData),
        host_uid: capData.host_uid,
        audio_url: masterUrl,
        imagen_url: capData.imagen_url || programData.imagen_url || null,
        mensajes_front: capData.mensajes_front || [],
        publicado: publishNow,
        visible_desde_ms: airMs,
        modo_grabacion: capData.modo_grabacion || 'pregrabacion',
        publicado_en: publishNow ? serverTimestamp() : null
    };

    await setDoc(doc(db, 'grabaciones', grabId), compactPublic, { merge: true });

    if (saveModal) saveModal.hidden = true;
    if (publishNow) {
        alert(`Capítulo publicado en Programas como «${programaLabel}».`);
    } else {
        alert(`Proyecto aprobado. Saldrá al aire el ${formatDateDMY(new Date(airMs))} a la hora de la grilla.`);
    }
    window.location.href = 'editor.html';
}

async function tryPublishScheduledChapter() {
    if (!capRef || !programData || !capData) return;
    if (capData.estado !== 'aprobado_publicacion' || capData.publicado) return;
    const airMs = capData.publicar_programado_en
        ? new Date(capData.publicar_programado_en).getTime()
        : 0;
    if (!airMs || Date.now() < airMs) return;
    if (!capData.audio_url) return;

    const programaLabel = formatProgramScheduleLabel(programData);
    const grabId = `${programId}_cap_${capData.numero || capId}`;
    await updateDoc(capRef, {
        estado: 'publicado',
        publicado: true,
        publicado_en: serverTimestamp(),
        actualizado_en: serverTimestamp()
    });
    await setDoc(doc(db, 'grabaciones', grabId), {
        programa_id: programId,
        programa_titulo: programData.titulo || programId,
        programa_label: programaLabel,
        capitulo_nombre: capData.nombre,
        audio_url: capData.audio_url,
        publicado: true,
        visible_desde_ms: airMs,
        publicado_en: serverTimestamp()
    }, { merge: true });

    const statusEl = document.getElementById('editor-status');
    if (statusEl) {
        statusEl.textContent = `Capítulo publicado automáticamente (${programaLabel}).`;
    }
}

function startScheduledPublishWatcher() {
    if (scheduledPublishTimer) clearInterval(scheduledPublishTimer);
    void tryPublishScheduledChapter();
    scheduledPublishTimer = setInterval(() => { void tryPublishScheduledChapter(); }, 30_000);
}

function applyLockedUI() {
    updateAssignEmisionMenuState();
    if (!capData) {
        if (btnSaveProject) btnSaveProject.disabled = true;
        if (btnProjectSettings) btnProjectSettings.disabled = true;
        document.getElementById('btn-save-timeline')?.setAttribute('disabled', '');
        document.getElementById('btn-export-mix')?.setAttribute('disabled', '');
        if (lockedBanner) lockedBanner.hidden = true;
        return;
    }
    if (btnProjectSettings) btnProjectSettings.disabled = false;
    const status = getChapterEditorStatus(capData);
    const locked = status !== 'en_produccion';
    if (btnSaveProject) btnSaveProject.disabled = locked || capData?.estado === 'aprobado_publicacion';
    const saveTimelineBtn = document.getElementById('btn-save-timeline');
    if (saveTimelineBtn) saveTimelineBtn.disabled = locked;
    const exportBtn = document.getElementById('btn-export-mix');
    if (exportBtn) exportBtn.disabled = locked;
    const btnUndo = document.getElementById('btn-undo');
    const btnRedo = document.getElementById('btn-redo');
    if (btnUndo) btnUndo.disabled = locked;
    if (btnRedo) btnRedo.disabled = locked;
    updateAddPergaminoButton(capRef && !locked && !!getMyLocutorId());
    const chatInputEl = document.getElementById('edit-chat-input');
    const chatSendEl = document.getElementById('edit-chat-send');
    if (chatInputEl) {
        chatInputEl.disabled = locked;
        chatInputEl.placeholder = locked
            ? 'Capítulo cerrado — solo lectura del chat'
            : 'Escribe al equipo de edición…';
    }
    if (chatSendEl) chatSendEl.disabled = locked || !(chatInputEl?.value || '').trim();

    if (lockedBanner) {
        if (!locked) {
            lockedBanner.hidden = true;
        } else {
            lockedBanner.hidden = false;
            const when = capData.publicado_en?.toDate?.()
                || capData.mezcla_generada_en?.toDate?.()
                || capData.guardado_en?.toDate?.()
                || (capData.guardado_en ? new Date(capData.guardado_en) : null);
            const fecha = when ? formatDateDMY(when) : null;
            if (status === 'emitido') {
                lockedBanner.textContent = fecha
                    ? `Emitido el ${fecha} — disponible en Programas. Solo escucha.`
                    : 'Emitido — disponible en Programas. Solo escucha.';
            } else {
                lockedBanner.textContent = fecha
                    ? `Grabado el ${fecha} — mezcla final guardada. Solo escucha.`
                    : 'Edición guardada — mezcla final. Solo escucha.';
            }
        }
    }
}

// ============================================================
// VOZ (PeerJS + detección de habla para avatares)
// ============================================================
function wireRemoteVoiceStream(peerId, stream, email) {
    const audio = document.createElement('audio');
    audio.autoplay = true;
    audio.srcObject = stream;
    editCalls.set(peerId, { call: null, email, audio });
    const chat = initEditorChatModule();
    const norm = normalizeEmail(email);
    const aliasIds = [peerId];
    if (norm) {
        for (const [, info] of Object.entries(capData?.editores_activos || {})) {
            if (normalizeEmail(info?.email) === norm) {
                if (info?.uid) aliasIds.push(info.uid);
                break;
            }
        }
    }
    chat.attachSpeakingMonitor(email || peerId, stream, aliasIds);
}

function initEditVoice() {
    if (!window.Peer || !programId || !capId || !capRef) return;
    editPeer = new Peer({
        debug: 1,
        config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }
    });
    editPeer.on('open', (id) => {
        if (voiceStatus) voiceStatus.textContent = 'Conectado. Toca el icono de llamada para hablar.';
        void touchEditorPresence(id);
    });
    editPeer.on('call', (call) => {
        const remoteEmail = call.metadata?.email || null;
        if (localVoiceStream) call.answer(localVoiceStream);
        else call.answer();
        call.on('stream', (stream) => {
            wireRemoteVoiceStream(call.peer, stream, remoteEmail);
            syncChatUi();
        });
        editCalls.set(call.peer, { call, email: remoteEmail, audio: null });
    });
    editPeer.on('error', (err) => {
        if (voiceStatus) voiceStatus.textContent = `Peer: ${err.type || err.message}`;
    });
}

async function connectToEditorPeers() {
    if (!editPeer || !localVoiceStream) return;
    const activos = capData?.editores_activos || {};
    const chat = initEditorChatModule();
    for (const [, info] of Object.entries(activos)) {
        const email = normalizeEmail(info?.email);
        if (!email || email === myEmail || !info?.peer_id) continue;
        if (!isEditorOnline(info)) continue;
        if (editCalls.has(info.peer_id)) continue;
        const call = editPeer.call(info.peer_id, localVoiceStream, {
            metadata: { type: 'edit_voice', email: myEmail }
        });
        call.on('stream', (stream) => {
            wireRemoteVoiceStream(info.peer_id, stream, email);
            syncChatUi();
        });
        editCalls.set(info.peer_id, { call, email, audio: null });
    }
}

async function toggleVoiceCall() {
    if (!editPeer) {
        initEditVoice();
        await new Promise((r) => setTimeout(r, 1200));
    }

    if (voiceCallActive) {
        voiceCallActive = false;
        localVoiceStream?.getTracks().forEach((t) => t.stop());
        localVoiceStream = null;
        editCalls.forEach((entry) => {
            try { entry.call?.close?.(); } catch (_) {}
            if (entry.email) initEditorChatModule().detachSpeakingMonitor(entry.email);
        });
        editCalls.clear();
        initEditorChatModule().detachSpeakingMonitor(myEmail);
        btnVoice?.classList.remove('active');
        if (btnVoice) {
            btnVoice.title = 'Entrar a la sala de llamada';
            btnVoice.setAttribute('aria-label', 'Entrar a la sala de llamada');
        }
        if (voiceStatus) voiceStatus.textContent = 'Llamada finalizada. Toca el icono para volver a unirte.';
        void touchEditorPresence();
        syncChatUi();
        return;
    }

    try {
        localVoiceStream = await navigator.mediaDevices.getUserMedia(getEditorInputAudioConstraints());
        voiceCallActive = true;
        initEditorChatModule().attachSpeakingMonitor(myEmail, localVoiceStream, [
            myUid,
            editPeer?.id
        ].filter(Boolean));
        await connectToEditorPeers();
        btnVoice?.classList.add('active');
        if (btnVoice) {
            btnVoice.title = 'Colgar llamada';
            btnVoice.setAttribute('aria-label', 'Colgar llamada');
        }
        if (voiceStatus) voiceStatus.textContent = 'En llamada con el equipo de edición';
        void touchEditorPresence();
        syncChatUi();
    } catch {
        voiceCallActive = false;
        if (voiceStatus) voiceStatus.textContent = 'Sin acceso al micrófono';
    }
}

// ============================================================
// SELECTOR DE CAPÍTULOS
// ============================================================
async function fetchParticipatingChapters() {
    const items = [];
    const identity = { email: myEmail, uid: myUid };

    if (myUid) {
        const tempSnap = await getDocs(
            query(collection(db, 'locutor_proyectos_temp'), where('owner_uid', '==', myUid))
        );
        tempSnap.forEach((d) => {
            const cap = { id: d.id, ...d.data() };
            items.push({
                tempId: d.id,
                programId: null,
                program: null,
                capId: d.id,
                cap,
                status: 'en_produccion',
                activityMs: chapterActivityMs(cap),
                isTemporal: true,
                isColaborador: false
            });
        });

        // Proyectos temporales donde soy colaborador
        const myEmailKey = myEmail.replace(/[.#$\\[\\]]/g, '_');
        const collabSnap = await getDocs(
            query(collection(db, 'locutor_proyectos_temp'), where(`colaboradores.${myEmailKey}.email`, '==', myEmail))
        );
        collabSnap.forEach((d) => {
            if (d.data().owner_uid === myUid) return; // Ya agregado
            const cap = { id: d.id, ...d.data() };
            const rol = cap.colaboradores[myEmailKey].rol;
            items.push({
                tempId: d.id,
                programId: null,
                program: null,
                capId: d.id,
                cap,
                status: 'en_produccion',
                activityMs: chapterActivityMs(cap),
                isTemporal: true,
                isColaborador: true,
                collabRol: rol
            });
        });
    }

    const progSnap = await getDocs(collection(db, 'programas'));
    for (const progDoc of progSnap.docs) {
        const program = { id: progDoc.id, ...progDoc.data() };
        if (!isEmailAuthorizedForProgram(program, myEmail)) continue;

        const capsSnap = await getDocs(collection(db, 'programas', progDoc.id, 'capitulos'));
        capsSnap.forEach((capDoc) => {
            const cap = { id: capDoc.id, ...capDoc.data() };
            const myEmailKey = myEmail.replace(/[.#$\\[\\]]/g, '_');
            const isCollab = !!(cap.colaboradores && cap.colaboradores[myEmailKey]);
            const collabRol = isCollab ? cap.colaboradores[myEmailKey].rol : null;

            const canOpen = userParticipatedInChapter(cap, identity)
                || (cap.proyecto_editor && isEmailAuthorizedForProgram(program, myEmail))
                || isCollab;

            if (!canOpen) return;

            items.push({
                programId: progDoc.id,
                program,
                capId: capDoc.id,
                cap,
                status: getChapterEditorStatus(cap),
                activityMs: chapterActivityMs(cap),
                isColaborador: isCollab && !userParticipatedInChapter(cap, identity), // Si participe, soy mio
                collabRol
            });
        });
    }

    items.sort((a, b) => b.activityMs - a.activityMs);
    return items;
}

function renderChapterPicker(items) {
    if (!chapterPickerList) return;
    chapterPickerList.innerHTML = '';
    if (chapterPickerEmpty) chapterPickerEmpty.hidden = items.length > 0;
    if (!items.length) return;

    const misProyectos = items.filter(item => !item.isColaborador);
    const colaboraciones = items.filter(item => item.isColaborador);

    const renderGroup = (groupItems, labelText) => {
        if (!groupItems.length) return;
        
        const label = document.createElement('h3');
        label.className = 'chapter-picker-section-label';
        label.textContent = labelText;
        chapterPickerList.appendChild(label);

        groupItems.forEach((item) => {
            const li = document.createElement('li');
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'chapter-picker-item';
            const statusLabel = CHAPTER_STATUS_LABELS[item.status] || item.status;
            const badgeClass = getChapterStatusBadgeClass(item.status);
            const progLabel = item.isTemporal
                ? 'Proyecto temporal (personal)'
                : formatProgramScheduleLabel(item.program);
            const capName = item.cap.nombre || `Capítulo ${item.cap.numero || '—'}`;
            const when = item.activityMs ? formatDateDMY(new Date(item.activityMs)) : '—';
            const dur = item.cap.duracion_ms
                ? `${Math.round(item.cap.duracion_ms / 60000)} min`
                : '—';
            
            let statusBadge = item.isTemporal
                ? '<span class="chapter-status chapter-status--produccion">Temporal</span>'
                : `<span class="chapter-status ${badgeClass}">${statusLabel}</span>`;
            
            if (item.isColaborador) {
                const rolName = item.collabRol === 'editor' ? 'Editor' : 'Vista';
                statusBadge = `<span class="chapter-status chapter-status--publicado">Colaboración (${rolName})</span> ${statusBadge}`;
            }

            const meta = item.isTemporal
                ? `Carpeta personal · ${when}`
                : `Cap. ${item.cap.numero || '—'} · ${dur} · ${when}`;
            btn.innerHTML = `
                <div class="chapter-picker-item__row">
                    <span class="chapter-picker-item__title">${capName}</span>
                    ${statusBadge}
                </div>
                <div class="chapter-picker-item__program">${progLabel}</div>
                <div class="chapter-picker-item__meta">${meta}</div>`;
            btn.addEventListener('click', () => {
                if (item.isTemporal) {
                    void selectChapterFromPicker(null, null, item.tempId);
                } else {
                    void selectChapterFromPicker(item.programId, item.capId);
                }
            });
            li.appendChild(btn);
            chapterPickerList.appendChild(li);
        });
    };

    renderGroup(misProyectos, 'MIS PROYECTOS');
    renderGroup(colaboraciones, 'COLABORACIONES');
}

async function openChapterPicker() {
    if (!loadChapterModal) return;
    loadChapterModal.hidden = false;
    if (chapterPickerLoading) chapterPickerLoading.hidden = false;
    if (chapterPickerEmpty) chapterPickerEmpty.hidden = true;
    if (chapterPickerList) chapterPickerList.innerHTML = '';

    try {
        const items = await fetchParticipatingChapters();
        renderChapterPicker(items);
    } catch (err) {
        console.error('[chapter-picker]', err);
        if (chapterPickerEmpty) {
            chapterPickerEmpty.hidden = false;
            chapterPickerEmpty.textContent = `Error al cargar: ${err.message}`;
        }
    } finally {
        if (chapterPickerLoading) chapterPickerLoading.hidden = true;
    }
}

async function selectChapterFromPicker(nextProgramId, nextCapId, nextTempId = null) {
    hideEditorModals();
    teardownChapterSession();
    loadedChapterKey = '';
    if (nextTempId) {
        programId = null;
        capId = null;
        tempProjectId = nextTempId;
        const qs = new URLSearchParams({ temp: tempProjectId });
        window.history.replaceState(null, '', `editor.html?${qs.toString()}`);
        ensureEditorUiReady();
        const st = document.getElementById('editor-status');
        if (st) st.textContent = 'Cargando proyecto temporal…';
        await loadTempProject();
        return;
    }
    programId = nextProgramId;
    capId = nextCapId;
    tempProjectId = null;
    const qs = new URLSearchParams({ program: programId, cap: capId });
    window.history.replaceState(null, '', `editor.html?${qs.toString()}`);
    ensureEditorUiReady();
    const st = document.getElementById('editor-status');
    if (st) st.textContent = 'Cargando capítulo…';
    await loadChapter();
}

function setEditorChapterTitle(text) {
    if (!editorTitle) return;
    const label = (text || '').trim();
    if (label) {
        editorTitle.textContent = label;
        editorTitle.hidden = false;
    } else {
        editorTitle.textContent = '';
        editorTitle.hidden = true;
    }
}

function updateChapterHeader() {
    if (!capData) {
        setEditorChapterTitle('');
        if (editorMeta) editorMeta.textContent = 'Cargar capítulo para editar o escuchar';
        if (editorRutas) editorRutas.textContent = '';
        return;
    }
    if (isTempProjectActive()) {
        const folderLabel = capData.ruta_carpeta || capData.nombre || 'proyecto';
        setEditorChapterTitle(capData.nombre || 'Proyecto temporal');
        if (editorMeta) {
            editorMeta.textContent = 'Carpeta temporal · Asigna a emisión cuando esté listo';
        }
        if (editorRutas) {
            const ruta = capData.ruta_storage_base || `locutores/${myUid}/temporal/${folderLabel}`;
            editorRutas.textContent = `${ruta} · Solo tú hasta asignar a un programa`;
        }
        return;
    }
    if (!programData) {
        setEditorChapterTitle(capData.nombre || '');
        if (editorMeta) editorMeta.textContent = '—';
        if (editorRutas) editorRutas.textContent = '';
        return;
    }
    const folderLabel = capData.ruta_carpeta || capData.nombre || `cap_${capData.numero}`;
    const status = getChapterEditorStatus(capData);
    const statusLabel = CHAPTER_STATUS_LABELS[status] || status;
    setEditorChapterTitle(capData.nombre || `Capítulo ${capData.numero}`);
    if (editorMeta) {
        const progLabel = formatProgramScheduleLabel(programData);
        const modo = capData.modo_grabacion === 'vivo' ? 'Grabación en vivo' : 'Pre-grabación';
        let meta = `${progLabel} · ${statusLabel} · ${modo}`;
        if (capData.estado === 'aprobado_publicacion' && capData.publicar_programado_en) {
            meta += ` · Sale al aire ${formatDateDMY(new Date(capData.publicar_programado_en))}`;
        }
        editorMeta.textContent = meta;
    }
    if (editorRutas) {
        const creando = `Cap. ${capData.numero || '—'} (${capData.nombre || 'sin nombre'})`;
        const ant = buildRutasAnterioresLabel(allCaps, capData.numero);
        const ruta = capData.ruta_storage_base || `programas/${programId}/rutas/${folderLabel}`;
        editorRutas.textContent = `${creando} · ${ruta} · Anteriores: ${ant}`;
    }
}

// ============================================================
// CARGA DE CAPÍTULO
// ============================================================
function hideEditorModals() {
    document.querySelectorAll('.editor-modal').forEach((el) => {
        el.hidden = true;
    });
    if (loadChapterModal) loadChapterModal.hidden = true;
}

async function loadChapter() {
    if (!programId || !capId) return;
    if (loadChapterPromise) return loadChapterPromise;
    loadChapterPromise = loadChapterInner().finally(() => {
        loadChapterPromise = null;
    });
    return loadChapterPromise;
}

async function loadChapterInner() {
    const loadGen = ++chapterLoadGen;
    if (capSnapshotUnsub) {
        capSnapshotUnsub();
        capSnapshotUnsub = null;
    }

    hideEditorModals();
    ensureEditorUiReady();
    setWorkspaceLoading(true, 'Cargando capítulo…');
    lastChatSyncFp = '';
    lastEditoresSyncFp = '';
    lastGrafemasSyncFp = '';
    snapshotHandlerEnabled = false;

    try {
        const progSnap = await getDoc(doc(db, 'programas', programId));
        if (loadGen !== chapterLoadGen) return;
        if (!progSnap.exists()) {
            alert('Programa no encontrado.');
            return;
        }
        programData = { id: programId, ...progSnap.data() };

        if (!isEmailAuthorizedForProgram(programData, myEmail)) {
            alert('No estás autorizado en este programa.');
            return;
        }

        void fetchAllCapsForProgram(programId, loadGen);

        capRef = doc(db, 'programas', programId, 'capitulos', capId);
        const capSnap = await getDoc(capRef);
        if (loadGen !== chapterLoadGen) return;
        if (!capSnap.exists()) {
            alert('Capítulo no encontrado.');
            return;
        }
        capData = capSnap.data();
        markChapterLoadSettled();

        const canOpenChapter = userParticipatedInChapter(capData, { email: myEmail, uid: myUid })
            || (capData.proyecto_editor && isEmailAuthorizedForProgram(programData, myEmail));
        if (!canOpenChapter) {
            alert('No tienes acceso a este capítulo.');
            teardownChapterSession();
            programId = null;
            capId = null;
            window.history.replaceState(null, '', 'editor.html');
            initEditorEmpty();
            applyLockedUI();
            return;
        }

        const locutoresNormEarly = normalizeLocutoresList(capData.locutores_activos);
        const myLoc = locutoresNormEarly.find(
            (l) => normalizeEmail(l.email || l.correo) === myEmail
        ) || (programData.locutores_autorizados || []).find(
            (l) => normalizeEmail(l.email || l.correo) === myEmail
        );
        const myLocId = myLoc?.id
            || (myEmail ? slugifyCapituloNombre(myEmail) : null)
            || myUid;
        setMyLocutorId(myLocId);

        updateChapterHeader();
        startCountdownTicker();
        startScheduledPublishWatcher();
        applyLockedUI();

        const audioOpts = getChapterAudioLoadOpts(capData);
        const pistasNorm = normalizePistas(capData);
        const locutores = normalizeLocutoresList(capData.locutores_activos);
        await new Promise((resolve) => requestAnimationFrame(resolve));
        if (loadGen !== chapterLoadGen) return;

        let grafemasLocutor;
        await new Promise((resolve) => {
            window.setTimeout(() => {
                if (loadGen !== chapterLoadGen) {
                    resolve();
                    return;
                }
                try {
                    grafemasLocutor = getGrafemasLocutorForCap(capData, locutores);
                } catch (err) {
                    console.error('[editorProgram] grafemas:', err);
                    grafemasLocutor = {};
                }
                resolve();
            }, 0);
        });
        if (loadGen !== chapterLoadGen) return;

        const audioOptsForCtx = audioOpts;
        initEditorStorageApp(app);
        initEditorGrafemaController({
            app,
            getCapRef: () => capRef,
            getCapData: () => capData,
            getProgramId: () => programId,
            getStorageScope,
            getFolderSlug,
            getLocutores: () => locutores,
            getMyLocutorId,
            getMyUid: () => myUid,
            getMyEmail: () => myEmail,
            isReadOnly: () => isChapterLocked(),
            patchCapGrafemasLocutor: (root) => {
                if (capData) {
                    capData.grafemas_locutor = root;
                    lastGrafemasSyncFp = fingerprintGrafemasCap(capData);
                }
            },
            buildEditorLoadOpts: (grafemasLocutor) => ({
                audioUrl: audioOptsForCtx.audioUrl,
                referenceAudioUrl: audioOptsForCtx.referenceAudioUrl,
                pistas: pistasNorm,
                grafemasLocutor,
                marcas: capData.audio_marcas || [],
                locutores,
                inicioISO: capData.inicio || null,
                readOnly: isChapterLocked()
            })
        });
        wireGrafemaUi();
        wireRealtimeAndUndo();
        initNetworkStatusWatch();
        setSyncStatus(isBrowserOnline() ? 'synced' : 'offline');

        lastGrafemasSyncFp = fingerprintGrafemasCap(capData);

        initEditorChatModule();
        syncChatUiNow();
        updateVoteUI();

        capSnapshotUnsub = onSnapshot(capRef, (snap) => {
            if (loadGen !== chapterLoadGen) return;
            if (!snap.exists()) return;
            capData = snap.data();
            if (!snapshotHandlerEnabled) return;
            if (capSnapshotTimer) clearTimeout(capSnapshotTimer);
            capSnapshotTimer = setTimeout(() => {
                capSnapshotTimer = null;
                handleCapSnapshot(loadGen);
            }, 200);
        });

        startPresenceHeartbeat();

        try {
            await initEditorFromChapter({
                audioUrl: audioOpts.audioUrl,
                referenceAudioUrl: audioOpts.referenceAudioUrl,
                pistas: pistasNorm,
                grafemasLocutor,
                marcas: capData.audio_marcas || [],
                locutores,
                inicioISO: capData.inicio || null,
                readOnly: audioOpts.readOnly,
                timelineDurationSec: capData.edicion_pergamino_duracion_sec ?? null,
                viewportBpm: capData.edicion_pergamino_bpm ?? null
            });
            if (loadGen !== chapterLoadGen) return;
            markRealtimeSynced();
            window.setTimeout(() => {
                if (loadGen === chapterLoadGen) snapshotHandlerEnabled = true;
            }, 2500);
        } catch (initErr) {
            console.error('[editorProgram] initEditorFromChapter:', initErr);
        }
    } catch (err) {
        console.error('[editorProgram]', err);
        const st = document.getElementById('editor-status');
        if (st) st.textContent = `Error: ${err.message}`;
    } finally {
        setWorkspaceLoading(false);
        ensureEditorUiReady();
    }
}

async function loadTempProject() {
    if (!tempProjectId) return;
    if (loadChapterPromise) return loadChapterPromise;
    loadChapterPromise = loadTempProjectInner().finally(() => {
        loadChapterPromise = null;
    });
    return loadChapterPromise;
}

async function loadTempProjectInner() {
    const loadGen = ++chapterLoadGen;
    if (capSnapshotUnsub) {
        capSnapshotUnsub();
        capSnapshotUnsub = null;
    }

    hideEditorModals();
    ensureEditorUiReady();
    setWorkspaceLoading(true, 'Cargando proyecto temporal…');
    lastChatSyncFp = '';
    lastEditoresSyncFp = '';
    lastGrafemasSyncFp = '';
    snapshotHandlerEnabled = false;
    programData = null;
    allCaps = [];

    try {
        capRef = doc(db, 'locutor_proyectos_temp', tempProjectId);
        const snap = await getDoc(capRef);
        if (loadGen !== chapterLoadGen) return;
        if (!snap.exists()) {
            alert('Proyecto temporal no encontrado.');
            return;
        }
        capData = snap.data();
        if (capData.owner_uid !== myUid) {
            alert('No tienes acceso a este proyecto temporal.');
            teardownChapterSession();
            tempProjectId = null;
            window.history.replaceState(null, '', 'editor.html');
            initEditorEmpty();
            applyLockedUI();
            return;
        }

        markChapterLoadSettled();
        setMyLocutorId(mapOwnerAsLocutorActivo()[0]?.id || myUid);
        updateChapterHeader();
        startCountdownTicker();
        applyLockedUI();

        const pistasNorm = normalizePistas(capData);
        const locutores = normalizeLocutoresList(capData.locutores_activos);
        await new Promise((resolve) => requestAnimationFrame(resolve));
        if (loadGen !== chapterLoadGen) return;

        let grafemasLocutor;
        await new Promise((resolve) => {
            window.setTimeout(() => {
                if (loadGen !== chapterLoadGen) {
                    resolve();
                    return;
                }
                try {
                    grafemasLocutor = getGrafemasLocutorForCap(capData, locutores);
                } catch (err) {
                    console.error('[editorProgram] grafemas temp:', err);
                    grafemasLocutor = {};
                }
                resolve();
            }, 0);
        });
        if (loadGen !== chapterLoadGen) return;

        initEditorStorageApp(app);
        initEditorGrafemaController({
            app,
            getCapRef: () => capRef,
            getCapData: () => capData,
            getProgramId: () => null,
            getStorageScope,
            getFolderSlug,
            getLocutores: () => locutores,
            getMyLocutorId,
            getMyUid: () => myUid,
            getMyEmail: () => myEmail,
            isReadOnly: () => false,
            patchCapGrafemasLocutor: (root) => {
                if (capData) {
                    capData.grafemas_locutor = root;
                    lastGrafemasSyncFp = fingerprintGrafemasCap(capData);
                }
            },
            buildEditorLoadOpts: (gf) => ({
                audioUrl: null,
                referenceAudioUrl: null,
                pistas: pistasNorm,
                grafemasLocutor: gf,
                marcas: capData.audio_marcas || [],
                locutores,
                inicioISO: capData.inicio || null,
                readOnly: false
            })
        });
        wireGrafemaUi();
        wireRealtimeAndUndo();
        initNetworkStatusWatch();
        setSyncStatus(isBrowserOnline() ? 'synced' : 'offline');
        lastGrafemasSyncFp = fingerprintGrafemasCap(capData);
        initEditorChatModule();
        syncChatUiNow();

        capSnapshotUnsub = onSnapshot(capRef, (s) => {
            if (loadGen !== chapterLoadGen) return;
            if (!s.exists()) return;
            capData = s.data();
            if (!snapshotHandlerEnabled) return;
            if (capSnapshotTimer) clearTimeout(capSnapshotTimer);
            capSnapshotTimer = setTimeout(() => {
                capSnapshotTimer = null;
                handleCapSnapshot(loadGen);
            }, 200);
        });

        startPresenceHeartbeat();

        try {
            await initEditorFromChapter({
                audioUrl: null,
                referenceAudioUrl: null,
                pistas: pistasNorm,
                grafemasLocutor,
                marcas: capData.audio_marcas || [],
                locutores,
                inicioISO: capData.inicio || null,
                readOnly: false,
                timelineDurationSec: capData.edicion_pergamino_duracion_sec ?? null,
                viewportBpm: capData.edicion_pergamino_bpm ?? null
            });
            if (loadGen !== chapterLoadGen) return;
            markRealtimeSynced();
            window.setTimeout(() => {
                if (loadGen === chapterLoadGen) snapshotHandlerEnabled = true;
            }, 2500);
        } catch (initErr) {
            console.error('[editorProgram] initEditorFromChapter temp:', initErr);
        }
    } catch (err) {
        console.error('[editorProgram] temp:', err);
        const st = document.getElementById('editor-status');
        if (st) st.textContent = `Error: ${err.message}`;
    } finally {
        setWorkspaceLoading(false);
        ensureEditorUiReady();
        applyLockedUI();
    }
}

// ============================================================
// NUEVO PROYECTO (modal)
// ============================================================
let newProjectProgramsCache = [];
let newProjectChaptersCache = [];
let newProjectListGen = 0;

function mapProgramLocutoresToActivos(program) {
    return (program.locutores_autorizados || []).map((l, i) => {
        const email = (l.email || l.correo || '').trim();
        const norm = normalizeEmail(email);
        const nombre = (l.name || l.nombre || '').trim() || norm || `Locutor ${i + 1}`;
        const id = l.id || slugifyCapituloNombre(norm || nombre) || `loc_${i + 1}`;
        return {
            id,
            nombre,
            email,
            es_invitado: !!l.es_invitado,
            roles: l.roles || []
        };
    });
}

async function fetchAuthorizedPrograms() {
    const progSnap = await getDocs(collection(db, 'programas'));
    const programs = [];
    progSnap.forEach((d) => {
        const program = { id: d.id, ...d.data() };
        if (isEmailAuthorizedForProgram(program, myEmail)) {
            programs.push(program);
        }
    });
    programs.sort((a, b) => {
        const la = formatProgramScheduleLabel(a);
        const lb = formatProgramScheduleLabel(b);
        return la.localeCompare(lb, 'es');
    });
    return programs;
}

async function getNextCapituloNumber(progId) {
    const progDoc = await getDoc(doc(db, 'programas', progId));
    return (progDoc.exists() ? (progDoc.data().capitulo_count || 0) : 0) + 1;
}

async function resolveUniqueFolderSlug(progId, baseName) {
    let slug = slugifyCapituloNombre(baseName);
    const capsSnap = await getDocs(collection(db, 'programas', progId, 'capitulos'));
    const used = new Set();
    capsSnap.forEach((d) => {
        const folder = d.data()?.ruta_carpeta;
        if (folder) used.add(folder);
    });
    if (!used.has(slug)) return slug;
    let n = 2;
    while (used.has(`${slug}_${n}`)) n += 1;
    return `${slug}_${n}`;
}

async function resolveUniqueTempFolderSlug(baseName) {
    let slug = slugifyCapituloNombre(baseName);
    if (!myUid) return slug;
    const snap = await getDocs(
        query(collection(db, 'locutor_proyectos_temp'), where('owner_uid', '==', myUid))
    );
    const used = new Set();
    snap.forEach((d) => {
        const folder = d.data()?.ruta_carpeta;
        if (folder) used.add(folder);
    });
    if (!used.has(slug)) return slug;
    let n = 2;
    while (used.has(`${slug}_${n}`)) n += 1;
    return `${slug}_${n}`;
}

async function fetchProgramRecordedChapters(progId) {
    const capsSnap = await getDocs(collection(db, 'programas', progId, 'capitulos'));
    const chapters = [];
    capsSnap.forEach((d) => {
        const cap = { id: d.id, ...d.data() };
        chapters.push({
            capId: d.id,
            cap,
            status: getChapterEditorStatus(cap),
            activityMs: chapterActivityMs(cap)
        });
    });
    chapters.sort((a, b) => (b.cap.numero || 0) - (a.cap.numero || 0));
    return chapters;
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function buildChapterListItemHtml({ title, status, meta, preview = false }) {
    const safeTitle = escapeHtml(title);
    const safeMeta = escapeHtml(meta);
    const statusLabel = CHAPTER_STATUS_LABELS[status] || status;
    const badgeClass = getChapterStatusBadgeClass(status);
    const previewClass = preview ? ' chapter-picker-item--preview' : '';
    const previewBadge = preview
        ? '<span class="chapter-status chapter-status--produccion">Previsualización</span>'
        : `<span class="chapter-status ${badgeClass}">${statusLabel}</span>`;
    return `
        <div class="chapter-picker-item${previewClass}">
            <div class="chapter-picker-item__row">
                <span class="chapter-picker-item__title">${safeTitle}</span>
                ${previewBadge}
            </div>
            <div class="chapter-picker-item__meta">${safeMeta}</div>
        </div>`;
}

function updateNewProjectAcceptState() {
    if (!newProjectAcceptBtn) return;
    const nameOk = (newProjectNameInput?.value || '').trim().length >= 2;
    newProjectAcceptBtn.disabled = !nameOk;
}

function updateNewProjectRutaHint(progId, projectName) {
    const hint = document.getElementById('new-project-ruta-hint');
    if (!hint) return;
    const name = (projectName || '').trim();
    if (!name) {
        hint.hidden = true;
        return;
    }
    const slug = slugifyCapituloNombre(name);
    if (progId) {
        hint.textContent = `Ruta de guardado: programas/${progId}/rutas/${slug} · Acceso: locutores del programa`;
    } else if (myUid) {
        hint.textContent = `Ruta temporal: locutores/${myUid}/temporal/${slug} · Solo tú hasta asignar a emisión`;
    } else {
        hint.hidden = true;
        return;
    }
    hint.hidden = false;
}

function renderNewProjectChapterList(chapters, previewName, nextNumero) {
    if (!newProjectChaptersList) return;
    newProjectChaptersList.innerHTML = '';

    const previewTitle = (previewName || '').trim() || 'Sin nombre';
    const liPreview = document.createElement('li');
    liPreview.innerHTML = buildChapterListItemHtml({
        title: previewTitle,
        status: 'en_produccion',
        meta: nextNumero
            ? `Cap. ${nextNumero} · Se añadirá al confirmar`
            : 'Carpeta temporal · Se creará al confirmar',
        preview: true
    });
    newProjectChaptersList.appendChild(liPreview);

    chapters.forEach((item) => {
        const li = document.createElement('li');
        const capName = item.cap.nombre || `Capítulo ${item.cap.numero || '—'}`;
        const when = item.activityMs ? formatDateDMY(new Date(item.activityMs)) : '—';
        const dur = item.cap.duracion_ms
            ? `${Math.round(item.cap.duracion_ms / 60000)} min`
            : '—';
        li.innerHTML = buildChapterListItemHtml({
            title: capName,
            status: item.status,
            meta: `Cap. ${item.cap.numero || '—'} · ${dur} · ${when}`
        });
        newProjectChaptersList.appendChild(li);
    });
}

async function refreshNewProjectChapterList() {
    const progId = newProjectProgramSelect?.value || '';
    const previewName = newProjectNameInput?.value || '';
    const listGen = ++newProjectListGen;

    updateNewProjectAcceptState();
    updateNewProjectRutaHint(progId, previewName);

    if (!newProjectChaptersList) return;

    if (!progId) {
        newProjectChaptersCache = [];
        if (newProjectChaptersLoading) newProjectChaptersLoading.hidden = true;
        if (newProjectChaptersEmpty) {
            newProjectChaptersEmpty.hidden = false;
            newProjectChaptersEmpty.textContent =
                'Sin programa: el proyecto se guardará en tu carpeta temporal personal.';
        }
        renderNewProjectChapterList([], previewName, null);
        return;
    }

    if (newProjectChaptersLoading) newProjectChaptersLoading.hidden = false;
    if (newProjectChaptersEmpty) newProjectChaptersEmpty.hidden = true;

    try {
        const [chapters, nextNumero] = await Promise.all([
            fetchProgramRecordedChapters(progId),
            getNextCapituloNumber(progId)
        ]);
        if (listGen !== newProjectListGen) return;
        newProjectChaptersCache = chapters;
        renderNewProjectChapterList(chapters, previewName, nextNumero);
        if (newProjectChaptersEmpty) {
            const onlyPreview = chapters.length === 0;
            newProjectChaptersEmpty.hidden = !onlyPreview;
            if (onlyPreview) {
                newProjectChaptersEmpty.textContent =
                    'Este programa aún no tiene capítulos grabados. Solo se mostrará el proyecto nuevo.';
            }
        }
    } catch (err) {
        console.error('[new-project]', err);
        if (newProjectChaptersEmpty) {
            newProjectChaptersEmpty.hidden = false;
            newProjectChaptersEmpty.textContent = `Error al cargar capítulos: ${err.message}`;
        }
    } finally {
        if (listGen === newProjectListGen && newProjectChaptersLoading) {
            newProjectChaptersLoading.hidden = true;
        }
    }
}

async function populateNewProjectPrograms() {
    if (!newProjectProgramSelect) return;
    newProjectProgramsCache = await fetchAuthorizedPrograms();
    newProjectProgramSelect.innerHTML = '<option value="">— Sin programa (carpeta temporal) —</option>';
    newProjectProgramsCache.forEach((p) => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = formatProgramScheduleLabel(p);
        newProjectProgramSelect.appendChild(opt);
    });
}

async function openNewProjectModal() {
    closeProjectMenu();
    if (!newProjectModal) return;
    if (newProjectNameInput) newProjectNameInput.value = '';
    if (newProjectProgramSelect) newProjectProgramSelect.value = '';
    newProjectChaptersCache = [];
    newProjectChaptersList && (newProjectChaptersList.innerHTML = '');
    updateNewProjectAcceptState();
    const hint = document.getElementById('new-project-ruta-hint');
    if (hint) hint.hidden = true;
    if (newProjectChaptersEmpty) {
        newProjectChaptersEmpty.hidden = false;
        newProjectChaptersEmpty.textContent =
            'Sin programa: carpeta temporal. Con programa: verás capítulos existentes y la previsualización.';
    }
    if (newProjectChaptersLoading) newProjectChaptersLoading.hidden = true;
    newProjectModal.hidden = false;
    try {
        await populateNewProjectPrograms();
    } catch (err) {
        alert(`No se pudieron cargar los programas: ${err.message}`);
    }
    newProjectNameInput?.focus();
}

async function confirmNewProject() {
    const projectName = (newProjectNameInput?.value || '').trim();
    const progId = newProjectProgramSelect?.value || '';
    if (!projectName || projectName.length < 2) {
        alert('Escribe un nombre de proyecto (mínimo 2 caracteres).');
        return;
    }

    if (newProjectAcceptBtn) newProjectAcceptBtn.disabled = true;

    try {
        hideEditorModals();

        if (!progId) {
            const folderSlug = await resolveUniqueTempFolderSlug(projectName);
            const tempId = `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            const rutaBase = `locutores/${myUid}/temporal/${folderSlug}`;
            const tempData = {
                nombre: projectName,
                owner_uid: myUid,
                owner_email: myEmail,
                ruta_carpeta: folderSlug,
                ruta_storage_base: rutaBase,
                proyecto_temporal: true,
                host_uid: myUid,
                inicio: new Date().toISOString(),
                locutores_activos: mapOwnerAsLocutorActivo(),
                audio_pistas: {},
                grafemas_locutor: {},
                audio_marcas: [],
                edicion_timeline: [],
                estado: 'pendiente_edicion',
                edit_chat: [],
                creado_en: serverTimestamp(),
                actualizado_en: serverTimestamp()
            };
            await setDoc(doc(db, 'locutor_proyectos_temp', tempId), tempData);
            teardownChapterSession();
            programId = null;
            capId = null;
            tempProjectId = tempId;
            loadedChapterKey = '';
            window.history.replaceState(null, '', `editor.html?temp=${tempId}`);
            ensureEditorUiReady();
            const st = document.getElementById('editor-status');
            if (st) st.textContent = `Proyecto temporal «${projectName}» creado…`;
            await loadTempProject();
            return;
        }

        const program = newProjectProgramsCache.find((p) => p.id === progId);
        if (!program) {
            alert('Programa no válido.');
            return;
        }
        if (!isEmailAuthorizedForProgram(program, myEmail)) {
            alert('No estás autorizado en este programa.');
            return;
        }

        const numero = await getNextCapituloNumber(progId);
        const folderSlug = await resolveUniqueFolderSlug(progId, projectName);
        const capDocId = `cap_${numero}`;
        const locutoresSnapshot = mapProgramLocutoresToActivos(program);
        const progLabel = formatProgramScheduleLabel(program);

        const capituloData = {
            programa_id: progId,
            programa_titulo: program.titulo || progId,
            programa_horario: program.inicio && program.fin
                ? `${program.inicio} – ${program.fin}`
                : null,
            numero,
            nombre: projectName,
            descripcion: '',
            ruta_carpeta: folderSlug,
            ruta_storage_base: `programas/${progId}/rutas/${folderSlug}`,
            modo_grabacion: 'editor',
            proyecto_editor: true,
            host_uid: myUid,
            creado_por_email: myEmail,
            inicio: new Date().toISOString(),
            fin: null,
            duracion_ms: 0,
            locutores_activos: locutoresSnapshot,
            mensajes_front: [],
            audio_url: null,
            audio_borrador_url: null,
            audio_referencia_vivo: null,
            audio_pistas: {},
            grafemas_locutor: {},
            audio_marcas: [],
            edicion_timeline: [],
            estado: 'pendiente_edicion',
            publicado: false,
            grabado_en: serverTimestamp(),
            votos: {},
            edit_chat: [],
            creado_en: serverTimestamp()
        };

        await setDoc(doc(db, 'programas', progId, 'capitulos', capDocId), capituloData);
        await setDoc(doc(db, 'programas', progId), {
            capitulo_count: increment(1)
        }, { merge: true });

        programId = progId;
        capId = capDocId;
        tempProjectId = null;
        loadedChapterKey = '';
        const qs = new URLSearchParams({ program: programId, cap: capId });
        window.history.replaceState(null, '', `editor.html?${qs.toString()}`);
        teardownChapterSession();
        ensureEditorUiReady();
        const st = document.getElementById('editor-status');
        if (st) st.textContent = `Proyecto «${projectName}» creado en ${progLabel}…`;
        await loadChapter();
    } catch (err) {
        console.error('[new-project]', err);
        alert(`No se pudo crear el proyecto: ${err.message}`);
    } finally {
        updateNewProjectAcceptState();
    }
}

// ============================================================
// ASIGNAR PROYECTO TEMPORAL A EMISIÓN
// ============================================================
let assignEmisionProgramsCache = [];

function updateAssignEmisionAcceptState() {
    if (!assignEmisionAcceptBtn) return;
    assignEmisionAcceptBtn.disabled = !(assignEmisionProgramSelect?.value);
}

async function refreshAssignEmisionDetails() {
    const progId = assignEmisionProgramSelect?.value || '';
    if (!assignEmisionDetails) return;
    if (!progId) {
        assignEmisionDetails.hidden = true;
        updateAssignEmisionAcceptState();
        return;
    }
    const program = assignEmisionProgramsCache.find((p) => p.id === progId);
    if (!program) return;
    const numero = await getNextCapituloNumber(progId);
    const slug = slugifyCapituloNombre(capData?.nombre || 'proyecto');
    if (assignEmisionCapituloNum) {
        assignEmisionCapituloNum.textContent = String(numero);
    }
    if (assignEmisionHorario) {
        assignEmisionHorario.textContent = formatProximaEmisionLabel(program);
    }
    if (assignEmisionRuta) {
        assignEmisionRuta.textContent = `Destino: programas/${progId}/rutas/${slug}`;
    }
    assignEmisionDetails.hidden = false;
    updateAssignEmisionAcceptState();
}

async function openAssignEmisionModal() {
    closeProjectMenu();
    if (!isTempProjectActive() || !capData?.proyecto_temporal) {
        alert('Abre un proyecto temporal para asignarlo a emisión.');
        return;
    }
    if (!assignEmisionModal) return;
    if (assignEmisionProjectName) {
        assignEmisionProjectName.textContent = `Proyecto: ${capData.nombre || 'Sin nombre'}`;
    }
    assignEmisionProgramsCache = await fetchAuthorizedPrograms();
    if (assignEmisionProgramSelect) {
        assignEmisionProgramSelect.innerHTML = '<option value="">— Elige un programa —</option>';
        assignEmisionProgramsCache.forEach((p) => {
            const opt = document.createElement('option');
            opt.value = p.id;
            opt.textContent = formatProgramScheduleLabel(p);
            assignEmisionProgramSelect.appendChild(opt);
        });
        assignEmisionProgramSelect.value = '';
    }
    if (assignEmisionDetails) assignEmisionDetails.hidden = true;
    updateAssignEmisionAcceptState();
    assignEmisionModal.hidden = false;
}

async function confirmAssignToEmision() {
    const progId = assignEmisionProgramSelect?.value || '';
    if (!progId || !isTempProjectActive() || !capRef || !capData) {
        alert('Elige un programa de emisión.');
        return;
    }
    const program = assignEmisionProgramsCache.find((p) => p.id === progId);
    if (!program || !isEmailAuthorizedForProgram(program, myEmail)) {
        alert('No estás autorizado en este programa.');
        return;
    }

    if (!confirm(
        '¿Mover este proyecto a la carpeta del programa y crear el capítulo para emisión? '
        + 'Se eliminará de tus proyectos temporales.'
    )) return;

    if (assignEmisionAcceptBtn) assignEmisionAcceptBtn.disabled = true;

    const savedTempId = tempProjectId;
    const oldBase = capData.ruta_storage_base;

    try {
        await flushRealtimeSave(true);
        await saveGrafemasFromEditor();

        const numero = await getNextCapituloNumber(progId);
        const folderSlug = await resolveUniqueFolderSlug(progId, capData.nombre || 'proyecto');
        const capDocId = `cap_${numero}`;
        const newBase = `programas/${progId}/rutas/${folderSlug}`;
        const locutoresSnapshot = mapProgramLocutoresToActivos(program);
        const airMs = getNextProgramAirMs(program);

        if (oldBase && oldBase !== newBase) {
            await migrateStorageFolder(app, oldBase, newBase);
        }

        let grafemas = capData.grafemas_locutor || {};
        if (oldBase && oldBase !== newBase) {
            grafemas = await rewriteGrafemasAfterStorageMigrate(app, grafemas, oldBase, newBase);
        }

        const capituloData = {
            programa_id: progId,
            programa_titulo: program.titulo || progId,
            programa_horario: program.inicio && program.fin
                ? `${program.inicio} – ${program.fin}`
                : null,
            numero,
            nombre: capData.nombre,
            descripcion: capData.descripcion || '',
            ruta_carpeta: folderSlug,
            ruta_storage_base: newBase,
            modo_grabacion: 'editor',
            proyecto_editor: true,
            asignado_desde_temporal: savedTempId,
            host_uid: capData.host_uid || myUid,
            creado_por_email: myEmail,
            inicio: capData.inicio || new Date().toISOString(),
            fin: capData.fin || null,
            duracion_ms: capData.duracion_ms || 0,
            locutores_activos: locutoresSnapshot,
            mensajes_front: capData.mensajes_front || [],
            audio_url: capData.audio_url || null,
            audio_borrador_url: capData.audio_borrador_url || null,
            audio_referencia_vivo: capData.audio_referencia_vivo || null,
            audio_pistas: capData.audio_pistas || {},
            grafemas_locutor: grafemas,
            audio_marcas: capData.audio_marcas || [],
            edicion_timeline: capData.edicion_timeline || [],
            estado: 'pendiente_edicion',
            publicado: false,
            grabado_en: capData.grabado_en || serverTimestamp(),
            votos: capData.votos || {},
            edit_chat: capData.edit_chat || [],
            creado_en: serverTimestamp(),
            actualizado_en: serverTimestamp()
        };
        if (airMs) {
            capituloData.publicar_programado_en = new Date(airMs).toISOString();
        }

        await setDoc(doc(db, 'programas', progId, 'capitulos', capDocId), capituloData);
        await setDoc(doc(db, 'programas', progId), { capitulo_count: increment(1) }, { merge: true });
        await deleteDoc(doc(db, 'locutor_proyectos_temp', savedTempId));

        hideEditorModals();
        teardownChapterSession();
        programId = progId;
        capId = capDocId;
        tempProjectId = null;
        loadedChapterKey = '';
        window.history.replaceState(null, '', `editor.html?program=${programId}&cap=${capId}`);
        ensureEditorUiReady();
        const st = document.getElementById('editor-status');
        if (st) {
            st.textContent = `Asignado a ${formatProgramScheduleLabel(program)} · Cap. ${numero}`;
        }
        alert(
            `Proyecto asignado al capítulo ${numero} de «${program.titulo || progId}».\n`
            + `Emisión del bloque: ${formatProximaEmisionLabel(program)}`
        );
        await loadChapter();
    } catch (err) {
        console.error('[assign-emision]', err);
        alert(`No se pudo asignar a emisión: ${err.message}`);
        tempProjectId = savedTempId;
    } finally {
        updateAssignEmisionAcceptState();
    }
}

function wireAssignEmisionModal() {
    btnAssignEmision?.addEventListener('click', (e) => {
        e.stopPropagation();
        closeProjectMenu();
        void openAssignEmisionModal();
    });

    assignEmisionCancelBtn?.addEventListener('click', () => {
        if (assignEmisionModal) assignEmisionModal.hidden = true;
    });

    assignEmisionModal?.addEventListener('click', (e) => {
        if (e.target === assignEmisionModal) assignEmisionModal.hidden = true;
    });

    assignEmisionProgramSelect?.addEventListener('change', () => {
        void refreshAssignEmisionDetails();
    });

    assignEmisionAcceptBtn?.addEventListener('click', () => {
        void confirmAssignToEmision();
    });
}

function wireNewProjectModal() {
    btnNewProject?.addEventListener('click', (e) => {
        e.stopPropagation();
        closeProjectMenu();
        void openNewProjectModal();
    });

    newProjectCancelBtn?.addEventListener('click', () => {
        if (newProjectModal) newProjectModal.hidden = true;
    });

    newProjectModal?.addEventListener('click', (e) => {
        if (e.target === newProjectModal) newProjectModal.hidden = true;
    });

    newProjectNameInput?.addEventListener('input', () => {
        updateNewProjectAcceptState();
        updateNewProjectRutaHint(
            newProjectProgramSelect?.value || '',
            newProjectNameInput.value
        );
        const previewName = newProjectNameInput.value || '';
        const progId = newProjectProgramSelect?.value || '';
        if (progId && newProjectChaptersCache.length >= 0) {
            const program = newProjectProgramsCache.find((p) => p.id === progId);
            void getNextCapituloNumber(progId).then((nextNumero) => {
                renderNewProjectChapterList(newProjectChaptersCache, previewName, nextNumero);
            });
        }
    });

    newProjectProgramSelect?.addEventListener('change', () => {
        void refreshNewProjectChapterList();
    });

    newProjectAcceptBtn?.addEventListener('click', () => {
        void confirmNewProject();
    });
}

// ============================================================
// CONFIGURACIÓN DE PROYECTO (Colaboradores)
// ============================================================

async function fetchUserByEmail(email) {
    try {
        const q = query(collection(db, 'users'), where('email', '==', email.toLowerCase().trim()), limit(1));
        const snap = await getDocs(q);
        if (!snap.empty) {
            const doc = snap.docs[0];
            return { uid: doc.id, ...doc.data() };
        }
        return null;
    } catch (e) {
        console.error('Error fetching user', e);
        return null;
    }
}

function renderCollabList() {
    if (!collabList) return;
    collabList.innerHTML = '';
    
    if (!capData || !capData.colaboradores || Object.keys(capData.colaboradores).length === 0) {
        const empty = document.createElement('li');
        empty.className = 'editor-sidebar__hint';
        empty.textContent = 'Aún no hay colaboradores en este proyecto.';
        collabList.appendChild(empty);
        return;
    }

    const isOwner = capData.owner_uid === myUid || capData.locutor_uid === myUid || (!capData.owner_uid && capData.locutor?.includes(myName));

    Object.entries(capData.colaboradores).forEach(([emailKey, collab]) => {
        const li = document.createElement('li');
        li.className = 'collab-row';
        
        let roleSelectHTML = `<span style="font-size: 0.85rem; color: rgba(255,255,255,0.7);">${collab.rol === 'editor' ? 'Editor' : 'Vista'}</span>`;
        let removeBtnHTML = '';

        if (isOwner) {
            roleSelectHTML = `
                <select class="collab-role-select" data-email="${emailKey}">
                    <option value="editor" ${collab.rol === 'editor' ? 'selected' : ''}>Editor</option>
                    <option value="visualizacion" ${collab.rol === 'visualizacion' ? 'selected' : ''}>Vista</option>
                </select>
            `;
            removeBtnHTML = `
                <button type="button" class="btn-remove-collab" data-email="${emailKey}" title="Eliminar colaborador">×</button>
            `;
        }

        li.innerHTML = `
            <div class="collab-row__info">
                <span class="collab-row__name">${collab.nombre || 'Colaborador'}</span>
                <span class="collab-row__email">${collab.email}</span>
            </div>
            <div class="collab-row__actions">
                ${roleSelectHTML}
                ${removeBtnHTML}
            </div>
        `;

        if (isOwner) {
            li.querySelector('.collab-role-select')?.addEventListener('change', async (e) => {
                const newRole = e.target.value;
                const email = e.target.getAttribute('data-email');
                if (capRef) {
                    await updateDoc(capRef, {
                        [`colaboradores.${email}.rol`]: newRole
                    });
                    capData.colaboradores[email].rol = newRole;
                }
            });

            li.querySelector('.btn-remove-collab')?.addEventListener('click', async (e) => {
                if (!confirm(`¿Eliminar a ${collab.nombre} de los colaboradores?`)) return;
                const email = e.currentTarget.getAttribute('data-email');
                if (capRef) {
                    const updateObj = {};
                    updateObj[`colaboradores.${email}`] = deleteField();
                    await updateDoc(capRef, updateObj);
                    delete capData.colaboradores[email];
                    renderCollabList();
                }
            });
        }

        collabList.appendChild(li);
    });
}

function wireProjectSettingsModal() {
    btnProjectSettings?.addEventListener('click', (e) => {
        e.stopPropagation();
        closeProjectMenu();
        if (projectSettingsModal) {
            projectSettingsModal.hidden = false;
            
            const isOwner = capData?.owner_uid === myUid || capData?.locutor_uid === myUid || (!capData?.owner_uid && capData?.locutor?.includes(myName));
            const addCollabSection = document.querySelector('.collab-add-section');
            if (addCollabSection) {
                addCollabSection.style.display = isOwner ? 'block' : 'none';
            }

            if (projectSettingsAuthor) {
                let authorName = 'Autor desconocido';
                let authorEmail = '';
                if (capData?.owner_uid === myUid) {
                    authorName = myName;
                    authorEmail = myEmail;
                } else if (capData?.locutor) {
                    authorName = capData.locutor;
                }
                projectSettingsAuthor.textContent = `👤 ${authorName} ${authorEmail ? `(${authorEmail})` : ''}`;
            }
            renderCollabList();
        }
    });

    btnCloseProjectSettings?.addEventListener('click', () => {
        if (projectSettingsModal) projectSettingsModal.hidden = true;
    });

    projectSettingsModal?.addEventListener('click', (e) => {
        if (e.target === projectSettingsModal) projectSettingsModal.hidden = true;
    });

    btnToggleAddCollab?.addEventListener('click', () => {
        const isHidden = collabAddForm.hidden;
        collabAddForm.hidden = !isHidden;
        if (!isHidden) {
            collabAddEmail.value = '';
            collabAddUserInfo.hidden = true;
            btnSaveCollab.disabled = true;
            collabFoundUser = null;
        }
    });

    let debounceTimer;
    collabAddEmail?.addEventListener('input', () => {
        clearTimeout(debounceTimer);
        collabAddError.style.display = 'none';
        collabAddUserInfo.hidden = true;
        btnSaveCollab.disabled = true;
        collabFoundUser = null;

        const email = collabAddEmail.value.trim();
        if (email.length < 5 || !email.includes('@')) return;

        if (email.toLowerCase() === myEmail.toLowerCase()) {
            collabAddError.textContent = 'No puedes invitarte a ti mismo.';
            collabAddError.style.display = 'block';
            return;
        }

        debounceTimer = setTimeout(async () => {
            const user = await fetchUserByEmail(email);
            if (user) {
                collabFoundUser = user;
                collabFoundName.textContent = `👤 ${user.name || user.displayName || 'Usuario'}`;
                collabAddUserInfo.hidden = false;
                btnSaveCollab.disabled = false;
            } else {
                collabAddError.textContent = 'No se encontró un usuario con ese correo.';
                collabAddError.style.display = 'block';
            }
        }, 500);
    });

    btnSaveCollab?.addEventListener('click', async () => {
        if (!collabFoundUser || !capRef) return;
        
        btnSaveCollab.disabled = true;
        btnSaveCollab.textContent = 'Guardando...';

        const emailKey = collabFoundUser.email.replace(/[.#$\\[\\]]/g, '_');
        const collabData = {
            email: collabFoundUser.email,
            nombre: collabFoundUser.name || collabFoundUser.displayName || '',
            uid: collabFoundUser.uid,
            rol: collabAddRole.value,
            agregado_en: new Date().toISOString(),
            agregado_por: myEmail
        };

        try {
            await updateDoc(capRef, {
                [`colaboradores.${emailKey}`]: collabData
            });
            if (!capData.colaboradores) capData.colaboradores = {};
            capData.colaboradores[emailKey] = collabData;
            
            collabAddForm.hidden = true;
            collabAddEmail.value = '';
            collabAddUserInfo.hidden = true;
            collabFoundUser = null;
            
            renderCollabList();
        } catch (e) {
            console.error(e);
            collabAddError.textContent = 'Error al guardar. Permisos insuficientes.';
            collabAddError.style.display = 'block';
        } finally {
            btnSaveCollab.disabled = false;
            btnSaveCollab.textContent = 'Guardar colaborador';
        }
    });
}


// ============================================================
// MENÚ PROYECTO (carpeta)
// ============================================================
function closeProjectMenu() {
    if (!projectMenuDropdown) return;
    projectMenuDropdown.hidden = true;
    btnProjectMenu?.setAttribute('aria-expanded', 'false');
}

function openProjectMenu() {
    if (!projectMenuDropdown) return;
    projectMenuDropdown.hidden = false;
    btnProjectMenu?.setAttribute('aria-expanded', 'true');
}

function toggleProjectMenu() {
    if (!projectMenuDropdown) return;
    if (projectMenuDropdown.hidden) openProjectMenu();
    else closeProjectMenu();
}

function wireProjectMenu() {
    if (!btnProjectMenu || !projectMenuDropdown) return;

    btnProjectMenu.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleProjectMenu();
    });

    btnLoadChapter?.addEventListener('click', (e) => {
        e.stopPropagation();
        closeProjectMenu();
        void openChapterPicker();
    });

    btnSaveProject?.addEventListener('click', (e) => {
        e.stopPropagation();
        closeProjectMenu();
        openSaveProjectModal();
    });

    document.addEventListener('click', (e) => {
        if (projectMenuDropdown.hidden) return;
        if (!e.target.closest('.editor-project-menu')) {
            closeProjectMenu();
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeProjectMenu();
    });
}

// ============================================================
// LISTENERS
// ============================================================
wireProjectMenu();
wireNewProjectModal();
wireAssignEmisionModal();
wireProjectSettingsModal();
modalVoteYes?.addEventListener('click', () => castVote('si'));
modalVoteNo?.addEventListener('click', () => castVote('no'));
btnPublish?.addEventListener('click', () => publishChapter());
modalCancel?.addEventListener('click', () => { if (saveModal) saveModal.hidden = true; });
btnVoice?.addEventListener('click', () => toggleVoiceCall());
document.addEventListener('editor-edit-committed', () => { scheduleRealtimeSave(); });

document.getElementById('chapter-picker-close')?.addEventListener('click', () => {
    if (loadChapterModal) loadChapterModal.hidden = true;
});
loadChapterModal?.addEventListener('click', (e) => {
    if (e.target === loadChapterModal) loadChapterModal.hidden = true;
});

document.querySelectorAll('.editor-modal').forEach((el) => {
    el.hidden = true;
});

initEditorAudioDeviceSelectors({
    inputEl: document.getElementById('editor-audio-input'),
    outputEl: document.getElementById('editor-audio-output'),
    onOutputChange: () => refreshEditorPlaybackSink()
});

const CHAT_SIDEBAR_COLLAPSED_KEY = 'editor_chat_collapsed';

function initChatSidebarCollapse() {
    const layout = document.getElementById('editor-program-layout');
    const btn = document.getElementById('btn-collapse-chat');
    if (!layout || !btn) return;

    const apply = (collapsed) => {
        layout.classList.toggle('editor-chat-collapsed', collapsed);
        btn.setAttribute('aria-expanded', String(!collapsed));
        btn.textContent = collapsed ? '‹' : '›';
        btn.title = collapsed ? 'Mostrar chat de edición' : 'Ocultar chat de edición';
        btn.setAttribute('aria-label', btn.title);
    };

    try {
        apply(localStorage.getItem(CHAT_SIDEBAR_COLLAPSED_KEY) === '1');
    } catch (_) {
        apply(false);
    }

    btn.addEventListener('click', () => {
        const collapsed = !layout.classList.contains('editor-chat-collapsed');
        apply(collapsed);
        try {
            localStorage.setItem(CHAT_SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
        } catch (_) { /* sin almacenamiento */ }
    });
}

initChatSidebarCollapse();

onAuthStateChanged(auth, async (user) => {
    if (!user) {
        window.location.href = 'index.html';
        return;
    }
    myEmail = normalizeEmail(user.email);
    myName  = user.displayName || user.email?.split('@')[0] || 'Locutor';
    myUid   = user.uid;
    myPhotoURL = user.photoURL || '';
    hideEditorModals();
    ensureEditorUiReady();
    initEditorEmpty();
    applyLockedUI();
    updateAddPergaminoButton(false);
    if (tempProjectId) {
        const key = `${myUid}|temp|${tempProjectId}`;
        if (key === loadedChapterKey) return;
        loadedChapterKey = key;
        await loadTempProject();
    } else if (programId && capId) {
        const key = `${myUid}|${programId}|${capId}`;
        if (key === loadedChapterKey) return;
        loadedChapterKey = key;
        await loadChapter();
    }
});

/** Por si el overlay o un modal quedan visibles tras un error de red o carga. */
window.setTimeout(() => ensureEditorUiReady(), 4000);

window.addEventListener('pagehide', () => {
    stopPresenceHeartbeat();
    stopSpeakingMonitorLoop();
    if (scheduledPublishTimer) clearInterval(scheduledPublishTimer);
    localVoiceStream?.getTracks().forEach((t) => t.stop());
    if (capRef && myEmail) {
        const key = editorPresenceKey(myEmail);
        updateDoc(capRef, { [`editores_activos.${key}`]: deleteField() }).catch(() => {});
    }
});
