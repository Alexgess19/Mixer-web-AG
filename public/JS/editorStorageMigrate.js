/**
 * Copia archivos de Firebase Storage entre prefijos (p. ej. temporal → programa).
 */
import {
    getStorage, ref, listAll, getBlob, uploadBytes, deleteObject, getDownloadURL
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-storage.js';

async function copyStorageTree(storage, sourcePath, destPath) {
    const sourceRef = ref(storage, sourcePath);
    let listing;
    try {
        listing = await listAll(sourceRef);
    } catch (err) {
        if (err?.code === 'storage/object-not-found') return;
        throw err;
    }

    for (const itemRef of listing.items) {
        const rel = itemRef.fullPath.slice(sourcePath.length).replace(/^\//, '');
        const targetPath = rel ? `${destPath}/${rel}` : destPath;
        const blob = await getBlob(itemRef);
        const targetRef = ref(storage, targetPath);
        await uploadBytes(targetRef, blob);
        await deleteObject(itemRef);
    }

    for (const prefix of listing.prefixes) {
        const subRel = prefix.fullPath.slice(sourcePath.length).replace(/^\//, '');
        const subDest = subRel ? `${destPath}/${subRel}` : destPath;
        await copyStorageTree(storage, prefix.fullPath, subDest);
    }
}

/** Migra todo el árbol bajo oldBase hacia newBase y elimina el origen. */
export async function migrateStorageFolder(app, oldBase, newBase) {
    if (!oldBase || !newBase || oldBase === newBase) return;
    const storage = getStorage(app);
    await copyStorageTree(storage, oldBase, newBase);
}

function rewriteStoragePath(path, oldBase, newBase) {
    if (!path || typeof path !== 'string') return path;
    if (path.startsWith(oldBase)) {
        return newBase + path.slice(oldBase.length);
    }
    return path;
}

/** Actualiza storage_path y audio_url tras migrar la carpeta. */
export async function rewriteGrafemasAfterStorageMigrate(app, grafemasLocutor, oldBase, newBase) {
    if (!grafemasLocutor || !oldBase || !newBase) return grafemasLocutor;
    const storage = getStorage(app);
    const out = structuredClone(grafemasLocutor);

    for (const branch of Object.values(out)) {
        for (const gf of branch.grafemas || []) {
            if (gf.storage_path) {
                const nextPath = rewriteStoragePath(gf.storage_path, oldBase, newBase);
                gf.storage_path = nextPath;
                try {
                    gf.audio_url = await getDownloadURL(ref(storage, nextPath));
                } catch (err) {
                    console.warn('[migrate] URL grafema:', nextPath, err.message);
                }
            }
        }
    }
    return out;
}
