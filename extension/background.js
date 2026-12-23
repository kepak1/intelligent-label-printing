// Intelligent label printing – service worker: fetches the PDF, has it processed
// (offscreen document) and prints it through the native helper (CUPS `lp`).

import { loadSettings, activeProfile, paperSize, bytesToB64, b64ToBytes, looksLikePdf, cleanCode, matchesDomain } from './settings.js';
import { getT, errorText, I18nError } from './i18n.js';

const HOST = 'com.intelligent_label_printing.host';

// ---------- native helper ----------

function native(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(HOST, msg, (res) => {
        if (chrome.runtime.lastError) resolve({ ok: false, noHost: true, error: chrome.runtime.lastError.message });
        else resolve(res || { ok: false, error: 'Empty response from the helper' });
      });
    } catch (e) {
      resolve({ ok: false, noHost: true, error: String(e.message || e) });
    }
  });
}

// network: allow a path on a network share (files the user opened or downloaded).
async function readViaHost(path, network = false) {
  const parts = [];
  let offset = 0;
  for (;;) {
    const r = await native({ cmd: 'read', path, offset, network });
    if (!r.ok) throw r.noHost ? new I18nError('errHostNeededRead') : new Error(r.error);
    const chunk = b64ToBytes(r.data);
    parts.push(chunk);
    offset += chunk.length;
    if (r.eof || !chunk.length) break;
  }
  const out = new Uint8Array(offset);
  let p = 0;
  for (const c of parts) { out.set(c, p); p += c.length; }
  return out;
}

// ---------- PDF sources ----------

function nameFromUrl(url) {
  try {
    const u = new URL(url);
    return decodeURIComponent(u.pathname.split('/').pop() || u.hostname) || 'label.pdf';
  } catch { return 'label.pdf'; }
}

// file:///Users/x/a.pdf -> /Users/x/a.pdf, file:///C:/Users/x/a.pdf -> C:/Users/x/a.pdf,
// file://server/share/a.pdf -> //server/share/a.pdf (Windows network share)
function fileUrlToPath(url) {
  const u = new URL(url);
  const path = decodeURIComponent(u.pathname);
  if (u.hostname) return `//${u.hostname}${path}`;
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
}

// A file on this computer's own disk: not a network share, in any spelling
// (file://server/…, file:////server/…, file:///%5C%5Cserver/…).
function isLocalFile(url) {
  try {
    const path = decodeURIComponent(new URL(url).pathname);
    return !new URL(url).hostname && !path.includes('\\') && !path.startsWith('//');
  } catch { return false; }
}

// source: { kind: 'bytes' | 'download' | 'url', …, page } where `page` is set for a
// link or a frame: the page it was found on.
async function getBytes(source) {
  if (source.kind === 'bytes') return { bytes: b64ToBytes(source.b64), name: source.name || 'label.pdf' };
  if (source.kind === 'download') {
    const [item] = await chrome.downloads.search({ id: source.id });
    if (!item) throw new I18nError('errDownloadMissing');
    return { bytes: await readViaHost(item.filename, true), name: item.filename.split(/[\\/]/).pop() };
  }
  if (source.kind === 'url') {
    const url = source.url || '';
    if (url.startsWith('file://')) {
      // A web page must not make the helper open files: a link to a network share
      // would connect to a server chosen by the page.
      const isLink = source.page !== undefined;
      if (isLink && !(source.page.startsWith('file://') && isLocalFile(url))) throw new I18nError('errFileLink');
      return { bytes: await readViaHost(fileUrlToPath(url), !isLink), name: nameFromUrl(url) };
    }
    // Chrome hides the address of a file:// tab until the user allows file access
    // (off by default for extensions installed from the store).
    if (!url && !(await chrome.extension.isAllowedFileSchemeAccess())) throw new I18nError('errFileAccess');
    if (!/^https?:/.test(url)) throw new I18nError('errTabUnreadable');
    // activeTab gives access to the clicked tab's site only; a PDF linked from
    // another site is downloaded by Chrome instead (with the user's login) and
    // read by the helper.
    let res;
    try {
      res = await fetch(url, { credentials: 'include' });
    } catch {
      return downloadAndRead(url);
    }
    if (!res.ok) throw new I18nError('errHttp', { status: res.status });
    return { bytes: new Uint8Array(await res.arrayBuffer()), name: nameFromUrl(url) };
  }
  throw new I18nError('errUnknownSource');
}

async function downloadAndRead(url) {
  const id = await chrome.downloads.download({ url, saveAs: false, conflictAction: 'uniquify' });
  const state = await new Promise((resolve) => {
    const timer = setTimeout(() => done('timeout'), 120000);
    function done(s) {
      clearTimeout(timer);
      chrome.downloads.onChanged.removeListener(listener);
      resolve(s);
    }
    function listener(delta) {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === 'complete' || delta.state.current === 'interrupted') done(delta.state.current);
    }
    chrome.downloads.onChanged.addListener(listener);
    // the download may already be finished
    chrome.downloads.search({ id }).then(([item]) => {
      if (item?.state === 'complete' || item?.state === 'interrupted') done(item.state);
    });
  });
  const [item] = await chrome.downloads.search({ id });
  if (state !== 'complete' || !item) throw new I18nError('errDownloadFailed');
  let bytes;
  try {
    bytes = await readViaHost(item.filename, true);
  } finally {
    // the user asked for a print, not for a file: don't leave the label (with
    // names and addresses) behind in Downloads
    await chrome.downloads.removeFile(id).catch((e) => console.warn(e));
    await chrome.downloads.erase({ id });
  }
  return { bytes, name: item.filename.split(/[\\/]/).pop() };
}

// ---------- processing in the offscreen document ----------

let offscreenReady = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument?.()) return;
  if (!offscreenReady) {
    offscreenReady = chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['WORKERS', 'BLOBS'],
      justification: 'Rendering and cropping label PDFs (pdf.js / pdf-lib).',
    }).catch((e) => { if (!String(e).includes('single offscreen')) throw e; })
      .finally(() => { offscreenReady = null; });
  }
  await offscreenReady;
}

async function offscreenCall(msg) {
  await ensureOffscreen();
  for (let attempt = 0; ; attempt++) {
    try {
      return await chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
    } catch (e) {
      // the offscreen module may not have registered its listener yet
      if (attempt > 20 || !String(e).includes('Receiving end')) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

async function processBytes(bytes, profile) {
  const res = await offscreenCall({ type: 'process', b64: bytesToB64(bytes), profile });
  if (!res?.ok) throw res?.error ? new Error(res.error) : new I18nError('errProcessing');
  return res;
}

// ---------- printing ----------

// '__paper__' means: send the profile's paper size as a custom size.
function mediaFor(profile) {
  if (profile.media !== '__paper__') return profile.media;
  const { w, h } = paperSize(profile);
  return `Custom.${w}x${h}mm`;
}

// macOS / Linux helpers take the PDF; the Windows helper takes page images
// rendered at the printer's resolution (format reported by "ping").
// override: { paper, media, exactPaper } for jobs with their own page size
// (a code label printed on continuous tape).
async function nativePrint(b64, profile, title, override = null) {
  const ping = await native({ cmd: 'ping' });
  if (!ping.ok) return ping;
  const job = {
    cmd: 'print',
    printer: profile.printer,
    title,
    paper: override?.paper || paperSize(profile),
    options: {
      copies: profile.copies,
      media: override?.media || mediaFor(profile),
      scaling: profile.printerScaling,
      exactPaper: !!override?.exactPaper,
    },
  };
  if (ping.format === 'image') {
    const info = await native({ ...job, cmd: 'printerInfo' });
    if (!info.ok) return info;
    const res = await offscreenCall({ type: 'rasterize', b64, dpi: info.dpi });
    if (!res?.ok) return { ok: false, error: res?.error || 'Rendering failed' };
    job.images = res.images;
  } else {
    job.data = b64;
  }
  return native(job);
}

async function openPreview(job, autoPrint) {
  const id = 'job_' + Date.now().toString(36);
  // keep only the latest job so storage.session stays under its quota
  const old = Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith('job_'));
  if (old.length) await chrome.storage.session.remove(old);
  await chrome.storage.session.set({ [id]: job }).catch(async () => {
    await chrome.storage.session.set({ [id]: { ...job, srcB64: null } }); // source too large – store without it
  });
  await chrome.tabs.create({ url: chrome.runtime.getURL(`print.html?job=${id}${autoPrint ? '&autoprint=1' : ''}`) });
}

function notify(settings, title, message) {
  if (!settings.notifications) return;
  chrome.notifications.create({ type: 'basic', iconUrl: 'icons/icon128.png', title, message, priority: 0 });
}

function badge(text, color) {
  chrome.action.setBadgeText({ text });
  if (color) chrome.action.setBadgeBackgroundColor({ color });
  if (text && text !== '…') setTimeout(() => chrome.action.setBadgeText({ text: '' }), 4000);
}

// action: 'print' | 'preview' | 'process'
// auto: started by a download, so the number of labels is limited
async function run(source, { profileId, action = 'print', auto = false } = {}) {
  const settings = await loadSettings();
  const t = await getT(settings.language);
  const profile = activeProfile(settings, profileId);
  badge('…', '#64748b');
  try {
    const { bytes, name } = await getBytes(source);
    if (!looksLikePdf(bytes)) throw new I18nError('errNotPdf');
    const srcB64 = bytesToB64(bytes);
    const { b64, info } = await processBytes(bytes, profile);
    const job = { name, profileId: profile.id, b64, info, srcB64: srcB64.length < 6e6 ? srcB64 : null };

    if (auto) {
      const n = info.labels * profile.copies;
      const max = settings.autoPrint.maxLabels;
      if (!(await allowAutoPrint(n, max))) {
        // always shown: the user is not looking and would miss that nothing was printed
        settings.notifications = true;
        throw new I18nError('errAutoLimit', { name, n, max });
      }
    }

    if (action === 'process') { badge(''); return { ok: true, ...job }; }
    if (action === 'preview') { await openPreview(job, false); badge(''); return { ok: true, info }; }

    if (!profile.printer) {
      await openPreview(job, true);
      badge('');
      return { ok: true, info, fallback: t('fallbackNoPrinter') };
    }
    const r = await nativePrint(b64, profile, name);
    if (r.noHost) {
      await openPreview(job, true);
      badge('');
      return { ok: true, info, fallback: t('fallbackNoHost') };
    }
    if (!r.ok) throw new I18nError('errPrinter', { error: r.error });
    badge('✓', '#16a34a');
    notify(settings, t('notifSentTitle'), t('notifSentBody', { name, printer: profile.printer, labels: t('labels', { n: info.labels }) }));
    return { ok: true, info, job: r.job, printer: profile.printer };
  } catch (e) {
    console.error(e);
    const text = errorText(t, e);
    badge('!', '#dc2626');
    notify(settings, t('notifErrorTitle'), text);
    return { ok: false, error: text, code: e?.key };
  }
}

// ---------- shipping code labels ----------

// Daily sequence number: #1, #2… from the first code printed each day.
const today = () => new Date().toLocaleDateString('sv'); // YYYY-MM-DD, local time

async function nextCodeNumber() {
  const { codeCounter } = await chrome.storage.local.get('codeCounter');
  return codeCounter?.day === today() ? codeCounter.last + 1 : 1;
}

async function commitCodeNumber(n) {
  if (n) await chrome.storage.local.set({ codeCounter: { day: today(), last: n } });
}

// action: 'print' | 'preview'
async function runCode(text, { profileId, action = 'print' } = {}) {
  const settings = await loadSettings();
  const t = await getT(settings.language);
  const profile = activeProfile(settings, profileId);
  const opts = settings.codeLabel;
  try {
    const code = cleanCode(text, opts);
    const meta = {
      header: opts.header ? opts.headerText || t('codeHeaderDefault') : '',
      // date and time in the format of the browser's language
      date: opts.date ? new Date().toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '',
      number: opts.number ? await nextCodeNumber() : null,
    };
    const res = await offscreenCall({ type: 'codeLabel', code, opts, profile, meta });
    if (!res?.ok) throw res?.error ? new Error(res.error) : new I18nError('errProcessing');
    const job = { name: code, profileId: profile.id, b64: res.b64, info: res.info, srcB64: null, code: { code, meta, override: res.override } };

    if (action === 'preview') { await openPreview(job, false); return { ok: true, info: res.info }; }
    if (!profile.printer) {
      await openPreview(job, true);
      return { ok: true, info: res.info, fallback: t('fallbackNoPrinter') };
    }
    const r = await nativePrint(res.b64, profile, code, res.override);
    if (r.noHost) {
      await openPreview(job, true);
      return { ok: true, info: res.info, fallback: t('fallbackNoHost') };
    }
    if (!r.ok) throw new I18nError('errPrinter', { error: r.error });
    await commitCodeNumber(meta.number);
    notify(settings, t('notifSentTitle'), `${code} → ${profile.printer}`);
    return { ok: true, job: r.job, printer: profile.printer, code: true };
  } catch (e) {
    console.error(e);
    return { ok: false, error: errorText(t, e) };
  }
}

// ---------- context menu ----------

const MENU_CONTEXTS = ['link', 'page', 'frame'];

async function rebuildMenus() {
  const settings = await loadSettings();
  const t = await getT(settings.language);
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({ id: 'root', title: t('appName'), contexts: MENU_CONTEXTS });
  for (const p of settings.profiles) {
    chrome.contextMenus.create({
      id: 'print:' + p.id,
      parentId: 'root',
      title: t('menuPrint', { name: p.name }) + (p.id === settings.activeProfileId ? ' ★' : ''),
      contexts: MENU_CONTEXTS,
    });
  }
  chrome.contextMenus.create({ id: 'sep', parentId: 'root', type: 'separator', contexts: MENU_CONTEXTS });
  chrome.contextMenus.create({ id: 'preview', parentId: 'root', title: t('menuPreview'), contexts: MENU_CONTEXTS });
  if (settings.codeLabel.enabled && settings.codeLabel.contextMenu) {
    // Chrome puts the selected text in place of %s
    chrome.contextMenus.create({ id: 'printCode', title: t('menuPrintCode'), contexts: ['selection'] });
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const url = info.linkUrl || info.frameUrl || info.pageUrl || tab?.url;
  // the address was chosen by the page: a link, or a frame inside a web page
  const fromPage = info.linkUrl || (info.frameUrl && info.pageUrl && !info.pageUrl.startsWith('file://'));
  const source = { kind: 'url', url, page: fromPage ? info.pageUrl || '' : undefined };
  if (info.menuItemId === 'printCode') return runCode(info.selectionText);
  if (info.menuItemId === 'preview') run(source, { action: 'preview' });
  else if (String(info.menuItemId).startsWith('print:')) run(source, { profileId: info.menuItemId.slice(6) });
});

// Settings can change several times in a row; rebuild the menu one at a time,
// otherwise overlapping rebuilds create duplicate items.
let menuQueue = Promise.resolve();
function scheduleMenus() {
  menuQueue = menuQueue.then(rebuildMenus).catch((e) => console.error(e));
  return menuQueue;
}

chrome.runtime.onInstalled.addListener(async (details) => {
  await scheduleMenus();
  if (details.reason === 'install') chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(scheduleMenus);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) scheduleMenus();
});

// ---------- keyboard shortcut ----------

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd !== 'print-current') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  run({ kind: 'url', url: tab?.url || '' }); // no address: explains why in a notification
});

// ---------- automatic printing of downloaded PDFs ----------

// Labels sent by automatic printing within the last minute. A page on the list
// could otherwise start any number of print jobs. Kept in session storage because
// Chrome stops this worker when idle; checked one at a time so that downloads
// finishing together cannot all slip under the limit.
let autoQueue = Promise.resolve();
function allowAutoPrint(labels, max) {
  const result = autoQueue.then(async () => {
    const now = Date.now();
    const { recentAuto = [] } = await chrome.storage.session.get('recentAuto');
    const recent = recentAuto.filter((r) => now - r.time < 60000);
    if (recent.reduce((sum, r) => sum + r.labels, 0) + labels > max) return false;
    await chrome.storage.session.set({ recentAuto: [...recent, { time: now, labels }] });
    return true;
  });
  autoQueue = result.catch(() => {});
  return result;
}

chrome.downloads.onChanged.addListener(async (delta) => {
  if (delta.state?.current !== 'complete') return;
  const settings = await loadSettings();
  if (!settings.autoPrint.enabled) return;
  const [item] = await chrome.downloads.search({ id: delta.id });
  // skip downloads the extension started itself (it is already printing them)
  if (!item || item.byExtensionId === chrome.runtime.id) return;
  const isPdf = item.mime === 'application/pdf' || /\.pdf$/i.test(item.filename);
  if (isPdf && matchesDomain(item, settings.autoPrint.domains)) run({ kind: 'download', id: item.id }, { auto: true });
});

// ---------- messages from the popup / extension pages ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target === 'offscreen') return false;
  (async () => {
    switch (msg?.type) {
      case 'run':
        return run(msg.source, { profileId: msg.profileId, action: msg.action });
      case 'runCode':
        return runCode(msg.text, { profileId: msg.profileId, action: msg.action });
      case 'host': // the pages only ask about the helper and its printers
        if (!['ping', 'printers', 'printerInfo'].includes(msg.payload?.cmd)) return { ok: false, error: 'Not allowed' };
        return native(msg.payload);
      case 'printProcessed': {
        const settings = await loadSettings();
        const t = await getT(settings.language);
        const profile = activeProfile(settings, msg.profileId);
        if (!profile.printer) return { ok: false, noPrinter: true, error: t('errNoPrinter') };
        const r = await nativePrint(msg.b64, profile, msg.name || 'Label', msg.override);
        if (r.ok) {
          await commitCodeNumber(msg.codeNumber);
          notify(settings, t('notifSentTitle'), `${msg.name || 'Label'} → ${profile.printer}`);
        }
        return r;
      }
      default:
        return { ok: false, error: 'Unknown message' };
    }
  })().then(sendResponse);
  return true;
});
