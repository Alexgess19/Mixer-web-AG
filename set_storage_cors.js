const fs = require('fs');
const admin = require('firebase-admin');

async function setupCors() {
    const keyPath = "serviceAccountKey.json";
    
    if (!fs.existsSync(keyPath)) {
        console.error("❌ Error: No se encontró 'serviceAccountKey.json' en el directorio.");
        return;
    }

    const bucketsToTry = ["radio-cola.firebasestorage.app"];
    
    const serviceAccount = require('./' + keyPath);
    
    const corsConfig = fs.existsSync('storage.cors.json')
        ? JSON.parse(fs.readFileSync('storage.cors.json', 'utf8'))
        : [{
            origin: ['*'],
            responseHeader: [
                'Content-Type',
                'Authorization',
                'Content-Length',
                'Content-Range',
                'Accept-Ranges',
                'Range',
                'User-Agent',
                'x-goog-resumable',
                'x-goog-meta-*'
            ],
            method: ['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS'],
            maxAgeSeconds: 3600
        }];

    for (let i = 0; i < bucketsToTry.length; i++) {
        const bucketName = bucketsToTry[i];
        console.log(`\n🔄 Intentando configurar CORS para: ${bucketName}...`);
        
        try {
            // Eliminar cualquier inicialización previa (limpiar apps de admin si existen)
            if (admin.apps.length > 0) {
                for (let app of admin.apps) {
                    await admin.app(app.name).delete();
                }
            }

            admin.initializeApp({
                credential: admin.credential.cert(serviceAccount),
                storageBucket: bucketName
            });
            
            const bucket = admin.storage().bucket();
            await bucket.setCorsConfiguration(corsConfig);
            
            console.log(`✅ ¡CORS configurado exitosamente para ${bucketName}!`);
        } catch (error) {
            console.log(`⚠️ No se pudo configurar ${bucketName}: ${error.message}`);
        }
    }
}

if (require.main === module) {
    setupCors();
}
