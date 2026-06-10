# Radio Cola — Servidor de audio central

Consola en la nube: mezcla, grabación multipista y distribución. Los locutores publican audio desde `transmisor.html`; los oyentes reciben la mezcla desde `index.html`.

## Requisitos (VPS)

- Node.js 20+
- FFmpeg en PATH
- Puertos UDP `40000–49999` abiertos (WebRTC)
- Variable `MEDIASOUP_ANNOUNCED_IP` = IP pública del VPS

## Instalación

```bash
cd audio-server
npm install
MEDIASOUP_ANNOUNCED_IP=TU_IP_PUBLICA npm start
```

## Variables de entorno

| Variable | Default | Descripción |
|----------|---------|-------------|
| `AUDIO_HTTP_PORT` | 4443 | Puerto HTTP + WebSocket |
| `MEDIASOUP_ANNOUNCED_IP` | — | IP pública para candidatos ICE |
| `RECORDINGS_DIR` | `./recordings` | Carpeta de grabaciones locales |
| `RTC_MIN_PORT` / `RTC_MAX_PORT` | 40000–49999 | Rango RTP |

## Arquitectura

```
Locutores (transmisor) ──WebRTC──► mediasoup SFU
                                        ├── Mezcla → oyentes (index)
                                        ├── FFmpeg → mix_final.webm
                                        ├── FFmpeg → mic_*.webm
                                        └── FFmpeg → music_*.webm
```

## Icecast (opcional)

Para emitir a oyentes fuera del navegador, pipe la salida FFmpeg a Icecast:

```bash
ffmpeg -i rtp://... -f mp3 icecast://source:pass@host:8000/live
```

Configura `AUDIO_SERVER_WS_URL` en el frontend apuntando a `wss://tu-vps:4443/audio-signal`.
