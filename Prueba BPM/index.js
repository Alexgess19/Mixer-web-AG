/**
 * Entry point — sin lógica de análisis ni render.
 */
import { createStateStore } from './core/stateStore.js';
import { AudioLoader } from './core/audioLoader.js';
import { AudioAnalysisPipeline, BeatModel } from './analysis/pipeline.js';
import { RendererController } from './render/renderer.js';
import { wireControls } from './ui/controls.js';
import { logger } from './core/logger.js';
import { SongLibrary } from './ui/songLibrary.js';
import { MatchPanel } from './ui/matchPanel.js';
import { AnalysisProgressBar } from './ui/progressBar.js';

const elements = {
    fileInput: document.getElementById('audioFile'),
    zoomInBtn: document.getElementById('zoomIn'),
    zoomOutBtn: document.getElementById('zoomOut'),
    zoomLabel: document.getElementById('zoomLabel'),
    canvas: document.getElementById('waveCanvas'),
    bpmLabel: document.getElementById('bpm'),
    downbeatLabel: document.getElementById('downbeat'),
    grooveLabel: document.getElementById('groove'),
    timeSignatureLabel: document.getElementById('timeSignature')
};

const store = createStateStore();
const loader = new AudioLoader();
const pipeline = new AudioAnalysisPipeline();
const renderer = new RendererController(store, elements.canvas);

// Nuevos componentes UI
const library = new SongLibrary(document.getElementById('song-library-container'));
const matchPanel = new MatchPanel(document.getElementById('match-panel-container'));
const progressBar = new AnalysisProgressBar(document.getElementById('progress-container'));

// Cargar librería inicial
library.load();

wireControls(store, renderer, loader, pipeline, elements, library, matchPanel, progressBar);

logger.info('Beat Grid Engine ready (Neural Firebase Matcher)');
export { BeatModel };
