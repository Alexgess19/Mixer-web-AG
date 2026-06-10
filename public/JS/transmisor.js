// ============================================================
// AUDIO AG SUITE — SALA MULTI-LOCUTOR
// transmisor.js — Sala multi-locutor con grabación única por capítulo
// ============================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import {
    getAuth, onAuthStateChanged, signOut,
    createUserWithEmailAndPassword, signInWithEmailAndPassword
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import {
    getFirestore, doc, getDoc, setDoc, deleteDoc,
    collection, getDocs, addDoc, onSnapshot,
    serverTimestamp, increment, updateDoc, deleteField,
    arrayUnion, arrayRemove,
    query, where
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import {
    getStorage, ref, getDownloadURL, uploadBytesResumable
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-storage.js";
import {
    LOCUTOR_PRESHOW_MIN,
    getChapterTargetOccurrence,
    getLocutorChapterContext,
    getLocutorOccurrences,
    getLocutorStudioState,
    formatProgramScheduleLabel,
    isEmailAuthorizedForProgram,
    isInPreShowWindow,
    normalizeEmail
} from './scheduleRoute.js';
import { initDeviceDetector } from './deviceDetector.js';
import { USE_AUDIO_SERVER } from './audioConfig.js';
import { StudioAudioClient } from './studioAudioClient.js';
import { defaultChapterName, shouldApplyDefaultChapterName } from './chapterNaming.js';
import { hasSignificantAudio } from './audioAnalysis.js';
import {
    loadRoomGuestSession,
    clearRoomGuestSession,
    updateRoomGuestPresence,
    revokeRoomGuestAsHost
} from './roomGuestSession.js';
import {
    buildAudioMarcas,
    defaultCapituloNombreFromProgram,
    chapterNeedsPreShowSetup
} from './capituloRecording.js';
import {
    slugifyCapituloNombre,
    getLocutorStemStoragePath,
    getMasterMezclaStoragePath
} from './capituloRoutes.js';
import { buildGrafemasLocutorFromLegacy } from './grafemaModel.js';
import {
    escapeChatHtml,
    truncateChatText,
    formatChatMessageDateTime,
    buildReplyToPayload,
    findChatMessageById,
    formatReplyPreviewText
} from './chatRepliesShared.js';
import {
    renderUnifiedChatMessage,
    renderChatEmptyState,
    highlightChatMessage,
    createChatPresenceDisplay,
    buildMessageStatsFromChat,
    applyPresenceLayoutMode,
    chatAvatarUrl
} from './chatUi.js';

// ============================================================
// CONFIGURACIÓN FIREBASE
// ============================================================
const firebaseConfig = {
    apiKey: "AIzaSyAW1h7AEYIKegBM6qODoFNRSwSv8m8Tp7I",
    authDomain: "radio-cola.firebaseapp.com",
    databaseURL: "https://radio-cola-default-rtdb.firebaseio.com",
    projectId: "radio-cola",
    storageBucket: "radio-cola.firebasestorage.app",
    messagingSenderId: "1071959385660",
    appId: "1:1071959385660:web:9919569ec3e2d57e1e8539",
    measurementId: "G-ZK21FLBX3R"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);

// ============================================================
// ESTADO GLOBAL
// ============================================================
let myUser = null;          // Firebase Auth user
let myUid = null;           // UID (firebase UID o id temporal para invitados)
let myName = '';            // Nombre visible en la sala
let myLocutorId = null;     // ID del documento en la subcolección locutores
let isHost = false;         // Primer locutor que creó la sala
let isOnAir = false;        // El host activó explícitamente la transmisión al aire
let isGuestTelematico = false; // Invitado telemático (vista restringida)
let esInvitadoSala = false;    // Locutor invitado (telemático): UI mínima
let invitadoPor = null;     // UID del locutor que creó este acceso telemático

let activeProgramId = null;
let activeProgramTitle = null;
let capituloNumero = 1;
let programLocutoresAutorizados = []; // Locutores definidos en la grilla del programa

// Grilla / ruta 24h
let allProgramsList = [];
let scheduleTickTimer = null;
let stationOnAirOccurrence = null;
let stationNextOccurrence = null;
let chapterTargetOccurrence = null;
let myStudioState = null;
let myCanTransmit = false;
let amIInCurrentProgram = false; // ¿Estoy en un bloque en vivo propio?
let amIInNextProgram    = false; // ¿Estoy en pre-show de un bloque propio que aún no empieza?
let myBroadcastProgramId = null; // Sala de transmisión / grabación del locutor
let myCapituloEditProgramId = null; // Programa al que pertenece el formulario de capítulo
let capituloPrepUnsub = null;
let capituloPrepProgramId = null;
let outroWarningsFired  = new Set(); // Qué avisos de cierre ya se emitieron ('15','5','1','end')
let outroWarningsLiveId = null;  // ID de la ocurrencia activa para limpiar los avisos al cambiar
let salaOnAirProgramId = null;
let salaNextProgramId = null;
let salaLocutoresLive = [];
let salaLocutoresNext = [];

// Sala
let roomUnsub = null;
let locutoresUnsub = null;
let locutoresUnsubLive = null;
let locutoresUnsubNext = null;
let currentRoom = {};
/** Locutores del programa de capítulo activo (roles, mediador). */
let currentLocutores = [];

// Roles centralizados (desde Firestore sala)
let currentRoles = {};      // { musica: string|null, mediador: string[], mensajes: string[] }
let currentRoomMutes = [];  // UIDs silenciados por el mediador (programa activo / capítulo)
const roomMutesByProgram = new Map(); // programId → uid[]
const roomMutesUnsubs = new Map(); // programId → unsubscribe
let chatUnsub = null;       // Listener del chat interno de locutores
let studioChatPresenceDisplay = null;
let chatNotifyUnsub = null;
let currentChatMsgs = [];   // Historial local de msgs del chat para re-renderizar widgets
let chatNotifications = [];
let pendingChatReply = null;
let chatReplyContext = 'main';
let activeChatNotification = null;

// Audio — Web Audio API
let audioCtx = null;
let masterGain = null;
let mixDestination = null;  // MediaStreamDestination — fuente de la grabación
let analyser = null;
let animFrameId = null;

// Streams de audio por locutor
let localStreams = new Map();    // locutorId → MediaStream (micrófonos locales)
let remoteStreams = new Map();   // locutorId → MediaStream (audio WebRTC remoto)
let sourceNodes = new Map();     // locutorId → MediaStreamSourceNode
let gainNodes = new Map();       // locutorId → GainNode
let micStates = new Map();       // locutorId → boolean
let userMicGains = new Map();    // locutorId → number (ganancia seleccionada)

// Retorno de escucha (audífonos dedicados): sala sin la propia voz; nunca por parlantes del sistema
let monitorGain = null;
let monitorSinkReady = false;
let monitorAudioEl = null;
let monitorLocalTaps = new Map();       // sourceId → GainNode (taps locales)
let monitorMixByTarget = new Map();     // locutorId → { dest, taps: Map<sourceId, GainNode> }
let monitorOutboundCalls = new Map();   // locutorId → PeerJS call (solo host)
let inboundMonitorSource = null;

// Audio de Música (stream local; el mix usa la misma ruta que los micrófonos)
let localMusicStream = null;
let isMusicActive = false;

function musicMixKey(locutorId) {
    return `music_${locutorId}`;
}

// Grabación: mix maestro + pistas individuales (mic / música)
let mediaRecorder = null;
let recordedChunks = [];
let stemRecorders = new Map();
/** Cinta multipista: segmentos por mic/música con posición en ms desde recStartTime */
let stemTapes = new Map();
let recStartTime = 0;
let capituloNombreManual = false;
let studioAudioClient = null;
let recTimerInterval = null;
let publishedMessages = [];
let recordingEventMarks = [];
let isSavingRecording = false;
let isRoomGuestSession = false;

// Portada del capítulo
let portadaFile = null;
let portadaUrl = null;

// WebRTC — PeerJS
let myPeer = null;
let listenerCalls = new Map();  // Oyentes conectados (clave: clientId, valor: call)
let broadcasterCalls = new Map(); // locutorId → llamada WebRTC entrante de otro locutor

// Mensajes
let msgTimerInterval = null;
let msgStartMs = 0;
let msgIsPermanent = false;
let msgActive = false;
let msgUnsub = null;

let myPresencialGuests = [];    // Invitados presenciales locales (no subidos a firestore)

// Preferencias de dispositivos (sobreviven a re-renders de la sala y al panel de música oculto)
let selectedMusicDeviceId = null;
let selectedHeadphoneDeviceId = null;
const preferredMicDeviceId = new Map(); // locutorId → deviceId
let audioInputEnumPrimed = null;
let headphoneOutputEnumPrimed = false;
let deviceChangeListenerAttached = false;
let lastDjRolePanelVisible = false;

// ---- Controles de módulo de música ----
let musicVolumeLevel = 1.0;          // 0–1, controlado por el fader
let musicGainNode = null;            // GainNode dedicado al volumen de la música
let vocalCancelActive = false;       // Cancelación de voz ON/OFF
let vocalCancelNodes = [];           // Array de BiquadFilterNodes activos
let autoDuckActive = false;          // Auto-duck ON/OFF
let duckLevelFraction = 0.25;        // Fracción a la que baja la música (25%)
let duckThresholdDb = -40;           // dB RMS de micrófonos de locutores que activa el duck
let isDucked = false;                // Estado actual del duck
let duckRampTimer = null;            // setTimeout para rampa suave de duck
let duckMonitorRaf = null;           // loop de análisis de nivel
const micLevelAnalysers = new Map(); // locutorId → { analyser, dataArray }

function primeAudioInputEnumeration() {
    if (!navigator.mediaDevices?.getUserMedia) return Promise.resolve();
    if (!audioInputEnumPrimed) {
        audioInputEnumPrimed = navigator.mediaDevices.getUserMedia({ audio: true })
            .then((stream) => { stream.getTracks().forEach((t) => t.stop()); })
            .catch(() => { /* permiso denegado: igualmente intentamos enumerateDevices */ });
    }
    return audioInputEnumPrimed;
}

// ============================================================
// DOM REFERENCIAS
// ============================================================
const headerProgramName = document.getElementById('header-program-name');
const recBadge = document.getElementById('rec-badge');
const recTimer = document.getElementById('rec-timer');
const onairBadge = document.getElementById('onair-badge');
const onairText = document.getElementById('onair-text');
const adminPanelBtn = document.getElementById('admin-panel-btn');
const logoutBtn = document.getElementById('logout-btn');
const finalizeBroadcastBtn = document.getElementById('finalize-broadcast-btn');
const goOnAirBtn = document.getElementById('btn-go-on-air');

const capituloSection = document.getElementById('capitulo-section');
const capituloNombre = document.getElementById('capitulo-nombre');
const capituloLabel = document.getElementById('capitulo-label');
const capituloSaveBtn = document.getElementById('capitulo-save-btn');
const capituloToggleBtn = document.getElementById('capitulo-toggle-btn');
const capituloSaveDialog = document.getElementById('capitulo-save-dialog');
const capituloDialogTitle = document.getElementById('capitulo-dialog-title');
const capituloDialogMessage = document.getElementById('capitulo-dialog-message');
const capituloDialogConfirm = document.getElementById('capitulo-dialog-confirm');
const capituloDialogCancel = document.getElementById('capitulo-dialog-cancel');
const capituloTematicaSelect = document.getElementById('capitulo-tematica-select');
const capituloTematicaOtherBox = document.getElementById('capitulo-tematica-other');
const capituloTematicaOtherInput = document.getElementById('capitulo-tematica-other-input');
const capituloTematicaOtherAccept = document.getElementById('capitulo-tematica-other-accept');
const capituloTematicaOtherCancel = document.getElementById('capitulo-tematica-other-cancel');
const capituloTematicasSelectedEl = document.getElementById('capitulo-tematicas-selected');
const capituloConfigStatus = document.getElementById('capitulo-config-status');
const capituloRolesSection = document.getElementById('capitulo-roles-section');
let capituloFormLocked = false;
const roleDjSelect = document.getElementById('role-dj-select');
const roleMensajes1Select = document.getElementById('role-mensajes-1-select');
const roleMensajes2Select = document.getElementById('role-mensajes-2-select');
const roleMediador1Select = document.getElementById('role-mediador-1-select');
const roleMediador2Select = document.getElementById('role-mediador-2-select');
const capituloRoleSelects = [
    roleDjSelect, roleMensajes1Select, roleMensajes2Select,
    roleMediador1Select, roleMediador2Select
].filter(Boolean);
const broadcasterControlGrid = document.getElementById('broadcaster-control-grid');
const chatCardEl = document.getElementById('chat-card');
const transmisorAppEl = document.querySelector('.transmisor-app');
const studioChatToggleBtn = document.getElementById('studio-chat-toggle-btn');
const STUDIO_CHAT_MINIMIZED_KEY = 'radio_cola_studio_chat_minimized';

let roleSelectorsSyncing = false;
let rolePersistTimer = null;

const DEFAULT_CAPITULO_TEMATICAS = [
    { id: 'health', label: '🏥 Salud/Bienestar' },
    { id: 'relax', label: '🌸 Relajación' },
    { id: 'nature', label: '🍃 Ecología' },
    { id: 'community', label: '🎙️ Comunidad' },
    { id: 'entertainment', label: '🎉 Entretenimiento' },
    { id: 'news', label: '📰 Noticias' },
    { id: 'current_affairs', label: '🌐 Actualidad' },
    { id: 'fashion', label: '👑 Moda' },
    { id: 'sports', label: '🏆 Deportes' },
    { id: 'arts', label: '🎨 Artes' },
    { id: 'technology', label: '💻 Tecnología' },
    { id: 'humor', label: '😂 Humor' }
];
const TEMATICA_OTHER_VALUE = '__other__';

let userCustomTematicas = [];
let selectedCapituloTematicas = [];
let capituloTematicasDirty = false;
let capituloFormContextKey = null;

function slugifyTematicaId(label) {
    const base = (label || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48);
    return base ? `custom_${base}` : `custom_${Date.now()}`;
}

function findTematicaById(id) {
    const preset = DEFAULT_CAPITULO_TEMATICAS.find((t) => t.id === id);
    if (preset) return { ...preset };
    const customLabel = userCustomTematicas.find((l) => slugifyTematicaId(l) === id);
    if (customLabel) return { id, label: customLabel, custom: true };
    const selected = selectedCapituloTematicas.find((t) => t.id === id);
    return selected ? { ...selected } : null;
}

function getAllTematicaCatalog() {
    const catalog = [...DEFAULT_CAPITULO_TEMATICAS];
    userCustomTematicas.forEach((label) => {
        const id = slugifyTematicaId(label);
        if (!catalog.some((t) => t.id === id)) {
            catalog.push({ id, label, custom: true });
        }
    });
    return catalog;
}

function hideCapituloTematicaOtherBox() {
    if (capituloTematicaOtherBox) capituloTematicaOtherBox.hidden = true;
    if (capituloTematicaOtherInput) capituloTematicaOtherInput.value = '';
    if (capituloTematicaSelect) capituloTematicaSelect.value = '';
}

function showCapituloTematicaOtherBox() {
    if (capituloTematicaOtherBox) capituloTematicaOtherBox.hidden = false;
    if (capituloTematicaOtherInput) {
        capituloTematicaOtherInput.value = '';
        capituloTematicaOtherInput.focus();
    }
}

function renderCapituloTematicaSelect() {
    if (!capituloTematicaSelect) return;
    const selectedIds = new Set(selectedCapituloTematicas.map((t) => t.id));
    const available = getAllTematicaCatalog().filter((t) => !selectedIds.has(t.id));

    capituloTematicaSelect.innerHTML = '<option value="">Selecciona una temática…</option>';
    available.forEach((t) => {
        const opt = document.createElement('option');
        opt.value = t.id;
        opt.textContent = t.label;
        capituloTematicaSelect.appendChild(opt);
    });
    const otro = document.createElement('option');
    otro.value = TEMATICA_OTHER_VALUE;
    otro.textContent = '✏️ Otro…';
    capituloTematicaSelect.appendChild(otro);
}

function renderCapituloTematicasSelected() {
    if (!capituloTematicasSelectedEl) return;
    capituloTematicasSelectedEl.innerHTML = '';
    selectedCapituloTematicas.forEach((t) => {
        const chip = document.createElement('span');
        chip.className = 'capitulo-tematica-chip';
        chip.appendChild(document.createTextNode(t.label));
        if (!capituloFormLocked) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'capitulo-tematica-chip__remove';
            btn.setAttribute('data-id', t.id);
            btn.setAttribute('aria-label', `Quitar ${t.label}`);
            btn.textContent = '×';
            chip.appendChild(btn);
        }
        capituloTematicasSelectedEl.appendChild(chip);
    });
}

function addCapituloTematica(item) {
    if (!item || selectedCapituloTematicas.some((t) => t.id === item.id)) return;
    selectedCapituloTematicas.push({ id: item.id, label: item.label, custom: !!item.custom });
    capituloTematicasDirty = true;
    hideCapituloTematicaOtherBox();
    renderCapituloTematicaSelect();
    renderCapituloTematicasSelected();
}

function removeCapituloTematica(id) {
    selectedCapituloTematicas = selectedCapituloTematicas.filter((t) => t.id !== id);
    capituloTematicasDirty = true;
    renderCapituloTematicaSelect();
    renderCapituloTematicasSelected();
}

function getCapituloTematicasPayload() {
    return selectedCapituloTematicas.map((t) => ({
        id: t.id,
        label: t.label,
        custom: !!t.custom
    }));
}

function applyCapituloTematicasFromPayload(list) {
    if (!Array.isArray(list) || capituloTematicasDirty) return;
    selectedCapituloTematicas = list
        .map((t) => {
            if (typeof t === 'string') {
                const found = findTematicaById(t) || { id: t, label: t };
                return { id: found.id, label: found.label, custom: !!found.custom };
            }
            if (t && t.id && t.label) {
                return { id: t.id, label: t.label, custom: !!t.custom };
            }
            return null;
        })
        .filter(Boolean);
    renderCapituloTematicaSelect();
    renderCapituloTematicasSelected();
}

async function loadUserCustomTematicas(uid) {
    if (!uid) return;
    try {
        const snap = await getDoc(doc(db, 'users', uid));
        if (snap.exists()) {
            userCustomTematicas = [...new Set(
                (snap.data().tematicas_personalizadas || [])
                    .map((s) => String(s).trim())
                    .filter(Boolean)
            )];
        } else {
            userCustomTematicas = [];
        }
    } catch (e) {
        console.warn('No se pudieron cargar temáticas personalizadas:', e);
        userCustomTematicas = [];
    }
}

async function persistUserCustomTematica(label) {
    const trimmed = label.trim();
    if (!trimmed || !myUid) return;
    const exists = userCustomTematicas.some(
        (t) => t.toLowerCase() === trimmed.toLowerCase()
    );
    if (exists) return;

    userCustomTematicas.push(trimmed);
    await setDoc(doc(db, 'users', myUid), {
        tematicas_personalizadas: userCustomTematicas,
        email: myUser?.email || auth.currentUser?.email || '',
        updated_at: serverTimestamp()
    }, { merge: true });
}

async function loadCapituloDraftTematicas(programId, numero) {
    if (!programId || !numero) return;
    try {
        const snap = await getDoc(
            doc(db, 'programas', programId, 'capitulos', `cap_${numero}`)
        );
        if (snap.exists() && snap.data().tematicas) {
            capituloTematicasDirty = false;
            applyCapituloTematicasFromPayload(snap.data().tematicas);
        }
    } catch (e) {
        console.warn('No se pudo cargar borrador de temáticas:', e);
    }
}

async function initCapituloTematicasForSession(programId) {
    selectedCapituloTematicas = [];
    capituloTematicasDirty = false;
    hideCapituloTematicaOtherBox();
    await loadUserCustomTematicas(myUid);
    renderCapituloTematicaSelect();
    renderCapituloTematicasSelected();
    await loadCapituloDraftTematicas(programId, capituloNumero);
    const roomSnap = await getDoc(doc(db, 'program_active_streams', programId));
    if (
        roomSnap.exists()
        && roomSnap.data().capitulo_tematicas
        && Number(roomSnap.data().capitulo_numero || 0) === Number(capituloNumero)
    ) {
        applyCapituloTematicasFromPayload(roomSnap.data().capitulo_tematicas);
    }
}

// ============================================================
// RESTAURAR DATOS DEL CAPÍTULO DESDE FIRESTORE
// ============================================================
/**
 * Aplica al formulario del capítulo los datos ya guardados en Firestore.
 * Se llama tanto al reconectarse a una sala existente como en el primer
 * snapshot de `subscribeToSala`, para que ningún campo quede vacío
 * tras una recarga de página.
 *
 * @param {Object} data  Datos del documento `program_active_streams/{programId}`
 */
function restoreCapituloUIFromFirestore(data) {
    if (!data) return;

    // --- Nombre ---
    if (data.capitulo_nombre && capituloNombre && document.activeElement !== capituloNombre) {
        capituloNombre.value = data.capitulo_nombre;
    }

    // --- Descripción ---
    const descInput = document.getElementById('capitulo-desc-input');
    if (data.capitulo_descripcion && descInput && document.activeElement !== descInput) {
        descInput.value = data.capitulo_descripcion;
    }

    // --- Portada (preview de URL ya subida) ---
    if (data.capitulo_imagen_url) {
        const portadaPreviewWrap = document.getElementById('portada-preview-wrap');
        const portadaPreviewImg  = document.getElementById('portada-preview-img');
        const imagePlaceholder   = document.getElementById('image-placeholder');

        // Solo restaurar si no hay ya una imagen local seleccionada en el input
        const portadaInput = document.getElementById('capitulo-portada-input');
        const hasLocalFile = portadaInput && portadaInput.files && portadaInput.files.length > 0;

        if (!hasLocalFile && portadaPreviewImg && portadaPreviewWrap) {
            portadaPreviewImg.src  = data.capitulo_imagen_url;
            portadaPreviewWrap.style.display = 'block';
            if (imagePlaceholder) imagePlaceholder.style.display = 'none';
            // Mantener la URL en el estado global para que no se vuelva a subir
            portadaUrl = data.capitulo_imagen_url;
        }
    }

    // --- Temáticas ---
    if (data.capitulo_tematicas) {
        applyCapituloTematicasFromPayload(data.capitulo_tematicas);
    }
}

/**
 * Restaura los datos del capítulo también desde la subcolección de borradores
 * (`programas/{id}/capitulos/cap_N`), útil cuando `program_active_streams`
 * todavía no tiene todos los campos (ej. primera recarga antes de guardar).
 */
async function restoreCapituloDraftFromSubcollection(programId, numero) {
    if (!programId || !numero) return null;
    try {
        const snap = await getDoc(
            doc(db, 'programas', programId, 'capitulos', `cap_${numero}`)
        );
        if (!snap.exists()) return null;
        const data = snap.data();

        // Nombre
        if (data.nombre && capituloNombre && !capituloNombre.value) {
            capituloNombre.value = data.nombre;
        }
        // Descripción
        const descInput = document.getElementById('capitulo-desc-input');
        if (data.descripcion && descInput && !descInput.value) {
            descInput.value = data.descripcion;
        }
        // Portada
        if (data.imagen_url && !portadaUrl) {
            const portadaPreviewWrap = document.getElementById('portada-preview-wrap');
            const portadaPreviewImg  = document.getElementById('portada-preview-img');
            const imagePlaceholder   = document.getElementById('image-placeholder');
            const portadaInput       = document.getElementById('capitulo-portada-input');
            const hasLocalFile = portadaInput && portadaInput.files && portadaInput.files.length > 0;
            if (!hasLocalFile && portadaPreviewImg && portadaPreviewWrap) {
                portadaPreviewImg.src  = data.imagen_url;
                portadaPreviewWrap.style.display = 'block';
                if (imagePlaceholder) imagePlaceholder.style.display = 'none';
                portadaUrl = data.imagen_url;
            }
        }
        // Temáticas (si aún no se aplicaron)
        if (data.tematicas && !selectedCapituloTematicas.length) {
            capituloTematicasDirty = false;
            applyCapituloTematicasFromPayload(data.tematicas);
        }
        return data;
    } catch (e) {
        console.warn('No se pudo restaurar borrador del capítulo desde subcolección:', e);
        return null;
    }
}

function buildCapituloContextKey(programId, numero) {
    return `${programId || 'none'}::${numero || '0'}`;
}

function hasCapituloDraftData(data) {
    if (!data) return false;
    if ((data.capitulo_nombre || '').trim()) return true;
    if ((data.capitulo_descripcion || '').trim()) return true;
    if (data.capitulo_imagen_url) return true;
    if (Array.isArray(data.capitulo_tematicas) && data.capitulo_tematicas.length > 0) return true;
    if ((data.nombre || '').trim()) return true;
    if ((data.descripcion || '').trim()) return true;
    if (data.imagen_url) return true;
    if (Array.isArray(data.tematicas) && data.tematicas.length > 0) return true;
    if (data.borrador_guardado) return true;
    return false;
}

async function applyCapituloContext(programId, numero, roomData = null) {
    if (!programId || !numero) return;
    const nextKey = buildCapituloContextKey(programId, numero);
    const contextChanged = capituloFormContextKey !== nextKey;
    if (contextChanged) {
        resetCapituloFormUI();
    }
    capituloFormContextKey = nextKey;
    capituloNumero = numero;
    if (capituloLabel) capituloLabel.innerText = `CAP. #${capituloNumero}`;

    await initCapituloTematicasForSession(programId);

    let hasSavedConfig = false;
    if (roomData && Number(roomData.capitulo_numero || 0) === Number(numero)) {
        restoreCapituloUIFromFirestore(roomData);
        hasSavedConfig = hasCapituloDraftData(roomData);
    }

    const subcollectionDraft = await restoreCapituloDraftFromSubcollection(programId, numero);
    if (subcollectionDraft) {
        hasSavedConfig = hasSavedConfig || hasCapituloDraftData(subcollectionDraft);
    }

    setCapituloPanelCollapsed(hasSavedConfig);
    updateCapituloIndicator();
}

function setCapituloFormEditable(editable, { reason = '' } = {}) {
    capituloFormLocked = !editable;
    if (capituloSection) {
        capituloSection.classList.toggle('capitulo-panel--locked', !editable);
    }
    const lockable = [
        capituloNombre,
        document.getElementById('capitulo-desc-input'),
        document.getElementById('capitulo-portada-input'),
        capituloTematicaSelect,
        capituloTematicaOtherInput,
        capituloTematicaOtherAccept,
        capituloTematicaOtherCancel,
        ...capituloRoleSelects
    ];
    lockable.forEach((el) => {
        if (el) el.disabled = !editable;
    });
    if (capituloSaveBtn) capituloSaveBtn.disabled = !editable;
    const portadaRemove = document.getElementById('portada-remove-btn');
    if (portadaRemove) portadaRemove.style.display = editable ? '' : 'none';
    const uploadZone = document.getElementById('image-upload-zone');
    if (uploadZone) uploadZone.style.pointerEvents = editable ? '' : 'none';
    if (capituloConfigStatus) {
        capituloConfigStatus.textContent = reason || '';
    }
    renderCapituloTematicasSelected();
    updateCapituloIndicator();
}

function updateCapituloIndicator() {
    if (!capituloLabel) return;
    const n = capituloNumero || 1;
    const editProg = allProgramsList.find((p) => p.id === myCapituloEditProgramId);
    const liveProg = allProgramsList.find((p) => p.id === (myStudioState?.liveMine?.id || myBroadcastProgramId));
    const editLabel = editProg ? formatProgramScheduleLabel(editProg) : '';
    const liveLabel = liveProg ? formatProgramScheduleLabel(liveProg) : '';

    if (amIInNextProgram && !capituloFormLocked) {
        const nombre = capituloNombre?.value?.trim();
        capituloLabel.textContent = nombre
            ? `CAP. #${n} · Próxima emisión · ${editLabel}`
            : `CAP. #${n} · Configura el capítulo · ${editLabel}`;
    } else if (amIInNextProgram && capituloFormLocked) {
        const nombre = capituloNombre?.value?.trim() || `Capítulo ${n}`;
        capituloLabel.textContent = `CAP. #${n} · ${nombre} · ${editLabel} (guardado)`;
    } else if (amIInCurrentProgram) {
        const nombre = capituloNombre?.value?.trim() || `Capítulo ${n}`;
        capituloLabel.textContent = `CAP. #${n} · ${nombre} · ${liveLabel} (bloqueado)`;
    } else {
        capituloLabel.textContent = `CAP. #${n}`;
    }
}

function initCapituloTematicasUI() {
    capituloTematicaSelect?.addEventListener('change', () => {
        const value = capituloTematicaSelect.value;
        if (!value) {
            hideCapituloTematicaOtherBox();
            return;
        }
        if (value === TEMATICA_OTHER_VALUE) {
            showCapituloTematicaOtherBox();
            return;
        }
        hideCapituloTematicaOtherBox();
        const item = findTematicaById(value);
        if (item) addCapituloTematica(item);
    });

    capituloTematicaOtherCancel?.addEventListener('click', () => {
        hideCapituloTematicaOtherBox();
    });

    capituloTematicaOtherAccept?.addEventListener('click', async () => {
        const label = capituloTematicaOtherInput?.value.trim();
        if (!label) {
            showToast('Escribe un nombre para la temática.', 'error');
            return;
        }
        try {
            await persistUserCustomTematica(label);
            const id = slugifyTematicaId(label);
            addCapituloTematica({ id, label, custom: true });
        } catch (e) {
            log('Error al guardar temática personalizada: ' + e.message, 'error');
            showToast('No se pudo guardar la temática personalizada.', 'error');
        }
    });

    capituloTematicaOtherInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            capituloTematicaOtherAccept?.click();
        }
        if (e.key === 'Escape') {
            hideCapituloTematicaOtherBox();
        }
    });

    capituloTematicasSelectedEl?.addEventListener('click', (e) => {
        const btn = e.target.closest('.capitulo-tematica-chip__remove');
        if (!btn) return;
        removeCapituloTematica(btn.getAttribute('data-id'));
    });
}

function setCapituloPanelCollapsed(collapsed) {
    if (!capituloSection) return;
    capituloSection.classList.toggle('is-collapsed', collapsed);
    if (capituloToggleBtn) {
        capituloToggleBtn.setAttribute('aria-expanded', String(!collapsed));
        capituloToggleBtn.setAttribute('aria-label', collapsed ? 'Expandir panel' : 'Minimizar panel');
        capituloToggleBtn.title = collapsed ? 'Expandir' : 'Minimizar';
    }
}

function showCapituloConfirmDialog() {
    if (!capituloSaveDialog) return;
    const capNombre = capituloNombre.value.trim() || `Capítulo ${capituloNumero}`;
    if (capituloDialogTitle) capituloDialogTitle.textContent = '¿Guardar capítulo?';
    if (capituloDialogMessage) {
        const temas = selectedCapituloTematicas.length
            ? selectedCapituloTematicas.map((t) => t.label).join(', ')
            : 'sin temáticas';
        capituloDialogMessage.textContent =
            `¿Confirmas guardar "${capNombre}"? Se publicarán descripción, portada y temáticas (${temas}) para los oyentes.`;
    }
    if (capituloDialogConfirm) {
        capituloDialogConfirm.disabled = false;
        capituloDialogConfirm.textContent = 'Sí, guardar';
    }
    capituloSaveDialog.hidden = false;
}

function hideCapituloSaveDialog() {
    if (capituloSaveDialog) capituloSaveDialog.hidden = true;
}

async function confirmAndSaveCapitulo() {
    if (!capituloDialogConfirm) return;
    capituloDialogConfirm.disabled = true;
    const oldConfirmText = capituloDialogConfirm.textContent;
    capituloDialogConfirm.textContent = 'Guardando...';
    try {
        const capNombre = await saveCapituloDraft();
        if (capNombre) {
            hideCapituloSaveDialog();
            setCapituloPanelCollapsed(true);
            setCapituloFormEditable(false, {
                reason: 'Capítulo guardado. Los datos mostrados son los que verán los oyentes al emitir.'
            });
            showToast(`Capítulo "${capNombre}" guardado.`, 'success');
        }
    } catch (e) {
        log('Error al guardar capítulo: ' + e.message, 'error');
        showToast('No se pudo guardar el capítulo.', 'error');
    } finally {
        capituloDialogConfirm.disabled = false;
        capituloDialogConfirm.textContent = oldConfirmText || 'Sí, guardar';
    }
}

// Referencias chat interno
const chatMessagesEl = document.getElementById('chat-messages');
const chatInputEl = document.getElementById('chat-input');
const chatSendBtnEl = document.getElementById('chat-send-btn');
const chatNotificationsEl = document.getElementById('chat-notifications');
const chatReplyPreviewEl = document.getElementById('chat-reply-preview');
const chatReplyPreviewTextEl = document.getElementById('chat-reply-preview-text');
const chatReplyPreviewCancelEl = document.getElementById('chat-reply-preview-cancel');
const chatNotifyOverlayEl = document.getElementById('chat-notify-overlay');
const chatNotifyBodyEl = document.getElementById('chat-notify-body');
const chatNotifyViewBtn = document.getElementById('chat-notify-view-btn');
const chatNotifyReplyBtn = document.getElementById('chat-notify-reply-btn');
const chatNotifyCancelBtn = document.getElementById('chat-notify-cancel-btn');
const mediatorPanelEl = document.getElementById('mediator-panel');
const btnMediatorToggleAll = document.getElementById('btn-mediator-toggle-all');

const MEDIATOR_TOGGLE_ICONS_HTML = `<span class="btn-mediator-toggle__icons" aria-hidden="true">
<svg class="btn-mediator-toggle__people" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
<svg class="btn-mediator-toggle__mic" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>
</span>`;

function buildMediatorToggleButton({ locutorId = null, programId = null, isMuted = false } = {}) {
    const state = isMuted ? 'off' : 'on';
    const title = isMuted ? 'Habilitar micrófono' : 'Silenciar micrófono';
    const attrs = locutorId
        ? ` type="button" class="btn-mediator-toggle btn-mediator-toggle--${state}" data-mute-locutor="${locutorId}" data-mute-program="${programId || ''}" title="${title}" aria-label="${title}" aria-pressed="${!isMuted}"`
        : '';
    if (locutorId) {
        return `<button${attrs}>${MEDIATOR_TOGGLE_ICONS_HTML}</button>`;
    }
    return '';
}

function updateMediatorToggleVisual(btn, isMuted, isGlobal = false) {
    if (!btn) return;
    btn.classList.toggle('btn-mediator-toggle--on', !isMuted);
    btn.classList.toggle('btn-mediator-toggle--off', isMuted);
    btn.setAttribute('aria-pressed', String(!isMuted));
    const title = isGlobal
        ? (isMuted ? 'Habilitar micrófonos de locutores' : 'Silenciar micrófonos de locutores')
        : (isMuted ? 'Habilitar micrófono' : 'Silenciar micrófono');
    btn.title = title;
    btn.setAttribute('aria-label', title);
}

const salaGridLive = document.getElementById('sala-grid-live');
const salaGridNext = document.getElementById('sala-grid-next');
const salaSectionLive = document.getElementById('sala-section-live');
const salaSectionNext = document.getElementById('sala-section-next');
const salaLiveProgramName = document.getElementById('sala-live-program-name');
const salaNextProgramName = document.getElementById('sala-next-program-name');
const scheduleOnAirLabel = document.getElementById('schedule-on-air-label');
const scheduleNextLabel = document.getElementById('schedule-next-label');
const scheduleNextRow = document.getElementById('schedule-next-row');
const salaCount = document.getElementById('sala-count');
const btnAddLocutor = document.getElementById('btn-add-locutor');
const salaSectionsEl = document.getElementById('sala-sections');

const deviceSelect = document.getElementById('device-select');
const broadcastBtn = document.getElementById('broadcast-btn');
// El selector de audífonos vive dentro de la tarjeta dinámica del locutor conectado.
// Usamos un getter para obtener siempre el elemento actualizado del DOM.
function getHeadphoneOutputSelect() {
    return document.getElementById('headphone-output-select-me');
}
monitorAudioEl = document.getElementById('monitor-audio-output');

// Delegación de evento para el selector dinámico de audífonos (dentro de la tarjeta)
document.addEventListener('change', (e) => {
    if (e.target?.id === 'headphone-output-select-me') {
        void applyHeadphoneSink(e.target.value || '');
    }
});

deviceSelect?.addEventListener('change', () => {
    selectedMusicDeviceId = deviceSelect.value || null;
});

/** Delegación: guardar micrófono elegido por locutor (incl. invitados presenciales). */
salaSectionsEl?.addEventListener('change', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLSelectElement)) return;
    if (!t.classList.contains('locutor-device-sel')) return;
    const lid = t.getAttribute('data-locutor');
    if (lid && t.value) preferredMicDeviceId.set(lid, t.value);
});

capituloRoleSelects.forEach((sel) => {
    sel.addEventListener('change', () => schedulePersistCapituloRoles());
});

const messagesHistory = document.getElementById('messages-history');
const activeMsgBanner = document.getElementById('active-msg-banner');
const activeMsgLabel = document.getElementById('active-msg-label');
const activeMsgTimer = document.getElementById('active-msg-timer');
const btnClearMessage = document.getElementById('btn-clear-message');
const msgComposeArea = document.getElementById('msg-compose-area');
const currentSongText = document.getElementById('current-song-text');
const messageDuration = document.getElementById('message-duration');
const publishMessageBtn = document.getElementById('publish-message-btn');
const publishPermanentBtn = document.getElementById('publish-permanent-btn');

const listenerCount = document.getElementById('listener-count');
const micCount = document.getElementById('mic-count');
const dbLevel = document.getElementById('db-level');
const canvas = document.getElementById('visualizer-canvas');
const canvasCtx = canvas.getContext('2d');
const terminalLog = document.getElementById('terminal-log');

// Modales
const modalAddLocutor = document.getElementById('modal-add-locutor');
const modalPresencial = document.getElementById('modal-presencial');
const modalTelematico = document.getElementById('modal-telematico');
const modalGuestView = document.getElementById('modal-guest-view');
const guestDeviceSelect = document.getElementById('guest-device-select');
const guestJoinBtn = document.getElementById('guest-join-btn');

// ============================================================
// UTILIDADES
// ============================================================
function log(msg, type = 'info') {
    const time = new Date().toTimeString().split(' ')[0];
    let entry = `<div class="log-entry"><span class="log-time">[${time}]</span> `;
    if (type === 'error') entry += `<span class="log-accent">❌</span> ${msg}`;
    else if (type === 'success') entry += `<span class="log-success">✅</span> ${msg}`;
    else entry += msg;
    entry += '</div>';
    terminalLog.innerHTML += entry;
    terminalLog.scrollTop = terminalLog.scrollHeight;
}

function showToast(msg, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;

    let icon = 'ℹ️';
    if (type === 'error') icon = '❌';
    else if (type === 'success') icon = '✅';

    toast.innerHTML = `<span>${icon}</span> <span>${msg}</span>`;
    container.appendChild(toast);

    setTimeout(() => {
        toast.classList.add('fade-out');
        toast.addEventListener('animationend', () => {
            toast.remove();
        });
    }, 4000);
}

function openModal(el) { el.classList.add('open'); }
function closeModal(el) { el.classList.remove('open'); }

function generateId() {
    return Math.random().toString(36).substring(2, 10) + Date.now().toString(36);
}

// ============================================================
// AUDIO — WEB AUDIO API
// ============================================================
function ensureAudioCtx() {
    if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        masterGain = audioCtx.createGain();
        mixDestination = audioCtx.createMediaStreamDestination();
        masterGain.connect(analyser);
        masterGain.connect(mixDestination);
        log("AudioContext iniciado. Mixer activo.", "success");
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
    startLocutorVuMonitor();
}

function addStreamToMix(locutorId, stream) {
    ensureAudioCtx();
    if (sourceNodes.has(locutorId)) removeStreamFromMix(locutorId);
    try {
        const src = audioCtx.createMediaStreamSource(stream);
        const gain = audioCtx.createGain();
        src.connect(gain);
        gain.connect(masterGain);
        sourceNodes.set(locutorId, src);
        gainNodes.set(locutorId, gain);
        applyLocutorMixGain(locutorId);
        attachMicLevelAnalyser(locutorId, src);
        startLocutorVuMonitor();
        routeStreamToMonitors(locutorId, src);
        if (studioAudioClient?.connected && locutorId === myLocutorId) {
            const trackType = String(locutorId).startsWith('music_') ? 'music' : 'mic';
            void studioAudioClient.publishTrack(stream, trackType);
        }
        if (isHost && mediaRecorder) {
            const isMusic = String(locutorId).startsWith('music_');
            const tape = getStemTape(locutorId);
            const isNewSource = !tape.segments.length && !stemRecorders.has(locutorId);
            startStemRecorder(locutorId, gain);
            if (isNewSource) {
                pushRecordingMark(isMusic ? 'music_on' : 'mic_on', locutorId);
            }
        }
        log(`🎵 Stream de "${getLocutorName(locutorId)}" añadido al mix.`, "success");
        drawVisualizer();
    } catch (e) {
        log("Error al añadir stream al mix: " + e.message, "error");
    }
}

function removeStreamFromMix(locutorId) {
    detachMicLevelAnalyser(locutorId);
    if (isHost && mediaRecorder && stemRecorders.has(locutorId)) {
        const isMusic = String(locutorId).startsWith('music_');
        pushRecordingMark(isMusic ? 'music_off' : 'mic_off', locutorId);
        void finalizeStemSegment(locutorId);
    }
    if (studioAudioClient?.connected && locutorId === myLocutorId) {
        const trackType = String(locutorId).startsWith('music_') ? 'music' : 'mic';
        void studioAudioClient.unpublishTrack(trackType);
    }
    removeMonitorRoutesForSource(locutorId);
    if (sourceNodes.has(locutorId)) {
        try {
            gainNodes.get(locutorId)?.disconnect();
            sourceNodes.get(locutorId)?.disconnect();
        } catch (_) { }
        sourceNodes.delete(locutorId);
        gainNodes.delete(locutorId);
    }
}

// ============================================================
// MONITOR DE AUDÍFONOS (mix-minus: sin la propia voz)
// ============================================================
function ensureMonitorPlayback() {
    ensureAudioCtx();
    if (!monitorGain) {
        monitorGain = audioCtx.createGain();
        monitorGain.gain.value = 1;
        const monitorDest = audioCtx.createMediaStreamDestination();
        monitorGain.connect(monitorDest);
        if (monitorAudioEl) {
            monitorAudioEl.srcObject = monitorDest.stream;
            // CRÍTICO: empieza siempre MUTED para no salir por los parlantes del sistema.
            // Solo se desmutea DESPUÉS de que setSinkId dirija el audio al dispositivo correcto.
            monitorAudioEl.muted = true;
            monitorAudioEl.volume = 1;
            // Intentar play() para mantener el elemento activo en el contexto
            monitorAudioEl.play().catch(() => { });
        }
    }
}

function isRetornoOutputReady() {
    return monitorSinkReady && selectedHeadphoneDeviceId && selectedHeadphoneDeviceId !== 'none';
}

async function applyHeadphoneSink(deviceId, { quiet = false } = {}) {
    ensureMonitorPlayback();
    if (!monitorAudioEl) return;

    const finishSinkChange = () => {
        updateMonitorTapGains();
    };

    if (deviceId === 'none') {
        monitorAudioEl.muted = true;
        monitorSinkReady = false;
        selectedHeadphoneDeviceId = 'none';
        finishSinkChange();
        if (!quiet) log('Retorno silenciado.', 'success');
        return;
    }

    if (typeof monitorAudioEl.setSinkId !== 'function') {
        monitorAudioEl.muted = true;
        monitorSinkReady = false;
        selectedHeadphoneDeviceId = 'none';
        finishSinkChange();
        if (!quiet) {
            log('Tu navegador no permite elegir salida de retorno. Usa Chrome o Edge; la música no sonará en parlantes.', 'error');
        }
        return;
    }

    try {
        monitorAudioEl.muted = true;
        if (monitorAudioEl.paused) {
            await monitorAudioEl.play().catch(() => { });
        }
        await monitorAudioEl.setSinkId(deviceId);
        monitorAudioEl.muted = false;
        monitorSinkReady = true;
        selectedHeadphoneDeviceId = deviceId;
        finishSinkChange();
        if (!quiet) log('Retorno configurado. La escucha local solo sale por ese dispositivo.', 'success');
    } catch (e) {
        monitorAudioEl.muted = true;
        monitorSinkReady = false;
        selectedHeadphoneDeviceId = 'none';
        finishSinkChange();
        if (!quiet) log('No se pudo configurar el retorno: ' + e.message, 'error');
    }
}

function computeMonitorGainForSource(sourceId) {
    if (String(sourceId).startsWith('music_')) {
        return isRetornoOutputReady() ? 1 : 0;
    }
    if (isLocutorMixBlocked(sourceId)) return 0;
    return getUserMicGain(sourceId);
}

function removeMonitorLocalTap(sourceId) {
    const tap = monitorLocalTaps.get(sourceId);
    if (tap) {
        try { tap.disconnect(); } catch (_) { }
        monitorLocalTaps.delete(sourceId);
    }
}

function ensureHostMonitorEntry(targetLocutorId) {
    ensureAudioCtx();
    if (!monitorMixByTarget.has(targetLocutorId)) {
        const dest = audioCtx.createMediaStreamDestination();
        monitorMixByTarget.set(targetLocutorId, { dest, taps: new Map() });
    }
    return monitorMixByTarget.get(targetLocutorId);
}

function attachSourceToHostMonitorMix(sourceId, src, targetLocutorId) {
    if (sourceId === targetLocutorId) return;
    const entry = ensureHostMonitorEntry(targetLocutorId);
    const prev = entry.taps.get(sourceId);
    if (prev) {
        try { prev.disconnect(); } catch (_) { }
    }
    const tapGain = audioCtx.createGain();
    tapGain.gain.value = computeMonitorGainForSource(sourceId);
    src.connect(tapGain);
    tapGain.connect(entry.dest);
    entry.taps.set(sourceId, tapGain);
}

function removeMonitorRoutesForSource(sourceId) {
    removeMonitorLocalTap(sourceId);
    if (isHost) {
        monitorMixByTarget.forEach((entry) => {
            const tap = entry.taps.get(sourceId);
            if (tap) {
                try { tap.disconnect(); } catch (_) { }
                entry.taps.delete(sourceId);
            }
        });
        refreshAllMonitorCalls();
    }
}

function routeStreamToMonitors(sourceId, src) {
    ensureMonitorPlayback();

    // Retorno local = sala de preescucha (otros locutores + música DJ solo si hay dispositivo de retorno).
    // Nunca se enruta a parlantes del sistema: solo al <audio> con setSinkId.
    if (sourceId !== myLocutorId) {
        removeMonitorLocalTap(sourceId);
        const localTap = audioCtx.createGain();
        localTap.gain.value = computeMonitorGainForSource(sourceId);
        src.connect(localTap);
        localTap.connect(monitorGain);
        monitorLocalTaps.set(sourceId, localTap);
    }

    if (isHost) {
        currentLocutores.forEach((loc) => {
            if (!loc.peer_id) return;
            attachSourceToHostMonitorMix(sourceId, src, loc.id);
        });
        refreshAllMonitorCalls();
    }
}

function rebuildMonitorMixForTarget(targetId) {
    if (!isHost) return;
    ensureAudioCtx();
    const entry = ensureHostMonitorEntry(targetId);
    entry.taps.forEach((tap) => {
        try { tap.disconnect(); } catch (_) { }
    });
    entry.taps.clear();
    sourceNodes.forEach((src, sid) => {
        attachSourceToHostMonitorMix(sid, src, targetId);
    });
}

function updateMonitorTapGains() {
    monitorLocalTaps.forEach((g, sid) => {
        g.gain.value = computeMonitorGainForSource(sid);
    });
    monitorMixByTarget.forEach((entry) => {
        entry.taps.forEach((g, sid) => {
            g.gain.value = computeMonitorGainForSource(sid);
        });
    });
}

function clearInboundMonitor() {
    if (inboundMonitorSource) {
        try { inboundMonitorSource.disconnect(); } catch (_) { }
        inboundMonitorSource = null;
    }
}

function setInboundMonitorStream(stream) {
    ensureMonitorPlayback();
    clearInboundMonitor();
    if (!stream) return;
    inboundMonitorSource = audioCtx.createMediaStreamSource(stream);
    inboundMonitorSource.connect(monitorGain);
}

function refreshMonitorCallForLocutor(targetId) {
    if (!isHost || !myPeer || targetId === myLocutorId) return;
    const loc = currentLocutores.find((l) => l.id === targetId);
    if (!loc?.peer_id) return;

    ensureHostMonitorEntry(targetId);
    const entry = monitorMixByTarget.get(targetId);
    if (!entry?.dest?.stream) return;

    const prev = monitorOutboundCalls.get(targetId);
    if (prev) {
        try { prev.close(); } catch (_) { }
        monitorOutboundCalls.delete(targetId);
    }

    const call = myPeer.call(loc.peer_id, entry.dest.stream, {
        metadata: { type: 'monitor', fromLocutorId: myLocutorId }
    });
    if (!call) return;
    monitorOutboundCalls.set(targetId, call);
    call.on('close', () => {
        if (monitorOutboundCalls.get(targetId) === call) {
            monitorOutboundCalls.delete(targetId);
        }
    });
    call.on('error', (e) => log(`Monitor → ${loc.nombre}: ${e.message}`, 'error'));
}

function refreshAllMonitorCalls() {
    if (!isHost) return;
    currentLocutores.forEach((loc) => {
        if (loc.id !== myLocutorId && loc.peer_id) {
            refreshMonitorCallForLocutor(loc.id);
        }
    });
}

function closeAllMonitorOutboundCalls() {
    monitorOutboundCalls.forEach((call) => {
        try { call.close(); } catch (_) { }
    });
    monitorOutboundCalls.clear();
}

function getUserMicGain(locutorId) {
    const v = userMicGains.get(locutorId);
    return typeof v === 'number' && !Number.isNaN(v) ? v : 1;
}

function syncCurrentRoomMutesFromActive() {
    currentRoomMutes = activeProgramId ? (roomMutesByProgram.get(activeProgramId) || []) : [];
}

function getLocutorProgramId(loc, salaGroup = 'live') {
    return loc._programId || (salaGroup === 'live' ? salaOnAirProgramId : salaNextProgramId) || activeProgramId;
}

function isLocutorMutedByMediator(locutorId, programId) {
    if (!programId) {
        for (const mutes of roomMutesByProgram.values()) {
            if (mutes.includes(locutorId)) return true;
        }
        return false;
    }
    return (roomMutesByProgram.get(programId) || []).includes(locutorId);
}

function hasAnyRoomMutes() {
    for (const mutes of roomMutesByProgram.values()) {
        if (mutes?.length > 0) return true;
    }
    return false;
}

function getLocutoresForProgram(programId) {
    if (!programId) return [];
    if (programId === salaOnAirProgramId) return salaLocutoresLive;
    if (programId === salaNextProgramId) return salaLocutoresNext;
    if (programId === activeProgramId) return currentLocutores;
    return [];
}

function subscribeRoomMutesForPrograms() {
    // activeProgramId lo cubre subscribeToSala; aquí solo programas extra de la grilla
    const ids = new Set([salaOnAirProgramId, salaNextProgramId].filter(Boolean));
    for (const [pid, unsub] of roomMutesUnsubs) {
        if (!ids.has(pid)) {
            unsub();
            roomMutesUnsubs.delete(pid);
            roomMutesByProgram.delete(pid);
        }
    }
    for (const programId of ids) {
        if (roomMutesUnsubs.has(programId)) continue;
        const unsub = onSnapshot(doc(db, 'program_active_streams', programId), (snap) => {
            roomMutesByProgram.set(programId, snap.exists() ? (snap.data().room_mutes || []) : []);
            syncCurrentRoomMutesFromActive();
            applyRoomMutes();
        });
        roomMutesUnsubs.set(programId, unsub);
    }
}

function unsubscribeAllRoomMutes() {
    roomMutesUnsubs.forEach((unsub) => unsub());
    roomMutesUnsubs.clear();
    roomMutesByProgram.clear();
    currentRoomMutes = [];
}

/** true si el locutor debe quedar en silencio en la mezcla (mediador o show giratorio). */
function isLocutorMixBlocked(locutorId) {
    if (isLocutorMutedByMediator(locutorId)) return true;
    if (!isHost) return false;
    const loc = currentLocutores.find((l) => l.id === locutorId);
    if (!loc) return false;
    const locEmail = (loc.email || '').toLowerCase();
    const onAirProg = allProgramsList.find((p) => p.id === salaOnAirProgramId);
    if (!onAirProg) return false;
    return !isEmailAuthorizedForProgram(onAirProg, locEmail) && !loc.is_host;
}

function computeLocutorMixGain(locutorId) {
    if (isLocutorMixBlocked(locutorId)) return 0;
    return getUserMicGain(locutorId);
}

function applyLocutorMixGain(locutorId, { rampSec = 0 } = {}) {
    const gainNode = gainNodes.get(locutorId);
    if (!gainNode || !audioCtx) return;
    const target = computeLocutorMixGain(locutorId);
    try {
        if (rampSec > 0) {
            gainNode.gain.cancelScheduledValues(audioCtx.currentTime);
            gainNode.gain.setValueAtTime(gainNode.gain.value, audioCtx.currentTime);
            gainNode.gain.linearRampToValueAtTime(target, audioCtx.currentTime + rampSec);
        } else {
            gainNode.gain.cancelScheduledValues(audioCtx.currentTime);
            gainNode.gain.value = target;
        }
    } catch (_) {
        gainNode.gain.value = target;
    }
}

function muteLocutorInMix(locutorId) {
    applyLocutorMixGain(locutorId);
}

function getLocutorName(locutorId) {
    const loc = currentLocutores.find(l => l.id === locutorId);
    return loc ? loc.nombre : locutorId;
}

function updateMicCountUI() {
    const active = [...micStates.values()].filter(Boolean).length;
    micCount.innerText = active;
}

// ============================================================
// VISUALIZADOR
// ============================================================
function drawVisualizer() {
    if (animFrameId) cancelAnimationFrame(animFrameId);
    if (!analyser) return;

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    function draw() {
        animFrameId = requestAnimationFrame(draw);
        analyser.getByteFrequencyData(dataArray);

        // Sincronizar resolución del canvas con su tamaño CSS real (sidebar dinámico)
        const rect = canvas.getBoundingClientRect();
        const w = Math.round(rect.width) || 48;
        const h = Math.round(rect.height) || 160;
        if (canvas.width !== w) canvas.width = w;
        if (canvas.height !== h) canvas.height = h;

        canvasCtx.fillStyle = '#080710';
        canvasCtx.fillRect(0, 0, w, h);

        // Grid sutil
        canvasCtx.strokeStyle = 'rgba(255,255,255,0.03)';
        canvasCtx.lineWidth = 1;
        for (let j = 0; j < h; j += 16) {
            canvasCtx.beginPath(); canvasCtx.moveTo(0, j); canvasCtx.lineTo(w, j); canvasCtx.stroke();
        }

        // Barras verticales (de abajo hacia arriba, ajustadas al ancho del sidebar)
        const usedBins = Math.min(bufferLength, 48);  // Limitar bins al ancho visible
        const barW = w / usedBins;
        let sum = 0;

        for (let i = 0; i < usedBins; i++) {
            const val = dataArray[Math.floor(i * bufferLength / usedBins)];
            sum += val;
            const bh = (val / 255) * h;
            const g = canvasCtx.createLinearGradient(0, h, 0, h - bh);
            g.addColorStop(0, 'rgba(0,243,255,0.4)');
            g.addColorStop(0.5, '#ff0055');
            g.addColorStop(1, '#00f3ff');
            canvasCtx.fillStyle = g;
            canvasCtx.fillRect(i * barW, h - bh, Math.max(barW - 1, 1), bh);
        }

        // Actualizar dB en Mix Master
        const avg = sum / usedBins;
        const dbVal = avg > 0 ? Math.round(20 * Math.log10(avg / 255)) : -120;
        if (dbLevel) {
            dbLevel.textContent = dbVal === -120 ? '-INF' : `${dbVal} dB`;
            dbLevel.style.color = dbVal > -12 ? '#ff0055' : dbVal > -40 ? '#39ff14' : '#8e8d9a';
        }
    }
    draw();
}

// ============================================================
// DISPOSITIVOS DE AUDIO
// ============================================================
/**
 * Rellena un <select> con entradas de audio y restaura preferredDeviceId si sigue existiendo.
 * @param {HTMLSelectElement} selectEl
 * @param {{ preferredDeviceId?: string|null, placeholder?: string|null, quiet?: boolean }} [opts]
 * @returns {Promise<MediaDeviceInfo[]>}
 */
async function fillAudioInputSelect(selectEl, opts = {}) {
    if (!selectEl) return [];
    const { preferredDeviceId = null, placeholder = null, quiet = false } = opts;
    try {
        await primeAudioInputEnumeration();
        const devices = await navigator.mediaDevices.enumerateDevices();
        const inputs = devices.filter((d) => d.kind === 'audioinput');
        const previous = preferredDeviceId || selectEl.value || '';

        selectEl.innerHTML = '';
        if (inputs.length === 0) {
            if (placeholder != null) {
                const opt = document.createElement('option');
                opt.value = '';
                opt.textContent = placeholder;
                selectEl.appendChild(opt);
            }
            if (!quiet) log('No se encontraron entradas de audio.', 'error');
            return [];
        }

        inputs.forEach((d) => {
            const opt = document.createElement('option');
            opt.value = d.deviceId;
            let text = d.label || `Entrada (${String(d.deviceId).slice(0, 8)}…)`;
            if (d.label && (d.label.includes('Audio AG') || d.label.includes('Radio Mixer'))) {
                text = `🎙️ ${d.label} (Recomendado)`;
            }
            opt.textContent = text;
            selectEl.appendChild(opt);
        });

        const chosen = inputs.some((d) => d.deviceId === previous) ? previous : inputs[0].deviceId;
        selectEl.value = chosen;

        if (!quiet) log(`${inputs.length} dispositivos de audio encontrados.`);
        return inputs;
    } catch (e) {
        log('Error al listar dispositivos: ' + e.message, 'error');
        return [];
    }
}

let audioDeviceRefreshTimer = null;
function scheduleRefreshAudioSelectors() {
    clearTimeout(audioDeviceRefreshTimer);
    audioDeviceRefreshTimer = setTimeout(() => { void refreshAllAudioInputSelectors(); }, 300);
}

function pickDefaultRetornoDevice(outputs) {
    if (!outputs.length) return 'none';
    const hint = /headphone|auricular|airpod|earpod|headset|retorno|monitor|usb/i;
    const preferred = outputs.find((d) => hint.test(d.label || ''));
    return preferred?.deviceId || outputs[0].deviceId;
}

/**
 * Rellena un <select> con salidas de audio para retorno (audífonos / interfaz).
 */
async function fillAudioOutputSelect(selectEl, opts = {}) {
    if (!selectEl) return [];
    const { preferredDeviceId = null, quiet = false } = opts;
    try {
        if (!headphoneOutputEnumPrimed) {
            await primeAudioInputEnumeration();
            headphoneOutputEnumPrimed = true;
        }
        const devices = await navigator.mediaDevices.enumerateDevices();
        const outputs = devices.filter((d) => d.kind === 'audiooutput');
        const previous = preferredDeviceId || selectEl.value || '';

        selectEl.innerHTML = '';
        
        // Opción explícita para mutear
        const noneOpt = document.createElement('option');
        noneOpt.value = 'none';
        noneOpt.textContent = 'Ninguno (Silenciado)';
        selectEl.appendChild(noneOpt);

        if (outputs.length === 0) {
            selectEl.value = 'none';
            await applyHeadphoneSink('none', { quiet: true });
            if (!quiet) log('Sin salidas de retorno detectadas. Conecta audífonos y recarga.', 'info');
            return outputs;
        }

        outputs.forEach((d) => {
            const opt = document.createElement('option');
            opt.value = d.deviceId;
            opt.textContent = d.label || `Salida (${String(d.deviceId).slice(0, 8)}…)`;
            selectEl.appendChild(opt);
        });

        // Predeterminado: primera salida con retorno mix-minus (todos menos la propia voz)
        const validIds = outputs.map(o => o.deviceId);
        validIds.push('none');
        const chosen = validIds.includes(previous) ? previous : pickDefaultRetornoDevice(outputs);

        selectEl.value = chosen;
        await applyHeadphoneSink(chosen, { quiet: true });

        if (!quiet) log(`${outputs.length} salida(s) de retorno. Mix-minus: sala sin tu voz.`, 'success');
        return outputs;
    } catch (e) {
        if (!quiet) log('Error al listar salidas de audio: ' + e.message, 'error');
        return [];
    }
}

async function refreshHeadphoneOutputSelector() {
    const sel = getHeadphoneOutputSelect();
    if (!sel) return;
    await fillAudioOutputSelect(sel, {
        preferredDeviceId: selectedHeadphoneDeviceId,
        quiet: true
    });
    selectedHeadphoneDeviceId = sel.value || '';
}

async function refreshAllAudioInputSelectors() {
    await refreshHeadphoneOutputSelector();

    document.querySelectorAll('select.locutor-device-sel').forEach((sel) => {
        const lid = sel.getAttribute('data-locutor');
        if (lid && sel.value) preferredMicDeviceId.set(lid, sel.value);
    });

    if (deviceSelect?.value) selectedMusicDeviceId = deviceSelect.value;

    const myEmail = myUser?.email?.toLowerCase();
    if ((currentRoles.musica === myLocutorId || (myEmail && currentRoles.musica === myEmail)) && deviceSelect) {
        const inputs = await fillAudioInputSelect(deviceSelect, {
            preferredDeviceId: selectedMusicDeviceId,
            quiet: true
        });
        selectedMusicDeviceId = deviceSelect.value || null;
        if (broadcastBtn) {
            broadcastBtn.disabled = inputs.length === 0 || !deviceSelect.value;
        }
    }

    if (salaSectionsEl?.querySelector('.locutor-device-sel')) {
        await fillLocutorMicSelectsInSala();
    }

    if (modalGuestView?.classList.contains('open') && guestDeviceSelect) {
        const prev = guestDeviceSelect.value;
        await fillAudioInputSelect(guestDeviceSelect, {
            preferredDeviceId: prev,
            placeholder: '-- Escaneando dispositivos --',
            quiet: true
        });
        if (guestJoinBtn) guestJoinBtn.disabled = !guestDeviceSelect.value;
    }
}

async function fillLocutorMicSelectsInSala() {
    if (!salaSectionsEl) return;
    const selects = salaSectionsEl.querySelectorAll('select.locutor-device-sel');
    for (const sel of selects) {
        const lid = sel.getAttribute('data-locutor');
        const preferred = lid ? preferredMicDeviceId.get(lid) : null;
        await fillAudioInputSelect(sel, { preferredDeviceId: preferred, quiet: true });
        if (lid && sel.value) preferredMicDeviceId.set(lid, sel.value);
    }
}

async function refreshMusicModuleDevices() {
    if (!deviceSelect) return [];
    const inputs = await fillAudioInputSelect(deviceSelect, {
        preferredDeviceId: selectedMusicDeviceId || deviceSelect.value,
        quiet: true
    });
    selectedMusicDeviceId = deviceSelect.value || null;
    if (broadcastBtn) {
        broadcastBtn.disabled = inputs.length === 0 || !deviceSelect.value;
    }
    return inputs;
}

// ============================================================
// ROLES DEL CAPÍTULO (selectores en configuración)
// ============================================================
function normalizeRoleArrays(roles = {}) {
    const mensajes = Array.isArray(roles.mensajes) ? roles.mensajes.filter(Boolean)
        : (roles.mensajes ? [roles.mensajes] : []);
    const mediador = Array.isArray(roles.mediador) ? roles.mediador.filter(Boolean)
        : (roles.mediador ? [roles.mediador] : []);
    return {
        musica: roles.musica || null,
        mensajes: [...new Set(mensajes)],
        mediador: [...new Set(mediador)]
    };
}



function getLocutoresParaRoles() {
    const list = [];
    const addedEmails = new Set();
    const addedIds = new Set();

    // Primero los que ya están en la sala (currentLocutores)
    currentLocutores.forEach((loc) => {
        if (loc.id) {
            list.push({ id: loc.id, nombre: loc.nombre, es_invitado: loc.es_invitado, es_telematico: loc.es_telematico });
            addedIds.add(loc.id);
            if (loc.email) addedEmails.add(loc.email.toLowerCase());
        }
    });

    // Luego los autorizados que AÚN no entran a la sala
    programLocutoresAutorizados.forEach((loc) => {
        const email = (loc.email || loc.correo || '').toLowerCase();
        if (email && !addedEmails.has(email)) {
            // Usamos su email como ID para asignarle el rol antes de que entre
            list.push({ id: email, nombre: loc.name || loc.nombre, es_invitado: false, es_telematico: false });
            addedEmails.add(email);
        }
    });

    return list;
}

function fillCapituloRoleSelectOptions(selectEl, selectedId) {
    if (!selectEl) return;
    const prev = selectedId ?? selectEl.value ?? '';
    selectEl.innerHTML = '<option value="">— Sin asignar —</option>';
    getLocutoresParaRoles().forEach((loc) => {
        const opt = document.createElement('option');
        opt.value = loc.id;
        const suffix = loc.es_invitado
            ? (loc.es_telematico ? ' (inv. telemático)' : ' (invitado)')
            : '';
        opt.textContent = `${loc.nombre || 'Locutor'}${suffix}`;
        selectEl.appendChild(opt);
    });
    if (prev && [...selectEl.options].some((o) => o.value === prev)) {
        selectEl.value = prev;
    } else {
        selectEl.value = '';
    }
}

function syncCapituloRoleSelectorsFromFirestore() {
    if (!capituloRoleSelects.length || esInvitadoSala) return;
    if (capituloRoleSelects.some((s) => s === document.activeElement)) return;

    const roles = normalizeRoleArrays(currentRoles);
    roleSelectorsSyncing = true;

    fillCapituloRoleSelectOptions(roleDjSelect, roles.musica);
    fillCapituloRoleSelectOptions(roleMensajes1Select, roles.mensajes[0] || '');
    fillCapituloRoleSelectOptions(roleMensajes2Select, roles.mensajes[1] || '');
    fillCapituloRoleSelectOptions(roleMediador1Select, roles.mediador[0] || '');
    fillCapituloRoleSelectOptions(roleMediador2Select, roles.mediador[1] || '');

    if (roleDjSelect) roleDjSelect.value = roles.musica && getLocutoresParaRoles().some((l) => l.id === roles.musica) ? roles.musica : '';
    if (roleMensajes1Select) roleMensajes1Select.value = roles.mensajes[0] || '';
    if (roleMensajes2Select) roleMensajes2Select.value = roles.mensajes[1] || '';
    if (roleMediador1Select) roleMediador1Select.value = roles.mediador[0] || '';
    if (roleMediador2Select) roleMediador2Select.value = roles.mediador[1] || '';

    roleSelectorsSyncing = false;
}

function readCapituloRolesFromSelectors() {
    const musica = roleDjSelect?.value || null;
    const mensajes = [roleMensajes1Select?.value, roleMensajes2Select?.value]
        .filter(Boolean)
        .filter((id, i, arr) => arr.indexOf(id) === i);
    const mediador = [roleMediador1Select?.value, roleMediador2Select?.value]
        .filter(Boolean)
        .filter((id, i, arr) => arr.indexOf(id) === i);
    return { musica, mensajes, mediador };
}

function schedulePersistCapituloRoles() {
    if (roleSelectorsSyncing || esInvitadoSala || !activeProgramId) return;
    clearTimeout(rolePersistTimer);
    rolePersistTimer = setTimeout(() => { void persistCapituloRoles(); }, 350);
}

async function persistCapituloRoles() {
    if (!activeProgramId || esInvitadoSala) return;
    const next = readCapituloRolesFromSelectors();
    const prev = normalizeRoleArrays(currentRoles);
    if (next.musica === prev.musica
        && next.mensajes.join(',') === prev.mensajes.join(',')
        && next.mediador.join(',') === prev.mediador.join(',')) {
        return;
    }
    try {
        await updateDoc(doc(db, 'program_active_streams', activeProgramId), {
            roles: next
        });
        log('Roles del capítulo actualizados.', 'success');
    } catch (e) {
        log('Error al guardar roles: ' + e.message, 'error');
        syncCapituloRoleSelectorsFromFirestore();
    }
}

function syncMyInvitadoFlagFromPresence() {
    const me = currentLocutores.find((l) => l.id === myLocutorId);
    if (me?.es_invitado) esInvitadoSala = true;
}

function applyInvitadoModeUI() {
    document.body.classList.toggle('modo-invitado', esInvitadoSala);
    if (capituloSection) capituloSection.style.display = esInvitadoSala ? 'none' : 'block';
    if (broadcasterControlGrid) broadcasterControlGrid.style.display = esInvitadoSala ? 'none' : '';
    if (chatCardEl) chatCardEl.style.display = esInvitadoSala ? 'none' : '';
    if (btnAddLocutor) btnAddLocutor.style.display = esInvitadoSala ? 'none' : 'flex';
    if (adminPanelBtn && esInvitadoSala) adminPanelBtn.style.display = 'none';
}

function applyStaffModeUI() {
    esInvitadoSala = false;
    document.body.classList.remove('modo-invitado');
    if (capituloSection) capituloSection.style.display = 'block';
    if (broadcasterControlGrid) broadcasterControlGrid.style.display = '';
    if (chatCardEl) chatCardEl.style.display = '';
    if (btnAddLocutor) btnAddLocutor.style.display = 'flex';
    // Show "Ir al Aire" button only for the host; hide the onair-badge (redundant for host)
    if (isHost) {
        if (goOnAirBtn) goOnAirBtn.style.display = 'inline-flex';
        onairBadge.style.display = 'none';
    }
}

// ============================================================
// INICIO DE STREAM LOCAL PARA UN LOCUTOR
// ============================================================
async function startMicStream(locutorId, deviceId) {
    if (!deviceId) return null;
    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                deviceId: { exact: deviceId },
                echoCancellation: false,
                noiseSuppression: false,
                // autoGainControl desactivado: evita que el navegador silencie la señal
                // cuando detecta retroalimentación del monitor de audífonos
                autoGainControl: false
            }
        });
        localStreams.set(locutorId, stream);
        addStreamToMix(locutorId, stream);
        micStates.set(locutorId, true);
        updateMicCountUI();
        updateDuckState();          // Auto-duck: detectar mic encendido
        // Actualizar Firestore
        await updateMicStateFirestore(locutorId, true);
        log(`🎙️ Micrófono activado para "${getLocutorName(locutorId)}"`, "success");
        return stream;
    } catch (e) {
        log("No se pudo capturar micrófono: " + e.message, "error");
        return null;
    }
}

async function stopMicStream(locutorId) {
    const stream = localStreams.get(locutorId);
    if (stream) {
        stream.getTracks().forEach(t => t.stop());
        localStreams.delete(locutorId);
    }
    removeStreamFromMix(locutorId);
    micStates.set(locutorId, false);
    updateMicCountUI();
    updateDuckState();              // Auto-duck: detectar mic apagado
    await updateMicStateFirestore(locutorId, false);
    log(`🔇 Micrófono desactivado para "${getLocutorName(locutorId)}"`);
}

async function updateMicStateFirestore(locutorId, active) {
    if (!activeProgramId) return;
    try {
        await updateDoc(doc(db, "program_active_streams", activeProgramId, "broadcasters", locutorId), {
            mic_activo: active
        });
    } catch (_) { }
}

async function setOnAir(active) {
    isOnAir = active;
    if (!activeProgramId) return;
    try {
        await setDoc(doc(db, "program_active_streams", activeProgramId), {
            transmission_active: active
        }, { merge: true });
    } catch (_) { }
    updateGoOnAirBtnUI();
}

function updateGoOnAirBtnUI() {
    if (!goOnAirBtn) return;
    if (isOnAir) {
        goOnAirBtn.classList.remove('btn-go-on-air--off');
        goOnAirBtn.classList.add('btn-go-on-air--on');
        goOnAirBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="12" cy="12" r="6"/></svg> AL AIRE`;
        goOnAirBtn.title = 'Finalizar transmisi\u00f3n en vivo';
    } else {
        goOnAirBtn.classList.remove('btn-go-on-air--on');
        goOnAirBtn.classList.add('btn-go-on-air--off');
        goOnAirBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14"/></svg> Ir al Aire`;
        goOnAirBtn.title = 'Activar la transmisi\u00f3n en vivo para los oyentes';
    }
}

// ============================================================
// GRABACIÓN MULTIPISTA (cinta continua: segmentos sincronizados al programa)
// ============================================================
function getStemTape(sourceId) {
    if (!stemTapes.has(sourceId)) {
        stemTapes.set(sourceId, { segments: [], activeChunks: [], currentSegmentStartMs: 0 });
    }
    return stemTapes.get(sourceId);
}

function pushRecordingMark(tipo, sourceId, label) {
    if (!recStartTime || !isHost) return;
    recordingEventMarks.push({
        ms: Date.now(),
        tipo,
        label: label || getLocutorName(
            String(sourceId).replace(/^music_/, '')
        ) || sourceId,
        sourceId
    });
}

function startStemRecorder(sourceId, gainNode) {
    if (!isHost || !audioCtx || stemRecorders.has(sourceId)) return;
    try {
        const tape = getStemTape(sourceId);
        tape.currentSegmentStartMs = Math.max(0, Date.now() - recStartTime);
        tape.activeChunks = [];

        const dest = audioCtx.createMediaStreamDestination();
        gainNode.connect(dest);
        const rec = new MediaRecorder(dest.stream, { mimeType: 'audio/webm;codecs=opus' });
        rec.ondataavailable = (e) => {
            if (e.data?.size) tape.activeChunks.push(e.data);
        };
        rec.start(1000);
        stemRecorders.set(sourceId, { recorder: rec, dest });
    } catch (e) {
        console.warn('Stem recorder:', sourceId, e);
    }
}

function finalizeStemSegment(sourceId) {
    const entry = stemRecorders.get(sourceId);
    if (!entry) return Promise.resolve();

    return new Promise((resolve) => {
        const done = () => {
            try {
                entry.dest?.disconnect?.();
            } catch (_) { }
            stemRecorders.delete(sourceId);

            const tape = getStemTape(sourceId);
            if (tape.activeChunks.length) {
                const startMs = tape.currentSegmentStartMs ?? 0;
                const endMs = Math.max(startMs, Date.now() - recStartTime);
                tape.segments.push({
                    chunks: tape.activeChunks.slice(),
                    startMs,
                    durationMs: Math.max(0, endMs - startMs)
                });
                tape.activeChunks = [];
            }
            resolve();
        };

        try {
            if (entry.recorder.state === 'recording') {
                entry.recorder.onstop = done;
                entry.recorder.stop();
            } else {
                done();
            }
        } catch (_) {
            done();
        }
    });
}

async function uploadStemTracks() {
    const tracks = {};

    for (const sourceId of [...stemRecorders.keys()]) {
        await finalizeStemSegment(sourceId);
    }

    for (const [sourceId, tape] of stemTapes) {
        const isMusic = String(sourceId).startsWith('music_');
        const kind = isMusic ? 'music' : 'mic';
        const rawLocutorId = isMusic ? String(sourceId).replace(/^music_/, '') : String(sourceId);
        const nombre = getLocutorName(rawLocutorId) || rawLocutorId;
        const uploadedSegments = [];

        for (let i = 0; i < tape.segments.length; i++) {
            const seg = tape.segments[i];
            if (!seg.chunks?.length) continue;

            let blob = new Blob(seg.chunks, { type: 'audio/webm' });
            blob = await fixWebmDurationBlob(blob, seg.durationMs || 0);

            const prefix = isMusic ? 'musica' : 'voz';
            const filename = `${prefix}_${seg.startMs}ms_${i}.webm`;
            const folderSlug = slugifyCapituloNombre(
                capituloNombre?.value?.trim() || `capitulo_${capituloNumero}`
            );
            const path = getLocutorStemStoragePath(
                activeProgramId, folderSlug, nombre, filename
            );
            const storageRef = ref(storage, path);
            await uploadBytesResumable(storageRef, blob, { contentType: 'audio/webm' });
            uploadedSegments.push({
                url: await getDownloadURL(storageRef),
                start_ms: seg.startMs,
                duration_ms: seg.durationMs || 0
            });
        }

        if (!uploadedSegments.length) continue;

        tracks[sourceId] = {
            url: uploadedSegments[0].url,
            kind,
            nombre,
            locutor_id: rawLocutorId,
            segments: uploadedSegments
        };
    }

    stemTapes.clear();
    return tracks;
}

async function uploadCapituloMezcla(blob) {
    const folderSlug = slugifyCapituloNombre(
        capituloNombre?.value?.trim() || `capitulo_${capituloNumero}`
    );
    const path = getMasterMezclaStoragePath(activeProgramId, folderSlug);
    const storageRef = ref(storage, path);
    return new Promise((resolve, reject) =>
        uploadBytesResumable(storageRef, blob, { contentType: 'audio/webm' })
            .on('state_changed', null, reject, async () => resolve(await getDownloadURL(storageRef)))
    );
}

function getCapituloSaveProgramId() {
    return myCapituloEditProgramId || activeProgramId;
}

function stopCapituloPrepSubscription() {
    if (capituloPrepUnsub) {
        capituloPrepUnsub();
        capituloPrepUnsub = null;
    }
    capituloPrepProgramId = null;
}

async function syncCapituloPrepSubscription() {
    const editId = myCapituloEditProgramId;
    if (!editId || editId === activeProgramId) {
        stopCapituloPrepSubscription();
        return;
    }
    if (editId === capituloPrepProgramId) return;

    stopCapituloPrepSubscription();
    capituloPrepProgramId = editId;

    const prepWhileOnOtherProgram = editId !== activeProgramId;
    const numero = prepWhileOnOtherProgram
        ? await getNextCapituloNumber(editId)
        : await resolveCapituloNumeroForProgram(editId, { previousProgramId: activeProgramId });
    const roomSnap = await getDoc(doc(db, 'program_active_streams', editId));
    const roomData = roomSnap.exists() ? roomSnap.data() : null;
    await applyCapituloContext(editId, numero, prepWhileOnOtherProgram ? null : roomData);

    capituloPrepUnsub = onSnapshot(doc(db, 'program_active_streams', editId), (snap) => {
        if (!snap.exists()) return;
        const data = snap.data();
        if (Number(data.capitulo_numero || 0) !== Number(capituloNumero)) return;
        restoreCapituloUIFromFirestore(data);
    });
}

async function removeMyBroadcasterFromProgram(programId) {
    if (!programId || !myLocutorId || isRoomGuestSession) return;
    await deleteDoc(
        doc(db, 'program_active_streams', programId, 'broadcasters', myLocutorId)
    ).catch(() => {});
}

// Subir portada del capítulo a Firebase Storage
async function uploadPortadaImage(file, programId = null) {
    const targetProgramId = programId || getCapituloSaveProgramId();
    if (!file || !targetProgramId) return null;
    const ext = file.name.split('.').pop() || 'jpg';
    const path = `programas/${targetProgramId}/portadas/capitulo_${capituloNumero}.${ext}`;
    const storageRef = ref(storage, path);
    const task = uploadBytesResumable(storageRef, file, { contentType: file.type });
    await new Promise((resolve, reject) => task.on('state_changed', null, reject, resolve));
    return getDownloadURL(storageRef);
}

async function fixWebmDurationBlob(blob, durationMs) {
    try {
        const { default: fixWebmDuration } = await import(
            'https://esm.sh/fix-webm-duration@1.0.6'
        );
        return await fixWebmDuration(blob, durationMs, { logger: false });
    } catch (e) {
        console.warn('fix-webm-duration no disponible, se sube el blob original:', e);
        return blob;
    }
}

function updateRecordingUi(active) {
    if (recBadge) recBadge.style.display = active ? 'flex' : 'none';
    // onair-badge is only shown for co-hosts/guests; host uses btn-go-on-air
    if (!isHost) {
        if (active) {
            onairBadge.classList.add('active');
            onairText.innerText = 'AL AIRE';
        } else {
            onairBadge.classList.remove('active');
            onairText.innerText = 'Fuera de Aire';
        }
    }
}

async function startRoomRecording(isResuming = false) {
    if (!isHost || !mixDestination || mediaRecorder) return;
    ensureAudioCtx();

    const mixedStream = mixDestination.stream;
    if (!mixedStream || mixedStream.getAudioTracks().length === 0) {
        log('No hay audio en el mix para grabar.', 'error');
        return;
    }

    try {
        const opts = { mimeType: 'audio/webm;codecs=opus' };
        mediaRecorder = new MediaRecorder(mixedStream, opts);
    } catch (_) {
        mediaRecorder = new MediaRecorder(mixedStream);
    }

    recordedChunks = [];
    stemTapes.clear();
    recStartTime = Date.now();
    publishedMessages = [];
    recordingEventMarks = [];

    mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) recordedChunks.push(e.data);
    };

    // Timeslice solo en RAM (cada 10s) para emisiones largas; un solo archivo al finalizar
    mediaRecorder.start(10000);

    gainNodes.forEach((gain, sid) => startStemRecorder(sid, gain));

    if (studioAudioClient?.connected && isHost) {
        void studioAudioClient.startServerRecording(capituloNumero);
    }

    clearInterval(recTimerInterval);
    recTimerInterval = setInterval(() => {
        const diff = Date.now() - recStartTime;
        const h = Math.floor(diff / 3600000);
        const m = Math.floor((diff % 3600000) / 60000);
        const s = Math.floor((diff % 60000) / 1000);
        recTimer.innerText = `REC ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }, 1000);

    updateRecordingUi(true);

    if (activeProgramId) {
        const descInput = document.getElementById('capitulo-desc-input');
        const capDesc = descInput ? descInput.value.trim() : '';

        // Intentar dejar portada/descripcion listas para que index las muestre al aire.
        const portadaInput = document.getElementById('capitulo-portada-input');
        if (portadaInput?.files[0] && !portadaUrl) {
            try {
                portadaUrl = await uploadPortadaImage(portadaInput.files[0]);
            } catch (e) {
                log('Error al subir portada al iniciar capítulo: ' + e.message, 'error');
            }
        }

        if (!isResuming) {
            await setDoc(doc(db, 'program_active_streams', activeProgramId), {
                recording_active: true,
                recording_started_at: serverTimestamp(),
                capitulo_numero: capituloNumero,
                capitulo_nombre: capituloNombre.value.trim() || `Capítulo ${capituloNumero}`,
                capitulo_descripcion: capDesc,
                capitulo_imagen_url: portadaUrl || null,
                capitulo_tematicas: getCapituloTematicasPayload(),
                chunks: deleteField()
            }, { merge: true });
        }
    }

    log('🔴 Grabación del capítulo iniciada (archivo único al finalizar).', 'success');
}

async function uploadCapituloAudio(blob) {
    const folderSlug = slugifyCapituloNombre(
        capituloNombre?.value?.trim() || `capitulo_${capituloNumero}`
    );
    const path = getMasterMezclaStoragePath(activeProgramId, folderSlug);
    const storageRef = ref(storage, path);

    const task = uploadBytesResumable(storageRef, blob, { contentType: 'audio/webm' });
    await new Promise((resolve, reject) => {
        task.on(
            'state_changed',
            (snapshot) => {
                if (snapshot.totalBytes > 0) {
                    const pct = Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100);
                    log(`☁️ Subiendo grabación… ${pct}%`);
                }
            },
            reject,
            resolve
        );
    });
    return getDownloadURL(storageRef);
}

async function stopRoomRecording() {
    if (!mediaRecorder || isSavingRecording) return;
    if (mediaRecorder.state === 'inactive') return;

    log('Finalizando grabación del capítulo...');
    isSavingRecording = true;
    if (goOnAirBtn) goOnAirBtn.disabled = true;

    return new Promise((resolve) => {
        mediaRecorder.onstop = async () => {
            clearInterval(recTimerInterval);
            updateRecordingUi(false);

            try {
                const duracionMs = Math.max(0, Date.now() - recStartTime);
                for (const sid of [...stemRecorders.keys()]) {
                    await finalizeStemSegment(sid);
                }

                let serverDiscard = false;
                if (studioAudioClient?.connected && isHost) {
                    try {
                        const srv = await studioAudioClient.stopServerRecording();
                        if (srv.discard) serverDiscard = true;
                    } catch (e) {
                        console.warn('stopServerRecording:', e);
                    }
                }

                if (recordedChunks.length === 0) {
                    log('No se capturó audio para guardar.', 'error');
                } else if (activeProgramId) {
                    let blob = new Blob(recordedChunks, { type: 'audio/webm' });
                    recordedChunks = [];
                    blob = await fixWebmDurationBlob(blob, duracionMs);

                    const hasAudio = await hasSignificantAudio(blob);
                    if (!hasAudio || serverDiscard) {
                        log('Capítulo descartado: sin audio significativo.', 'info');
                        showToast('Emisión sin audio — no se guardó el capítulo.', 'info');
                    } else {
                        const audioUrl = await uploadCapituloAudio(blob);
                        const pistas = await uploadStemTracks();
                        await saveCapituloToFirestore(audioUrl, duracionMs, pistas);
                    }
                    await setDoc(doc(db, 'program_active_streams', activeProgramId), {
                        recording_active: false,
                        chunks: deleteField()
                    }, { merge: true });
                }
                stemTapes.clear();
            } catch (e) {
                log('Error al guardar capítulo: ' + e.message, 'error');
                console.error(e);
            } finally {
                mediaRecorder = null;
                isSavingRecording = false;
                if (goOnAirBtn) goOnAirBtn.disabled = false;
                resolve();
            }
        };

        try {
            if (mediaRecorder.state === 'recording') mediaRecorder.requestData();
            mediaRecorder.stop();
        } catch (e) {
            isSavingRecording = false;
            if (goOnAirBtn) goOnAirBtn.disabled = false;
            resolve();
        }
    });
}

async function saveCapituloToFirestore(audioUrl, duracionMs, pistas = {}) {
    if (!activeProgramId) return;

    const stemCount = Object.values(pistas).filter((p) => {
        if (!p) return false;
        if (typeof p === 'string') return true;
        return p.url || (Array.isArray(p.segments) && p.segments.length);
    }).length;
    if (stemCount === 0) {
        log('⚠️ No hay extractos por locutor. La mezcla final se crea en el editor tras 50%+1.', 'error');
        return;
    }

    const capNombre = capituloNombre.value.trim() || `Capítulo ${capituloNumero}`;
    const descInput = document.getElementById('capitulo-desc-input');
    const capDesc = descInput ? descInput.value.trim() : '';

    const locutoresSnapshot = currentLocutores.map((l) => ({
        id: l.id,
        nombre: l.nombre,
        es_invitado: l.es_invitado || false,
        roles: l.roles || []
    }));

    const audioMarcas = buildAudioMarcas(recStartTime, publishedMessages, recordingEventMarks);

    const progMeta = allProgramsList.find((p) => p.id === activeProgramId);

    const folderSlug = slugifyCapituloNombre(capNombre);
    const enVivo = stationOnAirOccurrence?.id === activeProgramId
        && Date.now() >= (stationOnAirOccurrence?.startMs || 0)
        && Date.now() < (stationOnAirOccurrence?.endMs || 0);

    const capituloData = {
        programa_id: activeProgramId,
        programa_titulo: progMeta?.titulo || activeProgramTitle,
        programa_horario: progMeta?.inicio && progMeta?.fin
            ? `${progMeta.inicio} – ${progMeta.fin}`
            : null,
        numero: capituloNumero,
        nombre: capNombre,
        descripcion: capDesc,
        ruta_carpeta: folderSlug,
        ruta_storage_base: `programas/${activeProgramId}/rutas/${folderSlug}`,
        modo_grabacion: enVivo ? 'vivo' : 'pregrabacion',
        host_uid: myUid,
        inicio: new Date(recStartTime).toISOString(),
        fin: new Date().toISOString(),
        duracion_ms: duracionMs,
        locutores_activos: locutoresSnapshot,
        mensajes_front: publishedMessages,
        audio_url: null,
        audio_borrador_url: audioUrl || null,
        audio_referencia_vivo: enVivo ? (audioUrl || null) : null,
        audio_pistas: pistas,
        grafemas_locutor: buildGrafemasLocutorFromLegacy(
            { audio_pistas: pistas, edicion_timeline: [] },
            locutoresSnapshot
        ),
        audio_marcas: audioMarcas,
        imagen_url: portadaUrl || null,
        tematicas: getCapituloTematicasPayload(),
        estado: 'pendiente_edicion',
        publicado: false,
        grabado_en: serverTimestamp(),
        votos: {},
        edit_chat: [],
        creado_en: serverTimestamp()
    };

    await setDoc(
        doc(db, 'programas', activeProgramId, 'capitulos', `cap_${capituloNumero}`),
        capituloData
    );

    await setDoc(doc(db, 'programas', activeProgramId), {
        capitulo_count: increment(1)
    }, { merge: true });

    log(`✅ Capítulo "${capNombre}" guardado para edición (${Math.round(duracionMs / 60000)} min).`, 'success');
    showToast(`Capítulo guardado. Ábrelo en el Editor para editar y publicar.`, 'success');
}

// Guarda un "draft" del capítulo (nombre/descripcion/imagen) para que
// index.html lo muestre apenas el capítulo entra al aire.
async function saveCapituloDraft() {
    const programId = getCapituloSaveProgramId();
    if (!programId) return;
    // Cualquier locutor autorizado puede guardar el draft del capítulo
    // (se sincroniza a todos via onSnapshot)

    const capNombre = capituloNombre.value.trim() || `Capítulo ${capituloNumero}`;
    if (!capNombre) return;

    const descInput = document.getElementById('capitulo-desc-input');
    const capDesc = descInput ? descInput.value.trim() : '';
    const capTematicas = getCapituloTematicasPayload();

    // Portada: subir solo si hay un archivo y todavía no se subió en esta sesión.
    const portadaInput = document.getElementById('capitulo-portada-input');
    if (portadaInput?.files[0] && !portadaUrl) {
        try {
            log('☁️ Subiendo portada del capítulo (draft)…');
            portadaUrl = await uploadPortadaImage(portadaInput.files[0], programId);
            log('✅ Portada draft subida.', 'success');
        } catch (e) {
            log('Error al subir portada (draft): ' + e.message, 'error');
        }
    }

    // 1) Guardar en subcolección de capítulos (para futuras referencias).
    await setDoc(
        doc(db, 'programas', programId, 'capitulos', `cap_${capituloNumero}`),
        {
            numero: capituloNumero,
            nombre: capNombre,
            descripcion: capDesc,
            tematicas: capTematicas,
            host_uid: myUid,
            imagen_url: portadaUrl || null,
            borrador_guardado: true,
            actualizado_en: serverTimestamp()
        },
        { merge: true }
    );

    // 2) Publicar en program_active_streams para que index lo muestre al aire.
    await setDoc(
        doc(db, 'program_active_streams', programId),
        {
            capitulo_numero: capituloNumero,
            capitulo_nombre: capNombre,
            capitulo_descripcion: capDesc,
            capitulo_imagen_url: portadaUrl || null,
            capitulo_tematicas: capTematicas
        },
        { merge: true }
    );

    capituloTematicasDirty = false;
    return capNombre;
}

async function finalizeBroadcast() {
    if (!isHost) return;
    if (!mediaRecorder || mediaRecorder.state === 'inactive') {
        if (!confirm('No hay grabación activa. ¿Desconectar la sala y volver al Auto-DJ?')) return;
        
        // Limpiar estado y volver
        await setDoc(doc(db, 'program_active_streams', activeProgramId), {
            transmission_active: false,
            recording_active: false
        }, { merge: true });
        
        for (const [locutorId] of localStreams) {
            await stopMicStream(locutorId);
        }
        if (isMusicActive && broadcastBtn) {
            broadcastBtn.click();
        }
        return;
    }
    if (!confirm('¿Finalizar la emisión y guardar el capítulo?')) return;

    for (const [locutorId] of localStreams) {
        await stopMicStream(locutorId);
    }
    if (isMusicActive && broadcastBtn) {
        broadcastBtn.click();
    }

    // Subir portada si hay una seleccionada y aún no se ha subido
    const portadaInput = document.getElementById('capitulo-portada-input');
    if (portadaInput?.files[0] && !portadaUrl) {
        try {
            log('☁️ Subiendo portada del capítulo...');
            portadaUrl = await uploadPortadaImage(portadaInput.files[0]);
            log('✅ Portada subida.', 'success');
        } catch (e) {
            log('Error al subir portada: ' + e.message, 'error');
        }
    }

    await stopRoomRecording();
}

// ============================================================
// SERVIDOR DE AUDIO CENTRAL (mediasoup)
// ============================================================
async function initStudioAudioServer() {
    if (!USE_AUDIO_SERVER || !activeProgramId || !myUid) return;
    if (studioAudioClient?.connected) return;
    try {
        studioAudioClient = new StudioAudioClient({
            programId: activeProgramId,
            peerId: myUid,
            onLog: (msg, type) => log(msg, type)
        });
        await studioAudioClient.connect();
        await studioAudioClient.startMonitorMixMinus(monitorAudioEl);
        log('Consola de audio en la nube conectada (retorno mix-minus).', 'success');
    } catch (e) {
        studioAudioClient = null;
        log(`Servidor de audio no disponible — modo P2P local: ${e.message}`, 'info');
    }
}

// ============================================================
// WEBRTC — PEERJS
// ============================================================
function initPeer() {
    myPeer = new Peer({
        debug: 1,
        config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }
    });

    myPeer.on('open', async (id) => {
        log(`Peer conectado: ${id}`, "success");
        // Guardar peerId en Firestore
        if (activeProgramId && myLocutorId) {
            if (isRoomGuestSession) {
                await updateRoomGuestPresence({ peer_id: id, mic_activo: micStates.get(myLocutorId) || false });
            } else {
                await updateDoc(doc(db, 'program_active_streams', activeProgramId, 'broadcasters', myLocutorId), {
                    peer_id: id
                }).catch(() => {});
            }
        }
        // Si no soy el host y el host tiene peerId, llamarle para enviar mi audio
        if (!isHost) {
            connectAudioToHost();
        } else {
            ensureMonitorPlayback();
            setTimeout(() => refreshAllMonitorCalls(), 800);
        }
    });

    // Recibir audio de otros locutores (el host recibe de todos)
    myPeer.on('call', (call) => {
        const type = call.metadata?.type;
        const fromLocutorId = call.metadata?.locutorId;
        const clientId = call.metadata?.clientId || call.peer; // Fallback al peer ID si no hay clientId

        if (type === 'monitor') {
            call.answer();
            call.on('stream', (monitorStream) => {
                setInboundMonitorStream(monitorStream);
                log('🎧 Escucha de sala conectada (programa y locutores, sin tu voz).', 'success');
            });
            call.on('close', () => {
                clearInboundMonitor();
            });
            return;
        }

        if (type === 'listener') {
            ensureAudioCtx();
            const mixStream = mixDestination?.stream;
            if (!mixStream) {
                log('Oyente: mix no disponible.', 'error');
                try { call.close(); } catch (_) { }
                return;
            }

            call.answer(mixStream);

            if (listenerCalls.has(clientId)) {
                listenerCalls.get(clientId).close();
            }

            listenerCalls.set(clientId, call);
            listenerCount.innerText = listenerCalls.size;
            log(`👂 Oyente conectado (${listenerCalls.size} activos).`, 'success');

            call.on('close', () => {
                if (listenerCalls.get(clientId) === call) {
                    listenerCalls.delete(clientId);
                    listenerCount.innerText = listenerCalls.size;
                }
            });
            return;
        }

        if (type === 'music') {
            log(`🎵 Llamada de música recibida de "${getLocutorName(fromLocutorId)}".`);
            call.answer();
            call.on('stream', (remoteStream) => {
                addStreamToMix(musicMixKey(fromLocutorId), remoteStream);
            });
            call.on('close', () => {
                removeStreamFromMix(musicMixKey(fromLocutorId));
            });
            return;
        }

        // Micrófonos normales (broadcaster)
        log(`📞 Llamada de micrófono recibida de "${getLocutorName(fromLocutorId)}".`);
        call.answer(); // Respondemos sin enviar nada de vuelta
        call.on('stream', (remoteStream) => {
            remoteStreams.set(fromLocutorId, remoteStream);
            addStreamToMix(fromLocutorId, remoteStream);
            micStates.set(fromLocutorId, true);
            updateMicCountUI();
            broadcasterCalls.set(fromLocutorId, call);
        });
        call.on('close', () => {
            removeStreamFromMix(fromLocutorId);
            remoteStreams.delete(fromLocutorId);
            micStates.set(fromLocutorId, false);
            updateMicCountUI();
            log(`Micrófono de "${getLocutorName(fromLocutorId)}" desconectado.`);
        });
    });

    // Oyentes movido arriba

    myPeer.on('disconnected', () => {
        log("Peer desconectado. Reintentando...");
        setTimeout(() => { if (myPeer && !myPeer.destroyed) myPeer.reconnect(); }, 3000);
    });

    myPeer.on('error', (err) => {
        log("Error Peer: " + err.message, "error");
    });
}

async function connectAudioToHost(retries = 10) {
    const host = currentLocutores.find(l => l.is_host);
    if (!host || !myPeer) return;

    if (!host.peer_id) {
        if (retries <= 0) {
            log("No se pudo conectar al host: peer_id no disponible.", "error");
            return;
        }
        log(`Esperando peer_id del host... (${retries} intentos restantes)`);
        setTimeout(() => connectAudioToHost(retries - 1), 1500);
        return;
    }

    const myStream = localStreams.get(myLocutorId);
    if (myStream) {
        const call = myPeer.call(host.peer_id, myStream, {
            metadata: { locutorId: myLocutorId, type: 'broadcaster' }
        });
        log(`📡 Micrófono conectado al host (${host.nombre}).`, "success");
        call.on('error', (e) => log("Error al enviar audio: " + e.message, "error"));
    }
}

async function connectMusicToHost(retries = 10) {
    const host = currentLocutores.find(l => l.is_host);
    if (!host || !myPeer || !localMusicStream) return;

    if (!host.peer_id) {
        if (retries <= 0) {
            log("No se pudo enviar música al host: peer_id no disponible.", "error");
            return;
        }
        log(`Esperando peer_id del host para enviar música... (${retries} intentos restantes)`);
        setTimeout(() => connectMusicToHost(retries - 1), 1500);
        return;
    }

    const call = myPeer.call(host.peer_id, localMusicStream, {
        metadata: { locutorId: myLocutorId, type: 'music' }
    });
    log(`📡 Música conectada al host (${host.nombre}).`, "success");
    call.on('stream', () => { }); // Asegurar que la llamada quede activa
    call.on('error', (e) => log("Error al enviar música: " + e.message, "error"));
}

// ============================================================
// SALA — FIRESTORE
// ============================================================
async function getNextCapituloNumber(programId) {
    const progDoc = await getDoc(doc(db, "programas", programId));
    return (progDoc.exists() ? (progDoc.data().capitulo_count || 0) : 0) + 1;
}

/**
 * Número de capítulo para un programa (documento Firestore distinto = contador propio).
 * Al cambiar de programa en la grilla no reutiliza el capitulo_numero de otro bloque.
 */
async function resolveCapituloNumeroForProgram(programId, { previousProgramId = null } = {}) {
    const fresh = await getNextCapituloNumber(programId);
    const switchingProgram = previousProgramId && previousProgramId !== programId;
    if (switchingProgram) return fresh;

    const roomSnap = await getDoc(doc(db, 'program_active_streams', programId));
    if (!roomSnap.exists()) return fresh;

    const room = roomSnap.data();
    const roomNum = Number(room.capitulo_numero || 0);
    if (room.recording_active && roomNum > 0) return roomNum;
    if (roomNum >= fresh) return roomNum;
    return fresh;
}

async function createOrJoinRoom(programId, user) {
    activeProgramId = programId;
    myUser = user;
    myUid = user.uid;
    activeProgramId = programId;
    myUser = user;
    myUid = user.uid;
    myName = user.displayName || user.email.split('@')[0];

    // Ver si ya hay una sala activa y obtener locutores del programa
    const progDoc = await getDoc(doc(db, "programas", programId));
    if (progDoc.exists()) {
        programLocutoresAutorizados = progDoc.data().locutores_autorizados || [];
        
        // Usar el nombre indicado por el administrador si está configurado
        const locutorConfig = programLocutoresAutorizados.find(l => l.email && l.email.toLowerCase() === user.email.toLowerCase());
        if (locutorConfig && locutorConfig.name) {
            myName = locutorConfig.name;
        }
    }

    const roomSnap = await getDoc(doc(db, "program_active_streams", programId));
    const roomData = roomSnap.exists() ? roomSnap.data() : null;

    if (!roomData || !roomData.host_uid) {
        // Primera conexión a la sala, técnicamente actuamos como nodo central WebRTC
        isHost = true;
        capituloNumero = await getNextCapituloNumber(programId);
        const progLabel = formatProgramScheduleLabel(progDoc.exists() ? { ...progDoc.data(), id: programId } : null);
        log(`Sala creada (${progLabel}). Capítulo #${capituloNumero} de este programa.`, "success");
        await setDoc(doc(db, "program_active_streams", programId), {
            host_uid: myUid,
            capitulo_numero: capituloNumero,
            capitulo_nombre: deleteField(),
            capitulo_descripcion: deleteField(),
            capitulo_imagen_url: deleteField(),
            capitulo_tematicas: deleteField(),
            recording_active: false,
            updated_at: serverTimestamp()
        }, { merge: true });
    } else {
        isHost = (roomData.host_uid === myUid);
        capituloNumero = await resolveCapituloNumeroForProgram(programId);
        log(isHost ? `Reconectado a la sala existente como nodo central.` : `Uniéndote a la sala existente.`, "success");
    }

    applyStaffModeUI();
    await applyCapituloContext(programId, capituloNumero, roomData);
    if (roomData && Number(roomData.capitulo_numero || 0) === Number(capituloNumero)) {
        log('📋 Datos del capítulo restaurados desde Firebase.', 'success');
    } else {
        log('📋 Nuevo capítulo detectado: configuración limpia lista para completar.', 'info');
    }

    if (isHost) {
        ensureAudioCtx();
    }
    ensureMonitorPlayback();

    // Registrar presencia como locutor
    myLocutorId = myUid;
    await setDoc(doc(db, "program_active_streams", programId, "broadcasters", myLocutorId), {
        uid: myUid,
        nombre: myName,
        email: user.email,
        es_invitado: false,
        es_telematico: false,
        is_host: isHost,
        mic_activo: false,
        roles: [],
        peer_id: '',
        joined_at: serverTimestamp()
    });

    subscribeToSala(programId);
    subscribeToChat(programId);
    await initStudioAudioServer();
    initPeer();

    // Escanear dispositivos de audio (el módulo MASTER puede estar oculto hasta asumir rol Música)
    const devices = await fillAudioInputSelect(deviceSelect, {
        preferredDeviceId: selectedMusicDeviceId,
        placeholder: '-- Escaneando dispositivos --'
    });
    selectedMusicDeviceId = deviceSelect.value || null;
    updateTransmitControlsUI();

    if (navigator.mediaDevices?.addEventListener && !deviceChangeListenerAttached) {
        deviceChangeListenerAttached = true;
        navigator.mediaDevices.addEventListener('devicechange', scheduleRefreshAudioSelectors);
    }
}

function unsubscribeScheduleSala() {
    if (locutoresUnsubLive) { locutoresUnsubLive(); locutoresUnsubLive = null; }
    if (locutoresUnsubNext) { locutoresUnsubNext(); locutoresUnsubNext = null; }
}

function subscribeToSala(programId) {
    if (roomUnsub) roomUnsub();

    roomUnsub = onSnapshot(doc(db, "program_active_streams", programId), (snap) => {
        if (!snap.exists()) return;
        currentRoom = snap.data();
        currentRoles = currentRoom.roles || {};
        roomMutesByProgram.set(programId, currentRoom.room_mutes || []);
        syncCurrentRoomMutesFromActive();
        const sameChapter = Number(currentRoom.capitulo_numero || 0) === Number(capituloNumero);
        const skipCapituloSync = myCapituloEditProgramId && myCapituloEditProgramId !== programId;

        if (!skipCapituloSync && sameChapter && currentRoom.capitulo_nombre && document.activeElement !== capituloNombre) {
            capituloNombre.value = currentRoom.capitulo_nombre;
        }
        // Restaurar descripción reactivamente (no sobreescribe si el locutor está editando)
        const _descInput = document.getElementById('capitulo-desc-input');
        if (!skipCapituloSync && sameChapter && currentRoom.capitulo_descripcion && _descInput && document.activeElement !== _descInput) {
            _descInput.value = currentRoom.capitulo_descripcion;
        }
        // Restaurar portada (preview) si aún no hay imagen local ni URL cargada
        if (!skipCapituloSync && sameChapter && currentRoom.capitulo_imagen_url && !portadaUrl) {
            const _portadaPreviewWrap = document.getElementById('portada-preview-wrap');
            const _portadaPreviewImg  = document.getElementById('portada-preview-img');
            const _imagePlaceholder   = document.getElementById('image-placeholder');
            const _portadaInput       = document.getElementById('capitulo-portada-input');
            const _hasLocalFile = _portadaInput && _portadaInput.files && _portadaInput.files.length > 0;
            if (!_hasLocalFile && _portadaPreviewImg && _portadaPreviewWrap) {
                _portadaPreviewImg.src  = currentRoom.capitulo_imagen_url;
                _portadaPreviewWrap.style.display = 'block';
                if (_imagePlaceholder) _imagePlaceholder.style.display = 'none';
                portadaUrl = currentRoom.capitulo_imagen_url;
            }
        }
        if (!skipCapituloSync && sameChapter && currentRoom.capitulo_tematicas) {
            applyCapituloTematicasFromPayload(currentRoom.capitulo_tematicas);
        }
        if (currentRoom.current_message) {
            renderActiveMessage(currentRoom.current_message);
        } else {
            hideActiveMessage();
        }
        if (currentRoom.messages_history) {
            renderMessageHistory(currentRoom.messages_history);
        }

        syncCapituloRoleSelectorsFromFirestore();

        // ============================================================
        // HOST MIGRATION: Si el host actual se cayó, alguien más debe tomar el control
        // ============================================================
        if (!currentRoom.host_uid && !isRoomGuestSession && !esInvitadoSala && !isGuestTelematico) {
            setDoc(doc(db, "program_active_streams", programId), {
                host_uid: myUid
            }, { merge: true }).catch(()=>{});
        } else if (currentRoom.host_uid === myUid) {
            if (!isHost) {
                log('Has asumido el rol de control (Host) de la sala tras la caída del host anterior.', 'success');
                isHost = true;
                setDoc(doc(db, 'program_active_streams', programId, 'broadcasters', myUid), {
                    is_host: true
                }, { merge: true }).catch(()=>{});
                applyStaffModeUI();
                updateGoOnAirBtnUI();
                
                // Si la sala estaba al aire, iniciar la grabación local
                if (currentRoom.recording_active && !mediaRecorder) {
                    setTimeout(() => startRoomRecording(true).catch(console.error), 1000);
                }
            }
        } else {
            if (isHost) {
                isHost = false;
                applyStaffModeUI();
                if (mediaRecorder && mediaRecorder.state !== 'inactive') {
                    mediaRecorder.stop();
                    mediaRecorder = null;
                }
            }
        }

        applyInvitadoModeUI();
        applyRolesUI();
        applyRoomMutes();
        renderChatMessages(currentChatMsgs);
        renderSala();
    });

    locutoresUnsub = onSnapshot(
        collection(db, "program_active_streams", programId, "broadcasters"),
        (snap) => {
            currentLocutores = [];
            snap.forEach((d) => currentLocutores.push({ id: d.id, ...d.data() }));
            syncMyInvitadoFlagFromPresence();
            syncCapituloRoleSelectorsFromFirestore();
            applyInvitadoModeUI();
            renderChatMessages(currentChatMsgs);
            renderSala();
            if (typeof updateHostMixGains === 'function') updateHostMixGains();
        }
    );
    subscribeRoomMutesForPrograms();
}

function subscribeToScheduleSala(onAirId, nextId) {
    unsubscribeScheduleSala();

    if (onAirId) {
        locutoresUnsubLive = onSnapshot(
            collection(db, "program_active_streams", onAirId, "broadcasters"),
            (snap) => {
                salaLocutoresLive = [];
                snap.forEach((d) => salaLocutoresLive.push({ id: d.id, ...d.data(), _programId: onAirId }));
                renderSala();
                if (typeof updateHostMixGains === 'function') updateHostMixGains();
            }
        );
    } else {
        salaLocutoresLive = [];
    }

    if (nextId && nextId !== onAirId) {
        if (salaSectionNext) salaSectionNext.hidden = false;
        locutoresUnsubNext = onSnapshot(
            collection(db, "program_active_streams", nextId, "broadcasters"),
            (snap) => {
                salaLocutoresNext = [];
                snap.forEach((d) => salaLocutoresNext.push({ id: d.id, ...d.data(), _programId: nextId }));
                renderSala();
                if (typeof updateHostMixGains === 'function') updateHostMixGains();
            }
        );
    } else {
        salaLocutoresNext = [];
        if (salaSectionNext) salaSectionNext.hidden = true;
    }
    renderSala();
    subscribeRoomMutesForPrograms();
}

// ============================================================
// RENDER DE LA SALA
// ============================================================
function canTransmitInSalaGroup(salaGroup) {
    // Los locutores pueden encender su micrófono en ambos grupos (en vivo y sala de espera).
    // La audiencia no escucha a los locutores fuera de su bloque gracias a updateHostMixGains.
    if (salaGroup === 'next') return true;
    return true;
}


function renderSalaSection(gridEl, locutores, salaGroup, programTitle) {
    if (!gridEl) return;
    gridEl.innerHTML = '';
    if (!locutores.length) {
        gridEl.innerHTML = '<div class="sala-empty">Sin locutores conectados en este bloque</div>';
        return;
    }
    
    // Ordenar para que mi propia tarjeta siempre aparezca primero
    const sorted = [...locutores].sort((a, b) => {
        if (a.id === myLocutorId) return -1;
        if (b.id === myLocutorId) return 1;
        return 0;
    });

    sorted.forEach((loc) => {
        const transmitAllowed = canTransmitInSalaGroup(salaGroup);
        const card = buildLocutorCard(loc, { salaGroup, transmitAllowed });
        gridEl.appendChild(card);
    });
}

async function renderSala() {
    const liveTitle = stationOnAirOccurrence?.prog?.titulo || '';
    const nextTitle = stationNextOccurrence?.prog?.titulo || '';
    if (salaLiveProgramName) salaLiveProgramName.textContent = liveTitle ? `· ${liveTitle}` : '';
    if (salaNextProgramName) salaNextProgramName.textContent = nextTitle ? `· ${nextTitle}` : '';

    const total = salaLocutoresLive.length + salaLocutoresNext.length;
    if (salaCount) salaCount.innerText = `(${total})`;

    renderSalaSection(salaGridLive, salaLocutoresLive, 'live', liveTitle);
    renderSalaSection(salaGridNext, salaLocutoresNext, 'next', nextTitle);
    syncStudioChatPresence();

    if (salaSectionLive && !salaOnAirProgramId) {
        salaSectionLive.hidden = true;
    } else if (salaSectionLive) {
        salaSectionLive.hidden = false;
    }

    await fillLocutorMicSelectsInSala();
    await refreshHeadphoneOutputSelector();

    if (isHost && myPeer) {
        currentLocutores.forEach((loc) => {
            if (loc.id !== myLocutorId && loc.peer_id) {
                rebuildMonitorMixForTarget(loc.id);
            }
        });
        refreshAllMonitorCalls();
    }
}

function buildLocutorCard(loc, { salaGroup = 'live', transmitAllowed = true } = {}) {
    const isMe = loc.id === myLocutorId;
    const card = document.createElement('div');
    const mutedNext = salaGroup === 'next';
    card.className = `locutor-card${loc.is_host ? ' host-card' : ''}${loc.mic_activo ? ' mic-on' : ''}${loc.es_telematico ? ' remote' : ''}${loc.es_invitado ? ' invitado' : ''}${mutedNext ? ' locutor-card--next-blocked' : ''}`;
    card.id = `locutor-card-${salaGroup}-${loc.id}`;

    // Inicial del nombre para el avatar
    const initials = (loc.nombre || '?').substring(0, 2).toUpperCase();
    const avatarClass = loc.es_invitado && loc.es_telematico ? 'telematico' : loc.es_invitado ? 'invitado' : '';

    // Badges
    const badges = [];
    if (loc.is_host) badges.push('<span class="badge host">Host</span>');
    if (loc.es_invitado && !loc.es_telematico) badges.push('<span class="badge invitado">Presencial</span>');
    if (loc.es_telematico) badges.push('<span class="badge telematico">Telemático</span>');
    // Helpers para roles con soporte de arrays (mediador/mensajes)
    const mensajesArr = Array.isArray(currentRoles.mensajes) ? currentRoles.mensajes : (currentRoles.mensajes ? [currentRoles.mensajes] : []);
    const mediadorArr = Array.isArray(currentRoles.mediador) ? currentRoles.mediador : (currentRoles.mediador ? [currentRoles.mediador] : []);

    // Badges de roles centralizados
    if (salaGroup === 'next') {
        badges.push('<span class="badge next-show">⏳ Capítulo a continuación</span>');
    }
    const locEmail = (loc.email || '').toLowerCase();
    const roleProgramId = salaGroup === 'live' ? salaOnAirProgramId : salaNextProgramId;
    const rolesApply = roleProgramId && roleProgramId === activeProgramId;
    
    if (rolesApply && (currentRoles.musica === loc.id || (locEmail && currentRoles.musica === locEmail))) badges.push('<span class="badge role">🎵 Música</span>');
    if (rolesApply && (mensajesArr.includes(loc.id) || (locEmail && mensajesArr.includes(locEmail)))) badges.push('<span class="badge role">📢 Mensajes</span>');
    if (rolesApply && (mediadorArr.includes(loc.id) || (locEmail && mediadorArr.includes(locEmail)))) badges.push('<span class="badge role">🎙️ Mediador</span>');

    let html = `
        <div class="locutor-info">
            <div class="locutor-avatar ${avatarClass}">${initials}</div>
            <div style="flex: 1; min-width: 0;">
                <div class="locutor-name">${loc.nombre}${isMe ? ' <span style="font-size: 0.7rem; color: var(--text-muted); font-weight: 400;">(tú)</span>' : ''}</div>
                <div class="locutor-badges">${badges.join('')}</div>
            </div>
            ${loc.mic_activo ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="var(--accent-primary)" stroke="none"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23" stroke="var(--accent-primary)" stroke-width="2"/><line x1="8" y1="23" x2="16" y2="23" stroke="var(--accent-primary)" stroke-width="2"/></svg>' : ''}
        </div>`;

    // === CONTROLES UNIFICADOS ===
    const micOn = micStates.get(loc.id) || false;
    const locProgramId = getLocutorProgramId(loc, salaGroup);
    const isMutedRemote = isLocutorMutedByMediator(loc.id, locProgramId);
    const blockMic = (!isMe && !loc.es_invitado) || !transmitAllowed || mutedNext; // loc.es_invitado presencial se maneja distinto
    const blockControls = !isMe; // Deshabilitar selectores si no soy yo

    let micBtnLabel = micOn ? 'ON AIR' : 'OFF';
    if (blockMic && isMe) micBtnLabel = 'EN ESPERA';
    
    // Si somos invitados presenciales en esta misma computadora, podemos controlar su ganancia y mic.
    const isLocalGuest = isMe ? false : myPresencialGuests.some(g => g.id === loc.id);
    const disableUI = (!isMe && !isLocalGuest);

    html += `
    <div class="locutor-device-row">
        <select class="locutor-device-sel" data-locutor="${loc.id}" data-sala-group="${salaGroup}" style="flex:1; padding: 7px 10px; font-size: 0.78rem; border-radius: 8px;" ${disableUI ? 'disabled' : ''}>
            ${disableUI ? '<option>Dispositivo Remoto (Bloqueado)</option>' : '<!-- Poblado en JS -->'}
        </select>
        <button class="mic-btn${micOn ? ' on-air' : ''}" data-locutor="${loc.id}" data-sala-group="${salaGroup}" id="mic-btn-${salaGroup}-${loc.id}" ${blockMic && !isLocalGuest ? 'disabled title="Disponible cuando tu bloque esté al aire"' : ''}>
            <span class="mic-dot"></span>
            ${micBtnLabel}
        </button>
    </div>
    
    <div class="locutor-mic-vu-row" data-mic-vu="${loc.id}" title="Nivel de entrada del micrófono">
        <span class="locutor-mic-vu__label">Entrada</span>
        <div class="locutor-mic-vu__track" aria-hidden="true">
            <div class="locutor-mic-vu__fill"></div>
        </div>
    </div>

    <div class="locutor-gain-row">
        <label for="mic-gain-${loc.id}">Ganancia</label>
        <input type="range" id="mic-gain-${loc.id}" data-locutor="${loc.id}" min="0" max="2" step="0.1" value="1" ${disableUI ? 'disabled' : ''}>
    </div>

    <div class="locutor-headphone-row">
        <span class="locutor-headphone-row__icon" aria-hidden="true">🎧</span>
        <div class="locutor-headphone-row__fields">
            <label for="headphone-output-select-me" class="locutor-headphone-row__label">Retorno</label>
            <select id="headphone-output-select-me" class="locutor-headphone-row__select" ${disableUI ? 'disabled' : ''}>
                ${disableUI ? '<option>Dispositivo Remoto (Bloqueado)</option>' : '<option value="">-- Escaneando salidas --</option>'}
            </select>
        </div>
    </div>`;

    if (blockMic && !mutedNext && !myCanTransmit && isMe) {
        html += '<div class="muted-by-mediator-badge">🔒 En espera del inicio de tu bloque (hasta 15 min antes se habilita la sala).</div>';
    }

    // Chat en tarjeta (solo invitados telemáticos)
    if (isMe && esInvitadoSala) {
        html += `
        <div class="locutor-card-chat" id="locutor-card-chat-${loc.id}">
            <div class="locutor-card-chat-title">Chat interno</div>
            <div class="chat-notifications locutor-chat-notifications" id="locutor-chat-notifications-${loc.id}" hidden></div>
            <div class="chat-reply-preview locutor-chat-reply-preview" id="locutor-chat-reply-preview-${loc.id}" hidden>
                <div class="chat-reply-preview__body">
                    <span class="chat-reply-preview__label">Respondiendo a</span>
                    <span class="chat-reply-preview__text" id="locutor-chat-reply-preview-text-${loc.id}"></span>
                </div>
                <button type="button" class="chat-reply-preview__cancel" data-inline-reply-cancel="${loc.id}" aria-label="Cancelar respuesta">×</button>
            </div>
            <div class="locutor-card-chat-messages" id="locutor-chat-msgs-${loc.id}"></div>
            <div class="locutor-card-chat-input-row">
                <input type="text" id="locutor-chat-input-${loc.id}" placeholder="Mensaje a los locutores..." maxlength="200">
                <button type="button" class="btn sm" id="locutor-chat-send-${loc.id}" style="width:auto; flex-shrink:0;">Enviar</button>
            </div>
        </div>`;
    }

    // Control panel para invitados telemáticos que yo invité (locutores del programa)
    if (isHost && !esInvitadoSala && isMe) {
        const misInvitados = currentLocutores.filter(
            (l) => l.invitado_por === myUid && (l.es_telematico || l.es_room_guest)
        );
        misInvitados.forEach(inv => {
            html += `
            <div class="telematico-control">
                <span>📡 ${inv.nombre} conectado</span>
                <button class="btn sm stop" id="kick-btn-${inv.id}" data-kick="${inv.id}" style="padding: 4px 10px; font-size: 0.72rem;">Desconectar</button>
            </div>`;
        });
    }

    // Estado visual adicional (Silenciador del mediador)
    if (!isMe) {
        const myEmail = myUser?.email?.toLowerCase();
        const myMediadorArr = Array.isArray(currentRoles.mediador) ? currentRoles.mediador
            : (currentRoles.mediador ? [currentRoles.mediador] : []);
        const amMediador = myMediadorArr.includes(myLocutorId) || (myEmail && myMediadorArr.includes(myEmail));
        const locIsMediador = myMediadorArr.includes(loc.id) || (locEmail && myMediadorArr.includes(locEmail));

        html += `
        ${isMutedRemote ? '<span class="muted-by-mediator-badge" style="margin-top: 8px;">🔇 Silenciado por el Mediador</span>' : ''}
        ${!esInvitadoSala && amMediador && !locIsMediador ? buildMediatorToggleButton({ locutorId: loc.id, programId: locProgramId, isMuted: isMutedRemote }) : ''}`;
    }

    // Si soy yo y estoy silenciado por el mediador
    if (isMe && isLocutorMutedByMediator(myLocutorId)) {
        html += `<div class="muted-by-mediator-badge" style="margin-top: 8px;">🚫 Silenciado por el mediador. Tu micrófono está bloqueado.</div>`;
    }

    card.innerHTML = html;

    // Event listeners dinámicos
    // Selector de dispositivo (opciones en renderSala → fillLocutorMicSelectsInSala)
    const devSel = card.querySelector(`.locutor-device-sel[data-locutor="${loc.id}"]`);

    // Botón mic
    const micBtn = card.querySelector(`#mic-btn-${salaGroup}-${loc.id}`);
    if (micBtn) {
        micBtn.addEventListener('click', () => {
            if (salaGroup === 'next' || !transmitAllowed) {
                showToast('Tu micrófono se habilita cuando tu programa esté al aire.', 'info');
                return;
            }
            if (isLocutorMutedByMediator(loc.id, getLocutorProgramId(loc, salaGroup))) {
                showToast('El mediador ha silenciado los micrófonos.', 'error');
                return;
            }
            toggleMic(loc.id, devSel?.value);
        });
    }

    // Slider de ganancia
    const gainSlider = card.querySelector(`#mic-gain-${loc.id}`);
    if (gainSlider) {
        // Restaurar valor previo si existe
        if (userMicGains.has(loc.id)) {
            gainSlider.value = userMicGains.get(loc.id);
        }
        gainSlider.addEventListener('input', (e) => {
            const val = parseFloat(e.target.value);
            userMicGains.set(loc.id, val);
            applyLocutorMixGain(loc.id);
            updateMonitorTapGains();
        });
    }

    // Chat en tarjeta (invitado)
    if (isMe && esInvitadoSala) {
        const inlineInput = card.querySelector(`#locutor-chat-input-${loc.id}`);
        const inlineSend = card.querySelector(`#locutor-chat-send-${loc.id}`);
        inlineSend?.addEventListener('click', () => sendChatMessage('inline'));
        inlineInput?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') sendChatMessage('inline');
        });
        card.querySelector('[data-inline-reply-cancel]')?.addEventListener('click', clearPendingChatReply);
        renderChatMessages(currentChatMsgs);
        renderChatNotificationsList();
    }

    // Botón mutear/activar del mediador
    card.querySelectorAll('[data-mute-locutor].btn-mediator-toggle').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const targetId = btn.getAttribute('data-mute-locutor');
            const programId = btn.getAttribute('data-mute-program') || activeProgramId;
            if (!targetId || !programId) return;
            if (btn.disabled) return;
            btn.disabled = true;
            const done = isLocutorMutedByMediator(targetId, programId)
                ? mediatorUnmute(targetId, programId)
                : mediatorMute(targetId, programId);
            void done.finally(() => { btn.disabled = false; });
        });
    });

    // Kick buttons
    card.querySelectorAll('[data-kick]').forEach(btn => {
        btn.addEventListener('click', () => kickLocutor(btn.getAttribute('data-kick')));
    });

    // Eventos para invitados presenciales locales
    if (isMe) {
        myPresencialGuests.forEach(guest => {
            const sel = card.querySelector(`.locutor-device-sel[data-locutor="${guest.id}"]`);
            const micB = card.querySelector(`#mic-btn-${guest.id}`);
            if (micB) micB.addEventListener('click', () => toggleMic(guest.id, sel?.value));
            const remB = card.querySelector(`#remove-guest-${guest.id}`);
            if (remB) {
                remB.addEventListener('click', async () => {
                    await stopMicStream(guest.id);
                    myPresencialGuests = myPresencialGuests.filter(g => g.id !== guest.id);
                    renderSala();
                });
            }
        });
    }

    return card;
}

// ============================================================
// CONTROL DE MICRÓFONO
// ============================================================
async function toggleMic(locutorId, deviceId) {
    const micOn = micStates.get(locutorId) || false;

    if (micOn) {
        if (locutorId === myLocutorId && recStartTime) {
            recordingEventMarks.push({
                ms: Date.now(),
                tipo: 'mic_off',
                label: myName || 'Locutor',
                sourceId: locutorId
            });
        }
        await stopMicStream(locutorId);
        if (isRoomGuestSession && locutorId === myLocutorId) {
            await updateRoomGuestPresence({ peer_id: myPeer?.id || '', mic_activo: false });
        }
    } else {
        if (!isRoomGuestSession && !myCanTransmit) {
            showToast('Aún no puedes transmitir: espera el inicio de tu bloque o continúa en tu programa al aire.', 'error');
            return;
        }
        const portadaInput = document.getElementById('capitulo-portada-input');
        const descInput = document.getElementById('capitulo-desc-input');
        const now = new Date();
        const waitingNext = myStudioState?.waitingNext;
        const needsSetup = !esInvitadoSala && chapterNeedsPreShowSetup({
            amIInNextProgram: !!waitingNext,
            inPreShow: !!waitingNext,
            capituloNombre: capituloNombre?.value,
            portadaUrl,
            portadaFile: portadaInput?.files?.[0],
            desc: descInput?.value
        });
        if (needsSetup) {
            showToast('Completa imagen, nombre y descripción del capítulo (ventana de 15 min antes del programa).', 'error');
            if (capituloSection) {
                capituloSection.style.display = 'block';
                setCapituloPanelCollapsed(false);
            }
        }
        if (!capituloNombre.value.trim()) {
            const prog = allProgramsList.find((p) => p.id === activeProgramId);
            capituloNombre.value = defaultCapituloNombreFromProgram(
                prog?.titulo || activeProgramTitle,
                capituloNumero
            );
            void saveCapituloDraft();
        }
        if (locutorId === myLocutorId && recStartTime) {
            recordingEventMarks.push({
                ms: Date.now(),
                tipo: 'mic_on',
                label: myName || 'Locutor',
                sourceId: locutorId
            });
        }

        // Encender
        if (!deviceId) {
            log("Selecciona un dispositivo de audio primero.", "error");
            return;
        }
        const stream = await startMicStream(locutorId, deviceId);
        if (isRoomGuestSession && locutorId === myLocutorId) {
            await updateRoomGuestPresence({ peer_id: myPeer?.id || '', mic_activo: true });
        }
        if (stream && !isHost && myPeer) {
            connectAudioToHost();
        }
        // Si somos el host y hay streams activos, iniciar grabación
        if (isHost && !mediaRecorder) {
            await startRoomRecording();
        }
    }

    // Re-render sala para refrescar estado del micrófono manteniendo selectores poblados
    const loc = currentLocutores.find(l => l.id === locutorId);
    if (loc) await renderSala();
}

// ============================================================
// BOTÓN PRINCIPAL DE TRANSMISIÓN DE MÚSICA
// ============================================================
broadcastBtn.addEventListener('click', async () => {
    const deviceId = deviceSelect.value;
    if (!deviceId) { log("Selecciona un dispositivo de música.", "error"); return; }

    if (isMusicActive) {
        // Apagar música
        if (myLocutorId) removeStreamFromMix(musicMixKey(myLocutorId));
        if (localMusicStream) {
            localMusicStream.getTracks().forEach(t => t.stop());
            localMusicStream = null;
        }
        isMusicActive = false;

        // Limpiar nodos y controles de música
        removeVocalCancelChain();
        if (musicGainNode) {
            try { musicGainNode.disconnect(); } catch (_) { }
            musicGainNode = null;
        }
        clearTimeout(duckRampTimer);
        isDucked = false;
        stopDuckLevelMonitor();

        showMusicControls(false);
        broadcastBtn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg> Activar fuente DJ al servidor`;
        broadcastBtn.className = `btn`;
        log("🎵 Fuente DJ desconectada del servidor.");
        await updateTransmissionState();
    } else {
        if (!myCanTransmit) {
            showToast('La música se habilita cuando tu bloque esté al aire.', 'error');
            return;
        }
        if (!capituloNombre.value.trim()) {
            showToast('Debes ingresar el nombre del capítulo antes de iniciar la transmisión.', 'error');
            return;
        }

        try {
            localMusicStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    deviceId: { exact: deviceId },
                    echoCancellation: false,
                    noiseSuppression: false,
                    autoGainControl: false
                }
            });
            ensureAudioCtx();
            addStreamToMix(musicMixKey(myLocutorId), localMusicStream);

            isMusicActive = true;
            broadcastBtn.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg> Detener fuente DJ`;
            broadcastBtn.className = `btn stop`;
            log("🎵 Fuente DJ enviando audio al servidor.", "success");
            if (autoDuckActive) startDuckLevelMonitor();

            if (!isHost && myPeer) {
                connectMusicToHost();
            }
            if (isHost && !mediaRecorder) {
                await startRoomRecording();
            }

            // Configurar cadena de audio dedicada para los controles de música
            setupMusicGainChain();
            showMusicControls(true);
            updateMonitorTapGains();
            if (!isRetornoOutputReady()) {
                showToast('Fuente DJ activa en el servidor. Selecciona un dispositivo de Retorno para escucharla (no sale por parlantes).', 'info');
            }
        } catch (e) {
            log("Error al capturar música: " + e.message, "error");
        }
    }
});

// ============================================================
// CONTROLES DEL MÓDULO DE MÚSICA
// ============================================================

/** Muestra u oculta el panel de controles de música */
function showMusicControls(visible) {
    const panel = document.getElementById('music-controls');
    if (panel) panel.hidden = !visible;
}

/**
 * Después de que addStreamToMix añade la música al mix, reencamina su GainNode
 * a través de un musicGainNode dedicado para poder controlar el volumen de forma
 * independiente sin afectar el masterGain (que controla todas las fuentes).
 *
 * Cadena resultante: src → gainNode → musicGainNode → [vocalCancelNodes] → masterGain
 */
function setupMusicGainChain() {
    if (!audioCtx || !masterGain) return;
    const key = musicMixKey(myLocutorId);
    const gainNode = gainNodes.get(key);
    if (!gainNode) return;

    // Crear el nodo de ganancia dedicado a música si no existe
    if (!musicGainNode) {
        musicGainNode = audioCtx.createGain();
    }
    musicGainNode.gain.value = musicVolumeLevel;

    // Desconectar el gainNode del masterGain y reconectar a través de musicGainNode
    try { gainNode.disconnect(masterGain); } catch (_) { }
    gainNode.connect(musicGainNode);
    musicGainNode.connect(masterGain);

    // Reaplicar filtros de cancelación de voz si estaban activos
    if (vocalCancelActive) {
        applyVocalCancelChain();
    }
}

/**
 * Aplica una cadena de filtros BiquadFilter para reducir las frecuencias
 * características de la voz humana (300–3400 Hz) usando notch filters escalonados.
 */
function applyVocalCancelChain() {
    if (!audioCtx || !musicGainNode || !masterGain) return;

    // Eliminar filtros anteriores
    removeVocalCancelChain();

    const freqs = [350, 700, 1400, 2800];   // Octavas de frecuencia vocal
    const Q = 2.5;
    const gainDb = -18;                      // Atenuación en dB por banda

    let lastNode = musicGainNode;
    freqs.forEach((freq) => {
        const f = audioCtx.createBiquadFilter();
        f.type = 'peaking';
        f.frequency.value = freq;
        f.Q.value = Q;
        f.gain.value = gainDb;
        lastNode.connect(f);
        vocalCancelNodes.push(f);
        lastNode = f;
    });

    // Desconectar musicGainNode del masterGain y conectar la cadena
    try { musicGainNode.disconnect(masterGain); } catch (_) { }
    lastNode.connect(masterGain);
}

/** Elimina la cadena de filtros y reconecta musicGainNode directamente a masterGain */
function removeVocalCancelChain() {
    vocalCancelNodes.forEach((f) => {
        try { f.disconnect(); } catch (_) { }
    });
    vocalCancelNodes = [];
    // Restaurar conexión directa
    if (musicGainNode && masterGain) {
        try { musicGainNode.disconnect(); } catch (_) { }
        musicGainNode.connect(masterGain);
    }
}

/** Aplica suavemente el volumen de música con una rampa de 50 ms */
function applyMusicVolume(targetLevel) {
    if (!musicGainNode || !audioCtx) return;
    musicGainNode.gain.cancelScheduledValues(audioCtx.currentTime);
    musicGainNode.gain.setTargetAtTime(targetLevel, audioCtx.currentTime, 0.05);
}

/** Convierte dB RMS (-60…0) a porcentaje de posición en la barra de umbral. */
function dbToBarPercent(db) {
    const min = -60;
    const max = 0;
    return Math.max(0, Math.min(100, ((db - min) / (max - min)) * 100));
}

function attachMicLevelAnalyser(locutorId, sourceNode) {
    if (String(locutorId).startsWith('music_') || !audioCtx || !sourceNode) return;
    detachMicLevelAnalyser(locutorId);
    const analyserNode = audioCtx.createAnalyser();
    analyserNode.fftSize = 256;
    analyserNode.smoothingTimeConstant = 0.72;
    try {
        sourceNode.connect(analyserNode);
    } catch (_) {
        return;
    }
    micLevelAnalysers.set(locutorId, {
        analyser: analyserNode,
        dataArray: new Uint8Array(analyserNode.fftSize)
    });
}

let locutorVuRaf = null;
const locutorVuSmoothed = new Map();

function startLocutorVuMonitor() {
    if (locutorVuRaf) return;
    const tick = () => {
        locutorVuRaf = requestAnimationFrame(tick);
        updateLocutorVuMetersUI();
    };
    tick();
}

function stopLocutorVuMonitor() {
    if (locutorVuRaf) {
        cancelAnimationFrame(locutorVuRaf);
        locutorVuRaf = null;
    }
    locutorVuSmoothed.clear();
}

/** Actualiza las barras de entrada de mic en cada tarjeta de locutor. */
function updateLocutorVuMetersUI() {
    document.querySelectorAll('[data-mic-vu]').forEach((el) => {
        const locutorId = el.getAttribute('data-mic-vu');
        const fill = el.querySelector('.locutor-mic-vu__fill');
        if (!locutorId || !fill) return;

        const micOn = !!micStates.get(locutorId);
        const hasAnalyser = micLevelAnalysers.has(locutorId);
        let targetPct = 0;

        if (micOn && hasAnalyser) {
            const db = getMicLevelDb(locutorId);
            targetPct = dbToBarPercent(db);
        }

        const prev = locutorVuSmoothed.get(locutorId) ?? 0;
        const smoothed = prev + (targetPct - prev) * (targetPct > prev ? 0.45 : 0.2);
        locutorVuSmoothed.set(locutorId, smoothed);

        fill.style.width = `${smoothed}%`;
        fill.classList.toggle('locutor-mic-vu__fill--hot', smoothed > 72);
        fill.classList.toggle('locutor-mic-vu__fill--active', micOn && smoothed > 6);
        el.classList.toggle('locutor-mic-vu--idle', !micOn || !hasAnalyser);
        el.classList.toggle('locutor-mic-vu--live', micOn && smoothed > 6);
    });
}

function detachMicLevelAnalyser(locutorId) {
    const entry = micLevelAnalysers.get(locutorId);
    if (!entry) return;
    try {
        entry.analyser.disconnect();
    } catch (_) { }
    micLevelAnalysers.delete(locutorId);
}

/** Nivel RMS en dB del micrófono de un locutor (solo pistas de voz, no música DJ). */
function getMicLevelDb(locutorId) {
    const entry = micLevelAnalysers.get(locutorId);
    if (!entry) return -120;
    entry.analyser.getByteTimeDomainData(entry.dataArray);
    let sum = 0;
    for (let i = 0; i < entry.dataArray.length; i++) {
        const v = (entry.dataArray[i] - 128) / 128;
        sum += v * v;
    }
    const rms = Math.sqrt(sum / entry.dataArray.length);
    return rms > 0.0001 ? 20 * Math.log10(rms) : -120;
}

/** Máximo nivel entre micrófonos de locutores con transmisión activa. */
function getMaxLocutorMicDb() {
    let maxDb = -120;
    for (const [locutorId] of micLevelAnalysers) {
        if (!micStates.get(locutorId)) continue;
        maxDb = Math.max(maxDb, getMicLevelDb(locutorId));
    }
    return maxDb;
}

function updateDuckThresholdBarUI() {
    const fill = document.getElementById('duck-mic-level-fill');
    const markerIn = document.getElementById('duck-threshold-marker-in');
    const markerOut = document.getElementById('duck-threshold-marker-out');
    const liveDb = document.getElementById('duck-live-db');
    const maxDb = getMaxLocutorMicDb();

    if (fill) fill.style.width = `${dbToBarPercent(maxDb)}%`;
    if (markerIn) markerIn.style.left = `${dbToBarPercent(duckThresholdDb)}%`;
    if (markerOut) markerOut.style.left = `${duckLevelFraction * 100}%`;
    if (liveDb) {
        liveDb.textContent = maxDb <= -115 ? '— dB' : `${maxDb.toFixed(0)} dB`;
        liveDb.style.color = maxDb >= duckThresholdDb ? '#ff2d6f' : '#39ff14';
    }
}

/**
 * Auto-duck por nivel: baja la música si algún micrófono de locutor supera duckThresholdDb.
 */
function updateDuckState() {
    if (!autoDuckActive || !musicGainNode) return;

    const maxDb = getMaxLocutorMicDb();
    const anyMicLive = [...micStates.values()].some(Boolean);
    const shouldDuck = anyMicLive && maxDb >= duckThresholdDb;

    if (shouldDuck && !isDucked) {
        isDucked = true;
        clearTimeout(duckRampTimer);
        applyMusicVolume(musicVolumeLevel * duckLevelFraction);
        log(`🦆 Auto-duck: locutores ≥ ${duckThresholdDb} dB → música al ${Math.round(duckLevelFraction * 100)}%`, 'info');
    } else if (!shouldDuck && isDucked) {
        clearTimeout(duckRampTimer);
        duckRampTimer = setTimeout(() => {
            if (!autoDuckActive) return;
            const still = getMaxLocutorMicDb() >= duckThresholdDb;
            if (still) return;
            isDucked = false;
            applyMusicVolume(musicVolumeLevel);
            log('🔊 Auto-duck: música restaurada', 'info');
        }, 500);
    }
}

function startDuckLevelMonitor() {
    if (duckMonitorRaf) return;
    const tick = () => {
        if (autoDuckActive && musicGainNode) {
            updateDuckState();
            updateDuckThresholdBarUI();
        }
        duckMonitorRaf = requestAnimationFrame(tick);
    };
    duckMonitorRaf = requestAnimationFrame(tick);
}

function stopDuckLevelMonitor() {
    if (duckMonitorRaf) {
        cancelAnimationFrame(duckMonitorRaf);
        duckMonitorRaf = null;
    }
}

// ---- Evento: fader de volumen ----
document.getElementById('music-volume-fader')?.addEventListener('input', (e) => {
    const pct = Number(e.target.value);
    musicVolumeLevel = pct / 100;
    const display = document.getElementById('music-volume-display');
    if (display) display.textContent = `${pct}%`;
    // Si está duckeado, mantener el nivel relativo al duck
    applyMusicVolume(isDucked ? musicVolumeLevel * duckLevelFraction : musicVolumeLevel);
});

// ---- Evento: botón cancelación de voz ----
document.getElementById('vocal-cancel-btn')?.addEventListener('click', (e) => {
    vocalCancelActive = !vocalCancelActive;
    e.currentTarget.setAttribute('aria-pressed', String(vocalCancelActive));
    if (vocalCancelActive) {
        applyVocalCancelChain();
        log('🎙️ Cancelación de voz activada', 'success');
    } else {
        removeVocalCancelChain();
        log('🎙️ Cancelación de voz desactivada', 'info');
    }
});

// ---- Evento: botón auto-duck ----
document.getElementById('auto-duck-btn')?.addEventListener('click', (e) => {
    autoDuckActive = !autoDuckActive;
    e.currentTarget.classList.toggle('active', autoDuckActive);
    e.currentTarget.setAttribute('aria-pressed', String(autoDuckActive));
    const wrap = document.getElementById('music-duck-level-wrap');
    if (wrap) wrap.classList.toggle('visible', autoDuckActive);
    if (autoDuckActive) {
        startDuckLevelMonitor();
        updateDuckThresholdBarUI();
    } else {
        stopDuckLevelMonitor();
        if (isDucked) {
            isDucked = false;
            clearTimeout(duckRampTimer);
            applyMusicVolume(musicVolumeLevel);
        }
    }
    log(`🦆 Auto-duck ${autoDuckActive ? 'activado' : 'desactivado'} (umbral ${duckThresholdDb} dB)`, autoDuckActive ? 'success' : 'info');
});

document.getElementById('duck-threshold-db')?.addEventListener('input', (e) => {
    duckThresholdDb = Number(e.target.value);
    const display = document.getElementById('duck-threshold-db-display');
    if (display) display.textContent = `${duckThresholdDb} dB`;
    updateDuckThresholdBarUI();
    if (autoDuckActive) updateDuckState();
});

// ---- Evento: nivel de salida del duck (volumen música al hablar) ----
document.getElementById('duck-level-input')?.addEventListener('input', (e) => {
    const pct = Number(e.target.value);
    duckLevelFraction = pct / 100;
    const display = document.getElementById('duck-level-display');
    if (display) display.textContent = `${pct}%`;
    updateDuckThresholdBarUI();
    if (isDucked) applyMusicVolume(musicVolumeLevel * duckLevelFraction);
});

// ============================================================
// CHAT INTERNO Y SISTEMA DE ROLES
// ============================================================

function getChatMessagesContainer(context = chatReplyContext) {
    if ((context === 'inline' || esInvitadoSala) && myLocutorId) {
        return document.getElementById(`locutor-chat-msgs-${myLocutorId}`);
    }
    return chatMessagesEl;
}

function getChatNotificationContainers() {
    const list = [];
    if (chatNotificationsEl) list.push(chatNotificationsEl);
    if (myLocutorId) {
        const inline = document.getElementById(`locutor-chat-notifications-${myLocutorId}`);
        if (inline) list.push(inline);
    }
    return list;
}

function getChatReplyPreviewElements(context = chatReplyContext) {
    if (context === 'inline' && myLocutorId) {
        return {
            wrap: document.getElementById(`locutor-chat-reply-preview-${myLocutorId}`),
            text: document.getElementById(`locutor-chat-reply-preview-text-${myLocutorId}`)
        };
    }
    return { wrap: chatReplyPreviewEl, text: chatReplyPreviewTextEl };
}

function clearPendingChatReply() {
    pendingChatReply = null;
    [chatReplyPreviewEl, myLocutorId ? document.getElementById(`locutor-chat-reply-preview-${myLocutorId}`) : null]
        .filter(Boolean)
        .forEach((el) => { el.hidden = true; });
}

function startChatReply(msg, context = 'main') {
    if (!msg?.id) return;
    pendingChatReply = {
        id: msg.id,
        uid: msg.uid,
        nombre: msg.nombre || msg.name || 'Usuario',
        texto: msg.texto || msg.text || ''
    };
    chatReplyContext = context;
    const { wrap, text } = getChatReplyPreviewElements(context);
    if (wrap) wrap.hidden = false;
    if (text) {
        text.textContent = formatReplyPreviewText(pendingChatReply, { nameKey: 'nombre', textKey: 'texto' });
    }
    const inputEl = context === 'inline' && myLocutorId
        ? document.getElementById(`locutor-chat-input-${myLocutorId}`)
        : chatInputEl;
    inputEl?.focus();
}

function scrollToChatMessage(messageId, container) {
    const root = container || getChatMessagesContainer();
    const ok = highlightChatMessage(root, messageId);
    if (!ok) {
        showToast('Ese mensaje no está visible en el historial cargado.', 'info');
        return false;
    }
    const cited = findChatMessageById(currentChatMsgs, messageId);
    if (cited?.creado_en) {
        const { dateTimeFull } = formatChatMessageDateTime(cited.creado_en);
        if (dateTimeFull) showToast(`Mensaje publicado: ${dateTimeFull}`, 'info');
    }
    return true;
}

function ensureStudioChatPresence() {
    const presenceEl = document.getElementById('studio-chat-presence');
    const hintEl = document.getElementById('studio-chat-presence-hint');
    const wrapEl = document.getElementById('studio-chat-presence-wrap');
    if (!presenceEl) return null;
    if (!studioChatPresenceDisplay) {
        studioChatPresenceDisplay = createChatPresenceDisplay(presenceEl, hintEl, {
            emptyHint: 'Sin locutores en sala.',
            activeHint: 'Locutores en sala · hasta 15 visibles (rotan por actividad)'
        });
    }
    applyPresenceLayoutMode(wrapEl);
    return studioChatPresenceDisplay;
}

function syncStudioChatPresence() {
    const display = ensureStudioChatPresence();
    if (!display) return;
    const byUid = new Map();
    [...salaLocutoresLive, ...salaLocutoresNext].forEach((loc) => {
        const uid = loc.uid || loc.id;
        if (!uid) return;
        byUid.set(uid, {
            uid,
            id: uid,
            nombre: loc.nombre || 'Locutor',
            photoURL: loc.photoURL || loc.imagen_url || null,
            last_seen: Date.now(),
            online: true
        });
    });
    display.setUsers([...byUid.values()]);
    const stats = buildMessageStatsFromChat(
        currentChatMsgs.filter((m) => m.tipo === 'usuario'),
        { uidKey: 'uid', tsKey: 'creado_en' }
    );
    display.setMessageStats(stats);
}

function renderUserMessage(msg, container) {
    const target = container || getChatMessagesContainer();
    if (!target) return;

    const isMe = msg.uid === myUid;
    renderUnifiedChatMessage(target, {
        messageId: msg.id,
        isMine: isMe,
        nombre: isMe ? 'Tú' : (msg.nombre || 'Locutor'),
        photoURL: msg.photoURL || null,
        texto: msg.texto || '',
        timestamp: msg.creado_en,
        replyTo: msg.reply_to,
        onJumpToReply: msg.reply_to?.message_id
            ? () => scrollToChatMessage(msg.reply_to.message_id, target)
            : null,
        onReply: () => {
            const ctx = target.id?.startsWith('locutor-chat-msgs-') ? 'inline' : 'main';
            startChatReply(msg, ctx);
        }
    });
}

function renderChatMessages(msgs, { scrollToBottom = true } = {}) {
    const container = getChatMessagesContainer();
    if (!container) return;
    container.innerHTML = '';

    const userMsgs = msgs.filter((m) => m.tipo === 'usuario');

    if (userMsgs.length === 0) {
        renderChatEmptyState(container, 'Sin mensajes aún.');
        syncStudioChatPresence();
        return;
    }

    userMsgs.forEach((msg) => renderUserMessage(msg, container));
    if (scrollToBottom) container.scrollTop = container.scrollHeight;
    syncStudioChatPresence();
}

function renderChatNotificationsList() {
    const containers = getChatNotificationContainers();
    const active = chatNotifications.filter((n) => !n.dismissed);

    containers.forEach((box) => {
        if (!box) return;
        if (!active.length) {
            box.hidden = true;
            box.innerHTML = '';
            return;
        }
        box.hidden = false;
        box.innerHTML = '';
        active.forEach((notif) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'chat-notify-chip';
            btn.innerHTML = `<span class="chat-notify-chip__icon" aria-hidden="true">💬</span>
                <span class="chat-notify-chip__text"><strong>${escapeChatHtml(notif.from_nombre)}</strong> respondió a tu mensaje</span>`;
            btn.addEventListener('click', () => openChatNotificationDialog(notif));
            box.appendChild(btn);
        });
    });
}

function openChatNotificationDialog(notif) {
    activeChatNotification = notif;
    if (!chatNotifyOverlayEl || !chatNotifyBodyEl) return;
    chatNotifyBodyEl.innerHTML = `
        <strong>${escapeChatHtml(notif.from_nombre)}</strong> citó tu mensaje y respondió:
        <span class="chat-notify-dialog__quote">«${escapeChatHtml(notif.reply_text_preview || '')}»</span>`;
    chatNotifyOverlayEl.hidden = false;
}

function closeChatNotificationDialog() {
    activeChatNotification = null;
    if (chatNotifyOverlayEl) chatNotifyOverlayEl.hidden = true;
}

async function dismissChatNotification(notifId) {
    if (!activeProgramId || !notifId) return;
    try {
        await updateDoc(
            doc(db, 'program_active_streams', activeProgramId, 'chat_reply_notifications', notifId),
            { dismissed: true }
        );
    } catch (e) {
        log('No se pudo descartar la notificación: ' + e.message, 'error');
    }
}

async function createChatReplyNotification({ targetUid, replyDocId, quotedMessage, replyText }) {
    if (!activeProgramId || !targetUid || targetUid === myUid) return;
    await addDoc(collection(db, 'program_active_streams', activeProgramId, 'chat_reply_notifications'), {
        target_uid: targetUid,
        from_uid: myUid,
        from_nombre: myName,
        quoted_message_id: quotedMessage.id,
        reply_message_id: replyDocId,
        quoted_text: truncateChatText(quotedMessage.texto, 200),
        reply_text_preview: truncateChatText(replyText, 80),
        dismissed: false,
        creado_en: serverTimestamp()
    });
}

function subscribeToChatNotifications(programId) {
    if (chatNotifyUnsub) chatNotifyUnsub();
    if (!programId || !myUid) return;

    chatNotifyUnsub = onSnapshot(
        collection(db, 'program_active_streams', programId, 'chat_reply_notifications'),
        (snap) => {
            chatNotifications = snap.docs
                .map((d) => ({ id: d.id, ...d.data() }))
                .filter((n) => n.target_uid === myUid && !n.dismissed);
            renderChatNotificationsList();
        },
        (err) => console.error('Chat notifications:', err)
    );
}

function subscribeToChat(programId) {
    if (chatUnsub) chatUnsub();
    const chatRef = collection(db, 'program_active_streams', programId, 'internal_chat');
    chatUnsub = onSnapshot(chatRef, (snap) => {
        const msgs = [];
        snap.forEach((d) => msgs.push({ id: d.id, ...d.data() }));
        msgs.sort((a, b) => {
            if (a.tipo === 'bot' && b.tipo === 'bot') return (a.orden || 0) - (b.orden || 0);
            if (a.tipo === 'bot') return -1;
            if (b.tipo === 'bot') return 1;
            return (a.creado_en?.seconds || 0) - (b.creado_en?.seconds || 0);
        });
        currentChatMsgs = msgs;
        renderChatMessages(msgs);
    });
    subscribeToChatNotifications(programId);
}

async function sendChatMessage(source = 'main') {
    const inputEl = source === 'inline' && myLocutorId
        ? document.getElementById(`locutor-chat-input-${myLocutorId}`)
        : chatInputEl;
    const text = inputEl?.value.trim();
    if (!text || !activeProgramId || !myUid) return;

    const payload = {
        tipo: 'usuario',
        uid: myUid,
        nombre: myName,
        texto: text,
        creado_en: serverTimestamp()
    };

    const replyTarget = pendingChatReply;
    if (replyTarget) {
        payload.reply_to = buildReplyToPayload(
            { id: replyTarget.id, uid: replyTarget.uid, nombre: replyTarget.nombre, texto: replyTarget.texto },
            { nameKey: 'nombre', textKey: 'texto' }
        );
    }

    try {
        const docRef = await addDoc(
            collection(db, 'program_active_streams', activeProgramId, 'internal_chat'),
            payload
        );
        if (replyTarget?.uid && replyTarget.uid !== myUid) {
            await createChatReplyNotification({
                targetUid: replyTarget.uid,
                replyDocId: docRef.id,
                quotedMessage: replyTarget,
                replyText: text
            });
        }
        inputEl.value = '';
        clearPendingChatReply();
    } catch (e) {
        log('Error al enviar mensaje: ' + e.message, 'error');
    }
}

chatReplyPreviewCancelEl?.addEventListener('click', clearPendingChatReply);

chatNotifyViewBtn?.addEventListener('click', async () => {
    const notif = activeChatNotification;
    if (!notif) return;
    closeChatNotificationDialog();
    renderChatMessages(currentChatMsgs, { scrollToBottom: false });
    scrollToChatMessage(notif.quoted_message_id);
    await dismissChatNotification(notif.id);
});

chatNotifyReplyBtn?.addEventListener('click', async () => {
    const notif = activeChatNotification;
    if (!notif) return;
    const quoted = findChatMessageById(currentChatMsgs, notif.quoted_message_id) || {
        id: notif.quoted_message_id,
        uid: myUid,
        nombre: 'Tu mensaje',
        texto: notif.quoted_text || ''
    };
    const ctx = esInvitadoSala ? 'inline' : 'main';
    startChatReply(quoted, ctx);
    closeChatNotificationDialog();
    await dismissChatNotification(notif.id);
});

chatNotifyCancelBtn?.addEventListener('click', async () => {
    const notif = activeChatNotification;
    closeChatNotificationDialog();
    if (notif) await dismissChatNotification(notif.id);
});

chatNotifyOverlayEl?.addEventListener('click', (e) => {
    if (e.target === chatNotifyOverlayEl) {
        void (async () => {
            const notif = activeChatNotification;
            closeChatNotificationDialog();
            if (notif) await dismissChatNotification(notif.id);
        })();
    }
});

chatSendBtnEl?.addEventListener('click', () => sendChatMessage('main'));
chatInputEl?.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChatMessage('main'); });

// ============================================================
// ROLES — APLICACIÓN DE UI (basada en roles centralizados)
// ============================================================
function applyRolesUI() {
    if (esInvitadoSala) {
        if (mediatorPanelEl) mediatorPanelEl.style.display = 'none';
        return;
    }

    const musicCard = document.getElementById('music-module-card');
    const musicUid = currentRoles.musica;

    // Arrays normalizados para mediador y mensajes
    const mensajesArr = Array.isArray(currentRoles.mensajes) ? currentRoles.mensajes
        : (currentRoles.mensajes ? [currentRoles.mensajes] : []);
    const mediadorArr = Array.isArray(currentRoles.mediador) ? currentRoles.mediador
        : (currentRoles.mediador ? [currentRoles.mediador] : []);

    const myEmail = myUser?.email?.toLowerCase();
    const yoTengoMusica = musicUid === myLocutorId || (myEmail && musicUid === myEmail);
    const yoTengoMensajes = mensajesArr.includes(myLocutorId) || (myEmail && mensajesArr.includes(myEmail));
    const yoTengoMediador = mediadorArr.includes(myLocutorId) || (myEmail && mediadorArr.includes(myEmail));

    // Módulo de música: visible SOLO si yo tengo el rol — poblar select solo al abrir el panel (no en cada snapshot)
    if (musicCard) {
        musicCard.style.display = yoTengoMusica ? 'block' : 'none';
        if (yoTengoMusica) {
            if (!lastDjRolePanelVisible) void refreshMusicModuleDevices();
            lastDjRolePanelVisible = true;
        } else {
            lastDjRolePanelVisible = false;
        }
    }

    // Panel de mensajes: visible SOLO si yo tengo el rol
    if (yoTengoMensajes) {
        showMessageCompose();
    } else {
        if (msgComposeArea) msgComposeArea.style.display = 'none';
    }

    // Panel del mediador: visible si yo estoy en el array
    if (mediatorPanelEl) {
        mediatorPanelEl.style.display = yoTengoMediador ? 'flex' : 'none';
    }
}

// ============================================================
// MEDIADOR — CONTROL DE MICRÓFONOS
// ============================================================

function applyRoomMuteForLocutor(loc, salaGroup) {
    const programId = getLocutorProgramId(loc, salaGroup);
    const isMuted = isLocutorMutedByMediator(loc.id, programId);
    muteLocutorInMix(loc.id);

    document.querySelectorAll(`[id^="mic-btn-"][id$="-${loc.id}"]`).forEach((micBtn) => {
        if (micBtn.closest('.locutor-card--next-blocked')) return;
        micBtn.disabled = isMuted;
        micBtn.title = isMuted ? 'Silenciado por el mediador' : '';
    });

    if (loc.id === myLocutorId && isMuted && micStates.get(loc.id)) {
        void stopMicStream(loc.id);
    }
}

// Aplicar silenciado de audio vía gainNode según room_mutes (por programa de la sala)
function applyRoomMutes() {
    const seen = new Set();
    const applyOne = (loc, salaGroup) => {
        const key = `${getLocutorProgramId(loc, salaGroup)}:${loc.id}`;
        if (seen.has(key)) return;
        seen.add(key);
        applyRoomMuteForLocutor(loc, salaGroup);
    };

    salaLocutoresLive.forEach((loc) => applyOne(loc, 'live'));
    salaLocutoresNext.forEach((loc) => applyOne(loc, 'next'));
    currentLocutores.forEach((loc) => applyOne(loc, 'live'));

    updateMediatorToggleVisual(btnMediatorToggleAll, hasAnyRoomMutes(), true);

    document.querySelectorAll('[data-mute-locutor].btn-mediator-toggle').forEach((btn) => {
        const id = btn.getAttribute('data-mute-locutor');
        const programId = btn.getAttribute('data-mute-program') || activeProgramId;
        updateMediatorToggleVisual(btn, isLocutorMutedByMediator(id, programId), false);
    });
}

function filterLocutoresToMute(locutores, roles) {
    const musicUid = roles.musica;
    const mediadoresArr = Array.isArray(roles.mediador) ? roles.mediador
        : (roles.mediador ? [roles.mediador] : []);
    return locutores
        .filter((l) => {
            const lEmail = (l.email || '').toLowerCase();
            const isMusica = musicUid === l.id || (lEmail && musicUid === lEmail);
            const isMediador = mediadoresArr.includes(l.id) || (lEmail && mediadoresArr.includes(lEmail));
            return !isMusica && !isMediador;
        })
        .map((l) => l.id);
}

// Silenciar un locutor específico (agrega a room_mutes del programa de su tarjeta)
async function mediatorMute(locutorId, programId = activeProgramId) {
    if (!programId) return;
    try {
        await updateDoc(doc(db, 'program_active_streams', programId), {
            room_mutes: arrayUnion(locutorId)
        });
        log(`🔇 Micr\u00f3fono de ${getLocutorName(locutorId)} silenciado.`);
    } catch (e) { log('Error al silenciar: ' + e.message, 'error'); }
}

// Activar un locutor silenciado (remueve de room_mutes)
async function mediatorUnmute(locutorId, programId = activeProgramId) {
    if (!programId) return;
    try {
        await updateDoc(doc(db, 'program_active_streams', programId), {
            room_mutes: arrayRemove(locutorId)
        });
        log(`🔊 Micr\u00f3fono de ${getLocutorName(locutorId)} activado.`);
    } catch (e) { log('Error al activar: ' + e.message, 'error'); }
}

// Silenciar TODOS los locutores de voz visibles (por cada programa de la sala)
async function mediatorMuteAll() {
    const programIds = [...new Set([activeProgramId, salaOnAirProgramId, salaNextProgramId].filter(Boolean))];
    if (!programIds.length) return;

    let total = 0;

    try {
        for (const programId of programIds) {
            const toMute = filterLocutoresToMute(getLocutoresForProgram(programId), currentRoles);
            if (!toMute.length) continue;
            await updateDoc(doc(db, 'program_active_streams', programId), {
                room_mutes: toMute
            });
            total += toMute.length;
        }
        if (total === 0) {
            log('No hay locutores aplicables para silenciar.', 'info');
            return;
        }
        log(`🔇 Micrófonos de voz silenciados (${total}).`);
    } catch (e) { log('Error al silenciar todos: ' + e.message, 'error'); }
}

// Habilitar TODOS los locutores (limpia room_mutes en cada programa de la sala)
async function mediatorUnmuteAll() {
    const programIds = [...new Set([activeProgramId, salaOnAirProgramId, salaNextProgramId].filter(Boolean))];
    if (!programIds.length) return;
    try {
        await Promise.all(programIds.map((programId) =>
            updateDoc(doc(db, 'program_active_streams', programId), { room_mutes: [] })
        ));
        log('🔊 Todos los micr\u00f3fonos habilitados.');
    } catch (e) { log('Error al habilitar todos: ' + e.message, 'error'); }
}

async function mediatorToggleAll() {
    if (hasAnyRoomMutes()) {
        await mediatorUnmuteAll();
    } else {
        await mediatorMuteAll();
    }
}

btnMediatorToggleAll?.addEventListener('click', () => { void mediatorToggleAll(); });

// ============================================================
// AGREGAR LOCUTORES — MODALES
// ============================================================
btnAddLocutor.addEventListener('click', () => openModal(modalAddLocutor));
document.getElementById('btn-cancel-add').addEventListener('click', () => closeModal(modalAddLocutor));

document.getElementById('btn-tipo-presencial').addEventListener('click', () => {
    closeModal(modalAddLocutor);
    document.getElementById('presencial-nombre').value = '';
    document.getElementById('modal-presencial-error').style.display = 'none';
    openModal(modalPresencial);
});

document.getElementById('btn-tipo-telematico').addEventListener('click', () => {
    closeModal(modalAddLocutor);
    ['telematico-nombre', 'telematico-email', 'telematico-password'].forEach(id => document.getElementById(id).value = '');
    document.getElementById('modal-telematico-error').style.display = 'none';
    document.getElementById('telematico-form').style.display = 'flex';
    document.getElementById('telematico-credentials').style.display = 'none';
    openModal(modalTelematico);
});

document.getElementById('btn-back-presencial').addEventListener('click', () => {
    closeModal(modalPresencial);
    openModal(modalAddLocutor);
});

document.getElementById('btn-back-telematico').addEventListener('click', () => {
    closeModal(modalTelematico);
    openModal(modalAddLocutor);
});

// Confirmar invitado presencial
document.getElementById('btn-confirm-presencial').addEventListener('click', async () => {
    const nombre = document.getElementById('presencial-nombre').value.trim();
    const errEl = document.getElementById('modal-presencial-error');
    if (!nombre) { errEl.style.display = 'block'; return; }
    errEl.style.display = 'none';

    const guestId = `presencial_${generateId()}`;
    myPresencialGuests.push({
        id: guestId,
        nombre: nombre
    });

    log(`👤 Invitado presencial "${nombre}" añadido a tu panel.`, "success");
    closeModal(modalPresencial);
    renderSala();
});

// Confirmar invitado telemático
document.getElementById('btn-confirm-telematico').addEventListener('click', async () => {
    const nombre = document.getElementById('telematico-nombre').value.trim();
    const email = document.getElementById('telematico-email').value.trim();
    const password = document.getElementById('telematico-password').value;
    const errEl = document.getElementById('modal-telematico-error');

    if (!nombre || !email || !password) {
        errEl.textContent = 'Todos los campos son obligatorios.';
        errEl.style.display = 'block';
        return;
    }
    if (password.length < 6) {
        errEl.textContent = 'La contraseña debe tener al menos 6 caracteres.';
        errEl.style.display = 'block';
        return;
    }
    errEl.style.display = 'none';

    const btn = document.getElementById('btn-confirm-telematico');
    btn.disabled = true;
    btn.textContent = 'Creando cuenta...';

    try {
        // Usar servidor backend para crear la cuenta (evita cerrar sesión del host)
        const idToken = await myUser.getIdToken();
        const res = await fetch('/api/create-room-guest', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${idToken}` },
            body: JSON.stringify({ email, password, nombre, programId: activeProgramId })
        });

        let newUid;
        if (res.ok) {
            const data = await res.json();
            newUid = data.guestId || data.uid;
        } else {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.message || 'Error al crear invitado');
        }

        // Mostrar credenciales
        document.getElementById('telematico-form').style.display = 'none';
        document.getElementById('telematico-credentials').style.display = 'block';
        const credDisplay = document.getElementById('telematico-cred-display');
        const guestUrl = `${window.location.origin}/invitado.html?program=${encodeURIComponent(activeProgramId)}`;
        credDisplay.innerHTML = `Entrada: <strong>${guestUrl}</strong><br>Programa: <strong>${activeProgramId}</strong><br>Email: <strong>${email}</strong><br>Contraseña: <strong>${password}</strong>`;

        log(`📡 Acceso telemático creado para "${nombre}" (${email}).`, "success");

    } catch (e) {
        errEl.textContent = e.message.includes('already-in-use')
            ? 'Ese email ya está registrado. Usa otro.'
            : `Error: ${e.message}`;
        errEl.style.display = 'block';
        log("Error al crear invitado telemático: " + e.message, "error");
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg> Crear Acceso Temporal';
    }
});

document.getElementById('btn-copy-credentials').addEventListener('click', () => {
    const text = document.getElementById('telematico-cred-display').innerText;
    navigator.clipboard.writeText(text).then(() => log("Credenciales copiadas al portapapeles.")).catch(() => { });
});

document.getElementById('btn-close-telematico').addEventListener('click', () => closeModal(modalTelematico));

// Expulsar locutor
async function kickLocutor(locutorId) {
    if (!activeProgramId) return;
    if (!confirm('¿Desconectar este invitado y eliminar sus credenciales de acceso?')) return;
    await stopMicStream(locutorId);
    const loc = currentLocutores.find((l) => l.id === locutorId);
    if (loc?.es_room_guest || (String(locutorId).startsWith('guest_') && loc?.es_telematico)) {
        try {
            const token = myUser ? await myUser.getIdToken() : null;
            if (token) await revokeRoomGuestAsHost(locutorId, activeProgramId, token);
        } catch (e) {
            console.warn('revoke-room-guest:', e);
        }
    } else {
        await deleteDoc(doc(db, 'program_active_streams', activeProgramId, 'broadcasters', locutorId));
    }
    log('Invitado desconectado; credenciales revocadas.', 'success');
}

// ============================================================
// MENSAJES EN FRONT
// ============================================================
function showMessageCompose() {
    msgComposeArea.style.display = 'flex';
}

publishMessageBtn.addEventListener('click', () => publishMessage(false));
publishPermanentBtn.addEventListener('click', () => publishMessage(true));
btnClearMessage.addEventListener('click', clearActiveMessage);

async function publishMessage(permanent) {
    if (!activeProgramId) return;
    const text = currentSongText.value.trim();
    if (!text) { log("Ingresa un texto para publicar.", "error"); return; }

    let expiresAt = null;
    let totalMs = null;

    if (!permanent) {
        const parts = messageDuration.value.split(':');
        const mins = parseInt(parts[0]) || 0;
        const secs = parseInt(parts[1]) || 0;
        totalMs = (mins * 60 + secs) * 1000;
        if (totalMs <= 0) { log("Duración inválida.", "error"); return; }
        expiresAt = Date.now() + totalMs;
    }

    const msgObj = {
        text,
        emisor: myName,
        inicio_ms: Date.now(),
        expiresAt,       // null = permanente
        permanent: !!permanent
    };

    try {
        await setDoc(doc(db, "program_active_streams", activeProgramId), {
            current_message: msgObj
        }, { merge: true });

        // Registrar para el capítulo
        publishedMessages.push({
            texto: text,
            emisor: myName,
            inicio_ms: msgObj.inicio_ms,
            duracion_ms: totalMs || 0,
            permanente: permanent,
            minuto: Math.floor((Date.now() - recStartTime) / 60000)
        });

        currentSongText.value = '';
        log(`📢 Mensaje publicado${permanent ? ' (permanente)' : ' con timer'}: "${text}"`);
    } catch (e) {
        log("Error al publicar mensaje: " + e.message, "error");
    }
}

async function clearActiveMessage() {
    if (msgTimerInterval) clearInterval(msgTimerInterval);
    msgTimerInterval = null;
    msgActive = false;
    activeMsgBanner.classList.remove('visible');

    // Si era permanente, guardar la duración real
    if (msgIsPermanent && recStartTime) {
        const duracion = Date.now() - msgStartMs;
        const lastMsg = publishedMessages[publishedMessages.length - 1];
        if (lastMsg && lastMsg.permanente) lastMsg.duracion_ms = duracion;
    }

    if (activeProgramId) {
        await setDoc(doc(db, "program_active_streams", activeProgramId), {
            current_message: null
        }, { merge: true }).catch(() => { });
    }
}

function renderActiveMessage(msg) {
    if (!msg) return;
    msgActive = true;
    msgIsPermanent = msg.permanent;
    msgStartMs = msg.inicio_ms;

    activeMsgBanner.classList.add('visible');
    activeMsgTimer.className = `active-msg-timer${msg.permanent ? ' permanent' : ''}`;
    activeMsgLabel.textContent = msg.permanent ? '📌 Mensaje Permanente' : '⏱ Mensaje Activo';

    if (msgTimerInterval) clearInterval(msgTimerInterval);

    if (msg.permanent) {
        msgTimerInterval = setInterval(() => {
            const elapsed = Date.now() - msg.inicio_ms;
            const m = Math.floor(elapsed / 60000);
            const s = Math.floor((elapsed % 60000) / 1000);
            activeMsgTimer.innerText = `+${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        }, 1000);
    } else {
        msgTimerInterval = setInterval(() => {
            const remaining = msg.expiresAt - Date.now();
            if (remaining <= 0) {
                clearInterval(msgTimerInterval);
                hideActiveMessage();
                setDoc(doc(db, "program_active_streams", activeProgramId), { current_message: null }, { merge: true }).catch(() => { });
            } else {
                const m = Math.floor(remaining / 60000);
                const s = Math.floor((remaining % 60000) / 1000);
                activeMsgTimer.innerText = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
            }
        }, 1000);
    }

    // Añadir al historial local
    renderMessageHistory(currentRoom.messages_history || []);
}

function hideActiveMessage() {
    if (msgTimerInterval) clearInterval(msgTimerInterval);
    msgTimerInterval = null;
    activeMsgBanner.classList.remove('visible');
}

function renderMessageHistory(history) {
    if (!history || history.length === 0) {
        messagesHistory.innerHTML = '<div style="text-align: center; color: var(--text-muted); font-size: 0.78rem; padding: 12px 0; opacity: 0.7;">Sin mensajes publicados aún</div>';
        return;
    }
    messagesHistory.innerHTML = history.map(m => `
        <div class="msg-history-item">
            <div class="msg-history-text">${m.text}</div>
            <div class="msg-history-meta">${m.emisor} · ${m.permanent ? '📌' : formatMs(m.duracion_ms || 0)}</div>
        </div>
    `).join('');
    messagesHistory.scrollTop = messagesHistory.scrollHeight;
}

function formatMs(ms) {
    const m = Math.floor(ms / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// ============================================================
// AUTH — FLUJO DE ENTRADA
// ============================================================
onAuthStateChanged(auth, async (user) => {
    const roomSession = loadRoomGuestSession();
    if (roomSession) {
        await initAsRoomGuest(roomSession);
        return;
    }

    if (!user) {
        window.location.href = 'index.html';
        return;
    }

    myUser = user;

    // Verificar si es administrador
    const isDefaultAdmin = user.email === 'alexgess19@gmail.com';
    let isAdmin = isDefaultAdmin;
    if (!isDefaultAdmin) {
        try {
            const adminKey = user.email.replace(/[@.]/g, '_');
            const adminDoc = await getDoc(doc(db, "admins", adminKey));
            isAdmin = adminDoc.exists();
        } catch (_) { }
    }
    if (isAdmin) adminPanelBtn.style.display = 'inline-block';

    // Verificar si es un invitado telemático
    const guestCheck = await checkIfTelematicGuest(user.uid);
    if (guestCheck) {
        isGuestTelematico = true;
        activeProgramId = guestCheck.programId;
        myUid = user.uid;
        myName = guestCheck.nombre;
        myLocutorId = user.uid;
        invitadoPor = guestCheck.invitado_por;
        await joinInvitadoSala(guestCheck);
        return;
    }

    // Buscar programa activo para el locutor
    await detectActiveProgram(user);
});

async function checkIfTelematicGuest(uid) {
    // Buscar en todos los programas activos si este UID es un invitado telemático
    try {
        const snapshot = await getDocs(collection(db, "program_active_streams"));
        for (const progDoc of snapshot.docs) {
            const locSnap = await getDoc(doc(db, "program_active_streams", progDoc.id, "broadcasters", uid));
            if (locSnap.exists() && locSnap.data().es_telematico) {
                return { programId: progDoc.id, ...locSnap.data() };
            }
        }
    } catch (_) { }
    return null;
}

async function initAsRoomGuest(session) {
    isRoomGuestSession = true;
    isGuestTelematico = true;
    esInvitadoSala = true;
    activeProgramId = session.programId;
    myUid = session.guestId;
    myLocutorId = session.guestId;
    myName = session.nombre;
    invitadoPor = session.invitado_por;
    myUser = null;
    myCanTransmit = true;

    try {
        const snap = await getDocs(collection(db, 'programas'));
        allProgramsList = [];
        snap.forEach((d) => allProgramsList.push({ id: d.id, ...d.data() }));
    } catch (_) {}

    await joinInvitadoSala({
        programId: session.programId,
        nombre: session.nombre,
        invitado_por: session.invitado_por
    });
}

async function joinInvitadoSala(guestData) {
    esInvitadoSala = true;
    isGuestTelematico = true;
    try {
        const progDoc = await getDoc(doc(db, 'programas', activeProgramId));
        activeProgramTitle = progDoc.exists() ? progDoc.data().titulo : 'Programa';
    } catch (_) {
        activeProgramTitle = 'Programa';
    }
    headerProgramName.textContent = `📡 ${guestData.nombre} — ${activeProgramTitle}`;

    applyInvitadoModeUI();
    log(`Bienvenido/a, ${guestData.nombre}. Vista de invitado: sala, micrófono y chat.`, 'success');

    ensureMonitorPlayback();
    await refreshHeadphoneOutputSelector();

    await subscribeToSala(activeProgramId);
    subscribeToChat(activeProgramId);
    initPeer();

    if (navigator.mediaDevices?.addEventListener && !deviceChangeListenerAttached) {
        deviceChangeListenerAttached = true;
        navigator.mediaDevices.addEventListener('devicechange', scheduleRefreshAudioSelectors);
    }
}

function canUserEnterStudio(email) {
    return getLocutorOccurrences(allProgramsList, email, new Date()).length > 0;
}

function refreshScheduleState(email) {
    const now = new Date();
    const chapter = getChapterTargetOccurrence(allProgramsList, now);
    stationOnAirOccurrence = chapter.onAir;
    stationNextOccurrence = chapter.next;
    chapterTargetOccurrence = chapter.occurrence;
    myStudioState = getLocutorStudioState(allProgramsList, email, now);
    myCanTransmit = myStudioState.canTransmit;

    salaOnAirProgramId = stationOnAirOccurrence?.id || null;
    const inPreShow = chapter.next && isInPreShowWindow(now, chapter.next);
    salaNextProgramId = inPreShow ? chapter.next.id : null;

    const locCtx = getLocutorChapterContext(allProgramsList, email, now);
    myBroadcastProgramId = locCtx.broadcastProgramId;
    myCapituloEditProgramId = locCtx.editProgramId;
    amIInCurrentProgram = !!locCtx.liveMine;
    amIInNextProgram = !!locCtx.nextWaiting;

    // Limpiar avisos de cierre si cambió la ocurrencia activa
    const currentLiveKey = myStudioState?.liveMine
        ? `${myStudioState.liveMine.id}_${myStudioState.liveMine.startMs}`
        : null;
    if (currentLiveKey !== outroWarningsLiveId) {
        outroWarningsFired.clear();
        outroWarningsLiveId = currentLiveKey;
    }

    return chapter;
}

/**
 * Detiene micrófonos, música y grabación de forma automática (sin diálogo de confirmación).
 * Usado al finalizar el bloque por tiempo o al hacer transición de programa.
 * @param {boolean} keepMicMusic  - Si true, conserva micrófonos y música (caso transición).
 */
async function autoEndBroadcastStream(keepMicMusic = false) {
    if (!keepMicMusic) {
        // Apagar todos los micrófonos activos
        for (const [locutorId] of localStreams) {
            await stopMicStream(locutorId);
        }
        // Detener música DJ si está activa
        if (isMusicActive && broadcastBtn) {
            broadcastBtn.click();
        }
    }

    // Siempre guardar la grabación si hay una activa (sólo el host graba)
    if (isHost && mediaRecorder && mediaRecorder.state !== 'inactive') {
        const portadaInput = document.getElementById('capitulo-portada-input');
        if (portadaInput?.files[0] && !portadaUrl) {
            try {
                log('☁️ Subiendo portada antes del cierre automático…');
                portadaUrl = await uploadPortadaImage(portadaInput.files[0]);
            } catch (e) {
                log('Error al subir portada: ' + e.message, 'error');
            }
        }
        await stopRoomRecording();
    }
}

async function handoffToNextProgramAfterLive(endedProgramId = null) {
    if (!myUser?.email) return;
    const endedId = endedProgramId || myStudioState?.liveMine?.id;
    refreshScheduleState(myUser.email);
    const nextId = myBroadcastProgramId;
    const differentProgram = endedId && nextId && endedId !== nextId;
    if (endedId) await removeMyBroadcasterFromProgram(endedId);
    if (nextId && nextId !== activeProgramId) {
        await ensureChapterRoom(nextId, myUser);
    }
    stopCapituloPrepSubscription();
    subscribeToScheduleSala(salaOnAirProgramId, salaNextProgramId);
    applyCapituloPanelForContext();
    const nextProg = allProgramsList.find((p) => p.id === nextId);
    const label = formatProgramScheduleLabel(nextProg);
    if (differentProgram) {
        showToast(
            `«${label}» al aire — capítulo ${capituloNumero} (programa distinto, no es continuación del anterior).`,
            'success'
        );
    } else {
        showToast('Tu programa está al aire. Revisa portada y nombre del capítulo.', 'success');
    }
}

// Avisos de fin de bloque + apagado automático
function checkOutroWarnings() {
    if (!amIInCurrentProgram || !myStudioState?.liveMine) return;
    const msLeft = myStudioState.liveMine.endMs - Date.now();
    const minLeft = Math.floor(msLeft / 60000);
    const isTransitioning = !!(
        amIInNextProgram
        && amIInCurrentProgram
        && myStudioState?.waitingNext?.id
        && myStudioState?.liveMine?.id
        && myStudioState.waitingNext.id !== myStudioState.liveMine.id
    );

    if (minLeft <= 1 && !outroWarningsFired.has('1')) {
        outroWarningsFired.add('1');
        showToast('⏰ Te queda 1 minuto para finalizar la transmisión.', 'warn');
        log('⏰ Te queda 1 minuto para finalizar tu bloque.', 'info');
        if (isTransitioning) {
            log('Después inicia tu siguiente programa; puedes seguir configurándolo en el panel.', 'info');
        }
    } else if (minLeft <= 5 && !outroWarningsFired.has('5')) {
        outroWarningsFired.add('5');
        showToast('⏰ Te quedan 5 minutos para finalizar la transmisión.', 'info');
        log('⏰ Te quedan 5 minutos para finalizar tu bloque.', 'info');
    } else if (minLeft <= 15 && !outroWarningsFired.has('15')) {
        outroWarningsFired.add('15');
        showToast('⏰ Te quedan 15 minutos para finalizar la transmisión.', 'info');
    }

    if (msLeft <= 0 && !outroWarningsFired.has('end')) {
        outroWarningsFired.add('end');
        if (isTransitioning) {
            showToast('🔄 Finalizando tu bloque e iniciando el siguiente programa…', 'info');
            log('Transición: guardando capítulo del programa actual.', 'info');
            const endedProgramId = myStudioState.liveMine.id;
            void autoEndBroadcastStream(true).then(() => handoffToNextProgramAfterLive(endedProgramId));
        } else {
            showToast('⏰ Bloque finalizado. Cerrando transmisión…', 'warn');
            log('Bloque finalizado: cerrando micrófonos, música y grabación.', 'info');
            const endedProgramId = myStudioState.liveMine.id;
            void autoEndBroadcastStream(false).then(async () => {
                await removeMyBroadcasterFromProgram(endedProgramId);
                showToast('Tu bloque terminó. Has salido de la transmisión.', 'info');
                log('✅ Capítulo guardado. Has salido de la sala de este programa.', 'success');
            });
        }
    }
}

function applyScheduleUI(chapter) {
    const onAirTitle = stationOnAirOccurrence?.prog?.titulo;
    const nextTitle = stationNextOccurrence?.prog?.titulo;

    if (scheduleOnAirLabel) {
        scheduleOnAirLabel.textContent = onAirTitle
            ? `${onAirTitle} (${stationOnAirOccurrence.prog.inicio} – ${stationOnAirOccurrence.prog.fin})`
            : 'Sin programa en emisión';
    }
    if (scheduleNextRow && scheduleNextLabel) {
        const showNext = Boolean(salaNextProgramId && nextTitle);
        scheduleNextRow.hidden = !showNext;
        if (showNext) {
            scheduleNextLabel.textContent = `${nextTitle} (${stationNextOccurrence.prog.inicio} – ${stationNextOccurrence.prog.fin})`;
        }
    }

    if (headerProgramName) {
        const liveLabel = myStudioState?.liveMine?.prog
            ? formatProgramScheduleLabel(myStudioState.liveMine.prog)
            : null;
        const nextLabel = myStudioState?.waitingNext?.prog
            ? formatProgramScheduleLabel(myStudioState.waitingNext.prog)
            : null;
        if (amIInCurrentProgram && amIInNextProgram && liveLabel && nextLabel) {
            headerProgramName.textContent = `🎙️ ${liveLabel} · Preparando: ${nextLabel}`;
            activeProgramTitle = liveLabel;
        } else if (amIInNextProgram && !amIInCurrentProgram && nextLabel) {
            headerProgramName.textContent = `🎙️ Preparando: ${nextLabel}`;
            activeProgramTitle = nextLabel;
        } else if (amIInCurrentProgram && liveLabel) {
            headerProgramName.textContent = `🎙️ ${liveLabel}`;
            activeProgramTitle = liveLabel;
        } else {
            const configTitle = chapterTargetOccurrence?.prog?.titulo || onAirTitle || 'Programa';
            headerProgramName.textContent = chapter?.mode === 'next'
                ? `🎙️ Preparando: ${configTitle}`
                : `🎙️ ${configTitle}`;
            activeProgramTitle = configTitle;
        }
    }

    if (!myCanTransmit && myStudioState?.waitingNext) {
        const w = myStudioState.waitingNext;
        log(
            `En espera de «${w.prog.titulo}» (${w.prog.inicio}). Puedes preparar el capítulo; el micrófono se habilita al iniciar tu bloque.`,
            'info'
        );
    }
}

async function registerBroadcasterPresence(programId, user) {
    if (!programId || !myUid) return;
    const roomSnap = await getDoc(doc(db, 'program_active_streams', programId));
    const roomData = roomSnap.exists() ? roomSnap.data() : null;
    const hostHere = !roomData?.host_uid;
    await setDoc(doc(db, 'program_active_streams', programId, 'broadcasters', myUid), {
        uid: myUid,
        nombre: myName,
        email: user.email,
        es_invitado: false,
        es_telematico: false,
        is_host: hostHere,
        mic_activo: micStates.get(myUid) || false,
        roles: [],
        peer_id: myPeer?.id || '',
        joined_at: serverTimestamp()
    }, { merge: true });
}

async function ensureChapterRoom(programId, user) {
    if (!programId || programId === activeProgramId) return;
    const previousProgramId = activeProgramId;
    const prog = allProgramsList.find((p) => p.id === programId);
    const label = formatProgramScheduleLabel(prog);
    log(`Sala de «${label}» — capítulo nuevo para este programa.`, 'info');
    activeProgramId = programId;
    const switchingProgram = previousProgramId && previousProgramId !== programId;
    const nextCapituloNumero = await resolveCapituloNumeroForProgram(programId, { previousProgramId });
    const roomSnap = await getDoc(doc(db, 'program_active_streams', programId));
    const roomData = switchingProgram ? null : (roomSnap.exists() ? roomSnap.data() : null);
    await applyCapituloContext(programId, nextCapituloNumero, roomData);
    await registerBroadcasterPresence(programId, user);
    if (locutoresUnsub) locutoresUnsub();
    if (roomUnsub) roomUnsub();
    subscribeToSala(programId);
}

async function applyAutoChapterNameIfNeeded() {
    const nameProgramId = getCapituloSaveProgramId();
    if (!capituloNombre || capituloNombreManual || capituloFormLocked || !nameProgramId) return;
    if ((capituloNombre.value || '').trim() && hasCapituloDraftData({
        capitulo_nombre: capituloNombre.value,
        capitulo_descripcion: document.getElementById('capitulo-desc-input')?.value,
        capitulo_imagen_url: portadaUrl
    })) return;
    const prog = allProgramsList.find((p) => p.id === nameProgramId);
    if (!prog) return;
    if (!shouldApplyDefaultChapterName({
        programs: allProgramsList,
        programId: nameProgramId,
        currentName: capituloNombre.value,
        userEditedManually: capituloNombreManual
    })) return;

    const nombre = defaultChapterName(prog.titulo || activeProgramTitle, capituloNumero);
    capituloNombre.value = nombre;
    await saveCapituloDraft();
    log(`Capítulo renombrado automáticamente: "${nombre}"`, 'info');
}

async function tickSchedule(user) {
    if (!allProgramsList.length || !user?.email) return;
    const prevChapterId = chapterTargetOccurrence?.id;
    const chapter = refreshScheduleState(user.email);
    applyScheduleUI(chapter);
    await applyAutoChapterNameIfNeeded();

    const broadcastId = myBroadcastProgramId;

    if (broadcastId && broadcastId !== activeProgramId) {
        if (isHost && mediaRecorder && mediaRecorder.state !== 'inactive') {
            log('Cambio de programa detectado: guardando grabación actual antes de transición…', 'info');
            await autoEndBroadcastStream(true);
        }
        await ensureChapterRoom(broadcastId, user);
    }

    await syncCapituloPrepSubscription();

    subscribeToScheduleSala(salaOnAirProgramId, salaNextProgramId);
    updateTransmitControlsUI();
    applyCapituloPanelForContext();
    checkOutroWarnings();
    updateHostMixGains();

    if (prevChapterId !== chapterTargetOccurrence?.id && myCanTransmit) {
        showToast('Tu bloque está al aire: micrófono habilitado.', 'success');
    }
}

function startScheduleTicker(user) {
    if (scheduleTickTimer) clearInterval(scheduleTickTimer);
    void tickSchedule(user);
    scheduleTickTimer = setInterval(() => { void tickSchedule(user); }, 15000);
}

async function enterStudioWithSchedule(user) {
    const email = normalizeEmail(user.email);
    refreshScheduleState(email);
    const activeId = myBroadcastProgramId;
    if (!activeId) return;

    applyScheduleUI(getChapterTargetOccurrence(allProgramsList, new Date()));
    log(`Estudio listo. ${myCanTransmit ? 'Puedes transmitir.' : 'Modo preparación (micrófono bloqueado).'}`, 'success');
    await createOrJoinRoom(activeId, user);
    if (salaOnAirProgramId && salaOnAirProgramId !== activeId
        && isEmailAuthorizedForProgram(
            allProgramsList.find((p) => p.id === salaOnAirProgramId) || {},
            email
        )) {
        await registerBroadcasterPresence(salaOnAirProgramId, user);
    }
    if (salaNextProgramId && salaNextProgramId !== activeId
        && isEmailAuthorizedForProgram(
            allProgramsList.find((p) => p.id === salaNextProgramId) || {},
            email
        )) {
        await registerBroadcasterPresence(salaNextProgramId, user);
    }
    if (myCapituloEditProgramId && myCapituloEditProgramId !== activeId
        && myCapituloEditProgramId !== salaOnAirProgramId
        && myCapituloEditProgramId !== salaNextProgramId) {
        const prepProg = allProgramsList.find((p) => p.id === myCapituloEditProgramId);
        if (prepProg && isEmailAuthorizedForProgram(prepProg, email)) {
            await registerBroadcasterPresence(myCapituloEditProgramId, user);
        }
    }
    await syncCapituloPrepSubscription();
    subscribeToScheduleSala(salaOnAirProgramId, salaNextProgramId);
    updateTransmitControlsUI();
    applyCapituloPanelForContext();
    startScheduleTicker(user);
}

// ============================================================
// PANEL DE CAPÍTULO DIFERENCIADO POR CONTEXTO DEL LOCUTOR
// ============================================================
let _lastContextNextProgramId = null;

function applyCapituloPanelForContext() {
    if (esInvitadoSala) return;

    const myNextId = myStudioState?.waitingNext?.id || null;
    const nextProg = allProgramsList.find((p) => p.id === myNextId);
    const liveProg = allProgramsList.find((p) => p.id === myStudioState?.liveMine?.id);
    const nextLabel = formatProgramScheduleLabel(nextProg);
    const liveLabel = formatProgramScheduleLabel(liveProg);

    if (!amIInCurrentProgram && !amIInNextProgram) {
        if (capituloSection) capituloSection.style.display = 'none';
        _lastContextNextProgramId = null;
        return;
    }

    if (capituloSection) capituloSection.style.display = 'block';

    if (amIInNextProgram) {
        if (capituloSection) capituloSection.classList.add('capitulo-panel--preparing-next');

        const portadaInput = document.getElementById('capitulo-portada-input');
        const descInput = document.getElementById('capitulo-desc-input');
        const needsSetup = chapterNeedsPreShowSetup({
            amIInNextProgram: true,
            inPreShow: true,
            capituloNombre: capituloNombre?.value,
            portadaUrl,
            portadaFile: portadaInput?.files?.[0],
            desc: descInput?.value
        });
        const hasSaved = hasCapituloDraftData({
            capitulo_nombre: capituloNombre?.value,
            capitulo_descripcion: descInput?.value,
            capitulo_imagen_url: portadaUrl,
            capitulo_tematicas: getCapituloTematicasPayload()
        });

        if (myNextId && myNextId !== _lastContextNextProgramId) {
            _lastContextNextProgramId = myNextId;
            void syncCapituloPrepSubscription();
        }

        if (hasSaved && !needsSetup) {
            setCapituloFormEditable(false, {
                reason: `Capítulo guardado para ${nextLabel}. Puedes expandir el panel para revisar los datos.`
            });
            setCapituloPanelCollapsed(true);
        } else {
            setCapituloFormEditable(true, {
                reason: amIInCurrentProgram && amIInNextProgram
                    ? `Prepara el capítulo de ${nextLabel}. Tu bloque al aire (${liveLabel}) permanece bloqueado.`
                    : `Prepara el capítulo de tu próxima emisión: ${nextLabel}.`
            });
            setCapituloPanelCollapsed(false);
        }

        if (headerProgramName) {
            headerProgramName.textContent = amIInCurrentProgram && liveLabel
                ? `🎙️ ${liveLabel} · Preparando: ${nextLabel}`
                : `🎙️ Preparando: ${nextLabel}`;
        }
    } else if (amIInCurrentProgram) {
        if (capituloSection) capituloSection.classList.remove('capitulo-panel--preparing-next');
        _lastContextNextProgramId = null;

        setCapituloFormEditable(false, {
            reason: `Programa al aire: ${liveLabel}. La configuración del capítulo está bloqueada (solo lectura).`
        });
        setCapituloPanelCollapsed(false);

        if (headerProgramName && liveLabel) {
            headerProgramName.textContent = `🎙️ ${liveLabel}`;
        }
    }

    updateCapituloIndicator();
}

function resetCapituloFormUI() {
    if (capituloNombre) capituloNombre.value = '';
    portadaUrl = null;
    const descInput   = document.getElementById('capitulo-desc-input');
    const portadaWrap = document.getElementById('portada-preview-wrap');
    const portadaImg  = document.getElementById('portada-preview-img');
    const portadaPH   = document.getElementById('image-placeholder');
    const portadaInp  = document.getElementById('capitulo-portada-input');
    if (descInput)  descInput.value = '';
    if (portadaWrap) portadaWrap.style.display = 'none';
    if (portadaImg)  portadaImg.src = '';
    if (portadaPH)   portadaPH.style.display = 'flex';
    if (portadaInp)  portadaInp.value = '';
    selectedCapituloTematicas = [];
    capituloTematicasDirty = false;
    renderCapituloTematicaSelect();
    renderCapituloTematicasSelected();
    log('📋 Formulario listo para el nuevo programa.', 'info');
}

// ============================================================
// SHOW GIRATORIO — CONTROL DE GAIN EN LA MEZCLA DEL HOST
// ============================================================
function updateHostMixGains() {
    if (!isHost) return;
    gainNodes.forEach((_gainNode, locutorId) => {
        applyLocutorMixGain(locutorId, { rampSec: 0.1 });
    });
    updateMonitorTapGains();
}

function updateTransmitControlsUI() {
    if (broadcastBtn) {
        const hasDevice = deviceSelect?.value;
        // El botón de música siempre disponible si hay dispositivo.
        // La restricción de audio se gestiona en updateHostMixGains (show giratorio).
        broadcastBtn.disabled = !hasDevice;
        broadcastBtn.removeAttribute('title');
    }
}

async function detectActiveProgram(user) {
    const userEmail = normalizeEmail(user.email);
    log(`Buscando programa activo para ${userEmail || user.uid}...`);
    try {
        const snapshot = await getDocs(collection(db, "programas"));
        allProgramsList = [];
        snapshot.forEach((d) => allProgramsList.push({ id: d.id, ...d.data() }));

        if (!canUserEnterStudio(userEmail)) {
            log('No tienes programas en la grilla con este correo de login.', 'error');
            if (broadcastBtn) {
                broadcastBtn.disabled = true;
                broadcastBtn.textContent = 'Sin programa activo';
            }
            return;
        }

        await enterStudioWithSchedule(user);
    } catch (e) {
        log('Error al buscar programa: ' + e.message, 'error');
    }
}

// ============================================================
// BOTÓN IR AL AIRE (host only)
// ============================================================
if (goOnAirBtn) {
    goOnAirBtn.addEventListener('click', async () => {
        if (!isHost) return;
        if (isOnAir) {
            // Salir del aire
            if (!confirm('¿Finalizar la transmisión en vivo y volver al Auto-DJ?')) return;
            await setOnAir(false);
            // Si hay grabación activa, finalizarla también
            if (mediaRecorder && mediaRecorder.state !== 'inactive') {
                await stopRoomRecording();
            }
        } else {
            // Ir al aire
            if (!capituloNombre?.value.trim()) {
                showToast('Escribe el nombre del capítulo antes de salir al aire.', 'error');
                if (capituloSection) {
                    capituloSection.style.display = 'block';
                    setCapituloPanelCollapsed(false);
                }
                return;
            }
            await setOnAir(true);
            // Iniciar grabación si no hay una activa
            if (isHost && !mediaRecorder) {
                await startRoomRecording();
            }
        }
    });
}

if (capituloNombre) {
    capituloNombre.addEventListener('input', () => {
        capituloNombreManual = true;
    });
}

capituloToggleBtn?.addEventListener('click', () => {
    if (!capituloSection) return;
    setCapituloPanelCollapsed(!capituloSection.classList.contains('is-collapsed'));
});

capituloDialogCancel?.addEventListener('click', () => hideCapituloSaveDialog());

capituloDialogConfirm?.addEventListener('click', () => confirmAndSaveCapitulo());

// Guardar datos del capítulo (solo host): primero confirmación, luego carga
capituloSaveBtn?.addEventListener('click', () => showCapituloConfirmDialog());

// ============================================================
// LOGOUT
// ============================================================
logoutBtn.addEventListener('click', async () => {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        if (!confirm("Tienes una grabación activa. ¿Seguro que deseas salir? El capítulo se guardará.")) return;
        await stopRoomRecording();
    }
    if (studioAudioClient) {
        studioAudioClient.disconnect();
        studioAudioClient = null;
    }
    await leaveRoom();
    if (isRoomGuestSession) {
        clearRoomGuestSession();
        window.location.href = 'invitado.html';
        return;
    }
    signOut(auth).then(() => window.location.href = "index.html").catch(() => window.location.href = "index.html");
});

async function leaveRoom() {
    if (scheduleTickTimer) {
        clearInterval(scheduleTickTimer);
        scheduleTickTimer = null;
    }
    if (roomUnsub) roomUnsub();
    if (locutoresUnsub) locutoresUnsub();
    stopCapituloPrepSubscription();
    unsubscribeScheduleSala();
    if (chatUnsub) chatUnsub();
    if (chatNotifyUnsub) chatNotifyUnsub();
    chatNotifyUnsub = null;
    chatNotifications = [];
    clearPendingChatReply();
    if (activeProgramId && myLocutorId && !isRoomGuestSession) {
        await deleteDoc(doc(db, 'program_active_streams', activeProgramId, 'broadcasters', myLocutorId)).catch(() => {});
        if (isHost) {
            // Dejar la sala intacta (grabación y transmisión activas si lo estaban),
            // solo liberar el host_uid para que otro locutor lo tome
            await setDoc(doc(db, "program_active_streams", activeProgramId), {
                host_uid: null
            }, { merge: true }).catch(() => { });
        }
    }
    // Cerrar peer
    if (myPeer) { myPeer.destroy(); myPeer = null; }
    // Detener streams locales
    localStreams.forEach(s => s.getTracks().forEach(t => t.stop()));
    localStreams.clear();
    stopLocutorVuMonitor();
    unsubscribeAllRoomMutes();
}

// ============================================================
// CHAT COLAPSABLE (MÓVIL / TABLET)
// ============================================================
function isStudioCompactLayout() {
    const device = document.documentElement.dataset.device;
    return device === 'mobile' || device === 'tablet';
}

function setStudioChatMinimized(minimized, persist = true) {
    if (!chatCardEl) return;
    
    chatCardEl.classList.toggle('is-chat-minimized', minimized);
    transmisorAppEl?.classList.toggle('is-studio-chat-minimized', minimized);
    
    if (studioChatToggleBtn) {
        studioChatToggleBtn.setAttribute('aria-expanded', String(!minimized));
        studioChatToggleBtn.title = minimized ? 'Mostrar chat' : 'Ocultar chat';
        const label = studioChatToggleBtn.querySelector('.studio-chat-toggle-label');
        if (label) label.textContent = minimized ? 'Chat' : 'Ocultar';
    }

    const floatingBtn = document.getElementById('show-chat-floating-btn');
    if (floatingBtn) {
        floatingBtn.style.display = minimized ? 'flex' : 'none';
    }

    if (persist) {
        try {
            sessionStorage.setItem(STUDIO_CHAT_MINIMIZED_KEY, minimized ? '1' : '0');
        } catch (_) { /* ignore */ }
    }
}

function initStudioChatToggle() {
    if (!studioChatToggleBtn || !chatCardEl) return;

    let saved = null;
    try {
        saved = sessionStorage.getItem(STUDIO_CHAT_MINIMIZED_KEY);
    } catch (_) { /* ignore */ }

    if (saved === '1') setStudioChatMinimized(true, false);
    else if (saved === '0') setStudioChatMinimized(false, false);
    else if (isStudioCompactLayout()) setStudioChatMinimized(true, false);

    studioChatToggleBtn.addEventListener('click', () => {
        const willMinimize = !chatCardEl.classList.contains('is-chat-minimized');
        setStudioChatMinimized(willMinimize);
    });

    const floatingBtn = document.getElementById('show-chat-floating-btn');
    if (floatingBtn) {
        floatingBtn.addEventListener('click', () => {
            setStudioChatMinimized(false);
        });
    }
}

initStudioChatToggle();

initDeviceDetector((device) => {
    applyPresenceLayoutMode(document.getElementById('studio-chat-presence-wrap'));
    if (device === 'desktop') {
        setStudioChatMinimized(false, false);
    } else {
        let saved = null;
        try {
            saved = sessionStorage.getItem(STUDIO_CHAT_MINIMIZED_KEY);
        } catch (_) { /* ignore */ }
        if (saved === null) setStudioChatMinimized(true, false);
    }
});

// ============================================================
// INICIALIZACIÓN DEL CANVAS
// ============================================================
window.addEventListener('load', () => {
    initCapituloTematicasUI();

    canvas.width = canvas.offsetWidth;
    canvas.height = canvas.offsetHeight;
    // Dibujar idle
    canvasCtx.fillStyle = '#080710';
    canvasCtx.fillRect(0, 0, canvas.width, canvas.height);

    // ── Portada del capítulo ──────────────────────────────────
    const portadaInput = document.getElementById('capitulo-portada-input');
    const portadaPreviewWrap = document.getElementById('portada-preview-wrap');
    const portadaPreviewImg = document.getElementById('portada-preview-img');
    const portadaRemoveBtn = document.getElementById('portada-remove-btn');
    const imageUploadZone = document.getElementById('image-upload-zone');
    const imagePlaceholder = document.getElementById('image-placeholder');

    if (imageUploadZone && portadaInput) {
        imageUploadZone.addEventListener('click', (e) => {
            if (e.target !== portadaRemoveBtn && e.target !== portadaPreviewImg) {
                portadaInput.click();
            }
        });

        imageUploadZone.addEventListener('dragover', (e) => {
            e.preventDefault();
            imageUploadZone.classList.add('dragover');
        });

        imageUploadZone.addEventListener('dragleave', () => {
            imageUploadZone.classList.remove('dragover');
        });

        imageUploadZone.addEventListener('drop', (e) => {
            e.preventDefault();
            imageUploadZone.classList.remove('dragover');
            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                portadaInput.files = e.dataTransfer.files;
                portadaInput.dispatchEvent(new Event('change'));
            }
        });
    }

    if (portadaInput) {
        portadaInput.addEventListener('change', () => {
            const file = portadaInput.files[0];
            if (!file) return;
            portadaFile = file;
            portadaUrl = null; // Resetear URL al cambiar archivo
            const reader = new FileReader();
            reader.onload = (e) => {
                portadaPreviewImg.src = e.target.result;
                portadaPreviewWrap.style.display = 'block';
                if (imagePlaceholder) imagePlaceholder.style.display = 'none';
            };
            reader.readAsDataURL(file);
        });
    }

    if (portadaRemoveBtn) {
        portadaRemoveBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            portadaFile = null;
            portadaUrl = null;
            if (portadaInput) portadaInput.value = '';
            if (portadaPreviewImg) portadaPreviewImg.src = '';
            if (portadaPreviewWrap) portadaPreviewWrap.style.display = 'none';
            if (imagePlaceholder) imagePlaceholder.style.display = 'flex';
        });
    }
});

window.addEventListener('beforeunload', async () => {
    if (studioAudioClient) {
        studioAudioClient.disconnect();
        studioAudioClient = null;
    }
    await leaveRoom();
});

// ============================================================
// NETWORK STATUS ALERTS
// ============================================================
window.addEventListener('offline', () => {
    const banner = document.getElementById('network-status-banner');
    if (banner) banner.style.display = 'flex';
    if (typeof showToast === 'function') {
        showToast('Se ha perdido la conexión a internet.', 'error');
    }
});

window.addEventListener('online', () => {
    const banner = document.getElementById('network-status-banner');
    if (banner) banner.style.display = 'none';
    if (typeof showToast === 'function') {
        showToast('Conexión a internet restaurada.', 'success');
    }
});