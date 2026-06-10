/**
 * Radio Cola — Servidor de audio central (consola en la nube)
 * mediasoup SFU + señalización WebSocket + grabación multipista (FFmpeg)
 */
const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const { WebSocketServer } = require('ws');
const config = require('./config');
const { RoomManager } = require('./Room');
const { analyzeAudioFile } = require('./Recorder');

const app = express();
app.use(cors());
app.use(express.json());

const roomManager = new RoomManager();

app.get('/health', (_, res) => {
    res.json({ ok: true, service: 'radio-cola-audio-server' });
});

app.get('/rooms/:programId/producers', (req, res) => {
    const room = roomManager.getRoom(req.params.programId);
    if (!room) return res.status(404).json({ error: 'Sala no encontrada' });
    res.json({ producers: room.listMixProducers() });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: config.wsPath });

function send(ws, type, payload = {}) {
    if (ws.readyState === 1) {
        ws.send(JSON.stringify({ type, ...payload }));
    }
}

async function handleMessage(ws, msg) {
    const { type, requestId, programId, peerId } = msg;

    switch (type) {
        case 'join': {
            if (!programId) {
                return send(ws, 'error', { requestId, message: 'programId es obligatorio' });
            }
            const room = await roomManager.getOrCreateRoom(programId);
            ws.programId = programId;
            ws.peerId = peerId || `peer_${Date.now()}`;
            room.registerPeer(ws.peerId, msg.meta || {});
            send(ws, 'joined', {
                requestId,
                peerId: ws.peerId,
                rtpCapabilities: room.getRtpCapabilities()
            });
            break;
        }

        case 'createTransport': {
            const room = roomManager.getRoom(programId);
            if (!room) return send(ws, 'error', { requestId, message: 'Sala no encontrada' });
            const direction = msg.direction || 'send';
            const peer = room.registerPeer(peerId || ws.peerId, msg.meta || {});
            let transport;
            if (direction === 'send') {
                if (!peer.sendTransport) {
                    peer.sendTransport = await room.router.createWebRtcTransport(
                        config.mediasoup.webRtcTransportOptions
                    );
                }
                transport = peer.sendTransport;
            } else {
                if (!peer.recvTransport) {
                    peer.recvTransport = await room.router.createWebRtcTransport(
                        config.mediasoup.webRtcTransportOptions
                    );
                }
                transport = peer.recvTransport;
            }
            send(ws, 'transportCreated', {
                requestId,
                direction,
                params: {
                    id: transport.id,
                    iceParameters: transport.iceParameters,
                    iceCandidates: transport.iceCandidates,
                    dtlsParameters: transport.dtlsParameters
                }
            });
            break;
        }

        case 'connectTransport': {
            const room = roomManager.getRoom(programId);
            if (!room) return send(ws, 'error', { requestId, message: 'Sala no encontrada' });
            const peer = room.peers.get(peerId || ws.peerId);
            const transport =
                msg.direction === 'recv' ? peer?.recvTransport : peer?.sendTransport;
            if (!transport) return send(ws, 'error', { requestId, message: 'Transport no encontrado' });
            await transport.connect({ dtlsParameters: msg.dtlsParameters });
            send(ws, 'transportConnected', { requestId });
            break;
        }

        case 'produce': {
            const room = roomManager.getRoom(programId);
            if (!room) return send(ws, 'error', { requestId, message: 'Sala no encontrada' });
            const result = await room.produce(
                peerId || ws.peerId,
                msg.transportId,
                msg.kind || 'audio',
                msg.rtpParameters,
                msg.appData || {}
            );
            broadcast(programId, 'newProducer', {
                producerId: result.id,
                peerId: peerId || ws.peerId,
                appData: msg.appData
            }, ws.peerId);
            send(ws, 'produced', { requestId, producerId: result.id, trackKey: result.trackKey });
            break;
        }

        case 'consume': {
            const room = roomManager.getRoom(programId);
            if (!room) return send(ws, 'error', { requestId, message: 'Sala no encontrada' });
            const data = await room.consume(
                peerId || ws.peerId,
                msg.producerId,
                msg.rtpCapabilities
            );
            send(ws, 'consumed', { requestId, ...data });
            break;
        }

        case 'listProducers': {
            const room = roomManager.getRoom(programId);
            if (!room) return send(ws, 'error', { requestId, message: 'Sala no encontrada' });
            const exclude = msg.role === 'monitor' ? (peerId || ws.peerId) : null;
            send(ws, 'producers', {
                requestId,
                producers: room.listProducers(exclude)
            });
            break;
        }

        case 'startRecording': {
            const room = roomManager.getRoom(programId);
            if (!room) return send(ws, 'error', { requestId, message: 'Sala no encontrada' });
            const info = room.startRecording(msg.chapterNumber || 1);
            send(ws, 'recordingStarted', { requestId, ...info });
            break;
        }

        case 'stopRecording': {
            const room = roomManager.getRoom(programId);
            if (!room) return send(ws, 'error', { requestId, message: 'Sala no encontrada' });
            const result = await room.stopRecording();
            let hasAudio = false;
            const mixTrack = result.tracks?.find((t) => t.kind === 'mix');
            if (mixTrack?.path) {
                const analysis = await analyzeAudioFile(mixTrack.path);
                hasAudio = analysis.hasAudio;
            } else if (result.tracks?.length) {
                for (const t of result.tracks) {
                    const a = await analyzeAudioFile(t.path);
                    if (a.hasAudio) { hasAudio = true; break; }
                }
            }
            send(ws, 'recordingStopped', {
                requestId,
                ...result,
                hasAudio,
                discard: !hasAudio
            });
            break;
        }

        case 'leave': {
            roomManager.closeRoom(programId);
            send(ws, 'left', { requestId });
            break;
        }

        default:
            send(ws, 'error', { requestId, message: `Tipo desconocido: ${type}` });
    }
}

function broadcast(programId, type, payload, excludePeerId) {
    wss.clients.forEach((client) => {
        if (client.programId === programId && client.peerId !== excludePeerId) {
            send(client, type, payload);
        }
    });
}

wss.on('connection', (ws) => {
    ws.on('message', async (raw) => {
        let requestId;
        try {
            const msg = JSON.parse(raw.toString());
            requestId = msg.requestId;
            if (msg.type === 'join' && !msg.programId) {
                return send(ws, 'error', { requestId, message: 'programId es obligatorio' });
            }
            await handleMessage(ws, msg);
        } catch (e) {
            console.error('[WS]', e);
            send(ws, 'error', { requestId, message: e.message || 'Error interno' });
        }
    });
});

async function main() {
    fs.mkdirSync(config.recordingsDir, { recursive: true });
    await roomManager.init();
    server.listen(config.httpPort, () => {
        console.log(`[audio-server] HTTP+WS en :${config.httpPort} (ws path: ${config.wsPath})`);
        console.log(`[audio-server] Grabaciones → ${config.recordingsDir}`);
    });
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
