/**
 * Utilidades compartidas para respuestas con cita en chats.
 */

export function escapeChatHtml(unsafe) {
    if (unsafe == null) return '';
    return String(unsafe)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

export function truncateChatText(text, maxLen = 100) {
    const t = String(text || '').trim();
    if (t.length <= maxLen) return t;
    return `${t.slice(0, maxLen - 1)}…`;
}

/** @returns {{ timeShort: string, dateTimeFull: string, epochSec: number|null }} */
export function formatChatMessageDateTime(ts) {
    let date = null;
    if (ts?.toDate) date = ts.toDate();
    else if (typeof ts?.seconds === 'number') date = new Date(ts.seconds * 1000);
    else if (typeof ts === 'number') date = new Date(ts);
    else if (ts instanceof Date) date = ts;

    if (!date || Number.isNaN(date.getTime())) {
        return { timeShort: '--:--', dateTimeFull: '', epochSec: null };
    }

    return {
        timeShort: date.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' }),
        dateTimeFull: date.toLocaleString('es-CL', {
            weekday: 'short',
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit'
        }),
        epochSec: Math.floor(date.getTime() / 1000)
    };
}

/**
 * @param {object} msg — mensaje citado (debe tener id, uid y nombre/texto)
 * @param {{ nameKey?: string, textKey?: string }} [keys]
 */
export function buildReplyToPayload(msg, keys = {}) {
    const nameKey = keys.nameKey || 'nombre';
    const textKey = keys.textKey || 'texto';
    return {
        message_id: msg.id,
        author_uid: msg.uid,
        author_name: msg[nameKey] || msg.name || 'Usuario',
        text_preview: truncateChatText(msg[textKey] || msg.text || msg.texto || '', 120)
    };
}

export function findChatMessageById(messages, messageId) {
    return messages.find((m) => m.id === messageId) || null;
}

/** Texto del preview al componer: "Nombre (mensaje…)" */
export function formatReplyPreviewText(msg, keys = {}) {
    const nameKey = keys.nameKey || 'nombre';
    const textKey = keys.textKey || 'texto';
    const name = msg[nameKey] || msg.name || 'Usuario';
    const text = truncateChatText(msg[textKey] || msg.text || msg.texto || '', 80);
    return `${name} (${text})`;
}

/**
 * Globo de cita dentro del mensaje de respuesta (clic salta al mensaje original).
 */
export function appendChatReplyToLine(parent, replyTo, onJumpToQuoted) {
    if (!parent || !replyTo?.message_id) return null;

    const bubble = document.createElement('button');
    bubble.type = 'button';
    bubble.className = 'chat-reply-quote-bubble chat-reply-quote-bubble--tail-up';
    bubble.dataset.quoteTargetId = replyTo.message_id;
    bubble.setAttribute('aria-label', `Ir al mensaje de ${replyTo.author_name || 'Usuario'}`);

    const needle = document.createElement('span');
    needle.className = 'chat-reply-quote-bubble__needle';
    needle.setAttribute('aria-hidden', 'true');

    const author = document.createElement('span');
    author.className = 'chat-reply-quote-bubble__author';
    author.textContent = replyTo.author_name || 'Usuario';

    const preview = document.createElement('span');
    preview.className = 'chat-reply-quote-bubble__text';
    preview.textContent = replyTo.text_preview || '';

    bubble.append(needle, author, preview);

    if (typeof onJumpToQuoted === 'function') {
        bubble.addEventListener('click', (e) => {
            e.stopPropagation();
            onJumpToQuoted();
        });
    }

    parent.insertBefore(bubble, parent.firstChild);
    return bubble;
}

/** Orienta la aguja de cada cita hacia el mensaje original en la lista. */
export function alignChatReplyQuoteTails(container) {
    if (!container) return;

    container.querySelectorAll('.chat-reply-quote-bubble[data-quote-target-id]').forEach((quoteEl) => {
        const quotedId = quoteEl.dataset.quoteTargetId;
        const replyRow = quoteEl.closest('[data-message-id]');
        const quotedEl = container.querySelector(`[data-message-id="${quotedId}"]`);
        if (!replyRow || !quotedEl) return;

        const replyRect = replyRow.getBoundingClientRect();
        const quotedRect = quotedEl.getBoundingClientRect();
        const quoteRect = quoteEl.getBoundingClientRect();
        const pointsUp = quotedRect.top + quotedRect.height * 0.5 < replyRect.top + replyRect.height * 0.35;

        quoteEl.classList.toggle('chat-reply-quote-bubble--tail-up', pointsUp);
        quoteEl.classList.toggle('chat-reply-quote-bubble--tail-down', !pointsUp);

        const targetX = quotedRect.left + quotedRect.width * 0.5;
        const quoteX = quoteRect.left + quoteRect.width * 0.5;
        const shift = Math.max(-56, Math.min(56, targetX - quoteX));
        quoteEl.style.setProperty('--quote-tail-shift', `${Math.round(shift)}px`);
    });
}
