/**
 * Configuración del servidor de audio central.
 * En producción: wss://audio.tu-dominio.com/audio-signal
 */
function resolveAudioServerWsUrl() {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get('noAudioServer') === '1' || params.get('audioServer') === 'off') {
        return null;
    }
    const override = params.get('audioServer');
    if (override) return override;

    const host = window.location.hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
        const port = window.__AUDIO_SERVER_PORT__ || '4443';
        const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
        return `${proto}://${host}:${port}/audio-signal`;
    }

    if (window.__AUDIO_SERVER_WS_URL__) {
        return window.__AUDIO_SERVER_WS_URL__;
    }

    return null;
}

export const AUDIO_SERVER_WS_URL = resolveAudioServerWsUrl();
export const USE_AUDIO_SERVER = !!AUDIO_SERVER_WS_URL;

export function isAudioServerEnabled() {
    return USE_AUDIO_SERVER;
}

/** Comprueba si el audio-server responde (GET /health). */
export async function probeAudioServerHealth() {
    if (!AUDIO_SERVER_WS_URL) return false;
    const healthUrl = AUDIO_SERVER_WS_URL
        .replace(/^wss:/, 'https:')
        .replace(/^ws:/, 'http:')
        .replace(/\/audio-signal\/?$/, '/health');
    try {
        const res = await fetch(healthUrl, { signal: AbortSignal.timeout(2500) });
        return res.ok;
    } catch {
        return false;
    }
}
