#!/usr/bin/env node
// Tests the real extension in headless Chrome, in a temporary profile. Nothing is
// printed: the helper is replaced by a stub that records what it would be sent.
//   npm test                 (CHROME=/path/to/chrome to use another browser)

import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import puppeteer from 'puppeteer-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = path.join(ROOT, 'extension');
const ID = 'fcfpnegfonhlplflgmjapjgkdcpdfkma';
const CHROME = process.env.CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => fs.existsSync(p));
const b64 = (name) => fs.readFileSync(path.join(ROOT, 'test-pdfs', name + '.pdf')).toString('base64');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok    ' : 'FAILED'} ${name}${ok ? '' : `\n         got  ${JSON.stringify(got)}\n         want ${JSON.stringify(want)}`}`);
}

// crop size (mm) and rotation of every label found with an A6 profile
const LABELS = {
  a4_quarter: ['98.5x141.2 r0'],
  a4_quarter_br_with_text: ['98.5x141.2 r0'],
  a6_label: ['102.6x145.3 r0'],
  a4_landscape_label: ['143.2x98.5 r90'],
  a4_rotated90: ['98.5x141.2 r0'],
  a4_four_labels: Array(4).fill('97.5x137.1 r0'),
  a4_label_with_cut_lines: ['96.5x139.2 r0'],
  a4_two_labels_long_dashes: Array(2).fill('127x201.1 r0'),
};

const site = http.createServer((q, r) => {
  const pdf = q.url.endsWith('.pdf');
  r.setHeader('referrer-policy', 'no-referrer');
  r.setHeader('content-type', pdf ? 'application/pdf' : 'text/html');
  r.end(pdf ? fs.readFileSync(path.join(ROOT, 'test-pdfs', 'a4_four_labels.pdf'))
    : `<button onclick="fetch('/l.pdf').then(r=>r.blob()).then(b=>{const a=document.createElement('a');a.href=window.URL.createObjectURL(b);a.download='label.pdf';a.click()})">x</button>`);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const port = site.address().port;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ilp-test-'));
// downloads go to the temporary folder
fs.mkdirSync(path.join(tmp, 'profile', 'Default'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'profile', 'Default', 'Preferences'), JSON.stringify({ download: { default_directory: path.join(tmp, 'downloads'), prompt_for_download: false } }));
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, userDataDir: path.join(tmp, 'profile'), pipe: true, enableExtensions: [EXT],
  args: process.env.CI ? ['--no-sandbox'] : [], protocolTimeout: 60000,
});
try {
  const target = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().includes(ID), { timeout: 20000 });
  const sw = await target.worker();
  await sleep(1200);

  // stub helper: answers like the real one, returns `pdf` for every read
  await sw.evaluate((pdf) => {
    globalThis.sent = [];
    chrome.runtime.sendNativeMessage = (_host, m, cb) => {
      sent.push({ ...m, data: m.data ? 'pdf' : undefined });
      cb({ ping: { ok: true, version: '9.9.9', platform: 'darwin', format: 'pdf' }, read: { ok: true, data: pdf, eof: true }, print: { ok: true, job: 'job-1' }, printers: { ok: true, printers: [] } }[m.cmd]);
    };
    globalThis.setup = async (change) => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, ...change } });
      sent.length = 0;
    };
  }, b64('a4_four_labels'));

  const page = await browser.newPage();
  await page.goto(`chrome-extension://${ID}/print.html`);
  await page.bringToFront();

  // ---- finding labels
  const found = await page.evaluate(async (files) => {
    const { processPdf } = await import('./engine.js');
    const { newProfile } = await import('./settings.js');
    const out = {};
    for (const [name, data] of Object.entries(files)) {
      const { info } = await processPdf(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), newProfile({ paper: 'A6' }));
      out[name] = info.details.map((d) => `${d.cropMm.w}x${d.cropMm.h} r${d.rotated}`);
    }
    return out;
  }, Object.fromEntries(Object.keys(LABELS).map((k) => [k, b64(k)])));
  for (const [name, want] of Object.entries(LABELS)) check(`labels in ${name}`, found[name], want);

  // ---- shipping codes: read the QR code back from the rendered label
  await page.evaluate(`(() => { const module = { exports: {} }; const exports = module.exports; ${fs.readFileSync(path.join(ROOT, 'node_modules/jsqr/dist/jsQR.js'), 'utf8')}; window.jsQR = module.exports.default || module.exports; })()`);
  const qr = await page.evaluate(async () => {
    const { buildCodeLabel } = await import('./codelabel.js');
    const { rasterizePdf } = await import('./engine.js');
    const { newProfile } = await import('./settings.js');
    const out = [];
    for (const p of [{ paper: 'custom', paperW: 102, paperH: 152 }, { paper: 'custom', paperW: 102, paperH: 152, codeShort: true }, { paper: 'A4' }]) {
      const label = await buildCodeLabel('Zażółć 123', { symbol: 'qr' }, newProfile(p), { header: 'Kod' });
      const [png] = await rasterizePdf(label.bytes, 200);
      const img = await createImageBitmap(new Blob([png]));
      const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
      c.drawImage(img, 0, 0);
      const d = c.getImageData(0, 0, img.width, img.height);
      out.push(window.jsQR(d.data, d.width, d.height)?.data ?? null);
    }
    return out;
  });
  check('QR codes can be read (label, short print, A4)', qr, Array(3).fill('Zażółć 123'));

  // ---- settings from a file
  const clean = await page.evaluate(async () => {
    const { cleanSettings, matchesDomain } = await import('./settings.js');
    const s = await cleanSettings({
      language: '../x!y', extra: 1, autoPrint: { enabled: 'yes', domains: 5, maxLabels: 1e9 },
      profiles: [{ id: 'a', copies: 99999, media: 'A4 job-priority=100', paperW: null, printer: { x: 1 }, evil: 1 }, { id: 'a', media: 'form:My labels', copies: '3' }, null],
    });
    const from = (url, list, referrer = '') => matchesDomain({ url, referrer }, list);
    return {
      language: s.language, extra: 'extra' in s, auto: s.autoPrint,
      first: [s.profiles[0].copies, s.profiles[0].media, s.profiles[0].paperW, s.profiles[0].printer, 'evil' in s.profiles[0]],
      second: [s.profiles[1].copies, s.profiles[1].media], ids: new Set(s.profiles.map((p) => p.id)).size,
      domains: [
        from('blob:https://shop.example/1', 'shop.example'), from('https://www.shop.example/a', 'https://Shop.example/labels'),
        from('https://notshop.example/a', 'shop.example'), from('https://evil.com/a', 'com'), from('blob:null/1', 'null'),
      ],
    };
  });
  check('settings from a file are cleaned', clean, {
    language: 'en', extra: false, auto: { enabled: false, domains: '', maxLabels: 1000 },
    first: [20, '', 105, '', false], second: [3, 'form:My labels'], ids: 3, domains: [true, true, false, false, false],
  });

  // ---- links to files on a web page never reach the helper
  const click = (linkUrl, pageUrl, frameUrl) => sw.evaluate(async (info) => {
    sent.length = 0;
    chrome.contextMenus.onClicked.dispatch(info, { id: 1 });
    await new Promise((r) => setTimeout(r, 1500));
    return sent.filter((m) => m.cmd === 'read').map((m) => [m.path, m.network]);
  }, { menuItemId: 'print:pA4', linkUrl, pageUrl, frameUrl });
  check('web page, link to a network share', await click('file://attacker.example/s/x.pdf', 'https://evil.example/'), []);
  check('web page, link to a local file', await click('file:///Users/me/x.pdf', 'https://evil.example/'), []);
  check('local page, link to a network share', await click('file://attacker.example/s/x.pdf', 'file:///Users/me/a.html'), []);
  // Chrome turns this spelling into a plain local path (or, on Windows, into file://server)
  check('local page, link with four slashes', (await click('file:////attacker.example/s/x.pdf', 'file:///Users/me/a.html')).filter(([p, network]) => network || /^[\\/]{2}/.test(p)), []);
  check('web page, frame with a network file', await click(undefined, 'https://evil.example/', 'file://attacker.example/s/x.pdf'), []);
  check('local page, encoded network share', await click('file:///%5C%5Cattacker.example%5Cs%5Cx.pdf', 'file:///C:/a.html'), []);
  check('local page, link to a local file', await click('file:///Users/me/x.pdf', 'file:///Users/me/a.html'), [['/Users/me/x.pdf', false]]);
  check('PDF tab opened by the user', await click(undefined, 'file://nas/labels/x.pdf'), [['//nas/labels/x.pdf', true]]);

  // ---- automatic printing: blob download without a referrer, and the limit
  const download = async (autoPrint) => {
    await sw.evaluate((a) => setup({ autoPrint: a }), autoPrint);
    const p = await browser.newPage();
    await p.goto(`http://127.0.0.1:${port}/`);
    await p.bringToFront();
    await p.click('button');
    await sleep(3000);
    const cmds = await sw.evaluate(() => sent.map((m) => m.cmd));
    await p.close();
    return [cmds.includes('read'), cmds.includes('print')];
  };
  await sw.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    settings.profiles[0].printer = 'Test';
    await setup(settings);
  });
  check('auto print, site not on the list', await download({ enabled: true, domains: 'shop.example', maxLabels: 50 }), [false, false]);
  check('auto print, too many labels', await download({ enabled: true, domains: '127.0.0.1', maxLabels: 3 }), [true, false]);
  check('auto print, blob download', await download({ enabled: true, domains: '127.0.0.1', maxLabels: 5 }), [true, true]);
  check('auto print, limit within a minute', await download({ enabled: true, domains: '127.0.0.1', maxLabels: 5 }), [true, false]);

  check('the limit survives a worker restart (kept in session storage)', await sw.evaluate(async () => (await chrome.storage.session.get('recentAuto')).recentAuto.map((r) => r.labels)), [4]);

  // ---- a PDF linked from another site is downloaded, printed and removed again
  await sw.evaluate(() => setup({ autoPrint: { enabled: false, domains: '', maxLabels: 50 } }));
  check('link to another site is read', (await click(`http://127.0.0.1:${port}/linked.pdf`, 'https://shop.example/')).length, 1);
  await sleep(1500);
  check('its file is not left in Downloads', [
    fs.readdirSync(path.join(tmp, 'downloads')).filter((f) => f.startsWith('linked')),
    await sw.evaluate(async () => (await chrome.downloads.search({})).filter((d) => d.url.includes('linked')).length),
  ], [[], 0]);

  // ---- pages: no errors, broken stored settings do not break them
  await sw.evaluate(() => setup({ language: 'x!y' }));
  for (const name of ['popup.html', 'options.html', 'print.html']) {
    const p = await browser.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`chrome-extension://${ID}/${name}`);
    await sleep(700);
    const texts = await p.evaluate(() => document.body.innerText.length > 100);
    check(`${name} opens without errors`, [errors, texts], [[], true]);
    if (name === 'options.html') {
      await sw.evaluate(() => setup({ language: 'pl', activeProfileId: 'pA6' })); // as the popup would
      await sleep(600);
      check('settings page takes over changes from the popup', await p.evaluate(() => [document.documentElement.lang, document.querySelector('.star').parentElement.parentElement.previousSibling !== null]), ['pl', true]);
    }
    await p.close();
  }
} finally {
  await browser.close();
  site.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `\n${failed} test(s) FAILED` : '\nall tests passed');
process.exit(failed ? 1 : 0);
