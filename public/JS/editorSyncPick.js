/**
 * Panel lateral: elegir pista de referencia y sincronizar el resto.
 */

/** @typedef {object} SyncTrackDetail
 * @property {string} label
 * @property {number | null} bpmOriginal
 * @property {number | null} workBpm
 * @property {boolean} hasPlayheadClip
 * @property {number} segmentCount
 * @property {Array<{ label: string, range: string, bpm: string }>} segments
 */

/** @typedef {object} SyncPanelHost
 * @property {() => Array<{ id: string, label: string }>} getSelectedTracks
 * @property {(trackId: string) => SyncTrackDetail} getTrackDetail
 * @property {(trackId: string, refTrackId: string, atSec: number) => { label: string }} getTargetStatusLabel
 * @property {(refTrackId: string, targetTrackIds: string[]) => Promise<boolean>} applySync
 * @property {() => number} getPlayheadSec
 * @property {(sec: number) => string} formatTime
 * @property {(msg: string) => void} setStatus
 * @property {() => void} [onDismiss]
 */

/** @type {SyncPanelHost | null} */
let host = null;

function $(id) {
    return document.getElementById(id);
}

function ensurePanel() {
    if ($('grafema-sync-panel')) return;
    const wrap = document.createElement('div');
    wrap.innerHTML = `
<div id="grafema-sync-panel" class="grafema-sync-panel" hidden aria-hidden="true">
    <div class="grafema-sync-panel__backdrop" data-action="sync-panel-close"></div>
    <aside class="grafema-sync-panel__drawer" role="dialog" aria-labelledby="grafema-sync-panel-title">
        <header class="grafema-sync-panel__head">
            <h2 id="grafema-sync-panel-title">Sincronización</h2>
            <p class="grafema-sync-panel__subtitle">Adaptar el resto al tempo y tiempo de una pista</p>
            <button type="button" class="grafema-sync-panel__close" data-action="sync-panel-close" aria-label="Cerrar">×</button>
        </header>
        <div class="grafema-sync-panel__body">
            <p class="grafema-sync-panel__hint">Elige la pista de referencia. Las demás franjas marcadas igualarán su BPM y compás a esta.</p>
            <label class="grafema-sync-panel__select-label" for="sync-ref-track-select">Sincronizar al tempo de</label>
            <select id="sync-ref-track-select" class="grafema-sync-panel__select"></select>
            <div id="sync-ref-track-detail" class="sync-ref-track-detail" aria-live="polite"></div>
            <div id="sync-ref-targets-preview" class="sync-ref-targets-preview"></div>
            <p id="sync-ref-error" class="grafema-sync-panel__error" hidden></p>
        </div>
        <footer class="grafema-sync-panel__foot">
            <button type="button" id="sync-ref-cancel" class="btn-modal-cancel">Cancelar</button>
            <button type="button" id="sync-ref-accept" class="btn-publish">Aceptar</button>
        </footer>
    </aside>
</div>`;
    document.body.appendChild(wrap.firstElementChild);
}

function renderTrackDetail() {
    const box = $('sync-ref-track-detail');
    const targetsBox = $('sync-ref-targets-preview');
    const sel = $('sync-ref-track-select');
    const err = $('sync-ref-error');
    if (!box || !host || !sel) return;
    if (err) err.hidden = true;
    box.innerHTML = '';
    if (targetsBox) targetsBox.innerHTML = '';

    const refId = sel.value;
    if (!refId) {
        box.innerHTML = '<p class="sync-ref-track-detail__empty">Elige una pista de referencia.</p>';
        return;
    }

    const detail = host.getTrackDetail(refId);
    const dl = document.createElement('dl');
    dl.className = 'sync-ref-track-detail__dl';

    const addRow = (term, value) => {
        const dt = document.createElement('dt');
        dt.textContent = term;
        const dd = document.createElement('dd');
        dd.textContent = value;
        dl.append(dt, dd);
    };

    addRow('Franja', detail.label);
    addRow('Segmentos', String(detail.segmentCount));
    addRow(
        'BPM (archivo)',
        detail.bpmOriginal != null ? `${Math.round(detail.bpmOriginal)}` : 'pendiente'
    );
    addRow(
        'BPM de trabajo',
        detail.workBpm != null ? `${Math.round(detail.workBpm)}` : '—'
    );
    addRow(
        'Playhead',
        detail.hasPlayheadClip
            ? `audio en ${host.formatTime(host.getPlayheadSec())}`
            : 'sin audio bajo el cursor'
    );

    box.appendChild(dl);

    if (detail.segments.length) {
        const segTitle = document.createElement('p');
        segTitle.className = 'sync-ref-track-detail__segments-title';
        segTitle.textContent = 'Audios en esta franja';
        const ul = document.createElement('ul');
        ul.className = 'sync-ref-track-detail__segments';
        detail.segments.forEach((s) => {
            const li = document.createElement('li');
            li.textContent = `${s.label} · ${s.range}${s.bpm ? ` · ${s.bpm}` : ''}`;
            ul.appendChild(li);
        });
        box.append(segTitle, ul);
    }

    const tracks = host.getSelectedTracks().filter((t) => t.id !== refId);
    if (targetsBox && tracks.length) {
        const h = document.createElement('p');
        h.className = 'sync-ref-targets-preview__title';
        h.textContent = 'Se ajustarán:';
        const list = document.createElement('ul');
        list.className = 'sync-ref-targets-preview__list';
        const atSec = host.getPlayheadSec();
        tracks.forEach((t) => {
            const li = document.createElement('li');
            const status = host.getTargetStatusLabel(t.id, refId, atSec);
            li.textContent = `${t.label} — ${status.label}`;
            list.appendChild(li);
        });
        targetsBox.append(h, list);
    }
}

function populateRefSelect() {
    const sel = $('sync-ref-track-select');
    if (!sel || !host) return;
    const tracks = host.getSelectedTracks();
    const prev = sel.value;
    sel.innerHTML = '';
    tracks.forEach((t) => {
        const opt = document.createElement('option');
        opt.value = t.id;
        opt.textContent = t.label;
        sel.appendChild(opt);
    });
    if (prev && tracks.some((t) => t.id === prev)) sel.value = prev;
    renderTrackDetail();
}

function wirePanelOnce() {
    if ($('grafema-sync-panel')?.dataset.wired) return;
    ensurePanel();
    const panel = $('grafema-sync-panel');
    if (!panel) return;
    panel.dataset.wired = '1';

    panel.querySelectorAll('[data-action="sync-panel-close"]').forEach((el) => {
        el.addEventListener('click', () => closeSyncPanel());
    });
    $('sync-ref-cancel')?.addEventListener('click', () => closeSyncPanel());
    $('sync-ref-track-select')?.addEventListener('change', () => renderTrackDetail());
    $('sync-ref-accept')?.addEventListener('click', () => { void acceptSyncPanel(); });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && isSyncPanelOpen()) closeSyncPanel();
    });
}

/**
 * @param {SyncPanelHost} hostApi
 */
export function initSyncPanel(hostApi) {
    host = hostApi;
    ensurePanel();
    wirePanelOnce();
}

export function openSyncPanel() {
    if (!host) return;
    ensurePanel();
    wirePanelOnce();
    const tracks = host.getSelectedTracks();
    if (tracks.length < 2) {
        host.setStatus('Marca al menos dos franjas para sincronizar.');
        return;
    }
    populateRefSelect();
    const panel = $('grafema-sync-panel');
    if (panel) {
        panel.hidden = false;
        panel.setAttribute('aria-hidden', 'false');
    }
    document.getElementById('btn-grafema-sync')?.classList.add('active');
}

function hideSyncPanelOnly() {
    const panel = $('grafema-sync-panel');
    if (panel) {
        panel.hidden = true;
        panel.setAttribute('aria-hidden', 'true');
    }
    const err = $('sync-ref-error');
    if (err) err.hidden = true;
}

export function closeSyncPanel() {
    hideSyncPanelOnly();
    host?.onDismiss?.();
}

export function isSyncPanelOpen() {
    const panel = $('grafema-sync-panel');
    return panel != null && !panel.hidden;
}

async function acceptSyncPanel() {
    if (!host) return;
    const err = $('sync-ref-error');
    const sel = $('sync-ref-track-select');
    const refTrackId = sel?.value;
    const selectedIds = host.getSelectedTracks().map((t) => t.id);

    if (!refTrackId || selectedIds.length < 2) {
        if (err) {
            err.textContent = 'Elige una pista de referencia válida.';
            err.hidden = false;
        }
        return;
    }

    const targetTrackIds = selectedIds.filter((id) => id !== refTrackId);
    if (!targetTrackIds.length) {
        if (err) {
            err.textContent = 'Hace falta al menos otra franja marcada además de la referencia.';
            err.hidden = false;
        }
        return;
    }

    const detail = host.getTrackDetail(refTrackId);
    if (detail.segmentCount === 0) {
        if (err) {
            err.textContent = 'La pista de referencia no tiene segmentos con audio.';
            err.hidden = false;
        }
        return;
    }

    hideSyncPanelOnly();
    $('sync-ref-accept')?.setAttribute('disabled', 'true');
    try {
        await host.applySync(refTrackId, targetTrackIds);
    } finally {
        $('sync-ref-accept')?.removeAttribute('disabled');
    }
}

/** @deprecated use initSyncPanel */
export const initSyncRefModal = initSyncPanel;
/** @deprecated */
export const openSyncRefModal = openSyncPanel;
/** @deprecated */
export const closeSyncRefModal = closeSyncPanel;
/** @deprecated */
export const isSyncRefModalOpen = isSyncPanelOpen;
