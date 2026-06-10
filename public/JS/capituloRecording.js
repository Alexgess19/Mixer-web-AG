/**
 * Marcas de tiempo y metadatos de capítulo para el editor.
 */
export function buildAudioMarcas(recStartTime, publishedMessages = [], extra = []) {
    const base = Number(recStartTime) || Date.now();
    const marks = [];

    publishedMessages.forEach((m) => {
        if (m.inicio_ms == null) return;
        marks.push({
            ms: Math.max(0, m.inicio_ms - base),
            tipo: 'mensaje',
            label: (m.text || m.texto || '').slice(0, 80),
            duracion_ms: m.duracion_ms || null
        });
    });

    extra.forEach((e) => {
        if (e?.ms == null) return;
        marks.push({
            ms: Math.max(0, e.ms - base),
            tipo: e.tipo || 'evento',
            label: e.label || '',
            sourceId: e.sourceId || null
        });
    });

    marks.sort((a, b) => a.ms - b.ms);
    return marks;
}

export function defaultCapituloNombreFromProgram(programTitle, chapterNumber) {
    const title = (programTitle || 'Programa').trim();
    return `${title}, Capítulo ${chapterNumber}`;
}

export function chapterNeedsPreShowSetup({ amIInNextProgram, inPreShow, capituloNombre, portadaUrl, portadaFile, desc }) {
    if (!amIInNextProgram && !inPreShow) return false;
    const hasName = !!(capituloNombre || '').trim();
    const hasDesc = !!(desc || '').trim();
    const hasImage = !!(portadaUrl || portadaFile);
    return !(hasName && hasDesc && hasImage);
}

export function votesRequired(totalLocutores) {
    return Math.floor(Number(totalLocutores) / 2) + 1;
}

export function countApprovalVotes(votos = {}, locutorEmails = []) {
    const emails = locutorEmails.map((e) => (e || '').trim().toLowerCase()).filter(Boolean);
    let si = 0;
    emails.forEach((email) => {
        if (votos[email] === 'si') si++;
    });
    return { si, required: votesRequired(emails.length), total: emails.length };
}
