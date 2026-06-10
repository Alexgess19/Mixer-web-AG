import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js';
import { getAuth, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js';
import {
    getFirestore, collection, getDocs, doc, getDoc, query, orderBy
} from 'https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js';
import {
    formatProgramScheduleLabel,
    isEmailAuthorizedForProgram,
    normalizeEmail
} from './scheduleRoute.js';

const firebaseConfig = {
    apiKey: 'AIzaSyAW1h7AEYIKegBM6qODoFNRSwSv8m8Tp7I',
    authDomain: 'radio-cola.firebaseapp.com',
    projectId: 'radio-cola',
    storageBucket: 'radio-cola.firebasestorage.app'
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const programListEl = document.getElementById('studio-program-list');
const chapterListEl = document.getElementById('studio-chapter-list');
const programsPanel = document.getElementById('studio-programs');
const chaptersPanel = document.getElementById('studio-chapters');
const chapterProgramTitle = document.getElementById('studio-chapter-program-title');

let myEmail = '';
let programs = [];
let selectedProgramId = null;

function estadoLabel(estado) {
    const map = {
        pendiente_edicion: ['Edición', 'studio-badge--edicion'],
        en_edicion: ['En edición', 'studio-badge--edicion'],
        votacion: ['Votación', 'studio-badge--votacion'],
        publicado: ['Publicado', 'studio-badge--publicado']
    };
    return map[estado] || ['Grabado', 'studio-badge--edicion'];
}

async function loadPrograms() {
    const snap = await getDocs(collection(db, 'programas'));
    programs = [];
    snap.forEach((d) => {
        const data = { id: d.id, ...d.data() };
        if (isEmailAuthorizedForProgram(data, myEmail)) programs.push(data);
    });
    programs.sort((a, b) => {
        const ta = a.inicio || '';
        const tb = b.inicio || '';
        return ta.localeCompare(tb) || (a.titulo || '').localeCompare(b.titulo || '');
    });
    renderPrograms();
}

function renderPrograms() {
    programListEl.innerHTML = '';
    if (!programs.length) {
        programListEl.innerHTML = '<p class="studio-hint">No tienes programas asignados en la grilla.</p>';
        return;
    }
    programs.forEach((p) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'studio-card';
        const label = formatProgramScheduleLabel(p);
        btn.innerHTML = `
            <div class="studio-card__title">${label}</div>
            <div class="studio-card__meta">${(p.locutores_autorizados || []).length} locutor(es) · carpeta propia en Firebase</div>`;
        btn.addEventListener('click', () => openChapters(p.id));
        programListEl.appendChild(btn);
    });
}

async function openChapters(programId) {
    selectedProgramId = programId;
    const prog = programs.find((p) => p.id === programId);
    chapterProgramTitle.textContent = formatProgramScheduleLabel(prog) || programId;
    programsPanel.hidden = true;
    chaptersPanel.hidden = false;
    chapterListEl.innerHTML = '<p class="studio-hint">Cargando capítulos…</p>';

    const capSnap = await getDocs(collection(db, 'programas', programId, 'capitulos'));
    chapterListEl.innerHTML = '';
    if (capSnap.empty) {
        chapterListEl.innerHTML = '<p class="studio-hint">Aún no hay capítulos grabados.</p>';
        return;
    }
    const caps = [];
    capSnap.forEach((d) => caps.push({ id: d.id, ...d.data() }));
    caps.sort((a, b) => (b.numero || 0) - (a.numero || 0));
    caps.forEach((c) => {
        const [label, cls] = estadoLabel(c.estado || 'pendiente_edicion');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'studio-card';
        btn.innerHTML = `
            <div class="studio-card__title">
                ${c.nombre || `Capítulo ${c.numero}`}
                <span class="studio-badge ${cls}">${label}</span>
            </div>
            <div class="studio-card__meta">
                Cap. ${c.numero || '—'} · ${c.ruta_carpeta ? `rutas/${c.ruta_carpeta}` : `cap_${c.numero}`}
                · ${c.modo_grabacion === 'vivo' ? 'En vivo' : 'Pre-grabación'}
                · ${c.duracion_ms ? Math.round(c.duracion_ms / 60000) + ' min' : '—'}
            </div>`;
        btn.addEventListener('click', () => {
            window.location.href = `editor.html?program=${encodeURIComponent(programId)}&cap=${encodeURIComponent(c.id)}`;
        });
        chapterListEl.appendChild(btn);
    });
}

document.getElementById('studio-back-programs')?.addEventListener('click', () => {
    chaptersPanel.hidden = true;
    programsPanel.hidden = false;
});

onAuthStateChanged(auth, (user) => {
    if (!user) {
        window.location.href = 'index.html';
        return;
    }
    myEmail = normalizeEmail(user.email);
    loadPrograms();
});
