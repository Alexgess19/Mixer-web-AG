/**
 * Cliente de estudio — publica mic/música al servidor y recibe monitor mix-minus.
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
        const timeout = setTimeout(() => reject(new Error(`Timeout: ${type}`)), 15000);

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

export class StudioAudioClient {
    constructor({ programId, peerId, onLog }) {
        this.programId = programId;
        this.peerId = peerId;
        this.onLog = onLog || (() => {});
        this.ws = null;
        this.device = null;
        this.sendTransport = null;
        this.recvTransport = null;
        this.producers = new Map();
        this.consumers = new Map();
        this.monitorCtx = null;
        this.monitorGain = null;
        this.monitorDest = null;
        this.connected = false;
    }

    async connect() {
        if (!AUDIO_SERVER_WS_URL) throw new Error('Servidor de audio no configurado');

        const { Device } = await loadMediasoupClient();
        this.device = new Device();

        await new Promise((resolve, reject) => {
            this.ws = new WebSocket(AUDIO_SERVER_WS_URL);
            this.ws.onopen = resolve;
            this.ws.onerror = () => reject(new Error('No se pudo conectar al servidor de audio'));
            setTimeout(() => reject(new Error('Timeout conexión audio-server')), 12000);
        });

        this.ws.onmessage = (ev) => this._onServerMessage(ev);

        const joined = await wsRequest(this.ws, 'join', {
            programId: this.programId,
            peerId: this.peerId,
            meta: { role: 'studio' }
        });

        await this.device.load({ routerRtpCapabilities: joined.rtpCapabilities });
        this.connected = true;
        this.onLog('Servidor de audio conectado.', 'success');
        return joined;
    }

    _onServerMessage(ev) {
        try {
            const msg = JSON.parse(ev.data);
            if (msg.type === 'newProducer') {
                void this._consumeProducer(msg.producerId, msg.appData);
            }
        } catch (_) { /* ignore */ }
    }

    async _ensureSendTransport() {
        if (this.sendTransport) return this.sendTransport;
        const { Device } = await loadMediasoupClient();
        const res = await wsRequest(this.ws, 'createTransport', {
            programId: this.programId,
            peerId: this.peerId,
            direction: 'send'
        });
        this.sendTransport = this.device.createSendTransport(res.params);
        this.sendTransport.on('connect', async ({ dtlsParameters }, callback, errback) => {
            try {
                await wsRequest(this.ws, 'connectTransport', {
                    programId: this.programId,
                    peerId: this.peerId,
                    direction: 'send',
                    dtlsParameters
                });
                callback();
            } catch (e) { errback(e); }
        });
        this.sendTransport.on('produce', async ({ kind, rtpParameters, appData }, callback, errback) => {
            try {
                const res = await wsRequest(this.ws, 'produce', {
                    programId: this.programId,
                    peerId: this.peerId,
                    kind,
                    rtpParameters,
                    appData
                });
                callback({ id: res.producerId });
            } catch (e) { errback(e); }
        });
        return this.sendTransport;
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

    async publishTrack(stream, trackType = 'mic') {
        const transport = await this._ensureSendTransport();
        const audioTrack = stream.getAudioTracks()[0];
        if (!audioTrack) return null;

        const producer = await transport.produce({
            track: audioTrack,
            appData: { trackType, peerId: this.peerId }
        });
        this.producers.set(trackType, producer);
        return producer;
    }

    async unpublishTrack(trackType) {
        const producer = this.producers.get(trackType);
        if (producer) {
            producer.close();
            this.producers.delete(trackType);
        }
    }

    /** Monitor mix-minus: todos los audios excepto el propio peer */
    async startMonitorMixMinus(audioElement) {
        await this._ensureRecvTransport();
        this._ensureMonitorGraph(audioElement);

        const res = await wsRequest(this.ws, 'listProducers', {
            programId: this.programId,
            peerId: this.peerId,
            role: 'monitor'
        });

        for (const p of res.producers || []) {
            await this._consumeProducer(p.id, { trackType: p.trackType });
        }
    }

    _ensureMonitorGraph(audioElement) {
        if (this.monitorCtx) return;
        this.monitorCtx = new AudioContext();
        this.monitorGain = this.monitorCtx.createGain();
        this.monitorDest = this.monitorCtx.createMediaStreamDestination();
        this.monitorGain.connect(this.monitorDest);
        if (audioElement) {
            audioElement.srcObject = this.monitorDest.stream;
            audioElement.play().catch(() => {});
        }
    }

    async _consumeProducer(producerId, appData = {}) {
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
        if (this.monitorCtx && this.monitorGain) {
            const src = this.monitorCtx.createMediaStreamSource(stream);
            src.connect(this.monitorGain);
        }
    }

    async startServerRecording(chapterNumber) {
        return wsRequest(this.ws, 'startRecording', {
            programId: this.programId,
            chapterNumber
        });
    }

    async stopServerRecording() {
        return wsRequest(this.ws, 'stopRecording', {
            programId: this.programId
        });
    }

    disconnect() {
        for (const p of this.producers.values()) p.close();
        for (const c of this.consumers.values()) c.close();
        this.sendTransport?.close();
        this.recvTransport?.close();
        this.ws?.close();
        this.monitorCtx?.close();
        this.connected = false;
    }
}
