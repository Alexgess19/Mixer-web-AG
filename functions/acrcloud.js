const crypto = require('crypto');
const axios = require('axios');
const FormData = require('form-data');

const ACR_HOST = 'identify-us-west-2.acrcloud.com';
const ACR_ACCESS_KEY = '22de7ce8ca395d6bc5cda74a2d4b72a6';
const ACR_SECRET_KEY = 'cAb3Wvj61dO9o3egbGFGrYLzg98SW9DBcGgncMPl';

function buildStringToSign(method, uri, accessKey, dataType, signatureVersion, timestamp) {
    return [method, uri, accessKey, dataType, signatureVersion, timestamp].join('\n');
}

function sign(signString, accessSecret) {
    return crypto.createHmac('sha1', accessSecret)
        .update(Buffer.from(signString, 'utf-8'))
        .digest().toString('base64');
}

async function identifyBuffer(audioBuffer) {
    const endpoint = '/v1/identify';
    const signatureVersion = '1';
    const data_type = 'audio';
    const secure = true;
    const requrl = secure ? `https://${ACR_HOST}${endpoint}` : `http://${ACR_HOST}${endpoint}`;
    
    const timestamp = Math.floor(Date.now() / 1000);
    
    const stringToSign = buildStringToSign('POST', endpoint, ACR_ACCESS_KEY, data_type, signatureVersion, timestamp);
    const signature = sign(stringToSign, ACR_SECRET_KEY);
    
    const form = new FormData();
    form.append('sample', audioBuffer, { filename: 'sample.mp3' });
    form.append('sample_bytes', audioBuffer.length);
    form.append('access_key', ACR_ACCESS_KEY);
    form.append('data_type', data_type);
    form.append('signature_version', signatureVersion);
    form.append('signature', signature);
    form.append('timestamp', timestamp);
    
    try {
        const response = await axios.post(requrl, form, {
            headers: form.getHeaders()
        });
        return response.data;
    } catch (error) {
        console.error("ACRCloud Error:", error.message);
        if (error.response) {
            console.error(error.response.data);
        }
        throw new Error("Error comunicándose con ACRCloud");
    }
}

module.exports = { identifyBuffer };
