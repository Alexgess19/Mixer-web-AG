import { logger, profileAsync } from '../core/logger.js';
import { saveSong } from '../firebase/songRepository.js';
import { rankMatches } from '../core/similarityEngine.js';

export function wireControls(store, renderer, loader, pipeline, elements, library, matchPanel, progressBar) {
    const {
        fileInput,
        zoomInBtn,
        zoomOutBtn,
        zoomLabel,
        canvas,
        bpmLabel,
        downbeatLabel,
        grooveLabel,
        timeSignatureLabel
    } = elements;

    const previewAudio = document.createElement('audio');
    previewAudio.style.display = 'none';
    document.body.appendChild(previewAudio);
    renderer.attachAudioElement(previewAudio);

    function syncLabels() {
        const { analysis, view } = store.getState();
        const tempoHint =
            analysis.tempoMap?.length > 1
                ? ` (${analysis.tempoMap.length} segmentos)`
                : '';
        bpmLabel.textContent = analysis.bpm
            ? `${analysis.bpm.toFixed(0)}${tempoHint}`
            : analysis.status === 'analyzing'
              ? '…'
              : '-';
        downbeatLabel.textContent =
            analysis.phase?.offset != null
                ? `${analysis.phase.offset.toFixed(2)}s`
                : analysis.downbeat != null
                  ? `${analysis.downbeat.toFixed(2)}s`
                  : '-';
        grooveLabel.textContent =
            analysis.groove != null ? `${analysis.groove.toFixed(1)}%` : '-';
        timeSignatureLabel.textContent = analysis.timeSignature || '4/4';
        zoomLabel.textContent = `${view.zoom.toFixed(2)}x`;
    }

    store.subscribe(syncLabels);

    fileInput.addEventListener('change', async (event) => {
        const file = event.target.files[0];
        if (!file) return;

        try {
            store.patchAnalysis({ status: 'analyzing', progress: 0 });
            progressBar.update(0, 'Cargando audio...');
            matchPanel.clear();

            const loaded = await profileAsync('load-audio', () =>
                loader.loadFile(file)
            );

            const url = URL.createObjectURL(file);
            previewAudio.src = url;

            store.setState({
                audio: {
                    buffer: loaded.buffer,
                    mono: loaded.mono,
                    sampleRate: loaded.sampleRate,
                    duration: loaded.duration
                }
            });

            const result = await pipeline.run(
                loaded.mono,
                loaded.sampleRate,
                loaded.duration,
                (progress, msg) => {
                    store.patchAnalysis({
                        progress,
                        status: msg || 'analyzing'
                    });
                    progressBar.update(progress, msg);
                }
            );

            progressBar.done('Análisis completado', result.method);

            store.setState({
                analysis: {
                    kickFlux: result.stems.kickFlux,
                    snareFlux: result.stems.snareFlux,
                    hihatFlux: result.stems.hihatFlux,
                    onset: result.onset,
                    peaks: result.peaks,
                    beats: result.beats,
                    tempoMap: result.tempoMap,
                    phase: result.phase,
                    bpm: result.bpm,
                    downbeat: result.downbeat,
                    grid: result.grid,
                    beatGrid: result.beatGrid,
                    structure: result.structure,
                    groove: result.groove,
                    timeSignature: result.timeSignature,
                    progress: 1,
                    status: 'ready'
                }
            });

            logger.info('Model predict', {
                bpm: result.bpm,
                tempoMap: result.tempoMap,
                beats: result.beats.length
            });

            renderer.markDirty();

            // Guardar en Firestore y buscar matches
            progressBar.update(1, 'Guardando en la nube...');
            const songData = {
                filename: file.name,
                bpm: result.bpm,
                duration: loaded.duration,
                groove: result.groove || 0,
                timeSignature: result.timeSignature || '4/4',
                downbeat: result.phase?.offset ?? 0,
                embedding: result.embedding,
                beatGridLength: result.beatGrid.length,
                tempoStability: result.tempoMap ? Math.min(1, result.tempoMap.length / 10) : 0,
                structure: extractStructureMap(result.structure)
            };

            const savedSong = await saveSong(songData);
            await library.load();
            
            // Buscar matches
            const matches = rankMatches(savedSong, library.getSongs());
            matchPanel.renderMatches(matches);

        } catch (err) {
            logger.error('Analysis failed', err);
            store.patchAnalysis({ status: 'error', progress: 0 });
            progressBar.error(err.message);
        }
    });

    zoomInBtn.addEventListener('click', () => {
        const { view } = store.getState();
        store.patchView({ zoom: view.zoom * 1.25 });
        renderer.markDirty();
    });

    zoomOutBtn.addEventListener('click', () => {
        const { view } = store.getState();
        store.patchView({ zoom: view.zoom / 1.25 });
        renderer.markDirty();
    });

    canvas.addEventListener('dblclick', () => {
        if (previewAudio.src) {
            previewAudio.play().catch(() => {});
        }
    });

    canvas.addEventListener('wheel', (e) => {
        const { view, audio } = store.getState();
        let scroll = view.scroll + e.deltaY * 0.002;
        scroll = Math.max(0, Math.min(scroll, audio.duration || 0));
        store.patchView({ scroll, playbackTime: scroll });
        renderer.markDirty();
    });

    syncLabels();
}

function extractStructureMap(struct) {
    if (!struct || !struct.regions) return {};
    let total = 0;
    let dist = { intro: 0, drop: 0, break: 0, outro: 0, body: 0 };
    struct.regions.forEach(r => {
        const d = r.endTime - r.startTime;
        total += d;
        if (dist[r.label] !== undefined) dist[r.label] += d;
        else if (r.label === 'breakdown') dist.break += d;
        else dist.body += d;
    });
    if (total > 0) {
        for (const k in dist) dist[k] /= total;
    }
    return dist;
}
