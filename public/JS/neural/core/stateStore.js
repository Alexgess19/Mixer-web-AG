export function createInitialState() {
    return {
        audio: {
            buffer: null,
            mono: null,
            sampleRate: 44100,
            duration: 0
        },
        analysis: {
            kickFlux: [],
            snareFlux: [],
            hihatFlux: [],
            onset: [],
            peaks: [],
            beats: [],
            tempoMap: [],
            phase: { offset: 0, drift: 0, confidence: 0, baseOffset: 0 },
            bpm: 0,
            downbeat: 0,
            grid: [],
            beatGrid: [],
            structure: null,
            groove: null,
            timeSignature: '4/4',
            progress: 0,
            status: 'idle'
        },
        view: {
            zoom: 1,
            scroll: 0,
            pixelsPerSecond: 200,
            playbackTime: 0,
            isPlaying: false
        },
        render: {
            dirty: true,
            animationTime: 0
        }
    };
}

export function createStateStore(initial = createInitialState()) {
    let state = structuredClone(initial);
    const listeners = new Set();

    return {
        getState: () => state,
        setState(partial) {
            state = deepMerge(state, partial);
            if (partial.audio || partial.analysis) {
                state.render.dirty = true;
            }
            listeners.forEach((fn) => fn(state));
        },
        patchAnalysis(patch) {
            state.analysis = { ...state.analysis, ...patch };
            state.render.dirty = true;
            listeners.forEach((fn) => fn(state));
        },
        patchView(patch) {
            state.view = { ...state.view, ...patch };
            state.render.dirty = true;
            listeners.forEach((fn) => fn(state));
        },
        markDirty() {
            state.render.dirty = true;
            listeners.forEach((fn) => fn(state));
        },
        markClean() {
            state.render.dirty = false;
        },
        subscribe(fn) {
            listeners.add(fn);
            return () => listeners.delete(fn);
        }
    };
}

function deepMerge(target, source) {
    const out = { ...target };
    for (const key of Object.keys(source)) {
        const val = source[key];
        if (val && typeof val === 'object' && !Array.isArray(val)) {
            out[key] = deepMerge(target[key] || {}, val);
        } else {
            out[key] = val;
        }
    }
    return out;
}
