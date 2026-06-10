/**
 * Inicialización de Firestore con reconexión más estable en el navegador.
 * - Long polling automático (evita ERR_QUIC_PROTOCOL_ERROR en Chrome).
 * - Pausa escrituras/lecturas cuando no hay internet (reduce reintentos).
 */
import {
    initializeFirestore,
    enableNetwork,
    disableNetwork,
    setLogLevel
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';

let networkHandlersWired = false;

function wireFirestoreNetworkHandlers(db) {
    if (networkHandlersWired || typeof window === 'undefined') return;
    networkHandlersWired = true;

    let networkPaused = false;

    async function setNetworkPaused(paused) {
        if (paused === networkPaused) return;
        try {
            if (paused) {
                await disableNetwork(db);
            } else if (navigator.onLine) {
                await enableNetwork(db);
            }
            networkPaused = paused;
        } catch (err) {
            console.warn('[Firestore] No se pudo cambiar estado de red:', err?.message || err);
        }
    }

    window.addEventListener('offline', () => { void setNetworkPaused(true); });
    window.addEventListener('online', () => { void setNetworkPaused(false); });

    if (!navigator.onLine) {
        void setNetworkPaused(true);
    }
}

/**
 * @param {import('firebase/app').FirebaseApp} app
 */
export function createFirestore(app) {
    setLogLevel('error');

    const db = initializeFirestore(app, {
        experimentalAutoDetectLongPolling: true
    });

    wireFirestoreNetworkHandlers(db);
    return db;
}
