import { initializeApp } from 'firebase/app';
import { getAuth, signInAnonymously } from 'firebase/auth';
import { getFirestore, collection, getDocs, query, limit } from 'firebase/firestore';

const firebaseConfig = {
    projectId:         'radio-cola',
    appId:             '1:1071959385660:web:9919569ec3e2d57e1e8539',
    apiKey:            'AIzaSyAW1h7AEYIKegBM6qODoFNRSwSv8m8Tp7I',
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

async function test() {
    try {
        console.log("Signing in anonymously...");
        const cred = await signInAnonymously(auth);
        console.log("Signed in with UID:", cred.user.uid);

        console.log("Fetching songs...");
        const colRef = collection(db, 'songs');
        const q = query(colRef, limit(1));
        const snapshot = await getDocs(q);
        console.log("Success! Found docs:", snapshot.docs.length);
    } catch (e) {
        console.error("Error:", e);
    }
}

test();
