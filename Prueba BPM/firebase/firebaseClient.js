/**
 * firebaseClient.js
 * =================
 * Inicializa Firebase Web SDK (modular v10) para el proyecto radio-cola.
 * Exporta: db (Firestore), auth (Auth anónima), y helpers de timestamp.
 *
 * Importar así:
 *   import { db, auth, serverTimestamp } from '../firebase/firebaseClient.js';
 */

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
    getFirestore
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import {
    getAuth,
    signInAnonymously,
    onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { serverTimestamp as _serverTimestamp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

// ─── Config del proyecto radio-cola ────────────────────────────────────────
const firebaseConfig = {
    projectId:         'radio-cola',
    appId:             '1:1071959385660:web:9919569ec3e2d57e1e8539',
    storageBucket:     'radio-cola.firebasestorage.app',
    apiKey:            'AIzaSyAW1h7AEYIKegBM6qODoFNRSwSv8m8Tp7I',
    authDomain:        'radio-cola.firebaseapp.com',
    messagingSenderId: '1071959385660',
    measurementId:     'G-ZK21FLBX3R'
};

const app  = initializeApp(firebaseConfig);
export const db   = getFirestore(app);
export const auth = getAuth(app);
export { _serverTimestamp as serverTimestamp };

// ─── No Auth ────────────────────────────────────────────────────────────────
// Autenticación anónima removida. Firestore operará de forma pública para el Matcher.
let _currentUser = { uid: 'public_user' };

/**
 * Espera simulada (ahora instantánea ya que no hay auth).
 */
export function waitForAuth() {
    return Promise.resolve(_currentUser);
}

/**
 * Devuelve el UID del usuario actual (simulado).
 * @returns {string}
 */
export function getCurrentUid() {
    return _currentUser.uid;
}
