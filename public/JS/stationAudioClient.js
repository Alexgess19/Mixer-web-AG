/**
 * Cliente oyente — recibe la mezcla final desde el servidor de audio.
 * index.html usa esto en lugar de PeerJS cuando el servidor está activo.
 */
import { AUDIO_SERVER_WS_URL } from './audioConfig.js';

let mediasoupClientModule = null;

async function loadMediasoupClient() {
    if (!mediasoupClientModule) {
        mediasoupClientModule = await import('https://esm.sh/mediasoup-client@3.7.17');
    }
    return mediasoupClientModule;
}

function wsRequest(ws, type, payload = {}) {
    return new Promise((resolve, reject) => {
        const requestId = `${type}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const timeout = setTimeout(() => reject(new Error(`Timeout: ${type}`)), 8000);
        const handler = (ev) => {
            try {
                const msg = JSON.parse(ev.data);
                if (msg.requestId !== requestId) return;
                clearTimeout(timeout);
                ws.removeEventListener('message', handler);
                if (msg.type === 'error') reject(new Error(msg.message || 'Error servidor'));
                else resolve(msg);
            } catch (_) { /* ignore */ }
        };
        ws.addEventListener('message', handler);
        ws.send(JSON.stringify({ type, requestId, ...payload }));
    });
}

export class StationAudioClient {
    constructor({ programId, onStream, onLog }) {
        this.programId = programId;
        this.peerId = `listener_${Math.random().toString(36).slice(2, 10)}`;
        this.onStream = onStream;
        this.onLog = onLog || (() => {});
        this.ws = null;
        this.device = null;
        this.recvTransport = null;
        this.consumers = new Map();
        this.mixGainNodes = [];
        this.audioCtx = null;
        this.mixDestination = null;
    }

    async connect() {
        if (!AUDIO_SERVER_WS_URL) throw new Error('Servidor de audio no configurado');

        await loadMediasoupClient();
        const mod = mediasoupClientModule;
        this.device = new mod.Device();

        await new Promise((resolve, reject) => {
            this.ws = new WebSocket(AUDIO_SERVER_WS_URL);
            this.ws.onopen = resolve;
            this.ws.onerror = () => reject(new Error('No se pudo conectar al servidor de audio'));
            setTimeout(() => reject(new Error('Timeout')), 12000);
        });

        this.ws.onmessage = (ev) => {
            try {
                const msg = JSON.parse(ev.data);
                if (msg.type === 'newProducer') {
                    void this._addToMix(msg.producerId);
                }
            } catch (_) { /* ignore */ }
        };

        const joined = await wsRequest(this.ws, 'join', {
            programId: this.programId,
            peerId: this.peerId,
            meta: { role: 'listener' }
        });

        await this.device.load({ routerRtpCapabilities: joined.rtpCapabilities });
        await this._buildMixBus();

        const res = await wsRequest(this.ws, 'listProducers', {
            programId: this.programId,
            peerId: this.peerId
        });

        for (const p of res.producers || []) {
            await this._addToMix(p.id);
        }

        this.onLog('Mezcla en vivo desde servidor de audio.', 'success');
    }

    async _buildMixBus() {
        this.audioCtx = new AudioContext();
        this.mixDestination = this.audioCtx.createMediaStreamDestination();
        const stream = this.mixDestination.stream;
        if (this.onStream) this.onStream(stream);
    }

    async _ensureRecvTransport() {
        if (this.recvTransport) return this.recvTransport;
        const res = await wsRequest(this.ws, 'createTransport', {
            programId: this.programId,
            peerId: this.peerId,
            direction: 'recv'
        });
        this.recvTransport = this.device.createRecvTransport(res.params);
        this.recvTransport.on('connect', async ({ dtlsParameters }, callback, errback) => {
            try {
                await wsRequest(this.ws, 'connectTransport', {
                    programId: this.programId,
                    peerId: this.peerId,
                    direction: 'recv',
                    dtlsParameters
                });
                callback();
            } catch (e) { errback(e); }
        });
        return this.recvTransport;
    }

    async _addToMix(producerId) {
        if (this.consumers.has(producerId)) return;
        const transport = await this._ensureRecvTransport();
        const res = await wsRequest(this.ws, 'consume', {
            programId: this.programId,
            peerId: this.peerId,
            producerId,
            rtpCapabilities: this.device.rtpCapabilities
        });

        const consumer = await transport.consume({
            id: res.id,
            producerId: res.producerId,
            kind: res.kind,
            rtpParameters: res.rtpParameters
        });
        await consumer.resume();
        this.consumers.set(producerId, consumer);

        const stream = new MediaStream([consumer.track]);
        const src = this.audioCtx.createMediaStreamSource(stream);
        const gain = this.audioCtx.createGain();
        gain.gain.value = 1;
        src.connect(gain);
        gain.connect(this.mixDestination);
        this.mixGainNodes.push({ gain, src });
    }

    getMixStream() {
        return this.mixDestination?.stream || null;
    }

    disconnect() {
        for (const c of this.consumers.values()) c.close();
        this.recvTransport?.close();
        this.ws?.close();
        this.audioCtx?.close();
    }
}
