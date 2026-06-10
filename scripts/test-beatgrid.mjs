/**
 * Prueba offline del pipeline beat grid espectral (sin navegador).
 * Ejecutar: node scripts/test-beatgrid.mjs
 */
import { fileURLToPath } from 'url';
import path from 'path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const js = (name) => import(`file://${path.join(root, 'public/JS', name)}`);

function createKickBuffer(bpm = 120, durationSec = 10, sr = 44100) {
    const beatSec = 60 / bpm;
    const len = Math.floor(durationSec * sr);
    const data = new Float32Array(len);
    for (let beat = 0; beat * beatSec < durationSec - 0.05; beat++) {
        const start = Math.floor(beat * beatSec * sr);
        const clickLen = Math.floor(sr * 0.025);
        for (let i = 0; i < clickLen; i++) {
            const idx = start + i;
            if (idx >= len) break;
            data[idx] = Math.exp(-i / (sr * 0.004)) * 0.9;
        }
    }
    return {
        sampleRate: sr,
        duration: durationSec,
        numberOfChannels: 1,
        length: len,
        getChannelData: (ch = 0) => (ch === 0 ? data : new Float32Array(len))
    };
}

function assert(cond, msg) {
    if (!cond) throw new Error(msg);
}

function assertFourFour(beats, beatSec) {
    const downbeats = beats.filter((b) => b.isDownbeat);
    for (let i = 1; i < downbeats.length; i++) {
        const span = downbeats[i].time - downbeats[i - 1].time;
        assert(Math.abs(span - 4 * beatSec) < 0.12, `compás irregular: ${span.toFixed(3)}s (esperado ${(4 * beatSec).toFixed(3)}s)`);
    }
}

async function main() {
    const {
        analyzeProBeatGrid,
        analyzeBeatGridAsync,
        serializeProBeatGrid,
        deserializeProBeatGrid,
        PRO_BEAT_GRID_ENGINE_VERSION
    } = await js('djBeatGrid.js');
    const { buildStraightBeatgrid } = await js('editorBeatgrid.js');

    console.log(`Motor espectral v${PRO_BEAT_GRID_ENGINE_VERSION}`);

    console.log('1) Audio sintético 128 BPM…');
    const buffer = createKickBuffer(128, 12);
    const pro = analyzeProBeatGrid(buffer, { trimStart: 0, trimEnd: 12 });
    assert(pro?.bpm, 'analyzeProBeatGrid devolvió null');
    assert(pro.beats?.length >= 8, `pocos beats: ${pro.beats?.length}`);
    assert(Math.abs(pro.bpm - 128) <= 4, `BPM lejos de 128: ${pro.bpm}`);
    assert(pro.beats[0]?.isDownbeat, 'primer beat no es downbeat');
    assertFourFour(pro.beats, 60 / 128);
    console.log(`   BPM=${pro.bpm.toFixed(2)}, beats=${pro.beats.length}, anchor=${pro.anchorSec.toFixed(3)}s`);

    console.log('2) Grid en pista completa (60 s, onsets en todo el trim)…');
    const longBuffer = createKickBuffer(120, 60);
    const longPro = analyzeProBeatGrid(longBuffer, {
        trimStart: 0,
        trimEnd: 60
    });
    assert(longPro?.beats?.length >= 40, `grid corto: ${longPro?.beats?.length}`);
    const beatSec = 60 / 120;
    const kickAt50 = 50;
    const nearestTo50 = longPro.beats.reduce((best, b) => (
        Math.abs(b.time - kickAt50) < Math.abs(best.time - kickAt50) ? b : best
    ));
    assert(
        Math.abs(nearestTo50.time - kickAt50) < 0.05,
        `beat cerca de 50 s desalineado: ${nearestTo50.time.toFixed(3)} vs kick ${kickAt50}`
    );
    console.log(`   beats=${longPro.beats.length}, beat más cercano a 50s=${nearestTo50.time.toFixed(3)}s`);

    console.log('3) Serialización beat_grid…');
    const packed = serializeProBeatGrid(pro);
    const restored = deserializeProBeatGrid(packed);
    assert(restored?.beats?.length === pro.beats.length, 'deserialize perdió beats');
    console.log(`   round-trip OK (${packed.beats.length} puntos)`);

    console.log('4) buildStraightBeatgrid con proBeatGrid en clip…');
    const clip = {
        bpmOriginal: pro.bpm,
        trimStart: 0,
        trimEnd: 12,
        durationSec: 12,
        beatAnchorSec: pro.anchorSec,
        proBeatGrid: restored,
        beatGridLocked: false
    };
    const grid = buildStraightBeatgrid(clip);
    assert(grid.beats?.length >= 8, 'grid visual vacío');
    assert(grid.beats[0].isDownbeat, 'primer beat visible no es downbeat');
    console.log(`   grid beats=${grid.beats.length}, anchor=${grid.anchorSec.toFixed(3)}s`);

    console.log('5) Intro silenciosa 2 s…');
    const silentIntro = createKickBuffer(128, 10, 44100);
    const ch = silentIntro.getChannelData(0);
    const introSamples = Math.floor(2 * silentIntro.sampleRate);
    for (let i = 0; i < introSamples; i++) ch[i] *= 0.0001;
    const pro2 = analyzeProBeatGrid(silentIntro, { trimStart: 0, trimEnd: 10 });
    assert(pro2?.anchorSec >= 1.5, `ancla en silencio: ${pro2?.anchorSec}`);
    console.log(`   anchor tras intro=${pro2.anchorSec.toFixed(3)}s`);

    console.log('6) Tiempos absolutos con trim (simula worker)…');
    const { analyzeProfessionalBeatGrid } = await js('proBeatGridEngine.js');
    const offset = 12.5;
    const sliced = analyzeProfessionalBeatGrid(buffer, {
        trimStart: 0,
        trimEnd: 12,
        gridEnd: 12,
        globalOffset: offset
    });
    assert(sliced?.beats?.length, 'grid con offset vacío');
    assert(
        Math.abs(sliced.beats[0].time - offset) < 1.2,
        `beat[0] debería estar cerca de ${offset}s, got ${sliced.beats[0].time}`
    );
    console.log(`   beat[0]=${sliced.beats[0].time.toFixed(3)}s (offset ${offset}s)`);

    if (typeof Worker !== 'undefined') {
        console.log('7) analyzeBeatGridAsync (worker)…');
        const asyncPro = await analyzeBeatGridAsync(longBuffer, {
            trimStart: 0,
            trimEnd: 60,
            useWorker: true
        });
        assert(asyncPro?.beats?.length >= 40, 'async grid vacío');
        console.log(`   async beats=${asyncPro.beats.length}`);
    } else {
        console.log('7) Worker no disponible en Node — omitido');
    }

    console.log('\n✓ Todas las pruebas beat grid pasaron.');
}

main().catch((err) => {
    console.error('\n✗', err.message);
    process.exit(1);
});
