const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

/**
 * Gestiona grabaciones multipista por programa/capítulo.
 * - mix: mezcla final
 * - mic_<locutorId>: micrófonos individuales
 * - music_<locutorId>: música por locutor/DJ
 */
class ProgramRecorder {
    constructor(programId, chapterNumber, baseDir) {
        this.programId = programId;
        this.chapterNumber = chapterNumber;
        this.sessionDir = path.join(
            baseDir,
            programId,
            `cap_${chapterNumber}_${Date.now()}`
        );
        this.tracks = new Map();
        this.mixProcess = null;
        this.startedAt = Date.now();
        fs.mkdirSync(this.sessionDir, { recursive: true });
    }

    trackPath(kind, sourceId) {
        const safe = String(sourceId).replace(/[^a-zA-Z0-9_-]/g, '_');
        return path.join(this.sessionDir, `${kind}_${safe}.webm`);
    }

    /**
     * Registra un proceso FFmpeg que consume RTP desde PlainTransport.
     * port: puerto UDP local donde FFmpeg escucha.
     */
    startTrackRecording(kind, sourceId, rtpPort) {
        const outFile = this.trackPath(kind, sourceId);
        const key = `${kind}:${sourceId}`;
        if (this.tracks.has(key)) return outFile;

        const args = [
            '-y',
            '-protocol_whitelist', 'file,udp,rtp',
            '-i', `rtp://127.0.0.1:${rtpPort}?pkt_size=1200`,
            '-acodec', 'libopus',
            '-b:a', '128k',
            outFile
        ];

        const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
        proc.on('error', (err) => {
            console.warn(`[Recorder] FFmpeg no disponible para ${key}:`, err.message);
        });

        this.tracks.set(key, { proc, outFile, kind, sourceId, rtpPort });
        return outFile;
    }

    startMixRecording(rtpPorts) {
        if (!rtpPorts.length) return null;
        const outFile = path.join(this.sessionDir, 'mix_final.webm');
        if (rtpPorts.length === 1) {
            return this.startTrackRecording('mix', 'final', rtpPorts[0]);
        }

        const inputs = rtpPorts.flatMap((p) => ['-protocol_whitelist', 'file,udp,rtp', '-i', `rtp://127.0.0.1:${p}?pkt_size=1200`]);
        const filter = `${rtpPorts.map((_, i) => `[${i}:a]`).join('')}amix=inputs=${rtpPorts.length}:duration=longest[aout]`;
        const args = ['-y', ...inputs, '-filter_complex', filter, '-map', '[aout]', '-acodec', 'libopus', '-b:a', '192k', outFile];

        const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
        this.mixProcess = { proc, outFile };
        return outFile;
    }

    async stop() {
        const results = [];
        for (const [, track] of this.tracks) {
            if (track.proc && !track.proc.killed) {
                track.proc.stdin?.end?.();
                track.proc.kill('SIGINT');
            }
            if (fs.existsSync(track.outFile)) {
                results.push({
                    kind: track.kind,
                    sourceId: track.sourceId,
                    path: track.outFile,
                    size: fs.statSync(track.outFile).size
                });
            }
        }
        if (this.mixProcess?.proc && !this.mixProcess.proc.killed) {
            this.mixProcess.proc.kill('SIGINT');
        }
        const mixPath = path.join(this.sessionDir, 'mix_final.webm');
        if (fs.existsSync(mixPath)) {
            results.push({ kind: 'mix', sourceId: 'final', path: mixPath, size: fs.statSync(mixPath).size });
        }
        return {
            sessionDir: this.sessionDir,
            durationMs: Date.now() - this.startedAt,
            tracks: results
        };
    }
}

/**
 * Analiza un archivo de audio con FFmpeg volumedetect.
 */
function analyzeAudioFile(filePath) {
    return new Promise((resolve) => {
        if (!fs.existsSync(filePath)) {
            resolve({ hasAudio: false, meanVolume: null, maxVolume: null });
            return;
        }
        const args = ['-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'];
        const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let stderr = '';
        proc.stderr.on('data', (d) => { stderr += d.toString(); });
        proc.on('close', () => {
            const meanMatch = stderr.match(/mean_volume:\s*([-\d.]+)\s*dB/);
            const maxMatch = stderr.match(/max_volume:\s*([-\d.]+)\s*dB/);
            const meanDb = meanMatch ? parseFloat(meanMatch[1]) : -91;
            const maxDb = maxMatch ? parseFloat(maxMatch[1]) : -91;
            const hasAudio = meanDb > -50 || maxDb > -40;
            resolve({ hasAudio, meanVolume: meanDb, maxVolume: maxDb });
        });
        proc.on('error', () => resolve({ hasAudio: true, meanVolume: null, maxVolume: null }));
    });
}

module.exports = { ProgramRecorder, analyzeAudioFile };
