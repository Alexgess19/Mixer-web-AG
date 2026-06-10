import { db, serverTimestamp, getCurrentUid, waitForAuth } from './firebaseClient.js';
import { collection, addDoc, getDocs, query, where, orderBy, limit } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

const SONGS_COLLECTION = 'songs';

export async function saveSong(songData) {
    await waitForAuth();
    const uid = getCurrentUid();
    if (!uid) throw new Error("No autenticado");

    const dataToSave = {
        ...songData,
        uid: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
    };

    const colRef = collection(db, SONGS_COLLECTION);
    const docRef = await addDoc(colRef, dataToSave);
    return { id: docRef.id, ...dataToSave };
}

export async function getAllSongs() {
    await waitForAuth();
    const colRef = collection(db, SONGS_COLLECTION);
    const q = query(colRef, orderBy('createdAt', 'desc'), limit(100));
    const snapshot = await getDocs(q);
    
    const songs = [];
    snapshot.forEach(doc => {
        songs.push({ id: doc.id, ...doc.data() });
    });
    return songs;
}
