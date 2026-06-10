/**
 * Utilidades compartidas para recuperación de contraseña.
 */

/** URL donde Firebase redirige tras abrir el enlace del correo */
export function getRecoveryContinueUrl(origin = null) {
    const base = (origin || (typeof window !== 'undefined' ? window.location.origin : '') || 'https://radio-cola.web.app')
        .replace(/\/$/, '');
    return `${base}/recuperar-contrasena`;
}

/**
 * Extrae mode y oobCode de query, hash o parámetro `link` (plantillas Firebase).
 */
export function parsePasswordResetParams(locationLike = window.location) {
    const search = new URLSearchParams(locationLike.search || '');
    let mode = search.get('mode');
    let oobCode = search.get('oobCode');

    const linkParam = search.get('link');
    if (linkParam) {
        try {
            const nested = new URL(decodeURIComponent(linkParam));
            mode = mode || nested.searchParams.get('mode');
            oobCode = oobCode || nested.searchParams.get('oobCode');
            if (!mode && nested.hash) {
                const hash = new URLSearchParams(nested.hash.replace(/^#/, ''));
                mode = mode || hash.get('mode');
                oobCode = oobCode || hash.get('oobCode');
            }
        } catch (_) { /* ignore */ }
    }

    const hashRaw = locationLike.hash || '';
    if (hashRaw.length > 1) {
        const hash = new URLSearchParams(hashRaw.replace(/^#/, ''));
        mode = mode || hash.get('mode');
        oobCode = oobCode || hash.get('oobCode');
    }

    if (!mode && oobCode) mode = 'resetPassword';

    return { mode, oobCode };
}

export function mapPasswordResetError(err) {
    const code = err?.code || '';
    if (code === 'auth/expired-action-code') {
        return 'Este enlace ha expirado. Solicita uno nuevo desde la página principal.';
    }
    if (code === 'auth/invalid-action-code') {
        return 'El enlace no es válido o ya fue usado. Solicita uno nuevo.';
    }
    if (code === 'auth/weak-password') {
        return 'La contraseña es demasiado débil (mínimo 6 caracteres).';
    }
    if (code === 'auth/user-not-found') {
        return 'No hay cuenta con ese correo. El administrador debe registrarte en un programa.';
    }
    if (code === 'auth/invalid-email') {
        return 'El formato del correo no es válido.';
    }
    if (code === 'auth/too-many-requests') {
        return 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.';
    }
    return err?.message || 'No se pudo completar la recuperación. Inténtalo más tarde.';
}
