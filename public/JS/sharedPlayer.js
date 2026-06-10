/**
 * Reproductor persistente entre index.html y programas.html.
 * VOD: reanuda src + posición. En vivo: guarda estado y reconecta al cambiar de página.
 */

const STORAGE_KEY = 'radio_cola_player_v1';

let audioEl = null;
let audioNextEl = null;
let ui = {};
let mode = 'idle'; // idle | vod | live
let vodMeta = {
    src: '',
    title: '',
    recId: '',
    durationMs: 0,
    currentTime: 0,
    programId: '',
    programTitle: '',
    capituloNombre: '',
    capituloDescripcion: '',
    imagenUrl: '',
    locutoresDisplay: '',
    locutoresActivos: [],
    mensajesFront: [],
    playbackKind: 'archive'
};
let liveMeta = { programId: '', title: '' };
let playing = false;
let vodSeekDragging = false;
let vodDurationFallbackSec = 0;
let persistTimer = null;
let liveHandlers = null;
let onRestoreLive = null;
let pageId = 'unknown';

function loadState() {
    try {
        const raw = sessionStorage.getItem(STORAGE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

function saveState() {
    try {
        const payload = {
            mode,
            playing,
            vod: { ...vodMeta },
            live: { ...liveMeta },
            updatedAt: Date.now()
        };
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (e) {
        console.warn('No se pudo guardar estado del reproductor:', e);
    }
}

export function getSavedState() {
    return loadState();
}

export function swapAutoDjPlayers() {
    if (!audioNextEl) return audioEl;
    
    const nextSrc = audioNextEl.src;
    if (nextSrc) {
        audioEl.src = nextSrc;
        audioEl.currentTime = 0;
    }
    
    return audioEl;
}

export function getMode() {
    return mode;
}

export function getPlayingRecId() {
    return mode === 'vod' ? vodMeta.recId : null;
}

export function getVodMeta() {
    return mode === 'vod' ? { ...vodMeta } : null;
}

function dispatchPlayerChange() {
    window.dispatchEvent(new CustomEvent('radio-cola-player-change'));
    if (mode === 'vod') {
        window.dispatchEvent(new CustomEvent('radio-cola-vod-ui', { detail: { ...vodMeta } }));
    }
}

export function clearLiveState() {
    liveMeta = { programId: '', title: '' };
    if (mode === 'live') {
        mode = 'idle';
        playing = false;
        applyModeUi();
        updatePlayPauseIcon();
        saveState();
    }
}

function cacheUi() {
    audioEl = document.getElementById('panel-audio-element');
    audioNextEl = document.getElementById('panel-audio-element-next');
    
    const activeView = document.querySelector('#view-programas:not([style*="display: none"]), #view-index:not([style*="display: none"])') || document;
    
    ui = {
        container: activeView.querySelector('#panel-audio-player-container, .index-player-vod-ui, .catalog-toolbar__inner'),
        title: activeView.querySelector('#panel-audio-title'),
        label: activeView.querySelector('#vod-status-label'),
        playBtn: activeView.querySelector('#vod-play-pause'),
        playIcon: activeView.querySelector('#vod-play-pause .icon-play'),
        pauseIcon: activeView.querySelector('#vod-play-pause .icon-pause'),
        current: activeView.querySelector('#vod-current-time'),
        duration: activeView.querySelector('#vod-duration'),
        seek: activeView.querySelector('#vod-seek-bar'),
        buffer: activeView.querySelector('#vod-buffer-bar'),
        rewind: activeView.querySelector('#vod-rewind-15'),
        forward: activeView.querySelector('#vod-forward-15'),
        loading: activeView.querySelector('#vod-loading-hint'),
        timeline: activeView.querySelector('.catalog-player__timeline'),
        extras: activeView.querySelector('.catalog-player__extras')
    };
}

function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
}

function getEffectiveDurationSec() {
    const d = audioEl?.duration;
    if (Number.isFinite(d) && d > 0) return d;
    return vodDurationFallbackSec;
}

function setPlayerControlsEnabled(enabled) {
    if (ui.playBtn) ui.playBtn.disabled = !enabled && mode !== 'live';
    if (ui.seek) ui.seek.disabled = mode !== 'vod' || !enabled;
    if (ui.rewind) ui.rewind.disabled = mode !== 'vod' || !enabled;
    if (ui.forward) ui.forward.disabled = mode !== 'vod' || !enabled;
    ui.container?.classList.toggle('is-active', enabled || mode === 'live');
    ui.container?.classList.toggle('is-live', mode === 'live');
}

function updatePlayPauseIcon() {
    const isPlayingNow = mode === 'live'
        ? playing
        : (audioEl && !audioEl.paused);
    if (ui.playIcon) ui.playIcon.hidden = isPlayingNow;
    if (ui.pauseIcon) ui.pauseIcon.hidden = !isPlayingNow;
}

function updateVodBufferBar() {
    if (!ui.buffer || !audioEl || mode !== 'vod') return;
    const dur = getEffectiveDurationSec();
    if (dur <= 0) {
        ui.buffer.style.width = '0%';
        return;
    }
    let bufferedEnd = 0;
    const b = audioEl.buffered;
    if (b.length > 0) bufferedEnd = b.end(b.length - 1);
    ui.buffer.style.width = `${Math.min(100, (bufferedEnd / dur) * 100)}%`;
}

function syncVodUi() {
    if (mode !== 'vod' || !audioEl) return;
    const dur = getEffectiveDurationSec();
    const cur = audioEl.currentTime || 0;
    vodMeta.currentTime = cur;
    if (ui.current) ui.current.textContent = formatTime(cur);
    if (ui.duration) ui.duration.textContent = formatTime(dur);
    if (ui.seek && !vodSeekDragging && dur > 0) {
        ui.seek.value = String(Math.round((cur / dur) * 1000));
    }
    updateVodBufferBar();
    updatePlayPauseIcon();
    playing = !audioEl.paused;
}

function setPlayerTitle(text) {
    if (pageId === 'index') {
        const mainTitle = document.getElementById('main-player-title');
        if (mainTitle && text) mainTitle.textContent = text;
    }
    if (ui.title && text) ui.title.textContent = text;
}

function applyIndexPlayerLayout() {
    if (pageId !== 'index') return;
    const isVod = mode === 'vod';
    const isLive = mode === 'live';
    document.body.classList.toggle('index-player-vod', isVod);
    document.body.classList.toggle('index-player-live', isLive);
    if (ui.container) {
        ui.container.hidden = !isVod;
    }
    const visualizer = document.querySelector('.visualizer-box');
    if (visualizer) visualizer.hidden = isVod;
}

function applyModeUi() {
    const isVod = mode === 'vod';
    const isLive = mode === 'live';
    if (ui.label) {
        ui.label.textContent = isLive ? 'En vivo' : (isVod ? 'Grabación' : 'Archivo');
    }
    if (ui.timeline) ui.timeline.hidden = isLive;
    if (ui.extras) ui.extras.hidden = isLive;
    if (ui.title && mode === 'idle' && pageId !== 'index') {
        ui.title.textContent = 'Selecciona un capítulo o sintoniza en vivo';
    }
    setPlayerControlsEnabled(isVod || isLive);
    applyIndexPlayerLayout();
}

function bindAudioEvents() {
    if (!audioEl || audioEl.dataset.sharedPlayerBound) return;
    audioEl.dataset.sharedPlayerBound = '1';

    audioEl.addEventListener('loadedmetadata', () => {
        syncVodUi();
        saveState();
    });
    audioEl.addEventListener('durationchange', syncVodUi);
    audioEl.addEventListener('timeupdate', () => {
        syncVodUi();
    });
    audioEl.addEventListener('progress', updateVodBufferBar);
    audioEl.addEventListener('waiting', () => {
        if (ui.loading) ui.loading.hidden = false;
    });
    audioEl.addEventListener('canplay', () => {
        if (ui.loading) ui.loading.hidden = true;
    });
    audioEl.addEventListener('playing', () => {
        playing = true;
        if (ui.loading) ui.loading.hidden = true;
        updatePlayPauseIcon();
        saveState();
        window.dispatchEvent(new CustomEvent('radio-cola-player-change'));
    });
    audioEl.addEventListener('pause', () => {
        playing = false;
        updatePlayPauseIcon();
        saveState();
        window.dispatchEvent(new CustomEvent('radio-cola-player-change'));
    });
    audioEl.addEventListener('ended', () => {
        playing = false;
        syncVodUi();
        saveState();
        window.dispatchEvent(new CustomEvent('radio-cola-player-change'));
    });
}

function bindControlEvents() {
    if (ui.seek && !ui.seek.dataset.sharedPlayerBound) {
        ui.seek.dataset.sharedPlayerBound = '1';
        ui.seek.addEventListener('input', () => {
            vodSeekDragging = true;
            const dur = getEffectiveDurationSec();
            if (dur > 0 && audioEl) {
                audioEl.currentTime = (Number(ui.seek.value) / 1000) * dur;
                if (ui.current) ui.current.textContent = formatTime(audioEl.currentTime);
            }
        });
        ui.seek.addEventListener('change', () => {
            vodSeekDragging = false;
            syncVodUi();
            saveState();
        });
    }

    if (ui.playBtn && !ui.playBtn.dataset.sharedPlayerBound) {
        ui.playBtn.dataset.sharedPlayerBound = '1';
        ui.playBtn.addEventListener('click', async () => {
            if (mode === 'live' && liveHandlers) {
                if (playing) {
                    await liveHandlers.pause?.();
                    playing = false;
                } else {
                    await liveHandlers.resume?.();
                    playing = true;
                }
                updatePlayPauseIcon();
                saveState();
                return;
            }
            if (!audioEl?.src) return;
            if (audioEl.paused) {
                audioEl.play().catch((e) => console.error(e));
            } else {
                audioEl.pause();
            }
        });
    }

    if (ui.rewind && !ui.rewind.dataset.sharedPlayerBound) {
        ui.rewind.dataset.sharedPlayerBound = '1';
        ui.rewind.addEventListener('click', () => {
            if (mode !== 'vod' || !audioEl) return;
            audioEl.currentTime = Math.max(0, audioEl.currentTime - 15);
            syncVodUi();
            saveState();
        });
    }

    if (ui.forward && !ui.forward.dataset.sharedPlayerBound) {
        ui.forward.dataset.sharedPlayerBound = '1';
        ui.forward.addEventListener('click', () => {
            if (mode !== 'vod' || !audioEl) return;
            const dur = getEffectiveDurationSec();
            audioEl.currentTime = Math.min(dur, audioEl.currentTime + 15);
            syncVodUi();
            saveState();
        });
    }
}

function stopVodPlayback() {
    if (!audioEl) return;
    audioEl.pause();
    audioEl.removeAttribute('src');
    audioEl.load();
    vodMeta = {
        src: '',
        title: '',
        recId: '',
        durationMs: 0,
        currentTime: 0,
        programId: '',
        programTitle: '',
        capituloNombre: '',
        capituloDescripcion: '',
        imagenUrl: '',
        locutoresDisplay: '',
        locutoresActivos: [],
        mensajesFront: [],
        playbackKind: 'archive'
    };
}

let stoppingLive = false;

export async function stopLivePlayback() {
    if (stoppingLive) return;
    stoppingLive = true;
    try {
        if (liveHandlers?.disconnect) {
            await liveHandlers.disconnect();
        } else if (pageId === 'programas') {
            try {
                const live = await import('./radioLiveListen.js');
                live.disconnect();
            } catch (_) { /* index usa Index.js */ }
        }
        clearLiveState();
    } finally {
        stoppingLive = false;
    }
}

export function enterLiveMode({ programId, title, isPlaying = true }) {
    stopVodPlayback();
    mode = 'live';
    liveMeta = {
        programId: programId || '',
        title: title || 'Radio Cola en vivo'
    };
    playing = !!isPlaying;
    setPlayerTitle(liveMeta.title);
    applyModeUi();
    updatePlayPauseIcon();
    saveState();
}

export function playVod({
    src,
    title,
    recId,
    durationMs = 0,
    startTime = 0,
    programId = '',
    programTitle = '',
    capituloNombre = '',
    capituloDescripcion = '',
    imagenUrl = '',
    locutoresDisplay = '',
    locutoresActivos = [],
    mensajesFront = [],
    playbackKind = 'archive'
}) {
    if (!audioEl || !src) return;

    stopLivePlayback();

    mode = 'vod';
    vodMeta = {
        src,
        title: title || 'Grabación',
        recId: recId || '',
        durationMs,
        currentTime: startTime || 0,
        programId,
        programTitle,
        capituloNombre,
        capituloDescripcion,
        imagenUrl,
        locutoresDisplay,
        locutoresActivos: Array.isArray(locutoresActivos) ? locutoresActivos : [],
        mensajesFront: Array.isArray(mensajesFront) ? mensajesFront : [],
        playbackKind
    };
    playing = true;
    vodDurationFallbackSec = durationMs / 1000;

    setPlayerTitle(vodMeta.title);
    applyModeUi();

    audioEl.pause();
    audioEl.src = src;
    audioEl.load();

    if (ui.loading) ui.loading.hidden = false;
    if (ui.seek) ui.seek.value = '0';

    const startPlayback = () => {
        if (startTime > 0) {
            audioEl.currentTime = startTime;
        }
        syncVodUi();
        audioEl.play().catch((e) => console.error('Error al reproducir:', e));
        saveState();
        dispatchPlayerChange();
    };

    if (audioEl.readyState >= 1) {
        startPlayback();
    } else {
        audioEl.addEventListener('loadedmetadata', startPlayback, { once: true });
    }
}

export function updateLivePlayback({ programId, title, isPlaying }) {
    if (programId) liveMeta.programId = programId;
    if (title) liveMeta.title = title;
    if (typeof isPlaying === 'boolean') playing = isPlaying;
    if (mode !== 'live') {
        stopVodPlayback();
        mode = 'live';
    }
    setPlayerTitle(liveMeta.title || 'Radio Cola en vivo');
    applyModeUi();
    updatePlayPauseIcon();
    saveState();
}

export function registerLiveHandlers(handlers) {
    liveHandlers = handlers;
}

export function getPanelAudioElement() {
    return audioEl;
}

export function getPanelAudioNextElement() {
    return audioNextEl;
}

export function toggleVodPlayback() {
    if (mode !== 'vod' || !audioEl?.src) return;
    if (audioEl.paused) {
        audioEl.play().catch((e) => console.error(e));
    } else {
        audioEl.pause();
    }
}

async function restoreVod(state) {
    if (!state?.vod?.src) return;
    const v = state.vod;
    playVod({
        src: v.src,
        title: v.title,
        recId: v.recId,
        durationMs: v.durationMs,
        startTime: v.currentTime || 0,
        programId: v.programId || '',
        programTitle: v.programTitle || '',
        capituloNombre: v.capituloNombre || '',
        capituloDescripcion: v.capituloDescripcion || '',
        imagenUrl: v.imagenUrl || '',
        locutoresDisplay: v.locutoresDisplay || '',
        locutoresActivos: v.locutoresActivos || [],
        mensajesFront: v.mensajesFront || [],
        playbackKind: v.playbackKind || 'archive'
    });
    if (!state.playing) {
        audioEl?.pause();
        playing = false;
        updatePlayPauseIcon();
        saveState();
    }
}

async function restoreLive(state) {
    if (!state?.live?.programId) return;

    mode = 'live';
    liveMeta = { ...state.live };
    playing = !!state.playing;
    setPlayerTitle(liveMeta.title || 'Radio Cola en vivo');
    applyModeUi();
    updatePlayPauseIcon();

    if (liveHandlers?.connect) {
        await liveHandlers.connect(state.live.programId, { resume: state.playing });
        if (!state.playing) await liveHandlers.pause?.();
        return;
    }

    if (onRestoreLive) {
        await onRestoreLive(state);
        return;
    }

    if (pageId === 'programas') {
        try {
            const live = await import('./radioLiveListen.js');
            await live.connectToStation(state.live.programId);
            if (!state.playing) await live.setPaused(true);
            else await live.setPaused(false);
        } catch (e) {
            console.error('No se pudo reanudar la transmisión en vivo:', e);
        }
    }
}

async function restoreFromStorage() {
    const state = loadState();
    if (!state || state.mode === 'idle') {
        applyModeUi();
        return;
    }

    if (state.mode === 'vod') {
        await restoreVod(state);
        return;
    }

    if (state.mode === 'live') {
        await restoreLive(state);
    }
}

function startPersistLoop() {
    if (persistTimer) clearInterval(persistTimer);
    persistTimer = setInterval(() => {
        if (mode === 'vod' && audioEl) {
            vodMeta.currentTime = audioEl.currentTime || 0;
            playing = !audioEl.paused;
        }
        saveState();
    }, 2000);
}

export function initSharedPlayer(options = {}) {
    pageId = options.page || 'unknown';
    onRestoreLive = options.onRestoreLive || null;

    cacheUi();
    bindAudioEvents();
    bindControlEvents();
    applyModeUi();

    window.addEventListener('pagehide', () => {
        if (mode === 'vod' && audioEl) {
            vodMeta.currentTime = audioEl.currentTime || 0;
            playing = !audioEl.paused;
        }
        saveState();
        if (mode === 'live' && pageId === 'programas') {
            import('./radioLiveListen.js').then((m) => m.disconnect()).catch(() => {});
        }
    });

    restoreFromStorage();
    startPersistLoop();

    if (pageId !== 'index') {
        document.body.classList.add('has-global-player');
    }

    window.addEventListener('spa:page-loaded', () => {
        cacheUi();
        bindControlEvents();
        syncVodUi();
        applyModeUi();
    });
}
