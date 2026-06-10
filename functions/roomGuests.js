/**
 * Invitados de sala (misma lógica que server/roomGuests.js).
 * Copia local para el despliegue de Cloud Functions (solo se empaqueta functions/).
 */
const crypto = require('crypto');

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
    if (!stored || !password) return false;
    const [salt, hash] = stored.split(':');
    if (!salt || !hash) return false;
    const test = crypto.scryptSync(password, salt, 64).toString('hex');
    if (hash.length !== test.length) return false;
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(test, 'hex'));
}

function createSessionToken() {
    return crypto.randomBytes(32).toString('hex');
}

function guestDocId() {
    return `guest_${crypto.randomBytes(12).toString('hex')}`;
}

async function isLocutorAuthorizedForProgram(admin, programId, callerUid, callerEmail) {
    const progSnap = await admin.firestore().doc(`programas/${programId}`).get();
    if (!progSnap.exists) return false;
    const locutores = progSnap.data().locutores_autorizados || [];
    const email = (callerEmail || '').trim().toLowerCase();
    return locutores.some((l) => {
        const locEmail = (l.email || l.correo || '').trim().toLowerCase();
        return locEmail && locEmail === email;
    });
}

async function createRoomGuest(admin, { programId, email, password, nombre, invitedByUid, invitedByEmail }) {
    const guestId = guestDocId();
    const normalizedEmail = email.trim().toLowerCase();
    const sessionToken = createSessionToken();
    const now = Date.now();

    await admin.firestore().doc(`program_room_guests/${guestId}`).set({
        guestId,
        email: normalizedEmail,
        passwordHash: hashPassword(password),
        nombre: nombre.trim(),
        programId,
        invitedBy: invitedByUid,
        invitedByEmail: invitedByEmail || null,
        active: true,
        sessionToken,
        sessionExpiresAt: now + SESSION_TTL_MS,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    await admin.firestore().doc(`program_active_streams/${programId}/broadcasters/${guestId}`).set({
        uid: guestId,
        nombre: nombre.trim(),
        email: normalizedEmail,
        es_invitado: true,
        es_telematico: true,
        es_room_guest: true,
        invitado_por: invitedByUid,
        is_host: false,
        mic_activo: false,
        roles: [],
        peer_id: '',
        joined_at: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });

    return { guestId, sessionToken, email: normalizedEmail };
}

async function loginRoomGuest(admin, { email, password, programId }) {
    const normalizedEmail = email.trim().toLowerCase();
    const snap = await admin.firestore().collection('program_room_guests')
        .where('email', '==', normalizedEmail)
        .where('programId', '==', programId)
        .where('active', '==', true)
        .limit(1)
        .get();

    if (snap.empty) return null;
    const doc = snap.docs[0];
    const data = doc.data();
    if (!verifyPassword(password, data.passwordHash)) return null;

    const sessionToken = createSessionToken();
    const sessionExpiresAt = Date.now() + SESSION_TTL_MS;
    await doc.ref.update({ sessionToken, sessionExpiresAt });

    return {
        guestId: data.guestId || doc.id,
        programId: data.programId,
        nombre: data.nombre,
        invitado_por: data.invitedBy,
        sessionToken,
        sessionExpiresAt
    };
}

async function getGuestBySession(admin, sessionToken) {
    if (!sessionToken) return null;
    const snap = await admin.firestore().collection('program_room_guests')
        .where('sessionToken', '==', sessionToken)
        .where('active', '==', true)
        .limit(1)
        .get();
    if (snap.empty) return null;
    const doc = snap.docs[0];
    const data = doc.data();
    if (data.sessionExpiresAt && data.sessionExpiresAt < Date.now()) return null;
    return { id: doc.id, ...data };
}

async function updateRoomGuestPresence(admin, sessionToken, payload) {
    const guest = await getGuestBySession(admin, sessionToken);
    if (!guest) return null;
    const updates = {};
    if (typeof payload.peer_id === 'string') updates.peer_id = payload.peer_id;
    if (typeof payload.mic_activo === 'boolean') updates.mic_activo = payload.mic_activo;
    if (Object.keys(updates).length) {
        await admin.firestore()
            .doc(`program_active_streams/${guest.programId}/broadcasters/${guest.guestId}`)
            .set(updates, { merge: true });
    }
    return guest;
}

async function revokeRoomGuest(admin, { programId, guestId }) {
    await admin.firestore().doc(`program_room_guests/${guestId}`).set({
        active: false,
        sessionToken: null,
        revokedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    await admin.firestore()
        .doc(`program_active_streams/${programId}/broadcasters/${guestId}`)
        .delete()
        .catch(() => {});
}

module.exports = {
    createRoomGuest,
    loginRoomGuest,
    getGuestBySession,
    updateRoomGuestPresence,
    revokeRoomGuest,
    isLocutorAuthorizedForProgram
};
