export const logger = {
    info: (...args) => console.log('[INFO]', ...args),
    warn: (...args) => console.warn('[WARN]', ...args),
    error: (...args) => console.error('[ERR]', ...args)
};

export function profile(name, fn) {
    const start = `${name}-start`;
    const end = `${name}-end`;
    performance.mark(start);
    const result = fn();
    performance.mark(end);
    performance.measure(name, start, end);
    const m = performance.getEntriesByName(name).pop();
    if (m) logger.info(`${name}: ${m.duration.toFixed(1)}ms`);
    return result;
}

export async function profileAsync(name, fn) {
    const start = `${name}-start`;
    const end = `${name}-end`;
    performance.mark(start);
    const result = await fn();
    performance.mark(end);
    performance.measure(name, start, end);
    const m = performance.getEntriesByName(name).pop();
    if (m) logger.info(`${name}: ${m.duration.toFixed(1)}ms`);
    return result;
}
