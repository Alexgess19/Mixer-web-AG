import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import {
    getAuth,
    verifyPasswordResetCode,
    confirmPasswordReset
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { parsePasswordResetParams, mapPasswordResetError } from './passwordResetUtils.js';
import { getRecaptchaToken, verifyRecaptchaOnServer } from './recaptcha.js';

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

const subtitleEl = document.getElementById('recovery-subtitle');
const loadingEl = document.getElementById('recovery-loading');
const errorEl = document.getElementById('recovery-error');
const errorTextEl = document.getElementById('recovery-error-text');
const formEl = document.getElementById('recovery-form');
const emailHintEl = document.getElementById('recovery-email-hint');
const passwordInput = document.getElementById('recovery-password');
const confirmInput = document.getElementById('recovery-password-confirm');
const formErrorEl = document.getElementById('recovery-form-error');
const submitBtn = document.getElementById('recovery-submit-btn');
const successEl = document.getElementById('recovery-success');
const ruleLength = document.getElementById('rule-length');
const ruleMatch = document.getElementById('rule-match');

let resetOobCode = null;

function showState(state) {
    loadingEl.hidden = state !== 'loading';
    errorEl.hidden = state !== 'error';
    formEl.hidden = state !== 'form';
    successEl.hidden = state !== 'success';
}

function showFormError(message) {
    if (!message) {
        formErrorEl.hidden = true;
        formErrorEl.textContent = '';
        return;
    }
    formErrorEl.textContent = message;
    formErrorEl.hidden = false;
}

function validatePasswords() {
    const pwd = passwordInput.value;
    const confirm = confirmInput.value;
    const lengthOk = pwd.length >= 6;
    const matchOk = pwd.length > 0 && pwd === confirm;

    ruleLength.classList.toggle('valid', lengthOk);
    ruleMatch.classList.toggle('valid', matchOk);

    const ready = lengthOk && matchOk;
    submitBtn.disabled = !ready;
    return ready;
}

function maskEmail(email) {
    const [user, domain] = email.split('@');
    if (!domain) return email;
    const visible = user.slice(0, 2);
    return `${visible}***@${domain}`;
}

async function initRecoveryPage() {
    const { mode, oobCode } = parsePasswordResetParams(window.location);

    if (mode !== 'resetPassword' || !oobCode) {
        showState('error');
        subtitleEl.textContent = 'Enlace no válido';
        errorTextEl.textContent =
            'Este enlace de recuperación no es válido o ya expiró. Abre el enlace completo desde el correo, o solicita uno nuevo en «Acceso Emisor» en la página principal.';
        return;
    }

    resetOobCode = oobCode;
    showState('loading');
    subtitleEl.textContent = 'Verificando enlace…';

    try {
        const email = await verifyPasswordResetCode(auth, oobCode);
        showState('form');
        subtitleEl.textContent = 'Elige una contraseña segura para tu cuenta de locutor.';
        emailHintEl.textContent = `Cuenta: ${maskEmail(email)}`;
        validatePasswords();
    } catch (err) {
        console.error('Enlace de recuperación inválido:', err);
        showState('error');
        subtitleEl.textContent = 'No se pudo verificar el enlace';
        errorTextEl.textContent = mapPasswordResetError(err);
    }
}

passwordInput.addEventListener('input', () => {
    showFormError('');
    validatePasswords();
});

confirmInput.addEventListener('input', () => {
    showFormError('');
    validatePasswords();
});

formEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    showFormError('');

    if (!resetOobCode || !validatePasswords()) {
        showFormError('Revisa que la contraseña cumpla los requisitos.');
        return;
    }

    const newPassword = passwordInput.value;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Verificando…';

    try {
        const rcToken = await getRecaptchaToken('RECOVERY');
        const rcCheck = await verifyRecaptchaOnServer(rcToken, 'RECOVERY');
        if (!rcCheck.ok) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Guardar contraseña';
            showFormError(rcCheck.message || 'Verificación de seguridad fallida. Inténtalo de nuevo.');
            return;
        }
        submitBtn.textContent = 'Guardando…';
        await confirmPasswordReset(auth, resetOobCode, newPassword);
        showState('success');
        subtitleEl.textContent = 'Contraseña actualizada';
        setTimeout(() => {
            window.location.href = 'index.html';
        }, 1800);
    } catch (err) {
        console.error('Error al restablecer contraseña:', err);
        submitBtn.disabled = false;
        submitBtn.textContent = 'Guardar contraseña';
        showFormError(mapPasswordResetError(err));
    }
});

initRecoveryPage();
