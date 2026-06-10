/**
 * Chat y presencia del editor de capítulo (panel derecho).
 */
import {
    escapeChatHtml,
    buildReplyToPayload,
    truncateChatText
} from './chatRepliesShared.js';
import { normalizeEmail } from './scheduleRoute.js';
import {
    renderUnifiedChatMessage,
    renderChatEmptyState,
    highlightChatMessage,
    alignChatReplyQuoteTails,
    createChatPresenceDisplay,
    buildMessageStatsFromChat,
    applyPresenceLayoutMode
} from './chatUi.js';

const ONLINE_MS = 45_000;
const SPEAK_THRESHOLD = 0.018;
/** Evita bloquear la UI si el capítulo acumuló miles de mensajes. */
const MAX_CHAT_RENDER = 120;

let sharedAudioCtx = null;

function getSpeakingAudioContext() {
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
        sharedAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    return sharedAudioCtx;
}

export function editorPresenceKey(email) {
    return normalizeEmail(email).replace(/\./g, '_');
}

export function isEditorOnline(info, now = Date.now()) {
    if (!info) return false;
    const seen = Number(info.last_seen ?? info.ts ?? 0);
    return now - seen < ONLINE_MS;
}

/**
 * @param {object} opts
 */
export function createEditorChatController(opts) {
    const {
        getCapData,
        getMyIdentity,
        onSendMessage,
        onSpeakingMonitorsChanged,
        elements
    } = opts;

    const {
        presenceEl,
        presenceHintEl,
        chatList,
        chatInput,
        chatSend,
        chatCounter,
        replyPreviewEl,
        replyPreviewTextEl,
        replyPreviewCancelEl,
        notificationsEl
    } = elements;

    let replyTarget = null;
    let lastMessageCount = 0;
    const dismissedNotifIds = new Set();
    const speakingIds = new Set();
    const audioMonitors = new Map();
    let presenceDisplay = null;

    if (presenceEl) {
        presenceDisplay = createChatPresenceDisplay(presenceEl, presenceHintEl);
        applyPresenceLayoutMode(presenceEl.closest('.rc-chat-presence-wrap') || presenceEl.parentElement);
    }

    function getMessages() {
        const raw = getCapData()?.edit_chat || [];
        const slice = raw.length > 400 ? raw.slice(-400) : raw;
        const offset = raw.length - slice.length;
        return slice.map((m, i) => ({
            ...m,
            id: m.id || `legacy_${offset + i}_${m.ts || 0}`
        }));
    }

    function buildPresenceUsers(editores = {}) {
        const now = Date.now();
        const me = getMyIdentity();
        const users = [];

        if (me.email) {
            users.push({
                uid: me.uid || me.email,
                id: me.uid || me.email,
                email: me.email,
                nombre: me.nombre,
                photoURL: me.photoURL,
                last_seen: Date.now(),
                online: true
            });
        }

        Object.values(editores).forEach((info) => {
            const email = normalizeEmail(info?.email);
            if (!email || email === me.email || !isEditorOnline(info, now)) return;
            users.push({
                uid: info.uid || email,
                id: info.uid || email,
                email,
                nombre: info.nombre || email,
                photoURL: info.photoURL,
                last_seen: info.last_seen || info.ts,
                online: true
            });
        });

        return users;
    }

    function renderPresence(editores = {}) {
        if (!presenceDisplay) return;
        presenceDisplay.setUsers(buildPresenceUsers(editores));
        presenceDisplay.setSpeakingIds(speakingIds);
        refreshPresenceMessageStats();
    }

    function refreshPresenceSpeaking() {
        presenceDisplay?.setSpeakingIds(speakingIds);
    }

    function refreshPresenceMessageStats() {
        if (!presenceDisplay) return;
        const messages = getMessages();
        const sample = messages.length > 300 ? messages.slice(-300) : messages;
        const stats = buildMessageStatsFromChat(sample, { uidKey: 'uid', tsKey: 'ts' });
        presenceDisplay.setMessageStats(stats);
    }

    function jumpToMessage(messageId) {
        highlightChatMessage(chatList, messageId);
    }

    function renderNotifications() {
        if (!notificationsEl) return;
        const me = getMyIdentity();
        const fromDb = getCapData()?.edit_chat_notifications || [];
        const pending = fromDb.filter((n) => {
            if (n.dismissed || dismissedNotifIds.has(n.ts)) return false;
            return n.target_uid === me.uid || normalizeEmail(n.target_email) === me.email;
        });
        if (!pending.length) {
            notificationsEl.hidden = true;
            notificationsEl.innerHTML = '';
            return;
        }
        notificationsEl.hidden = false;
        notificationsEl.innerHTML = '';
        pending.slice(-3).forEach((notif) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'edit-chat-notify-chip';
            const preview = notif.reply_text_preview
                ? `: «${escapeChatHtml(notif.reply_text_preview)}»`
                : '';
            btn.innerHTML = `<strong>${escapeChatHtml(notif.from_nombre)}</strong> te respondió${preview}`;
            btn.addEventListener('click', () => {
                dismissedNotifIds.add(notif.ts);
                renderNotifications();
                if (notif.message_id) jumpToMessage(notif.message_id);
            });
            notificationsEl.appendChild(btn);
        });
    }

    function setReplyTarget(msg) {
        replyTarget = msg;
        if (!replyPreviewEl || !replyPreviewTextEl) return;
        if (!msg) {
            replyPreviewEl.hidden = true;
            return;
        }
        replyPreviewEl.hidden = false;
        const name = msg.nombre || msg.email || 'Locutor';
        const preview = truncateChatText(msg.texto || msg.text || '', 120);
        replyPreviewTextEl.textContent = `${name}: ${preview}`;
        requestAnimationFrame(() => {
            replyPreviewEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            chatInput?.focus();
        });
    }

    function renderChat() {
        if (!chatList) return;
        const messages = getMessages();
        const me = getMyIdentity();

        if (!messages.length) {
            renderChatEmptyState(chatList, 'Sin mensajes. Escribe al equipo de edición.');
            lastMessageCount = 0;
            return;
        }

        const truncated = messages.length > MAX_CHAT_RENDER;
        const visible = truncated ? messages.slice(-MAX_CHAT_RENDER) : messages;

        chatList.innerHTML = '';
        if (truncated) {
            const note = document.createElement('p');
            note.className = 'edit-chat-truncated-note';
            note.textContent = `Mostrando los últimos ${MAX_CHAT_RENDER} de ${messages.length} mensajes.`;
            chatList.appendChild(note);
        }
        visible.forEach((m) => {
            const isMe = normalizeEmail(m.email) === me.email || m.uid === me.uid;
            renderUnifiedChatMessage(chatList, {
                messageId: m.id,
                isMine: isMe,
                nombre: m.nombre || m.email || 'Locutor',
                photoURL: m.photoURL,
                texto: m.texto || m.text || '',
                timestamp: m.ts,
                replyTo: m.reply_to,
                onJumpToReply: m.reply_to?.message_id
                    ? () => jumpToMessage(m.reply_to.message_id)
                    : null,
                onReply: () => {
                    setReplyTarget(m);
                    chatInput?.focus();
                }
            });
        });

        requestAnimationFrame(() => alignChatReplyQuoteTails(chatList));

        const grew = messages.length > lastMessageCount;
        lastMessageCount = messages.length;
        if (grew) chatList.scrollTop = chatList.scrollHeight;
    }

    function updateCharCounter() {
        const len = (chatInput?.value || '').length;
        if (chatCounter) {
            chatCounter.textContent = `${len}/300`;
            chatCounter.classList.toggle('rc-chat-counter--warn', len > 280);
        }
        if (chatSend) chatSend.disabled = len === 0 || len > 300;
    }

    function buildOutgoingMessage(text) {
        const me = getMyIdentity();
        const msg = {
            id: `em_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            uid: me.uid,
            email: me.email,
            nombre: me.nombre,
            photoURL: me.photoURL || null,
            texto: text,
            ts: Date.now()
        };
        if (replyTarget) {
            msg.reply_to = buildReplyToPayload(replyTarget, { nameKey: 'nombre', textKey: 'texto' });
        }
        return msg;
    }

    async function submitMessage() {
        const text = (chatInput?.value || '').trim();
        if (!text || text.length > 300) return;
        const msg = buildOutgoingMessage(text);
        const quoted = replyTarget;
        await onSendMessage(msg, { quoted, previous: getMessages() });
        if (chatInput) chatInput.value = '';
        setReplyTarget(null);
        updateCharCounter();
    }

    function onIncomingMessages(prevMessages, nextMessages) {
        if (nextMessages.length > prevMessages.length) {
            renderNotifications();
        }
    }

    function attachSpeakingMonitor(email, stream, aliasIds = []) {
        const key = normalizeEmail(email);
        if (!key || !stream) return;
        detachSpeakingMonitor(email);
        try {
            const ctx = getSpeakingAudioContext();
            if (ctx.state === 'suspended') void ctx.resume();
            const source = ctx.createMediaStreamSource(stream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            analyser.smoothingTimeConstant = 0.35;
            source.connect(analyser);
            const aliases = new Set([key]);
            aliasIds.forEach((id) => {
                if (!id) return;
                aliases.add(String(id));
                const norm = normalizeEmail(id);
                if (norm) aliases.add(norm);
            });
            audioMonitors.set(key, {
                analyser,
                data: new Uint8Array(analyser.frequencyBinCount),
                ctx,
                source,
                aliases
            });
            onSpeakingMonitorsChanged?.(audioMonitors.size);
        } catch (_) {}
    }

    function detachSpeakingMonitor(email) {
        const key = normalizeEmail(email);
        const mon = audioMonitors.get(key);
        if (mon) {
            mon.aliases?.forEach((a) => speakingIds.delete(a));
            try { mon.source?.disconnect(); } catch (_) {}
        }
        audioMonitors.delete(key);
        speakingIds.delete(key);
        onSpeakingMonitorsChanged?.(audioMonitors.size);
    }

    function speakingSetsEqual(a, b) {
        if (a.size !== b.size) return false;
        for (const id of a) if (!b.has(id)) return false;
        return true;
    }

    function tickSpeakingDetection() {
        if (audioMonitors.size === 0) return;
        const nextSpeaking = new Set();
        audioMonitors.forEach((mon) => {
            if (mon.ctx?.state === 'suspended') void mon.ctx.resume();
            mon.analyser.getByteTimeDomainData(mon.data);
            let sum = 0;
            for (let i = 0; i < mon.data.length; i++) {
                const v = (mon.data[i] - 128) / 128;
                sum += v * v;
            }
            const rms = Math.sqrt(sum / mon.data.length);
            if (rms > SPEAK_THRESHOLD) mon.aliases.forEach((a) => nextSpeaking.add(a));
        });
        if (speakingSetsEqual(speakingIds, nextSpeaking)) return;
        speakingIds.clear();
        nextSpeaking.forEach((e) => speakingIds.add(e));
        presenceDisplay?.setSpeakingIds(speakingIds);
    }

    function clearAllSpeakingMonitors() {
        [...audioMonitors.keys()].forEach((key) => detachSpeakingMonitor(key));
    }

    function hasSpeakingMonitors() {
        return audioMonitors.size > 0;
    }

    function wireUi() {
        chatSend?.addEventListener('click', () => { void submitMessage(); });
        chatInput?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void submitMessage();
            }
        });
        chatInput?.addEventListener('input', updateCharCounter);
        replyPreviewCancelEl?.addEventListener('click', () => setReplyTarget(null));
        updateCharCounter();
    }

    wireUi();

    return {
        renderChat,
        renderPresence,
        refreshPresenceSpeaking,
        refreshPresenceMessageStats,
        renderNotifications,
        setReplyTarget,
        buildOutgoingMessage,
        submitMessage,
        onIncomingMessages,
        attachSpeakingMonitor,
        detachSpeakingMonitor,
        clearAllSpeakingMonitors,
        hasSpeakingMonitors,
        tickSpeakingDetection,
        getSpeakingIds: () => speakingIds,
        destroy: () => presenceDisplay?.destroy(),
        jumpToMessage
    };
}
