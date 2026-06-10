const fs = require('fs');
let code = fs.readFileSync('public/JS/editor.js', 'utf8');

const target = `function applyTimelineViewAnchorSec(anchorSec, anchorViewportX = null) {
    const m = getTimelineScrollMetrics();
    if (!m || !timelineScroll || !playheadLine) return;
    const sec = Math.max(0, Math.min(totalDurationSec, anchorSec));
    const contentX = secToPx(sec);
    const focusX = timelineFocusViewportX(m, anchorViewportX);

    if (m.maxScroll <= 1 || m.scrollW <= m.clientW + 1) {
        setTimelineScrollLeft(0);
        playheadLine.style.left = \`\${Math.max(0, Math.min(contentX, m.viewportW - 2))}px\`;
        return;
    }

    const scroll = Math.max(0, Math.min(m.maxScroll, contentX - focusX));
    setTimelineScrollLeft(scroll);
    playheadLine.style.left = \`\${contentX - scroll}px\`;
}`;

const replacement = `function applyTimelineViewAnchorSec(anchorSec, anchorViewportX = null) {
    const m = getTimelineScrollMetrics();
    if (!m || !timelineScroll || !playheadLine) return;
    const sec = Math.max(0, Math.min(totalDurationSec, anchorSec));
    const contentX = secToPx(sec);
    const focusX = timelineFocusViewportX(m, anchorViewportX);

    const playheadPx = secToPx(playheadSec);

    if (m.maxScroll <= 1 || m.scrollW <= m.clientW + 1) {
        setTimelineScrollLeft(0);
        playheadLine.style.left = \`\${Math.max(0, Math.min(playheadPx, m.viewportW - 2))}px\`;
        return;
    }

    const scroll = Math.max(0, Math.min(m.maxScroll, contentX - focusX));
    setTimelineScrollLeft(scroll);
    playheadLine.style.left = \`\${playheadPx - scroll}px\`;
}`;

if (code.includes(target)) {
    code = code.replace(target, replacement);
    fs.writeFileSync('public/JS/editor.js', code);
    console.log("Fixed!");
} else {
    console.log("Target not found!");
}
