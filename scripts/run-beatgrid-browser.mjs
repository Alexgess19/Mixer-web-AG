import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto('http://localhost:5001/test-beatgrid.html', { waitUntil: 'networkidle' });
await page.waitForFunction(() => {
    const el = document.getElementById('log');
    return el && !el.textContent.startsWith('Ejecutando');
}, { timeout: 15000 });
const text = await page.textContent('#log');
console.log(text);
await browser.close();
if (!text.includes('Todas las pruebas pasaron')) process.exit(1);
