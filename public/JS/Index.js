// Importar SDK Modular de Firebase v10 desde el CDN oficial
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-functions.js";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app-check.js";
import {
    getAuth,
    signInWithEmailAndPassword,
    sendPasswordResetEmail,
    GoogleAuthProvider,
    signInWithPopup,
    signOut,
    onAuthStateChanged,
    createUserWithEmailAndPassword,
    sendEmailVerification,
    RecaptchaVerifier,
    linkWithPhoneNumber,
    updateProfile
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { getRecoveryContinueUrl, mapPasswordResetError } from './passwordResetUtils.js';
import { getRecaptchaToken, verifyRecaptchaOnServer } from './recaptcha.js';
import {
    collection,
    doc,
    addDoc,
    query,
    orderBy,
    limit,
    onSnapshot,
    serverTimestamp,
    getDocs,
    where,
    setDoc,
    updateDoc,
    increment,
    getDoc
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { createFirestore } from './firestoreResilience.js';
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
    applyPresenceLayoutMode
} from './chatUi.js';
import { isProgramOnCalendarDate } from './scheduleRoute.js';
import { initDeviceDetector, getDeviceType } from './deviceDetector.js';
import {
    initSharedPlayer,
    registerLiveHandlers,
    enterLiveMode,
    updateLivePlayback,
    clearLiveState,
    getSavedState,
    getMode,
    playVod,
    getVodMeta,
    toggleVodPlayback,
    getPanelAudioElement,
    getPanelAudioNextElement,
    swapAutoDjPlayers
} from './sharedPlayer.js';
import {
    blockStartDate,
    findRecordingForMoment,
    buildVodPayloadFromRecording,
    isBlockInFuture,
    getMessageAtOffset
} from './schedulePlayback.js';
import { USE_AUDIO_SERVER, probeAudioServerHealth } from './audioConfig.js';
import { StationAudioClient } from './stationAudioClient.js';

// Firebase OAuth no autoriza 127.0.0.1 por defecto; localhost sí (desarrollo local)
if (typeof window !== 'undefined' && window.location.hostname === '127.0.0.1') {
    const port = window.location.port ? `:${window.location.port}` : '';
    window.location.replace(
        `http://localhost${port}${window.location.pathname}${window.location.search}${window.location.hash}`
    );
}

// ============================================================
// CONFIGURACIÓN DE FIREBASE
// ============================================================
// Reemplaza los placeholders con tus credenciales de la consola de Firebase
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

let auth = null;
let db = null;
let functions = null;
window.currentLiveBroadcastersCount = 0;
window.updateGridLiveBadge = function() {
    const badge = document.getElementById('grid-live-badge');
    if (badge) {
        if (window.currentLiveBroadcastersCount > 0) {
            badge.style.display = 'inline-flex';
            badge.innerText = 'Al Aire';
            badge.style.background = 'var(--neon-green)';
            badge.style.color = '#000';
        } else {
            badge.style.display = 'inline-flex';
            badge.innerText = 'Sin locutor';
            badge.style.background = 'rgba(120,120,150,0.3)';
            badge.style.color = 'var(--text-muted)';
        }
    }
};

const AUTH_TOKEN_RECOVERABLE = new Set([
    'auth/user-token-expired',
    'auth/invalid-user-token',
    'auth/invalid-credential',
    'auth/user-disabled'
]);

async function recoverFromInvalidAuthToken(err) {
    if (!auth || !err?.code || !AUTH_TOKEN_RECOVERABLE.has(err.code)) return;
    try {
        await signOut(auth);
        console.warn('Sesión de chat cerrada: token inválido o expirado.');
    } catch (_) { /* ignore */ }
}

try {
    const app = initializeApp(firebaseConfig);
    // const appCheck = initializeAppCheck(app, {
    //     provider: new ReCaptchaEnterpriseProvider('6LfYdQMtAAAAAC-eKqejf7LtLh7Zft5bhsFiJH6T'),
    //     isTokenAutoRefreshEnabled: true
    // });
    auth = getAuth(app);
    db = createFirestore(app);
    functions = getFunctions(app);
    console.log("🔥 Firebase Auth, Firestore y Functions inicializados.");
} catch (err) {
    console.error("Error crítico al inicializar Firebase:", err);
}

// ============================================================
// IDENTIDAD Y MÉTRICAS DE VISITAS
// ============================================================
function getOrCreateClientId() {
    let clientId = localStorage.getItem('radio_cola_client_id');
    if (!clientId) {
        clientId = 'client_' + Math.random().toString(36).substr(2, 9) + '_' + Date.now();
        localStorage.setItem('radio_cola_client_id', clientId);
    }
    return clientId;
}

async function trackDailyVisit() {
    if (!db) return;
    try {
        const clientId = getOrCreateClientId();
        const date = new Date();
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        const dateString = `${year}-${month}-${day}`;
        
        const docId = `${dateString}_${clientId}`;
        const docRef = doc(db, 'metrics_visits', docId);
        
        await setDoc(docRef, {
            date: dateString,
            clientId: clientId,
            lastVisit: serverTimestamp(),
            visitCount: increment(1)
        }, { merge: true });
        
        console.log("📊 Visita diaria registrada con éxito.");
    } catch (e) {
        console.error("Error al registrar visita:", e);
    }
}

// Registrar visita al cargar la página
trackDailyVisit();

async function signInWithGoogleChat() {
    if (!auth) return;
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
        const result = await signInWithPopup(auth, provider);
        console.log('Inicio de sesión con Google exitoso:', result.user);
        currentUser = result.user;
        renderChatAuthArea();
        updateChatInputState();
    } catch (error) {
        if (error.code === 'auth/popup-closed-by-user') return;
        console.error('Error en autenticación con Google:', error);
        if (error.code === 'auth/unauthorized-domain') {
            const host = window.location.hostname;
            alert(
                `El dominio "${host}" no está autorizado para Google Sign-In.\n\n` +
                'Solución:\n' +
                '• En local: abre la app en http://localhost (no 127.0.0.1)\n' +
                '• O en Firebase Console → Authentication → Settings → Authorized domains, añade tu dominio.'
            );
            return;
        }
        if (error.code === 'auth/popup-blocked') {
            alert('El navegador bloqueó la ventana de Google. Permite ventanas emergentes para este sitio e inténtalo de nuevo.');
            return;
        }
        alert('No se pudo iniciar sesión con Google. Inténtalo de nuevo más tarde.');
    }
}

// ============================================================
// LÓGICA DE CONTROL DEL MODAL Y AUTENTICACIÓN
// ============================================================
const authTriggerBtn = document.getElementById('auth-trigger-btn');
const authModal = document.getElementById('auth-modal');
const modalCloseBtn = document.getElementById('modal-close-btn');
const authForm = document.getElementById('auth-form');
const authEmail = document.getElementById('auth-email');
const authPassword = document.getElementById('auth-password');
const authErrorMsg = document.getElementById('auth-error-msg');
const authShowRecoveryBtn = document.getElementById('auth-show-recovery-btn');
const authRecoveryPanel = document.getElementById('auth-recovery-panel');
const authHideRecoveryBtn = document.getElementById('auth-hide-recovery-btn');
const authSendRecoveryBtn = document.getElementById('auth-send-recovery-btn');
const authRecoveryEmail = document.getElementById('auth-recovery-email');
const authRecoveryPhone = document.getElementById('auth-recovery-phone');
const authRecoveryTabs = document.querySelectorAll('.auth-recovery-tab');
const recoveryEmailWrap = document.getElementById('recovery-email-wrap');
const recoveryPhoneWrap = document.getElementById('recovery-phone-wrap');
const authSubmitBtn = document.getElementById('auth-submit-btn');
const authLoginFields = document.getElementById('auth-login-fields');
const authRecoveryMsg = document.getElementById('auth-recovery-msg');

// Register DOM Elements
const authTabLogin = document.getElementById('auth-tab-login');
const authTabRegister = document.getElementById('auth-tab-register');
const authTabBtns = document.querySelectorAll('.auth-tab-btn');
const regNombres = document.getElementById('reg-nombres');
const regApellidos = document.getElementById('reg-apellidos');
const regFecha = document.getElementById('reg-fecha');
const regEdad = document.getElementById('reg-edad');
const regSexo = document.getElementById('reg-sexo');
const regEmail = document.getElementById('reg-email');
const regPhone = document.getElementById('reg-phone');
const regPassword = document.getElementById('reg-password');
const btnGoogleRegister = document.getElementById('btn-google-register');
const smsVerificationPanel = document.getElementById('sms-verification-panel');
const regSmsCode = document.getElementById('reg-sms-code');
const btnVerifySms = document.getElementById('btn-verify-sms');

const regRegion = document.getElementById('reg-region');
const regComuna = document.getElementById('reg-comuna');
const regDireccion = document.getElementById('reg-direccion');
const regTipoVivienda = document.getElementById('reg-tipo-vivienda');
const regNumCasa = document.getElementById('reg-num-casa');
const regPiso = document.getElementById('reg-piso');
const regDepto = document.getElementById('reg-depto');
const wrapPiso = document.getElementById('wrap-piso');
const wrapDepto = document.getElementById('wrap-depto');

if (regTipoVivienda) {
    regTipoVivienda.addEventListener('change', () => {
        if (regTipoVivienda.value === 'edificio') {
            if (wrapPiso) wrapPiso.style.display = 'block';
            if (wrapDepto) wrapDepto.style.display = 'block';
        } else {
            if (wrapPiso) wrapPiso.style.display = 'none';
            if (wrapDepto) wrapDepto.style.display = 'none';
        }
    });
}

let authMode = 'login'; // 'login' or 'register'
let appRecaptchaVerifier = null;
let confirmationResultObj = null;
let pendingRegData = null;

// Configurar Tabs de Auth
authTabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        authTabBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        authMode = btn.dataset.tab;
        
        hideAuthFeedback(authErrorMsg);
        hideAuthFeedback(authRecoveryMsg);

        if (authMode === 'login') {
            if(authTabLogin) authTabLogin.style.display = 'block';
            if(authTabRegister) authTabRegister.style.display = 'none';
            if(authSubmitBtn) authSubmitBtn.textContent = 'Ingresar';
        } else {
            if(authTabLogin) authTabLogin.style.display = 'none';
            if(authTabRegister) authTabRegister.style.display = 'block';
            if(authSubmitBtn) authSubmitBtn.textContent = 'Crear cuenta y verificar';
            
            // Inicializar RecaptchaVerifier si no existe
            if (!appRecaptchaVerifier && auth) {
                appRecaptchaVerifier = new RecaptchaVerifier(auth, 'recaptcha-container', {
                    'size': 'invisible', // o normal
                    'callback': (response) => {}
                });
            }
        }
    });
});

// Calcular Edad Automáticamente
if (regFecha && regEdad) {
    regFecha.addEventListener('change', () => {
        if (!regFecha.value) {
            regEdad.value = '';
            return;
        }
        const today = new Date();
        const birthDate = new Date(regFecha.value);
        let age = today.getFullYear() - birthDate.getFullYear();
        const m = today.getMonth() - birthDate.getMonth();
        if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) {
            age--;
        }
        regEdad.value = age > 0 ? age : 0;
    });
}


let authRecoveryMode = 'email';

function hideAuthFeedback(el) {
    if (el) el.hidden = true;
}

function showAuthFeedback(el, text) {
    if (!el) return;
    if (text) el.innerText = text;
    el.hidden = false;
}

function hideAuthRecoveryPanel() {
    if (authRecoveryPanel) authRecoveryPanel.hidden = true;
    if (authShowRecoveryBtn) authShowRecoveryBtn.hidden = false;
    if (authSubmitBtn) authSubmitBtn.hidden = false;
    if (authLoginFields) authLoginFields.hidden = false;
}

function showAuthRecoveryPanel() {
    hideAuthFeedback(authErrorMsg);
    hideAuthFeedback(authRecoveryMsg);
    if (authRecoveryPanel) authRecoveryPanel.hidden = false;
    if (authShowRecoveryBtn) authShowRecoveryBtn.hidden = true;
    if (authSubmitBtn) authSubmitBtn.hidden = true;
    if (authLoginFields) authLoginFields.hidden = true;
    if (authRecoveryEmail && authEmail.value.trim()) {
        authRecoveryEmail.value = authEmail.value.trim();
    }
    setAuthRecoveryMode('email');
}

function setAuthRecoveryMode(mode) {
    authRecoveryMode = mode;
    authRecoveryTabs.forEach((tab) => {
        const isActive = tab.dataset.recoveryMode === mode;
        tab.classList.toggle('active', isActive);
        tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    if (recoveryEmailWrap) recoveryEmailWrap.hidden = mode !== 'email';
    if (recoveryPhoneWrap) recoveryPhoneWrap.hidden = mode !== 'phone';
}

function isAuthRecoveryOpen() {
    return authRecoveryPanel && !authRecoveryPanel.hidden;
}

function openAuthModal() {
    if (!authModal) return;
    hideAuthFeedback(authErrorMsg);
    hideAuthFeedback(authRecoveryMsg);
    authForm?.reset();
    hideAuthRecoveryPanel();
    authModal.hidden = false;
    authModal.classList.add('active');
    requestAnimationFrame(() => authEmail?.focus());
}

function closeAuthModal() {
    if (!authModal) return;
    authModal.classList.remove('active');
    authModal.hidden = true;
    hideAuthRecoveryPanel();
    hideAuthFeedback(authErrorMsg);
    hideAuthFeedback(authRecoveryMsg);
}

function updateAuthTriggerForUser(user) {
    if (!authTriggerBtn) return;
    const label = document.getElementById('auth-trigger-label');
    const miPerfilBtn = document.getElementById('btn-mi-perfil');
    if (user) {
        authTriggerBtn.style.display = 'none';
        authTriggerBtn.dataset.authState = 'signed-in';
        // Mostrar botón Mi Perfil
        if (miPerfilBtn) miPerfilBtn.style.display = '';
    } else {
        authTriggerBtn.style.display = '';
        delete authTriggerBtn.dataset.authState;
        if (label) label.textContent = 'Iniciar sesión';
        authTriggerBtn.setAttribute('aria-label', 'Iniciar sesión');
        // Ocultar botón Mi Perfil
        if (miPerfilBtn) miPerfilBtn.style.display = 'none';
    }
}

async function submitLocutorRecovery() {
    hideAuthFeedback(authErrorMsg);
    hideAuthFeedback(authRecoveryMsg);

    const payload = authRecoveryMode === 'phone'
        ? { telefono: authRecoveryPhone?.value.trim() }
        : { email: (authRecoveryEmail?.value || authEmail?.value || '').trim().toLowerCase() };

    if (authRecoveryMode === 'email' && !payload.email) {
        showAuthFeedback(authErrorMsg, 'Escribe el correo con el que te registró el administrador.');
        return;
    }
    if (authRecoveryMode === 'phone' && !payload.telefono) {
        showAuthFeedback(authErrorMsg, 'Escribe tu teléfono móvil registrado (ej. +56912345678).');
        return;
    }

    if (authSendRecoveryBtn) {
        authSendRecoveryBtn.disabled = true;
        authSendRecoveryBtn.textContent = 'Enviando...';
    }

    try {
        const data = await requestLocutorPasswordReset(payload);
        showAuthFeedback(
            authRecoveryMsg,
            (data.message || 'Si tus datos están registrados, recibirás un correo con el enlace de recuperación.')
                + ' Revisa también la carpeta de spam. El enlace abre la página «Nueva contraseña» de Radio Cola.'
        );
    } catch (err) {
        const msg = err.message || 'No se pudo enviar la recuperación.';
        const hint = msg.includes('Failed to fetch') || msg.includes('NetworkError')
            ? ' No se pudo contactar al servidor (/api). Si usas hosting, despliega Cloud Functions; en local ejecuta npm start.'
            : '';
        showAuthFeedback(authErrorMsg, msg + hint);
    } finally {
        if (authSendRecoveryBtn) {
            authSendRecoveryBtn.disabled = false;
            authSendRecoveryBtn.textContent = 'Enviar enlace de recuperación';
        }
    }
}

async function requestLocutorPasswordReset({ email, telefono }) {
    const origin = window.location.origin;
    const rcToken = await getRecaptchaToken('RECOVERY');
    const response = await fetch('/api/request-locutor-password-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, telefono, origin, recaptchaToken: rcToken })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        // Fallback al SDK de Firebase en el cliente para cualquier error del servidor
        if (email && auth) {
            try {
                await sendPasswordResetEmail(auth, email, {
                    url: getRecoveryContinueUrl(origin),
                    handleCodeInApp: false
                });
                return {
                    status: 'success',
                    message: 'Te enviamos un correo con el enlace de recuperación (revisa spam).'
                };
            } catch (clientErr) {
                throw new Error(mapPasswordResetError(clientErr));
            }
        }
        throw new Error(data.message || 'No se pudo solicitar la recuperación.');
    }
    return data;
}

// Abrir / cerrar modal de locutor
if (authTriggerBtn) {
    authTriggerBtn.addEventListener('click', () => {
        if (auth?.currentUser) {
            window.location.href = 'perfil.html';
            return;
        }
        openAuthModal();
    });
}

if (modalCloseBtn) {
    modalCloseBtn.addEventListener('click', closeAuthModal);
}

if (authModal) {
    authModal.addEventListener('click', (e) => {
        if (e.target === authModal) closeAuthModal();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && authModal.classList.contains('active')) {
            closeAuthModal();
        }
    });
}

// Envío: login o recuperación (Enter en recuperación ya no dispara login vacío)
// Envío: login o registro
if (authForm) {
    authForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        
        if (authMode === 'login') {
            if (isAuthRecoveryOpen()) {
                await submitLocutorRecovery();
                return;
            }

            hideAuthFeedback(authErrorMsg);
            hideAuthFeedback(authRecoveryMsg);

            const email = authEmail?.value.trim() || '';
            const password = authPassword?.value || '';

            if (!email) {
                showAuthFeedback(authErrorMsg, 'Escribe tu correo de locutor.');
                authEmail?.focus();
                return;
            }
            if (!password) {
                showAuthFeedback(authErrorMsg, 'Escribe tu contraseña.');
                authPassword?.focus();
                return;
            }

            if (!auth) {
                showAuthFeedback(authErrorMsg, 'El servicio de autenticación no está listo. Recarga la página.');
                return;
            }

            const submitLabel = authSubmitBtn?.textContent || 'Ingresar';
            if (authSubmitBtn) {
                authSubmitBtn.disabled = true;
                authSubmitBtn.textContent = 'Validando...';
            }

            try {
                const rcToken = await getRecaptchaToken('LOGIN');
                const rcCheck = await verifyRecaptchaOnServer(rcToken, 'LOGIN');
                if (!rcCheck.ok) {
                    showAuthFeedback(authErrorMsg, rcCheck.message || 'Verificación de seguridad fallida. Inténtalo de nuevo.');
                    return;
                }
                const userCredential = await signInWithEmailAndPassword(auth, email, password);
                console.log('Acceso exitoso con Firebase:', userCredential.user);
                closeAuthModal();
                // Determinar redirección según rol (esto es async pero por ahora recargamos o vamos a perfil)
                const docSnap = await getDoc(doc(db, 'usuarios', userCredential.user.uid));
                if (docSnap.exists() && docSnap.data().rol === 'usuario') {
                    window.location.href = 'perfil.html';
                } else {
                    window.location.href = 'perfil.html';
                }
            } catch (error) {
                console.error('Fallo de autenticación Firebase:', error);
                let friendlyMsg = 'Correo o contraseña incorrectos.';
                if (error.code === 'auth/invalid-email') friendlyMsg = 'El correo electrónico no es válido.';
                if (error.code === 'auth/user-disabled') friendlyMsg = 'Esta cuenta de emisor ha sido desactivada.';
                if (error.code === 'auth/user-not-found') friendlyMsg = 'No hay cuenta con este correo.';
                if (error.code === 'auth/wrong-password') friendlyMsg = 'Contraseña incorrecta.';
                showAuthFeedback(authErrorMsg, friendlyMsg);
            } finally {
                if (authSubmitBtn) {
                    authSubmitBtn.disabled = false;
                    authSubmitBtn.textContent = submitLabel;
                }
            }
        } 
        // Lógica de Registro
        else if (authMode === 'register') {
            hideAuthFeedback(authErrorMsg);
            
            const email = regEmail?.value.trim();
            const password = regPassword?.value;
            const phone = regPhone?.value.trim();
            const nombres = regNombres?.value.trim();
            const apellidos = regApellidos?.value.trim();
            const fecha = regFecha?.value;
            const edad = parseInt(regEdad?.value || 0, 10);
            const sexo = regSexo?.value;
            const region = regRegion?.value.trim();
            const comuna = regComuna?.value.trim();
            const direccion = regDireccion?.value.trim();
            const tipoVivienda = regTipoVivienda?.value || 'casa';
            const numCasa = regNumCasa?.value.trim();
            const piso = regPiso?.value.trim();
            const depto = regDepto?.value.trim();
            
            if (!email || !password || !phone || !nombres || !apellidos || !fecha || !sexo || !region || !comuna || !direccion || !numCasa) {
                showAuthFeedback(authErrorMsg, 'Por favor completa todos los campos, incluyendo dirección y número.');
                return;
            }

            if (tipoVivienda === 'edificio' && !depto) {
                showAuthFeedback(authErrorMsg, 'El número de departamento es obligatorio para edificios.');
                return;
            }

            if (authSubmitBtn) {
                authSubmitBtn.disabled = true;
                authSubmitBtn.textContent = 'Procesando...';
            }

            try {
                // 1. Crear usuario en Firebase Auth
                const userCred = await createUserWithEmailAndPassword(auth, email, password);
                const user = userCred.user;
                
                // 2. Enviar correo de verificación
                await sendEmailVerification(user);
                
                // 3. Setear displayName inicial
                await updateProfile(user, { displayName: `${nombres} ${apellidos}` });

                // Guardar datos en memoria para el SMS
                pendingRegData = {
                    uid: user.uid,
                    nombres,
                    apellidos,
                    fecha_nacimiento: fecha,
                    edad,
                    sexo,
                    email,
                    celular: phone,
                    direccion: {
                        region,
                        comuna,
                        calle: direccion,
                        tipo_vivienda: tipoVivienda,
                        numero: numCasa,
                        piso: piso || null,
                        departamento: depto || null
                    }
                };

                // 4. Enviar SMS usando PhoneAuthProvider
                confirmationResultObj = await linkWithPhoneNumber(user, phone, appRecaptchaVerifier);
                
                // 5. Mostrar input de SMS
                if (smsVerificationPanel) smsVerificationPanel.style.display = 'block';
                if (authSubmitBtn) authSubmitBtn.style.display = 'none';
                
                showAuthFeedback(authRecoveryMsg, 'Se envió un correo de verificación y un código SMS a tu celular.');
                authRecoveryMsg.hidden = false;

            } catch (error) {
                console.error('Error registro:', error);
                showAuthFeedback(authErrorMsg, 'Error: ' + error.message);
                if (authSubmitBtn) {
                    authSubmitBtn.disabled = false;
                    authSubmitBtn.textContent = 'Crear cuenta y verificar';
                }
            }
        }
    });
}

// Verificar código SMS
if (btnVerifySms) {
    btnVerifySms.addEventListener('click', async () => {
        const code = regSmsCode?.value.trim();
        if (!code || code.length !== 6) {
            showAuthFeedback(authErrorMsg, 'Ingresa el código de 6 dígitos.');
            return;
        }
        
        btnVerifySms.disabled = true;
        btnVerifySms.textContent = 'Verificando...';
        
        try {
            await confirmationResultObj.confirm(code);
            
            // Éxito: Guardar datos en Firestore
            if (pendingRegData) {
                await setDoc(doc(db, 'usuarios', pendingRegData.uid), {
                    email: pendingRegData.email,
                    displayName: `${pendingRegData.nombres} ${pendingRegData.apellidos}`,
                    nombres: pendingRegData.nombres,
                    apellidos: pendingRegData.apellidos,
                    fecha_nacimiento: pendingRegData.fecha_nacimiento,
                    edad: pendingRegData.edad,
                    sexo: pendingRegData.sexo,
                    celular: pendingRegData.celular,
                    direccion: pendingRegData.direccion || null,
                    rol: 'usuario',
                    createdAt: new Date().toISOString()
                }, { merge: true });
            }

            alert('¡Cuenta creada y verificada con éxito! Revisa tu correo y disfruta de tu perfil.');
            closeAuthModal();
            window.location.href = 'perfil.html';
            
        } catch (error) {
            console.error('Error verificando SMS:', error);
            showAuthFeedback(authErrorMsg, 'Código SMS incorrecto o ha expirado.');
            btnVerifySms.disabled = false;
            btnVerifySms.textContent = 'Confirmar Registro';
        }
    });
}

if (authShowRecoveryBtn) {
    authShowRecoveryBtn.addEventListener('click', showAuthRecoveryPanel);
}
if (authHideRecoveryBtn) {
    authHideRecoveryBtn.addEventListener('click', hideAuthRecoveryPanel);
}
authRecoveryTabs.forEach((tab) => {
    tab.addEventListener('click', () => setAuthRecoveryMode(tab.dataset.recoveryMode));
});
if (authSendRecoveryBtn) {
    authSendRecoveryBtn.addEventListener('click', () => submitLocutorRecovery());
}

if (btnGoogleRegister) {
    btnGoogleRegister.addEventListener('click', async () => {
        try {
            hideAuthFeedback(authErrorMsg);
            const provider = new GoogleAuthProvider();
            provider.setCustomParameters({ prompt: 'select_account' });
            const result = await signInWithPopup(auth, provider);
            
            const userRef = doc(db, 'usuarios', result.user.uid);
            const userSnap = await getDoc(userRef);
            
            if (!userSnap.exists()) {
                const names = result.user.displayName ? result.user.displayName.split(' ') : [''];
                await setDoc(userRef, {
                    uid: result.user.uid,
                    email: result.user.email,
                    nombres: names[0] || '',
                    apellidos: names.slice(1).join(' ') || '',
                    telefono: result.user.phoneNumber || '',
                    rol: 'usuario',
                    creadoEn: new Date().toISOString()
                });
            }
            window.location.href = 'perfil.html';
        } catch(error) {
            if (error.code !== 'auth/popup-closed-by-user') {
                showAuthFeedback(authErrorMsg, 'Error con Google: ' + error.message);
            }
        }
    });
}


// ============================================================
// LÓGICA DE SINTONIZACIÓN DE AUDIO
// ============================================================
let peer = null;
let activeCalls = {}; // Mapa de broadcasterUid -> { call, peerId, stream, sourceNode }
let stationAudioClient = null;
const AUDIO_SERVER_UID = '__audio_server__';
let activeStreamsUnsubscribe = null;
let isPlaying = false;
let startTime = null;
let timerInterval = null;
let currentlyConnectedProgramId = null;

let userHasInteracted = false;
let pendingAudioStart = false;

// Elementos de la UI de Audio
const statusBadge = document.getElementById('status-badge');
const statusText = document.getElementById('status-text');
const stationSub = document.getElementById('station-sub');
const mainPlayerTitle = document.getElementById('main-player-title');
const mainPlayerImage = document.getElementById('main-player-image');
const capituloDescEl = document.getElementById('capitulo-desc');
const playerBtn = document.getElementById('player-btn');
const volumeSlider = document.getElementById('volume-slider');
const elapsedTime = document.getElementById('elapsed-time');
const latencyEstimate = document.getElementById('latency-estimate');
const audioPlayer = document.getElementById('audio-player');
const canvas = document.getElementById('wave-canvas');
const canvasCtx = canvas.getContext('2d');

// Web Audio API para mezcla y visualización del oyente
let audioCtx = null;
let analyser = null;
let gainNode = null;
let animationFrameId = null;

function applyVolumeFromSlider() {
    if (!volumeSlider) return;
    const vol = parseFloat(volumeSlider.value);
    const target = Number.isFinite(vol) ? Math.max(0, Math.min(1, vol)) : 1;
    const panelAudio = getPanelAudioElement();
    if (panelAudio) panelAudio.volume = target;
    if (!audioCtx || !gainNode) return;
    const ctx = audioCtx;
    // Evita clics al mover el fader; el único camino al parlante es gainNode → destination
    try {
        gainNode.gain.setTargetAtTime(target, ctx.currentTime, 0.02);
    } catch (_) {
        gainNode.gain.value = target;
    }
}

/** Reanuda AudioContext y UI de “en vivo” cuando hay señal WebRTC. */
async function syncLivePlaybackState() {
    if (!hasActiveAudioStreams()) return false;

    const isMobile = getDeviceType() !== 'desktop';

    // Si es móvil/tablet y el usuario aún no interactúa, no forzamos el autoplay.
    // Esto deja la UI pausada para que el usuario le dé play manualmente.
    if (isMobile && !userHasInteracted) {
        return false;
    }

    const unlocked = await unlockAudioContext();
    const ctx = getAudioContext();
    if (ctx.state === 'suspended') {
        try {
            await ctx.resume();
        } catch (e) {
            console.warn('No se pudo reanudar AudioContext:', e);
        }
    }

    // Si sigue suspendido (por ejemplo, porque Chrome Desktop bloqueó el autoplay
    // por falta de engagement index), fallamos silenciosamente.
    if (ctx.state === 'suspended') {
        return false;
    }

    applyVolumeFromSlider();

    if (!isPlaying) {
        isPlaying = true;
        playerBtn?.classList.add('playing');
        startTimer();
        startVisualizerLoop();
    }
    if (statusText) statusText.innerText = 'En Vivo';
    if (statusBadge) statusBadge.classList.add('live');

    syncSharedLiveState(true);

    return unlocked;
}

function syncSharedLiveState(isPlayingOverride) {
    if (getMode() === 'vod') return;
    const programId = currentConnectedProgram || currentlyConnectedProgramId;
    if (!programId) return;
    updateLivePlayback({
        programId,
        title: mainPlayerTitle?.innerText || 'Radio Cola en vivo',
        isPlaying: typeof isPlayingOverride === 'boolean' ? isPlayingOverride : isPlaying
    });
}

function getAudioContext() {
    if (!audioCtx || audioCtx.state === 'closed') {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        gainNode = audioCtx.createGain();
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0.35;
        gainNode.connect(analyser);
        analyser.connect(audioCtx.destination);
        applyVolumeFromSlider();
        console.log("🎛️ AudioContext inicializado");
    }
    return audioCtx;
}

async function unlockAudioContext() {
    const ctx = getAudioContext();
    if (ctx.state === "suspended") {
        try {
            await ctx.resume();
            console.log("🎧 AudioContext desbloqueado");
            return true;
        } catch (err) {
            console.error("Error al reanudar AudioContext:", err);
            return false;
        }
    }
    return true;
}

async function enableRadioPlayback() {
    userHasInteracted = true;
    const unlocked = await unlockAudioContext();
    if (pendingAudioStart && currentlyConnectedProgramId) {
        pendingAudioStart = false;
        const programId = currentlyConnectedProgramId;
        currentConnectedProgram = null;
        connectingBroadcasters.clear();
        await connectToStation(programId);
    }
    return unlocked;
}

function schedulePlaybackUnlockRetry() {
    if (pendingAudioStart) return;
    pendingAudioStart = true;
    const retry = () => {
        enableRadioPlayback().then((ok) => {
            if (ok) pendingAudioStart = false;
        });
    };
    document.addEventListener('pointerdown', retry, { once: true, capture: true });
    document.addEventListener('keydown', retry, { once: true, capture: true });
}
function resizeWaveCanvas() {
    if (!canvas) return false;
    const box = canvas.parentElement;
    const cssWidth = box ? box.clientWidth : canvas.clientWidth;
    const cssHeight = box ? box.clientHeight : canvas.clientHeight;
    if (cssWidth <= 0 || cssHeight <= 0) return false;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(cssWidth * dpr);
    canvas.height = Math.floor(cssHeight * dpr);
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    canvasCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
}

function hasActiveAudioStreams() {
    return Object.keys(activeCalls).some((uid) => activeCalls[uid]?.stream);
}

/**
 * Devuelve solo el nombre/apodo público del locutor.
 * Filtra emails y teléfonos para evitar exponer datos privados en el marquee.
 */
function safeDisplayName(rawName) {
    if (!rawName || typeof rawName !== 'string') return 'Locutor';
    // Si parece un email, devolver solo la parte antes del @
    if (rawName.includes('@')) {
        const local = rawName.split('@')[0];
        // Capitalizar y reemplazar puntos/guiones por espacios
        return local.replace(/[._-]/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).trim() || 'Locutor';
    }
    // Si parece un número de teléfono (solo dígitos, espacios, +, -, pareséntesis)
    if (/^[\d\s+()\-]{7,}$/.test(rawName.trim())) return 'Locutor';
    return rawName.trim() || 'Locutor';
}

// ============================================================
// UI: Programa (grilla) vs Capítulo (en vivo)
// ============================================================
let currentScheduleProgram = null;
let currentCapituloNombre = null;
let currentCapituloDescripcion = '';
let currentCapituloImagenUrl = null;

const DEFAULT_PROGRAM_IMG = 'https://images.unsplash.com/photo-1598488035139-bdbb2231ce04?w=500';

function applyVodHistoricalUi(meta) {
    if (!meta) return;

    stopVisualizerLoop();
    initCanvas();

    if (statusText) statusText.innerText = 'Archivo';
    statusBadge?.classList.remove('live');
    if (stationSub) {
        const loc = meta.locutoresDisplay || meta.locutor_nombre || '';
        if (loc) {
            stationSub.innerText = loc;
            stationSub.classList.remove('is-hidden');
        } else {
            stationSub.classList.add('is-hidden');
        }
    }

    const displayTitle = meta.capituloNombre?.trim()
        || meta.programTitle
        || meta.title
        || 'Radio Cola';

    if (mainPlayerTitle) mainPlayerTitle.innerText = displayTitle;

    const imgUrl = meta.imagenUrl || meta.imagen_url;
    const artWrap = mainPlayerImage?.closest('.station-art-wrap');
    if (mainPlayerImage) {
        if (imgUrl && imgUrl !== DEFAULT_PROGRAM_IMG) {
            mainPlayerImage.src = imgUrl;
            artWrap?.classList.add('has-art');
        } else {
            mainPlayerImage.src = '';
            artWrap?.classList.remove('has-art');
        }
    }

    if (capituloDescEl) {
        capituloDescEl.textContent = meta.capituloDescripcion || '';
    }

    const marqueeText = document.getElementById('marquee-text');
    if (marqueeText) {
        const offsetMs = ((meta.currentTime || 0) * 1000);
        const activeMsg = getMessageAtOffset(meta.mensajesFront, offsetMs);
        if (activeMsg?.texto) {
            marqueeText.innerHTML = `<span style="color:var(--cola-red-deep);font-weight:700;">${activeMsg.texto}</span>`;
        } else {
            const msgs = meta.mensajesFront || [];
            if (msgs.length) {
                const latest = msgs[msgs.length - 1];
                const text = typeof latest === 'string' ? latest : (latest?.texto || latest?.text || '');
                marqueeText.innerHTML = text
                    ? `<span style="color:var(--cola-red-deep);font-weight:700;">${text}</span>`
                    : 'Reproduciendo archivo…';
            } else {
                marqueeText.innerText = meta.programTitle ? `Archivo: ${meta.programTitle}` : 'Reproduciendo archivo…';
            }
        }
        marqueeText.style.color = 'var(--text-muted)';
    }

    const panelAudio = getPanelAudioElement();
    if (panelAudio && !panelAudio.paused) {
        isPlaying = true;
        playerBtn?.classList.add('playing');
    } else {
        isPlaying = false;
        playerBtn?.classList.remove('playing');
    }
}

function syncMainPlayerFromVodState() {
    if (getMode() !== 'vod') return;
    const meta = getVodMeta();
    const panelAudio = getPanelAudioElement();
    if (meta && panelAudio) {
        meta.currentTime = panelAudio.currentTime || meta.currentTime || 0;
    }
    applyVodHistoricalUi(meta);
}

let grabacionesCache = [];

async function loadGrabacionesCache() {
    if (!db) return;
    try {
        const q = query(
            collection(db, 'grabaciones'),
            orderBy('fecha_emision', 'desc'),
            limit(200)
        );
        const snapshot = await getDocs(q);
        grabacionesCache = [];
        const nowMs = Date.now();
        snapshot.forEach((docSnap) => {
            const data = docSnap.data();
            const visible = data.visible_desde_ms;
            if (visible != null && Number(visible) > nowMs) return;
            data.id = docSnap.id;
            grabacionesCache.push(data);
        });
    } catch (e) {
        console.warn('No se pudieron cargar grabaciones para la grilla:', e);
    }
}

async function handleGridProgramClick(prog, block, dayVal, isBlockLiveNow) {
    userHasInteracted = true;
    pendingAudioStart = false;

    const now = new Date();
    const todayDayVal = now.getDay();
    const currentMinutes = now.getHours() * 60 + now.getMinutes();

    if (isBlockLiveNow) {
        currentlyConnectedProgramId = prog.id;
        await connectToStation(prog.id);
        document.querySelector('.unified-player-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        return;
    }

    if (isBlockInFuture(dayVal, block.inicio, todayDayVal, currentMinutes, getDateForDayOfWeek)) {
        if (statusText) statusText.innerText = 'Próximamente';
        if (stationSub) {
            stationSub.innerText = 'Este bloque aún no se ha emitido';
            stationSub.classList.remove('is-hidden');
        }
        return;
    }

    if (!grabacionesCache.length) {
        await loadGrabacionesCache();
    }

    const moment = blockStartDate(dayVal, block.inicio, getDateForDayOfWeek);
    const match = findRecordingForMoment(grabacionesCache, prog.id, moment);

    if (!match) {
        if (statusText) statusText.innerText = 'Sin archivo';
        if (stationSub) {
            stationSub.innerText = 'No hay grabación para este horario';
            stationSub.classList.remove('is-hidden');
        }
        return;
    }

    disconnectWebRtc();
    currentlyConnectedProgramId = null;
    currentConnectedProgram = null;

    const payload = buildVodPayloadFromRecording(match.rec, match.startTimeSec);
    playVod(payload);
    applyVodHistoricalUi(payload);
    document.querySelector('.unified-player-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function applyScheduleUI() {
    if (!mainPlayerTitle) return;

    const prog = currentScheduleProgram;
    mainPlayerTitle.innerText = prog?.titulo || 'Radio Cola';

    const artWrap = mainPlayerImage?.closest('.station-art-wrap');
    const imgUrl = prog?.imagen_url;

    if (mainPlayerImage) {
        if (imgUrl && imgUrl !== DEFAULT_PROGRAM_IMG) {
            mainPlayerImage.src = imgUrl;
            artWrap?.classList.add('has-art');
        } else {
            mainPlayerImage.src = '';
            artWrap?.classList.remove('has-art');
        }
    }

    if (capituloDescEl) {
        capituloDescEl.textContent = prog?.descripcion || '';
    }
}

function applyChapterUI() {
    if (!mainPlayerTitle) return;

    const imgUrl = currentCapituloImagenUrl || currentScheduleProgram?.imagen_url;
    mainPlayerTitle.innerText = currentCapituloNombre?.trim() || currentScheduleProgram?.titulo || 'Radio Cola';

    const artWrap = mainPlayerImage?.closest('.station-art-wrap');
    if (mainPlayerImage) {
        if (imgUrl && imgUrl !== DEFAULT_PROGRAM_IMG) {
            mainPlayerImage.src = imgUrl;
            artWrap?.classList.add('has-art');
        } else {
            mainPlayerImage.src = '';
            artWrap?.classList.remove('has-art');
        }
    }

    if (capituloDescEl) {
        capituloDescEl.textContent = currentCapituloDescripcion || '';
    }

    syncSharedLiveState();
}

// Línea plana cuando no hay señal o el visualizador está detenido
function initCanvas() {
    if (!canvas || !canvasCtx) return;
    if (!resizeWaveCanvas()) return;

    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    canvasCtx.fillStyle = 'rgba(12, 12, 24, 0.5)';
    canvasCtx.fillRect(0, 0, w, h);
    canvasCtx.strokeStyle = 'rgba(124, 92, 255, 0.35)';
    canvasCtx.lineWidth = 2;
    canvasCtx.beginPath();
    canvasCtx.moveTo(0, h / 2);
    canvasCtx.lineTo(w, h / 2);
    canvasCtx.stroke();
}

function stopVisualizerLoop() {
    if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
    }
}

// Conectar al servidor de audio WebRTC (Multi-Locutor)
// Estado global de radio
let currentConnectedProgram = null;
const connectingBroadcasters = new Set();
// Conectar dinámicamente a un programa SIN destruir Peer
async function connectToStation(targetRoomId) {

    if (!targetRoomId || targetRoomId.trim() === '') {
        console.warn("Programa inválido");
        return;
    }

    const cleanProgramId = targetRoomId.trim().toLowerCase();

    // Evitar reconexión innecesaria
    if (currentConnectedProgram === cleanProgramId) {
        console.log("Ya conectado a este programa.");
        return;
    }

    currentConnectedProgram = cleanProgramId;

    enterLiveMode({
        programId: cleanProgramId,
        title: mainPlayerTitle?.innerText || 'Radio Cola',
        isPlaying: false
    });

    console.log("Cambiando a programa:", cleanProgramId);

    // =========================================
    // LIMPIAR SOLO STREAMS ANTERIORES
    // =========================================

    Object.keys(activeCalls).forEach(closeCallForBroadcaster);
    activeCalls = {};

    if (stationAudioClient) {
        stationAudioClient.disconnect();
        stationAudioClient = null;
    }

    // Limpiar listeners anteriores
    if (activeStreamsUnsubscribe) {
        try { activeStreamsUnsubscribe(); } catch (e) { }
        activeStreamsUnsubscribe = null;
    }

    if (window.activeMessageUnsubscribe) {
        try { window.activeMessageUnsubscribe(); } catch (e) { }
        window.activeMessageUnsubscribe = null;
    }

    // =========================================
    // UI
    // =========================================

    statusText.innerText = "Conectando...";
    statusBadge.classList.remove('live');
    stationSub.innerText = `Cargando ${cleanProgramId}...`;

    // Reset para evitar mostrar el capítulo anterior mientras se conecta
    currentCapituloNombre = null;
    currentCapituloDescripcion = '';
    currentCapituloImagenUrl = null;

    if (USE_AUDIO_SERVER) {
        const audioUp = await probeAudioServerHealth();
        if (audioUp) {
            const audioOk = await connectViaAudioServer(cleanProgramId);
            if (audioOk) return;
        } else {
            console.warn('⚠️ Audio-server no responde en /health. Usando PeerJS. Ejecuta: npm run audio-server');
        }
        if (stationAudioClient) {
            stationAudioClient.disconnect();
            stationAudioClient = null;
        }
    }

    // =========================================
    // CREAR PEER SOLO UNA VEZ
    // =========================================    

    if (!peer || peer.destroyed) {

        console.log("🟡 Creando Peer receptor...");

        peer = new Peer({
            debug: 1,
            config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }
        });

        // IMPORTANTE:
        // Esperar a que PeerJS realmente abra conexión
        await new Promise((resolve, reject) => {

            peer.once('open', (id) => {

                console.log("✅ Peer receptor listo:", id);

                resolve();
            });

            peer.once('error', (err) => {

                console.error("❌ Error Peer:", err);

                reject(err);
            });

        });

    }

    // =========================================
    // LISTENER DE LOCUTORES ACTIVOS
    // =========================================

    activeStreamsUnsubscribe = onSnapshot(
        collection(db, "program_active_streams", cleanProgramId, "broadcasters"),
        (snapshot) => {

            const currentBroadcasters = {};

            snapshot.forEach((doc) => {
                const data = doc.data();
                const peerId = data.peer_id || data.peerId;
                if (peerId && doc.id) {
                    currentBroadcasters[doc.id] = {
                        peerId,
                        isHost: !!data.is_host,
                        name: data.name || data.nombre || "Locutor"
                    };
                }
            });

            const hostUid = Object.keys(currentBroadcasters).find(
                (uid) => currentBroadcasters[uid].isHost
            );
            const targets = hostUid
                ? { [hostUid]: currentBroadcasters[hostUid] }
                : currentBroadcasters;

            console.log('Locutores activos:', currentBroadcasters, hostUid ? `(oyentes → host ${hostUid})` : '');
            window.currentLiveBroadcasters = currentBroadcasters;
            window.currentLiveBroadcastersCount = Object.keys(currentBroadcasters).length;
            if (typeof window.updateGridLiveBadge === 'function') {
                window.updateGridLiveBadge();
            }

            // =========================================
            // REMOVER LOCUTORES DESCONECTADOS
            // =========================================

            Object.keys(activeCalls).forEach((uid) => {

                if (!currentBroadcasters[uid]) {
                    const entry = activeCalls[uid];
                    const elapsed = Date.now() - (entry.createdAt || 0);
                    if (elapsed < 10000 && !entry.stream) {
                        console.log(`Locutor ${uid} no está en Firestore, pero la llamada es reciente (${elapsed}ms). Ignorando descarte.`);
                        return;
                    }

                    console.log(`Locutor desconectado: ${uid}`);

                    closeCallForBroadcaster(uid);
                }
            });

            // =========================================
            // CONECTAR NUEVOS LOCUTORES
            // =========================================

            Object.keys(targets).forEach((uid) => {

                const peerId = targets[uid].peerId;

                if (activeCalls[uid]?.peerId === peerId && activeCalls[uid]?.stream) {
                    return;
                }

                if (connectingBroadcasters.has(uid)) {
                    return;
                }

                connectingBroadcasters.add(uid);

                console.log(`Conectando al ${targets[uid].isHost ? 'host' : 'locutor'} ${uid}`);

                callBroadcaster(uid, peerId, cleanProgramId);
            });
            updateStreamStatusUI(cleanProgramId);
        },
        (err) => {
            console.error("Error listeners broadcasters:", err);

            stationSub.innerText = "Error de conexión";
        }
    );

    // =========================================
    // LISTENER MENSAJES EN VIVO
    // =========================================

    window.activeMessageUnsubscribe = onSnapshot(
        doc(db, "program_active_streams", cleanProgramId),
        (docSnap) => {

            if (window.messageRevertTimeout) {
                clearTimeout(window.messageRevertTimeout);
                window.messageRevertTimeout = null;
            }

            if (docSnap.exists()) {

                const data = docSnap.data();

                // Capítulo en vivo (guardado por transmisor)
                if (typeof data.capitulo_nombre === 'string') {
                    currentCapituloNombre = data.capitulo_nombre;
                    if (selectedDay === new Date().getDay()) renderProgramacion();
                }
                
                if (typeof data.transmission_active !== 'undefined') {
                    const prev = window.currentTransmissionActive;
                    window.currentTransmissionActive = !!data.transmission_active;
                    if (prev !== window.currentTransmissionActive) {
                        if (window.currentTransmissionActive) {
                            stopAutoDJ();
                        } else {
                            checkAndStartAutoDJ();
                        }
                    }
                }
                if (typeof data.capitulo_descripcion === 'string') {
                    currentCapituloDescripcion = data.capitulo_descripcion;
                }
                if (typeof data.capitulo_imagen_url === 'string') {
                    currentCapituloImagenUrl = data.capitulo_imagen_url;
                } else if (data.capitulo_imagen_url === null || data.capitulo_imagen_url === undefined) {
                    currentCapituloImagenUrl = null;
                }

                if (
                    data.current_message &&
                    data.current_message.text
                ) {

                    const now = Date.now();

                    const expiresAt = data.current_message.expiresAt;

                    if (expiresAt === null || expiresAt > now) {

                        const marqueeText = document.getElementById('marquee-text');
                        if (marqueeText) {
                            marqueeText.innerHTML = `<span style="color:var(--cola-red-deep);font-weight:700;">${data.current_message.text}</span>`;
                        }

                        if (expiresAt !== null) {
                            window.messageRevertTimeout = setTimeout(() => {
                                updateStreamStatusUI(cleanProgramId);
                            }, expiresAt - now);
                        }

                        return;
                    }
                }
            }

            updateStreamStatusUI(cleanProgramId);
        }
    );
}
/** Mezcla final desde el servidor central (mediasoup). @returns {Promise<boolean>} */
async function connectViaAudioServer(programId) {
    if (stationAudioClient) {
        stationAudioClient.disconnect();
        stationAudioClient = null;
    }

    statusText.innerText = 'Conectando al servidor de audio…';
    stationAudioClient = new StationAudioClient({
        programId,
        onLog: (msg) => console.log('[audio-server]', msg),
        onStream: (mixStream) => {
            void wireServerMixStream(programId, mixStream);
        }
    });

    try {
        await stationAudioClient.connect();
        const mixStream = stationAudioClient.getMixStream();
        if (mixStream) await wireServerMixStream(programId, mixStream);
        window.currentLiveBroadcastersCount = 1;
        if (typeof window.updateGridLiveBadge === 'function') window.updateGridLiveBadge();
        statusText.innerText = 'En vivo';
        statusBadge.classList.add('live');
        updateStreamStatusUI(programId);

        window.activeMessageUnsubscribe = onSnapshot(
            doc(db, 'program_active_streams', programId),
            (docSnap) => {
                if (!docSnap.exists()) return;
                const data = docSnap.data();
                if (typeof data.capitulo_nombre === 'string') {
                    currentCapituloNombre = data.capitulo_nombre;
                    if (selectedDay === new Date().getDay()) renderProgramacion();
                }
                if (typeof data.capitulo_descripcion === 'string') currentCapituloDescripcion = data.capitulo_descripcion;
                if (typeof data.capitulo_imagen_url === 'string') currentCapituloImagenUrl = data.capitulo_imagen_url;
                updateStreamStatusUI(programId);
            }
        );
        return true;
    } catch (e) {
        console.warn('Servidor de audio:', e.message || e);
        stationAudioClient?.disconnect();
        stationAudioClient = null;
        return false;
    }
}

async function wireServerMixStream(programId, remoteStream) {
    const uid = AUDIO_SERVER_UID;
    await unlockAudioContext();
    const ctx = getAudioContext();

    let audioEl = document.getElementById('webrtc-audio-server');
    if (!audioEl) {
        audioEl = document.createElement('audio');
        audioEl.id = 'webrtc-audio-server';
        audioEl.style.display = 'none';
        audioEl.setAttribute('playsinline', '');
        document.body.appendChild(audioEl);
    }
    audioEl.srcObject = remoteStream;
    audioEl.muted = true;
    try { await audioEl.play(); } catch (_) { }

    let source;
    try {
        source = ctx.createMediaStreamSource(remoteStream);
    } catch (_) {
        source = ctx.createMediaElementSource(audioEl);
    }
    source.connect(gainNode);

    activeCalls[uid] = {
        call: null,
        peerId: 'audio-server',
        stream: remoteStream,
        sourceNode: source,
        audioEl,
        createdAt: Date.now()
    };

    await syncLivePlaybackState();
    updateStreamStatusUI(programId);
    estimateLatency();
}

// Realizar llamada WebRTC a un locutor activo y agregar su flujo de audio

async function callBroadcaster(uid, peerId, programId) {


    // Peer inválido
    if (!peer) {
        console.error("❌ Peer no existe");
        return;
    }

    // Peer destruido
    if (peer.destroyed) {
        console.error("❌ Peer destruido");
        return;
    }


    console.log(`📡 Conectando con broadcaster ${uid}`);

    console.log(`📡 Iniciando llamada WebRTC a ${uid}`);

    await unlockAudioContext();
    const silenceStream = createSilenceStream();

    const clientId = getOrCreateClientId();
    const call = peer.call(peerId, silenceStream, {
        metadata: { type: 'listener', clientId: clientId }
    });

    if (!call) {
        console.error("❌ peer.call() devolvió null");
        connectingBroadcasters.delete(uid);
        return;
    }

    const connectTimeout = setTimeout(() => {
        if (activeCalls[uid] && !activeCalls[uid].stream) {
            console.warn(`⏱️ Sin audio de ${uid} tras 20s — ¿micrófono activo en el transmisor?`);
            stationSub.innerText = 'Esperando señal del locutor…';
        }
    }, 20000);

    activeCalls[uid] = {
        call,
        peerId,
        stream: null,
        sourceNode: null,
        audioEl: null,
        createdAt: Date.now()
    };

    call.on('stream', async (remoteStream) => {
        clearTimeout(connectTimeout);
        connectingBroadcasters.delete(uid);
        console.log(`🎧 Stream recibido desde ${uid}`);

        console.log(
            remoteStream.getAudioTracks().map(track => ({
                enabled: track.enabled,
                muted: track.muted,
                readyState: track.readyState
            }))
        );

        if (!activeCalls[uid]) {
            console.warn(`⚠️ activeCalls[${uid}] fue eliminado antes de recibir el stream. Recreando en caliente.`);
            activeCalls[uid] = {
                call,
                peerId: call.peer,
                stream: null,
                sourceNode: null,
                audioEl: null,
                createdAt: Date.now()
            };
        }

        const tracks = remoteStream.getAudioTracks();

        if (!tracks || tracks.length === 0) {
            console.error("❌ Stream recibido SIN tracks de audio");
            return;
        }

        const ctx = getAudioContext();

        if (activeCalls[uid].sourceNode) {
            try {
                activeCalls[uid].sourceNode.disconnect();
            } catch (e) { }
        }

        let source;
        let audioEl = document.getElementById('webrtc-audio-' + uid);
        if (!audioEl) {
            audioEl = document.createElement('audio');
            audioEl.id = 'webrtc-audio-' + uid;
            audioEl.style.display = 'none';
            audioEl.setAttribute('playsinline', '');
            audioEl.setAttribute('webkit-playsinline', '');
            document.body.appendChild(audioEl);
        }
        audioEl.srcObject = remoteStream;
        audioEl.muted = true; // El audio sale por el AudioContext, no por el elemento
        audioEl.volume = 1;
        
        try {
            await audioEl.play();
        } catch (e) {
            console.warn('Autoplay en elemento auxiliar:', e);
        }

        try {
            // Chrome WebRTC bug workaround: el stream debe estar en un <audio> vivo para que MediaStreamSource no devuelva silencio.
            source = ctx.createMediaStreamSource(remoteStream);
        } catch (error) {
            console.warn('MediaStreamSource falló, usando MediaElementSource:', error);
            try {
                source = ctx.createMediaElementSource(audioEl);
            } catch (err2) {
                console.error('Error crítico creando origen de audio:', err2);
                return;
            }
        }

        source.connect(gainNode);

        activeCalls[uid].stream = remoteStream;
        activeCalls[uid].sourceNode = source;
        activeCalls[uid].audioEl = audioEl;

        const playbackOk = await syncLivePlaybackState();
        if (!playbackOk) {
            schedulePlaybackUnlockRetry();
        }

        updateStreamStatusUI(programId);
        estimateLatency();
    });

    call.on('close', () => {
        clearTimeout(connectTimeout);
        connectingBroadcasters.delete(uid);
        console.log(`🔌 Llamada cerrada con ${uid}`);

        closeCallForBroadcaster(uid);

        updateStreamStatusUI(programId);
    });

    call.on('error', (err) => {
        clearTimeout(connectTimeout);
        connectingBroadcasters.delete(uid);
        console.error(`❌ Error WebRTC con ${uid}:`, err);

        closeCallForBroadcaster(uid);

        updateStreamStatusUI(programId);
    });
}

// Cerrar y limpiar recursos de un locutor en particular
function closeCallForBroadcaster(uid) {
    const entry = activeCalls[uid];

    if (!entry) return;

    console.log(`Cerrando llamada y liberando recursos para: ${uid}`);

    const audioEl = entry.audioEl || document.getElementById('webrtc-audio-' + uid);
    if (audioEl) {
        try {
            audioEl.pause();
            audioEl.srcObject = null;
            audioEl.remove();
        } catch (e) { }
    }

    if (entry.sourceNode) {
        try { entry.sourceNode.disconnect(); } catch (e) { }
    }

    if (entry.call && !entry.call.closed) {
        try { entry.call.close(); } catch (e) { }
    }

    if (entry.stream) {
        entry.stream.getTracks().forEach(track => {
            try { track.stop(); } catch (e) { }
        });
    }

    delete activeCalls[uid];

    if (!hasActiveAudioStreams()) {
        stopVisualizerLoop();
        initCanvas();
        if (isPlaying && audioCtx && audioCtx.state === 'running') {
            audioCtx.suspend().catch(() => {});
        }
        isPlaying = false;
        playerBtn?.classList.remove('playing');
        stopTimer();
    }
}
// Actualizar UI del oyente según el estado de las llamadas activas
function updateStreamStatusUI(programId) {
    const activeUids = Object.keys(activeCalls);
    const hasActiveStreams = activeUids.some(uid => activeCalls[uid].stream !== null);
    
    // El estado En Vivo se dicta por transmission_active, no solo por si hay llamadas WebRTC mudas.
    const isActuallyLive = window.currentTransmissionActive;

    if (isActuallyLive) {
        if (isPlaying) {
            startVisualizerLoop();
        }
        statusText.innerText = "En Vivo";
        statusBadge.classList.add('live');

        // Mostrar información del capítulo (cuando esté disponible)
        applyChapterUI();

        const count = activeUids.filter(uid => activeCalls[uid].stream !== null).length;
        if (!window.messageRevertTimeout) {
            stationSub.innerText = `Sintonía: ${programId.toUpperCase()} (${count} locutores al aire)`;
            stationSub.style.color = 'var(--neon-green)';
            const marqueeText = document.getElementById('marquee-text');
            if (marqueeText) {
                const names = [];
                if (window.currentLiveBroadcasters) {
                    for (const uid in window.currentLiveBroadcasters) {
                        // safeDisplayName garantiza que jamás se muestre email ni teléfono
                        names.push(safeDisplayName(window.currentLiveBroadcasters[uid].name));
                    }
                }
                const nameStr = names.length > 0 ? names.join(', ') : '';
                marqueeText.innerText = nameStr ? `Transmitiendo: ${nameStr}` : `Sintonía: ${programId.toUpperCase()}`;
                marqueeText.style.color = 'var(--neon-green)';
            }
        }
    } else {
        if (hasActiveStreams) {
            statusText.innerText = "Esperando transmisión...";
        } else {
            statusText.innerText = "Sintonizando...";
        }
        statusBadge.classList.remove('live');
        stopVisualizerLoop();
        initCanvas();

        // Volver a la info del programa en grilla
        applyScheduleUI();

        if (!window.messageRevertTimeout) {
            stationSub.innerText = `Esperando señal de transmisión...`;
            stationSub.style.color = 'var(--text-muted)';
            const marqueeText = document.getElementById('marquee-text');
            if (marqueeText) {
                marqueeText.innerText = `Esperando señal de transmisión...`;
                marqueeText.style.color = 'var(--text-muted)';
            }
        }
    }
}

// Crear una señal de silencio para iniciar el protocolo WebRTC
let sharedSilenceStream = null;

function createSilenceStream() {

    if (sharedSilenceStream) {
        return sharedSilenceStream;
    }

    const ctx = getAudioContext();

    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();

    gain.gain.value = 0;

    const dst = ctx.createMediaStreamDestination();

    oscillator.connect(gain);
    gain.connect(dst);

    oscillator.start();

    sharedSilenceStream = dst.stream;

    return sharedSilenceStream;
}

// Bucle de renderizado para el visualizador neón
function startVisualizerLoop() {
    if (!canvas || !canvasCtx || !analyser) return;
    if (!isPlaying || !hasActiveAudioStreams()) return;

    stopVisualizerLoop();
    if (!resizeWaveCanvas()) return;

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    function drawWave() {
        if (!isPlaying || !hasActiveAudioStreams() || !analyser) {
            animationFrameId = null;
            initCanvas();
            return;
        }

        animationFrameId = requestAnimationFrame(drawWave);

        if (!resizeWaveCanvas()) return;

        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        analyser.getByteTimeDomainData(dataArray);

        canvasCtx.fillStyle = 'rgba(12, 12, 24, 0.4)';
        canvasCtx.fillRect(0, 0, w, h);

        const gradient = canvasCtx.createLinearGradient(0, 0, w, 0);
        gradient.addColorStop(0, '#00c8f0');
        gradient.addColorStop(0.45, '#ff2d6f');
        gradient.addColorStop(1, '#7c5cff');

        canvasCtx.lineWidth = 2.5;
        canvasCtx.strokeStyle = gradient;
        canvasCtx.beginPath();

        const sliceWidth = w / bufferLength;
        const midY = h / 2;
        const amp = h * 0.42;
        let x = 0;

        for (let i = 0; i < bufferLength; i++) {
            const normalized = (dataArray[i] - 128) / 128;
            const y = midY + normalized * amp;

            if (i === 0) {
                canvasCtx.moveTo(x, y);
            } else {
                canvasCtx.lineTo(x, y);
            }

            x += sliceWidth;
        }

        canvasCtx.stroke();
    }

    drawWave();
}

// Cronómetro de sintonía
function startTimer() {
    startTime = Date.now();
    timerInterval = setInterval(() => {
        const totalSeconds = Math.floor((Date.now() - startTime) / 1000);
        const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
        const seconds = (totalSeconds % 60).toString().padStart(2, '0');
        if (elapsedTime) elapsedTime.innerText = `TIEMPO: ${minutes}:${seconds}`;
    }, 1000);
}

function stopTimer() {
    if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
    }
    if (elapsedTime) elapsedTime.innerText = "TIEMPO: 00:00";
}

// Estimación de latencia de red WebRTC
function estimateLatency() {
    const activeUids = Object.keys(activeCalls);
    if (activeUids.length === 0 || !peer) return;

    try {
        const firstCallEntry = activeCalls[activeUids[0]];
        if (!firstCallEntry || !firstCallEntry.call || !firstCallEntry.call.peerConnection) {
            if (latencyEstimate) {
                latencyEstimate.innerText = `LATENCIA: -- ms`;
            }
            return;
        }

        const pc = firstCallEntry.call.peerConnection;
        pc.getStats().then(stats => {
            let rtt = null;
            stats.forEach(report => {
                if (report.type === 'candidate-pair' && report.state === 'succeeded' && typeof report.currentRoundTripTime !== 'undefined') {
                    rtt = Math.round(report.currentRoundTripTime * 1000);
                }
            });

            if (latencyEstimate) {
                if (rtt !== null) {
                    latencyEstimate.innerText = `LATENCIA: ~${rtt} ms`;
                } else {
                    latencyEstimate.innerText = `LATENCIA: conectando...`;
                }
            }
        }).catch(err => {
            console.warn("No se pudieron obtener estadísticas de conexión WebRTC:", err);
            if (latencyEstimate) {
                latencyEstimate.innerText = `LATENCIA: -- ms`;
            }
        });
    } catch (e) {
        console.error("Error en estimateLatency:", e);
    }
}

// Controlar Play / Pause
function togglePlay() {
    if (getMode() === 'vod') {
        toggleVodPlayback();
        syncMainPlayerFromVodState();
        return;
    }

    const activeUids = Object.keys(activeCalls);
    if (activeUids.length === 0) {
        // Manejo de Auto-DJ Play/Pause
        if (isAutoDjActive) {
            const panelAudio = getPanelAudioElement();
            if (isPlaying) {
                panelAudio.pause();
                isPlaying = false;
                playerBtn?.classList.remove('playing');
                if (statusText) statusText.innerText = 'En Pausa (Auto)';
            } else {
                // Si la canción actual del Auto-DJ es inválida o vacía, pedir una nueva
                if (!window.currentAutoDjData || !window.currentAutoDjData.song_url) {
                    if (statusText) statusText.innerText = 'Cargando...';
                    playerBtn?.classList.add('playing');
                    playNextAutoDJSong();
                    return;
                }
                
                // Si el elemento de audio no tiene fuente válida, regenerar URL firmada
                // (puede ocurrir si la URL pre-firmada expiró o era inválida)
                if (!panelAudio.src || panelAudio.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) {
                    if (statusText) statusText.innerText = 'Cargando URL...';
                    playerBtn?.classList.add('playing');
                    // Forzar omitir el cooldown limpiando el timestamp
                    if (window.currentAutoDjData) window.currentAutoDjData.started_at = 0;
                    playNextAutoDJSong();
                    return;
                }
                
                if (window.currentAutoDjData) {
                    const now = Date.now();
                    const startedAt = window.currentAutoDjData.started_at || now;
                    const targetTime = (now - startedAt) / 1000;
                    if (panelAudio.duration && targetTime < panelAudio.duration) {
                        panelAudio.currentTime = targetTime;
                    }
                }
                panelAudio.play().then(() => {
                    isPlaying = true;
                    playerBtn?.classList.add('playing');
                    if (statusText) statusText.innerText = 'Radio Automática';
                    // Asegurarse de que el audio no esté silenciado
                    panelAudio.muted = false;
                    applyVolumeFromSlider();
                }).catch(e => {
                    console.warn('AutoDJ play error:', e.name, e.message);
                    if (e.name === 'NotSupportedError' || e.name === 'NotAllowedError') {
                        // URL expirada o sin fuente: pedir URLs nuevas al backend
                        if (window.currentAutoDjData) window.currentAutoDjData.started_at = 0;
                        playNextAutoDJSong();
                    }
                });
            }
        }
        return;
    }

    if (isPlaying) {
        pauseLivePlayback();
    } else {
        resumeLivePlayback();
    }
}

async function pauseLivePlayback() {
    if (!audioCtx) return;
    await audioCtx.suspend().catch(() => {});
    isPlaying = false;
    playerBtn?.classList.remove('playing');
    stopTimer();
    stopVisualizerLoop();
    initCanvas();
    if (statusText) statusText.innerText = 'En Pausa';
    syncSharedLiveState(false);
}

async function resumeLivePlayback() {
    await unlockAudioContext();
    if (!audioCtx) return;
    await audioCtx.resume().catch(() => {});
    isPlaying = true;
    playerBtn?.classList.add('playing');
    startTimer();
    startVisualizerLoop();
    if (statusText) statusText.innerText = 'En Vivo';
    syncSharedLiveState(true);
}

function disconnectWebRtc() {
    console.log('🛑 Desconectando reproductor');

    isPlaying = false;

    playerBtn?.classList.remove('playing');

    if (statusText) statusText.innerText = 'Desconectado';

    statusBadge?.classList.remove('live');

    stopTimer();

    if (latencyEstimate) latencyEstimate.innerText = 'LATENCIA: -- ms';

    stopVisualizerLoop();
    initCanvas();

    if (activeStreamsUnsubscribe) {
        try {
            activeStreamsUnsubscribe();
        } catch (e) { }

        activeStreamsUnsubscribe = null;
    }

    Object.keys(activeCalls).forEach(closeCallForBroadcaster);

    activeCalls = {};

    if (audioCtx && audioCtx.state !== 'closed') {
        audioCtx.suspend().catch((e) => {
            console.error('Error suspendiendo AudioContext:', e);
        });
    }

    cleanupAllListeners();
}

function handleDisconnect() {
    disconnectWebRtc();
    currentlyConnectedProgramId = null;
    currentConnectedProgram = null;
    clearLiveState();
    checkAndStartAutoDJ();
}

registerLiveHandlers({
    connect: async (programId, opts = {}) => {
        userHasInteracted = true;
        pendingAudioStart = false;
        currentlyConnectedProgramId = programId;
        currentConnectedProgram = null;
        await connectToStation(programId);
        if (opts.resume === false && isPlaying) {
            await pauseLivePlayback();
        }
    },
    pause: pauseLivePlayback,
    resume: resumeLivePlayback,
    disconnect: async () => {
        disconnectWebRtc();
        currentlyConnectedProgramId = null;
        currentConnectedProgram = null;
        checkAndStartAutoDJ();
    }
});

// Controlar slider de volumen
function updateSliderTrack(slider) {
    const min = parseFloat(slider.min) || 0;
    const max = parseFloat(slider.max) || 1;
    const val = parseFloat(slider.value);
    const pct = ((val - min) / (max - min)) * 100;
    slider.style.setProperty('--val', pct.toFixed(1));
}

if (volumeSlider) {
    volumeSlider.addEventListener('input', (e) => {
        applyVolumeFromSlider();
        updateSliderTrack(e.target);
    });
    volumeSlider.addEventListener('change', (e) => {
        applyVolumeFromSlider();
        updateSliderTrack(e.target);
    });
    updateSliderTrack(volumeSlider);
}

playerBtn.addEventListener('click', () => {
    // Sincrónicamente intentar desbloquear Web Audio (Requisito estricto en iOS/Safari)
    if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(console.warn);
    } else if (!audioCtx) {
        unlockAudioContext().catch(console.warn);
    }

    userHasInteracted = true;

    if (getMode() === 'vod') {
        // En VOD, el play/pause de la etiqueta <audio> debe ser síncrono
        togglePlay();
        return;
    }

    const activeUids = Object.keys(activeCalls);
    if (activeUids.length === 0 && isAutoDjActive) {
        // Auto DJ utiliza un elemento <audio>, que también requiere play() síncrono
        togglePlay();
        enableRadioPlayback().catch(console.warn);
        return;
    }

    // En vivo (WebRTC), gestionamos asincronía
    enableRadioPlayback().then(() => {
        togglePlay();
    });
});

// ============================================================
// LÓGICA DEL CHAT DE LA COMUNIDAD EN VIVO (CLOUD FIRESTORE)
// ============================================================
const chatAuthArea = document.getElementById('chat-auth-area');
const chatUserMenu = document.getElementById('chat-user-menu');
let chatUserMenuOpen = false;
const chatMessages = document.getElementById('chat-messages');
const chatForm = document.getElementById('chat-form');
const chatInput = document.getElementById('chat-input');
const chatSendBtn = document.getElementById('chat-send-btn');
const chatCharCounter = document.getElementById('chat-char-counter');
const activeChatProgramName = document.getElementById('active-chat-program-name');
const emojiBtn = document.getElementById('emoji-btn');
const emojiPickerContainer = document.getElementById('emoji-picker-container');
const emojiPicker = document.querySelector('emoji-picker');

let currentUser = null;
let currentProgramId = null;
let unsubscribeChat = null;
let unsubscribeChatNotifications = null;
let currentPublicChatMsgs = [];
let publicChatPresenceDisplay = null;
let unsubscribeChatPresence = null;
let publicChatPresenceTimer = null;
let publicChatNotifications = [];
let pendingPublicChatReply = null;
let activePublicChatNotification = null;

const publicChatNotificationsEl = document.getElementById('public-chat-notifications');
const publicChatReplyPreviewEl = document.getElementById('public-chat-reply-preview');
const publicChatReplyPreviewTextEl = document.getElementById('public-chat-reply-preview-text');
const publicChatReplyPreviewCancelEl = document.getElementById('public-chat-reply-preview-cancel');
const publicChatNotifyOverlayEl = document.getElementById('public-chat-notify-overlay');
const publicChatNotifyBodyEl = document.getElementById('public-chat-notify-body');
const publicChatNotifyViewBtn = document.getElementById('public-chat-notify-view-btn');
const publicChatNotifyReplyBtn = document.getElementById('public-chat-notify-reply-btn');
const publicChatNotifyCancelBtn = document.getElementById('public-chat-notify-cancel-btn');

if (typeof unsubscribeChat === "function") {
    unsubscribeChat();
}

function closeChatUserMenu() {
    chatUserMenuOpen = false;
    const dropdown = chatUserMenu?.querySelector('.chat-user-dropdown');
    const toggleBtn = chatUserMenu?.querySelector('.chat-user-avatar-btn');
    if (dropdown) dropdown.hidden = true;
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'false');
}

function getUserInitial(user) {
    const label = user.displayName || user.email || 'O';
    return label.charAt(0).toUpperCase();
}

// Invitado: botones de login; logueado: avatar junto al título con menú
function renderChatAuthArea() {
    if (currentUser) {
        if (chatAuthArea) {
            chatAuthArea.innerHTML = '';
            chatAuthArea.hidden = true;
        }
        renderChatUserMenu();
    } else {
        closeChatUserMenu();
        if (chatUserMenu) {
            chatUserMenu.hidden = true;
            chatUserMenu.innerHTML = '';
        }
        if (!chatAuthArea) return;
        chatAuthArea.hidden = false;
        chatAuthArea.innerHTML = '';

        const loginBtn = document.createElement('button');
        loginBtn.type = 'button';
        loginBtn.className = 'google-login-btn';
        loginBtn.innerHTML = `
            <svg class="google-icon-svg" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#EA4335" d="M12.24 10.285V14.4h6.887c-.275 1.565-1.88 4.604-6.887 4.604-4.33 0-7.859-3.578-7.859-8s3.53-8 7.859-8c2.46 0 4.105 1.025 5.047 1.926l3.227-3.11c-2.073-1.932-4.897-3.105-8.274-3.105C5.372 0 0 5.372 0 12s5.372 12 12.24 12c7.17 0 11.942-5.047 11.942-12.17 0-.82-.09-1.436-.2-1.83H12.24z"/>
            </svg>
            Identificarse con Google
        `;
        loginBtn.addEventListener('click', () => signInWithGoogleChat());
        chatAuthArea.appendChild(loginBtn);
    }
}

function renderChatUserMenu() {
    if (!chatUserMenu || !currentUser) return;

    closeChatUserMenu();
    chatUserMenu.hidden = false;
    chatUserMenu.innerHTML = '';

    const displayName = currentUser.displayName || currentUser.email || 'Oyente';

    const avatarBtn = document.createElement('button');
    avatarBtn.type = 'button';
    avatarBtn.className = 'chat-user-avatar-btn';
    avatarBtn.title = displayName;
    avatarBtn.setAttribute('aria-label', `Menú de ${displayName}`);
    avatarBtn.setAttribute('aria-expanded', 'false');
    avatarBtn.setAttribute('aria-haspopup', 'true');

    if (currentUser.photoURL) {
        const avatarImg = document.createElement('img');
        avatarImg.className = 'chat-user-avatar-img';
        avatarImg.src = currentUser.photoURL;
        avatarImg.alt = '';
        avatarImg.referrerPolicy = 'no-referrer';
        avatarBtn.appendChild(avatarImg);
    } else {
        const avatarInitial = document.createElement('span');
        avatarInitial.className = 'chat-user-avatar-initial';
        avatarInitial.textContent = getUserInitial(currentUser);
        avatarBtn.appendChild(avatarInitial);
    }

    const dropdown = document.createElement('div');
    dropdown.className = 'chat-user-dropdown';
    dropdown.hidden = true;
    dropdown.setAttribute('role', 'menu');

    const userRow = document.createElement('div');
    userRow.className = 'chat-user-dropdown-header';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'chat-user-dropdown-name';
    nameSpan.textContent = displayName;
    userRow.appendChild(nameSpan);
    dropdown.appendChild(userRow);

    const logoutBtn = document.createElement('button');
    logoutBtn.type = 'button';
    logoutBtn.className = 'chat-user-dropdown-item chat-user-dropdown-item--logout';
    logoutBtn.setAttribute('role', 'menuitem');
    logoutBtn.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>
            <polyline points="16 17 21 12 16 7"/>
            <line x1="21" y1="12" x2="9" y2="12"/>
        </svg>
        Cerrar sesión
    `;
    logoutBtn.addEventListener('click', () => {
        closeChatUserMenu();
        signOut(auth).catch((err) => console.error('Error al cerrar sesión:', err));
    });
    dropdown.appendChild(logoutBtn);

    avatarBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        chatUserMenuOpen = !chatUserMenuOpen;
        dropdown.hidden = !chatUserMenuOpen;
        avatarBtn.setAttribute('aria-expanded', String(chatUserMenuOpen));
    });

    chatUserMenu.appendChild(avatarBtn);
    chatUserMenu.appendChild(dropdown);
}

document.addEventListener('click', (e) => {
    if (!chatUserMenuOpen || !chatUserMenu) return;
    if (!chatUserMenu.contains(e.target)) {
        closeChatUserMenu();
    }
});

// Observador del estado de autenticación de Firebase (chat)
if (auth) {
    onAuthStateChanged(
        auth,
        async (user) => {
            if (user) {
                try {
                    await user.getIdToken(false);
                } catch (tokenErr) {
                    await recoverFromInvalidAuthToken(tokenErr);
                    currentUser = null;
                    updateAuthTriggerForUser(null);
                    renderChatAuthArea();
                    updateChatInputState();
                    return;
                }
            }
            currentUser = user;
            updateAuthTriggerForUser(user);
            renderChatAuthArea();
            updateChatInputState();
            if (user && currentProgramId) void touchPublicChatPresence();
        },
        (authErr) => {
            void recoverFromInvalidAuthToken(authErr);
        }
    );
} else {
    console.error('Firebase Auth no inicializado');
    updateAuthTriggerForUser(null);
}

// Actualizar el estado habilitado/deshabilitado del input de chat
function updateChatInputState() {
    if (!chatInput || !chatSendBtn) return;

    if (currentUser) {
        chatInput.disabled = false;
        chatInput.placeholder = "Escribe un mensaje en el chat...";
        if (emojiBtn) emojiBtn.disabled = false;
    } else {
        chatInput.disabled = true;
        chatInput.value = '';
        chatInput.placeholder = "Inicia sesión con Google para comentar...";
        chatSendBtn.disabled = true;
        if (emojiBtn) emojiBtn.disabled = true;
        chatCharCounter.innerText = "0/300";
        chatCharCounter.classList.remove('limit-warn');
        if (emojiPickerContainer) emojiPickerContainer.classList.add('is-hidden');
    }
}

const unsubscribers = [];
function registerUnsub(fn) {
    unsubscribers.push(fn);
}

function cleanupAllListeners() {
    unsubscribers.forEach(fn => {
        try { fn(); } catch (e) { }
    });
    unsubscribers.length = 0;
}


function clearPendingPublicChatReply() {
    pendingPublicChatReply = null;
    if (publicChatReplyPreviewEl) publicChatReplyPreviewEl.hidden = true;
}

function startPublicChatReply(msg) {
    if (!msg?.id || !currentUser) return;
    pendingPublicChatReply = {
        id: msg.id,
        uid: msg.uid,
        name: msg.name,
        text: msg.text
    };
    if (publicChatReplyPreviewEl) publicChatReplyPreviewEl.hidden = false;
    if (publicChatReplyPreviewTextEl) {
        publicChatReplyPreviewTextEl.textContent = formatReplyPreviewText(msg, { nameKey: 'name', textKey: 'text' });
    }
    chatInput?.focus();
}

function scrollToPublicChatMessage(messageId) {
    const ok = highlightChatMessage(chatMessages, messageId);
    if (!ok) {
        alert('Ese mensaje no está visible en el historial cargado.');
        return false;
    }
    const cited = findChatMessageById(currentPublicChatMsgs, messageId);
    if (cited?.timestamp) {
        const { dateTimeFull } = formatChatMessageDateTime(cited.timestamp);
        if (dateTimeFull) alert(`Mensaje publicado: ${dateTimeFull}`);
    }
    return true;
}

function renderPublicChatMessage(docId, data, container) {
    if (!data.name || !data.text) return;

    const isMyMessage = currentUser && data.uid === currentUser.uid;
    renderUnifiedChatMessage(container, {
        messageId: docId,
        isMine: isMyMessage,
        nombre: data.name,
        photoURL: data.photoURL || null,
        textKey: 'text',
        texto: data.text,
        timestamp: data.timestamp,
        replyTo: data.reply_to,
        onJumpToReply: data.reply_to?.message_id
            ? () => scrollToPublicChatMessage(data.reply_to.message_id)
            : null,
        showReplyButton: !!currentUser,
        onReply: currentUser ? () => startPublicChatReply({ id: docId, ...data }) : null
    });
}

function renderPublicChatMessages(messages, { scrollToBottom = true } = {}) {
    if (!chatMessages) return;
    chatMessages.innerHTML = '';

    if (!messages.length) {
        renderChatEmptyState(chatMessages, 'No hay mensajes aún. Sé el primero en comentar.');
        syncPublicChatPresenceUi();
        return;
    }

    messages.forEach((m) => renderPublicChatMessage(m.id, m, chatMessages));
    if (scrollToBottom) chatMessages.scrollTop = chatMessages.scrollHeight;
    syncPublicChatPresenceUi();
}

function ensurePublicChatPresenceDisplay() {
    const presenceEl = document.getElementById('public-chat-presence');
    const hintEl = document.getElementById('public-chat-presence-hint');
    const wrapEl = document.getElementById('public-chat-presence-wrap');
    if (!presenceEl) return null;
    if (!publicChatPresenceDisplay) {
        publicChatPresenceDisplay = createChatPresenceDisplay(presenceEl, hintEl, {
            emptyHint: 'Conéctate para aparecer en el chat.',
            activeHint: 'Oyentes en el chat · hasta 15 visibles con más actividad'
        });
    }
    applyPresenceLayoutMode(wrapEl);
    return publicChatPresenceDisplay;
}

function syncPublicChatPresenceUi() {
    const display = ensurePublicChatPresenceDisplay();
    if (!display) return;
    const stats = buildMessageStatsFromChat(currentPublicChatMsgs, {
        uidKey: 'uid',
        tsKey: 'timestamp'
    });
    display.setMessageStats(stats);
}

async function touchPublicChatPresence() {
    if (!db || !currentProgramId || !currentUser) return;
    await setDoc(
        doc(db, 'program_chats', currentProgramId, 'presence', currentUser.uid),
        {
            uid: currentUser.uid,
            name: currentUser.displayName || currentUser.email?.split('@')[0] || 'Oyente',
            photoURL: currentUser.photoURL || null,
            last_seen: Date.now()
        },
        { merge: true }
    ).catch(() => {});
}

function stopPublicChatPresence() {
    if (unsubscribeChatPresence) {
        unsubscribeChatPresence();
        unsubscribeChatPresence = null;
    }
    if (publicChatPresenceTimer) {
        clearInterval(publicChatPresenceTimer);
        publicChatPresenceTimer = null;
    }
    publicChatPresenceDisplay?.destroy();
    publicChatPresenceDisplay = null;
}

function startPublicChatPresence(programId) {
    stopPublicChatPresence();
    if (!db || !programId) return;

    const presenceEl = document.getElementById('public-chat-presence');
    if (!presenceEl) return;
    ensurePublicChatPresenceDisplay();

    unsubscribeChatPresence = onSnapshot(
        collection(db, 'program_chats', programId, 'presence'),
        (snap) => {
            const users = [];
            snap.forEach((d) => {
                const data = d.data();
                users.push({
                    uid: d.id,
                    id: d.id,
                    nombre: data.name,
                    name: data.name,
                    photoURL: data.photoURL,
                    last_seen: data.last_seen,
                    online: true
                });
            });
            publicChatPresenceDisplay?.setUsers(users);
            syncPublicChatPresenceUi();
        },
        (err) => console.warn('Chat presence:', err)
    );
    registerUnsub(unsubscribeChatPresence);

    void touchPublicChatPresence();
    publicChatPresenceTimer = setInterval(() => { void touchPublicChatPresence(); }, 12_000);
}

function renderPublicChatNotificationsList() {
    if (!publicChatNotificationsEl) return;
    const active = publicChatNotifications.filter((n) => !n.dismissed);
    if (!active.length) {
        publicChatNotificationsEl.hidden = true;
        publicChatNotificationsEl.innerHTML = '';
        return;
    }
    publicChatNotificationsEl.hidden = false;
    publicChatNotificationsEl.innerHTML = '';
    active.forEach((notif) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chat-notify-chip';
        btn.innerHTML = `<span class="chat-notify-chip__icon" aria-hidden="true">💬</span>
            <span class="chat-notify-chip__text"><strong>${escapeChatHtml(notif.from_nombre)}</strong> respondió a tu mensaje</span>`;
        btn.addEventListener('click', () => openPublicChatNotificationDialog(notif));
        publicChatNotificationsEl.appendChild(btn);
    });
}

function openPublicChatNotificationDialog(notif) {
    activePublicChatNotification = notif;
    if (!publicChatNotifyOverlayEl || !publicChatNotifyBodyEl) return;
    publicChatNotifyBodyEl.innerHTML = `
        <strong>${escapeChatHtml(notif.from_nombre)}</strong> citó tu mensaje y respondió:
        <span class="chat-notify-dialog__quote">«${escapeChatHtml(notif.reply_text_preview || '')}»</span>`;
    publicChatNotifyOverlayEl.hidden = false;
}

function closePublicChatNotificationDialog() {
    activePublicChatNotification = null;
    if (publicChatNotifyOverlayEl) publicChatNotifyOverlayEl.hidden = true;
}

async function dismissPublicChatNotification(notifId) {
    if (!currentProgramId || !notifId) return;
    await updateDoc(
        doc(db, 'program_chats', currentProgramId, 'chat_reply_notifications', notifId),
        { dismissed: true }
    );
}

function subscribeToPublicChatNotifications(programId) {
    if (unsubscribeChatNotifications) unsubscribeChatNotifications();
    if (!db || !programId || !currentUser?.uid) return;

    unsubscribeChatNotifications = onSnapshot(
        collection(db, 'program_chats', programId, 'chat_reply_notifications'),
        (snap) => {
            publicChatNotifications = snap.docs
                .map((d) => ({ id: d.id, ...d.data() }))
                .filter((n) => n.target_uid === currentUser.uid && !n.dismissed);
            renderPublicChatNotificationsList();
        },
        (err) => console.error('Public chat notifications:', err)
    );
    registerUnsub(unsubscribeChatNotifications);
}

// Configurar el listener en tiempo real de Firestore para el chat del programa activo
function setupChatListener(programId) {
    if (!db || !chatMessages) return;
    if (!programId) return;

    if (unsubscribeChat) unsubscribeChat();
    if (unsubscribeChatNotifications) unsubscribeChatNotifications();
    stopPublicChatPresence();
    clearPendingPublicChatReply();

    chatMessages.innerHTML = `
        <div class="chat-empty-state">
            <span>Cargando comentarios...</span>
        </div>
    `;

    try {
        const q = query(
            collection(db, "program_chats", programId, "messages"),
            orderBy("timestamp", "asc"),
            limit(50)
        );

        unsubscribeChat = onSnapshot(q, (snapshot) => {
            currentPublicChatMsgs = [];
            snapshot.forEach((d) => {
                currentPublicChatMsgs.push({ id: d.id, ...d.data() });
            });
            renderPublicChatMessages(currentPublicChatMsgs);
        }, (error) => {
            console.error("Error Firestore chat:", error);
        });

        registerUnsub(unsubscribeChat);
        subscribeToPublicChatNotifications(programId);
        startPublicChatPresence(programId);

    } catch (err) {
        console.error("Fallo crítico al establecer Snapshot:", err);
    }
}
// Sanitizar HTML para evitar XSS
function escapeHtml(unsafe) {
    return unsafe
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// Habilitar/Deshabilitar botón de enviar y manejar contador de caracteres en tiempo real
chatInput.addEventListener('input', (e) => {
    const textLen = e.target.value.length;
    chatCharCounter.innerText = `${textLen}/300`;

    if (textLen > 250) {
        chatCharCounter.classList.add('limit-warn', 'rc-chat-counter--warn');
    } else {
        chatCharCounter.classList.remove('limit-warn', 'rc-chat-counter--warn');
    }

    chatSendBtn.disabled = textLen === 0 || textLen > 300;
});

// Manejo del Emoji Picker
if (emojiBtn && emojiPickerContainer && emojiPicker) {
    emojiBtn.addEventListener('click', () => {
        emojiPickerContainer.classList.toggle('is-hidden');
    });

    emojiPicker.addEventListener('emoji-click', (event) => {
        chatInput.value += event.detail.unicode;
        chatInput.dispatchEvent(new Event('input')); // disparar evento para actualizar contador
        chatInput.focus();
    });

    document.addEventListener('click', (e) => {
        if (!emojiPickerContainer.contains(e.target) && !emojiBtn.contains(e.target)) {
            emojiPickerContainer.classList.add('is-hidden');
        }
    });
}

// ============================================================
// DETECTOR DE DISPOSITIVO, MENÚ MÓVIL Y CHAT COLAPSABLE
// ============================================================
const navToggle = document.getElementById('nav-toggle');
const topBarNav = document.getElementById('top-bar-nav');
const navBackdrop = document.getElementById('nav-backdrop');
const socialCard = document.getElementById('social-card');
const chatToggleBtn = document.getElementById('chat-toggle-btn');
const CHAT_MINIMIZED_KEY = 'radio_cola_chat_minimized';

function isCompactLayout() {
    const device = document.documentElement.dataset.device;
    return device === 'mobile' || device === 'tablet';
}

function setChatMinimized(minimized, persist = true) {
    if (!socialCard) return;
    if (!isCompactLayout()) {
        socialCard.classList.remove('is-chat-minimized');
        if (chatToggleBtn) chatToggleBtn.setAttribute('aria-expanded', 'true');
        return;
    }

    socialCard.classList.toggle('is-chat-minimized', minimized);
    if (chatToggleBtn) {
        chatToggleBtn.setAttribute('aria-expanded', String(!minimized));
        chatToggleBtn.title = minimized ? 'Mostrar chat' : 'Minimizar chat';
        const label = chatToggleBtn.querySelector('.chat-toggle-label');
        if (label) label.textContent = minimized ? 'Chat' : 'Minimizar';
    }
    if (persist) {
        try {
            sessionStorage.setItem(CHAT_MINIMIZED_KEY, minimized ? '1' : '0');
        } catch (_) { /* ignore */ }
    }
}

function initChatToggle() {
    if (!chatToggleBtn || !socialCard) return;

    let saved = null;
    try {
        saved = sessionStorage.getItem(CHAT_MINIMIZED_KEY);
    } catch (_) { /* ignore */ }

    if (saved === '1') setChatMinimized(true, false);
    else if (saved === '0') setChatMinimized(false, false);
    else if (isCompactLayout()) setChatMinimized(true, false);

    chatToggleBtn.addEventListener('click', () => {
        const willMinimize = !socialCard.classList.contains('is-chat-minimized');
        setChatMinimized(willMinimize);
    });
}

initChatToggle();

function setMobileNavOpen(open) {
    if (!navToggle || !topBarNav) return;
    navToggle.setAttribute('aria-expanded', String(open));
    topBarNav.classList.toggle('is-open', open);
    document.body.classList.toggle('nav-open', open);
    if (navBackdrop) {
        navBackdrop.hidden = !open;
        navBackdrop.setAttribute('aria-hidden', String(!open));
    }
}

function closeMobileNav() {
    if (document.documentElement.classList.contains('device-mobile')) {
        setMobileNavOpen(false);
    }
}

if (navToggle && topBarNav) {
    navToggle.addEventListener('click', () => {
        const isOpen = navToggle.getAttribute('aria-expanded') === 'true';
        setMobileNavOpen(!isOpen);
    });

    topBarNav.querySelectorAll('.top-bar-btn, a.top-bar-btn').forEach((el) => {
        el.addEventListener('click', closeMobileNav);
    });

    if (navBackdrop) {
        navBackdrop.addEventListener('click', closeMobileNav);
    }
}

initDeviceDetector((device) => {
    applyPresenceLayoutMode(document.getElementById('public-chat-presence-wrap'));
    if (device !== 'mobile') {
        closeMobileNav();
    }
    if (device === 'desktop') {
        setChatMinimized(false, false);
    } else {
        const saved = sessionStorage.getItem(CHAT_MINIMIZED_KEY);
        if (saved === null) setChatMinimized(true, false);
    }
    requestAnimationFrame(() => {
        if (isPlaying && hasActiveAudioStreams()) {
            resizeWaveCanvas();
        } else {
            initCanvas();
        }
    });
});

publicChatReplyPreviewCancelEl?.addEventListener('click', clearPendingPublicChatReply);

publicChatNotifyViewBtn?.addEventListener('click', async () => {
    const notif = activePublicChatNotification;
    if (!notif) return;
    closePublicChatNotificationDialog();
    renderPublicChatMessages(currentPublicChatMsgs, { scrollToBottom: false });
    scrollToPublicChatMessage(notif.quoted_message_id);
    await dismissPublicChatNotification(notif.id);
});

publicChatNotifyReplyBtn?.addEventListener('click', async () => {
    const notif = activePublicChatNotification;
    if (!notif) return;
    const quoted = findChatMessageById(currentPublicChatMsgs, notif.quoted_message_id) || {
        id: notif.quoted_message_id,
        uid: currentUser?.uid,
        name: 'Tu mensaje',
        text: notif.quoted_text || ''
    };
    startPublicChatReply(quoted);
    closePublicChatNotificationDialog();
    await dismissPublicChatNotification(notif.id);
});

publicChatNotifyCancelBtn?.addEventListener('click', async () => {
    const notif = activePublicChatNotification;
    closePublicChatNotificationDialog();
    if (notif) await dismissPublicChatNotification(notif.id);
});

publicChatNotifyOverlayEl?.addEventListener('click', (e) => {
    if (e.target === publicChatNotifyOverlayEl) {
        void (async () => {
            const notif = activePublicChatNotification;
            closePublicChatNotificationDialog();
            if (notif) await dismissPublicChatNotification(notif.id);
        })();
    }
});

// Enviar mensaje al enviar el formulario
chatForm.addEventListener('submit', async (e) => {
    e.preventDefault();

    if (!currentUser) {
        alert("Debes iniciar sesión con Google para comentar.");
        return;
    }

    const messageText = chatInput.value.trim();
    if (messageText === '' || messageText.length > 300) return;

    if (!db || !currentProgramId) {
        console.error("Base de datos no inicializada o canal de programa inválido.");
        return;
    }

    chatSendBtn.disabled = true;

    const chatRcToken = await getRecaptchaToken('CHAT').catch(() => '');
    const chatRcCheck = await verifyRecaptchaOnServer(chatRcToken, 'CHAT');
    if (!chatRcCheck.ok) {
        chatSendBtn.disabled = false;
        alert(chatRcCheck.message || 'Verificación de seguridad fallida.');
        return;
    }

    const payload = {
        name: currentUser.displayName || "Oyente Anónimo",
        text: messageText,
        timestamp: serverTimestamp(),
        uid: currentUser.uid,
        photoURL: currentUser.photoURL
    };

    const replyTarget = pendingPublicChatReply;
    if (replyTarget) {
        payload.reply_to = buildReplyToPayload(
            { id: replyTarget.id, uid: replyTarget.uid, name: replyTarget.name, text: replyTarget.text },
            { nameKey: 'name', textKey: 'text' }
        );
    }

    addDoc(collection(db, "program_chats", currentProgramId, "messages"), payload)
        .then(async (docRef) => {
            if (replyTarget?.uid && replyTarget.uid !== currentUser.uid) {
                await addDoc(collection(db, 'program_chats', currentProgramId, 'chat_reply_notifications'), {
                    target_uid: replyTarget.uid,
                    from_uid: currentUser.uid,
                    from_nombre: payload.name,
                    quoted_message_id: replyTarget.id,
                    reply_message_id: docRef.id,
                    quoted_text: truncateChatText(replyTarget.text, 200),
                    reply_text_preview: truncateChatText(messageText, 80),
                    dismissed: false,
                    creado_en: serverTimestamp()
                });
            }
            chatInput.value = '';
            chatCharCounter.innerText = "0/300";
            chatCharCounter.classList.remove('limit-warn');
            chatSendBtn.disabled = true;
            clearPendingPublicChatReply();
            chatInput.focus();
        })
        .catch((err) => {
            console.error("Error al escribir mensaje en Firestore:", err);
            alert("No se pudo enviar el comentario. Inténtalo de nuevo.");
            chatSendBtn.disabled = false;
        });
});

// ============================================================
// LÓGICA DE LA GUÍA DE PROGRAMACIÓN CONTINUA (CALENDARIO)
// ============================================================
let firebaseProgramsList = [];
let unsubscribePrograms = null;
let selectedDay = new Date().getDay(); // Hoy por defecto (0 = Domingo, 1 = Lunes, etc.)

const PROGRAMAS = [];

const ICONS = {
    relax: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>`,
    nature: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 3.58-1 11.37A7 7 0 0 1 11 20z"/><path d="M19 2l-7 7"/></svg>`,
    health: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>`,
    community: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>`,
    entertainment: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>`,
    news: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2Zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2"/><path d="M18 14h-8M18 18h-8M16 6H10v4h6V6z"/></svg>`,
    current_affairs: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>`,
    fashion: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4l3 12h14l3-12-6 7-4-7-4 7-6-7z"/><path d="M3 20h18"/></svg>`,
    sports: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.45 1-1 1H4v2h16v-2h-5c-.55 0-1-.45-1-1v-2.34"/><path d="M12 2a5 5 0 0 0-5 5v3a5 5 0 0 0 10 0V7a5 5 0 0 0-5-5z"/></svg>`,
    arts: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12c0 2.725 1.09 5.2 2.859 7 .176.176.239.435.159.678C4.862 20.175 4.772 20.702 4.772 21.25c0 .414.336.75.75.75H12z"/><circle cx="7.5" cy="10.5" r="1"/><circle cx="11.5" cy="7.5" r="1"/><circle cx="16.5" cy="9.5" r="1"/><circle cx="15.5" cy="14.5" r="1"/></svg>`,
    technology: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
    humor: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>`
};

function timeToMinutes(timeStr) {
    const [h, m] = timeStr.split(':').map(Number);
    return h * 60 + m;
}

function getDateForDayOfWeek(dayVal) {
    const today = new Date();
    const currentDayOfWeek = today.getDay(); // 0 (Dom) a 6 (Sáb)
    const distanceToMonday = currentDayOfWeek === 0 ? -6 : 1 - currentDayOfWeek;
    const monday = new Date(today);
    monday.setDate(today.getDate() + distanceToMonday);

    const offset = dayVal === 0 ? 6 : dayVal - 1;

    const target = new Date(monday);
    target.setDate(monday.getDate() + offset);
    return target;
}

// Obtener el string YYYY-MM-DD para un día de la semana actual (0-6)
function getYYYYMMDDForDay(dayVal) {
    const target = getDateForDayOfWeek(dayVal);
    const yyyy = target.getFullYear();
    const mm = String(target.getMonth() + 1).padStart(2, '0');
    const dd = String(target.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

// Helper para comprobar si un programa dinámico de Firestore está activo hoy
function isProgramActiveToday(prog) {
    if (!prog.recurrencia) return true; // los estáticos no tienen recurrencia

    const today = new Date().getDay(); // 0 = Domingo, 1 = Lunes, etc.

    if (prog.recurrencia === 'weekly') {
        return true;
    }
    if (prog.recurrencia === 'specific') {
        return Array.isArray(prog.dias_especificos) && prog.dias_especificos.includes(today);
    }
    if (prog.recurrencia === 'once') {
        const todayStr = getYYYYMMDDForDay(today);
        return prog.fecha === todayStr;
    }
    if (prog.recurrencia === 'interval') {
        return true; // Se asume activo para simplificar
    }
    return true;
}

// Determina qué programa ocupa un bloque de 30 minutos dado el día y minutos de inicio/fin
// Soporta programas que cruzan la medianoche y recurrencia semanal/específica/única vez
function getProgramForBlock(day, blockStart, blockEnd, programList) {
    const targetDateStr = getYYYYMMDDForDay(day);

    const targetDate = getDateForDayOfWeek(day);

    for (const prog of programList) {
        let activeOnDay = isProgramOnCalendarDate(prog, targetDate);

        // Si no está activo hoy, y NO es un programa que cruza la medianoche viniendo del día anterior, saltar
        // Pero si cruza la medianoche, su madrugada del día anterior se evaluará abajo, así que no descartar si blockStart es pequeño.
        const startMin = timeToMinutes(prog.inicio);
        let endMin = timeToMinutes(prog.fin);
        if (prog.fin === '00:00' || prog.fin === '24:00') endMin = 1440;
        const cruzaMedianoche = endMin <= startMin && endMin !== 0;

        if (!activeOnDay && !(cruzaMedianoche && blockEnd <= endMin)) {
            continue;
        }

        if (!cruzaMedianoche) {
            // Programa normal: inicio < fin dentro del mismo día
            if (activeOnDay && blockStart >= startMin && blockEnd <= endMin) {
                return prog;
            }
        } else {
            // Programa que cruza la medianoche (ej: 23:00 → 02:00)
            // Parte de la noche en el día actual (ej: Lunes 23:00–23:59)
            if (activeOnDay && blockStart >= startMin) {
                return prog;
            }
            // Parte de la madrugada en el día siguiente (ej: Martes 00:00–02:00)
            const prevDay = (day === 0) ? 6 : day - 1;
            const prevDateStr = getYYYYMMDDForDay(prevDay);

            const prevDate = getDateForDayOfWeek(prevDay);
            const prevDayActive = isProgramOnCalendarDate(prog, prevDate);

            if (prevDayActive && blockEnd <= endMin) {
                return prog;
            }
        }
    }
    return null; // Bloque vacío → Música Automática
}

// Escucha activa de programas en Firestore

function setupProgramsListener() {
    if (!db) return;
    unsubscribePrograms = onSnapshot(collection(db, "programas"), (snapshot) => {
        let progs = [];
        snapshot.forEach((docSnap) => {
            const data = docSnap.data();
            data.id = docSnap.id;
            progs.push(data);
        });

        if (progs.length > 0) {
            progs.sort((a, b) => a.inicio.localeCompare(b.inicio));
            firebaseProgramsList = progs;
            console.log("🔥 Grilla de programas cargada desde Firestore:", firebaseProgramsList);
        } else {
            firebaseProgramsList = [];
            console.log("⚠️ No hay programas en Firestore. Usando grilla estática de respaldo.");
        }
        renderProgramacion();
    }, (err) => {
        console.error("Error al escuchar cambios en programas de Firestore:", err);
        firebaseProgramsList = [];
        renderProgramacion();
    });
}

function renderDaysSelector() {
    const selector = document.getElementById('days-selector');
    if (!selector) return;

    selector.innerHTML = '';

    // Ordenar para empezar por Lunes (1) hasta Domingo (0)
    const ordenados = [
        { nombre: "Lun", valor: 1 },
        { nombre: "Mar", valor: 2 },
        { nombre: "Mié", valor: 3 },
        { nombre: "Jue", valor: 4 },
        { nombre: "Vie", valor: 5 },
        { nombre: "Sáb", valor: 6 },
        { nombre: "Dom", valor: 0 }
    ];

    // Botón "Ahora"
    const nowChip = document.createElement('button');
    const todayDayVal = new Date().getDay();
    // Si es el día de hoy, marcar como activo
    nowChip.className = `day-chip ${selectedDay === todayDayVal ? 'active' : ''}`;
    nowChip.style.fontWeight = '800';
    nowChip.innerHTML = '<span style="color: var(--neon-green); margin-right: 4px;">●</span> Ahora';
    nowChip.addEventListener('click', () => {
        selectedDay = new Date().getDay();
        renderDaysSelector();
        renderProgramacion();
    });
    selector.appendChild(nowChip);

    ordenados.forEach(dia => {
        const chip = document.createElement('button');
        chip.className = `day-chip ${selectedDay === dia.valor ? 'active' : ''}`;

        // Calcular la fecha real
        const dateObj = getDateForDayOfWeek(dia.valor);
        const dayNum = dateObj.getDate();
        chip.innerText = `${dia.nombre} ${dayNum}`;

        chip.addEventListener('click', () => {
            selectedDay = dia.valor;
            renderDaysSelector();
            renderProgramacion();
        });
        selector.appendChild(chip);
    });
}

function buildHalfHourBlocks() {
    const blocks = [];
    for (let h = 0; h < 24; h++) {
        const hStr = h.toString().padStart(2, '0');
        blocks.push({ inicio: `${hStr}:00`, fin: `${hStr}:30`, startMin: h * 60, endMin: h * 60 + 30 });
        blocks.push({
            inicio: `${hStr}:30`,
            fin: `${(h === 23 ? 0 : h + 1).toString().padStart(2, '0')}:00`,
            startMin: h * 60 + 30,
            endMin: h * 60 + 60
        });
    }
    return blocks;
}

/** Orden ruta: al aire → próximos → pasados (solo día «hoy»). */
function sortBlocksForDisplay(blocks, dayVal, todayDayVal, currentMinutes) {
    if (dayVal !== todayDayVal) return blocks;

    const live = [];
    const upcoming = [];
    const past = [];

    blocks.forEach((block) => {
        const isLive = currentMinutes >= block.startMin && currentMinutes < block.endMin;
        if (isLive) live.push(block);
        else if (block.startMin > currentMinutes) upcoming.push(block);
        else past.push(block);
    });

    return [...live, ...upcoming, ...past];
}

function formatNowClock(date = new Date()) {
    const h = String(date.getHours()).padStart(2, '0');
    const m = String(date.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
}

function createScheduleNowLine(now = new Date()) {
    const line = document.createElement('div');
    line.className = 'schedule-now-line';
    line.setAttribute('role', 'presentation');
    line.setAttribute('aria-hidden', 'true');
    const clock = formatNowClock(now);
    line.innerHTML = `
        <div class="schedule-now-line__time">${clock}</div>
        <div class="schedule-now-line__track">
            <span class="schedule-now-line__dot"></span>
            <span class="schedule-now-line__bar"></span>
        </div>`;
    return line;
}

function buildProgramBlockRow({
    block,
    prog,
    dayVal,
    isBlockLiveNow,
    isFirstLive,
    isFirstUpcoming,
    isPast,
    state
}) {
    const item = document.createElement('div');
    let rowClass = 'program-block-row';
    if (isBlockLiveNow) rowClass += ' active-show';
    else if (isFirstUpcoming) rowClass += ' program-block-row--next';
    else if (isPast) rowClass += ' program-block-row--past';
    item.className = rowClass;

    if (prog) {
        item.style.cursor = 'pointer';
        item.addEventListener('click', () => {
            handleGridProgramClick(prog, block, dayVal, isBlockLiveNow);
        });
        const iconSvg = ICONS[prog.tipo] || ICONS.relax;
        const showCapitulo = isFirstLive
            && currentCapituloNombre
            && (prog.id === currentProgramId || !currentProgramId);
        const capituloHtml = showCapitulo
            ? `<div class="block-capitulo">${currentCapituloNombre}</div>`
            : '';
        const badgeHtml = isFirstLive
            ? '<span class="block-badge block-badge--live">Al aire</span>'
            : (isFirstUpcoming ? '<span class="block-badge block-badge--next">A continuación</span>' : '');
        const liveBadge = isBlockLiveNow
            ? '<span id="grid-live-badge" class="block-live-badge" style="display:none;">Al Aire</span>'
            : '';

        item.innerHTML = `
            <div class="block-time">${block.inicio}</div>
            <div class="block-content">
                <div class="block-title">${prog.titulo}</div>
                ${capituloHtml}
                <div class="block-meta">
                    <span class="program-host-icon" style="display:inline-flex; align-items:center;">${iconSvg}</span>
                    <span class="block-host">${prog.locutor || ''}</span>
                    ${badgeHtml}
                    ${liveBadge}
                </div>
            </div>`;
        if (isBlockLiveNow) {
            state.activeElement = item;
            state.activeShowObj = prog;
        }
    } else {
        item.innerHTML = `
            <div class="block-time">${block.inicio}</div>
            <div class="block-content" style="opacity: 0.35;">
                <div class="block-title" style="font-weight: 400; font-size: 0.82rem; font-style: italic;">Sin Programa</div>
                <div class="block-meta"><span>Sin programación</span></div>
            </div>`;
        if (isBlockLiveNow) state.activeElement = item;
    }
    return item;
}

function renderProgramacion() {
    const programListContainer = document.getElementById('program-list');
    if (!programListContainer) return;

    const now = new Date();
    const todayDayVal = now.getDay();
    const currentMinutes = now.getHours() * 60 + now.getMinutes();
    const isTodayView = selectedDay === todayDayVal;

    programListContainer.innerHTML = '';
    const state = { activeElement: null, activeShowObj: null, insertedNowLine: false };

    const sourceList = firebaseProgramsList.length > 0 ? firebaseProgramsList : PROGRAMAS;
    const blocks = sortBlocksForDisplay(
        buildHalfHourBlocks(),
        selectedDay,
        todayDayVal,
        currentMinutes
    );

    let seenUpcoming = false;
    let seenLive = false;

    blocks.forEach((block) => {
        const prog = getProgramForBlock(selectedDay, block.startMin, block.endMin, sourceList);
        const isBlockLiveNow = isTodayView
            && (currentMinutes >= block.startMin && currentMinutes < block.endMin);
        const isPast = isTodayView && block.endMin <= currentMinutes;
        const isUpcoming = isTodayView && block.startMin > currentMinutes;
        const isFirstUpcoming = isUpcoming && !seenUpcoming;
        const isFirstLive = isBlockLiveNow && !seenLive;
        if (isFirstUpcoming) seenUpcoming = true;
        if (isBlockLiveNow) seenLive = true;

        if (isTodayView && isFirstUpcoming && !state.insertedNowLine) {
            programListContainer.appendChild(createScheduleNowLine(now));
            state.insertedNowLine = true;
        }

        programListContainer.appendChild(buildProgramBlockRow({
            block,
            prog,
            dayVal: selectedDay,
            isBlockLiveNow,
            isFirstLive,
            isFirstUpcoming,
            isPast,
            state
        }));
    });

    if (isTodayView && !state.insertedNowLine) {
        const allPast = blocks.length > 0 && blocks.every((b) => b.endMin <= currentMinutes);
        const allFuture = blocks.length > 0 && blocks.every((b) => b.startMin > currentMinutes);
        if (allPast) {
            programListContainer.appendChild(createScheduleNowLine(now));
        } else if (allFuture) {
            programListContainer.insertBefore(createScheduleNowLine(now), programListContainer.firstChild);
        }
    }

    const activeElement = state.activeElement;
    const activeShowObj = state.activeShowObj;

    if (isTodayView && programListContainer) {
        programListContainer.scrollTop = 0;
    }

    // Actualizar el estado visual del badge si estamos en el bloque actual
    if (typeof window.updateGridLiveBadge === 'function') {
        window.updateGridLiveBadge();
    }

    currentScheduleProgram = activeShowObj;

    // Actualizar el título principal del reproductor
    const mainPlayerTitle = document.getElementById('main-player-title');
    const mainPlayerImage = document.getElementById('main-player-image');
    if (mainPlayerTitle) {
        // No sobrescribir UI del reproductor principal mientras hay grabación en curso
        if (getMode() === 'vod') {
            syncMainPlayerFromVodState();
        } else if (selectedDay === todayDayVal && !hasActiveAudioStreams()) {
            mainPlayerTitle.innerText = activeShowObj ? activeShowObj.titulo : "Radio Cola";
            if (mainPlayerImage) {
                const artWrap = mainPlayerImage.closest('.station-art-wrap');
                if (activeShowObj && activeShowObj.imagen_url && activeShowObj.imagen_url !== DEFAULT_PROGRAM_IMG) {
                    mainPlayerImage.src = activeShowObj.imagen_url;
                    artWrap?.classList.add('has-art');
                } else {
                    artWrap?.classList.remove('has-art');
                }
            }

            if (capituloDescEl) {
                capituloDescEl.textContent = activeShowObj?.descripcion || '';
            }
        }
    }

    // Sincronizar dinámicamente el chat y conectarse al programa si cambió y es hoy
    if (selectedDay === todayDayVal && activeShowObj && activeShowObj.id !== currentProgramId) {
        currentProgramId = activeShowObj.id;
        if (activeChatProgramName) {
            activeChatProgramName.innerText = `En Vivo: ${activeShowObj.titulo}`;
        }
        setupChatListener(activeShowObj.id);

        // Conexión automática de sintonía (no interrumpir grabación en curso)
        if (getMode() !== 'vod' && currentlyConnectedProgramId !== activeShowObj.id) {
            currentlyConnectedProgramId = activeShowObj.id;
            connectToStation(activeShowObj.id);
        }
    } else if (selectedDay === todayDayVal && !activeShowObj) {
        // Bloque de música automática, desconectar a los locutores si estaba conectado
        if (currentlyConnectedProgramId !== null) {
            currentlyConnectedProgramId = null;
            handleDisconnect();
        }
    }
}

window.addEventListener('load', async () => {
    closeMobileNav();
    applyVolumeFromSlider();

    initSharedPlayer({ page: 'index' });

    window.addEventListener('radio-cola-vod-ui', (e) => {
        applyVodHistoricalUi(e.detail);
    });
    window.addEventListener('radio-cola-player-change', () => {
        if (getMode() === 'vod') syncMainPlayerFromVodState();
    });

    const panelAudio = getPanelAudioElement();
    panelAudio?.addEventListener('timeupdate', () => {
        if (getMode() !== 'vod') return;
        const meta = getVodMeta();
        if (!meta) return;
        meta.currentTime = panelAudio.currentTime || 0;
        const marqueeText = document.getElementById('marquee-text');
        if (!marqueeText) return;
        const activeMsg = getMessageAtOffset(meta.mensajesFront, meta.currentTime * 1000);
        if (activeMsg?.texto) {
            marqueeText.innerHTML = `<span style="color:var(--cola-red-deep);font-weight:700;">${activeMsg.texto}</span>`;
        }
    });

    loadGrabacionesCache();

    const saved = getSavedState();
    if (saved?.mode === 'live' && saved.live?.programId) {
        currentlyConnectedProgramId = saved.live.programId;
        if (!saved.playing) {
            pendingAudioStart = false;
        }
    }

    renderDaysSelector();
    renderProgramacion();
    requestAnimationFrame(() => initCanvas());

    setInterval(renderProgramacion, 60000);
    setInterval(() => {
        const line = document.querySelector('.schedule-now-line__time');
        if (line) line.textContent = formatNowClock();
    }, 30000);
    setupProgramsListener();

    if (saved?.mode === 'vod') {
        syncMainPlayerFromVodState();
    } else if (saved?.mode !== 'vod') {
        const autoplayOk = await enableRadioPlayback();
        if (!autoplayOk) {
            schedulePlaybackUnlockRetry();
        }
        checkAndStartAutoDJ();
    }
});

window.addEventListener('resize', () => {
    if (isPlaying && hasActiveAudioStreams()) {
        resizeWaveCanvas();
    } else {
        initCanvas();
    }
});

// ============================================================
// LÓGICA DE AUTO-DJ (RADIO SINCRONIZADA)
// ============================================================
let autoDjUnsubscribe = null;
let isAutoDjActive = false;

async function checkAndStartAutoDJ() {
    if (getMode() === 'vod') return;
    if (currentlyConnectedProgramId && window.currentTransmissionActive) {
        stopAutoDJ();
        return;
    }
    
    // Solo iniciar AutoDJ si no hay transmisión en vivo (independiente de si hay locutores en la sala)
    if (isAutoDjActive) return; 
    
    console.log("Iniciando Auto-DJ...");
    isAutoDjActive = true;
    const panelAudio = getPanelAudioElement();
    
    autoDjUnsubscribe = onSnapshot(doc(db, "radio_estado", "filler"), async (snapshot) => {
        const snData = snapshot.data();
        const songUrl = snData?.song_url || '';
        
        // Validar que la URL sea pre-firmada (tiene parámetros de firma AWS)
        // Una URL directa de R2 sin firma dará 401/403 → error en el audio
        const isSignedUrl = songUrl.includes('X-Amz-Signature') || songUrl.includes('x-amz-signature');
        
        console.log("[AutoDJ] Snapshot recibido. exists:", snapshot.exists(), "signed:", isSignedUrl, "url:", songUrl.substring(0, 60));
        
        if (!snapshot.exists() || !songUrl || !isSignedUrl) {
            if (songUrl && !isSignedUrl) {
                console.warn("[AutoDJ] URL sin firma detectada → solicitando URL firmada nueva");
            } else {
                console.log("[AutoDJ] Sin canción en Firestore → llamando playNextAutoDJSong()");
            }
            // Bypass del cooldown si la URL era inválida
            if (window.currentAutoDjData) window.currentAutoDjData.started_at = 0;
            await playNextAutoDJSong();
            return;
        }
        
        const data = snapshot.data();
        window.currentAutoDjData = data;
        const now = Date.now();
        const startedAt = data.started_at || now;
        const offset = (now - startedAt) / 1000;
        
        let panelAudio = getPanelAudioElement();
        const panelAudioNext = getPanelAudioNextElement();
        
        if (panelAudio.src !== data.song_url && data.song_url) {
            console.log("[AutoDJ] Asignando src al audio:", data.song_url.substring(0, 80));
            panelAudio.src = data.song_url;
            panelAudio.load();

            
            let autoDjErrorCount = 0;
            panelAudio.onerror = (e) => {
                const errCode = panelAudio.error?.code;
                autoDjErrorCount++;
                console.error(`[AutoDJ] Error en audio element (intento ${autoDjErrorCount}):`, errCode, panelAudio.error?.message);
                
                // Código 4 = MEDIA_ERR_SRC_NOT_SUPPORTED (CORS, 401, 403, formato)
                // Código 2 = MEDIA_ERR_NETWORK
                if ((errCode === 4 || errCode === 2 || errCode === 3) && autoDjErrorCount <= 3) {
                    if (autoDjErrorCount >= 3) {
                        console.error("[AutoDJ] Demasiados errores consecutivos. Verifica la configuración CORS del bucket R2 en Cloudflare Dashboard.");
                        return; // Detener el bucle
                    }
                    console.warn(`[AutoDJ] Error ${errCode} → esperando 3s antes de reintentar...`);
                    if (window.currentAutoDjData) window.currentAutoDjData.started_at = 0;
                    setTimeout(() => {
                        const fillerRef = doc(db, "radio_estado", "filler");
                        updateDoc(fillerRef, { song_url: '' }).then(() => {
                            playNextAutoDJSong();
                        }).catch(() => playNextAutoDJSong());
                    }, 3000);
                }
            };
            
            panelAudio.onloadedmetadata = () => {
                const liveOffset = (Date.now() - startedAt) / 1000;
                
                if (liveOffset >= panelAudio.duration) {
                    console.log(`Auto-DJ: Canción expirada. Avanzando...`);
                    if (isAutoDjActive) playNextAutoDJSong(data.upcoming_song || null);
                    return;
                }
                
                panelAudio.currentTime = liveOffset;
                
                if (isAutoDjActive) {
                    panelAudio.play().then(() => {
                        isPlaying = true;
                        const playerBtn = document.getElementById('player-btn');
                        playerBtn?.classList.add('playing');

                        // Quitar mute después de que la reproducción inicie exitosamente.
                        // Chrome permite autoplay con muted; des-muteamos para que suene.
                        panelAudio.muted = false;
                        applyVolumeFromSlider();
                    }).catch(e => {
                        console.warn("AutoDJ autoplay prevented", e);
                        isPlaying = false;
                    });
                }
            };
            
            // Actualizar UI
            const mainPlayerTitle = document.getElementById('main-player-title');
            const statusText = document.getElementById('status-text');
            const statusBadge = document.getElementById('status-badge');
            const stationSub = document.getElementById('station-sub');
            const mainPlayerImage = document.getElementById('main-player-image');

            if (mainPlayerTitle) mainPlayerTitle.innerText = data.titulo || 'Auto DJ';
            if (statusText) statusText.innerText = 'Radio Automática';
            if (statusBadge) {
                statusBadge.classList.add('live');
                statusBadge.style.background = 'var(--neon-green)';
                statusBadge.style.color = '#000';
            }
            if (stationSub) {
                stationSub.innerText = data.artista || 'Música Continua';
                stationSub.classList.remove('is-hidden');
            }
            if (mainPlayerImage) {
                const artWrap = mainPlayerImage.closest('.station-art-wrap');
                if (data.portada_url) {
                    mainPlayerImage.src = data.portada_url;
                    artWrap?.classList.add('has-art');
                } else {
                    mainPlayerImage.src = 'https://images.unsplash.com/photo-1598488035139-bdbb2231ce04?w=500';
                    artWrap?.classList.remove('has-art');
                }
            }
        }
        
        // Precargar la siguiente canción
        if (data.upcoming_song && data.upcoming_song.song_url && panelAudioNext) {
            if (panelAudioNext.src !== data.upcoming_song.song_url) {
                panelAudioNext.src = data.upcoming_song.song_url;
                panelAudioNext.load();
            }
        }
        
        // Manejar cuando termina la canción
        panelAudio.onended = () => {
            if (!isAutoDjActive) return;
            
            if (data.upcoming_song && data.upcoming_song.song_url) {
                // Gapless play: Swap src for instant cached playback
                panelAudio = swapAutoDjPlayers();
                panelAudio.play().then(() => {
                    isPlaying = true;
                }).catch(e => console.warn('Gapless play fallback', e));
            }
            
            playNextAutoDJSong(data.upcoming_song || null);
        };
    });
}

function stopAutoDJ() {
    isAutoDjActive = false;
    if (autoDjUnsubscribe) {
        autoDjUnsubscribe();
        autoDjUnsubscribe = null;
    }
    const panelAudio = getPanelAudioElement();
    if (panelAudio) {
        panelAudio.pause();
        panelAudio.onended = null;
    }
}

async function playNextAutoDJSong(preloadedUpcoming = null) {
    try {
        console.log("[AutoDJ] playNextAutoDJSong() llamada");
        const fillerRef = doc(db, "radio_estado", "filler");
        const fillerSnap = await getDoc(fillerRef);
        const currentData = fillerSnap.data() || {};
        
        // Cooldown de 5 segundos, PERO solo si la canción actual es válida
        if (fillerSnap.exists() && currentData.song_url && Date.now() - (currentData.started_at || 0) < 5000) {
            console.log("[AutoDJ] Cooldown activo, esperando...");
            return;
        }
        
        console.log("[AutoDJ] Consultando coleccion_musical...");
        const snapshot = await getDocs(query(collection(db, "coleccion_musical")));
        console.log("[AutoDJ] Documentos en coleccion_musical:", snapshot.docs.length);
        
        const validDocs = snapshot.docs.filter(d => {
            const data = d.data();
            return data.audio_url || data.storage_path;
        });

        console.log("[AutoDJ] Canciones válidas (con audio_url o storage_path):", validDocs.length);
        if (validDocs.length === 0) {
            console.warn("[AutoDJ] Biblioteca musical vacía o sin canciones válidas.");
            return;
        }
        
        // Determine current song raw data (from preloaded upcoming, firestore queue, or random)
        let currentRaw = null;
        if (preloadedUpcoming && preloadedUpcoming.storage_path) {
            currentRaw = preloadedUpcoming;
        } else if (!preloadedUpcoming && currentData.upcoming_song && currentData.upcoming_song.storage_path) {
            currentRaw = currentData.upcoming_song;
        }
        
        // If no valid preloaded upcoming, pick a random one
        if (!currentRaw || !currentRaw.storage_path) {
            const rd = validDocs[Math.floor(Math.random() * validDocs.length)].data();
            currentRaw = rd;
        }

        // Next upcoming: pick random song from library
        const nextDocData = validDocs[Math.floor(Math.random() * validDocs.length)].data();

        // If the song has storage_path, use the Cloud Function to sign both URLs
        if (currentRaw.storage_path) {
            console.log("[AutoDJ] Llamando advanceAutoDJ para:", currentRaw.storage_path);
            const advanceAutoDJFn = httpsCallable(functions, 'advanceAutoDJ');
            try {
                await advanceAutoDJFn({
                    currentPath: currentRaw.storage_path,
                    currentMeta: {
                        titulo: currentRaw.titulo || '',
                        artista: currentRaw.artista || '',
                        portada_url: currentRaw.portada_url || null
                    },
                    upcomingPath: nextDocData.storage_path || '',
                    upcomingMeta: {
                        titulo: nextDocData.titulo || '',
                        artista: nextDocData.artista || '',
                        portada_url: nextDocData.portada_url || null
                    }
                });
                console.log("[AutoDJ] advanceAutoDJ OK → Firmado:", currentRaw.titulo, "| Próxima:", nextDocData.titulo);
            } catch (fnErr) {
                console.error("[AutoDJ] Error en advanceAutoDJ Cloud Function:", fnErr.code, fnErr.message);
            }
        } else {
            // Fallback: song with direct audio_url (no R2 storage)
            const currentUrl = currentRaw.audio_url || '';
            const nextUrl = nextDocData.audio_url || '';
            if (!currentUrl) return;

            await setDoc(fillerRef, {
                song_url: currentUrl,
                titulo: currentRaw.titulo || '',
                artista: currentRaw.artista || '',
                portada_url: currentRaw.portada_url || null,
                storage_path: '',
                started_at: Date.now(),
                upcoming_song: {
                    song_url: nextUrl,
                    storage_path: '',
                    titulo: nextDocData.titulo || '',
                    artista: nextDocData.artista || '',
                    portada_url: nextDocData.portada_url || null
                }
            });
            console.log("Auto-DJ (URL directa):", currentRaw.titulo);
        }
    } catch(e) {
        console.error("Error Auto-DJ picking next song", e);
    }
}
