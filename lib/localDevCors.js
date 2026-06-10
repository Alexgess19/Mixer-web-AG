/**
 * CORS para desarrollo: editor en :5500 (Live Server) u otro puerto → API en :5001.
 */
function isLocalDevOrigin(origin) {
    return typeof origin === 'string'
        && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

function applyLocalDevCors(req, res) {
    const origin = req.headers.origin;
    if (isLocalDevOrigin(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    } else if (process.env.NODE_ENV !== 'production') {
        // Desarrollo sin Origin (curl) o orígenes locales no estándar
        res.setHeader('Access-Control-Allow-Origin', '*');
    } else {
        return;
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

/** Cabeceras CORS en respuestas binarias (proxy audio); no depende del middleware global. */
function applyStorageAudioCors(req, res) {
    const origin = req.headers.origin;
    if (isLocalDevOrigin(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    } else {
        res.setHeader('Access-Control-Allow-Origin', '*');
    }
}

function isApiPath(req) {
    const pathOnly = String(req.originalUrl || req.url || '').split('?')[0];
    return pathOnly.startsWith('/api/');
}

function localDevCorsMiddleware(req, res, next) {
    applyLocalDevCors(req, res);
    if (req.method === 'OPTIONS' && isApiPath(req)) {
        return res.sendStatus(204);
    }
    next();
}

module.exports = {
    applyLocalDevCors,
    applyStorageAudioCors,
    localDevCorsMiddleware,
    isLocalDevOrigin
};
