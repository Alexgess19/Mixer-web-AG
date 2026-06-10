/**
 * Utilidad de reCAPTCHA Enterprise v3.
 * Carga el script de forma asíncrona y expone `getRecaptchaToken(action)`.
 *
 * Site key pública (frontend):
 *   6LfYdQMtAAAAAC-eKqejf7LtLh7Zft5bhsFiJH6T
 *
 * Clave de API de servidor (backend):
 *   Configura RECAPTCHA_API_KEY en las variables de entorno del servidor.
 *   Créala en: Cloud Console → APIs → reCAPTCHA Enterprise → Claves de API.
 */

const SITE_KEY = '6LfYdQMtAAAAAC-eKqejf7LtLh7Zft5bhsFiJH6T';

/** Espera a que el script de reCAPTCHA Enterprise esté listo. */
function waitForGrecaptcha(timeout = 8000) {
    return new Promise((resolve, reject) => {
        if (typeof grecaptcha !== 'undefined' && grecaptcha.enterprise) {
            grecaptcha.enterprise.ready(() => resolve());
            return;
        }
        const deadline = Date.now() + timeout;
        const poll = setInterval(() => {
            if (typeof grecaptcha !== 'undefined' && grecaptcha.enterprise) {
                clearInterval(poll);
                grecaptcha.enterprise.ready(() => resolve());
            } else if (Date.now() > deadline) {
                clearInterval(poll);
                reject(new Error('reCAPTCHA no cargó a tiempo.'));
            }
        }, 100);
    });
}

/**
 * Genera un token de reCAPTCHA Enterprise para la acción indicada.
 * @param {string} action  Nombre de la acción (LOGIN, GUEST_LOGIN, RECOVERY, CHAT…)
 * @returns {Promise<string>} Token listo para enviar al servidor.
 */
export async function getRecaptchaToken(action) {
    try {
        await waitForGrecaptcha();
        return await grecaptcha.enterprise.execute(SITE_KEY, { action });
    } catch (err) {
        console.warn('[reCAPTCHA]', err.message);
        return '';
    }
}

/**
 * Verifica el token en el backend. Si el endpoint no existe (404) o no hay red,
 * no bloquea el flujo (útil en desarrollo o si el servidor no se reinició).
 * @returns {Promise<{ ok: boolean, message?: string, skipped?: boolean }>}
 */
export async function verifyRecaptchaOnServer(token, action) {
    if (!token) return { ok: true, skipped: true };

    try {
        const res = await fetch('/api/verify-recaptcha', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token, action })
        });

        const isLocalDev = typeof window !== 'undefined'
            && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

        if (res.status === 404 || res.status === 405) {
            console.warn(
                `[reCAPTCHA] POST /api/verify-recaptcha → ${res.status}.`
                + (isLocalDev
                    ? ' En local usa npm start (no solo Live Server) o se omite la verificación.'
                    : ' Reinicia el backend.')
            );
            return { ok: true, skipped: true };
        }

        const data = await res.json().catch(() => ({}));

        if (res.status === 403 && isLocalDev) {
            console.warn(
                '[reCAPTCHA] Verificación rechazada en local (403). Se omite en desarrollo:',
                data.reason || data.message
            );
            return { ok: true, skipped: true };
        }

        if (!res.ok) {
            if (isLocalDev) {
                console.warn(
                    '[reCAPTCHA] Verificación no disponible en local (HTTP',
                    res.status + '). Se omite en desarrollo.'
                );
                return { ok: true, skipped: true };
            }
            return {
                ok: false,
                reason: data.reason,
                message: data.message || 'Verificación de seguridad fallida. Recarga e inténtalo de nuevo.'
            };
        }

        return { ok: true };
    } catch (err) {
        console.warn('[reCAPTCHA] No se pudo contactar al servidor:', err.message);
        return { ok: true, skipped: true };
    }
}

export { SITE_KEY };
