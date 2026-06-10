/**
 * progressBar.js
 * ==============
 * Barra de progreso con fases para el análisis de IA.
 * Muestra etapa actual, porcentaje y animación suave.
 *
 * Uso:
 *   const bar = new AnalysisProgressBar(document.getElementById('progress-container'));
 *   bar.update(0.4, 'Extrayendo ritmo con IA…');
 *   bar.done('Análisis completo');
 *   bar.error('No se pudo cargar el motor de IA');
 */

export class AnalysisProgressBar {
    /**
     * @param {HTMLElement} container  El elemento que contendrá la barra.
     */
    constructor(container) {
        this.container = container;
        this._visible = false;
        this._build();
    }

    _build() {
        this.container.innerHTML = `
            <div class="apb-wrapper" id="apb-wrapper" role="status" aria-live="polite" aria-label="Progreso del análisis">
                <div class="apb-header">
                    <span class="apb-icon">🧠</span>
                    <span class="apb-label" id="apb-label">Inicializando…</span>
                    <span class="apb-pct" id="apb-pct">0%</span>
                </div>
                <div class="apb-track">
                    <div class="apb-fill" id="apb-fill"></div>
                    <div class="apb-shimmer"></div>
                </div>
                <div class="apb-method" id="apb-method"></div>
            </div>
        `;

        this._wrapper = this.container.querySelector('#apb-wrapper');
        this._label   = this.container.querySelector('#apb-label');
        this._pct     = this.container.querySelector('#apb-pct');
        this._fill    = this.container.querySelector('#apb-fill');
        this._method  = this.container.querySelector('#apb-method');

        this._injectStyles();
        this.hide();
    }

    _injectStyles() {
        if (document.getElementById('apb-styles')) return;
        const style = document.createElement('style');
        style.id = 'apb-styles';
        style.textContent = `
            .apb-wrapper {
                background: linear-gradient(135deg, rgba(255,255,255,0.04), rgba(255,255,255,0.02));
                border: 1px solid rgba(255,255,255,0.1);
                border-radius: 12px;
                padding: 14px 18px;
                margin: 12px 0;
                backdrop-filter: blur(8px);
                transition: opacity 0.3s ease;
            }
            .apb-header {
                display: flex;
                align-items: center;
                gap: 10px;
                margin-bottom: 10px;
            }
            .apb-icon {
                font-size: 18px;
                animation: apb-pulse 1.4s ease-in-out infinite;
            }
            .apb-label {
                flex: 1;
                font-size: 13px;
                color: rgba(255,255,255,0.85);
                font-family: 'Inter', Arial, sans-serif;
                letter-spacing: 0.02em;
            }
            .apb-pct {
                font-size: 12px;
                font-weight: 700;
                color: #00ffc8;
                min-width: 36px;
                text-align: right;
                font-variant-numeric: tabular-nums;
            }
            .apb-track {
                position: relative;
                height: 6px;
                background: rgba(255,255,255,0.08);
                border-radius: 99px;
                overflow: hidden;
            }
            .apb-fill {
                height: 100%;
                background: linear-gradient(90deg, #00ffc8, #00aaff);
                border-radius: 99px;
                width: 0%;
                transition: width 0.4s cubic-bezier(0.4, 0, 0.2, 1);
                box-shadow: 0 0 8px rgba(0,255,200,0.4);
            }
            .apb-fill.apb-error {
                background: linear-gradient(90deg, #ff4466, #ff8800);
                box-shadow: 0 0 8px rgba(255,68,102,0.4);
            }
            .apb-fill.apb-done {
                background: linear-gradient(90deg, #00ffc8, #00ff88);
                box-shadow: 0 0 12px rgba(0,255,136,0.5);
            }
            .apb-shimmer {
                position: absolute;
                top: 0; left: -60%;
                width: 60%;
                height: 100%;
                background: linear-gradient(90deg, transparent, rgba(255,255,255,0.25), transparent);
                animation: apb-shimmer 1.6s linear infinite;
            }
            .apb-method {
                font-size: 10px;
                color: rgba(255,255,255,0.35);
                margin-top: 6px;
                font-family: 'Courier New', monospace;
                letter-spacing: 0.04em;
            }
            @keyframes apb-pulse {
                0%, 100% { transform: scale(1); }
                50% { transform: scale(1.2); }
            }
            @keyframes apb-shimmer {
                from { left: -60%; }
                to   { left: 120%; }
            }
        `;
        document.head.appendChild(style);
    }

    /**
     * Muestra la barra y actualiza estado.
     * @param {number} fraction  0.0 – 1.0
     * @param {string} message   Texto de etapa
     */
    update(fraction, message) {
        this.show();
        this._fill.classList.remove('apb-error', 'apb-done');
        const pct = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
        this._fill.style.width = `${pct}%`;
        this._pct.textContent = `${pct}%`;
        if (message) this._label.textContent = message;
    }

    /**
     * Marca la barra como completada (verde brillante).
     * @param {string} message   Mensaje final
     * @param {string} method    Nombre del método usado (opcional)
     */
    done(message = 'Análisis completo', method = '') {
        this.update(1, message);
        this._fill.classList.add('apb-done');
        this._pct.textContent = '✓';
        this._method.textContent = method ? `método: ${method}` : '';

        // Auto-ocultar después de 3 segundos
        setTimeout(() => this.hide(), 3000);
    }

    /**
     * Marca la barra con error (naranja) y muestra mensaje.
     * @param {string} message
     */
    error(message = 'Error en el análisis') {
        this.show();
        this._fill.classList.add('apb-error');
        this._fill.style.width = '100%';
        this._pct.textContent = '!';
        this._label.textContent = message;
        this._method.textContent = 'usando modo algorítmico como respaldo';
    }

    show() {
        if (!this._visible) {
            this._wrapper.style.display = '';
            this._wrapper.style.opacity = '1';
            this._visible = true;
        }
    }

    hide() {
        this._wrapper.style.display = 'none';
        this._visible = false;
    }

    reset() {
        this._fill.style.width = '0%';
        this._fill.classList.remove('apb-error', 'apb-done');
        this._pct.textContent = '0%';
        this._label.textContent = 'Inicializando…';
        this._method.textContent = '';
        this.hide();
    }
}
