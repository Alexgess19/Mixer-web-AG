/**
 * Espectrograma (grafema en datos): audio del locutor en un pergamino continuo.
 * Trozos: cortes reordenados; se guardan para reconstruir la edición.
 */
import { serializeProBeatGrid } from './djBeatGrid.js';

export const PRINCIPAL_GRAFEMA_ID = 'principal';
export const DEFAULT_GRAFEMA_BPM = 120;

export function normalizeGrafemaBpm(value, fallback = DEFAULT_GRAFEMA_BPM) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 20 || n > 300) return fallback;
    return Math.round(n * 10) / 10;
}

export function getGrafemaTempoRate(bpmOriginal, bpmTarget) {
    const orig = normalizeGrafemaBpm(bpmOriginal);
    const target = bpmTarget == null ? orig : normalizeGrafemaBpm(bpmTarget, orig);
    return Math.max(0.25, Math.min(4, target / orig));
}

/** Tempo de reproducción/dibujo de un fragmento (sin bpmTarget = tempo real del audio). */
export function resolveClipTempoRate(clip) {
    if (!clip || clip.bpmOriginal == null) return 1;
    const orig = normalizeGrafemaBpm(clip.bpmOriginal);
    const target = clip.bpmTarget != null ? normalizeGrafemaBpm(clip.bpmTarget, orig) : orig;
    return getGrafemaTempoRate(clip.bpmOriginal, target);
}

/** Escala duración en pergamino: orig/target (>1 = más lento, más ancho). */
export function getClipTimelineStretch(clip) {
    if (!clip || clip.bpmOriginal == null) return 1;
    const orig = normalizeGrafemaBpm(clip.bpmOriginal);
    const target = clip.bpmTarget != null ? normalizeGrafemaBpm(clip.bpmTarget, orig) : orig;
    return orig / target;
}

export function clipSourceTrimDurationSec(clip) {
    if (!clip) return 0;
    return Math.max(0, (clip.trimEnd ?? clip.durationSec ?? 0) - (clip.trimStart || 0));
}

export function clipTimelineDurationSec(clip) {
    const source = clipSourceTrimDurationSec(clip);
    if (source <= 0) return 0;
    return source * getClipTimelineStretch(clip);
}
/** Evita congelar el navegador en capítulos con ediciones enormes. */
const MAX_LEGACY_TIMELINE_ENTRIES = 12_000;

export function normalizeLocutoresList(locutores) {
    if (Array.isArray(locutores)) return locutores;
    if (locutores && typeof locutores === 'object') {
        return Object.entries(locutores).map(([id, val]) => {
            if (val && typeof val === 'object') {
                return { id: val.id || id, nombre: val.nombre, roles: val.roles, ...val };
            }
            return { id, nombre: String(val) };
        });
    }
    return [];
}

function indexLegacyTimeline(timeline) {
    const byKey = new Map();
    if (!Array.isArray(timeline) || !timeline.length) return byKey;

    const slice = timeline.length > MAX_LEGACY_TIMELINE_ENTRIES
        ? timeline.slice(timeline.length - MAX_LEGACY_TIMELINE_ENTRIES)
        : timeline;

    for (const e of slice) {
        const parsed = parseTrackGrafema(e.trackId);
        if (!parsed.locutorId || parsed.grafemaId !== PRINCIPAL_GRAFEMA_ID) continue;
        const kind = parsed.kind || 'mic';
        const key = `${parsed.locutorId}|${kind}`;
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key).push(e);
    }

    for (const arr of byKey.values()) {
        arr.sort((a, b) => (a.startSec ?? 0) - (b.startSec ?? 0));
    }
    return byKey;
}

export function newGrafemaId() {
    return `gf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export function newTrozoId() {
    return `tz_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Trozo colocado en el pergamino a partir de una posición (p. ej. playhead). */
export function createTrozoAtPergamino(startSec, durationMs, orden = 0, opts = {}) {
    const durSec = Math.max(0, durationMs / 1000);
    const startMs = Math.round(Math.max(0, startSec) * 1000);
    const finMs = startMs + Math.max(0, durationMs);
    return {
        id: opts.id || newTrozoId(),
        orden,
        pergamino_inicio_ms: startMs,
        pergamino_fin_ms: finMs,
        fuente_inicio_ms: 0,
        fuente_fin_ms: durationMs,
        startSec: startMs / 1000,
        trimStart: 0,
        trimEnd: durSec || null,
        volumePoints: [{ t: 0, gain: 1 }, { t: 1, gain: 1 }],
        audio_url: opts.audioUrl || null,
        storage_path: opts.storagePath || null
    };
}

/** Añade un trozo sin borrar los anteriores (capas superpuestas). */
export function appendTrozoToGrafema(gf, trozo) {
    if (!gf.trozos?.length) {
        gf.trozos = [trozo];
    } else {
        trozo.orden = gf.trozos.length;
        gf.trozos.push(trozo);
    }
    if (trozo.audio_url) gf.audio_url = trozo.audio_url;
    if (trozo.storage_path) gf.storage_path = trozo.storage_path;
    const starts = gf.trozos.map((t) => t.pergamino_inicio_ms ?? 0);
    const ends = gf.trozos.map((t) => t.pergamino_fin_ms ?? 0);
    gf.pergamino_inicio_ms = Math.min(...starts);
    gf.pergamino_fin_ms = Math.max(...ends);
    gf.fuente_inicio_ms = 0;
    const last = gf.trozos[gf.trozos.length - 1];
    gf.fuente_fin_ms = last?.fuente_fin_ms ?? gf.fuente_fin_ms;
}

/** trackId → { kind, locutorId, grafemaId } */
export function parseTrackGrafema(trackId) {
    if (!trackId) return { kind: 'mic', locutorId: null, grafemaId: PRINCIPAL_GRAFEMA_ID };
    if (trackId === 'mix' || trackId === 'mix_ref') {
        return { kind: 'mix', locutorId: null, grafemaId: null };
    }
    const musicMatch = trackId.match(/^music_(.+?)(?:__(.+))?$/);
    if (musicMatch) {
        return {
            kind: 'music',
            locutorId: musicMatch[1],
            grafemaId: musicMatch[2] || PRINCIPAL_GRAFEMA_ID
        };
    }
    const micMatch = trackId.match(/^mic_(.+?)(?:__(.+))?$/);
    if (micMatch) {
        return {
            kind: 'mic',
            locutorId: micMatch[1],
            grafemaId: micMatch[2] || PRINCIPAL_GRAFEMA_ID
        };
    }
    return { kind: 'mic', locutorId: trackId.replace(/^mic_/, ''), grafemaId: PRINCIPAL_GRAFEMA_ID };
}

export function buildTrackId(locutorId, grafemaId = PRINCIPAL_GRAFEMA_ID, kind = 'mic') {
    const prefix = kind === 'music' ? 'music' : 'mic';
    const gf = grafemaId && grafemaId !== PRINCIPAL_GRAFEMA_ID ? `__${grafemaId}` : '';
    return `${prefix}_${locutorId}${gf}`;
}

export function ensureGrafemasLocutorBranch(grafemasLocutor, locutorId) {
    if (!grafemasLocutor[locutorId]) {
        grafemasLocutor[locutorId] = { pergamino_extento_ms: 0, grafemas: [] };
    }
    return grafemasLocutor;
}

/**
 * Construye rama de grafemas desde audio_pistas + edicion_timeline (capítulos antiguos).
 */
export function buildGrafemasLocutorFromLegacy(cap, locutores = []) {
    const out = {};
    const pistas = cap?.audio_pistas || {};
    const locList = normalizeLocutoresList(locutores);
    const timelineByLoc = indexLegacyTimeline(cap?.edicion_timeline || []);

    for (const [sourceId, pistaVal] of Object.entries(pistas)) {
        const pista = typeof pistaVal === 'string' ? { url: pistaVal } : pistaVal;
        const isMusic = pista.kind === 'music' || sourceId.startsWith('music_');
        const locutorId = pista.locutor_id || (isMusic
            ? String(sourceId).replace(/^music_/, '')
            : String(sourceId));
        const locName = pista.nombre
            || locList.find((l) => l.id === locutorId)?.nombre
            || locutorId;

        const segments = [];
        if (Array.isArray(pista.segments) && pista.segments.length) {
            pista.segments.forEach((s) => {
                if (s?.url) segments.push(s);
            });
        } else if (pista.url) {
            segments.push({
                url: pista.url,
                start_ms: pista.start_ms || 0,
                duration_ms: pista.duration_ms || 0
            });
        }
        if (!segments.length) continue;

        ensureGrafemasLocutorBranch(out, locutorId);
        const branch = out[locutorId];
        const audioUrl = segments[0].url;
        const tlKey = `${locutorId}|${isMusic ? 'music' : 'mic'}`;
        const trozosFromTimeline = (timelineByLoc.get(tlKey) || [])
            .map((e, orden) => clipEditToTrozo(e, orden));

        const trozos = trozosFromTimeline.length
            ? trozosFromTimeline
            : segments.map((seg, orden) => ({
                id: `legacy_${locutorId}_${orden}_${seg.start_ms || 0}`,
                orden,
                pergamino_inicio_ms: seg.start_ms || 0,
                pergamino_fin_ms: (seg.start_ms || 0) + (seg.duration_ms || 0),
                fuente_inicio_ms: 0,
                fuente_fin_ms: seg.duration_ms || 0,
                startSec: (seg.start_ms || 0) / 1000,
                trimStart: 0,
                trimEnd: (seg.duration_ms || 0) / 1000 || null,
                volumePoints: null
            }));

        const maxPerg = Math.max(...trozos.map((t) => t.pergamino_fin_ms || 0), 0);

        branch.grafemas.push({
            id: PRINCIPAL_GRAFEMA_ID,
            tipo: 'principal',
            nombre: isMusic ? `${locName} — Música` : `${locName} — Pergamino`,
            kind: isMusic ? 'music' : 'mic',
            audio_url: audioUrl,
            pergamino_inicio_ms: 0,
            pergamino_fin_ms: maxPerg,
            fuente_inicio_ms: 0,
            fuente_fin_ms: maxPerg,
            trozos
        });
        branch.pergamino_extento_ms = Math.max(branch.pergamino_extento_ms || 0, maxPerg);
    }

    return out;
}

export function getGrafemasLocutorForCap(cap, locutores = []) {
    const raw = cap?.grafemas_locutor;
    if (raw && Object.keys(raw).length) return raw;
    return buildGrafemasLocutorFromLegacy(cap, normalizeLocutoresList(locutores));
}

function clipEditToTrozo(edit, orden) {
    const trimStart = edit.trimStart ?? 0;
    const trimEnd = edit.trimEnd ?? edit.durationSec ?? 0;
    const startSec = edit.startSec ?? 0;
    const durSec = Math.max(0, trimEnd - trimStart);
    return {
        id: edit.clipId || newTrozoId(),
        orden,
        pergamino_inicio_ms: Math.round(startSec * 1000),
        pergamino_fin_ms: Math.round((startSec + durSec) * 1000),
        fuente_inicio_ms: Math.round(trimStart * 1000),
        fuente_fin_ms: Math.round(trimEnd * 1000),
        startSec,
        trimStart,
        trimEnd,
        volumePoints: edit.volumePoints || null
    };
}

/** Clips del editor → trozos ordenados de un grafema. */
export function clipsToTrozos(clips, trackId) {
    const sorted = clips
        .filter((c) => c.trackId === trackId && c.audioBuffer && !c.isLiveRecording)
        .sort((a, b) => {
            const oa = a.stackOrder ?? 0;
            const ob = b.stackOrder ?? 0;
            if (oa !== ob) return oa - ob;
            return (a.startSec || 0) - (b.startSec || 0);
        });

    return sorted.map((c, orden) => {
        const trimStart = c.trimStart ?? 0;
        const trimEnd = c.trimEnd ?? c.durationSec ?? 0;
        const durSec = clipTimelineDurationSec(c);
        return {
            id: c.id,
            orden,
            pergamino_inicio_ms: Math.round((c.startSec || 0) * 1000),
            pergamino_fin_ms: Math.round(((c.startSec || 0) + durSec) * 1000),
            fuente_inicio_ms: Math.round(trimStart * 1000),
            fuente_fin_ms: Math.round(trimEnd * 1000),
            startSec: c.startSec || 0,
            trimStart,
            trimEnd,
            volumePoints: c.volumePoints || null,
            audio_url: c.audioUrl || null,
            storage_path: c.storagePath || null,
            stackOrder: c.stackOrder ?? orden,
            bpm_original: c.bpmOriginal ?? null,
            bpm_target: c.bpmTarget ?? null,
            beat_anchor_ms:
                c.beatAnchorSec != null ? Math.round(c.beatAnchorSec * 1000) : null,
            beat_grid_locked: c.beatGridLocked ? 1 : 0,
            beat_grid: c.proBeatGrid ? serializeProBeatGrid(c.proBeatGrid) : null,
            sync_ref_track_id: c.syncRefTrackId ?? null,
            sync_group_id: c.syncGroupId ?? null
        };
    });
}

/** Serializa todos los grafemas desde clips actuales + estado previo en Firestore. */
export function serializeGrafemasLocutorFromClips(
    clips,
    prevGrafemasLocutor = {},
    trackDefs = []
) {
    const root = JSON.parse(JSON.stringify(prevGrafemasLocutor || {}));

    trackDefs.forEach((def) => {
        if (!def.locutorId || !def.grafemaId) return;
        if (def.kind === 'mix') return;

        ensureGrafemasLocutorBranch(root, def.locutorId);
        const branch = root[def.locutorId];
        let grafema = branch.grafemas.find((g) => g.id === def.grafemaId);
        if (!grafema) {
            grafema = {
                id: def.grafemaId,
                tipo: def.grafemaId === PRINCIPAL_GRAFEMA_ID ? 'principal' : 'anadido',
                nombre: def.label,
                kind: def.kind,
                audio_url: null,
                trozos: []
            };
            branch.grafemas.push(grafema);
        }

        const trozos = clipsToTrozos(clips, def.id);
        if (trozos.length) {
            grafema.trozos = trozos;
            grafema.pergamino_inicio_ms = trozos[0].pergamino_inicio_ms;
            grafema.pergamino_fin_ms = trozos[trozos.length - 1].pergamino_fin_ms;
            const last = trozos[trozos.length - 1];
            grafema.fuente_fin_ms = last.fuente_fin_ms;
            branch.pergamino_extento_ms = Math.max(
                branch.pergamino_extento_ms || 0,
                grafema.pergamino_fin_ms
            );
        }
    });

    return root;
}

export function createAnadidoGrafema({
    locutorId,
    nombre,
    audioUrl = null,
    storagePath = null,
    creadoPorUid,
    creadoPorEmail,
    kind = 'mic',
    durationMs = 0
}) {
    const id = newGrafemaId();
    const durSec = durationMs / 1000;
    const base = {
        id,
        tipo: 'anadido',
        nombre: nombre || 'Espectrograma',
        kind,
        audio_url: audioUrl,
        storage_path: storagePath || null,
        creado_por_uid: creadoPorUid,
        creado_por_email: creadoPorEmail,
        creado_en: Date.now(),
        pergamino_inicio_ms: 0,
        pergamino_fin_ms: durationMs,
        fuente_inicio_ms: 0,
        fuente_fin_ms: durationMs,
        trozos: []
    };
    if (audioUrl && durationMs > 0) {
        base.trozos = [{
            id: newTrozoId(),
            orden: 0,
            pergamino_inicio_ms: 0,
            pergamino_fin_ms: durationMs,
            fuente_inicio_ms: 0,
            fuente_fin_ms: durationMs,
            startSec: 0,
            trimStart: 0,
            trimEnd: durSec || null,
            volumePoints: [{ t: 0, gain: 1 }, { t: 1, gain: 1 }]
        }];
    }
    return base;
}
