/**
 * Oyente en vivo portable (programas.html y reanudación entre páginas).
 */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import {
    getFirestore,
    collection,
    doc,
    onSnapshot
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { updateLivePlayback } from './sharedPlayer.js';

const firebaseConfig = {
    apiKey: "AIzaSyAW1h7AEYIKegBM6qODoFNRSwSv8m8Tp7I",
    authDomain: "radio-cola.firebaseapp.com",
    projectId: "radio-cola",
    storageBucket: "radio-cola.firebasestorage.app",
    messagingSenderId: "1071959385660",
    appId: "1:1071959385660:web:9919569ec3e2d57e1e8539"
};

const app = initializeApp(firebaseConfig, 'radio-live-listen');
const db = getFirestore(app);

let peer = null;
let activeCalls = {};
let activeStreamsUnsubscribe = null;
let activeMessageUnsubscribe = null;
let audioCtx = null;
let gainNode = null;
let currentProgramId = null;
let isPlaying = false;
let sharedSilenceStream = null;
const connectingBroadcasters = new Set();

function getClientId() {
    let id = localStorage.getItem('radio_cola_client_id');
    if (!id) {
        id = 'client_' + Math.random().toString(36).slice(2, 11) + '_' + Date.now();
        localStorage.setItem('radio_cola_client_id', id);
    }
    return id;
}

function getAudioContext() {
    if (!audioCtx || audioCtx.state === 'closed') {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        gainNode = audioCtx.createGain();
        gainNode.gain.value = 1;
        gainNode.connect(audioCtx.destination);
    }
    return audioCtx;
}

function createSilenceStream() {
    if (sharedSilenceStream) return sharedSilenceStream;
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

function hasActiveAudioStreams() {
    return Object.keys(activeCalls).some((uid) => activeCalls[uid]?.stream);
}

function closeCallForBroadcaster(uid) {
    const entry = activeCalls[uid];
    if (!entry) return;
    const audioEl = entry.audioEl || document.getElementById('webrtc-audio-' + uid);
    if (audioEl) {
        try {
            audioEl.pause();
            audioEl.srcObject = null;
            audioEl.remove();
        } catch (_) { }
    }
    if (entry.sourceNode) {
        try { entry.sourceNode.disconnect(); } catch (_) { }
    }
    if (entry.call && !entry.call.closed) {
        try { entry.call.close(); } catch (_) { }
    }
    if (entry.stream) {
        entry.stream.getTracks().forEach((t) => {
            try { t.stop(); } catch (_) { }
        });
    }
    delete activeCalls[uid];
}

async function syncPlayback() {
    if (!hasActiveAudioStreams()) return;
    const ctx = getAudioContext();
    if (ctx.state === 'suspended') {
        try { await ctx.resume(); } catch (_) { }
    }
    isPlaying = true;
    updateLivePlayback({
        programId: currentProgramId,
        title: document.getElementById('panel-audio-title')?.textContent || 'En vivo',
        isPlaying: true
    });
}

async function callBroadcaster(uid, peerId, programId) {
    if (!peer || peer.destroyed) return;

    await getAudioContext().resume().catch(() => {});
    const call = peer.call(peerId, createSilenceStream(), {
        metadata: { type: 'listener', clientId: getClientId() }
    });
    if (!call) return;

    activeCalls[uid] = { call, peerId, stream: null, sourceNode: null, audioEl: null, createdAt: Date.now() };

    call.on('stream', async (remoteStream) => {
        connectingBroadcasters.delete(uid);
        const ctx = getAudioContext();
        let audioEl = document.getElementById('webrtc-audio-' + uid);
        if (!audioEl) {
            audioEl = document.createElement('audio');
            audioEl.id = 'webrtc-audio-' + uid;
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
        activeCalls[uid] = { call, peerId, stream: remoteStream, sourceNode: source, audioEl };
        await syncPlayback();
    });

    call.on('close', () => {
        connectingBroadcasters.delete(uid);
        closeCallForBroadcaster(uid);
    });
    call.on('error', () => {
        connectingBroadcasters.delete(uid);
        closeCallForBroadcaster(uid);
    });
}

export async function connectToStation(targetRoomId) {
    if (!targetRoomId?.trim()) return;
    const cleanProgramId = targetRoomId.trim().toLowerCase();
    if (currentProgramId === cleanProgramId && peer && !peer.destroyed) return;

    currentProgramId = cleanProgramId;
    Object.keys(activeCalls).forEach(closeCallForBroadcaster);
    activeCalls = {};

    if (activeStreamsUnsubscribe) {
        try { activeStreamsUnsubscribe(); } catch (_) { }
        activeStreamsUnsubscribe = null;
    }
    if (activeMessageUnsubscribe) {
        try { activeMessageUnsubscribe(); } catch (_) { }
        activeMessageUnsubscribe = null;
    }

    updateLivePlayback({
        programId: cleanProgramId,
        title: 'Conectando en vivo…',
        isPlaying: false
    });

    if (!peer || peer.destroyed) {
        if (typeof Peer === 'undefined') {
            console.error('PeerJS no cargado');
            return;
        }
        peer = new Peer({
            debug: 0,
            config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }
        });
        await new Promise((resolve, reject) => {
            peer.once('open', resolve);
            peer.once('error', reject);
        });
    }

    activeStreamsUnsubscribe = onSnapshot(
        collection(db, 'program_active_streams', cleanProgramId, 'broadcasters'),
        (snapshot) => {
            const currentBroadcasters = {};
            snapshot.forEach((docSnap) => {
                const data = docSnap.data();
                const pId = data.peer_id || data.peerId;
                if (pId && docSnap.id) {
                    currentBroadcasters[docSnap.id] = { peerId: pId, isHost: !!data.is_host };
                }
            });

            const hostUid = Object.keys(currentBroadcasters).find((uid) => currentBroadcasters[uid].isHost);
            const targets = hostUid ? { [hostUid]: currentBroadcasters[hostUid] } : currentBroadcasters;

            Object.keys(activeCalls).forEach((uid) => {
                if (!currentBroadcasters[uid]) closeCallForBroadcaster(uid);
            });

            Object.keys(targets).forEach((uid) => {
                const pId = targets[uid].peerId;
                if (activeCalls[uid]?.peerId === pId && activeCalls[uid]?.stream) return;
                if (connectingBroadcasters.has(uid)) return;
                connectingBroadcasters.add(uid);
                callBroadcaster(uid, pId, cleanProgramId);
            });

            if (hasActiveAudioStreams()) {
                syncPlayback();
            } else {
                updateLivePlayback({
                    programId: cleanProgramId,
                    title: 'Esperando señal en vivo…',
                    isPlaying: false
                });
            }
        }
    );

    activeMessageUnsubscribe = onSnapshot(
        doc(db, 'program_active_streams', cleanProgramId),
        (docSnap) => {
            if (!docSnap.exists()) return;
            const data = docSnap.data();
            const title = data.capitulo_nombre || data.programa_titulo || 'Radio Cola en vivo';
            updateLivePlayback({ programId: cleanProgramId, title, isPlaying });
        }
    );
}

export function disconnect() {
    Object.keys(activeCalls).forEach(closeCallForBroadcaster);
    activeCalls = {};
    if (activeStreamsUnsubscribe) {
        try { activeStreamsUnsubscribe(); } catch (_) { }
        activeStreamsUnsubscribe = null;
    }
    if (activeMessageUnsubscribe) {
        try { activeMessageUnsubscribe(); } catch (_) { }
        activeMessageUnsubscribe = null;
    }
    if (peer && !peer.destroyed) {
        try { peer.destroy(); } catch (_) { }
    }
    peer = null;
    currentProgramId = null;
    isPlaying = false;
    if (audioCtx && audioCtx.state !== 'closed') {
        audioCtx.suspend().catch(() => {});
    }
}

export async function setPaused(paused) {
    const ctx = getAudioContext();
    if (paused) {
        await ctx.suspend().catch(() => {});
        isPlaying = false;
    } else {
        await ctx.resume().catch(() => {});
        isPlaying = hasActiveAudioStreams();
    }
    updateLivePlayback({ programId: currentProgramId, isPlaying });
}

export function getConnectedProgramId() {
    return currentProgramId;
}
