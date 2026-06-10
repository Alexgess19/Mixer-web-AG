const mediasoup = require('mediasoup');
const config = require('./config');
const { ProgramRecorder } = require('./Recorder');

class AudioRoom {
    constructor(programId, worker) {
        this.programId = programId;
        this.worker = worker;
        this.router = null;
        this.peers = new Map();
        this.producers = new Map();
        this.recorder = null;
        this.chapterNumber = 1;
        this.recordingActive = false;
    }

    async init() {
        this.router = await this.worker.createRouter(config.mediasoup.routerOptions);
    }

    getRtpCapabilities() {
        return this.router.rtpCapabilities;
    }

    async createWebRtcTransport(peerId) {
        const transport = await this.router.createWebRtcTransport(
            config.mediasoup.webRtcTransportOptions
        );
        transport.on('dtlsstatechange', (state) => {
            if (state === 'closed') transport.close();
        });
        return {
            id: transport.id,
            iceParameters: transport.iceParameters,
            iceCandidates: transport.iceCandidates,
            dtlsParameters: transport.dtlsParameters
        };
    }

    getTransport(transportId) {
        for (const peer of this.peers.values()) {
            if (peer.sendTransport?.id === transportId) return peer.sendTransport;
            if (peer.recvTransport?.id === transportId) return peer.recvTransport;
        }
        return null;
    }

    registerPeer(peerId, meta = {}) {
        if (!this.peers.has(peerId)) {
            this.peers.set(peerId, {
                id: peerId,
                meta,
                sendTransport: null,
                recvTransport: null,
                producers: [],
                consumers: []
            });
        }
        return this.peers.get(peerId);
    }

    async connectTransport(transportId, dtlsParameters, direction, peerId) {
        const peer = this.peers.get(peerId);
        if (!peer) throw new Error('Peer no registrado');

        let transport;
        if (direction === 'send') {
            if (!peer.sendTransport) {
                peer.sendTransport = await this.router.createWebRtcTransport(
                    config.mediasoup.webRtcTransportOptions
                );
            }
            transport = peer.sendTransport;
        } else {
            if (!peer.recvTransport) {
                peer.recvTransport = await this.router.createWebRtcTransport(
                    config.mediasoup.webRtcTransportOptions
                );
            }
            transport = peer.recvTransport;
        }

        await transport.connect({ dtlsParameters });
        return { connected: true, transportId: transport.id };
    }

    async produce(peerId, transportId, kind, rtpParameters, appData = {}) {
        const peer = this.peers.get(peerId);
        if (!peer?.sendTransport) throw new Error('Transport de envío no listo');

        const producer = await peer.sendTransport.produce({ kind, rtpParameters, appData });
        const trackKey = `${appData.trackType || 'mic'}:${peerId}`;
        this.producers.set(producer.id, { producer, peerId, appData, trackKey });
        peer.producers.push(producer.id);

        producer.on('transportclose', () => {
            this.producers.delete(producer.id);
        });

        return { id: producer.id, trackKey };
    }

    async consume(peerId, producerId, rtpCapabilities) {
        if (!this.router.canConsume({ producerId, rtpCapabilities })) {
            throw new Error('No se puede consumir este producer');
        }
        const peer = this.peers.get(peerId);
        if (!peer?.recvTransport) throw new Error('Transport de recepción no listo');

        const producerEntry = [...this.producers.values()].find((p) => p.producer.id === producerId);
        if (!producerEntry) throw new Error('Producer no encontrado');

        const consumer = await peer.recvTransport.consume({
            producerId,
            rtpCapabilities,
            paused: false
        });

        peer.consumers.push(consumer.id);
        return {
            id: consumer.id,
            producerId,
            kind: consumer.kind,
            rtpParameters: consumer.rtpParameters,
            appData: producerEntry.appData,
            peerId: producerEntry.peerId
        };
    }

    listProducers(excludePeerId = null) {
        return [...this.producers.values()]
            .filter((p) => p.peerId !== excludePeerId)
            .map((p) => ({
                id: p.producer.id,
                peerId: p.peerId,
                trackType: p.appData.trackType || 'mic',
                trackKey: p.trackKey
            }));
    }

    /** Mezcla para oyentes: todos los producers activos */
    listMixProducers() {
        return this.listProducers();
    }

    startRecording(chapterNumber) {
        this.chapterNumber = chapterNumber;
        this.recordingActive = true;
        this.recorder = new ProgramRecorder(
            this.programId,
            chapterNumber,
            config.recordingsDir
        );
        return { sessionDir: this.recorder.sessionDir };
    }

    async stopRecording() {
        this.recordingActive = false;
        if (!this.recorder) return { tracks: [], discarded: true };
        const result = await this.recorder.stop();
        this.recorder = null;
        return result;
    }

    close() {
        for (const peer of this.peers.values()) {
            peer.sendTransport?.close();
            peer.recvTransport?.close();
        }
        this.peers.clear();
        this.producers.clear();
        this.router?.close();
    }
}

class RoomManager {
    constructor() {
        this.workers = [];
        this.rooms = new Map();
        this.nextWorkerIdx = 0;
    }

    async init() {
        for (let i = 0; i < config.mediasoup.numWorkers; i++) {
            const worker = await mediasoup.createWorker(config.mediasoup.workerSettings);
            worker.on('died', () => {
                console.error('[mediasoup] Worker murió, saliendo…');
                process.exit(1);
            });
            this.workers.push(worker);
        }
        console.log(`[mediasoup] ${this.workers.length} worker(s) listos`);
    }

    getWorker() {
        const worker = this.workers[this.nextWorkerIdx];
        this.nextWorkerIdx = (this.nextWorkerIdx + 1) % this.workers.length;
        return worker;
    }

    async getOrCreateRoom(programId) {
        if (this.rooms.has(programId)) return this.rooms.get(programId);
        const room = new AudioRoom(programId, this.getWorker());
        await room.init();
        this.rooms.set(programId, room);
        return room;
    }

    getRoom(programId) {
        return this.rooms.get(programId) || null;
    }

    closeRoom(programId) {
        const room = this.rooms.get(programId);
        if (room) {
            room.close();
            this.rooms.delete(programId);
        }
    }
}

module.exports = { AudioRoom, RoomManager };
