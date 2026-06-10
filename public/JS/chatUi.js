/**
 * UI compartida: mensajes de chat y presencia (franja móvil / nube escritorio).
 */
import {
    escapeChatHtml,
    formatChatMessageDateTime,
    appendChatReplyToLine,
    alignChatReplyQuoteTails,
    buildReplyToPayload
} from './chatRepliesShared.js';

export { alignChatReplyQuoteTails };

export { buildReplyToPayload, escapeChatHtml, formatChatMessageDateTime };

const PRESENCE_MAX_VISIBLE = 15;
const ROTATE_MS = 8000;
const ONLINE_MS = 45_000;

export function chatAvatarUrl(nombre, photoURL) {
    if (photoURL) return photoURL;
    return `https://ui-avatars.com/api/?name=${encodeURIComponent(nombre || 'U')}&background=7c5cff&color=fff&size=80`;
}

/**
 * @param {HTMLElement} container
 * @param {object} opts
 */
export function renderUnifiedChatMessage(container, opts) {
    const {
        messageId,
        isMine = false,
        nombre = 'Usuario',
        photoURL = null,
        texto = '',
        textKey = 'texto',
        timestamp = null,
        replyTo = null,
        onReply = null,
        onJumpToReply = null,
        showReplyButton = true
    } = opts;

    const text = opts[textKey] ?? texto ?? '';
    if (!text && !replyTo) return null;

    const { timeShort, dateTimeFull } = formatChatMessageDateTime(timestamp);

    const row = document.createElement('div');
    row.className = `rc-chat-msg${isMine ? ' rc-chat-msg--mine' : ''}`;
    if (messageId) row.dataset.messageId = messageId;
    if (replyTo?.message_id) {
        row.classList.add('rc-chat-msg--has-quote');
        row.dataset.replyToId = replyTo.message_id;
    }

    const avatar = document.createElement(photoURL ? 'img' : 'div');
    avatar.className = 'rc-chat-msg__avatar';
    if (photoURL) {
        avatar.src = photoURL;
        avatar.alt = '';
        avatar.referrerPolicy = 'no-referrer';
    } else {
        avatar.textContent = (nombre || 'U').charAt(0).toUpperCase();
    }

    const body = document.createElement('div');
    body.className = 'rc-chat-msg__body';

    const head = document.createElement('div');
    head.className = 'rc-chat-msg__head';
    head.innerHTML = `
        <strong class="rc-chat-msg__name">${escapeChatHtml(nombre)}</strong>
        <time class="rc-chat-msg__time" title="${escapeChatHtml(dateTimeFull)}">${timeShort}</time>
    `;

    const bubble = document.createElement('div');
    bubble.className = 'rc-chat-msg__bubble';
    if (replyTo?.message_id) {
        appendChatReplyToLine(bubble, replyTo, onJumpToReply);
    }
    const span = document.createElement('span');
    span.className = 'rc-chat-msg__text';
    span.textContent = text;
    bubble.appendChild(span);

    body.appendChild(head);
    body.appendChild(bubble);

    if (showReplyButton && onReply) {
        const actions = document.createElement('div');
        actions.className = 'rc-chat-msg__actions';
        const replyBtn = document.createElement('button');
        replyBtn.type = 'button';
        replyBtn.className = 'rc-chat-msg__reply-btn chat-msg-reply-btn';
        replyBtn.textContent = 'Responder';
        replyBtn.addEventListener('click', onReply);
        actions.appendChild(replyBtn);
        body.appendChild(actions);
    }

    row.appendChild(avatar);
    row.appendChild(body);
    container.appendChild(row);
    return row;
}

export function renderChatEmptyState(container, text = 'Sin mensajes aún.') {
    if (!container) return;
    container.innerHTML = `<p class="rc-chat-empty">${escapeChatHtml(text)}</p>`;
}

export function highlightChatMessage(container, messageId) {
    const el = container?.querySelector(`[data-message-id="${messageId}"]`);
    if (!el) return false;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('rc-chat-msg--highlight');
    setTimeout(() => el.classList.remove('rc-chat-msg--highlight'), 2200);
    requestAnimationFrame(() => alignChatReplyQuoteTails(container));
    return true;
}

/**
 * Calcula puntuación de interacción para ordenar avatares visibles.
 */
export function scoreChatPresence(user, messageStats = {}, now = Date.now()) {
    const uid = user.uid || user.id || user.email;
    const stats = messageStats[uid] || messageStats[user.email] || {};
    const count = stats.count || 0;
    const lastMsg = stats.lastTs || 0;
    const lastSeen = user.last_seen || user.ts || 0;
    const online = user.online !== false && (now - lastSeen < ONLINE_MS);
    const minsSinceMsg = lastMsg ? (now - lastMsg) / 60000 : 999;
    const recency = lastMsg ? Math.max(0, 50 - minsSinceMsg) : 0;
    return (online ? 200 : 0) + count * 12 + recency + (user.speaking ? 40 : 0);
}

export function buildMessageStatsFromChat(messages, {
    uidKey = 'uid',
    tsKey = 'ts',
    windowMs = 30 * 60 * 1000
} = {}) {
    const now = Date.now();
    const stats = {};
    messages.forEach((m) => {
        const uid = m[uidKey] || m.uid;
        if (!uid) return;
        let ts = m[tsKey] || m.timestamp;
        if (ts?.toDate) ts = ts.toDate().getTime();
        else if (ts?.seconds) ts = ts.seconds * 1000;
        else if (typeof ts === 'number' && ts < 1e12) ts *= 1000;
        else if (typeof ts !== 'number') ts = now;
        if (now - ts > windowMs) return;
        if (!stats[uid]) stats[uid] = { count: 0, lastTs: 0 };
        stats[uid].count += 1;
        stats[uid].lastTs = Math.max(stats[uid].lastTs, ts);
    });
    return stats;
}

/**
 * Control de presencia con rotación (máx. 15) por interacción.
 */
export function createChatPresenceDisplay(container, hintEl, options = {}) {
    const maxVisible = options.maxVisible ?? PRESENCE_MAX_VISIBLE;
    const rotateMs = options.rotateMs ?? ROTATE_MS;
    let users = [];
    let messageStats = {};
    let speakingIds = new Set();
    let rotateOffset = 0;
    let rotateTimer = null;

    function sortedUsers() {
        return [...users]
            .map((u) => ({
                ...u,
                _score: scoreChatPresence(
                    {
                        ...u,
                        speaking: speakingIds.has(u.uid || u.id) || speakingIds.has(u.email)
                    },
                    messageStats
                )
            }))
            .sort((a, b) => b._score - a._score);
    }

    function visibleSlice() {
        const sorted = sortedUsers();
        if (sorted.length <= maxVisible) return sorted;
        const out = [];
        for (let i = 0; i < maxVisible; i++) {
            out.push(sorted[(rotateOffset + i) % sorted.length]);
        }
        return out;
    }

    function presenceKeysForUser(u) {
        const keys = new Set();
        if (u.uid) keys.add(String(u.uid));
        if (u.id) keys.add(String(u.id));
        if (u.email) keys.add(String(u.email));
        return keys;
    }

    function isUserSpeaking(u) {
        for (const k of presenceKeysForUser(u)) {
            if (speakingIds.has(k)) return true;
        }
        return false;
    }

    function applySpeakingClass(wrap, u) {
        wrap.classList.toggle('speaking', isUserSpeaking(u));
    }

    function refreshSpeakingClasses() {
        if (!container) return;
        container.querySelectorAll('.rc-chat-presence__item[data-presence-id]').forEach((wrap) => {
            const id = wrap.dataset.presenceId;
            const u = users.find((user) => {
                const keys = presenceKeysForUser(user);
                return keys.has(id);
            });
            if (u) applySpeakingClass(wrap, u);
        });
    }

    function renderPresenceItem(u, i, { animate = true } = {}) {
        const id = u.uid || u.id || u.email;
        const wrap = document.createElement('div');
        wrap.className = 'rc-chat-presence__item';
        if (animate) wrap.classList.add('rc-chat-presence__item--enter');
        wrap.dataset.presenceId = String(id);
        wrap.title = u.nombre || u.name || id;
        if (animate) wrap.style.animationDelay = `${i * 40}ms`;

        const halo = document.createElement('span');
        halo.className = 'rc-chat-presence__halo';
        halo.setAttribute('aria-hidden', 'true');
        wrap.appendChild(halo);

        if (u.photoURL) {
            const img = document.createElement('img');
            img.className = 'rc-chat-presence__avatar';
            img.src = u.photoURL;
            img.alt = '';
            img.referrerPolicy = 'no-referrer';
            wrap.appendChild(img);
        } else {
            const init = document.createElement('span');
            init.className = 'rc-chat-presence__initial';
            init.textContent = (u.nombre || u.name || '?').charAt(0).toUpperCase();
            wrap.appendChild(init);
        }

        const dot = document.createElement('span');
        dot.className = 'rc-chat-presence__online';
        dot.setAttribute('aria-hidden', 'true');
        wrap.appendChild(dot);

        applySpeakingClass(wrap, u);
        return wrap;
    }

    function render() {
        if (!container) return;
        const sorted = sortedUsers();
        const visible = visibleSlice();
        const extra = Math.max(0, sorted.length - maxVisible);

        if (hintEl) {
            if (!sorted.length) {
                hintEl.textContent = options.emptyHint || 'Nadie conectado en el chat ahora.';
            } else {
                hintEl.textContent = options.activeHint
                    || `${sorted.length} en el chat · punto verde = en línea · halo = hablando`;
            }
        }

        container.innerHTML = '';
        visible.forEach((u, i) => {
            container.appendChild(renderPresenceItem(u, i));
        });

        if (extra > 0) {
            const more = document.createElement('span');
            more.className = 'rc-chat-presence__more';
            more.textContent = `+${extra}`;
            more.title = `${extra} más en rotación`;
            container.appendChild(more);
        }
    }

    function startRotation() {
        stopRotation();
        rotateTimer = setInterval(() => {
            const n = users.length;
            if (n <= maxVisible) return;
            rotateOffset = (rotateOffset + 1) % n;
            render();
        }, rotateMs);
    }

    function stopRotation() {
        if (rotateTimer) clearInterval(rotateTimer);
        rotateTimer = null;
    }

    function setUsers(list) {
        users = list || [];
        render();
        if (users.length > maxVisible) startRotation();
        else stopRotation();
    }

    function setMessageStats(stats) {
        messageStats = stats || {};
        render();
    }

    function setSpeakingIds(ids) {
        speakingIds = ids instanceof Set ? ids : new Set(ids || []);
        refreshSpeakingClasses();
    }

    function destroy() {
        stopRotation();
        if (container) container.innerHTML = '';
    }

    return {
        setUsers,
        setMessageStats,
        setSpeakingIds,
        render,
        destroy,
        sortedUsers
    };
}

export function applyPresenceLayoutMode(wrapEl) {
    if (!wrapEl) return;
    const isMobile = document.documentElement.classList.contains('device-mobile')
        || document.documentElement.classList.contains('device-tablet');
    const presence = wrapEl.querySelector('.rc-chat-presence');
    if (!presence) return;
    presence.classList.toggle('rc-chat-presence--strip', isMobile);
    presence.classList.toggle('rc-chat-presence--cloud', !isMobile);
}
