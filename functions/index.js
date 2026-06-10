const functions = require("firebase-functions");
const admin = require("firebase-admin");
const AWS = require("aws-sdk");

admin.initializeApp();
const db = admin.firestore();

// Guardar cliente S3 en caché para no recrearlo en cada petición
let s3Client = null;
let bucketName = null;

async function getS3Client() {
    if (s3Client) return s3Client;

    const snap = await db.collection("settings").doc("r2").get();
    if (!snap.exists) {
        throw new Error("R2 config no encontrada en Firestore (settings/r2)");
    }

    const config = snap.data();

    if (!config.bucket || !config.endpoint || !config.accessKeyId || !config.secretAccessKey) {
        throw new Error("R2 config incompleta: faltan campos requeridos");
    }

    bucketName = config.bucket;
    s3Client = new AWS.S3({
        endpoint: config.endpoint,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        signatureVersion: 'v4',
        region: 'auto',
        s3ForcePathStyle: false // CHANGED to false for test
    });
    return s3Client;
}

async function signPath(client, path, expiresIn = 7200) {
    if (!path) return null;
    return client.getSignedUrlPromise('getObject', {
        Bucket: bucketName,
        Key: path,
        Expires: expiresIn
    });
}

/**
 * Genera URLs pre-firmadas para la canción actual y la siguiente,
 * y actualiza el documento radio_estado/filler en Firestore.
 *
 * Payload esperado:
 *   { currentPath: "archivo.mp3", upcomingPath: "siguiente.mp3",
 *     currentMeta: { titulo, artista, portada_url },
 *     upcomingMeta: { titulo, artista, portada_url } }
 */
exports.advanceAutoDJ = functions.https.onCall(async (data, context) => {
    try {
        const client = await getS3Client();

        const currentUrl = await signPath(client, data.currentPath);
        const upcomingUrl = await signPath(client, data.upcomingPath);

        if (!currentUrl) {
            throw new functions.https.HttpsError("invalid-argument", "currentPath es requerido.");
        }

        const currentMeta = data.currentMeta || {};
        const upcomingMeta = data.upcomingMeta || {};

        const fillerPayload = {
            song_url: currentUrl,
            titulo: currentMeta.titulo || "",
            artista: currentMeta.artista || "",
            portada_url: currentMeta.portada_url || null,
            storage_path: data.currentPath || "",
            started_at: Date.now(),
        };

        if (upcomingUrl && data.upcomingPath) {
            fillerPayload.upcoming_song = {
                song_url: upcomingUrl,
                storage_path: data.upcomingPath || "",
                titulo: upcomingMeta.titulo || "",
                artista: upcomingMeta.artista || "",
                portada_url: upcomingMeta.portada_url || null,
            };
        }

        await db.collection("radio_estado").doc("filler").set(fillerPayload);

        console.log("advanceAutoDJ OK →", currentMeta.titulo, "| Next:", upcomingMeta.titulo);
        return { ok: true };

    } catch (error) {
        console.error("advanceAutoDJ ERROR:", error.message || error);
        throw new functions.https.HttpsError("internal", error.message || "Error interno");
    }
});

// Mantener la función anterior por compatibilidad con otros usos
exports.getSecureStream = functions.https.onCall(async (data, context) => {
    const { path } = data;
    if (!path) {
        throw new functions.https.HttpsError("invalid-argument", "Falta el parámetro path.");
    }

    try {
        const client = await getS3Client();
        const url = await signPath(client, path);
        return { url, expiresIn: 7200 };
    } catch (error) {
        console.error("getSecureStream ERROR:", error.message || error);
        throw new functions.https.HttpsError("internal", `No se pudo generar la URL segura: ${error.message}`);
    }
});

exports.testR2 = functions.https.onRequest(async (req, res) => {
    try {
        const snap = await db.collection("coleccion_musical").get();
        let html = "<h3>Canciones en Firestore:</h3><ul>";
        snap.forEach(doc => {
            const data = doc.data();
            html += `<li><b>${data.titulo}</b><br>audio_url: ${data.audio_url || 'N/A'}<br>storage_path: ${data.storage_path || 'N/A'}</li>`;
        });
        html += "</ul>";
        res.send(html);
    } catch (e) {
        res.send(`Function Error: ${e.message}`);
    }
});

const { identifyBuffer } = require("./acrcloud");

exports.identifyAudio = functions.https.onCall(async (data, context) => {
    // data.audioBase64 debe contener los bytes de la pista en base64
    if (!data.audioBase64) {
        throw new functions.https.HttpsError("invalid-argument", "audioBase64 es requerido");
    }

    try {
        const audioBuffer = Buffer.from(data.audioBase64, 'base64');
        const acrResponse = await identifyBuffer(audioBuffer);
        
        // Parsear la respuesta de ACRCloud
        if (acrResponse.status && acrResponse.status.msg === 'Success' && acrResponse.metadata && acrResponse.metadata.music && acrResponse.metadata.music.length > 0) {
            const track = acrResponse.metadata.music[0];
            const isrc = track.external_ids ? track.external_ids.isrc : null;
            const titulo = track.title;
            
            let artista = 'Desconocido';
            let colaboradores = '';
            if (track.artists && track.artists.length > 0) {
                artista = track.artists[0].name;
                if (track.artists.length > 1) {
                    colaboradores = track.artists.slice(1).map(a => a.name).join(', ');
                }
            }
            
            const album = track.album ? track.album.name : null;
            let fecha_publicacion = track.release_date || null;
            let genero = track.genres ? track.genres.map(g => g.name).join(', ') : null;
            const produccion = track.label || null;
            
            // Verificar si el ISRC ya existe en Firestore
            let exists = false;
            let existingDocId = null;
            
            if (isrc) {
                const querySnap = await db.collection("coleccion_musical").where("isrc", "==", isrc).limit(1).get();
                if (!querySnap.empty) {
                    exists = true;
                    existingDocId = querySnap.docs[0].id;
                }
            } else {
                // Alternativa: buscar por título exacto si no hay ISRC (poco común en ACRCloud pero posible)
                const titleQuery = await db.collection("coleccion_musical").where("titulo", "==", titulo).limit(1).get();
                if (!titleQuery.empty) {
                    exists = true;
                    existingDocId = titleQuery.docs[0].id;
                }
            }

            // Intentar extraer portada desde external_metadata (Spotify)
            let portada_url = null;
            if (track.external_metadata && track.external_metadata.spotify && track.external_metadata.spotify.album && track.external_metadata.spotify.album.images) {
                const images = track.external_metadata.spotify.album.images;
                if (images.length > 0) {
                    portada_url = images[0].url;
                }
            } else if (track.external_metadata && track.external_metadata.deezer && track.external_metadata.deezer.album && track.external_metadata.deezer.album.images) {
                const images = track.external_metadata.deezer.album.images;
                if (images.length > 0) {
                    portada_url = images[0].url;
                }
            }
            
            // FALLBACK MAGISTRAL: Usar la API de iTunes gratuita para asegurar la portada y datos faltantes
            if (!portada_url && titulo) {
                try {
                    const query = isrc ? isrc : `${titulo} ${artista}`;
                    const itunesRes = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&limit=1&entity=song`);
                    if (itunesRes.ok) {
                        const itunesData = await itunesRes.json();
                        if (itunesData.results && itunesData.results.length > 0) {
                            const itTrack = itunesData.results[0];
                            // Obtener portada en alta calidad (reemplazar 100x100 por 600x600)
                            if (itTrack.artworkUrl100) {
                                portada_url = itTrack.artworkUrl100.replace('100x100bb', '600x600bb');
                            }
                            // Si ACRCloud no trajo género, rellenarlo con iTunes
                            if (!genero && itTrack.primaryGenreName) {
                                genero = itTrack.primaryGenreName;
                            }
                            // Si ACRCloud no trajo fecha, rellenarlo con iTunes
                            if (!fecha_publicacion && itTrack.releaseDate) {
                                fecha_publicacion = itTrack.releaseDate.split('T')[0];
                            }
                        }
                    }
                } catch(e) {
                    console.log("Error consultando iTunes API:", e);
                }
            }

            return {
                recognized: true,
                existsInLibrary: exists,
                existingDocId: existingDocId,
                metadata: {
                    isrc: isrc,
                    titulo: titulo,
                    artista: artista,
                    colaboradores: colaboradores,
                    album: album,
                    portada_url: portada_url,
                    fecha_publicacion: fecha_publicacion,
                    genero: genero,
                    produccion: produccion
                }
            };
        } else {
            return {
                recognized: false,
                existsInLibrary: false,
                metadata: null,
                msg: "Audio no reconocido por ACRCloud"
            };
        }
    } catch (err) {
        console.error("Error en identifyAudio:", err);
        throw new functions.https.HttpsError("internal", err.message);
    }
});
