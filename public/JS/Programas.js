import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import {
    getFirestore,
    collection,
    query,
    orderBy,
    limit,
    getDocs
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import {
    initSharedPlayer,
    playVod,
    getPlayingRecId,
    getVodMeta
} from './sharedPlayer.js';
import { buildVodPayloadFromRecording } from './schedulePlayback.js';

const firebaseConfig = {
    apiKey: "AIzaSyAW1h7AEYIKegBM6qODoFNRSwSv8m8Tp7I",
    authDomain: "radio-cola.firebaseapp.com",
    databaseURL: "https://radio-cola-default-rtdb.firebaseio.com",
    projectId: "radio-cola",
    storageBucket: "radio-cola.firebasestorage.app",
    messagingSenderId: "1071959385660",
    appId: "1:1071959385660:web:9919569ec3e2d57e1e8539",
    measurementId: "G-ZK21FLBX3R"
};

let db = null;
try {
    const app = initializeApp(firebaseConfig);
    db = getFirestore(app);
} catch (err) {
    console.error("Error al inicializar Firebase:", err);
}

let programsSearchInput = null;
let programsRecordingsList = null;

let detailOverlay = null;
let detailCloseBtn = null;
let detailProgramArt = null;
let detailProgramTitle = null;
let detailProgramCount = null;
let detailProgramLatest = null;
let detailChaptersList = null;

let allRecordings = [];
let programGroups = [];
let openProgramGroup = null;
let currentlyPlayingRecId = null;

function parseFechaEmision(raw) {
    if (!raw) return new Date(0);
    if (typeof raw.toDate === 'function') return raw.toDate();
    if (raw.seconds) return new Date(raw.seconds * 1000);
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? new Date(0) : d;
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function formatEmissionDate(date) {
    return date.toLocaleDateString('es', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric'
    });
}

function formatRelativeEmission(date) {
    const now = Date.now();
    const diff = now - date.getTime();
    const days = Math.floor(diff / 86400000);
    if (days < 0) return 'Próximamente';
    if (days === 0) return 'Hoy';
    if (days === 1) return 'Ayer';
    if (days < 7) return `Hace ${days} días`;
    if (days < 30) return `Hace ${Math.floor(days / 7)} sem.`;
    if (days < 365) return `Hace ${Math.floor(days / 30)} meses`;
    return formatEmissionDate(date);
}

function getRecordingTitle(rec) {
    const prog = rec.programa_label
        || (rec.programa_horario
            ? `${rec.programa_titulo || rec.programa_id} (${rec.programa_horario})`
            : (rec.programa_titulo || rec.programa_id || 'Programa'));
    if (rec.capitulo_numero != null && rec.capitulo_nombre) {
        return `${prog} — Cap. ${rec.capitulo_numero}: ${rec.capitulo_nombre}`;
    }
    return `${prog} — ${formatEmissionDate(parseFechaEmision(rec.fecha_emision))}`;
}

function updateChaptersPlayingState() {
    const audioEl = document.getElementById('panel-audio-element');
    currentlyPlayingRecId = getPlayingRecId();
    document.querySelectorAll('.chapter-row').forEach((el) => {
        const isPlaying = el.dataset.id === currentlyPlayingRecId && audioEl && !audioEl.paused;
        el.classList.toggle('is-playing', isPlaying);
        el.setAttribute('aria-current', isPlaying ? 'true' : 'false');
    });
}

function playRecording(rec) {
    if (!rec.audio_url) return;

    currentlyPlayingRecId = rec.id;
    playVod(buildVodPayloadFromRecording(rec, 0));
    updateChaptersPlayingState();

    detailChaptersList?.querySelector(`[data-id="${rec.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function tryOpenPlayingProgramModal() {
    const meta = getVodMeta();
    if (!meta?.programId || !programGroups.length) return;
    const group = programGroups.find((g) => g.id === meta.programId);
    if (group) openProgramDetail(group);
}

function buildProgramGroups(recordings) {
    const grouped = recordings.reduce((acc, rec) => {
        const pid = rec.programa_id || 'desconocido';
        if (!acc[pid]) {
            acc[pid] = {
                id: pid,
                titulo: rec.programa_label
                    || (rec.programa_horario
                        ? `${rec.programa_titulo || pid} (${rec.programa_horario})`
                        : (rec.programa_titulo || pid)),
                grabaciones: []
            };
        }
        acc[pid].grabaciones.push(rec);
        return acc;
    }, {});

    return Object.values(grouped)
        .map((group) => {
            group.grabaciones.sort(
                (a, b) => parseFechaEmision(b.fecha_emision) - parseFechaEmision(a.fecha_emision)
            );
            group.latestEmission = group.grabaciones.length
                ? parseFechaEmision(group.grabaciones[0].fecha_emision)
                : new Date(0);
            group.oldestEmission = group.grabaciones.length
                ? parseFechaEmision(group.grabaciones[group.grabaciones.length - 1].fecha_emision)
                : new Date(0);
            return group;
        })
        .sort((a, b) => b.latestEmission - a.latestEmission);
}

function getProgramArtUrl(group) {
    const recWithImg = group.grabaciones.find((r) => r.imagen_url);
    return recWithImg?.imagen_url || null;
}

function renderProgramCard(group) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'program-row';
    card.setAttribute('aria-label', `Abrir capítulos de ${group.titulo}`);

    const artUrl = getProgramArtUrl(group);
    const initial = group.titulo.charAt(0).toUpperCase();
    const latest = group.latestEmission;
    const count = group.grabaciones.length;

    card.innerHTML = `
        <div class="program-row__art">
            ${artUrl
        ? `<img src="${escapeHtml(artUrl)}" alt="" loading="lazy">`
        : `<span class="program-row__initial">${escapeHtml(initial)}</span>`}
        </div>
        <div class="program-row__content">
            <div class="program-row__top">
                <h2 class="program-row__title">${escapeHtml(group.titulo)}</h2>
                <span class="program-row__badge">${escapeHtml(formatRelativeEmission(latest))}</span>
            </div>
            <p class="program-row__meta">
                <span>Última emisión: ${escapeHtml(formatEmissionDate(latest))}</span>
                <span class="program-row__dot" aria-hidden="true">·</span>
                <span>${count} capítulo${count === 1 ? '' : 's'}</span>
            </p>
        </div>
        <svg class="program-row__chevron" width="20" height="20" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true">
            <polyline points="9 18 15 12 9 6" />
        </svg>
    `;

    card.addEventListener('click', () => openProgramDetail(group));
    return card;
}

function openProgramModal() {
    if (!detailOverlay) return;
    detailOverlay.hidden = false;
    detailOverlay.setAttribute('aria-hidden', 'false');
    document.body.classList.add('modal-open');
}

function closeProgramModal() {
    if (!detailOverlay) return;
    detailOverlay.hidden = true;
    detailOverlay.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('modal-open');
    openProgramGroup = null;
}

function openProgramDetail(group) {
    openProgramGroup = group;
    const artUrl = getProgramArtUrl(group);
    const initial = group.titulo.charAt(0).toUpperCase();

    if (detailProgramArt) {
        detailProgramArt.innerHTML = artUrl
            ? `<img src="${escapeHtml(artUrl)}" alt="">`
            : `<span>${escapeHtml(initial)}</span>`;
    }

    if (detailProgramTitle) detailProgramTitle.textContent = group.titulo;
    if (detailProgramCount) {
        const n = group.grabaciones.length;
        detailProgramCount.textContent = `${n} capítulo${n === 1 ? '' : 's'} grabado${n === 1 ? '' : 's'}`;
    }
    if (detailProgramLatest) {
        detailProgramLatest.textContent = `Más reciente: ${formatEmissionDate(group.latestEmission)}`;
    }

    renderChaptersList(group);
    openProgramModal();
}

function renderChaptersList(group) {
    if (!detailChaptersList) return;
    detailChaptersList.innerHTML = '';

    if (!group.grabaciones.length) {
        detailChaptersList.innerHTML = '<p class="chapters-empty">Este programa aún no tiene capítulos publicados.</p>';
        return;
    }

    group.grabaciones.forEach((rec) => {
        const d = parseFechaEmision(rec.fecha_emision);
        const minStr = Math.max(1, Math.round((rec.duracion_ms || 0) / 60000));
        const audioEl = document.getElementById('panel-audio-element');
        const isPlaying = currentlyPlayingRecId === rec.id && audioEl && !audioEl.paused;
        const artUrl = rec.imagen_url;

        const row = document.createElement('button');
        row.type = 'button';
        row.className = `chapter-row${isPlaying ? ' is-playing' : ''}`;
        row.dataset.id = rec.id;
        row.setAttribute('role', 'listitem');
        row.setAttribute('aria-current', isPlaying ? 'true' : 'false');

        row.innerHTML = `
            <div class="chapter-row__art">
                ${artUrl
            ? `<img src="${escapeHtml(artUrl)}" alt="" loading="lazy">`
            : '<span class="chapter-row__art-ph" aria-hidden="true">▶</span>'}
            </div>
            <div class="chapter-row__body">
                <span class="chapter-row__num">Capítulo ${rec.capitulo_numero != null ? rec.capitulo_numero : '—'}</span>
                <span class="chapter-row__name">${escapeHtml(rec.capitulo_nombre || 'Sin título')}</span>
                ${rec.capitulo_descripcion
            ? `<span class="chapter-row__desc">${escapeHtml(rec.capitulo_descripcion)}</span>`
            : ''}
                <span class="chapter-row__meta">${escapeHtml(formatEmissionDate(d))} · ${minStr} min</span>
            </div>
            <span class="chapter-row__play" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
            </span>
        `;

        row.addEventListener('click', () => playRecording(rec));
        detailChaptersList.appendChild(row);
    });
}

function renderRecordingsList(recordingsToRender) {
    if (!programsRecordingsList) return;
    programsRecordingsList.innerHTML = '';

    programGroups = buildProgramGroups(recordingsToRender);

    if (programGroups.length === 0) {
        programsRecordingsList.innerHTML = '<div class="programs-empty">No se encontraron programas con grabaciones.</div>';
        return;
    }

    programGroups.forEach((group) => {
        programsRecordingsList.appendChild(renderProgramCard(group));
    });

    if (openProgramGroup) {
        const refreshed = programGroups.find((g) => g.id === openProgramGroup.id);
        if (refreshed) {
            openProgramGroup = refreshed;
            renderChaptersList(refreshed);
        } else {
            closeProgramModal();
        }
    }
}

async function loadRecordings() {
    if (!db) {
        programsRecordingsList.innerHTML = '<div class="programs-error">No se pudo conectar con la base de datos.</div>';
        return;
    }

    programsRecordingsList.innerHTML = '<div class="programs-loading">Cargando programas y grabaciones…</div>';

    try {
        const q = query(
            collection(db, 'grabaciones'),
            orderBy('fecha_emision', 'desc'),
            limit(200)
        );
        const snapshot = await getDocs(q);

        allRecordings = [];
        const nowMs = Date.now();
        snapshot.forEach((docSnap) => {
            const data = docSnap.data();
            const visible = data.visible_desde_ms;
            if (visible != null && Number(visible) > nowMs) return;
            data.id = docSnap.id;
            allRecordings.push(data);
        });

        renderRecordingsList(allRecordings);
        tryOpenPlayingProgramModal();
    } catch (e) {
        console.error('Error al cargar grabaciones:', e);
        programsRecordingsList.innerHTML = '<div class="programs-error">Error al cargar programas y grabaciones.</div>';
    }
}

function filterRecordings() {
    const queryStr = (programsSearchInput?.value || '').trim().toLowerCase();

    if (!queryStr) {
        renderRecordingsList(allRecordings);
        return;
    }

    const filtered = allRecordings.filter((rec) => {
        return (rec.programa_titulo && rec.programa_titulo.toLowerCase().includes(queryStr))
            || (rec.capitulo_nombre && rec.capitulo_nombre.toLowerCase().includes(queryStr))
            || (rec.capitulo_descripcion && rec.capitulo_descripcion.toLowerCase().includes(queryStr))
            || (rec.locutor_nombre && rec.locutor_nombre.toLowerCase().includes(queryStr));
    });

    renderRecordingsList(filtered);
}

function bindDOM() {
    programsSearchInput = document.getElementById('programs-search-input');
    programsRecordingsList = document.getElementById('programs-recordings-list');

    detailOverlay = document.getElementById('program-detail-overlay');
    detailCloseBtn = document.getElementById('program-detail-close');
    detailProgramArt = document.getElementById('detail-program-art');
    detailProgramTitle = document.getElementById('detail-program-title');
    detailProgramCount = document.getElementById('detail-program-count');
    detailProgramLatest = document.getElementById('detail-program-latest');
    detailChaptersList = document.getElementById('detail-chapters-list');
}

function initProgramas() {
    bindDOM();
    if (!programsRecordingsList) return; // Not on the Programas page

    if (detailCloseBtn) {
        detailCloseBtn.addEventListener('click', closeProgramModal);
    }

    detailOverlay?.querySelectorAll('[data-close-modal]').forEach((el) => {
        el.addEventListener('click', closeProgramModal);
    });

    if (programsSearchInput) {
        programsSearchInput.addEventListener('input', filterRecordings);
    }

    initSharedPlayer({ page: 'programas' });
    currentlyPlayingRecId = getPlayingRecId();
    updateChaptersPlayingState();
    loadRecordings();
}

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && detailOverlay && !detailOverlay.hidden) {
        closeProgramModal();
    }
});

window.addEventListener('radio-cola-player-change', updateChaptersPlayingState);

window.addEventListener('spa:page-loaded', (e) => {
    if (e.detail.url.includes('programas.html')) {
        initProgramas();
    }
});

initProgramas();
