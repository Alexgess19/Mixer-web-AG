/**
 * Utilidades para reproducir grabaciones desde la grilla de programación.
 * Dado un programa, día y bloque horario, encuentra la grabación correspondiente
 * y calcula el offset de reproducción.
 */

export function parseFechaEmision(raw) {
    if (!raw) return new Date(0);
    if (typeof raw.toDate === 'function') return raw.toDate();
    if (raw.seconds) return new Date(raw.seconds * 1000);
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? new Date(0) : d;
}

export function blockStartDate(dayVal, blockInicio, getDateForDayOfWeek) {
    const base = getDateForDayOfWeek(dayVal);
    const [h, m] = blockInicio.split(':').map(Number);
    base.setHours(h, m, 0, 0);
    return base;
}

/**
 * Encuentra la grabación que cubre un instante dado para un programa.
 * @returns {{ rec: object, startTimeSec: number } | null}
 */
export function findRecordingForMoment(recordings, programId, moment) {
    const momentMs = moment.getTime();
    const candidates = recordings.filter((r) => {
        if ((r.programa_id || '').toLowerCase() !== (programId || '').toLowerCase()) return false;
        if (!r.audio_url) return false;
        const start = parseFechaEmision(r.fecha_emision).getTime();
        const end = start + (r.duracion_ms || 0);
        return start <= momentMs && momentMs < end;
    });

    if (!candidates.length) {
        // Fallback: grabación más cercana anterior al momento
        const prior = recordings
            .filter((r) => {
                if ((r.programa_id || '').toLowerCase() !== (programId || '').toLowerCase()) return false;
                return r.audio_url && parseFechaEmision(r.fecha_emision).getTime() <= momentMs;
            })
            .sort((a, b) => parseFechaEmision(b.fecha_emision) - parseFechaEmision(a.fecha_emision));
        if (!prior.length) return null;
        const rec = prior[0];
        const start = parseFechaEmision(rec.fecha_emision).getTime();
        const offsetSec = Math.max(0, (momentMs - start) / 1000);
        const maxSec = (rec.duracion_ms || 0) / 1000;
        return { rec, startTimeSec: Math.min(offsetSec, maxSec > 0 ? maxSec - 1 : offsetSec) };
    }

    // Preferir la grabación cuyo inicio esté más cerca del momento
    candidates.sort((a, b) => {
        const da = Math.abs(parseFechaEmision(a.fecha_emision).getTime() - momentMs);
        const db = Math.abs(parseFechaEmision(b.fecha_emision).getTime() - momentMs);
        return da - db;
    });

    const rec = candidates[0];
    const start = parseFechaEmision(rec.fecha_emision).getTime();
    const offsetSec = Math.max(0, (momentMs - start) / 1000);
    return { rec, startTimeSec: offsetSec };
}

export function formatLocutoresDisplay(rec) {
    if (Array.isArray(rec.locutores_activos) && rec.locutores_activos.length) {
        return rec.locutores_activos.map((l) => l.nombre).filter(Boolean).join(', ');
    }
    return rec.locutor_nombre || '';
}

export function buildVodPayloadFromRecording(rec, startTimeSec = 0) {
    const prog = rec.programa_label
        || (rec.programa_horario
            ? `${rec.programa_titulo || rec.programa_id} (${rec.programa_horario})`
            : (rec.programa_titulo || rec.programa_id || 'Programa'));
    let title = prog;
    if (rec.capitulo_numero != null && rec.capitulo_nombre) {
        title = `${prog} — Cap. ${rec.capitulo_numero}: ${rec.capitulo_nombre}`;
    }

    return {
        src: rec.audio_url,
        title,
        recId: rec.id,
        durationMs: rec.duracion_ms || 0,
        startTime: startTimeSec,
        programId: rec.programa_id || '',
        programTitle: rec.programa_titulo || '',
        capituloNombre: rec.capitulo_nombre || '',
        capituloDescripcion: rec.capitulo_descripcion || '',
        imagenUrl: rec.imagen_url || '',
        locutoresDisplay: formatLocutoresDisplay(rec),
        locutoresActivos: rec.locutores_activos || [],
        mensajesFront: rec.mensajes_front || [],
        playbackKind: 'archive',
        programaHorario: rec.programa_horario || ''
    };
}

export function getMessageAtOffset(mensajesFront, offsetMs) {
    if (!Array.isArray(mensajesFront) || !mensajesFront.length) return null;
    for (let i = mensajesFront.length - 1; i >= 0; i--) {
        const m = mensajesFront[i];
        const start = m.inicio_ms ?? 0;
        const end = start + (m.duracion_ms ?? 0);
        if (m.permanente || !m.duracion_ms) {
            if (offsetMs >= start) return m;
        } else if (offsetMs >= start && offsetMs < end) {
            return m;
        }
    }
    return null;
}

export function isBlockInFuture(dayVal, blockInicio, todayDayVal, currentMinutes, getDateForDayOfWeek) {
    const blockDate = blockStartDate(dayVal, blockInicio, getDateForDayOfWeek);
    if (dayVal !== todayDayVal) {
        const todayDate = getDateForDayOfWeek(todayDayVal);
        todayDate.setHours(0, 0, 0, 0);
        const blockDay = new Date(blockDate);
        blockDay.setHours(0, 0, 0, 0);
        return blockDay > todayDate;
    }
    const [h, m] = blockInicio.split(':').map(Number);
    const blockMin = h * 60 + m;
    return blockMin > currentMinutes;
}
