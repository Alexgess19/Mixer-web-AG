import { getAllSongs } from '../firebase/songRepository.js';

export class SongLibrary {
    constructor(container) {
        this.container = container;
        this.songs = [];
        this._build();
    }

    _build() {
        this.container.innerHTML = `
            <div class="library-header">
                <h2>Librería</h2>
                <button id="lib-refresh">↻</button>
            </div>
            <div id="lib-list" class="library-list">Cargando...</div>
        `;
        
        this.container.querySelector('#lib-refresh').addEventListener('click', () => this.load());
        this.listEl = this.container.querySelector('#lib-list');
    }

    async load() {
        this.listEl.innerHTML = 'Cargando canciones...';
        try {
            this.songs = await getAllSongs();
            this.render();
        } catch (err) {
            console.error(err);
            this.listEl.innerHTML = 'Error al cargar la librería.';
        }
    }

    render() {
        if (this.songs.length === 0) {
            this.listEl.innerHTML = 'No hay canciones analizadas aún.';
            return;
        }

        this.listEl.innerHTML = this.songs.map(song => `
            <div class="lib-item">
                <div class="lib-item-title">${this.escape(song.filename)}</div>
                <div class="lib-item-meta">
                    <span>BPM: ${Math.round(song.bpm)}</span>
                    <span>Groove: ${Math.round(song.groove)}%</span>
                </div>
            </div>
        `).join('');
    }

    getSongs() {
        return this.songs;
    }

    escape(str) {
        if (!str) return '';
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }
}
