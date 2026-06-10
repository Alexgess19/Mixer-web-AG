/**
 * Rutas de almacenamiento por programa → carpeta de capítulo (nombre del locutor).
 * Estructura: programas/{id}/rutas/{carpeta}/locutores/{locutor}/… y …/master/mezcla.webm
 */
import { collectUpcomingOccurrences, getOccurrenceForDate } from './scheduleRoute.js';

export function slugifyCapituloNombre(text) {
    return (text || 'capitulo')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '')
        .slice(0, 80) || 'capitulo';
}

export function slugifyLocutorNombre(nombre, fallbackId = 'locutor') {
    const s = slugifyCapituloNombre(nombre || fallbackId);
    return s || 'locutor';
}

/** Base de la “ruta” (carpeta) del capítulo dentro del programa. */
export function getCapituloRutaBase(programId, folderSlug) {
    return `programas/${programId}/rutas/${folderSlug}`;
}

/** Proyectos personales del locutor (sin programa asignado aún). */
export function getTempProyectoRutaBase(ownerUid, folderSlug) {
    return `locutores/${ownerUid}/temporal/${folderSlug}`;
}

/**
 * @param {{ type: 'program', programId: string } | { type: 'temp', ownerUid: string }} scope
 */
export function getProyectoRutaBase(scope, folderSlug) {
    if (scope?.type === 'temp') {
        return getTempProyectoRutaBase(scope.ownerUid, folderSlug);
    }
    return getCapituloRutaBase(scope.programId, folderSlug);
}

export function getLocutorStemStoragePath(programId, folderSlug, locutorNombre, filename) {
    const locSlug = slugifyLocutorNombre(locutorNombre);
    return `${getCapituloRutaBase(programId, folderSlug)}/locutores/${locSlug}/${filename}`;
}

export function getMasterMezclaStoragePath(programId, folderSlug) {
    return `${getCapituloRutaBase(programId, folderSlug)}/master/mezcla.webm`;
}

/** Mezcla final publicada (generada en editor tras 50%+1 desde los extractos). */
export function getMasterPublishedMixPath(programId, folderSlug) {
    return `${getCapituloRutaBase(programId, folderSlug)}/master/mezcla_final.wav`;
}

/** Grafema añadido por un locutor (pergamino en su rama). */
export function getLocutorGrafemaStoragePath(programId, folderSlug, locutorNombre, grafemaId, filename) {
    const locSlug = slugifyLocutorNombre(locutorNombre);
    return `${getCapituloRutaBase(programId, folderSlug)}/locutores/${locSlug}/grafemas/${grafemaId}/${filename}`;
}

/** Grafema según alcance: programa o carpeta temporal del locutor. */
export function getLocutorGrafemaStoragePathForScope(scope, folderSlug, locutorNombre, grafemaId, filename) {
    const locSlug = slugifyLocutorNombre(locutorNombre);
    const base = getProyectoRutaBase(scope, folderSlug);
    return `${base}/locutores/${locSlug}/grafemas/${grafemaId}/${filename}`;
}

const DIAS_ES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/** Etiqueta legible de la próxima emisión del bloque en grilla. */
export function formatProximaEmisionLabel(program, now = new Date()) {
    if (!program) return '—';
    const ms = getNextProgramAirMs(program, now);
    if (ms == null) {
        if (program.inicio && program.fin) {
            return `Horario habitual: ${program.inicio} – ${program.fin} (sin fecha próxima en grilla)`;
        }
        return 'Sin horario definido en la grilla';
    }
    const d = new Date(ms);
    const dia = DIAS_ES[d.getDay()] || '';
    const hora = program.inicio || '—';
    return `${dia} ${formatDateDMY(d)} · ${hora}${program.fin ? ` – ${program.fin}` : ''}`;
}

/** ¿Hay al menos un extracto por locutor guardado? */
export function chapterHasStemTracks(cap) {
    const grafemas = cap?.grafemas_locutor;
    if (grafemas && Object.keys(grafemas).length) {
        return Object.values(grafemas).some((branch) => (branch.grafemas || []).some((g) => {
            if (g.audio_url) return true;
            return Array.isArray(g.trozos) && g.trozos.length > 0;
        }));
    }
    const pistas = cap?.audio_pistas || {};
    return Object.values(pistas).some((val) => {
        if (!val) return false;
        if (typeof val === 'string') return !!val;
        if (val.url) return true;
        return Array.isArray(val.segments) && val.segments.some((s) => s?.url);
    });
}

/** Ruta legada (compatibilidad con capítulos ya grabados). */
export function getLegacyCapituloBase(programId, capituloNumero) {
    return `programas/${programId}/grabaciones/cap_${capituloNumero}`;
}

export function formatDateDMY(dateInput) {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(d.getTime())) return '—';
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}-${mm}-${yyyy}`;
}

/** Próxima emisión del programa (ms desde epoch). */
export function getNextProgramAirMs(program, now = new Date()) {
    if (!program) return null;
    const upcoming = collectUpcomingOccurrences([program], now, 168);
    const next = upcoming.find((o) => o.startMs > now.getTime());
    if (next) return next.startMs;
    const today = getOccurrenceForDate(program, now);
    if (today && today.startMs > now.getTime()) return today.startMs;
    return null;
}

export function msUntilAir(program, now = new Date()) {
    const air = getNextProgramAirMs(program, now);
    if (air == null) return null;
    return Math.max(0, air - now.getTime());
}

export function formatCountdown(ms) {
    if (ms == null) return '—';
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
    return `${m}m ${String(s).padStart(2, '0')}s`;
}

/** Lista de capítulos anteriores para mostrar Cap. 1, 2, 3… */
export function buildRutasAnterioresLabel(capitulos = [], currentNumero) {
    const nums = capitulos
        .map((c) => Number(c.numero || 0))
        .filter((n) => n > 0 && n < Number(currentNumero))
        .sort((a, b) => a - b);
    if (!nums.length) return 'Sin capítulos anteriores en esta ruta.';
    return nums.map((n) => `Cap. ${n}`).join(' · ');
}
