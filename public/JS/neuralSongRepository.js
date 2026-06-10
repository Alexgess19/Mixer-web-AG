/**
 * neuralSongRepository.js
 * ========================
 * Guarda y recupera el análisis neuronal de una canción en la colección
 * `songs` de Firestore (proyecto radio-cola).
 *
 * El análisis (BPM, beats, estructura, embedding) se almacena por hash del archivo.
 * No requiere autenticación — las reglas de Firestore permiten acceso público a /songs/.
 *
 * Uso:
 *   import { saveSongAnalysis, getSongAnalysis } from './neuralSongRepository.js';
 *   const saved = await saveSongAnalysis('my-track.mp3', analysisResult);
 */

import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js';
import {
    getFirestore,
    collection,
    doc,
    setDoc,
    getDoc,
    serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';

const FIREBASE_CONFIG = {
    apiKey:        'AIzaSyAW1h7AEYIKegBM6qODoFNRSwSv8m8Tp7I',
    authDomain:    'radio-cola.firebaseapp.com',
    projectId:     'radio-cola',
    storageBucket: 'radio-cola.firebasestorage.app'
};

const SONGS_COLLECTION = 'songs';

let _db = null;

function getDb() {
    if (_db) return _db;
    // Reutilizar app existente si ya fue inicializada (p. ej. por editorProgram.js)
    const existing = getApps().find(a => a.name === '[DEFAULT]') ?? getApps()[0];
    const app = existing ?? initializeApp(FIREBASE_CONFIG, 'neural-repo');
    _db = getFirestore(app);
    return _db;
}

/**
 * Genera un ID estable para la canción a partir del nombre y duración.
 * No es un hash criptográfico, solo un fingerprint legible.
 * @param {string} fileName
 * @param {number} durationSec
 * @returns {string}
 */
export function songFingerprint(fileName, durationSec) {
    const base = (fileName || 'unknown').replace(/[^a-z0-9]/gi, '_').toLowerCase();
    const dur  = Math.round(durationSec ?? 0);
    return `${base}_${dur}s`;
}

/**
 * Guarda el análisis neuronal de una canción en Firestore.
 *
 * @param {string} fileName — nombre del archivo (p. ej. 'mi-tema.mp3')
 * @param {number} durationSec — duración en segundos
 * @param {object} analysis — resultado de detectBpmFromAudioBuffer
 * @param {object} [meta] — campos adicionales opcionales (title, artist, etc.)
 * @returns {Promise<{id: string}>}
 */
export async function saveSongAnalysis(fileName, durationSec, analysis, meta = {}) {
    const db  = getDb();
    const id  = songFingerprint(fileName, durationSec);
    const ref = doc(collection(db, SONGS_COLLECTION), id);

    const data = {
        fileName,
        durationSec,
        bpm:        analysis.bpm        ?? null,
        confidence: analysis.confidence ?? null,
        anchorSec:  analysis.downbeatAnchorSec ?? null,
        beatSec:    analysis.grid?.beatSec  ?? null,
        beatsPerBar: analysis.grid?.beats?.length
            ? (analysis.grid.beats.find(b => !b.isDownbeat)?.bar ?? 4)
            : 4,
        structure:  analysis.structure  ?? null,
        embedding:  analysis.embedding  ?? null,
        updatedAt:  serverTimestamp(),
        ...meta
    };

    await setDoc(ref, data, { merge: true });
    console.info(`[NeuralRepo] Análisis guardado: songs/${id}`);
    return { id };
}

/**
 * Recupera el análisis guardado de una canción, o null si no existe.
 *
 * @param {string} fileName
 * @param {number} durationSec
 * @returns {Promise<object|null>}
 */
export async function getSongAnalysis(fileName, durationSec) {
    const db  = getDb();
    const id  = songFingerprint(fileName, durationSec);
    const ref = doc(collection(db, SONGS_COLLECTION), id);
    const snap = await getDoc(ref);
    if (!snap.exists()) return null;
    return { id: snap.id, ...snap.data() };
}
