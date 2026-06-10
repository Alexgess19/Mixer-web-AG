const os = require('os');
const path = require('path');
const fs = require('fs');
const express = require('express');
const admin = require('firebase-admin');
const roomGuests = require('./server/roomGuests');
const { applyLocalDevCors, applyStorageAudioCors, localDevCorsMiddleware } = require('./lib/localDevCors');

// ============================================================
// AUDIO AG SUITE — SERVIDOR BACKEND DE TRANSMISIÓN
// ============================================================
// Este es el servidor backend escrito en Node.js con Express que
// administra la suite de streaming y valida tokens de Firebase Admin.

const app = express();
app.use(express.json());
app.use(localDevCorsMiddleware);

const publicPath = path.join(__dirname, 'public');
app.use(express.static(publicPath));

// API key web del proyecto (misma que el cliente) — envío de recuperación por correo
const FIREBASE_WEB_API_KEY = process.env.FIREBASE_WEB_API_KEY || 'AIzaSyAW1h7AEYIKegBM6qODoFNRSwSv8m8Tp7I';

const { verifyRecaptchaToken, friendlyMessage } = require('./functions/recaptchaVerify');

function normalizePhone(input) {
    if (!input) return null;
    let digits = String(input).replace(/\D/g, '');
    if (!digits) return null;
    // Prefijo 00 internacional
    if (digits.startsWith('00')) digits = digits.slice(2);
    // Ya con código Chile: 56 + 9 dígitos = 11 total
    if (digits.startsWith('56') && digits.length >= 11) return `+${digits}`;
    // 9 dígitos comenzando en 9 → Chile móvil
    if (digits.length === 9 && digits.startsWith('9')) return `+56${digits}`;
    // 8 dígitos (olvidó el 9 inicial) → asumir Chile móvil
    if (digits.length === 8) return `+569${digits}`;
    // Entre 10 y 15 dígitos con otro prefijo de país
    if (digits.length >= 10 && digits.length <= 15) return `+${digits}`;
    return null;
}

function phoneDocId(e164) {
    return e164.replace(/\D/g, '');
}

async function findLocutorEmailByPhone(telefono) {
    const normalized = normalizePhone(telefono);
    if (!normalized) return null;

    // 1. Buscar en directorio de locutores (más rápido, clave por dígitos)
    const snap = await admin.firestore().doc(`locutor_directory/${phoneDocId(normalized)}`).get();
    if (snap.exists) {
        const email = (snap.data().email || '').trim().toLowerCase();
        if (email) return email;
    }

    // 2. Buscar en colección users por campo 'telefono' (formato E.164)
    const byTelefono = await admin.firestore().collection('users')
        .where('telefono', '==', normalized)
        .limit(1).get();
    if (!byTelefono.empty) {
        const email = (byTelefono.docs[0].data().email || '').trim().toLowerCase();
        if (email) return email;
    }

    // 3. Buscar por campo 'phone' (variante alternativa)
    const byPhone = await admin.firestore().collection('users')
        .where('phone', '==', normalized)
        .limit(1).get();
    if (!byPhone.empty) {
        const email = (byPhone.docs[0].data().email || '').trim().toLowerCase();
        if (email) return email;
    }

    // 4. Buscar por los dígitos sin prefijo (por si se guardó sin +)
    const rawDigits = phoneDocId(normalized); // ej. "56912345678"
    const byRaw = await admin.firestore().collection('users')
        .where('telefono', '==', rawDigits)
        .limit(1).get();
    if (!byRaw.empty) {
        const email = (byRaw.docs[0].data().email || '').trim().toLowerCase();
        if (email) return email;
    }

    // 5. Buscar en programas (locutores_autorizados) como último recurso
    const progSnap = await admin.firestore().collection('programas').get();
    for (const prog of progSnap.docs) {
        const locutores = prog.data().locutores_autorizados || [];
        for (const loc of locutores) {
            const locPhone = normalizePhone(loc.telefono || loc.phone || '');
            if (locPhone && locPhone === normalized) {
                const email = (loc.email || loc.correo || '').trim().toLowerCase();
                if (email) return email;
            }
        }
    }

    return null;
}

async function upsertLocutorDirectory({ email, name, telefono, uid }) {
    const normalized = normalizePhone(telefono);
    if (!normalized || !email) return;
    await admin.firestore().doc(`locutor_directory/${phoneDocId(normalized)}`).set({
        email,
        name,
        telefono: normalized,
        uid: uid || null,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
}

function getPasswordResetContinueUrl(req) {
    const bodyOrigin = (req.body?.origin || req.body?.continueOrigin || '').trim().replace(/\/$/, '');
    if (bodyOrigin && /^https?:\/\//i.test(bodyOrigin)) {
        return `${bodyOrigin}/recuperar-contrasena`;
    }
    const originHeader = (req.get('origin') || '').trim().replace(/\/$/, '');
    if (originHeader && /^https?:\/\//i.test(originHeader)) {
        return `${originHeader}/recuperar-contrasena`;
    }
    const host = req.get('x-forwarded-host') || req.get('host') || 'radio-cola.web.app';
    const proto = req.get('x-forwarded-proto') || (host.includes('localhost') ? 'http' : 'https');
    return `${proto}://${host}/recuperar-contrasena`;
}

async function sendPasswordResetEmailServer(email, req) {
    const continueUrl = req ? getPasswordResetContinueUrl(req) : undefined;

    async function callResetApi(withContinueUrl) {
        const payload = { requestType: 'PASSWORD_RESET', email };
        if (withContinueUrl) payload.continueUrl = withContinueUrl;
        const res = await fetch(
            `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${FIREBASE_WEB_API_KEY}`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(data.error?.message || 'No se pudo enviar el correo de recuperación.');
            err.code = data.error?.message;
            throw err;
        }
        return data;
    }

    try {
        return await callResetApi(continueUrl);
    } catch (err) {
        const msg = String(err.message || '');
        if (msg.includes('INVALID_CONTINUE_URI') || msg.includes('UNAUTHORIZED_DOMAIN')) {
            console.warn(`[Recovery] continueUrl rechazada (${continueUrl}). Reintentando sin continueUrl...`);
            return await callResetApi(null);
        }
        throw err;
    }
}

// Bucket de Storage (mismo que el cliente web)
const FIREBASE_STORAGE_BUCKET =
    process.env.FIREBASE_STORAGE_BUCKET || 'radio-cola.firebasestorage.app';

// 1. Inicialización del SDK de Firebase Admin
const KEY_FILENAME = 'serviceAccountKey.json';
const KEY_PATH = path.join(__dirname, KEY_FILENAME);

try {
    if (fs.existsSync(KEY_PATH)) {
        // Cargar credenciales reales de la cuenta de servicio de Firebase
        const serviceAccount = require(KEY_PATH);
        admin.initializeApp({
            credential: admin.credential.cert(serviceAccount),
            storageBucket: FIREBASE_STORAGE_BUCKET
        });
        console.log("🔥 [Firebase Admin] Inicializado correctamente con la cuenta de servicio.");
    } else {
        console.error("❌ [Firebase Admin] ERROR CRÍTICO: No se encontró 'serviceAccountKey.json' en el directorio.");
        console.error("   -> Firebase es obligatorio para este servidor.");
        console.error("   -> Descarga el archivo JSON desde la Consola Firebase:");
        console.error("      (Configuración del Proyecto > Cuentas de Servicio > Generar clave privada)");
        process.exit(1);
    }
} catch (e) {
    console.error(`❌ Error al inicializar Firebase Admin: ${e.message}`);
    process.exit(1);
}

// ============================================================
// RUTAS DE CONTROL DE LAS VISTAS FRONTEND
// ============================================================

app.get('/', (req, res) => {
    // Sirve la página del receptor (oyente) de forma predeterminada.
    res.sendFile(path.join(publicPath, 'index.html'));
});

app.get(['/emisor', '/transmisor'], (req, res) => {
    // Sirve el panel de control del transmisor (locutor).
    res.sendFile(path.join(publicPath, 'transmisor.html'));
});

app.get(['/editor', '/editor-multipista'], (req, res) => {
    res.sendFile(path.join(publicPath, 'editor.html'));
});

app.get(['/recuperar-contrasena', '/recuperar-password', '/reset-password'], (req, res) => {
    res.sendFile(path.join(publicPath, 'recuperar-contrasena.html'));
});

app.get(['/politica-privacidad', '/privacidad'], (req, res) => {
    res.sendFile(path.join(publicPath, 'politica-privacidad.html'));
});

app.get(['/condiciones-servicio', '/terminos', '/condiciones'], (req, res) => {
    res.sendFile(path.join(publicPath, 'condiciones-servicio.html'));
});

app.get(['/studio', '/estudio-edicion'], (req, res) => {
    res.sendFile(path.join(publicPath, 'studio.html'));
});

app.get(['/invitado', '/acceso-invitado'], (req, res) => {
    res.sendFile(path.join(publicPath, 'invitado.html'));
});

// ============================================================
// ENDPOINTS DE API REST (VERIFICACIÓN Y SEGURIDAD)
// ============================================================

/** Endpoint genérico para que el frontend verifique un token reCAPTCHA antes de operar. */
app.post('/api/verify-recaptcha', async (req, res) => {
    const { token, action } = req.body;
    if (!token) return res.status(400).json({ status: 'error', message: 'Token reCAPTCHA requerido.' });
    const result = await verifyRecaptchaToken(token, action || '');
    if (!result.ok) {
        return res.status(403).json({
            status: 'error',
            reason: result.reason,
            message: friendlyMessage(result)
        });
    }
    return res.status(200).json({ status: 'success', score: result.score });
});

app.post('/api/verify-token', async (req, res) => {
    /*
    Endpoint para verificar en el servidor los tokens de identidad (ID Tokens)
    generados por el cliente a través de Firebase Auth.
    */
    const idToken = req.body.token;

    if (!idToken) {
        return res.status(400).json({
            status: "error",
            message: "Token faltante en el cuerpo de la solicitud."
        });
    }

    // 2. Validación en Producción utilizando Firebase Admin SDK
    try {
        // Verificar la firma del token y que no haya expirado
        const decodedToken = await admin.auth().verifyIdToken(idToken);
        const uid = decodedToken.uid;
        const email = decodedToken.email;
        
        console.log(`🔐 [Autenticación Exitosa] Token verificado correctamente para el usuario: ${email} (UID: ${uid})`);
        
        return res.status(200).json({
            status: "success",
            mode: "production",
            uid: uid,
            email: email,
            name: decodedToken.name || 'Locutor Oficial'
        });
    } catch (error) {
        if (error.code === 'auth/id-token-expired') {
            return res.status(401).json({
                status: "error",
                message: "El token de sesión ha expirado. Inicia sesión nuevamente."
            });
        }
        if (error.code === 'auth/argument-error' || error.code === 'auth/invalid-id-token') {
            return res.status(401).json({
                status: "error",
                message: "El token de sesión proporcionado no es válido."
            });
        }
        return res.status(500).json({
            status: "error",
            message: `Error interno en la verificación del token: ${error.message}`
        });
    }
});

app.get('/api/status', (req, res) => {
    // Devuelve el estado de conectividad e inicialización del servidor.
    return res.status(200).json({
        status: "online",
        firebase_admin_active: true
    });
});

/** Normaliza path de Storage (decodifica %2F, quita prefijo gs://). */
function normalizeStorageAudioPath(raw) {
    let p = String(raw || '').trim();
    if (!p) return '';
    if (p.startsWith('gs://')) {
        const m = p.match(/\.googleapis\.com\/[^/]+\/(.+)$/i) || p.match(/gs:\/\/[^/]+\/(.+)$/);
        if (m) p = m[1];
    }
    try {
        for (let i = 0; i < 3 && /%[0-9a-f]{2}/i.test(p); i++) {
            p = decodeURIComponent(p);
        }
    } catch (_) { /* mantener p */ }
    return p.replace(/^\/+/, '');
}

/** Rutas de audio permitidas en el proxy local (capítulos y proyectos temporales). */
function isAllowedStorageAudioPath(storagePath) {
    if (!storagePath || storagePath.includes('..')) return false;
    if (storagePath.startsWith('programas/')) return true;
    return /^locutores\/[^/]+\/temporal\/[^/]+\/.+/.test(storagePath);
}

/**
 * Proxy de audio de Storage para desarrollo local (evita CORS del bucket en localhost).
 * Misma ruta que functions/index.js — requiere npm start (puerto 5001 por defecto).
 */
app.get('/api/storage-audio', async (req, res) => {
    applyStorageAudioCors(req, res);
    const storagePath = normalizeStorageAudioPath(req.query.path);
    if (!isAllowedStorageAudioPath(storagePath)) {
        return res.status(400).json({ status: 'error', message: 'Ruta inválida o no permitida.' });
    }
    try {
        const bucket = admin.storage().bucket(FIREBASE_STORAGE_BUCKET);
        const file = bucket.file(storagePath);
        const [meta] = await file.getMetadata();
        const [buf] = await file.download();
        res.set('Content-Type', meta.contentType || 'application/octet-stream');
        res.set('Cache-Control', 'private, max-age=120');
        res.send(buf);
    } catch (error) {
        const code = error?.code === 404 ? 404 : 500;
        return res.status(code).json({ status: 'error', message: error.message });
    }
});

// ============================================================
// ENDPOINT: CREAR USUARIO INVITADO TELEMÁTICO
// Usa Firebase Admin SDK para crear la cuenta sin cerrar la sesión del host
// ============================================================
async function verifyCallerIsAdmin(idToken) {
    const decoded = await admin.auth().verifyIdToken(idToken);
    const email = (decoded.email || '').toLowerCase();
    if (email === 'alexgess19@gmail.com') {
        return decoded;
    }
    const adminKey = email.replace(/[@.]/g, '_');
    const adminSnap = await admin.firestore().doc(`admins/${adminKey}`).get();
    if (adminSnap.exists) {
        return decoded;
    }
    const err = new Error('Acceso denegado: solo administradores pueden realizar esta acción.');
    err.statusCode = 403;
    throw err;
}

// Crear o actualizar cuentas Firebase Auth de locutores autorizados
app.post('/api/provision-locutors', async (req, res) => {
    const authHeader = req.headers['authorization'];
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ status: 'error', message: 'Token de autorización requerido.' });
    }

    const callerToken = authHeader.replace('Bearer ', '');
    const locutores = Array.isArray(req.body?.locutores) ? req.body.locutores : [];

    if (locutores.length === 0) {
        return res.status(400).json({ status: 'error', message: 'Se requiere al menos un locutor.' });
    }

    try {
        await verifyCallerIsAdmin(callerToken);
    } catch (error) {
        const code = error.statusCode || 401;
        return res.status(code).json({ status: 'error', message: error.message });
    }

    const results = [];

    for (const raw of locutores) {
        const email = (raw.email || '').trim().toLowerCase();
        const name = (raw.name || '').trim();
        const password = raw.password || '';
        const telefonoRaw = raw.telefono || raw.phone || '';
        const telefono = normalizePhone(telefonoRaw);

        if (!email || !name) {
            results.push({ email: email || '(vacío)', status: 'error', message: 'Nombre y correo son obligatorios.' });
            continue;
        }
        if (!telefono) {
            results.push({
                email,
                status: 'error',
                message: 'Teléfono inválido. Usa formato móvil chileno (ej. +56912345678 o 912345678).'
            });
            continue;
        }

        try {
            let existingUser = null;
            try {
                existingUser = await admin.auth().getUserByEmail(email);
            } catch (lookupErr) {
                if (lookupErr.code !== 'auth/user-not-found') {
                    throw lookupErr;
                }
            }

            if (existingUser) {
                const updates = { displayName: name, emailVerified: existingUser.emailVerified, phoneNumber: telefono };
                if (password.length >= 6) {
                    updates.password = password;
                }
                await admin.auth().updateUser(existingUser.uid, updates);
                await upsertLocutorDirectory({ email, name, telefono, uid: existingUser.uid });
                await admin.firestore().doc(`users/${existingUser.uid}`).set({
                    email,
                    name,
                    telefono,
                    role: 'locutor',
                    updatedAt: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });
                results.push({
                    email,
                    status: password.length >= 6 ? 'updated' : 'exists',
                    message: password.length >= 6
                        ? 'Cuenta actualizada con la nueva contraseña y teléfono.'
                        : 'Cuenta actualizada (teléfono de recuperación registrado).'
                });
                continue;
            }

            if (password.length < 6) {
                results.push({
                    email,
                    status: 'pending',
                    message: 'Cuenta no creada: indica una contraseña inicial de al menos 6 caracteres en el panel admin.'
                });
                continue;
            }

            const created = await admin.auth().createUser({
                email,
                password,
                displayName: name,
                phoneNumber: telefono,
                emailVerified: false
            });

            await upsertLocutorDirectory({ email, name, telefono, uid: created.uid });
            await admin.firestore().doc(`users/${created.uid}`).set({
                email,
                name,
                telefono,
                role: 'locutor',
                createdAt: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true });

            results.push({
                email,
                status: 'created',
                uid: created.uid,
                message: 'Cuenta de locutor creada correctamente.'
            });
        } catch (error) {
            console.error(`Error provisionando ${email}:`, error.message);
            results.push({ email, status: 'error', message: error.message });
        }
    }

    return res.status(200).json({ status: 'success', results });
});

// Recuperación de contraseña de locutor (correo o teléfono registrado en admin)
app.post('/api/request-locutor-password-reset', async (req, res) => {
    // reCAPTCHA en modo monitor para recuperación: registra el score pero no bloquea,
    // ya que el enlace de correo es en sí mismo la verificación de identidad.
    const rc = await verifyRecaptchaToken(req.body?.recaptchaToken || '', 'RECOVERY');
    if (!rc.ok) {
        console.warn(`[reCAPTCHA] Recuperación con score bajo (${rc.score}) — reason: ${rc.reason}. Se permite continuar.`);
    }

    const emailInput = (req.body?.email || '').trim().toLowerCase();
    const telefonoInput = req.body?.telefono || req.body?.phone || '';

    let targetEmail = emailInput || null;
    let foundByPhone = false;
    if (!targetEmail && telefonoInput) {
        const normalized = normalizePhone(telefonoInput);
        console.log(`[Recovery] Buscando por teléfono: "${telefonoInput}" → normalizado: "${normalized}"`);
        targetEmail = await findLocutorEmailByPhone(telefonoInput);
        if (targetEmail) {
            foundByPhone = true;
            console.log(`[Recovery] Teléfono → email encontrado: ${targetEmail}`);
        } else {
            console.warn(`[Recovery] No se encontró locutor con teléfono: ${normalized}`);
        }
    }

    const genericOk = {
        status: 'success',
        message: 'Si el correo o teléfono está registrado como locutor, recibirás un enlace de recuperación en tu correo en unos minutos.'
    };

    if (!targetEmail) {
        // Si el usuario ingresó un teléfono pero no se encontró, dar pista más útil
        if (telefonoInput && !emailInput) {
            return res.status(200).json({
                status: 'success',
                message: 'Si tu teléfono está registrado en la ficha de tu programa, recibirás el correo. Si no llega, pide al administrador que revise tu número o usa recuperación por correo.'
            });
        }
        return res.status(200).json(genericOk);
    }

    try {
        await sendPasswordResetEmailServer(targetEmail, req);
        return res.status(200).json(genericOk);
    } catch (error) {
        console.error('Error enviando recuperación:', error.message, error.code);
        const errMsg = String(error.message || '');
        // EMAIL_NOT_FOUND: respuesta genérica para no revelar si existe la cuenta
        if (errMsg.includes('EMAIL_NOT_FOUND') || errMsg.includes('USER_NOT_FOUND')) {
            return res.status(200).json(genericOk);
        }
        // TOO_MANY_ATTEMPTS_TRY_LATER: Firebase limitó las peticiones
        if (errMsg.includes('TOO_MANY_ATTEMPTS')) {
            return res.status(429).json({
                status: 'error',
                message: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'
            });
        }
        // Cualquier otro error: devolver 500 para que el cliente intente con SDK
        return res.status(500).json({
            status: 'error',
            message: 'No se pudo enviar el correo. Inténtalo de nuevo.'
        });
    }
});

/** Actualizar datos de un locutor (nombre, correo, teléfono, contraseña) */
app.post('/api/update-locutor', async (req, res) => {
    const authHeader = req.headers['authorization'];
    if (!authHeader?.startsWith('Bearer ')) {
        return res.status(401).json({ status: 'error', message: 'Token requerido.' });
    }
    const { uid, name, email, telefono, password } = req.body;
    if (!uid) {
        return res.status(400).json({ status: 'error', message: 'uid es obligatorio.' });
    }
    try {
        await verifyCallerIsAdmin(authHeader.replace('Bearer ', ''));
    } catch (e) {
        return res.status(e.statusCode || 403).json({ status: 'error', message: e.message });
    }

    const authUpdates = {};
    if (name)     authUpdates.displayName = name.trim();
    if (email)    authUpdates.email       = email.trim().toLowerCase();
    if (password && password.length >= 6) authUpdates.password = password;

    const normalizedPhone = telefono ? normalizePhone(telefono) : null;
    if (normalizedPhone) authUpdates.phoneNumber = normalizedPhone;

    try {
        if (Object.keys(authUpdates).length) {
            await admin.auth().updateUser(uid, authUpdates);
        }

        const fsUpdates = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
        if (name)            fsUpdates.name     = name.trim();
        if (email)           fsUpdates.email    = email.trim().toLowerCase();
        if (normalizedPhone) fsUpdates.telefono = normalizedPhone;

        if (Object.keys(fsUpdates).length > 1) {
            await admin.firestore().doc(`users/${uid}`).set(fsUpdates, { merge: true });
        }

        // Actualizar directorio de teléfonos si se cambió el teléfono
        if (normalizedPhone) {
            await upsertLocutorDirectory({
                email: email || (await admin.auth().getUser(uid)).email,
                name: name || authUpdates.displayName,
                telefono: normalizedPhone,
                uid
            });
        }

        return res.status(200).json({ status: 'success', message: 'Usuario actualizado.' });
    } catch (error) {
        console.error('update-locutor:', error.message);
        const msg = error.code === 'auth/email-already-exists'
            ? 'Ese correo ya está registrado por otro usuario.'
            : error.code === 'auth/invalid-email'
            ? 'Correo electrónico inválido.'
            : error.message;
        return res.status(500).json({ status: 'error', message: msg });
    }
});

/** Invitado de sala (sin Firebase Auth): credenciales solo para entrar al programa */
app.post('/api/create-room-guest', async (req, res) => {
    const authHeader = req.headers['authorization'];
    if (!authHeader?.startsWith('Bearer ')) {
        return res.status(401).json({ status: 'error', message: 'Token de autorización requerido.' });
    }
    const { email, password, nombre, programId } = req.body;
    if (!email || !password || !nombre || !programId) {
        return res.status(400).json({ status: 'error', message: 'email, password, nombre y programId son obligatorios.' });
    }
    if (password.length < 6) {
        return res.status(400).json({ status: 'error', message: 'La contraseña debe tener al menos 6 caracteres.' });
    }
    try {
        const caller = await admin.auth().verifyIdToken(authHeader.replace('Bearer ', ''));
        const ok = await roomGuests.isLocutorAuthorizedForProgram(admin, programId, caller.uid, caller.email);
        if (!ok) {
            return res.status(403).json({ status: 'error', message: 'No estás autorizado en este programa.' });
        }
        const created = await roomGuests.createRoomGuest(admin, {
            programId,
            email,
            password,
            nombre,
            invitedByUid: caller.uid,
            invitedByEmail: caller.email
        });
        return res.status(200).json({
            status: 'success',
            guestId: created.guestId,
            email: created.email,
            message: 'Acceso de invitado creado. Comparte correo y contraseña; no usa cuenta Firebase.'
        });
    } catch (error) {
        console.error('create-room-guest:', error.message);
        return res.status(500).json({ status: 'error', message: error.message });
    }
});

app.post('/api/room-guest-login', async (req, res) => {
    const { email, password, programId, recaptchaToken } = req.body;
    if (!email || !password || !programId) {
        return res.status(400).json({ status: 'error', message: 'email, password y programId son obligatorios.' });
    }
    const rc = await verifyRecaptchaToken(recaptchaToken || '', 'GUEST_LOGIN');
    if (!rc.ok) {
        return res.status(403).json({ status: 'error', message: 'Verificación de seguridad fallida. Recarga e inténtalo de nuevo.' });
    }
    try {
        const session = await roomGuests.loginRoomGuest(admin, { email, password, programId });
        if (!session) {
            return res.status(401).json({ status: 'error', message: 'Credenciales inválidas o acceso revocado.' });
        }
        return res.status(200).json({ status: 'success', ...session });
    } catch (error) {
        return res.status(500).json({ status: 'error', message: error.message });
    }
});

app.post('/api/room-guest-presence', async (req, res) => {
    const { sessionToken, peer_id, mic_activo } = req.body;
    try {
        const guest = await roomGuests.updateRoomGuestPresence(admin, sessionToken, { peer_id, mic_activo });
        if (!guest) return res.status(401).json({ status: 'error', message: 'Sesión de invitado inválida.' });
        return res.status(200).json({ status: 'success' });
    } catch (error) {
        return res.status(500).json({ status: 'error', message: error.message });
    }
});

app.post('/api/revoke-room-guest', async (req, res) => {
    const authHeader = req.headers['authorization'];
    if (!authHeader?.startsWith('Bearer ')) {
        return res.status(401).json({ status: 'error', message: 'Token requerido.' });
    }
    const { guestId, programId } = req.body;
    if (!guestId || !programId) {
        return res.status(400).json({ status: 'error', message: 'guestId y programId son obligatorios.' });
    }
    try {
        await admin.auth().verifyIdToken(authHeader.replace('Bearer ', ''));
        await roomGuests.revokeRoomGuest(admin, { programId, guestId });
        return res.status(200).json({ status: 'success', message: 'Invitado desconectado y credenciales eliminadas.' });
    } catch (error) {
        return res.status(500).json({ status: 'error', message: error.message });
    }
});

app.post('/api/create-guest-user', async (req, res) => {
    const authHeader = req.headers['authorization'];
    if (!authHeader?.startsWith('Bearer ')) {
        return res.status(401).json({ status: 'error', message: 'Token de autorización requerido.' });
    }
    const { email, password, nombre, programId } = req.body;
    if (!email || !password || !nombre || !programId) {
        return res.status(400).json({ status: 'error', message: 'email, password, nombre y programId son obligatorios.' });
    }
    try {
        const caller = await admin.auth().verifyIdToken(authHeader.replace('Bearer ', ''));
        const ok = await roomGuests.isLocutorAuthorizedForProgram(admin, programId, caller.uid, caller.email);
        if (!ok) return res.status(403).json({ status: 'error', message: 'No autorizado en este programa.' });
        const created = await roomGuests.createRoomGuest(admin, {
            programId, email, password, nombre,
            invitedByUid: caller.uid, invitedByEmail: caller.email
        });
        return res.status(200).json({ status: 'success', guestId: created.guestId, uid: created.guestId, email: created.email });
    } catch (error) {
        return res.status(500).json({ status: 'error', message: error.message });
    }
});


// Ejecutar en el puerto 5001 para evitar conflictos con el AirPlay Receiver de macOS (puerto 5000)
const port = process.env.PORT || 5001;
app.listen(port, '0.0.0.0', () => {
    console.log(`\n🚀 Servidor Audio AG Backend iniciado en http://localhost:${port}`);
});
