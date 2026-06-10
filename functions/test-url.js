const AWS = require('aws-sdk');
const https = require('https');

const s3ClientPathStyle = new AWS.S3({
    endpoint: 'https://6a4022856373e85a14d866657a01e24c.r2.cloudflarestorage.com',
    accessKeyId: '7e1b43d314f32a342ec1984dfa50fc05',
    secretAccessKey: '26477e163770fba7549c4f52f4c39ec36da9001b696ddab0a6ca4ab1f82f254e',
    signatureVersion: 'v4',
    region: 'auto',
    s3ForcePathStyle: true
});

const path = 'musica/1780786061006_sube_el_volumen.mp3';

s3ClientPathStyle.getSignedUrl('getObject', {
    Bucket: 'bilbioteca-musical-radio-cola',
    Key: path,
    Expires: 7200
}, (err, url) => {
    if (err) return console.error(err);
    console.log("Testeando URL generada:", url);
    https.get(url, (res) => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
            console.log("Status:", res.statusCode);
            if (res.statusCode !== 200) console.log("Response Body:", data);
            else console.log("¡ÉXITO! Tamaño recibido:", data.length);
        });
    });
});
