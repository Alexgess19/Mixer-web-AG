import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app-check.js";
import {
    getAuth,
    signInWithEmailAndPassword,
    signOut,
    onAuthStateChanged,
    sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import {
    getFirestore,
    collection,
    setDoc,
    getDoc,
    doc,
    getDocs,
    deleteDoc,
    onSnapshot,
    query,
    orderBy,
    limit
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import {
    getStorage,
    ref,
    uploadBytesResumable,
    getDownloadURL,
    deleteObject
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-storage.js";
import {
    getFunctions,
    httpsCallable
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-functions.js";
import {
    buildRouteOrderedPrograms,
    formatOccurrenceTimeRange,
    getStationOnAirOccurrence
} from './scheduleRoute.js';

// Cloudflare R2 — subida nativa con Web Crypto (sin CDN externo)
import { uploadToR2 } from './r2Uploader.js';


// ============================================================
// CONFIGURACIÓN DE FIREBASE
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

// Habilitar token de depuración para localhost (Evita error 400)
if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
// Debug token fijo para evitar errores de Firebase App Check en entorno local
self.FIREBASE_APPCHECK_DEBUG_TOKEN = "86e85988-3f3d-4a73-a0fa-3b3461e1ab59";
}

const app = initializeApp(firebaseConfig);
const appCheck = initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider('6LfYdQMtAAAAAC-eKqejf7LtLh7Zft5bhsFiJH6T'),
    isTokenAutoRefreshEnabled: true
});
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);
const functions = getFunctions(app);

// UID del administrador predeterminado (no se puede eliminar)
const DEFAULT_ADMIN_EMAIL = "alexgess19@gmail.com";

// Elementos de la UI
const loginContainer = document.getElementById('login-container');
const adminLayout = document.getElementById('admin-layout');
const musicLayout = document.getElementById('music-layout');
const loginForm = document.getElementById('login-form');
const loginEmail = document.getElementById('login-email');
const loginPassword = document.getElementById('login-password');
const loginErrorMsg = document.getElementById('login-error-msg');
const adminNavMenu = document.getElementById('admin-nav-menu');
const adminNavMenuBtn = document.getElementById('admin-nav-menu-btn');
const adminNavMenuDropdown = document.getElementById('admin-nav-menu-dropdown');
const adminNavLogoutBtn = document.getElementById('admin-nav-logout-btn');

let adminNavMenuOpen = false;

function setAdminNavMenuOpen(open) {
    adminNavMenuOpen = open;
    if (!adminNavMenuBtn || !adminNavMenuDropdown) return;
    adminNavMenuBtn.setAttribute('aria-expanded', String(open));
    adminNavMenuDropdown.hidden = !open;
}

function closeAdminNavMenu() {
    setAdminNavMenuOpen(false);
}

adminNavMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setAdminNavMenuOpen(!adminNavMenuOpen);
});

document.addEventListener('click', (e) => {
    if (!adminNavMenuOpen) return;
    if (adminNavMenu?.contains(e.target)) return;
    closeAdminNavMenu();
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAdminNavMenu();
});
const manageAdminsBtn = document.getElementById('manage-admins-btn');
const forgotPasswordBtn = document.getElementById('forgot-password-btn');
const recoverySuccessMsg = document.getElementById('recovery-success-msg');

const programForm = document.getElementById('program-form');
const progTitle = document.getElementById('prog-title-input');

const progType = document.getElementById('prog-type-select');
const progStart = document.getElementById('prog-start-input');
const progEnd = document.getElementById('prog-end-input');
const recurrenceType = document.getElementById('recurrence-type');
const recurrenceIntervalGroup = document.getElementById('recurrence-interval-group');
const recurrenceInterval = document.getElementById('recurrence-interval');
const recurrenceDaysGroup = document.getElementById('recurrence-days-group');
const recurrenceDateGroup = document.getElementById('recurrence-date-group');
const recurrenceDate = document.getElementById('recurrence-date');
const locutoresContainer = document.getElementById('locutores-inputs');
const addLocutorBtn = document.getElementById('add-locutor-btn');
const progImage = document.getElementById('prog-image-input');
const imageUploadZone = document.getElementById('image-upload-zone');
const imagePlaceholder = document.getElementById('image-placeholder');
const imagePreviewWrap = document.getElementById('image-preview-wrap');
const imagePreviewImg = document.getElementById('image-preview-img');
const imageClearBtn = document.getElementById('image-clear-btn');
const uploadProgressBar = document.getElementById('upload-progress-bar');

// --- Elementos de Configuración Musical ---
const adminTopTabs = document.getElementById('admin-top-tabs');
const tabBtnGrid = document.getElementById('tab-btn-grid');
const tabBtnMusic = document.getElementById('tab-btn-music');
const musicUploadForm = document.getElementById('music-upload-form');
const musicFileInput = document.getElementById('music-file-input');
const btnUploadMusic = document.getElementById('btn-upload-music');
const musicListContainer = document.getElementById('music-list-container');
const musicListLoading = document.getElementById('music-list-loading');
const musicListEmpty = document.getElementById('music-list-empty');
const musicGroupingSelect = document.getElementById('music-grouping-select');

// --- Lógica de Pestañas ---
tabBtnGrid?.addEventListener('click', () => {
    tabBtnGrid.classList.add('active');
    tabBtnMusic?.classList.remove('active');
    adminLayout.style.display = 'grid';
    if (musicLayout) musicLayout.style.display = 'none';
});

tabBtnMusic?.addEventListener('click', () => {
    tabBtnMusic.classList.add('active');
    tabBtnGrid?.classList.remove('active');
    if (musicLayout) musicLayout.style.display = 'grid';
    adminLayout.style.display = 'none';
});

// --- Lógica de carga de imagen ---
function showImagePreview(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
        imagePreviewImg.src = e.target.result;
        imagePlaceholder.style.display = 'none';
        imagePreviewWrap.style.display = 'block';
    };
    reader.readAsDataURL(file);
}

function clearImageSelection() {
    progImage.value = '';
    imagePreviewImg.src = '';
    imagePlaceholder.style.display = 'flex';
    imagePreviewWrap.style.display = 'none';
    uploadProgressBar.style.display = 'none';
    uploadProgressBar.style.width = '0%';
}

imageUploadZone.addEventListener('click', (e) => {
    if (!e.target.closest('.image-preview-clear')) progImage.click();
});
progImage.addEventListener('change', () => {
    if (progImage.files[0]) showImagePreview(progImage.files[0]);
});
imageClearBtn.addEventListener('click', (e) => { e.stopPropagation(); clearImageSelection(); });

// Drag & Drop
imageUploadZone.addEventListener('dragover', (e) => { e.preventDefault(); imageUploadZone.classList.add('dragover'); });
imageUploadZone.addEventListener('dragleave', () => imageUploadZone.classList.remove('dragover'));
imageUploadZone.addEventListener('drop', (e) => {
    e.preventDefault();
    imageUploadZone.classList.remove('dragover');
    const file = e.dataTransfer.files[0];
    if (file && file.type.startsWith('image/')) {
        // Inyectar en el input
        const dt = new DataTransfer();
        dt.items.add(file);
        progImage.files = dt.files;
        showImagePreview(file);
    }
});

// Función para subir imagen a Storage
function uploadImageToStorage(file, path) {
    return new Promise((resolve, reject) => {
        uploadProgressBar.style.display = 'block';
        uploadProgressBar.style.width = '0%';
        const storageRef = ref(storage, path);
        const uploadTask = uploadBytesResumable(storageRef, file);
        uploadTask.on('state_changed',
            (snapshot) => {
                const pct = (snapshot.bytesTransferred / snapshot.totalBytes) * 100;
                uploadProgressBar.style.width = pct + '%';
            },
            (err) => reject(err),
            async () => {
                const url = await getDownloadURL(uploadTask.snapshot.ref);
                resolve(url);
            }
        );
    });
}
const progDesc = document.getElementById('prog-desc-input');

const programsCount = document.getElementById('programs-count');
const programsDisplay = document.getElementById('programs-display');
const toastNotif = document.getElementById('toast-notif');
const programFormTitle = document.getElementById('program-form-title');
const programFormSubtitle = document.getElementById('program-form-subtitle');
const programFormCard = document.querySelector('#program-form')?.closest('.card');
const cancelEditBtn = document.getElementById('cancel-edit-btn');
const submitBtn = document.getElementById('submit-btn');
const submitBtnLabel = document.getElementById('submit-btn-label');

const SUBMIT_BTN_SAVE_HTML = `
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
        <polyline points="17 21 17 13 7 13 7 21"/>
        <polyline points="7 3 7 8 15 8"/>
    </svg>
    <span id="submit-btn-label">Guardar Programa en la Grilla</span>
`;

const SUBMIT_BTN_UPDATE_HTML = `
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
        <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
    </svg>
    <span id="submit-btn-label">Guardar cambios en la Grilla</span>
`;

// Elementos del Modal de Métricas
const viewMetricsBtn = document.getElementById('view-metrics-btn');
const metricsModalOverlay = document.getElementById('metrics-modal-overlay');
const closeMetricsModalBtn = document.getElementById('close-metrics-modal-btn');
const metricsTable = document.getElementById('metrics-table');

// Elementos del Modal de Admins
const adminsModalOverlay = document.getElementById('admins-modal-overlay');
const closeAdminsModalBtn = document.getElementById('close-admins-modal-btn');
const adminsTable = document.getElementById('admins-table');
const toggleAddAdminForm = document.getElementById('toggle-add-admin-form');
const addAdminForm = document.getElementById('add-admin-form');
const cancelAddAdminBtn = document.getElementById('cancel-add-admin-btn');
const saveNewAdminBtn = document.getElementById('save-new-admin-btn');
const addAdminError = document.getElementById('add-admin-error');

// Elementos del diálogo de confirmación
const confirmDeleteOverlay = document.getElementById('confirm-delete-overlay');
const confirmDeleteNameEl = document.getElementById('confirm-delete-name');
const confirmDeleteYesBtn = document.getElementById('confirm-delete-yes-btn');
const confirmDeleteNoBtn = document.getElementById('confirm-delete-no-btn');

// Elementos del Modal de Usuarios
const manageUsersBtn = document.getElementById('manage-users-btn');
const usersModalOverlay = document.getElementById('users-modal-overlay');
const closeUsersModalBtn = document.getElementById('close-users-modal-btn');
const usersList = document.getElementById('users-list');
const usersSearch = document.getElementById('users-search');
const usersReloadBtn = document.getElementById('users-reload-btn');

// Elementos del Modal de Edición de Usuario
const editUserModalOverlay = document.getElementById('edit-user-modal-overlay');
const closeEditUserBtn = document.getElementById('close-edit-user-btn');
const editUserUid = document.getElementById('edit-user-uid');
const editUserName = document.getElementById('edit-user-name');
const editUserEmail = document.getElementById('edit-user-email');
const editUserPhone = document.getElementById('edit-user-phone');
const editUserPassword = document.getElementById('edit-user-password');
const editUserSaveBtn = document.getElementById('edit-user-save-btn');
const editUserResetBtn = document.getElementById('edit-user-reset-btn');
const editUserError = document.getElementById('edit-user-error');

let selectedRecurrenceDays = new Set();
let loadedPrograms = [];
let pendingDeleteAdminId = null;
let editingProgramId = null;
let editingProgramImageUrl = null;
let allUsers = []; // cache de usuarios cargados

// ============================================================
// CONTROL DE SESIÓN Y VISTAS
// ============================================================
onAuthStateChanged(auth, async (user) => {
    if (user) {
        // Verificar acceso: consultar la colección /admins en Firestore
        // El admin predeterminado siempre tiene acceso aunque no esté en la colección
        const isDefaultAdmin = user.email === DEFAULT_ADMIN_EMAIL;
        let isRegisteredAdmin = false;

        if (!isDefaultAdmin) {
            try {
                const adminKey = user.email.replace(/[@.]/g, '_');
                const adminDoc = await getDoc(doc(db, "admins", adminKey));
                isRegisteredAdmin = adminDoc.exists();
            } catch (e) {
                console.error("Error al verificar permisos de admin:", e);
            }
        }

        if (isDefaultAdmin || isRegisteredAdmin) {
            console.log("🔓 [Admin Autorizado]:", user.email);
            loginContainer.style.display = 'none';
            adminLayout.style.display = 'grid';
            if (adminTopTabs) adminTopTabs.style.display = 'flex';
            
            // Suscribirse a programas
            const progQuery = query(collection(db, 'programas'), orderBy('hora_inicio'));
            manageAdminsBtn.style.display = 'flex';
            manageUsersBtn.style.display = 'flex';
            viewMetricsBtn.style.display = 'flex';
            loadProgramsFromFirestore();
        } else {
            console.warn("🔒 [Acceso denegado en Consola Admin]:", user.email);
            await signOut(auth);
            showLoginError("Acceso denegado. Este panel está reservado para Administradores autorizados.");
        }
    } else {
        // No autenticado: renderizar login
        loginContainer.style.display = 'flex';
        adminLayout.style.display = 'none';
        if (musicLayout) musicLayout.style.display = 'none';
        if (adminTopTabs) adminTopTabs.style.display = 'none';
        if (adminNavMenu) adminNavMenu.style.display = 'none';
        closeAdminNavMenu();
        manageAdminsBtn.style.display = 'none';
        manageUsersBtn.style.display = 'none';
        viewMetricsBtn.style.display = 'none';
    }
});

// Manejar Login
loginForm.addEventListener('submit', (e) => {
    e.preventDefault();
    loginErrorMsg.style.display = 'none';

    const email = loginEmail.value.trim();
    const password = loginPassword.value;

    signInWithEmailAndPassword(auth, email, password)
        .catch((error) => {
            console.error("Fallo de autenticación Admin:", error);
            let msg = "Correo o contraseña de administrador incorrectos.";
            if (error.code === 'auth/invalid-email') msg = "El formato de correo no es válido.";
            if (error.code === 'auth/user-not-found') msg = "El correo ingresado no está registrado.";
            if (error.code === 'auth/wrong-password') msg = "Contraseña incorrecta.";
            if (error.code === 'auth/invalid-credential') msg = "Credenciales inválidas. Verifica correo y contraseña.";
            showLoginError(msg);
        });
});

// Cerrar sesión desde el menú
adminNavLogoutBtn?.addEventListener('click', () => {
    closeAdminNavMenu();
    signOut(auth).then(() => {
        window.location.href = 'index.html';
    });
});

// Recuperar contraseña
forgotPasswordBtn.addEventListener('click', () => {
    const email = loginEmail.value.trim();
    loginErrorMsg.style.display = 'none';
    recoverySuccessMsg.style.display = 'none';

    if (!email) {
        showLoginError("Por favor, ingresa primero tu correo de administrador.");
        return;
    }
    sendPasswordResetEmail(auth, email, {
        url: `${window.location.origin.replace(/\/$/, '')}/recuperar-contrasena`,
        handleCodeInApp: false
    })
        .then(() => {
            recoverySuccessMsg.style.display = 'block';
            recoverySuccessMsg.innerText = 'Correo enviado. Abre el enlace y define tu nueva contraseña en la página de recuperación.';
        })
        .catch((err) => {
            let msg = "No se pudo enviar el correo de recuperación.";
            if (err.code === 'auth/user-not-found') msg = "No existe ninguna cuenta con ese correo.";
            if (err.code === 'auth/invalid-email') msg = "El formato del correo no es válido.";
            if (err.code === 'auth/unauthorized-continue-uri') {
                msg = 'Dominio no autorizado. En Firebase Console → Authentication → Dominios autorizados, agrega: ' + window.location.host;
            }
            showLoginError(msg);
        });
});

function showLoginError(message) {
    loginErrorMsg.innerText = message;
    loginErrorMsg.style.display = 'block';
}

// ============================================================
// LÓGICA DE DÍAS Y RECURRENCIA
// ============================================================
function applyRecurrenceTypeVisibility(val) {
    if (val === 'weekly') {
        recurrenceIntervalGroup.style.display = 'none';
        recurrenceDaysGroup.style.display = 'flex';
        recurrenceDateGroup.style.display = 'none';
    } else if (val === 'interval') {
        recurrenceIntervalGroup.style.display = 'flex';
        recurrenceDaysGroup.style.display = 'flex';
        recurrenceDateGroup.style.display = 'none';
    } else if (val === 'specific') {
        recurrenceIntervalGroup.style.display = 'none';
        recurrenceDaysGroup.style.display = 'flex';
        recurrenceDateGroup.style.display = 'none';
    } else if (val === 'once') {
        recurrenceIntervalGroup.style.display = 'none';
        recurrenceDaysGroup.style.display = 'none';
        recurrenceDateGroup.style.display = 'flex';
    }
}

recurrenceType.addEventListener('change', (e) => {
    applyRecurrenceTypeVisibility(e.target.value);
});

// Mostrar días por defecto al cargar (patrón inicial = 'weekly')
applyRecurrenceTypeVisibility(recurrenceType.value);

// Selección de chips de días
document.querySelectorAll('.dia-chip').forEach(chip => {
    chip.addEventListener('click', () => {
        const day = parseInt(chip.getAttribute('data-day'));
        if (selectedRecurrenceDays.has(day)) {
            selectedRecurrenceDays.delete(day);
            chip.classList.remove('active');
        } else {
            selectedRecurrenceDays.add(day);
            chip.classList.add('active');
        }
    });
});

// ============================================================
// FILAS DE LOCUTORES DINÁMICAS
// ============================================================
function normalizePhone(input) {
    if (!input) return null;
    let digits = String(input).replace(/\D/g, '');
    if (!digits) return null;
    if (digits.startsWith('00')) digits = digits.slice(2);
    if (digits.startsWith('56') && digits.length >= 11) return `+${digits}`;
    if (digits.length === 9 && digits.startsWith('9')) return `+56${digits}`;
    if (digits.length >= 10 && digits.length <= 15) return `+${digits}`;
    return null;
}

function getLocutorRowsFromForm() {
    const locutores = [];
    const nameFields = document.querySelectorAll('.locutor-name-field');
    const emailFields = document.querySelectorAll('.locutor-email-field');
    const phoneFields = document.querySelectorAll('.locutor-phone-field');
    const passwordFields = document.querySelectorAll('.locutor-password-field');

    for (let i = 0; i < nameFields.length; i++) {
        const name = nameFields[i].value.trim();
        const email = emailFields[i].value.trim().toLowerCase();
        const telefono = phoneFields[i] ? phoneFields[i].value.trim() : '';
        const password = passwordFields[i] ? passwordFields[i].value : '';
        if (name && email) {
            locutores.push({ name, email, telefono, password });
        }
    }
    return locutores;
}

/** Locutores para Firestore (sin contraseñas en texto plano). */
function locutoresForFirestore(locutores) {
    return locutores.map(({ name, email, telefono }) => ({
        name: name.trim(),
        email: email.trim().toLowerCase(),
        telefono: telefono || ''
    }));
}

/** Al editar, conserva locutores ya guardados si el formulario no los incluyó por error. */
function mergeLocutoresForSave(formLocutores, existingLocutores = []) {
    const byEmail = new Map();
    (existingLocutores || []).forEach((loc) => {
        const email = (loc.email || loc.correo || '').trim().toLowerCase();
        if (email) byEmail.set(email, { ...loc, email });
    });
    formLocutores.forEach((loc) => {
        const email = loc.email.trim().toLowerCase();
        byEmail.set(email, {
            name: loc.name,
            email,
            telefono: loc.telefono || byEmail.get(email)?.telefono || ''
        });
    });
    return Array.from(byEmail.values());
}

function validateLocutoresForSave(locutores) {
    if (locutores.length === 0) {
        return { ok: false, message: 'Completa al menos un locutor con nombre, correo y teléfono.' };
    }

    const phonesSeen = new Set();
    for (const loc of locutores) {
        if (!loc.telefono) {
            return { ok: false, message: `El locutor "${loc.name}" necesita un teléfono móvil para recuperación de contraseña.` };
        }
        const normalized = normalizePhone(loc.telefono);
        if (!normalized) {
            return {
                ok: false,
                message: `Teléfono inválido para "${loc.name}". Usa formato chileno: +56912345678 o 912345678.`
            };
        }
        loc.telefono = normalized;
        if (phonesSeen.has(normalized)) {
            return { ok: false, message: 'No puedes repetir el mismo teléfono en dos locutores del programa.' };
        }
        phonesSeen.add(normalized);
    }
    return { ok: true };
}

async function provisionLocutorAccounts(locutores) {
    const user = auth.currentUser;
    if (!user) return { skipped: true };

    const token = await user.getIdToken();
    const response = await fetch('/api/provision-locutors', {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ locutores })
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw new Error(data.message || 'No se pudieron crear las cuentas de locutor.');
    }
    return data;
}

function summarizeProvisionResults(results = []) {
    const created = results.filter(r => r.status === 'created').length;
    const updated = results.filter(r => r.status === 'updated').length;
    const pending = results.filter(r => r.status === 'pending').length;
    const errors = results.filter(r => r.status === 'error').length;
    return { created, updated, pending, errors, results };
}

function createLocutorRow(loc = {}, { allowRemove = true, passwordOptional = false } = {}) {
    const row = document.createElement('div');
    row.className = 'locutor-row';
    const pwdPlaceholder = passwordOptional
        ? 'Nueva contraseña (opcional)'
        : 'Contraseña inicial (mín. 6)';
    row.innerHTML = `
        <input type="text" placeholder="Nombre completo" required class="locutor-name-field locutor-field" value="${escapeHtmlAttr(loc.name || '')}">
        <input type="email" placeholder="Correo de login" required class="locutor-email-field locutor-field" value="${escapeHtmlAttr(loc.email || '')}">
        <input type="tel" placeholder="Teléfono (+569...)" required class="locutor-phone-field locutor-field" autocomplete="tel" value="${escapeHtmlAttr(loc.telefono || '')}">
        <input type="password" placeholder="${pwdPlaceholder}" class="locutor-password-field locutor-field" minlength="6" autocomplete="new-password">
        ${allowRemove ? `
        <button type="button" class="btn-remove-locutor" title="Quitar locutor">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
        </button>` : ''}
    `;
    const removeBtn = row.querySelector('.btn-remove-locutor');
    if (removeBtn) {
        removeBtn.addEventListener('click', () => row.remove());
    }
    return row;
}

function escapeHtmlAttr(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;');
}

function resetLocutoresForm(passwordOptional = false) {
    locutoresContainer.innerHTML = '';
    locutoresContainer.appendChild(createLocutorRow({}, { allowRemove: false, passwordOptional }));
}

function setProgramFormEditMode(active, programTitle = '') {
    if (programFormTitle) {
        programFormTitle.textContent = active ? 'Editar Show' : 'Programar Nuevo Show';
    }
    if (programFormSubtitle) {
        programFormSubtitle.textContent = active
            ? `Modificando «${programTitle}». Los cambios se aplican al guardar.`
            : 'Asigna horarios, locutores y sube los datos del canal';
    }
    if (cancelEditBtn) cancelEditBtn.style.display = active ? 'block' : 'none';
    if (programFormCard) programFormCard.classList.toggle('card--editing-form', active);
    if (submitBtn) submitBtn.innerHTML = active ? SUBMIT_BTN_UPDATE_HTML : SUBMIT_BTN_SAVE_HTML;
}

function highlightEditingProgramCard(programId) {
    document.querySelectorAll('.program-card').forEach((card) => {
        card.classList.toggle('program-card--editing', card.dataset.programId === programId);
    });
}

function clearEditMode() {
    editingProgramId = null;
    editingProgramImageUrl = null;
    setProgramFormEditMode(false);
    highlightEditingProgramCard(null);
}

function resetProgramForm() {
    programForm.reset();
    clearImageSelection();
    selectedRecurrenceDays.clear();
    document.querySelectorAll('.dia-chip').forEach((c) => c.classList.remove('active'));
    applyRecurrenceTypeVisibility(recurrenceType.value);
    resetLocutoresForm(false);
    clearEditMode();
}

function loadProgramIntoForm(prog) {
    editingProgramId = prog.id;
    editingProgramImageUrl = prog.imagen_url || null;
    setProgramFormEditMode(true, prog.titulo || 'Programa');
    highlightEditingProgramCard(prog.id);

    progTitle.value = prog.titulo || '';
    progStart.value = prog.inicio || '';
    progEnd.value = prog.fin || '';
    recurrenceType.value = prog.recurrencia || 'weekly';
    applyRecurrenceTypeVisibility(recurrenceType.value);
    recurrenceInterval.value = prog.intervalo_semanas || 1;
    recurrenceDate.value = prog.fecha || '';

    selectedRecurrenceDays.clear();
    document.querySelectorAll('.dia-chip').forEach((chip) => {
        const day = parseInt(chip.getAttribute('data-day'), 10);
        if (Array.isArray(prog.dias_especificos) && prog.dias_especificos.includes(day)) {
            selectedRecurrenceDays.add(day);
            chip.classList.add('active');
        } else {
            chip.classList.remove('active');
        }
    });

    let locutores = (prog.locutores_autorizados && prog.locutores_autorizados.length > 0)
        ? prog.locutores_autorizados
        : (prog.locutor ? [{ name: prog.locutor, email: '', telefono: '' }] : []);

    if (locutores.some((l) => !(l.email || l.correo))) {
        showToast('Este programa tiene locutores sin correo en la grilla. Complétalos antes de guardar.');
    }

    locutoresContainer.innerHTML = '';
    if (locutores.length === 0) {
        resetLocutoresForm(true);
    } else {
        locutores.forEach((loc, index) => {
            locutoresContainer.appendChild(createLocutorRow(
                {
                    name: loc.name || loc.nombre || '',
                    email: loc.email || '',
                    telefono: loc.telefono || loc.phone || ''
                },
                { allowRemove: locutores.length > 1, passwordOptional: true }
            ));
        });
    }

    if (progDesc) progDesc.value = prog.descripcion || '';

    if (prog.imagen_url) {
        imagePreviewImg.src = prog.imagen_url;
        imagePlaceholder.style.display = 'none';
        imagePreviewWrap.style.display = 'block';
    } else {
        clearImageSelection();
    }

    programForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

addLocutorBtn.addEventListener('click', () => {
    locutoresContainer.appendChild(createLocutorRow({}, {
        allowRemove: true,
        passwordOptional: Boolean(editingProgramId)
    }));
});

if (cancelEditBtn) {
    cancelEditBtn.addEventListener('click', () => {
        resetProgramForm();
        showToast('Edición cancelada.');
    });
}

// ============================================================
// LÓGICA DE FIRESTORE: LEER Y GUARDAR PROGRAMAS
// ============================================================

// Cargar programas
async function loadProgramsFromFirestore() {
    if (!db) return;
    programsDisplay.innerHTML = `
                <div class="empty-state">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="opacity: 0.5; animation: pulse-live 1s infinite alternate;"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                    <span>Cargando programas de la grilla...</span>
                </div>
            `;

    try {
        const querySnapshot = await getDocs(collection(db, "programas"));
        loadedPrograms = [];
        programsDisplay.innerHTML = '';

        querySnapshot.forEach((docSnap) => {
            const data = docSnap.data();
            data.id = docSnap.id;
            loadedPrograms.push(data);
        });

        const now = new Date();
        const onAir = getStationOnAirOccurrence(loadedPrograms, now);
        loadedPrograms = buildRouteOrderedPrograms(loadedPrograms, now);
        programsCount.innerText = onAir
            ? `${loadedPrograms.length} programas · al aire: ${onAir.prog.titulo}`
            : `${loadedPrograms.length} programas registrados en total.`;

        if (loadedPrograms.length === 0) {
            programsDisplay.innerHTML = `
                        <div class="empty-state">
                            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="opacity: 0.5;"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                            <span>No hay programas registrados. Rellena el formulario de la izquierda.</span>
                        </div>
                    `;
            return;
        }

        loadedPrograms.forEach((prog) => {
            const card = document.createElement('div');
            card.className = 'program-card';
            card.dataset.programId = prog.id;

            // Formatear recurrencia legible
            const diasNombres = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
            const diasStr = (prog.dias_especificos && prog.dias_especificos.length > 0)
                ? prog.dias_especificos.map(d => diasNombres[d]).join(', ')
                : '';
            let recStr = diasStr ? `Semanal · ${diasStr}` : 'Semanal';
            if (prog.recurrencia === 'interval') {
                recStr = diasStr
                    ? `Cada ${prog.intervalo_semanas} semanas · ${diasStr}`
                    : `Cada ${prog.intervalo_semanas} semanas`;
            }
            if (prog.recurrencia === 'specific') {
                recStr = `Días: ${diasStr || '—'}`;
            }
            if (prog.recurrencia === 'once') {
                recStr = `Única vez: ${prog.fecha}`;
            }

            const locutorDisplay = (prog.locutores_autorizados && prog.locutores_autorizados.length > 0)
                ? prog.locutores_autorizados.map(l => l.name).join(', ')
                : (prog.locutor || '—');

            const routeBadge = prog._isPast
                ? '<span class="prog-route-badge prog-route-badge--past">Finalizado</span>'
                : (now.getTime() >= prog._occStartMs && now.getTime() < prog._occEndMs
                    ? '<span class="prog-route-badge prog-route-badge--live">● Al aire</span>'
                    : '<span class="prog-route-badge prog-route-badge--upcoming">Próximo</span>');
            const timeLabel = formatOccurrenceTimeRange(prog);

            card.innerHTML = `
                        <div class="prog-info">
                            <div class="prog-title">${routeBadge} ${escapeHtmlAttr(prog.titulo)}</div>
                            <div class="prog-meta">
                                <span>${timeLabel}</span> | Host: ${escapeHtmlAttr(locutorDisplay)} | <strong>${recStr}</strong>
                            </div>
                        </div>
                        <div class="program-card-actions">
                            <button type="button" class="btn-edit-prog" data-id="${prog.id}" title="Editar programa">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                                    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                                </svg>
                            </button>
                            <button type="button" class="btn-delete-prog" data-id="${prog.id}" title="Eliminar programa">Eliminar</button>
                        </div>
                    `;

            card.querySelector('.btn-edit-prog').addEventListener('click', () => {
                loadProgramIntoForm(prog);
                showToast(`Editando «${prog.titulo}».`);
            });

            card.querySelector('.btn-delete-prog').addEventListener('click', async (e) => {
                const btn = e.currentTarget;
                const idToDelete = btn.getAttribute('data-id');
                if (editingProgramId === idToDelete) clearEditMode();
                if (confirm(`¿Estás seguro de que deseas eliminar el programa "${prog.titulo}" de la grilla?`)) {
                    btn.disabled = true;
                    btn.innerText = 'Borrando...';
                    await deleteProgram(idToDelete);
                }
            });

            programsDisplay.appendChild(card);
        });

        if (editingProgramId) highlightEditingProgramCard(editingProgramId);

    } catch (err) {
        console.error("Error al cargar programas de Firestore:", err);
        programsDisplay.innerHTML = `
                    <div class="empty-state" style="color: var(--accent-secondary);">
                        <span>Error al sincronizar datos de grilla. Verifica las reglas de Firestore.</span>
                    </div>
                `;
    }
}

// Eliminar Programa
async function deleteProgram(id) {
    try {
        await deleteDoc(doc(db, "programas", id));
        showToast("Programa eliminado con éxito.");
        loadProgramsFromFirestore();
    } catch (err) {
        console.error("Error al eliminar documento:", err);
        alert("No se pudo eliminar el programa. Revisa los permisos de administrador.");
    }
}

function restoreSubmitButton() {
    if (!submitBtn) return;
    submitBtn.disabled = false;
    submitBtn.innerHTML = editingProgramId ? SUBMIT_BTN_UPDATE_HTML : SUBMIT_BTN_SAVE_HTML;
}

// Guardar programa (crear o actualizar)
programForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!submitBtn) return;
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span>Guardando en la nube...</span>';

    const isEditing = Boolean(editingProgramId);

    // ID del documento: al editar se conserva el original
    const slug = progTitle.value
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");

    const docId = isEditing ? editingProgramId : (slug || '');

    if (!isEditing && !docId) {
        alert('Indica un nombre de programa. Ese nombre será el identificador único en el sistema.');
        restoreSubmitButton();
        return;
    }

    if (!isEditing) {
        const exists = (await getDoc(doc(db, 'programas', docId))).exists();
        if (exists) {
            alert(
                `Ya existe un programa registrado con el identificador «${docId}».\n\n` +
                'No se puede crear otro con el mismo nombre. Usa un título distinto en el formulario ' +
                'o edita el programa existente desde la grilla.'
            );
            restoreSubmitButton();
            return;
        }
    }

    const formLocutores = getLocutorRowsFromForm();
    const locutorValidation = validateLocutoresForSave(formLocutores);
    if (!locutorValidation.ok) {
        alert(locutorValidation.message);
        restoreSubmitButton();
        return;
    }

    let locutoresToSave = formLocutores;
    if (isEditing) {
        try {
            const existingSnap = await getDoc(doc(db, 'programas', editingProgramId));
            const existing = existingSnap.exists() ? existingSnap.data() : {};
            locutoresToSave = mergeLocutoresForSave(formLocutores, existing.locutores_autorizados || []);
        } catch (mergeErr) {
            console.warn('No se pudo fusionar locutores existentes:', mergeErr);
        }
    }

    if (locutoresToSave.length === 0) {
        alert('Debe quedar al menos un locutor autorizado con correo de login.');
        restoreSubmitButton();
        return;
    }

    // Validar fecha para "Una sola vez"
    if (recurrenceType.value === 'once' && !recurrenceDate.value) {
        alert("Por favor selecciona una fecha para el programa.");
        restoreSubmitButton();
        return;
    }

    // Validar que se haya seleccionado al menos un día (excepto para fecha única)
    if (recurrenceType.value !== 'once' && selectedRecurrenceDays.size === 0) {
        alert("Por favor selecciona al menos un día en que va al aire el programa.");
        restoreSubmitButton();
        return;
    }

    // --- Subir imagen a Storage si se seleccionó un archivo ---
    const DEFAULT_IMG = "https://images.unsplash.com/photo-1598488035139-bdbb2231ce04?w=500";
    let imagenUrl = isEditing
        ? (editingProgramImageUrl || DEFAULT_IMG)
        : DEFAULT_IMG;
    if (progImage.files && progImage.files[0]) {
        const file = progImage.files[0];
        if (file.size > 5 * 1024 * 1024) {
            alert("La imagen no puede superar los 5 MB.");
            restoreSubmitButton();
            return;
        }
        try {
            submitBtn.innerHTML = '<span>Subiendo imagen...</span>';
            imagenUrl = await uploadImageToStorage(file, `programas/${docId}/portada`);
        } catch (uploadErr) {
            console.error("Error al subir imagen:", uploadErr);
            alert("No se pudo subir la imagen. Se usará una imagen por defecto.");
        }
    }

    // Datos del programa
    const programData = {
        titulo: progTitle.value.trim(),
        locutor: locutoresToSave.map(l => l.name).join(', '),
        inicio: progStart.value,
        fin: progEnd.value,
        recurrencia: recurrenceType.value,
        intervalo_semanas: recurrenceType.value === 'interval' ? parseInt(recurrenceInterval.value) : 1,
        dias_especificos: recurrenceType.value !== 'once' ? Array.from(selectedRecurrenceDays) : [],
        fecha: recurrenceType.value === 'once' ? recurrenceDate.value : "",
        locutores_autorizados: locutoresForFirestore(locutoresToSave),
        imagen_url: imagenUrl,
        descripcion: progDesc.value.trim(),
        tipo: 'relax'
    };

    try {
        await setDoc(doc(db, "programas", docId), programData, { merge: isEditing });

        let provisionSummary = null;
        try {
            submitBtn.innerHTML = '<span>Creando cuentas de locutor...</span>';
            const provisionData = await provisionLocutorAccounts(formLocutores);
            provisionSummary = summarizeProvisionResults(provisionData.results);
        } catch (provisionErr) {
            console.error("Error al provisionar locutores:", provisionErr);
            alert(
                (isEditing ? 'Programa actualizado' : 'Programa guardado') +
                ', pero no se pudieron crear las cuentas de login.\n\n' +
                provisionErr.message +
                '\n\nAsegúrate de que el servidor (node server.js) esté en ejecución.'
            );
        }

        if (provisionSummary) {
            let toastMsg = isEditing ? '¡Programa actualizado!' : '¡Programa guardado!';
            if (provisionSummary.created > 0) toastMsg += ` ${provisionSummary.created} cuenta(s) nueva(s).`;
            if (provisionSummary.updated > 0) toastMsg += ` ${provisionSummary.updated} contraseña(s) actualizada(s).`;
            if (provisionSummary.pending > 0) {
                toastMsg += ` ${provisionSummary.pending} sin cuenta (falta contraseña inicial).`;
            }
            if (provisionSummary.errors > 0) toastMsg += ` ${provisionSummary.errors} error(es).`;
            showToast(toastMsg);
        } else {
            showToast(isEditing ? '¡Programa actualizado en la grilla!' : '¡Programa añadido exitosamente!');
        }

        resetProgramForm();
        loadProgramsFromFirestore();

    } catch (err) {
        console.error("Error al guardar programa en Firestore:", err);
        alert("Error de permisos: No se pudo guardar el programa. Asegúrate de tener las reglas de Firestore cargadas.");
    } finally {
        restoreSubmitButton();
    }
});

// Mostrar notificación flotante
function showToast(message) {
    toastNotif.innerText = message;
    toastNotif.classList.add('active');
    setTimeout(() => {
        toastNotif.classList.remove('active');
    }, 3000);
}

// ============================================================
// R2 CONFIGURATION
// ============================================================
let r2ConfigData = null;

async function getR2Config() {
    if (r2ConfigData) return r2ConfigData;
    try {
        const docSnap = await getDoc(doc(db, "settings", "r2"));
        if (docSnap.exists()) {
            r2ConfigData = docSnap.data();
            if (!r2ConfigData.accessKeyId || !r2ConfigData.secretAccessKey) {
                console.error("Claves de R2 faltantes en Firestore (settings/r2).");
                return null;
            }
            return r2ConfigData;
        } else {
            console.warn("La configuración de R2 no existe en Firestore (settings/r2).");
            return null;
        }
    } catch(e) {
        console.error("Error obteniendo configuración R2", e);
        return null;
    }
}

// Función temporal para inicializar las claves desde la consola
window.inicializarR2 = async function(accessKeyId, secretAccessKey) {
    try {
        await setDoc(doc(db, "settings", "r2"), {
            accessKeyId: accessKeyId,
            secretAccessKey: secretAccessKey,
            endpoint: "https://6a4022856373e85a14d866657a01e24c.r2.cloudflarestorage.com",
            publicUrl: "https://pub-156d413413fc4a299708dfd825254ac2.r2.dev",
            bucket: "bilbioteca-musical-radio-cola"
        });
        console.log("¡Configuración de R2 guardada exitosamente en Firestore!");
    } catch(e) {
        console.error("Error al guardar: ", e);
    }
};

// ============================================================
// FUNCIONES AUXILIARES
// ============================================================

// Abrir / Cerrar Modal de Admins
manageAdminsBtn.addEventListener('click', () => {
    adminsModalOverlay.classList.add('open');
    loadAdminsList();
});
closeAdminsModalBtn.addEventListener('click', () => {
    adminsModalOverlay.classList.remove('open');
});
adminsModalOverlay.addEventListener('click', (e) => {
    if (e.target === adminsModalOverlay) adminsModalOverlay.classList.remove('open');
});

// Mostrar / Ocultar formulario de nuevo admin
toggleAddAdminForm.addEventListener('click', () => {
    addAdminForm.classList.toggle('visible');
    toggleAddAdminForm.style.display = addAdminForm.classList.contains('visible') ? 'none' : 'flex';
});
cancelAddAdminBtn.addEventListener('click', () => {
    addAdminForm.classList.remove('visible');
    toggleAddAdminForm.style.display = 'flex';
    clearAddAdminForm();
});

function clearAddAdminForm() {
    document.getElementById('new-admin-nombre').value = '';
    document.getElementById('new-admin-apellidos').value = '';
    document.getElementById('new-admin-rut').value = '';
    document.getElementById('new-admin-telefono').value = '';
    document.getElementById('new-admin-email').value = '';
    addAdminError.style.display = 'none';
}

// Cargar lista de administradores desde Firestore /admins
async function loadAdminsList() {
    adminsTable.innerHTML = '<div style="color: var(--text-muted); font-size: 0.85rem; text-align: center; padding: 20px;">Cargando administradores...</div>';

    try {
        const snap = await getDocs(collection(db, "admins"));
        adminsTable.innerHTML = '';

        // Fila fija del Admin predeterminado (yo)
        const defaultRow = document.createElement('div');
        defaultRow.className = 'admin-row default-admin';
        defaultRow.innerHTML = `
                    <div>
                        <div class="admin-info-name">Alex Gess</div>
                        <div class="admin-info-email">${DEFAULT_ADMIN_EMAIL}</div>
                    </div>
                    <div style="grid-column: 2 / 4; display: flex; align-items: center;">
                        <span class="admin-badge-default">✦ Admin Predeterminado</span>
                    </div>
                `;
        adminsTable.appendChild(defaultRow);

        if (snap.empty) {
            const emptyNote = document.createElement('p');
            emptyNote.style.cssText = 'color: var(--text-muted); font-size: 0.82rem; text-align: center; padding: 12px 0;';
            emptyNote.textContent = 'No hay administradores adicionales registrados.';
            adminsTable.appendChild(emptyNote);
            return;
        }

        snap.forEach((docSnap) => {
            const data = docSnap.data();
            const uid = docSnap.id;
            renderAdminRow(uid, data);
        });

    } catch (err) {
        console.error("Error al cargar admins:", err);
        adminsTable.innerHTML = '<div style="color: var(--accent-secondary); font-size: 0.85rem; text-align: center; padding: 20px;">Error al cargar la lista. Verifica las reglas de Firestore.</div>';
    }
}

// Renderizar una fila de admin en el listado
function renderAdminRow(uid, data) {
    const row = document.createElement('div');
    row.className = 'admin-row';
    row.id = `admin-row-${uid}`;
    row.innerHTML = `
                <div>
                    <div class="admin-info-name">${data.nombre} ${data.apellidos}</div>
                    <div class="admin-info-email">${data.email}</div>
                    ${data.telefono ? `<div class="admin-info-email" style="margin-top:2px;">📞 ${data.telefono}</div>` : ''}
                    ${data.rut ? `<div class="admin-info-email">🪪 ${data.rut}</div>` : ''}
                </div>
                <div style="display: flex; align-items: center;">
                    <span style="font-size: 0.72rem; color: var(--text-muted); font-family: 'JetBrains Mono', monospace;">Admin</span>
                </div>
                <button class="btn-delete-admin" data-uid="${uid}" data-name="${data.nombre} ${data.apellidos}" title="Revocar acceso de administrador">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
                </button>
            `;

    // Listener del botón de eliminar → abre diálogo de confirmación
    row.querySelector('.btn-delete-admin').addEventListener('click', (e) => {
        const btn = e.currentTarget;
        pendingDeleteAdminId = btn.getAttribute('data-uid');
        const name = btn.getAttribute('data-name');
        confirmDeleteNameEl.textContent = `¿Seguro que deseas revocar el acceso de "${name}"? Esta acción no se puede deshacer.`;
        confirmDeleteOverlay.classList.add('open');
    });

    adminsTable.appendChild(row);
}

// Diálogo de confirmación: Confirmar eliminación
confirmDeleteYesBtn.addEventListener('click', async () => {
    if (!pendingDeleteAdminId) return;
    confirmDeleteYesBtn.disabled = true;
    confirmDeleteYesBtn.textContent = 'Eliminando...';
    try {
        await deleteDoc(doc(db, "admins", pendingDeleteAdminId));
        // Quitar la fila del DOM
        const rowEl = document.getElementById(`admin-row-${pendingDeleteAdminId}`);
        if (rowEl) rowEl.remove();
        showToast("Acceso de administrador revocado.");
    } catch (err) {
        console.error("Error al eliminar admin:", err);
        alert("No se pudo revocar el acceso. Verifica los permisos de Firestore.");
    } finally {
        pendingDeleteAdminId = null;
        confirmDeleteOverlay.classList.remove('open');
        confirmDeleteYesBtn.disabled = false;
        confirmDeleteYesBtn.textContent = 'Sí, eliminar acceso';
    }
});

// Diálogo de confirmación: Cancelar
confirmDeleteNoBtn.addEventListener('click', () => {
    pendingDeleteAdminId = null;
    confirmDeleteOverlay.classList.remove('open');
});
confirmDeleteOverlay.addEventListener('click', (e) => {
    if (e.target === confirmDeleteOverlay) {
        pendingDeleteAdminId = null;
        confirmDeleteOverlay.classList.remove('open');
    }
});

// Guardar nuevo administrador en /admins/{uid}
saveNewAdminBtn.addEventListener('click', async () => {
    addAdminError.style.display = 'none';

    const nombre = document.getElementById('new-admin-nombre').value.trim();
    const apellidos = document.getElementById('new-admin-apellidos').value.trim();
    const rut = document.getElementById('new-admin-rut').value.trim();
    const telefono = document.getElementById('new-admin-telefono').value.trim();
    const email = document.getElementById('new-admin-email').value.trim().toLowerCase();

    // Validaciones básicas
    if (!nombre || !apellidos || !email) {
        addAdminError.textContent = 'Nombre, apellidos y correo electrónico son obligatorios.';
        addAdminError.style.display = 'block';
        return;
    }
    if (email === DEFAULT_ADMIN_EMAIL) {
        addAdminError.textContent = 'Este correo es el del administrador predeterminado y no puede ser registrado nuevamente.';
        addAdminError.style.display = 'block';
        return;
    }

    saveNewAdminBtn.disabled = true;
    saveNewAdminBtn.textContent = 'Guardando...';

    try {
        // Guardamos en /admins con el email como ID (ya que no tenemos UID antes de que el usuario se registre)
        // Se usa el email limpio como ID de documento para facilitar la búsqueda
        const adminDocId = email.replace(/[@.]/g, '_');
        await setDoc(doc(db, "admins", adminDocId), {
            nombre,
            apellidos,
            rut: rut || '',
            telefono: telefono || '',
            email,
            creado_en: new Date().toISOString()
        });

        showToast(`✅ Administrador "${nombre} ${apellidos}" añadido exitosamente.`);
        clearAddAdminForm();
        addAdminForm.classList.remove('visible');
        toggleAddAdminForm.style.display = 'flex';
        loadAdminsList();
    } catch (err) {
        console.error("Error al guardar nuevo admin:", err);
        addAdminError.textContent = 'Error al guardar. Verifica los permisos de Firestore.';
        addAdminError.style.display = 'block';
    } finally {
        saveNewAdminBtn.disabled = false;
        saveNewAdminBtn.innerHTML = `
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
                    Guardar Administrador
                `;
    }
});

// ============================================================
// LÓGICA DEL PANEL DE MÉTRICAS
// ============================================================
viewMetricsBtn.addEventListener('click', () => {
    metricsModalOverlay.classList.add('open');
    loadMetricsData();
});
closeMetricsModalBtn.addEventListener('click', () => {
    metricsModalOverlay.classList.remove('open');
});
metricsModalOverlay.addEventListener('click', (e) => {
    if (e.target === metricsModalOverlay) metricsModalOverlay.classList.remove('open');
});

async function loadMetricsData() {
    metricsTable.innerHTML = '<div style="color: var(--text-muted); font-size: 0.85rem; text-align: center; padding: 20px;">Cargando métricas...</div>';
    
    try {
        const metricsQuery = query(collection(db, 'metrics_visits'), orderBy('date', 'desc'), limit(1000));
        const snap = await getDocs(metricsQuery);
        
        if (snap.empty) {
            metricsTable.innerHTML = '<div style="color: var(--text-muted); font-size: 0.85rem; text-align: center; padding: 20px;">No hay métricas registradas aún.</div>';
            return;
        }

        const metricsByDate = {};
        
        snap.forEach(docSnap => {
            const data = docSnap.data();
            const date = data.date;
            if (!metricsByDate[date]) {
                metricsByDate[date] = 0;
            }
            metricsByDate[date] += 1; // 1 documento = 1 visitante único
        });

        metricsTable.innerHTML = `
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px; font-weight: bold; padding-bottom: 10px; border-bottom: 1px solid rgba(255,255,255,0.1); margin-bottom: 10px;">
                <div>Fecha</div>
                <div style="text-align: right;">Visitantes Únicos</div>
            </div>
        `;
        
        Object.keys(metricsByDate).sort().reverse().forEach(date => {
            const count = metricsByDate[date];
            const row = document.createElement('div');
            row.style.cssText = 'display: grid; grid-template-columns: 1fr 1fr; gap: 10px; padding: 8px 0; border-bottom: 1px solid rgba(255,255,255,0.05); color: var(--text-main); font-size: 0.9rem;';
            row.innerHTML = `
                <div>${date}</div>
                <div style="text-align: right; color: orange; font-weight: bold;">${count}</div>
            `;
            metricsTable.appendChild(row);
        });

    } catch (err) {
        console.error("Error al cargar métricas:", err);
        metricsTable.innerHTML = '<div style="color: #ff0055; font-size: 0.85rem; text-align: center; padding: 20px;">Error al cargar las métricas. Verifica los permisos.</div>';
    }
}

// ============================================================
// GESTIÓN DE USUARIOS (LOCUTORES)
// ============================================================

manageUsersBtn.addEventListener('click', () => {
    usersModalOverlay.classList.add('open');
    loadUsersList();
});

closeUsersModalBtn.addEventListener('click', () => usersModalOverlay.classList.remove('open'));
usersModalOverlay.addEventListener('click', (e) => {
    if (e.target === usersModalOverlay) usersModalOverlay.classList.remove('open');
});

usersReloadBtn.addEventListener('click', () => loadUsersList());

usersSearch.addEventListener('input', () => {
    const q = usersSearch.value.trim().toLowerCase();
    renderUsersRows(q ? allUsers.filter(u =>
        (u.name || '').toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q) ||
        (u.telefono || '').includes(q)
    ) : allUsers);
});

async function loadUsersList() {
    usersList.innerHTML = '<div style="color:var(--text-muted); text-align:center; padding:24px;">Cargando…</div>';
    try {
        const snap = await getDocs(collection(db, 'users'));
        allUsers = [];
        snap.forEach((d) => allUsers.push({ uid: d.id, ...d.data() }));
        allUsers.sort((a, b) => (a.name || a.email || '').localeCompare(b.name || b.email || ''));
        renderUsersRows(allUsers);
    } catch (err) {
        console.error('loadUsersList:', err);
        usersList.innerHTML = '<div style="color:#ff6b9d; text-align:center; padding:24px;">Error al cargar usuarios. Verifica las reglas de Firestore.</div>';
    }
}

function renderUsersRows(users) {
    if (!users.length) {
        usersList.innerHTML = '<div style="color:var(--text-muted); text-align:center; padding:24px;">No hay usuarios registrados.</div>';
        return;
    }
    usersList.innerHTML = '';
    users.forEach((u) => {
        const row = document.createElement('div');
        row.className = 'user-row';
        row.innerHTML = `
            <div>
                <div class="user-row__name">${u.name || u.displayName || '(sin nombre)'}</div>
                <div class="user-row__meta">${u.email || '—'}</div>
                ${u.telefono ? `<div class="user-row__meta">📞 ${u.telefono}</div>` : ''}
            </div>
            <span class="user-row__badge">Locutor</span>
            <button class="btn-edit-user" data-uid="${u.uid}">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                Editar
            </button>
        `;
        row.querySelector('.btn-edit-user').addEventListener('click', () => openEditUser(u));
        usersList.appendChild(row);
    });
}

function openEditUser(u) {
    editUserUid.value   = u.uid;
    editUserName.value  = u.name || u.displayName || '';
    editUserEmail.value = u.email || '';
    editUserPhone.value = u.telefono || '';
    editUserPassword.value = '';
    editUserError.style.display = 'none';
    editUserError.textContent = '';
    editUserSaveBtn.disabled = false;
    editUserSaveBtn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="margin-right:6px;"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>Guardar cambios`;
    editUserModalOverlay.classList.add('open');
}

closeEditUserBtn.addEventListener('click', () => editUserModalOverlay.classList.remove('open'));
editUserModalOverlay.addEventListener('click', (e) => {
    if (e.target === editUserModalOverlay) editUserModalOverlay.classList.remove('open');
});

// Toggle contraseña en el modal de edición
editUserModalOverlay.addEventListener('click', (e) => {
    const btn = e.target.closest('.toggle-password-btn');
    if (!btn) return;
    const targetId = btn.getAttribute('data-target');
    const inp = document.getElementById(targetId);
    if (!inp) return;
    inp.type = inp.type === 'password' ? 'text' : 'password';
});

editUserSaveBtn.addEventListener('click', async () => {
    const uid      = editUserUid.value;
    const name     = editUserName.value.trim();
    const email    = editUserEmail.value.trim();
    const telefono = editUserPhone.value.trim();
    const password = editUserPassword.value;

    if (!name && !email) {
        editUserError.textContent = 'El nombre o el correo son obligatorios.';
        editUserError.style.display = 'block';
        return;
    }
    if (password && password.length < 6) {
        editUserError.textContent = 'La contraseña debe tener al menos 6 caracteres.';
        editUserError.style.display = 'block';
        return;
    }

    editUserSaveBtn.disabled = true;
    editUserSaveBtn.textContent = 'Guardando…';
    editUserError.style.display = 'none';

    try {
        const user = auth.currentUser;
        const token = await user.getIdToken();

        const res = await fetch('/api/update-locutor', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
            body: JSON.stringify({ uid, name, email, telefono, password: password || undefined })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || 'Error al guardar.');

        showToast(`✅ Usuario actualizado correctamente.`);
        editUserModalOverlay.classList.remove('open');

        // Actualizar cache local
        const idx = allUsers.findIndex(u => u.uid === uid);
        if (idx !== -1) {
            if (name)     allUsers[idx].name     = name;
            if (email)    allUsers[idx].email    = email;
            if (telefono) allUsers[idx].telefono = telefono;
        }
        renderUsersRows(allUsers);
    } catch (err) {
        editUserError.textContent = err.message;
        editUserError.style.display = 'block';
    } finally {
        editUserSaveBtn.disabled = false;
        editUserSaveBtn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="margin-right:6px;"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>Guardar cambios`;
    }
});

editUserResetBtn.addEventListener('click', async () => {
    const emailVal = editUserEmail.value.trim();
    if (!emailVal) {
        editUserError.textContent = 'Ingresa el correo del usuario antes de enviar el reset.';
        editUserError.style.display = 'block';
        return;
    }
    editUserResetBtn.disabled = true;
    editUserResetBtn.textContent = 'Enviando…';
    try {
        await sendPasswordResetEmail(auth, emailVal);
        showToast(`📧 Correo de recuperación enviado a ${emailVal}`);
    } catch (err) {
        editUserError.textContent = `No se pudo enviar el correo: ${err.message}`;
        editUserError.style.display = 'block';
    } finally {
        editUserResetBtn.disabled = false;
        editUserResetBtn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="margin-right:6px;"><path d="M4 4v5h.582m15.356 2A8.001 8.001 0 0 0 4.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 0 1-15.357-2m15.357 2H15"/></svg>Enviar reset`;
    }
});

// ============================================================
// CONFIGURACIÓN MUSICAL
// ============================================================
let unsubscribeMusic = null;
let currentMusicDocs = [];
let currentMusicView = 'list'; // 'list' | 'accordion' | 'grid'

// ---- View mode toggle ----
window.setMusicView = function(mode) {
    currentMusicView = mode;
    ['list', 'accordion', 'grid'].forEach(m => {
        const btn = document.getElementById(`view-btn-${m}`);
        if (btn) btn.classList.toggle('active', m === mode);
    });
    // Remove previous view classes
    musicListContainer.classList.remove('view-grid', 'view-accordion');
    if (mode === 'grid') musicListContainer.classList.add('view-grid');
    renderMusicLibrary();
};

// ---- Search input ----
const musicSearchInput = document.getElementById('music-search-input');
musicSearchInput?.addEventListener('input', renderMusicLibrary);

// ---- Main render ----
function renderMusicLibrary() {
    musicListContainer.innerHTML = '';
    
    const rawQuery = musicSearchInput?.value.trim() || '';
    const searchWords = rawQuery.toLowerCase().split(/\s+/).filter(w => w);
    const grouping = musicGroupingSelect?.value || 'none';

    // Filter docs by search words (all words must appear somewhere)
    const filtered = currentMusicDocs.filter(docSnap => {
        if (!searchWords.length) return true;
        const data = docSnap.data();
        const haystack = [data.titulo, data.artista, data.genero, data.composicion, data.produccion]
            .filter(Boolean).join(' ').toLowerCase();
        return searchWords.every(word => haystack.includes(word));
    });

    if (filtered.length === 0) {
        musicListEmpty.style.display = 'flex';
        return;
    }
    musicListEmpty.style.display = 'none';

    // ---- Accordion view (always grouped) ----
    if (currentMusicView === 'accordion') {
        const groupKey = grouping === 'none' ? 'artist' : grouping;
        const groups = buildGroups(filtered, groupKey);
        const sortedKeys = Object.keys(groups).sort((a, b) => a.localeCompare(b));

        sortedKeys.forEach((key, idx) => {
            const wrapper = document.createElement('div');
            wrapper.className = 'music-accordion-group' + (idx === 0 ? ' open' : '');

            const header = document.createElement('div');
            header.className = 'music-accordion-header';
            header.innerHTML = `
                <span class="accordion-title">${key}</span>
                <div style="display:flex;gap:8px;align-items:center;">
                    <span class="accordion-count">${groups[key].length} canción${groups[key].length !== 1 ? 'es' : ''}</span>
                    <svg class="accordion-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>
                </div>`;
            header.addEventListener('click', () => wrapper.classList.toggle('open'));

            const body = document.createElement('div');
            body.className = 'music-accordion-body';
            groups[key].forEach(docSnap => body.appendChild(createMusicCard(docSnap, searchWords)));

            wrapper.appendChild(header);
            wrapper.appendChild(body);
            musicListContainer.appendChild(wrapper);
        });
        return;
    }

    // ---- List / Grid views ----
    if (grouping === 'none') {
        filtered.forEach(docSnap => musicListContainer.appendChild(createMusicCard(docSnap, searchWords)));
    } else {
        const groups = buildGroups(filtered, grouping);
        const sortedKeys = Object.keys(groups).sort((a, b) => a.localeCompare(b));
        sortedKeys.forEach(key => {
            const header = document.createElement('h3');
            header.textContent = key;
            header.style.cssText = 'color:var(--accent-primary);font-size:1rem;margin:14px 0 6px;border-bottom:1px solid rgba(255,255,255,0.08);padding-bottom:4px;';
            musicListContainer.appendChild(header);
            groups[key].forEach(docSnap => musicListContainer.appendChild(createMusicCard(docSnap, searchWords)));
        });
    }
}

function buildGroups(docs, grouping) {
    const groups = {};
    docs.forEach(docSnap => {
        const data = docSnap.data();
        let rawKey = grouping === 'artist' ? data.artista : data.genero;
        // Handle comma-separated values — use first value as group key
        const firstKey = rawKey ? rawKey.split(',')[0].trim() : (grouping === 'artist' ? 'Desconocido' : 'Sin Género');
        if (!groups[firstKey]) groups[firstKey] = [];
        groups[firstKey].push(docSnap);
    });
    return groups;
}

function createMusicCard(docSnap, searchWords = []) {
    const data = docSnap.data();
    const id = docSnap.id;
    
    const card = document.createElement('div');
    card.className = 'program-card';

    // Helper: turns "Artist1, Artist2" into pill spans
    const chips = (values) => {
        if (!values) return '';
        return values.split(',')
            .map(v => v.trim())
            .filter(v => v)
            .map(v => `<span style="
                display: inline-block;
                background: rgba(var(--accent-primary-rgb, 147, 51, 234), 0.15);
                color: var(--accent-primary);
                border: 1px solid rgba(var(--accent-primary-rgb, 147, 51, 234), 0.3);
                border-radius: 20px;
                padding: 2px 10px;
                font-size: 0.75rem;
                margin: 2px 3px 2px 0;
            ">${v}</span>`)
            .join('');
    };

    // Helper: highlight matched search words in plain text
    const highlight = (text) => {
        if (!searchWords.length || !text) return text || '';
        let result = text;
        searchWords.forEach(word => {
            const re = new RegExp(`(${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
            result = result.replace(re, '<mark class="music-search-highlight">$1</mark>');
        });
        return result;
    };

    card.innerHTML = `
        <div style="display: flex; gap: 15px; width: 100%;">
            ${data.portada_url ? `<img src="${data.portada_url}" style="width: 80px; height: 80px; object-fit: cover; border-radius: 8px; flex-shrink: 0;" alt="Portada">` : ''}
            <div class="prog-info">
                <div class="prog-title">${highlight(data.titulo)}</div>
                <div style="margin-top: 4px;">
                    ${data.artista ? `<div style="margin-bottom:4px;"><span class="prog-meta" style="display:inline;">Artista:</span> ${chips(data.artista)}</div>` : ''}
                    ${data.genero ? `<div style="margin-bottom:4px;"><span class="prog-meta" style="display:inline;">Género:</span> ${chips(data.genero)}</div>` : ''}
                    ${data.composicion ? `<div style="margin-bottom:4px;"><span class="prog-meta" style="display:inline;">Composición:</span> ${chips(data.composicion)}</div>` : ''}
                    ${data.produccion ? `<div style="margin-bottom:4px;"><span class="prog-meta" style="display:inline;">Producción:</span> ${chips(data.produccion)}</div>` : ''}
                </div>
                <audio controls style="width: 100%; height: 32px; margin-top: 8px;">
                    <source src="${data.audio_url}" type="audio/mpeg">
                    Tu navegador no soporta el elemento de audio.
                </audio>
            </div>
        </div>
        <div class="program-card-actions" style="flex-direction: column;">
            <button class="btn-delete-prog" data-id="${id}" title="Eliminar de la biblioteca">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>
            </button>
        </div>
    `;
    
    card.querySelector('.btn-delete-prog').addEventListener('click', async () => {
        if(confirm('¿Eliminar esta canción de la biblioteca?')) {
            try {
                // Delete from Firestore
                await deleteDoc(doc(db, 'coleccion_musical', id));
                
                // Intentar borrar de R2 si la canción está en R2
                const s3 = await getR2Config();
                if (s3 && r2ConfigData) {
                    if (data.storage_path) {
                        await s3.send(new DeleteObjectCommand({
                            Bucket: r2ConfigData.bucket,
                            Key: data.storage_path
                        })).catch(e => console.warn("R2 Audio delete warning:", e));
                    }
                    if (data.portada_path) {
                        await s3.send(new DeleteObjectCommand({
                            Bucket: r2ConfigData.bucket,
                            Key: data.portada_path
                        })).catch(e => console.warn("R2 Cover delete warning:", e));
                    }
                } else {
                    // Fallback to Firebase Storage just in case it was an old file
                    if (data.storage_path) {
                        const audioRef = ref(storage, data.storage_path);
                        await deleteObject(audioRef).catch(e => console.warn("Audio delete warning:", e));
                    }
                    if (data.portada_path) {
                        const coverRef = ref(storage, data.portada_path);
                        await deleteObject(coverRef).catch(e => console.warn("Cover delete warning:", e));
                    }
                }

                showToast('Canción eliminada');
            } catch(err) {
                alert('Error al eliminar: ' + err.message);
            }
        }
    });
    return card;
}

musicGroupingSelect?.addEventListener('change', renderMusicLibrary);

function loadMusicLibrary() {
    if (unsubscribeMusic) unsubscribeMusic();
    musicListLoading.style.display = 'block';
    musicListEmpty.style.display = 'none';
    musicListContainer.innerHTML = '';

    const musicQuery = query(collection(db, 'coleccion_musical'), orderBy('fecha_subida', 'desc'));
    
    unsubscribeMusic = onSnapshot(musicQuery, (snapshot) => {
        musicListLoading.style.display = 'none';
        currentMusicDocs = [];
        snapshot.forEach(docSnap => currentMusicDocs.push(docSnap));
        renderMusicLibrary();
    });
}

// Cargar librería al iniciar si es admin
onAuthStateChanged(auth, async (user) => {
    if (user) {
        // Aprovechar la sesión admin validada arriba
        const isDefaultAdmin = user.email === DEFAULT_ADMIN_EMAIL;
        let isRegisteredAdmin = false;
        if (!isDefaultAdmin) {
            try {
                const adminKey = user.email.replace(/[@.]/g, '_');
                const adminDoc = await getDoc(doc(db, "admins", adminKey));
                isRegisteredAdmin = adminDoc.exists();
            } catch(e) {}
        }
        if (isDefaultAdmin || isRegisteredAdmin) {
            loadMusicLibrary();
        }
    }
});

// --- NUEVA LÓGICA DE CARGA DE MÚSICA ---
const uploadTypeRadios = document.querySelectorAll('input[name="upload_type"]');
const albumFields = document.getElementById('album-fields');
const btnAddTrack = document.getElementById('btn-add-track');
const tracksContainer = document.getElementById('tracks-container');
const trackCardTemplate = document.getElementById('track-card-template');

let trackCount = 0;

function addTrackCard() {
    if (!tracksContainer || !trackCardTemplate) return;
    trackCount++;
    const clone = trackCardTemplate.content.cloneNode(true);
    const card = clone.querySelector('.track-card');
    
    const label = card.querySelector('.track-number-label');
    label.textContent = `Pista ${trackCount}`;
    
    if (trackCount > 1) {
        card.querySelector('.btn-remove-track').style.display = 'flex';
    }
    
    tracksContainer.appendChild(card);
    updateTrackLabels();
}

function updateTrackLabels() {
    if (!tracksContainer) return;
    const cards = tracksContainer.querySelectorAll('.track-card');
    cards.forEach((card, index) => {
        card.querySelector('.track-number-label').textContent = `Pista ${index + 1}`;
    });
    trackCount = cards.length;
}

if (tracksContainer) {
    addTrackCard();
}

uploadTypeRadios.forEach(radio => {
    radio.addEventListener('change', (e) => {
        if (e.target.value === 'album') {
            albumFields.style.display = 'flex';
            btnAddTrack.style.display = 'flex';
        } else {
            albumFields.style.display = 'none';
            btnAddTrack.style.display = 'none';
            while(tracksContainer.children.length > 1) {
                tracksContainer.removeChild(tracksContainer.lastChild);
            }
            updateTrackLabels();
        }
    });
});

btnAddTrack?.addEventListener('click', addTrackCard);

document.addEventListener('click', (e) => {
    const btnRemoveTrack = e.target.closest('.btn-remove-track');
    if (btnRemoveTrack) {
        btnRemoveTrack.closest('.track-card').remove();
        updateTrackLabels();
    }
    
    if (e.target.classList.contains('btn-add-multi-track') || e.target.classList.contains('btn-add-multi')) {
        const btn = e.target;
        const inputClass = btn.getAttribute('data-class');
        const placeholder = btn.getAttribute('data-placeholder');
        const container = btn.closest('.multi-input-container');
        if(!container) return;
        
        const row = document.createElement('div');
        row.style.display = 'flex';
        row.style.gap = '8px';
        row.style.marginBottom = '8px';
        row.className = 'multi-input-row';
        
        row.innerHTML = `
            <input type="text" class="${inputClass} admin-form-input" placeholder="${placeholder}" style="flex: 1;">
            <button type="button" class="btn btn-remove-multi" style="padding: 0 14px; font-weight: bold; background: var(--bg-card); border: 1px solid var(--border-color); color: var(--text-color);">-</button>
        `;
        
        container.appendChild(row);
    }
    
    if (e.target.classList.contains('btn-remove-multi')) {
        e.target.closest('.multi-input-row').remove();
    }
    
    const btnExpandMeta = e.target.closest('.btn-expand-meta');
    if (btnExpandMeta) {
        const metaDiv = btnExpandMeta.closest('.track-card').querySelector('.track-expanded-meta');
        if (metaDiv.style.display === 'none' || !metaDiv.style.display) {
            metaDiv.style.display = 'block';
            btnExpandMeta.style.background = 'var(--accent-primary)';
            btnExpandMeta.style.color = '#000';
        } else {
            metaDiv.style.display = 'none';
            btnExpandMeta.style.background = '';
            btnExpandMeta.style.color = '';
        }
    }
});

let currentAnalyzingCard = null;
let pendingACRData = null;
let pendingUploadData = null;

// Mostrar preview de carátula
document.addEventListener('change', (e) => {
    if (e.target.classList.contains('track-cover-input')) {
        const file = e.target.files[0];
        if (file) {
            const previewDiv = e.target.closest('div').querySelector('.track-cover-preview');
            const reader = new FileReader();
            reader.onload = (e) => {
                previewDiv.style.backgroundImage = `url(${e.target.result})`;
                previewDiv.innerHTML = ''; 
            };
            reader.readAsDataURL(file);
        }
    }
});

// Cuando el usuario selecciona un archivo de audio, lanzar ACRCloud primero
document.addEventListener('change', (e) => {
    if (e.target.classList.contains('track-audio-input')) {
        const file = e.target.files[0];
        if (file) {
            currentAnalyzingCard = e.target.closest('.track-card');
            
            // Limpiar inputs visualmente
            currentAnalyzingCard.querySelector('.track-title-input').value = '';
            currentAnalyzingCard.querySelector('.track-artist-input').value = '';
            
            // Analizar inmediatamente
            analyzeCardAudio(currentAnalyzingCard);
        }
    }
});

// Lógica de botones del Modal Legal (alerta de Copyright)
document.getElementById('btn-legal-author-yes')?.addEventListener('click', () => {
    const overlay = document.getElementById('legal-modal-overlay');
    overlay.classList.remove('open');
    
    if (currentAnalyzingCard) {
        // Guardar la declaración en el dataset de la tarjeta
        currentAnalyzingCard.dataset.declaracionDerechos = 'authorized';
        currentAnalyzingCard.dataset.declaracionFecha = new Date().toISOString();
        
        // Desbloquear campos para que el usuario pueda corregir datos si desea
        currentAnalyzingCard.querySelectorAll('.admin-form-input[readonly]').forEach(el => {
            el.readOnly = false;
            el.style.opacity = '';
            el.style.cursor = '';
            el.style.borderColor = '';
            el.title = 'Editando (verificado por ACRCloud)';
        });
        
        // Mostrar badge de autorización en la tarjeta
        const badge = document.createElement('div');
        badge.style.cssText = 'position:absolute;bottom:10px;right:10px;background:rgba(0,255,136,0.15);border:1px solid rgba(0,255,136,0.4);color:#00ff88;padding:3px 10px;border-radius:20px;font-size:0.7rem;font-weight:bold;z-index:5;';
        badge.textContent = '✓ Derechos declarados';
        currentAnalyzingCard.appendChild(badge);
    }
    
    currentAnalyzingCard = null;
    pendingACRData = null;
});

document.getElementById('btn-legal-perms-no')?.addEventListener('click', () => {
    document.getElementById('legal-modal-overlay').classList.remove('open');
    alert('Subida bloqueada: No puedes almacenar ni distribuir contenido con Copyright sin los derechos de emisión.');
    clearCardInputs();
});

document.getElementById('btn-cancel-legal')?.addEventListener('click', () => {
    document.getElementById('legal-modal-overlay').classList.remove('open');
    clearCardInputs();
});

function clearCardInputs() {
    if(currentAnalyzingCard) {
        currentAnalyzingCard.querySelector('.track-audio-input').value = '';
        currentAnalyzingCard.querySelector('.track-title-input').value = '';
        currentAnalyzingCard.querySelector('.track-artist-input').value = '';
        const albumInput = currentAnalyzingCard.querySelector('.track-album-input');
        if(albumInput) albumInput.value = '';
        currentAnalyzingCard.dataset.isrc = '';
    }
    currentAnalyzingCard = null;
    pendingACRData = null;
}

// Extraer snippet de audio en base64
function getAudioSnippetBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => {
            const buffer = e.target.result;
            // 300KB es suficiente para los primeros ~10 segundos de un MP3/M4A comprimido
            const chunk = buffer.slice(0, 300 * 1024);
            const uintArray = new Uint8Array(chunk);
            let binary = '';
            for (let i = 0; i < uintArray.byteLength; i++) {
                binary += String.fromCharCode(uintArray[i]);
            }
            resolve(btoa(binary));
        };
        reader.onerror = reject;
        reader.readAsArrayBuffer(file.slice(0, 300 * 1024));
    });
}

// Analizar una pista con ACRCloud inmediatamente
async function analyzeCardAudio(card) {
    const audioInput = card.querySelector('.track-audio-input');
    const titleInput = card.querySelector('.track-title-input');
    
    titleInput.value = 'Analizando audio... 🎧';
    
    try {
        const file = audioInput.files[0];
        if(!file) return;
        
        let id3Data = {};
        
        // Extraer metadatos ID3 localmente (portada y texto)
        if (window.jsmediatags) {
            await new Promise((resolve) => {
                window.jsmediatags.read(file, {
                    onSuccess: function(tag) {
                        id3Data = tag.tags;
                        const picture = tag.tags.picture;
                        if (picture) {
                            let base64String = "";
                            for (let i = 0; i < picture.data.length; i++) {
                                base64String += String.fromCharCode(picture.data[i]);
                            }
                            const base64 = "data:" + picture.format + ";base64," + window.btoa(base64String);
                            
                            const previewDiv = card.querySelector('.track-cover-preview');
                            const coverInput = card.querySelector('.track-cover-input');
                            if (previewDiv && coverInput && !coverInput.files.length) {
                                previewDiv.style.backgroundImage = `url(${base64})`;
                                previewDiv.innerHTML = '';
                                
                                fetch(base64)
                                    .then(res => res.blob())
                                    .then(blob => {
                                        const ext = picture.format.split('/')[1] || 'jpg';
                                        card._extractedCoverFile = new File([blob], "cover." + ext, { type: picture.format });
                                    }).catch(console.error);
                            }
                        }
                        resolve();
                    },
                    onError: function(error) {
                        console.log("Sin portada ID3 o error:", error.type);
                        resolve();
                    }
                });
            });
        }
        const overlay = card.querySelector('.track-analysis-overlay');
        const overlayText = card.querySelector('.track-analysis-text');
        const overlayProgressFill = card.querySelector('.track-analysis-progress-fill');
        if (overlay) {
            overlay.style.display = 'flex';
            overlayText.textContent = 'Conectando con ACRCloud...';
            overlayProgressFill.style.width = '10%';
        }
        
        const base64Audio = await getAudioSnippetBase64(file);
        const identifyAudioFn = httpsCallable(functions, 'identifyAudio');
        
        // Ejecutar ACRCloud
        let acrData = { recognized: false };
        try {
            const acrRes = await identifyAudioFn({ audioBase64: base64Audio });
            acrData = acrRes.data;
        } catch(e) {
            console.error("ACRCloud error:", e);
        }
        
        if (overlay) {
            overlayText.textContent = 'Procesando acústica neuronal...';
            overlayProgressFill.style.width = '30%';
        }

        // Ejecutar Análisis Neuronal Local (BPM, Compás)
        let neuralResult = null;
        try {
            const { AudioLoader } = await import('./neural/core/audioLoader.js');
            const { AudioAnalysisPipeline } = await import('./neural/analysis/pipeline.js');
            
            const loader = new AudioLoader();
            const pipeline = new AudioAnalysisPipeline();
            
            const audioData = await loader.loadFile(file);
            neuralResult = await pipeline.run(audioData.mono, audioData.sampleRate, audioData.duration, (progress, msg) => {
                if (overlay) {
                    overlayText.textContent = `Acústica: ${msg}...`;
                    // Escalar progreso acústico entre 30% y 95%
                    overlayProgressFill.style.width = `${30 + (progress * 65)}%`;
                }
            });
            
            if (neuralResult) {
                card.querySelector('.track-bpm-input').value = Math.round(neuralResult.bpm * 10) / 10;
                card.querySelector('.track-compas-input').value = neuralResult.timeSignature;
            }
        } catch(e) {
            console.error("Error en análisis neuronal:", e);
        }
        
        if (overlay) {
            overlayProgressFill.style.width = '100%';
            setTimeout(() => { overlay.style.display = 'none'; }, 500);
        }
        
        console.log("Resultado de ACRCloud:", acrData);
        
        if (acrData.recognized) {
            if (acrData.existsInLibrary) {
                alert(`Duplicado detectado: "${acrData.metadata.titulo}" ya existe en la biblioteca global. Se vinculará a tu cuenta.`);
                audioInput.value = ''; // Limpiar archivo
                titleInput.value = '';
                currentAnalyzingCard = null;
            } else {
                // Es conocida comercialmente pero NO ESTÁ en la DB -> ALERTA COPYRIGHT
                pendingACRData = acrData.metadata;
                
                // Función auxiliar para rellenar y bloquear inputs si hay datos oficiales
                const fillAndLock = (selector, acrValue, id3Fallback) => {
                    const el = card.querySelector(selector);
                    if (el) {
                        if (acrValue) {
                            el.value = acrValue;
                            el.readOnly = true;
                            el.style.opacity = '0.75';
                            el.style.cursor = 'not-allowed';
                            el.title = 'Dato bloqueado (Oficial de ACRCloud)';
                        } else if (id3Fallback && !el.value) {
                            el.value = id3Fallback;
                        }
                    }
                };
                
                // Rellenar y bloquear
                fillAndLock('.track-title-input', pendingACRData.titulo, id3Data.title);
                fillAndLock('.track-artist-input', pendingACRData.artista, id3Data.artist);
                fillAndLock('.track-album-input', pendingACRData.album, id3Data.album);
                fillAndLock('.multi-colab', pendingACRData.colaboradores, null);
                fillAndLock('.multi-genre', pendingACRData.genero, id3Data.genre);
                fillAndLock('.multi-production', pendingACRData.produccion, null);
                
                // Formatear año ID3 a fecha (ej: "2021" -> "2021-01-01")
                let id3Date = null;
                if (id3Data.year && id3Data.year.length >= 4) {
                    id3Date = `${id3Data.year.substring(0,4)}-01-01`;
                }
                fillAndLock('.track-publish-input', pendingACRData.fecha_publicacion, id3Date);
                
                card.dataset.isrc = pendingACRData.isrc || `RC-${Date.now().toString().slice(-6)}`;
                
                // Fallback a portada de ACRCloud (Spotify/Deezer) si no se encontró en ID3
                if (pendingACRData.portada_url && !card.querySelector('.track-cover-input').files.length && !card._extractedCoverFile) {
                    const previewDiv = card.querySelector('.track-cover-preview');
                    if (previewDiv) {
                        previewDiv.style.backgroundImage = `url(${pendingACRData.portada_url})`;
                        previewDiv.innerHTML = '';
                        card.dataset.portadaUrlFallback = pendingACRData.portada_url;
                    }
                }
                
                showToast('⚠️ Obra con Copyright detectada. Requiere permisos.');
                
                document.getElementById('legal-step-1').style.display = 'flex';
                document.getElementById('legal-modal-overlay').classList.add('open');
            }
        } else {
            // Obra inédita/independiente (ACRCloud no la conoce)
            titleInput.value = ''; // Limpiar para que puedan escribir
            titleInput.placeholder = 'Obra inédita (rellena los datos)';
            card.dataset.isrc = `RC-${Date.now().toString().slice(-6)}`;
            currentAnalyzingCard = null;
            showToast('✅ Audio analizado: Obra inédita detectada. Puedes llenar los datos manualmente.');
        }
    } catch(err) {
        console.error("Error analizando audio:", err);
        titleInput.value = '';
        titleInput.placeholder = 'Error de análisis (rellena los datos)';
        card.dataset.isrc = `RC-${Date.now().toString().slice(-6)}`;
        currentAnalyzingCard = null;
        alert('Error conectando con la IA de reconocimiento. Por favor revisa la consola (F12).');
    }
}

// Subida final a R2
musicUploadForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    
    const isAlbum = document.querySelector('input[name="upload_type"]:checked').value === 'album';
    const albumName = document.getElementById('album-name-input').value.trim();
    if (isAlbum && !albumName) {
        return alert("Por favor ingresa el nombre del disco.");
    }

    const trackCards = tracksContainer.querySelectorAll('.track-card');
    
    // Tomar la primera carátula como global del disco si es necesario
    const coverFile = trackCards[0]?.querySelector('.track-cover-input')?.files[0] || trackCards[0]?._extractedCoverFile;
    const fallbackUrl = trackCards[0]?.dataset.portadaUrlFallback;
    
    const tracksData = [];
    
    for (let i = 0; i < trackCards.length; i++) {
        const card = trackCards[i];
        const audioFile = card.querySelector('.track-audio-input').files[0];
        const title = card.querySelector('.track-title-input').value.trim();
        const artist = card.querySelector('.track-artist-input').value.trim();
        const creationDate = card.querySelector('.track-creation-input').value;
        const publishDate = card.querySelector('.track-publish-input').value;
        
        const getMulti = (className) => Array.from(card.querySelectorAll(`.${className}`))
            .map(i => i.value.trim()).filter(v => v !== '').join(', ');
            
        const colab = getMulti('multi-colab');
        const genre = getMulti('multi-genre');
        const comp = getMulti('multi-composition');
        const prod = getMulti('multi-production');
        const bpm = parseFloat(card.querySelector('.track-bpm-input').value) || null;
        const compas = card.querySelector('.track-compas-input').value.trim() || null;
        
        if (!audioFile || !title || !artist) {
            return alert(`Faltan datos obligatorios (archivo de audio, nombre o cantante principal) en la Pista ${i + 1}`);
        }
        
        const isrc = card.dataset.isrc || `RC-${Date.now().toString().slice(-6)}`;
        const declaracion = card.dataset.declaracionDerechos || null;
        const declaracionFecha = card.dataset.declaracionFecha || null;
        
        tracksData.push({
            audioFile, title, artist, colab, creationDate, publishDate, genre, comp, prod, isrc, bpm, compas, declaracion, declaracionFecha
        });
    }

    const btnSubmit = document.getElementById('btn-upload-music');
    btnSubmit.disabled = true;
    const btnOriginalHTML = btnSubmit.innerHTML;
    
    try {
        const cfg = await getR2Config();
        if (!cfg) throw new Error("Cloudflare R2 no está configurado.");
        let portada_path = null;
        let portada_url = fallbackUrl || null;
        if (coverFile) {
            btnSubmit.textContent = 'Subiendo portada...';
            const timestamp = Date.now();
            const coverExt = coverFile.name.split('.').pop() || 'jpg';
            const safeName = isAlbum ? albumName.replace(/[^a-z0-9]/gi, '_').toLowerCase() : tracksData[0].title.replace(/[^a-z0-9]/gi, '_').toLowerCase();
            portada_path = `musica/portadas/${timestamp}_${safeName}_cover.${coverExt}`;
            const storageRef = ref(storage, portada_path);
            const uploadTask = await uploadBytesResumable(storageRef, coverFile);
            portada_url = await getDownloadURL(uploadTask.ref);
        }

        for (let i = 0; i < tracksData.length; i++) {
            const track = tracksData[i];
            btnSubmit.textContent = `Subiendo pista ${i + 1} de ${tracksData.length}...`;
            
            // Si es pista 2+ en adelante, generarle ISRC interno si ACRCloud no lo tocó
            if (i > 0 && !track.isrc) {
                // TODO: Aquí también se generará el ISRC Oficial iterativo (ej: CL-RCO-26-00002)
                track.isrc = `RC-${Date.now().toString().slice(-6)}`;
            }
            
            const fileExt = track.audioFile.name.split('.').pop() || 'mp3';
            const safeName = track.title.replace(/[^a-z0-9]/gi, '_').toLowerCase() || `pista_${i+1}`;
            const timestamp = Date.now();
            const filePath = `musica/${timestamp}_${safeName}.${fileExt}`;
            
            await uploadToR2(
                r2ConfigData,
                filePath,
                track.audioFile,
                track.audioFile.type || 'audio/mpeg'
            );
            
            const newDocRef = doc(collection(db, 'coleccion_musical'));
            await setDoc(newDocRef, {
                titulo: track.title || 'Desconocido',
                artista: track.artist || 'Desconocido',
                isrc: track.isrc,
                colaboradores: track.colab,
                genero: track.genre,
                composicion: track.comp,
                produccion: track.prod,
                fecha_creacion: track.creationDate,
                fecha_publicacion: track.publishDate,
                bpm: track.bpm,
                compas: track.compas,
                tipo: isAlbum ? 'album' : 'single',
                album: isAlbum ? albumName : null,
                storage_path: filePath,
                portada_url,
                portada_path,
                declaracion_derechos: track.declaracion,
                declaracion_fecha: track.declaracionFecha,
                fecha_subida: new Date().toISOString(),
                play_count: 0
            });
        }

        showToast(isAlbum ? '✅ Disco analizado y subido exitosamente' : '✅ Canción analizada y subida exitosamente');
        musicUploadForm.reset();
        
        while(tracksContainer.children.length > 1) {
            tracksContainer.removeChild(tracksContainer.lastChild);
        }
        updateTrackLabels();
        pendingUploadData = null;
        
    } catch (err) {
        console.error('Error procesando música:', err);
        alert('Error al procesar: ' + err.message);
    } finally {
        btnSubmit.disabled = false;
        btnSubmit.innerHTML = btnOriginalHTML;
    }
});
