const fs = require('fs');
let code = fs.readFileSync('public/JS/editor.js', 'utf8');

const target = `function getTimelineGridStepSec() {
    return 1;
}`;

const replacement = `function getTimelineGridStepSec() {
    const raw = Math.ceil(30 / Math.max(1, pixelsPerSecond));
    return Math.max(1, pickNiceTimeStepSec(raw));
}`;

if (code.includes(target)) {
    code = code.replace(target, replacement);
    fs.writeFileSync('public/JS/editor.js', code);
    console.log("Fixed grid step!");
} else {
    console.log("Target not found!");
}
