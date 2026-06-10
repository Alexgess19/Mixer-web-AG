/**
 * Verificación reCAPTCHA Enterprise (Cloud Functions + servidor local).
 */
const { GoogleAuth } = require('google-auth-library');

const RECAPTCHA_SITE_KEY = '6LfYdQMtAAAAAC-eKqejf7LtLh7Zft5bhsFiJH6T';
const RECAPTCHA_PROJECT_ID = 'radio-cola';
const RECAPTCHA_MIN_SCORE = parseFloat(process.env.RECAPTCHA_MIN_SCORE || '0.3');

function actionsMatch(expected, tokenAction) {
    if (!expected || !tokenAction) return true;
    return String(expected).toLowerCase() === String(tokenAction).toLowerCase();
}

function friendlyMessage(result) {
    if (result.reason === 'low_score') {
        return 'Actividad sospechosa detectada. Inténtalo de nuevo más tarde.';
    }
    if (result.reason === 'api_error') {
        return 'No se pudo validar reCAPTCHA en el servidor. Revisa RECAPTCHA_API_KEY o permisos de la cuenta de servicio.';
    }
    if (result.reason === 'invalid_token') {
        if (result.invalidReason === 'EXPIRED') {
            return 'La verificación expiró. Recarga la página e inténtalo de nuevo.';
        }
        if (result.invalidReason === 'DUPE') {
            return 'Verificación ya usada. Recarga la página e inténtalo de nuevo.';
        }
        return 'Dominio no autorizado en reCAPTCHA o token inválido. Añade este sitio en Google Cloud → reCAPTCHA Enterprise.';
    }
    return 'Verificación de seguridad fallida. Recarga la página e inténtalo de nuevo.';
}

async function assessWithApiKey(token, action, apiKey) {
    const event = { token, siteKey: RECAPTCHA_SITE_KEY };
    if (action) event.expectedAction = action;

    const url = `https://recaptchaenterprise.googleapis.com/v1/projects/${RECAPTCHA_PROJECT_ID}/assessments?key=${apiKey}`;
    const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event })
    });
    if (!response.ok) {
        const text = await response.text();
        console.error('[reCAPTCHA] API key →', response.status, text.slice(0, 400));
        return { ok: false, reason: 'api_error' };
    }
    return { ok: true, data: await response.json() };
}

async function assessWithServiceAccount(token, action) {
    const event = { token, siteKey: RECAPTCHA_SITE_KEY };
    if (action) event.expectedAction = action;

    const auth = new GoogleAuth({
        scopes: ['https://www.googleapis.com/auth/cloud-platform']
    });
    const client = await auth.getClient();
    const url = `https://recaptchaenterprise.googleapis.com/v1/projects/${RECAPTCHA_PROJECT_ID}/assessments`;
    const res = await client.request({
        url,
        method: 'POST',
        data: { event }
    });
    return { ok: true, data: res.data };
}

async function verifyRecaptchaToken(token, action) {
    const apiKey = (process.env.RECAPTCHA_API_KEY || '').trim();

    if (!token) return { ok: false, score: 0, reason: 'missing_token' };

    let assessment;
    try {
        if (apiKey) {
            assessment = await assessWithApiKey(token, action, apiKey);
            if (!assessment.ok) {
                assessment = await assessWithServiceAccount(token, action);
            }
        } else {
            assessment = await assessWithServiceAccount(token, action);
        }
    } catch (err) {
        if (!apiKey) {
            console.warn('[reCAPTCHA] Sin API key ni ADC — omitiendo verificación:', err.message);
            return { ok: true, score: 1, reason: 'no_key' };
        }
        console.error('[reCAPTCHA] Excepción:', err.message);
        return { ok: false, score: 0, reason: 'exception' };
    }

    if (!assessment.ok) {
        return { ok: false, score: 0, reason: assessment.reason || 'api_error' };
    }

    const data = assessment.data;
    const valid = data.tokenProperties?.valid === true;
    const score = data.riskAnalysis?.score ?? 0;
    const tokenAction = data.tokenProperties?.action || '';
    const invalidReason = data.tokenProperties?.invalidReason || '';

    if (!valid) {
        console.warn('[reCAPTCHA] Token inválido:', invalidReason);
        return { ok: false, score, reason: 'invalid_token', invalidReason };
    }

    if (!actionsMatch(action, tokenAction)) {
        console.warn('[reCAPTCHA] Acción:', tokenAction, 'esperada:', action, 'score:', score);
        if (score < RECAPTCHA_MIN_SCORE) {
            return { ok: false, score, reason: 'action_mismatch' };
        }
    }

    if (score < RECAPTCHA_MIN_SCORE) {
        return { ok: false, score, reason: 'low_score' };
    }

    return { ok: true, score, reason: 'ok' };
}

module.exports = {
    verifyRecaptchaToken,
    friendlyMessage,
    RECAPTCHA_SITE_KEY
};
