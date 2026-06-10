/**
 * perfilApp.js
 * Lógica principal del Dashboard de Usuario (perfil.html)
 * Maneja: autenticación, tabs, datos del perfil, módulo de música.
 */

import { initializeApp }           from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { initializeAppCheck, ReCaptchaEnterpriseProvider }
                                    from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app-check.js";
import { getAuth, onAuthStateChanged, signOut, createUserWithEmailAndPassword, signInWithEmailAndPassword }
                                    from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { getFirestore, doc, getDoc, setDoc, collection, onSnapshot, query, orderBy, deleteDoc, getDocs }
                                    from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { getStorage, ref, getDownloadURL, uploadBytesResumable }
                                    from "https://www.gstatic.com/firebasejs/10.8.0/firebase-storage.js";
import { getFunctions, httpsCallable }
                                    from "https://www.gstatic.com/firebasejs/10.8.0/firebase-functions.js";

// ── App Check (localhost debug) ──────────────────────────────────────────────
if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = "86e85988-3f3d-4a73-a0fa-3b3461e1ab59";
}

const firebaseConfig = {
    apiKey:            "AIzaSyAW1h7AEYIKegBM6qODoFNRSwSv8m8Tp7I",
    authDomain:        "radio-cola.firebaseapp.com",
    databaseURL:       "https://radio-cola-default-rtdb.firebaseio.com",
    projectId:         "radio-cola",
    storageBucket:     "radio-cola.firebasestorage.app",
    messagingSenderId: "1071959385660",
    appId:             "1:1071959385660:web:9919569ec3e2d57e1e8539"
};

const app       = initializeApp(firebaseConfig);

// DESACTIVAMOS APP CHECK TEMPORALMENTE PARA EVITAR BLOQUEOS LOCALES
// self.FIREBASE_APPCHECK_DEBUG_TOKEN = ...
/*
const appCheck  = initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider('6LfYdQMtAAAAAC-eKqejf7LtLh7Zft5bhsFiJH6T'),
    isTokenAutoRefreshEnabled: true
});
*/

const auth      = getAuth(app);
const db        = getFirestore(app);
const storage   = getStorage(app);
const functions = getFunctions(app);

const ADMIN_EMAIL = "alexgess19@gmail.com";

// ── Elementos DOM ────────────────────────────────────────────────────────────
const authLoading       = document.getElementById('auth-loading');
const profileName       = document.getElementById('profile-name');
const profileEmail      = document.getElementById('profile-email');
const profileInitials   = document.getElementById('profile-avatar-initials');
const profileAvatarImg  = document.getElementById('profile-avatar-img');
const profileRoleBadge  = document.getElementById('profile-role-badge');
const topbarGreeting    = document.getElementById('topbar-greeting');
const topbarLogout      = document.getElementById('topbar-logout');

// ── Auth Guard ───────────────────────────────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
    if (!user) {
        // No hay sesión → redirigir a inicio
        window.location.href = 'index.html';
        return;
    }

    // Cargar datos de Firestore (rol, displayName, etc.)
    let userData = { rol: 'usuario', displayName: user.displayName || '' };
    try {
        const snap = await getDoc(doc(db, 'usuarios', user.uid));
        if (snap.exists()) userData = { ...userData, ...snap.data() };
    } catch (e) {
        console.warn('No se pudo cargar perfil de Firestore:', e);
    }

    // Si no existe el documento, crearlo por primera vez
    if (!(await getDoc(doc(db, 'usuarios', user.uid))).exists()) {
        await setDoc(doc(db, 'usuarios', user.uid), {
            email:       user.email,
            displayName: user.displayName || user.email.split('@')[0],
            rol:         user.email === ADMIN_EMAIL ? 'admin' : 'usuario',
            createdAt:   new Date().toISOString()
        }, { merge: true });
    }

    // Forzar rol admin por email
    let rol = user.email === ADMIN_EMAIL ? 'admin' : (userData.rol || 'usuario');

    // Verificar si está en la colección admins (para admins adicionales)
    if (rol !== 'admin') {
        try {
            const adminKey = user.email.replace(/[@.]/g, '_');
            const adminDoc = await getDoc(doc(db, "admins", adminKey));
            if (adminDoc.exists()) {
                rol = 'admin';
            }
        } catch (e) {
            console.warn('Error al verificar admins adicionales:', e);
        }
    }

    renderProfile(user, userData, rol);
    setupTabs(user, rol);
    setupLogout();
    loadMusicTab(user, rol);
    
    // Chequear si el perfil está incompleto (ej. inició con Google)
    checkCompleteProfile(user, userData);

    // Ocultar pantalla de carga
    authLoading.style.opacity = '0';
    setTimeout(() => authLoading.style.display = 'none', 400);
});

// ── Renderizar datos del perfil ──────────────────────────────────────────────
function renderProfile(user, userData, rol) {
    const name = userData.displayName || user.email.split('@')[0];
    const initials = name.slice(0, 2).toUpperCase();

    profileName.textContent    = name;
    profileEmail.textContent   = user.email;
    profileInitials.textContent = initials;
    topbarGreeting.textContent  = `Hola, ${name.split(' ')[0]}`;

    if (user.photoURL) {
        profileAvatarImg.src = user.photoURL;
        profileAvatarImg.style.display = 'block';
        profileInitials.style.display  = 'none';
    }

    // Badge de rol
    profileRoleBadge.textContent = rol === 'admin' ? '⚡ Administrador'
                                  : rol === 'locutor' ? '🎙 Locutor'
                                  : '🎵 Usuario';
    profileRoleBadge.className = `profile-role-badge ${rol}`;

    // Mostrar pestaña de admin solo si corresponde
    if (rol === 'admin') {
        document.getElementById('nav-admin').style.display = 'flex';
        document.getElementById('admin-divider').style.display = 'block';
        const switchAdminBtn = document.getElementById('switch-admin-btn');
        if (switchAdminBtn) switchAdminBtn.style.display = 'flex';
    }
}

// ── Sidebar Toggle ───────────────────────────────────────────────────────────
const sidebarToggleBtn = document.getElementById('perfil-sidebar-toggle');
if (sidebarToggleBtn) {
    sidebarToggleBtn.addEventListener('click', () => {
        document.body.classList.toggle('sidebar-collapsed');
    });
}

// ── Sistema de Tabs ──────────────────────────────────────────────────────────
function setupTabs(user, rol) {
    const navItems = document.querySelectorAll('.sidebar-nav-item');
    const tabPanes = document.querySelectorAll('.tab-pane');

    // Cargar iframes lazy (solo cuando se activa el tab)
    const iframeMap = {
        transmisor: 'transmisor.html',
        editor:     'editor.html',
        admin:      'administrador.html'
    };

    const loadedTabs = new Set();

    function activateTab(tabName) {
        navItems.forEach(btn => btn.classList.toggle('active', btn.dataset.tab === tabName));
        tabPanes.forEach(pane => {
            const isTarget = pane.id === `tab-${tabName}`;
            pane.classList.toggle('active', isTarget);
        });

        // Carga lazy del iframe
        if (iframeMap[tabName] && !loadedTabs.has(tabName)) {
            const iframe = document.getElementById(`iframe-${tabName}`);
            if (iframe) {
                iframe.src = iframeMap[tabName];
                loadedTabs.add(tabName);
            }
        }
    }

    // Activar pestaña por defecto según rol
    if (rol === 'usuario') {
        activateTab('musica');
    } else {
        // Locutores y Admins inician en Transmisor por defecto
        activateTab('transmisor');
    }

    navItems.forEach(btn => {
        btn.addEventListener('click', () => activateTab(btn.dataset.tab));
    });
}

// ── Logout ───────────────────────────────────────────────────────────────────
function setupLogout() {
    const handleLogout = async () => {
        await signOut(auth);
        window.location.href = 'index.html';
    };
    
    topbarLogout?.addEventListener('click', handleLogout);
    
    const sidebarLogout = document.getElementById('sidebar-logout');
    sidebarLogout?.addEventListener('click', handleLogout);
}

// ── Módulo de Música ─────────────────────────────────────────────────────────
import { uploadToR2 } from './r2Uploader.js';
import { AudioLoader } from './neural/core/audioLoader.js';
import { AudioAnalysisPipeline } from './neural/analysis/pipeline.js';

let r2ConfigData   = null;
let pendingACRData = null;
let pendingUploadData = null;
let currentAnalyzingCard = null;

async function getR2Config() {
    if (r2ConfigData) return r2ConfigData;
    try {
        const docSnap = await getDoc(doc(db, "settings", "r2"));
        if (docSnap.exists()) {
            r2ConfigData = docSnap.data();
            return r2ConfigData;
        }
    } catch(e) { console.error("Error R2:", e); }
    return null;
}

async function loadMusicTab(user, rol) {
    const container = document.getElementById('musica-layout');
    if (!container) return;

    // Renderizar módulo de carga + biblioteca
    container.innerHTML = getMusicaModuleHTML();
    initMusicUpload(user, rol);
    loadMusicLibrary(user, rol);
}

function getMusicaModuleHTML() {
    return `
    <!-- Submenú Música -->
    <div style="display:flex; gap:10px; margin-bottom: 20px; border-bottom: 1px solid rgba(255,255,255,0.05); padding-bottom: 15px;">
        <button id="btn-view-library" class="btn-topbar primary" style="border-radius:8px; padding:8px 16px;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
            Mi Biblioteca
        </button>
        <button id="btn-view-upload" class="btn-topbar" style="border-radius:8px; padding:8px 16px;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
            Subir Música
        </button>
    </div>

    <!-- Modal Legal -->
    <div id="legal-modal-overlay" class="modal-overlay" style="display:none; position:fixed; inset:0; background:rgba(0,0,0,0.7); z-index:1000; align-items:center; justify-content:center;">
        <div style="background:#0d0c18; border:1px solid rgba(0,243,255,0.2); border-radius:16px; padding:32px; max-width:480px; width:90%; text-align:center;">
            <h3 style="font-size:1.3rem; margin-bottom:10px;">Declaración de Derechos</h3>
            <p style="color:#797885; font-size:0.9rem; margin-bottom:24px;">¿Eres el autor o tienes derechos de reproducción de esta obra?</p>
            <div style="display:flex; gap:12px; margin-bottom:16px;">
                <button id="btn-legal-author-yes" style="flex:1; padding:12px; background:rgba(0,243,255,0.1); border:1px solid rgba(0,243,255,0.3); border-radius:8px; color:#00f3ff; cursor:pointer; font-weight:600; font-size:0.9rem;">✓ Sí, tengo los derechos</button>
                <button id="btn-legal-perms-no" style="flex:1; padding:12px; background:rgba(255,0,85,0.1); border:1px solid rgba(255,0,85,0.3); border-radius:8px; color:#ff0055; cursor:pointer; font-weight:600; font-size:0.9rem;">✗ No los tengo</button>
            </div>
            <button id="btn-cancel-legal" style="width:100%; padding:10px; background:rgba(255,255,255,0.05); border:1px solid rgba(255,255,255,0.1); border-radius:8px; color:#797885; cursor:pointer;">Cancelar subida</button>
        </div>
    </div>

    <!-- Módulo de Carga -->
    <div class="card" id="card-music-upload" style="display:none;">
        <div class="card-header">
            <h3 class="card-title">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                Subir Música
            </h3>
        </div>
        <div style="padding:0 20px 20px;">
            <form id="music-upload-form" style="display:flex; flex-direction:column; gap:20px;">
                
                <!-- ¿Álbum o Single? -->
                <div style="display:flex; gap:10px; flex-wrap:wrap;">
                    <label style="display:flex; align-items:center; gap:8px; cursor:pointer; padding:10px 18px; border-radius:8px; border:1px solid rgba(255,255,255,0.1); font-size:0.88rem;">
                        <input type="radio" name="upload-type" id="type-single" value="single" checked> Single
                    </label>
                    <label style="display:flex; align-items:center; gap:8px; cursor:pointer; padding:10px 18px; border-radius:8px; border:1px solid rgba(255,255,255,0.1); font-size:0.88rem;">
                        <input type="radio" name="upload-type" id="type-album" value="album"> Álbum / EP
                    </label>
                </div>

                <!-- Nombre del álbum (oculto si es single) -->
                <div id="album-fields" style="display:none; gap:10px; flex-direction:column;">
                    <input type="text" id="album-name-input" class="admin-form-input" placeholder="Nombre del Álbum / EP" style="padding:10px 14px; border:1px solid rgba(255,255,255,0.1); border-radius:8px; background:rgba(255,255,255,0.03); color:#fff;">
                </div>

                <!-- Portada global (solo álbum) -->
                <div id="album-cover-area" style="display:none; position:relative; border:1px dashed rgba(0,243,255,0.25); border-radius:12px; padding:20px; text-align:center; cursor:pointer; overflow:hidden;">
                    <div id="album-cover-preview" style="min-height:80px; display:flex; flex-direction:column; align-items:center; gap:8px; pointer-events:none;">
                        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="rgba(0,243,255,0.4)" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="2"/><polyline points="21 15 16 10 5 21"/></svg>
                        <span style="font-size:0.8rem; color:#797885;">Portada del Álbum</span>
                    </div>
                    <input type="file" id="album-cover-input" accept="image/*" style="position:absolute;inset:0;opacity:0;cursor:pointer;">
                </div>

                <!-- Contenedor de pistas -->
                <div id="tracks-container"></div>

                <button type="button" id="btn-add-track" style="display:none; padding:10px; border:1px dashed rgba(0,243,255,0.25); border-radius:8px; background:transparent; color:#00f3ff; cursor:pointer; font-size:0.85rem;">
                    + Añadir otra pista
                </button>

                <button type="submit" id="btn-upload-music" class="btn" style="padding:14px; font-weight:700; font-size:1rem;">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                    Subir a la Biblioteca
                </button>
            </form>
        </div>
    </div>

    <!-- Biblioteca Musical -->
    <div class="card" id="card-music-library">
        <div class="card-header" style="flex-wrap:wrap; gap:10px;">
            <div style="display:flex; align-items:center; gap:10px; width:100%;">
                <h3 class="card-title">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
                    Biblioteca
                </h3>
                <span id="library-count" style="font-size:0.8rem; color:#797885; margin-left:auto;"></span>
            </div>
            <div style="display:flex; gap:10px; flex-wrap:wrap; width:100%; margin-top:10px;">
                <input type="text" id="lib-search" placeholder="Buscar canción o artista..." style="flex:2; min-width:150px; width:auto; padding:8px 12px; border:1px solid rgba(255,255,255,0.1); border-radius:8px; background:rgba(255,255,255,0.03); color:#fff; font-size:0.85rem;">
                <select id="lib-sort" style="flex:1; width:auto; min-width:130px; padding:8px 12px; border:1px solid rgba(255,255,255,0.1); border-radius:8px; background:rgba(13,12,24,1); color:#fff; font-size:0.85rem; appearance:auto;">
                    <option value="fecha_desc">Recientes primero</option>
                    <option value="fecha_asc">Antiguos primero</option>
                    <option value="alfa_asc">A - Z (Título)</option>
                    <option value="alfa_desc">Z - A (Título)</option>
                </select>
                <select id="lib-group" style="flex:1; width:auto; min-width:130px; padding:8px 12px; border:1px solid rgba(255,255,255,0.1); border-radius:8px; background:rgba(13,12,24,1); color:#fff; font-size:0.85rem; appearance:auto;">
                    <option value="none">Sin agrupar</option>
                    <option value="artista">Agrupar por Artista</option>
                    <option value="genero">Agrupar por Género</option>
                    <option value="anio">Agrupar por Año</option>
                </select>
            </div>
        </div>
        <div id="music-library-list" style="padding:20px; display:flex; flex-direction:column; gap:20px;">
            <div style="color:#797885; font-size:0.9rem; text-align:center;">Cargando biblioteca...</div>
        </div>
    </div>
    `;
}

// ── Inicializar upload ────────────────────────────────────────────────────────
function initMusicUpload(user, rol) {
    // Submenú toggle
    const btnLib = document.getElementById('btn-view-library');
    const btnUp = document.getElementById('btn-view-upload');
    const cardLib = document.getElementById('card-music-library');
    const cardUp = document.getElementById('card-music-upload');

    if (btnLib && btnUp && cardLib && cardUp) {
        btnLib.addEventListener('click', () => {
            btnLib.classList.add('primary');
            btnUp.classList.remove('primary');
            cardLib.style.display = 'flex';
            cardUp.style.display = 'none';
        });
        btnUp.addEventListener('click', () => {
            btnUp.classList.add('primary');
            btnLib.classList.remove('primary');
            cardUp.style.display = 'flex';
            cardLib.style.display = 'none';
        });
    }

    // Toggle álbum/single
    document.querySelectorAll('input[name="upload-type"]').forEach(radio => {
        radio.addEventListener('change', () => {
            const isAlbum = document.getElementById('type-album').checked;
            document.getElementById('album-fields').style.display = isAlbum ? 'flex' : 'none';
            document.getElementById('album-cover-area').style.display = isAlbum ? 'block' : 'none';
            document.getElementById('btn-add-track').style.display = isAlbum ? 'block' : 'none';
            // Asegurar al menos 1 tarjeta
            if (!document.getElementById('tracks-container').children.length) addTrackCard();
        });
    });

    // Agregar primera pista
    addTrackCard();

    // Botón añadir pista
    document.getElementById('btn-add-track')?.addEventListener('click', addTrackCard);

    // Preview portada álbum
    document.getElementById('album-cover-input')?.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const preview = document.getElementById('album-cover-preview');
        const url = URL.createObjectURL(file);
        preview.style.backgroundImage = `url(${url})`;
        preview.style.backgroundSize = 'cover';
        preview.style.backgroundPosition = 'center';
        preview.style.height = '120px';
        preview.innerHTML = '';
    });

    // Submit
    document.getElementById('music-upload-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        handleUploadSubmit(user, rol);
    });

    // Legal modal buttons
    document.getElementById('btn-legal-author-yes')?.addEventListener('click', () => {
        hideLegalModal();
        if (currentAnalyzingCard) {
            currentAnalyzingCard.dataset.declaracionDerechos = 'authorized';
            currentAnalyzingCard.dataset.declaracionFecha = new Date().toISOString();
            // Desbloquear campos
            currentAnalyzingCard.querySelectorAll('input[readonly]').forEach(el => {
                el.readOnly = false;
                el.style.opacity = '';
            });
            // Badge verde
            const badge = document.createElement('div');
            badge.style.cssText = 'position:absolute;bottom:8px;right:8px;background:rgba(0,255,136,0.15);border:1px solid rgba(0,255,136,0.4);color:#00ff88;padding:3px 10px;border-radius:20px;font-size:0.7rem;font-weight:bold;';
            badge.textContent = '✓ Derechos declarados';
            currentAnalyzingCard.appendChild(badge);
        }
        currentAnalyzingCard = null;
        pendingACRData = null;
    });

    document.getElementById('btn-legal-perms-no')?.addEventListener('click', () => {
        hideLegalModal();
        alert('Subida bloqueada: necesitas los derechos de emisión para esta obra.');
        clearCurrentCard();
    });

    document.getElementById('btn-cancel-legal')?.addEventListener('click', () => {
        hideLegalModal();
        clearCurrentCard();
    });
}

function showLegalModal() {
    const modal = document.getElementById('legal-modal-overlay');
    if (modal) { modal.style.display = 'flex'; }
}

function hideLegalModal() {
    const modal = document.getElementById('legal-modal-overlay');
    if (modal) { modal.style.display = 'none'; }
}

function clearCurrentCard() {
    if (currentAnalyzingCard) {
        currentAnalyzingCard.querySelector('.track-audio-input').value = '';
        currentAnalyzingCard.querySelector('.track-title-input').value = '';
        currentAnalyzingCard.querySelector('.track-artist-input').value = '';
    }
    currentAnalyzingCard = null;
    pendingACRData = null;
}

// ── Crear tarjeta de pista ────────────────────────────────────────────────────
function addTrackCard() {
    const container = document.getElementById('tracks-container');
    const index = container.children.length + 1;

    const card = document.createElement('div');
    card.className = 'track-card';
    card.style.cssText = 'background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.07); border-radius:12px; padding:18px; position:relative; overflow:hidden; margin-bottom:12px;';
    card.innerHTML = `
        <div style="font-size:0.7rem; font-weight:700; color:#00f3ff; margin-bottom:12px; text-transform:uppercase; letter-spacing:1px;">Pista ${index}</div>

        <!-- Overlay análisis -->
        <div class="track-analysis-overlay" style="display:none; position:absolute; inset:0; background:rgba(5,4,10,0.88); backdrop-filter:blur(6px); z-index:10; flex-direction:column; align-items:center; justify-content:center; gap:10px;">
            <svg class="spinner" width="36" height="36" viewBox="0 0 50 50" style="animation:rotate 2s linear infinite;">
                <circle cx="25" cy="25" r="20" fill="none" stroke="#00f3ff" stroke-width="4" stroke-dasharray="1,200" stroke-linecap="round" style="animation:dash 1.5s ease-in-out infinite;"></circle>
            </svg>
            <span class="track-analysis-text" style="font-size:0.85rem; color:#00f3ff; font-weight:600;">Analizando...</span>
            <div style="width:60%; height:3px; background:rgba(255,255,255,0.1); border-radius:2px; overflow:hidden;">
                <div class="track-analysis-progress-fill" style="width:0%; height:100%; background:#00f3ff; transition:width 0.2s;"></div>
            </div>
        </div>

        <!-- Fila audio + carátula + info -->
        <div style="display:flex; gap:12px; align-items:stretch;">
            <!-- Audio -->
            <div style="position:relative; width:56px; flex-shrink:0;">
                <div style="width:56px; height:100%; min-height:110px; background:rgba(0,243,255,0.08); border:1px dashed rgba(0,243,255,0.4); border-radius:8px; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:6px; pointer-events:none;">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#00f3ff" stroke-width="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                    <span style="writing-mode:vertical-rl; transform:rotate(180deg); font-weight:800; font-size:0.7rem; letter-spacing:2px; color:#00f3ff;">AUDIO</span>
                </div>
                <input type="file" class="track-audio-input" accept="audio/*" required style="position:absolute; inset:0; opacity:0; cursor:pointer; z-index:5;">
            </div>

            <!-- Carátula -->
            <div style="position:relative; width:110px; height:110px; flex-shrink:0; border-radius:8px; overflow:hidden;">
                <div class="track-cover-preview" style="width:100%; height:100%; background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.08); border-radius:8px; display:flex; flex-direction:column; align-items:center; justify-content:center; background-size:cover; background-position:center; pointer-events:none;">
                    <svg class="placeholder-icon" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#797885" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="2"/><polyline points="21 15 16 10 5 21"/></svg>
                    <span style="font-size:0.65rem; color:#797885; margin-top:6px; text-align:center;">Añadir<br>Portada</span>
                </div>
                <input type="file" class="track-cover-input" accept="image/*" style="position:absolute; inset:0; opacity:0; cursor:pointer; z-index:5;">
            </div>

            <!-- Info principal -->
            <div style="flex:1; display:flex; flex-direction:column; gap:7px;">
                <input type="text" class="track-title-input" required placeholder="Nombre de la canción" style="padding:9px 12px; border:1px solid rgba(255,255,255,0.1); border-radius:6px; background:rgba(255,255,255,0.05); color:#fff; font-size:1rem; font-weight:700; width:100%;">
                <input type="text" class="track-album-input" placeholder="Álbum" style="padding:8px 12px; border:1px solid rgba(255,255,255,0.07); border-radius:6px; background:rgba(255,255,255,0.03); color:#797885; width:100%; font-size:0.85rem;">
                <input type="text" class="track-artist-input" required placeholder="Artista principal" style="padding:8px 12px; border:1px solid rgba(0,243,255,0.3); border-radius:6px; background:rgba(0,243,255,0.05); color:#00f3ff; width:100%; font-size:0.85rem;">
            </div>
        </div>

        <!-- Fila detalles -->
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:12px; border-top:1px solid rgba(255,255,255,0.06); padding-top:12px;">
            <input type="text" class="multi-colab" placeholder="Colaboradores" style="padding:8px 12px; border:1px solid rgba(255,255,255,0.07); border-radius:6px; background:rgba(255,255,255,0.03); color:#f0f0f5; font-size:0.82rem;">
            <input type="text" class="multi-genre" placeholder="Género" style="padding:8px 12px; border:1px solid rgba(255,255,255,0.07); border-radius:6px; background:rgba(255,255,255,0.03); color:#f0f0f5; font-size:0.82rem;">
            <input type="text" class="multi-composition" placeholder="Composición y Letra" style="padding:8px 12px; border:1px solid rgba(255,255,255,0.07); border-radius:6px; background:rgba(255,255,255,0.03); color:#f0f0f5; font-size:0.82rem;">
            <input type="text" class="multi-production" placeholder="Producción / Sello" style="padding:8px 12px; border:1px solid rgba(255,255,255,0.07); border-radius:6px; background:rgba(255,255,255,0.03); color:#f0f0f5; font-size:0.82rem;">
            <input type="date" class="track-publish-input" title="Fecha de lanzamiento" style="padding:8px 12px; border:1px solid rgba(255,255,255,0.07); border-radius:6px; background:rgba(255,255,255,0.03); color:#797885; font-size:0.82rem;">
            <div style="display:flex; gap:8px;">
                <input type="number" class="track-bpm-input" placeholder="BPM" step="0.1" style="flex:1; padding:8px 12px; border:1px solid rgba(0,243,255,0.2); border-radius:6px; background:rgba(0,243,255,0.03); color:#00f3ff; font-size:0.82rem;">
                <input type="text" class="track-compas-input" placeholder="Compás" style="flex:1; padding:8px 12px; border:1px solid rgba(255,255,255,0.07); border-radius:6px; background:rgba(255,255,255,0.03); color:#f0f0f5; font-size:0.82rem;">
            </div>
        </div>

        ${index > 1 ? '<button type="button" class="btn-remove-track" style="position:absolute;top:10px;right:10px;background:rgba(255,0,85,0.1);border:1px solid rgba(255,0,85,0.2);color:#ff0055;width:28px;height:28px;border-radius:6px;cursor:pointer;display:flex;align-items:center;justify-content:center;" title="Quitar pista"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>' : ''}
    `;

    // Preview carátula de la pista
    card.querySelector('.track-cover-input').addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const preview = card.querySelector('.track-cover-preview');
        preview.style.backgroundImage = `url(${URL.createObjectURL(file)})`;
        preview.style.backgroundSize = 'cover';
        preview.style.backgroundPosition = 'center';
        preview.innerHTML = '';
    });

    // Eliminar pista
    card.querySelector('.btn-remove-track')?.addEventListener('click', () => card.remove());

    // ── Al seleccionar audio → analizar ──────────────────────────────────────
    card.querySelector('.track-audio-input').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        currentAnalyzingCard = card;
        await analyzeCardAudio(card, file);
    });

    container.appendChild(card);
}

// ── Analizar audio (ACRCloud + neural BPM) ───────────────────────────────────
async function analyzeCardAudio(card, file) {
    const overlay    = card.querySelector('.track-analysis-overlay');
    const overlayTxt = card.querySelector('.track-analysis-text');
    const progressFill = card.querySelector('.track-analysis-progress-fill');

    const setProgress = (pct, txt) => {
        if (overlayTxt) overlayTxt.textContent = txt;
        if (progressFill) progressFill.style.width = `${Math.round(pct * 100)}%`;
    };

    overlay.style.display = 'flex';
    setProgress(0, 'Leyendo etiquetas ID3...');

    // 1. Leer ID3 tags
    let id3Data = {};
    if (window.jsmediatags) {
        await new Promise(resolve => {
            window.jsmediatags.read(file, {
                onSuccess(tag) {
                    id3Data = tag.tags;
                    const picture = tag.tags.picture;
                    if (picture) {
                        let b64 = '';
                        for (let i = 0; i < picture.data.length; i++) b64 += String.fromCharCode(picture.data[i]);
                        const dataUrl = `data:${picture.format};base64,${btoa(b64)}`;
                        const coverPreview = card.querySelector('.track-cover-preview');
                        const coverInput  = card.querySelector('.track-cover-input');
                        if (coverPreview && (!coverInput.files || !coverInput.files.length)) {
                            coverPreview.style.backgroundImage = `url(${dataUrl})`;
                            coverPreview.style.backgroundSize = 'cover';
                            coverPreview.style.backgroundPosition = 'center';
                            coverPreview.innerHTML = '';
                            fetch(dataUrl).then(r => r.blob()).then(blob => {
                                card._extractedCoverFile = new File([blob], `cover.${picture.format.split('/')[1]||'jpg'}`, { type: picture.format });
                            });
                        }
                    }
                    resolve();
                },
                onError() { resolve(); }
            });
        });
    }

    setProgress(0.05, 'Conectando con ACRCloud...');

    // 2. ACRCloud recognition
    const identifyAudio = httpsCallable(functions, 'identifyAudio');
    let acrData = null;
    try {
        const snippetBase64 = await getAudioSnippetBase64(file);
        const result = await identifyAudio({ audioBase64: snippetBase64 });
        acrData = result.data;
        console.log('ACRCloud:', acrData);
    } catch(e) {
        console.warn('ACRCloud no disponible:', e);
    }

    setProgress(0.15, 'Análisis acústico (BPM)...');

    // 3. Neural BPM analysis
    let bpmResult = null;
    try {
        const loader   = new AudioLoader();
        const audioData = await loader.load(file, (p) => setProgress(0.15 + p * 0.7, `Análisis acústico ${Math.round(p*100)}%`));
        const pipeline = new AudioAnalysisPipeline();
        bpmResult = await pipeline.run(audioData.samples, audioData.sampleRate, (p, txt) => setProgress(0.85 + p * 0.13, txt));
    } catch(e) {
        console.warn('Error BPM neural:', e);
    }

    setProgress(1, 'Completado ✓');
    await new Promise(r => setTimeout(r, 600));
    overlay.style.display = 'none';

    // 4. Rellenar campos
    const fillAndLock = (selector, acrVal, id3Fallback) => {
        const el = card.querySelector(selector);
        if (!el) return;
        if (acrVal) {
            el.value = acrVal;
            el.readOnly = true;
            el.style.opacity = '0.75';
        } else if (id3Fallback && !el.value) {
            el.value = id3Fallback;
        }
    };

    if (acrData?.recognized) {
        const meta = acrData.metadata;
        fillAndLock('.track-title-input',  meta.titulo,    id3Data.title);
        fillAndLock('.track-artist-input', meta.artista,   id3Data.artist);
        fillAndLock('.track-album-input',  meta.album,     id3Data.album);
        fillAndLock('.multi-colab',        meta.colaboradores, null);
        fillAndLock('.multi-genre',        meta.genero,    id3Data.genre);
        fillAndLock('.multi-production',   meta.produccion, null);
        fillAndLock('.track-publish-input', meta.fecha_publicacion, null);
        card.dataset.isrc = meta.isrc || `RC-${Date.now().toString().slice(-6)}`;

        // Portada desde URL
        if (meta.portada_url) {
            const preview = card.querySelector('.track-cover-preview');
            preview.style.backgroundImage = `url(${meta.portada_url})`;
            preview.style.backgroundSize = 'cover';
            preview.style.backgroundPosition = 'center';
            preview.innerHTML = '';
            card._acrCoverUrl = meta.portada_url;
        }

        // Copyright → modal
        if (acrData.existsInLibrary) {
            // Ya existe, no preguntar
        } else {
            // Mostrar modal de derechos
            currentAnalyzingCard = card;
            pendingACRData = meta;
            showLegalModal();
        }
    } else {
        // Sin reconocimiento: rellenar desde ID3
        fillAndLock('.track-title-input',  null, id3Data.title);
        fillAndLock('.track-artist-input', null, id3Data.artist);
        fillAndLock('.track-album-input',  null, id3Data.album);
        fillAndLock('.multi-genre',        null, id3Data.genre);
        card.dataset.isrc = `RC-${Date.now().toString().slice(-6)}`;
    }

    // BPM y compás
    if (bpmResult) {
        const bpmEl = card.querySelector('.track-bpm-input');
        const compasEl = card.querySelector('.track-compas-input');
        if (bpmEl && bpmResult.bpm)    { bpmEl.value = bpmResult.bpm; bpmEl.readOnly = true; bpmEl.style.opacity = '0.75'; }
        if (compasEl && bpmResult.compas) { compasEl.value = bpmResult.compas; compasEl.readOnly = true; compasEl.style.opacity = '0.75'; }
    }
}

// ── Snippet de audio para ACRCloud ────────────────────────────────────────────
function getAudioSnippetBase64(file) {
    return new Promise((resolve, reject) => {
        const slice = file.slice(0, 1024 * 1024); // 1MB
        const reader = new FileReader();
        reader.onload = (e) => {
            const bytes = new Uint8Array(e.target.result);
            let binary = '';
            for (let b of bytes) binary += String.fromCharCode(b);
            resolve(btoa(binary));
        };
        reader.onerror = reject;
        reader.readAsArrayBuffer(slice);
    });
}

// ── Subida a R2 + Firestore ───────────────────────────────────────────────────
async function handleUploadSubmit(user, rol) {
    const isAlbum   = document.getElementById('type-album').checked;
    const albumName = document.getElementById('album-name-input').value.trim();
    const cards     = document.querySelectorAll('#tracks-container .track-card');
    const coverInput = document.getElementById('album-cover-input');
    const coverFile  = isAlbum && coverInput?.files?.length ? coverInput.files[0] : null;
    let fallbackUrl  = null;

    const tracksData = [];
    for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        const audioFile = card.querySelector('.track-audio-input').files[0];
        const trackCover = card.querySelector('.track-cover-input').files[0] || card._extractedCoverFile;
        const title  = card.querySelector('.track-title-input').value.trim();
        const artist = card.querySelector('.track-artist-input').value.trim();
        const bpm    = parseFloat(card.querySelector('.track-bpm-input').value) || null;
        const compas = card.querySelector('.track-compas-input').value.trim() || null;
        const isrc   = card.dataset.isrc || `RC-${Date.now().toString().slice(-6)}`;
        const declaracion = card.dataset.declaracionDerechos || null;
        const declaracionFecha = card.dataset.declaracionFecha || null;

        if (!audioFile || !title || !artist) {
            return alert(`Faltan datos en la Pista ${i + 1} (audio, título o artista).`);
        }

        tracksData.push({
            audioFile, trackCover, title, artist, isrc, bpm, compas,
            declaracion, declaracionFecha,
            colab:        card.querySelector('.multi-colab').value.trim(),
            genre:        card.querySelector('.multi-genre').value.trim(),
            comp:         card.querySelector('.multi-composition').value.trim(),
            prod:         card.querySelector('.multi-production').value.trim(),
            publishDate:  card.querySelector('.track-publish-input').value || null,
            acrCoverUrl:  card._acrCoverUrl || null
        });
    }

    const btn = document.getElementById('btn-upload-music');
    btn.disabled = true;
    const originalText = btn.innerHTML;

    try {
        const cfg = await getR2Config();
        if (!cfg) throw new Error("Cloudflare R2 no está configurado.");

        // Subir portada de álbum (si aplica)
        let portadaUrl = null;
        if (coverFile) {
            btn.textContent = 'Subiendo portada del álbum...';
            const ext = coverFile.name.split('.').pop() || 'jpg';
            const safeName = albumName.replace(/[^a-z0-9]/gi, '_').toLowerCase();
            const path = `musica/portadas/${Date.now()}_${safeName}.${ext}`;
            const storageRef = ref(storage, path);
            const task = await uploadBytesResumable(storageRef, coverFile);
            portadaUrl = await getDownloadURL(task.ref);
        }

        for (let i = 0; i < tracksData.length; i++) {
            const track = tracksData[i];
            btn.textContent = `Subiendo pista ${i + 1} de ${tracksData.length}...`;

            // Portada individual de pista
            let trackPortadaUrl = portadaUrl || track.acrCoverUrl || null;
            if (!trackPortadaUrl && track.trackCover) {
                const ext = track.trackCover.name.split('.').pop() || 'jpg';
                const safeName = track.title.replace(/[^a-z0-9]/gi, '_').toLowerCase();
                const path = `musica/portadas/${Date.now()}_${safeName}_cover.${ext}`;
                const storageRef = ref(storage, path);
                const task = await uploadBytesResumable(storageRef, track.trackCover);
                trackPortadaUrl = await getDownloadURL(task.ref);
            }

            // Audio a R2
            const ext = track.audioFile.name.split('.').pop() || 'mp3';
            const safeName = track.title.replace(/[^a-z0-9]/gi, '_').toLowerCase();
            const filePath = `musica/${Date.now()}_${safeName}.${ext}`;
            await uploadToR2(cfg, filePath, track.audioFile, track.audioFile.type || 'audio/mpeg');

            // Documento en Firestore
            const newRef = doc(collection(db, 'coleccion_musical'));
            await setDoc(newRef, {
                titulo:                track.title,
                artista:               track.artist,
                isrc:                  track.isrc,
                colaboradores:         track.colab,
                genero:                track.genre,
                composicion:           track.comp,
                produccion:            track.prod,
                fecha_publicacion:     track.publishDate,
                bpm:                   track.bpm,
                compas:                track.compas,
                tipo:                  isAlbum ? 'album' : 'single',
                album:                 isAlbum ? albumName : null,
                storage_path:          filePath,
                portada_url:           trackPortadaUrl,
                declaracion_derechos:  track.declaracion,
                declaracion_fecha:     track.declaracionFecha,
                subido_por:            user.uid,
                subido_por_email:      user.email,
                fecha_subida:          new Date().toISOString(),
                play_count:            0
            });
        }

        showToastPerfil(isAlbum ? '✅ Álbum subido exitosamente' : '✅ Canción subida exitosamente');
        document.getElementById('music-upload-form').reset();
        document.getElementById('tracks-container').innerHTML = '';
        addTrackCard();
        loadMusicLibrary(user, rol);

    } catch(err) {
        console.error('Error subida:', err);
        alert('Error al subir: ' + err.message);
    } finally {
        btn.disabled = false;
        btn.innerHTML = originalText;
    }
}

let allLibraryTracks = [];
let libraryUserUid = null;
let libraryUserRol = null;

async function loadMusicLibrary(user, rol) {
    libraryUserUid = user.uid;
    libraryUserRol = rol;
    const listEl = document.getElementById('music-library-list');
    if (!listEl) return;

    listEl.innerHTML = '<div style="color:#797885;font-size:0.9rem;padding:20px 0;text-align:center;">Cargando...</div>';

    const q = query(collection(db, 'coleccion_musical'), orderBy('fecha_subida', 'desc'));
    onSnapshot(q, (snap) => {
        const all = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        allLibraryTracks = rol === 'admin' ? all : all.filter(t => t.subido_por === user.uid);
        renderLibrary();
    });

    // Event listeners para filtros
    document.getElementById('lib-search')?.addEventListener('input', renderLibrary);
    document.getElementById('lib-sort')?.addEventListener('change', renderLibrary);
    document.getElementById('lib-group')?.addEventListener('change', renderLibrary);
}

function renderLibrary() {
    const listEl = document.getElementById('music-library-list');
    const countEl = document.getElementById('library-count');
    if (!listEl) return;

    const searchTerm = (document.getElementById('lib-search')?.value || '').toLowerCase();
    const sortMode = document.getElementById('lib-sort')?.value || 'fecha_desc';
    const groupMode = document.getElementById('lib-group')?.value || 'none';

    // 1. Filtrar
    let filtered = allLibraryTracks.filter(t => 
        (t.titulo || '').toLowerCase().includes(searchTerm) || 
        (t.artista || '').toLowerCase().includes(searchTerm)
    );

    countEl.textContent = `${filtered.length} pista${filtered.length !== 1 ? 's' : ''}`;

    if (!filtered.length) {
        listEl.innerHTML = '<div style="color:#797885;font-size:0.9rem;padding:20px 0;text-align:center;">No se encontraron canciones.</div>';
        return;
    }

    // 2. Ordenar
    filtered.sort((a, b) => {
        if (sortMode === 'fecha_desc') return new Date(b.fecha_subida || 0) - new Date(a.fecha_subida || 0);
        if (sortMode === 'fecha_asc') return new Date(a.fecha_subida || 0) - new Date(b.fecha_subida || 0);
        const tA = (a.titulo || '').toLowerCase();
        const tB = (b.titulo || '').toLowerCase();
        if (sortMode === 'alfa_asc') return tA.localeCompare(tB);
        if (sortMode === 'alfa_desc') return tB.localeCompare(tA);
        return 0;
    });

    // 3. Agrupar
    let html = '';
    if (groupMode === 'none') {
        html = `<div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(220px, 1fr)); gap:16px;">
            ${filtered.map(t => renderTrackCard(t)).join('')}
        </div>`;
    } else {
        const groups = {};
        filtered.forEach(t => {
            let key = 'Desconocido';
            if (groupMode === 'artista') key = t.artista || 'Desconocido';
            if (groupMode === 'genero') key = t.genero || 'Desconocido';
            if (groupMode === 'anio') {
                key = t.fecha_publicacion ? t.fecha_publicacion.substring(0, 4) : 'Desconocido';
            }
            if (!groups[key]) groups[key] = [];
            groups[key].push(t);
        });

        Object.keys(groups).sort().forEach(groupName => {
            html += `
                <div style="margin-bottom:24px;">
                    <h4 style="font-size:1.1rem; color:#fff; margin-bottom:12px; padding-bottom:8px; border-bottom:1px solid rgba(255,255,255,0.1);">${groupName} <span style="color:#797885; font-size:0.8rem;">(${groups[groupName].length})</span></h4>
                    <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(220px, 1fr)); gap:16px;">
                        ${groups[groupName].map(t => renderTrackCard(t)).join('')}
                    </div>
                </div>
            `;
        });
    }

    listEl.innerHTML = html;
}

function renderTrackCard(t) {
    const cover = t.portada_url 
        ? `<div style="width:100%; aspect-ratio:1; border-radius:8px; background-image:url(${t.portada_url}); background-size:cover; background-position:center; margin-bottom:12px; box-shadow:0 4px 12px rgba(0,0,0,0.3);"></div>`
        : `<div style="width:100%; aspect-ratio:1; border-radius:8px; background:rgba(0,243,255,0.05); border:1px solid rgba(0,243,255,0.15); display:flex; align-items:center; justify-content:center; margin-bottom:12px;"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="rgba(0,243,255,0.5)" stroke-width="1.5"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/></svg></div>`;
    
    return `
        <div style="background:rgba(255,255,255,0.02); border:1px solid rgba(255,255,255,0.05); border-radius:12px; padding:12px; position:relative; transition:all 0.2s;" class="lib-track-card">
            ${cover}
            <div style="font-weight:700; font-size:0.95rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-bottom:4px;" title="${t.titulo || 'Sin título'}">${t.titulo || 'Sin título'}</div>
            <div style="font-size:0.8rem; color:#797885; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-bottom:12px;">${t.artista || 'Desconocido'}</div>
            
            <div style="display:flex; justify-content:space-between; align-items:center; border-top:1px solid rgba(255,255,255,0.05); padding-top:10px;">
                <button onclick="toggleEmotionsPopover('${t.id}')" style="background:rgba(255,255,255,0.05); border:none; border-radius:20px; padding:4px 10px; font-size:0.8rem; cursor:pointer; color:#fff; display:flex; align-items:center; gap:6px;">
                    <span id="emotion-icon-${t.id}">🤍</span> Emoción
                </button>
                
                ${(libraryUserRol === 'admin' || t.subido_por === libraryUserUid)
                    ? `<button onclick="deleteTrack('${t.id}','${t.storage_path||''}')" style="background:none; border:none; color:rgba(255,0,85,0.7); cursor:pointer; padding:4px;" title="Eliminar">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
                       </button>`
                    : ''
                }
            </div>
            
            <!-- Popover Emociones (oculto por defecto) -->
            <div id="emotions-popover-${t.id}" style="display:none; position:absolute; bottom:50px; left:12px; background:#1c1b29; border:1px solid rgba(0,243,255,0.2); border-radius:12px; padding:8px; box-shadow:0 8px 24px rgba(0,0,0,0.6); z-index:100; flex-wrap:wrap; gap:8px; width:calc(100% - 24px);">
                <button onclick="setEmotion('${t.id}', '❤️')" style="font-size:1.2rem; background:none; border:none; cursor:pointer; transition:transform 0.1s;">❤️</button>
                <button onclick="setEmotion('${t.id}', '👍')" style="font-size:1.2rem; background:none; border:none; cursor:pointer; transition:transform 0.1s;">👍</button>
                <button onclick="setEmotion('${t.id}', '👎')" style="font-size:1.2rem; background:none; border:none; cursor:pointer; transition:transform 0.1s;">👎</button>
                <button onclick="openCustomEmotionModal('${t.id}')" style="font-size:1.1rem; background:rgba(255,255,255,0.1); border-radius:50%; width:28px; height:28px; display:flex; align-items:center; justify-content:center; border:none; cursor:pointer; color:#fff;">+</button>
                <div id="custom-emotions-container-${t.id}" style="display:contents;"></div>
            </div>
        </div>
    `;
}

// ── Emociones ────────────────────────────────────────────────────────────────
window.toggleEmotionsPopover = (trackId) => {
    const popover = document.getElementById(`emotions-popover-${trackId}`);
    const isVisible = popover.style.display === 'flex';
    document.querySelectorAll('[id^="emotions-popover-"]').forEach(el => el.style.display = 'none');
    if (!isVisible) {
        popover.style.display = 'flex';
        loadCustomEmotions(trackId);
    }
};

window.setEmotion = async (trackId, emoji) => {
    const iconEl = document.getElementById(`emotion-icon-${trackId}`);
    if (iconEl) iconEl.textContent = emoji;
    document.getElementById(`emotions-popover-${trackId}`).style.display = 'none';
    
    try {
        const ref = doc(db, `usuarios/${libraryUserUid}/canciones_emociones`, trackId);
        await setDoc(ref, { emocion: emoji, updatedAt: new Date().toISOString() });
        showToastPerfil(`Calificado con ${emoji}`);
    } catch(e) {
        console.error('Error guardando emoción:', e);
    }
};

// Eliminar pista (global para los botones inline)
window.deleteTrack = async (docId, storagePath) => {
    if (!confirm('¿Eliminar esta pista permanentemente?')) return;
    try {
        if (storagePath) {
            await fetch('https://radiocola.com/delete_audio', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: storagePath })
            }).catch(e => console.warn('Error externo R2:', e));
        }
        await setDoc(doc(db, 'coleccion_musical', docId), { eliminado: true }, { merge: true });
        showToastPerfil('Pista eliminada');
    } catch(err) {
        alert('Error al eliminar: ' + err.message);
    }
};

// ── Ajustes (Emociones) ──────────────────────────────────────────────────────
async function loadSettingsEmotions() {
    const listEl = document.getElementById('settings-emotions-list');
    if (!listEl) return;
    
    listEl.innerHTML = '<div style="color:#797885;font-size:0.9rem;">Cargando...</div>';
    try {
        const q = query(collection(db, `usuarios/${libraryUserUid}/emociones`));
        const snap = await getDocs(q);
        
        if (snap.empty) {
            listEl.innerHTML = '<div style="color:#797885;font-size:0.9rem;">No has creado emociones personalizadas.</div>';
            return;
        }
        
        let html = '';
        snap.forEach(docSnap => {
            const data = docSnap.data();
            html += `
                <div style="display:flex; align-items:center; justify-content:space-between; background:rgba(255,255,255,0.03); padding:12px 16px; border-radius:8px; border:1px solid rgba(255,255,255,0.05);">
                    <div style="display:flex; align-items:center; gap:12px;">
                        <span style="font-size:1.5rem;">${data.emoji}</span>
                        <span style="color:#fff; font-weight:500;">${data.nombre}</span>
                    </div>
                    <button onclick="deleteCustomEmotion('${docSnap.id}')" style="background:rgba(255,0,85,0.1); border:1px solid rgba(255,0,85,0.3); color:#ff0055; padding:6px 12px; border-radius:6px; cursor:pointer; font-size:0.8rem; font-weight:600;">Eliminar</button>
                </div>
            `;
        });
        listEl.innerHTML = html;
    } catch(err) {
        listEl.innerHTML = '<div style="color:#ff0055;font-size:0.9rem;">Error al cargar emociones.</div>';
    }
}

window.deleteCustomEmotion = async (docId) => {
    if (!confirm('¿Seguro que deseas eliminar esta emoción?')) return;
    try {
        await setDoc(doc(db, `usuarios/${libraryUserUid}/emociones`, docId), { eliminado: true }, { merge: true });
        showToastPerfil('Emoción eliminada');
        loadSettingsEmotions();
    } catch(err) {
        alert('Error al eliminar: ' + err.message);
    }
};

// Modificamos el listener de tabs de perfil.html para que cargue Ajustes
document.addEventListener('DOMContentLoaded', () => {
    const tabs = document.querySelectorAll('.sidebar-nav-item');
    const panes = document.querySelectorAll('.tab-pane');
    
    tabs.forEach(tab => {
        tab.addEventListener('click', () => {
            tabs.forEach(t => t.classList.remove('active'));
            panes.forEach(p => p.classList.remove('active'));
            
            tab.classList.add('active');
            const target = document.getElementById(`tab-${tab.dataset.tab}`);
            if(target) target.classList.add('active');
            
            if(tab.dataset.tab === 'ajustes') {
                loadSettingsEmotions();
            }
        });
    });
});

async function loadCustomEmotions(trackId) {
    const container = document.getElementById(`custom-emotions-container-${trackId}`);
    if (!container) return;
    try {
        const q = query(collection(db, `usuarios/${libraryUserUid}/emociones`));
        const snap = await getDocs(q);
        let html = '';
        snap.forEach(docSnap => {
            const data = docSnap.data();
            html += `<button onclick="setEmotion('${trackId}', '${data.emoji}')" style="font-size:1.2rem; background:none; border:none; cursor:pointer; transition:transform 0.1s;" title="${data.nombre}">${data.emoji}</button>`;
        });
        container.innerHTML = html;
    } catch(e) { console.error('Error cargando emociones custom:', e); }
}

window.openCustomEmotionModal = (trackId) => {
    const emoji = prompt("Ingresa el emoji para tu nueva emoción (ej: 🔥, 😢, 🎧):");
    if (!emoji) return;
    const nombre = prompt("Ingresa un nombre para esta emoción (ej: Fuego, Triste):");
    if (!nombre) return;
    
    // Guardar en Firestore como predeterminado para el usuario
    const ref = doc(collection(db, `usuarios/${libraryUserUid}/emociones`));
    setDoc(ref, { emoji, nombre, createdAt: new Date().toISOString() })
        .then(() => {
            showToastPerfil('Emoción agregada a tus ajustes.');
            loadCustomEmotions(trackId);
        })
        .catch(e => alert('Error agregando emoción: ' + e.message));
};


// ── Toast ─────────────────────────────────────────────────────────────────────
function showToastPerfil(msg) {
    const toast = document.createElement('div');
    toast.textContent = msg;
    toast.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%) translateY(20px);background:#0d0c18;border:1px solid rgba(0,243,255,0.3);color:#00f3ff;padding:12px 24px;border-radius:10px;font-size:0.9rem;font-weight:600;z-index:9999;opacity:0;transition:all 0.3s;pointer-events:none;';
    document.body.appendChild(toast);
    requestAnimationFrame(() => { toast.style.opacity = '1'; toast.style.transform = 'translateX(-50%) translateY(0)'; });
    setTimeout(() => { toast.style.opacity = '0'; setTimeout(() => toast.remove(), 300); }, 3500);
}

// ── Modal Completar Perfil ───────────────────────────────────────────────────
function checkCompleteProfile(user, userData) {
    const cpModal = document.getElementById('complete-profile-modal');
    if (!cpModal) return;

    // Verificar si faltan campos importantes (fecha/edad, sexo, telefono)
    const hasFecha = userData.fecha || userData.fecha_nacimiento || userData.edad;
    const hasSexo = userData.sexo;
    const hasTelefono = userData.telefono;

    if (hasFecha && hasSexo && hasTelefono) {
        return; // Perfil completo
    }

    // Mostrar modal forzado
    cpModal.style.display = 'flex';
    cpModal.hidden = false;

    const fechaInput = document.getElementById('cp-fecha');
    const edadInput = document.getElementById('cp-edad');
    const sexoInput = document.getElementById('cp-sexo');
    const phoneInput = document.getElementById('cp-phone');
    const errorMsg = document.getElementById('cp-error');
    const btnSave = document.getElementById('btn-save-profile');

    // Autocalcular edad
    fechaInput.addEventListener('change', () => {
        if (!fechaInput.value) {
            edadInput.value = '';
            return;
        }
        const birthDate = new Date(fechaInput.value);
        const today = new Date();
        let age = today.getFullYear() - birthDate.getFullYear();
        const m = today.getMonth() - birthDate.getMonth();
        if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) {
            age--;
        }
        edadInput.value = age >= 0 ? age : 0;
    });

    btnSave.onclick = async () => {
        errorMsg.style.display = 'none';
        if (!fechaInput.value || !sexoInput.value || !phoneInput.value) {
            errorMsg.textContent = 'Todos los campos son obligatorios.';
            errorMsg.style.display = 'block';
            return;
        }

        const dataUpdate = {
            fecha_nacimiento: fechaInput.value,
            edad: parseInt(edadInput.value) || 0,
            sexo: sexoInput.value,
            telefono: phoneInput.value
        };

        btnSave.textContent = 'Guardando...';
        btnSave.disabled = true;

        try {
            await setDoc(doc(db, 'usuarios', user.uid), dataUpdate, { merge: true });
            cpModal.style.display = 'none';
            showToastPerfil('¡Perfil actualizado con éxito!');
            
            // Actualizar userData localmente
            Object.assign(userData, dataUpdate);
        } catch (e) {
            console.error('Error guardando perfil:', e);
            errorMsg.textContent = 'Error al guardar. Intenta de nuevo.';
            errorMsg.style.display = 'block';
            btnSave.textContent = 'Guardar y Continuar';
            btnSave.disabled = false;
        }
    };
}
