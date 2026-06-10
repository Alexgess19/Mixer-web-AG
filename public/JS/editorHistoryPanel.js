/**
 * Panel «Historial de ediciones» — restablecer hasta un punto (local, máx. 15).
 */
import {
    listHistoryEntries,
    restoreHistoryToIndex,
    MAX_HISTORY
} from './editorHistory.js';

let host = null;

function $(id) {
    return document.getElementById(id);
}

function fmtHistoryTime(ts) {
    const d = new Date(ts);
    return d.toLocaleString('es-CL', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
}

function renderList() {
    const list = $('editor-history-list');
    const scopeMine = $('editor-history-tab-mine')?.classList.contains('active');
    if (!list || !host) return;
    const scope = scopeMine ? 'mine' : 'all';
    const rows = listHistoryEntries({ scope });
    list.innerHTML = '';
    if (!rows.length) {
        list.innerHTML = '<li class="editor-history-empty">Sin cambios guardados en este navegador.</li>';
        return;
    }
    rows.forEach((row) => {
        const li = document.createElement('li');
        li.className = 'editor-history-item';
        if (row.isCurrent) li.classList.add('editor-history-item--current');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'editor-history-item__btn';
        btn.dataset.index = String(row.index);
        btn.title = row.isCurrent
            ? 'Estado actual'
            : `Restablecer hasta aquí (se eliminan ${Math.max(0, host.getHistoryLength() - 1 - row.index)} cambio(s) posteriores)`;
        btn.innerHTML = `
            <span class="editor-history-item__time">${fmtHistoryTime(row.ts)}</span>
            <span class="editor-history-item__author">${row.authorName}${row.remote ? ' · remoto' : ''}</span>
            <span class="editor-history-item__label">${row.label}</span>
        `;
        if (row.isCurrent) {
            btn.disabled = true;
            btn.insertAdjacentHTML('beforeend', '<span class="editor-history-item__badge">Actual</span>');
        }
        li.appendChild(btn);
        list.appendChild(li);
    });
}

function setScopeTab(mine) {
    $('editor-history-tab-all')?.classList.toggle('active', !mine);
    $('editor-history-tab-mine')?.classList.toggle('active', !!mine);
    renderList();
}

export function closeEditorHistoryPanel() {
    const panel = $('editor-history-panel');
    if (panel) {
        panel.hidden = true;
        panel.setAttribute('aria-hidden', 'true');
    }
}

export function openEditorHistoryPanel() {
    const panel = $('editor-history-panel');
    if (!panel || !host) return;
    renderList();
    panel.hidden = false;
    panel.setAttribute('aria-hidden', 'false');
}

export function toggleEditorHistoryPanel() {
    const panel = $('editor-history-panel');
    if (!panel?.hidden) {
        closeEditorHistoryPanel();
        return;
    }
    openEditorHistoryPanel();
}

/**
 * @param {{
 *   restoreToHistoryIndex: (index: number) => void,
 *   getHistoryLength: () => number,
 *   isReadOnly: () => boolean
 * }} api
 */
export function initEditorHistoryPanel(api) {
    host = api;
    const btn = $('btn-editor-history');
    const panel = $('editor-history-panel');
    if (!btn || !panel) return;

    btn.title = `Historial local (máx. ${MAX_HISTORY}) — restablecer hasta un punto`;
    btn.addEventListener('click', () => {
        if (host.isReadOnly()) return;
        toggleEditorHistoryPanel();
    });

    $('editor-history-close')?.addEventListener('click', () => closeEditorHistoryPanel());
    $('editor-history-tab-all')?.addEventListener('click', () => setScopeTab(false));
    $('editor-history-tab-mine')?.addEventListener('click', () => setScopeTab(true));

    $('editor-history-list')?.addEventListener('click', (e) => {
        const btnEl = e.target.closest('.editor-history-item__btn');
        if (!btnEl || btnEl.disabled) return;
        const index = Number(btnEl.dataset.index);
        if (!Number.isFinite(index)) return;
        host.restoreToHistoryIndex(index);
        closeEditorHistoryPanel();
    });

    panel.addEventListener('click', (e) => {
        if (e.target === panel) closeEditorHistoryPanel();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if (!panel.hidden) closeEditorHistoryPanel();
    });
}
