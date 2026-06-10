/**
 * Utilidades de grilla en ruta 24h (compartidas por Admin, Index y Transmisor).
 */

export const LOCUTOR_PRESHOW_MIN = 15;

export function timeToMinutes(timeStr) {
    if (!timeStr || typeof timeStr !== 'string') return 0;
    const [h, m] = timeStr.split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
}

export function formatDateYMD(date) {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

export function getProgramWeekdays(prog) {
    return (prog.dias_especificos || []).map((d) => Number(d));
}

/** ¿El programa tiene emisión en esta fecha calendario? */
export function isProgramOnCalendarDate(prog, date) {
    const day = date.getDay();
    const ymd = formatDateYMD(date);
    const rec = prog.recurrencia || 'weekly';
    const days = getProgramWeekdays(prog);

    if (rec === 'once') return (prog.fecha || '') === ymd;
    if (rec === 'specific') return days.length > 0 && days.includes(day);
    if (rec === 'weekly' || rec === 'interval') {
        if (days.length > 0) return days.includes(day);
        return true;
    }
    if (days.length > 0) return days.includes(day);
    return true;
}

export function getProgramTimeBounds(prog) {
    const startMin = timeToMinutes(prog.inicio);
    let endMin = prog.fin === '00:00' || prog.fin === '24:00' ? 1440 : timeToMinutes(prog.fin);
    const crossesMidnight = endMin <= startMin && endMin !== 0;
    return { startMin, endMin, crossesMidnight };
}

/**
 * Ocurrencia concreta: inicio/fin absolutos en ms.
 */
export function getOccurrenceForDate(prog, date) {
    if (!isProgramOnCalendarDate(prog, date)) return null;
    const { startMin, endMin, crossesMidnight } = getProgramTimeBounds(prog);
    const start = new Date(date);
    start.setHours(0, 0, 0, 0);
    start.setMinutes(startMin);

    const end = new Date(date);
    end.setHours(0, 0, 0, 0);
    if (crossesMidnight) {
        end.setDate(end.getDate() + 1);
        end.setMinutes(endMin);
    } else {
        end.setMinutes(endMin);
    }
    if (end <= start) return null;
    return { startMs: start.getTime(), endMs: end.getTime(), start, end };
}

/** Todas las ocurrencias en las próximas `hoursAhead` horas. */
export function collectUpcomingOccurrences(programs, now = new Date(), hoursAhead = 36) {
    const list = [];
    const horizon = now.getTime() + hoursAhead * 60 * 60 * 1000;

    for (let dayOffset = 0; dayOffset <= 2; dayOffset++) {
        const date = new Date(now);
        date.setHours(0, 0, 0, 0);
        date.setDate(date.getDate() + dayOffset);

        programs.forEach((prog) => {
            const id = prog.id;
            const occ = getOccurrenceForDate(prog, date);
            if (!occ) return;
            if (occ.endMs <= now.getTime()) return;
            if (occ.startMs > horizon) return;
            list.push({
                id,
                prog,
                ...occ
            });
        });
    }

    list.sort((a, b) => a.startMs - b.startMs);
    return list;
}

/** Programa que suena AHORA en la emisora (por horario). */
export function getStationOnAirOccurrence(programs, now = new Date()) {
    const occs = collectUpcomingOccurrences(programs, now, 48);
    return occs.find((o) => now.getTime() >= o.startMs && now.getTime() < o.endMs) || null;
}

/** Clave única de una emisión (mismo título puede ser otro documento u otro horario). */
export function getOccurrenceKey(occ) {
    if (!occ) return '';
    return `${occ.id}_${occ.startMs}`;
}

/** Próxima ocurrencia distinta que aún no empezó (no la misma emisión en curso). */
export function getStationNextOccurrence(programs, now = new Date(), excludeOccurrence = null) {
    const occs = collectUpcomingOccurrences(programs, now, 48);
    const excludeKey = excludeOccurrence ? getOccurrenceKey(excludeOccurrence) : null;
    return (
        occs.find((o) => {
            if (o.startMs <= now.getTime()) return false;
            if (excludeKey && getOccurrenceKey(o) === excludeKey) return false;
            return true;
        }) || null
    );
}

/** Etiqueta con horario para distinguir programas con el mismo nombre. */
export function formatProgramScheduleLabel(prog) {
    if (!prog) return 'Programa';
    const title = prog.titulo || prog.id || 'Programa';
    if (prog.inicio && prog.fin) return `${title} (${prog.inicio} – ${prog.fin})`;
    if (prog.inicio) return `${title} (${prog.inicio})`;
    return title;
}

export function isInPreShowWindow(now, occurrence) {
    if (!occurrence) return false;
    const preStart = occurrence.startMs - LOCUTOR_PRESHOW_MIN * 60 * 1000;
    return now.getTime() >= preStart && now.getTime() < occurrence.startMs;
}

export function normalizeEmail(email) {
    return (email || '').trim().toLowerCase();
}

export function isEmailAuthorizedForProgram(prog, email) {
    const target = normalizeEmail(email);
    if (!target) return false;
    return (prog.locutores_autorizados || []).some((l) => {
        const locEmail = normalizeEmail(l.email || l.correo);
        return locEmail && locEmail === target;
    });
}

/** Ocurrencias del locutor (autorizado) en las próximas horas. */
export function getLocutorOccurrences(programs, email, now = new Date()) {
    return collectUpcomingOccurrences(programs, now, 48).filter((o) =>
        isEmailAuthorizedForProgram(o.prog, email)
    );
}

/**
 * ¿Puede transmitir ahora?
 * - En bloque en vivo de algún programa → sí (aunque entre en pre-show del siguiente).
 * - Solo en pre-show sin bloque en vivo → no.
 */
export function canLocutorTransmitNow(programs, email, now = new Date()) {
    const mine = getLocutorOccurrences(programs, email, now);
    const inLive = mine.some(
        (o) => now.getTime() >= o.startMs && now.getTime() < o.endMs
    );
    if (inLive) return true;
    return false;
}

/** Programa cuyo capítulo debe mostrarse/editarse. */
export function getChapterTargetOccurrence(programs, now = new Date()) {
    const onAir = getStationOnAirOccurrence(programs, now);
    const next = getStationNextOccurrence(programs, now, onAir);

    if (next && isInPreShowWindow(now, next)) {
        return { occurrence: next, mode: 'next', onAir, next };
    }
    if (onAir) {
        return { occurrence: onAir, mode: 'live', onAir, next };
    }
    if (next) {
        return { occurrence: next, mode: 'next', onAir: null, next };
    }
    return { occurrence: null, mode: 'idle', onAir: null, next: null };
}

/**
 * Sala de transmisión y formulario de capítulo según el locutor (no la grilla global).
 * - Solo próximo (pre-show): sala y capítulo del próximo.
 * - Solo en vivo: sala y capítulo del bloque actual.
 * - Ambos (solapamiento): sala del bloque en vivo; capítulo del próximo hasta el corte.
 */
export function getLocutorChapterContext(programs, email, now = new Date()) {
    const mine = getLocutorOccurrences(programs, email, now);
    const liveMine = mine.find(
        (o) => now.getTime() >= o.startMs && now.getTime() < o.endMs
    );
    const nextWaiting = mine.find((o) => {
        if (!isInPreShowWindow(now, o) || now.getTime() >= o.startMs) return false;
        if (liveMine && o.id === liveMine.id) return false;
        return true;
    });

    let broadcastProgramId = null;
    let editProgramId = null;
    let phase = 'idle';

    if (liveMine && nextWaiting) {
        broadcastProgramId = liveMine.id;
        editProgramId = nextWaiting.id;
        phase = 'transition';
    } else if (liveMine) {
        broadcastProgramId = liveMine.id;
        editProgramId = liveMine.id;
        phase = 'live';
    } else if (nextWaiting) {
        broadcastProgramId = nextWaiting.id;
        editProgramId = nextWaiting.id;
        phase = 'pre_show';
    }

    return {
        phase,
        broadcastProgramId,
        editProgramId,
        liveMine,
        nextWaiting
    };
}

export function getLocutorStudioState(programs, email, now = new Date()) {
    const station = getChapterTargetOccurrence(programs, now);
    const mine = getLocutorOccurrences(programs, email, now);
    const canTransmit = canLocutorTransmitNow(programs, email, now);
    const liveMine = mine.find(
        (o) => now.getTime() >= o.startMs && now.getTime() < o.endMs
    );
    const waitingNext = mine.find((o) => {
        if (!isInPreShowWindow(now, o) || now.getTime() >= o.startMs) return false;
        if (liveMine && o.id === liveMine.id) return false;
        return true;
    });

    return {
        ...station,
        canTransmit,
        waitingNext,
        liveMine,
        myOccurrences: mine
    };
}

/**
 * Orden tipo ruta 24h: al aire primero, luego pendientes, luego pasados recientes.
 */
export function buildRouteOrderedPrograms(programs, now = new Date()) {
    const occs = collectUpcomingOccurrences(programs, now, 48);
    const past = [];
    const onAir = [];
    const upcoming = [];

    occs.forEach((item) => {
        const entry = {
            ...item.prog,
            id: item.id,
            _occStart: item.start,
            _occEnd: item.end,
            _occStartMs: item.startMs,
            _occEndMs: item.endMs
        };
        if (now.getTime() >= item.startMs && now.getTime() < item.endMs) {
            onAir.push(entry);
        } else if (item.startMs > now.getTime()) {
            upcoming.push(entry);
        }
    });

    // Pasados de hoy (últimas 6 h) para contexto
    for (let dayOffset = 0; dayOffset <= 1; dayOffset++) {
        const date = new Date(now);
        date.setDate(date.getDate() - dayOffset);
        date.setHours(0, 0, 0, 0);
        programs.forEach((prog) => {
            const occ = getOccurrenceForDate(prog, date);
            if (!occ || occ.endMs > now.getTime()) return;
            if (now.getTime() - occ.endMs > 6 * 60 * 60 * 1000) return;
            past.push({
                ...prog,
                id: prog.id,
                _occStart: occ.start,
                _occEnd: occ.end,
                _occStartMs: occ.startMs,
                _occEndMs: occ.endMs,
                _isPast: true
            });
        });
    }

    past.sort((a, b) => b._occStartMs - a._occStartMs);
    onAir.sort((a, b) => a._occStartMs - b._occStartMs);
    upcoming.sort((a, b) => a._occStartMs - b._occStartMs);

    return [...onAir, ...upcoming, ...past];
}

export function formatOccurrenceTimeRange(entry) {
    const fmt = (d) => d.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false });
    if (!entry._occStart || !entry._occEnd) {
        return `${entry.inicio || ''} – ${entry.fin || ''}`;
    }
    const dayLabel = entry._occStart.toDateString() !== new Date().toDateString()
        ? entry._occStart.toLocaleDateString('es-CL', { weekday: 'short', day: 'numeric', month: 'short' }) + ' · '
        : '';
    return `${dayLabel}${fmt(entry._occStart)} – ${fmt(entry._occEnd)}`;
}
