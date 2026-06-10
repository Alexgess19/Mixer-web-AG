/**
 * r2Uploader.js
 * Subida directa a Cloudflare R2 / AWS S3 usando fetch nativo + AWS Signature V4.
 * No requiere ninguna librería externa — solo Web Crypto API (nativa en todos los navegadores modernos).
 */

// ─── Utilidades de Firma AWS SigV4 ───────────────────────────────────────────

async function sha256(data) {
    const buf = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    const hashBuf = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function hmacSha256(key, data) {
    const keyMaterial = typeof key === 'string'
        ? new TextEncoder().encode(key)
        : key;
    const cryptoKey = await crypto.subtle.importKey(
        'raw', keyMaterial, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
    );
    const signed = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(data));
    return new Uint8Array(signed);
}

async function getSigningKey(secretKey, dateStamp, region, service) {
    const kDate    = await hmacSha256('AWS4' + secretKey, dateStamp);
    const kRegion  = await hmacSha256(kDate, region);
    const kService = await hmacSha256(kRegion, service);
    const kSigning = await hmacSha256(kService, 'aws4_request');
    return kSigning;
}

function toHex(bytes) {
    return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

// ─── Función Principal de Subida ─────────────────────────────────────────────

/**
 * Sube un archivo a Cloudflare R2 / AWS S3 usando fetch nativo + AWS Signature V4.
 * Usa UNSIGNED-PAYLOAD para no necesitar leer el archivo completo en memoria —
 * el browser hace streaming directo del File al bucket.
 *
 * @param {Object} config
 * @param {string} config.endpoint
 * @param {string} config.bucket
 * @param {string} config.accessKeyId
 * @param {string} config.secretAccessKey
 * @param {string} key
 * @param {File|Blob} body
 * @param {string} [contentType]
 * @returns {Promise<string>} URL pública del archivo subido
 */
export async function uploadToR2(config, key, body, contentType = 'application/octet-stream') {
    const { endpoint, bucket, accessKeyId, secretAccessKey } = config;

    const region  = 'auto';
    const service = 's3';

    // UNSIGNED-PAYLOAD: no necesitamos leer el archivo completo para el hash
    const payloadHash = 'UNSIGNED-PAYLOAD';

    const now = new Date();
    const amzDate   = now.toISOString().replace(/[:-]|\.\d{3}/g, '').slice(0, 15) + 'Z';
    const dateStamp = amzDate.slice(0, 8);

    const url = `${endpoint.replace(/\/$/, '')}/${bucket}/${key}`;
    const parsedUrl = new URL(url);
    const host = parsedUrl.host;
    const canonicalUri = parsedUrl.pathname;

    // Cabeceras en orden alfabético
    const canonicalHeaders =
        `content-type:${contentType}\n` +
        `host:${host}\n` +
        `x-amz-content-sha256:${payloadHash}\n` +
        `x-amz-date:${amzDate}\n`;

    const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date';

    const canonicalRequest = [
        'PUT',
        canonicalUri,
        '',
        canonicalHeaders,
        signedHeaders,
        payloadHash
    ].join('\n');

    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

    const hashCanonical = await sha256(canonicalRequest);

    const stringToSign = [
        'AWS4-HMAC-SHA256',
        amzDate,
        credentialScope,
        hashCanonical
    ].join('\n');

    const signingKey = await getSigningKey(secretAccessKey, dateStamp, region, service);
    const signatureBytes = await hmacSha256(signingKey, stringToSign);
    const signature = toHex(signatureBytes);

    const authHeader =
        `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, ` +
        `SignedHeaders=${signedHeaders}, ` +
        `Signature=${signature}`;

    const response = await fetch(url, {
        method: 'PUT',
        headers: {
            'Content-Type': contentType,
            'x-amz-date': amzDate,
            'x-amz-content-sha256': payloadHash,
            'Authorization': authHeader
        },
        body  // File/Blob pasado directamente — el browser hace streaming
    });

    if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`R2 upload failed: ${response.status} ${response.statusText} — ${errText}`);
    }

    return url;
}
