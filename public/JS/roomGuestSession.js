const STORAGE_KEY = 'radio_cola_room_guest';

export function saveRoomGuestSession(data) {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

export function loadRoomGuestSession() {
    try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const data = JSON.parse(raw);
        if (data.sessionExpiresAt && data.sessionExpiresAt < Date.now()) {
            clearRoomGuestSession();
            return null;
        }
        return data;
    } catch (_) {
        return null;
    }
}

export function clearRoomGuestSession() {
    sessionStorage.removeItem(STORAGE_KEY);
}

export async function loginRoomGuest({ email, password, programId, recaptchaToken }) {
    const res = await fetch('/api/room-guest-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, programId, recaptchaToken: recaptchaToken || '' })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || 'No se pudo iniciar sesión de invitado.');
    saveRoomGuestSession(data);
    return data;
}

export async function updateRoomGuestPresence({ peer_id, mic_activo } = {}) {
    const session = loadRoomGuestSession();
    if (!session?.sessionToken) return;
    await fetch('/api/room-guest-presence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            sessionToken: session.sessionToken,
            peer_id,
            mic_activo
        })
    }).catch(() => {});
}

export async function revokeRoomGuestAsHost(guestId, programId, idToken) {
    await fetch('/api/revoke-room-guest', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({ guestId, programId })
    });
}
