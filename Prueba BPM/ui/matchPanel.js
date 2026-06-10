export class MatchPanel {
    constructor(container) {
        this.container = container;
        this._build();
    }

    _build() {
        this.container.innerHTML = `
            <h2>Sugerencias de Mezcla</h2>
            <div id="match-list" class="match-list">Sube una canción para ver sugerencias.</div>
        `;
        this.listEl = this.container.querySelector('#match-list');
    }

    renderMatches(matches) {
        if (!matches || matches.length === 0) {
            this.listEl.innerHTML = 'No se encontraron canciones compatibles. Prueba subir más música a la librería.';
            return;
        }

        this.listEl.innerHTML = matches.slice(0, 5).map(match => {
            const pct = Math.round(match.score * 100);
            let color = '#ff4466';
            if (pct >= 85) color = '#00ffc8';
            else if (pct >= 70) color = '#ffdd00';

            return `
                <div class="match-card">
                    <div class="match-title">${this.escape(match.song.filename)}</div>
                    <div class="match-score">
                        <div class="match-pct" style="color: ${color}">${pct}% Match</div>
                        <div class="match-details">
                            BPM: ${Math.round(match.song.bpm)} 
                            (${Math.round(match.metrics.bpmMatch * 100)}%)
                        </div>
                    </div>
                </div>
            `;
        }).join('');
    }

    clear() {
        this.listEl.innerHTML = 'Analizando compatibilidad...';
    }

    escape(str) {
        if (!str) return '';
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }
}
