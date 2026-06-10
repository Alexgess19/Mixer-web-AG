/**
 * Selectores de entrada/salida de audio del editor (grabación y escucha).
 */
const LS_INPUT = 'radiocola.editor.audioInput';
const LS_OUTPUT = 'radiocola.editor.audioOutput';

let inputSelectEl = null;
let outputSelectEl = null;
let enumPrimed = false;

function readStored(key) {
    try {
        return localStorage.getItem(key) || '';
    } catch (_) {
        return '';
    }
}

function writeStored(key, value) {
    try {
        if (value) localStorage.setItem(key, value);
        else localStorage.removeItem(key);
    } catch (_) {}
}

export async function primeAudioDeviceEnumeration() {
    if (enumPrimed) return;
    if (!navigator.mediaDevices?.getUserMedia) return;
    enumPrimed = true;
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
    } catch (_) {
        /* permiso denegado: igualmente enumeramos sin etiquetas */
    }
}

async function fillInputSelect() {
    if (!inputSelectEl) return [];
    await primeAudioDeviceEnumeration();
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter((d) => d.kind === 'audioinput');
    const previous = inputSelectEl.value || readStored(LS_INPUT);

    inputSelectEl.innerHTML = '';
    if (!inputs.length) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'Sin micrófonos detectados';
        inputSelectEl.appendChild(opt);
        return [];
    }

    inputs.forEach((d) => {
        const opt = document.createElement('option');
        opt.value = d.deviceId;
        opt.textContent = d.label || `Entrada (${String(d.deviceId).slice(0, 8)}…)`;
        inputSelectEl.appendChild(opt);
    });

    const chosen = inputs.some((d) => d.deviceId === previous)
        ? previous
        : inputs[0].deviceId;
    inputSelectEl.value = chosen;
    writeStored(LS_INPUT, chosen);
    return inputs;
}

async function fillOutputSelect(onSinkChange) {
    if (!outputSelectEl) return [];
    await primeAudioDeviceEnumeration();
    const devices = await navigator.mediaDevices.enumerateDevices();
    const outputs = devices.filter((d) => d.kind === 'audiooutput');
    const previous = outputSelectEl.value || readStored(LS_OUTPUT);
    const supportsSink = typeof AudioContext !== 'undefined'
        && 'setSinkId' in AudioContext.prototype;

    outputSelectEl.innerHTML = '';

    const defaultOpt = document.createElement('option');
    defaultOpt.value = 'default';
    defaultOpt.textContent = 'Predeterminado del sistema';
    outputSelectEl.appendChild(defaultOpt);

    outputs.forEach((d) => {
        const opt = document.createElement('option');
        opt.value = d.deviceId;
        opt.textContent = d.label || `Salida (${String(d.deviceId).slice(0, 8)}…)`;
        outputSelectEl.appendChild(opt);
    });

    if (!supportsSink && outputs.length) {
        outputSelectEl.disabled = true;
        outputSelectEl.title = 'Tu navegador no permite elegir salida de audio para la escucha del timeline';
    } else {
        outputSelectEl.disabled = false;
        outputSelectEl.title = 'Audífonos o altavoces para escuchar el pergamino';
    }

    const valid = ['default', ...outputs.map((d) => d.deviceId)];
    const chosen = valid.includes(previous) ? previous : 'default';
    outputSelectEl.value = chosen;
    writeStored(LS_OUTPUT, chosen);
    if (onSinkChange) await onSinkChange(chosen);
    return outputs;
}

export function getSelectedInputDeviceId() {
    return inputSelectEl?.value || readStored(LS_INPUT) || '';
}

export function getSelectedOutputDeviceId() {
    return outputSelectEl?.value || readStored(LS_OUTPUT) || 'default';
}

/** Restricciones de getUserMedia para grabación / llamada de voz. */
export function getEditorInputAudioConstraints() {
    const deviceId = getSelectedInputDeviceId();
    if (!deviceId) return { audio: true, video: false };
    return {
        audio: { deviceId: { ideal: deviceId } },
        video: false
    };
}

export async function applyEditorPlaybackSink(audioCtx) {
    if (!audioCtx?.setSinkId) return;
    const deviceId = getSelectedOutputDeviceId();
    if (!deviceId || deviceId === 'default') return;
    try {
        await audioCtx.setSinkId(deviceId);
    } catch (err) {
        console.warn('[editor-audio-out]', err);
    }
}

/**
 * @param {{ inputEl: HTMLSelectElement, outputEl: HTMLSelectElement, onOutputChange?: (deviceId: string) => void|Promise<void> }} opts
 */
export function initEditorAudioDeviceSelectors(opts) {
    inputSelectEl = opts.inputEl;
    outputSelectEl = opts.outputEl;
    const onOutputChange = opts.onOutputChange;

    if (inputSelectEl) {
        inputSelectEl.addEventListener('change', () => {
            writeStored(LS_INPUT, inputSelectEl.value);
        });
    }

    if (outputSelectEl) {
        outputSelectEl.addEventListener('change', () => {
            writeStored(LS_OUTPUT, outputSelectEl.value);
            void onOutputChange?.(outputSelectEl.value);
        });
    }

    const refresh = () => {
        void fillInputSelect();
        void fillOutputSelect(onOutputChange);
    };

    if (navigator.mediaDevices?.addEventListener) {
        navigator.mediaDevices.addEventListener('devicechange', refresh);
    }

    refresh();
}
