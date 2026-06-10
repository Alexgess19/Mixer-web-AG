/**
 * Detección de conectividad para mensajes y reintentos.
 */
export function isBrowserOnline() {
    return typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
}

export function isLikelyNetworkError(err) {
    if (!isBrowserOnline()) return true;
    const code = String(err?.code || '');
    const msg = String(err?.message || err || '').toLowerCase();
    return (
        code === 'unavailable'
        || code === 'storage/retry-limit-exceeded'
        || msg.includes('network')
        || msg.includes('internet')
        || msg.includes('failed to fetch')
        || msg.includes('err_internet')
        || msg.includes('err_name_not_resolved')
        || msg.includes('offline')
    );
}

export function formatNetworkAwareError(err, fallback = 'Error desconocido') {
    if (isLikelyNetworkError(err)) {
        return 'Sin conexión a internet. Comprueba la red y vuelve a intentarlo.';
    }
    return err?.message || fallback;
}
