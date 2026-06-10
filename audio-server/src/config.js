const os = require('os');

module.exports = {
    httpPort: Number(process.env.AUDIO_HTTP_PORT || 4443),
    wsPath: '/audio-signal',
    mediasoup: {
        numWorkers: Math.max(1, Math.min(4, os.cpus().length || 1)),
        workerSettings: {
            logLevel: 'warn',
            rtcMinPort: Number(process.env.RTC_MIN_PORT || 40000),
            rtcMaxPort: Number(process.env.RTC_MAX_PORT || 49999)
        },
        routerOptions: {
            mediaCodecs: [
                {
                    kind: 'audio',
                    mimeType: 'audio/opus',
                    clockRate: 48000,
                    channels: 2
                }
            ]
        },
        webRtcTransportOptions: {
            listenIps: [
                {
                    ip: process.env.MEDIASOUP_LISTEN_IP || '0.0.0.0',
                    announcedIp: process.env.MEDIASOUP_ANNOUNCED_IP || undefined
                }
            ],
            enableUdp: true,
            enableTcp: true,
            preferUdp: true,
            initialAvailableOutgoingBitrate: 600000
        }
    },
    recordingsDir: process.env.RECORDINGS_DIR || require('path').join(__dirname, '..', 'recordings'),
    /** Umbral RMS (0–1) por debajo del cual un capítulo se descarta */
    silenceRmsThreshold: Number(process.env.SILENCE_RMS_THRESHOLD || 0.008),
    /** Segundos mínimos con audio por encima del umbral */
    minActiveSeconds: Number(process.env.MIN_ACTIVE_SECONDS || 30),
    firebaseProjectId: process.env.FIREBASE_PROJECT_ID || 'radio-cola'
};
