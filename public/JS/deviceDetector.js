/**
 * Detección de dispositivo por ancho de viewport (mobile / tablet / desktop).
 * Añade clases en <html> y variables CSS para ajustar el layout.
 */

export const DEVICE_BREAKPOINTS = {
    mobileMax: 767,
    tabletMax: 1023,
    tabletMin: 768,
    desktopMin: 1024
};

export function getDeviceType(width = window.innerWidth) {
    if (width <= DEVICE_BREAKPOINTS.mobileMax) return 'mobile';
    if (width <= DEVICE_BREAKPOINTS.tabletMax) return 'tablet';
    return 'desktop';
}

export function applyDeviceClasses() {
    const type = getDeviceType();
    const root = document.documentElement;

    root.classList.remove('device-mobile', 'device-tablet', 'device-desktop');
    root.classList.add(`device-${type}`);
    root.dataset.device = type;

    root.style.setProperty('--viewport-width', `${window.innerWidth}px`);
    root.style.setProperty('--viewport-height', `${window.innerHeight}px`);
    root.style.setProperty('--app-header-height', '68px');

    return type;
}

/**
 * @param {(device: string) => void} [onChange] — se ejecuta cuando cambia mobile/tablet/desktop
 * @returns {() => void} limpiar listeners
 */
export function initDeviceDetector(onChange) {
    let current = applyDeviceClasses();
    let resizeTimer;

    const handleResize = () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            const next = applyDeviceClasses();
            if (next !== current) {
                const prev = current;
                current = next;
                onChange?.(next, prev);
                window.dispatchEvent(
                    new CustomEvent('devicechange', { detail: { device: next, previous: prev } })
                );
            } else {
                applyDeviceClasses();
            }
        }, 120);
    };

    window.addEventListener('resize', handleResize, { passive: true });
    window.addEventListener('orientationchange', handleResize, { passive: true });

    return () => {
        clearTimeout(resizeTimer);
        window.removeEventListener('resize', handleResize);
        window.removeEventListener('orientationchange', handleResize);
    };
}
