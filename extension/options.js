import { loadSettings, saveSettings, newProfile, PAPER_PRESETS, paperSize, profileSummary, isSheetMode, cleanSettings, parseDomains, AUTO_MAX_LABELS } from './settings.js';
import { getLanguages, getT, applyI18n } from './i18n.js';
import { LINKS, MIN_HELPER_VERSION, EXTENSION_IDS, donateUrl, helperConfigured, versionLess } from './config.js';

const $ = (id) => document.getElementById(id);
let settings;
let t;
let selectedId;
let printers = []; // from the native helper
let saveTimer;

const current = () => settings.profiles.find((p) => p.id === selectedId);
const ZERO = { l: 0, t: 0, r: 0, b: 0 };
const FROM_PAPER = '__paper__'; // media = custom size taken from the profile's paper

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    await saveSettings(settings);
    saveTimer = null;
    $('saved').classList.add('on');
    setTimeout(() => $('saved').classList.remove('on'), 1200);
  }, 250);
}

// The popup can switch the profile or language while this page is open. Take that
// over, otherwise the next save here would undo it.
chrome.storage.onChanged.addListener((changes, area) => {
  const now = changes.settings?.newValue;
  if (area !== 'local' || !now || !settings || saveTimer) return;
  const languageChanged = now.language !== settings.language;
  if (!languageChanged && now.activeProfileId === settings.activeProfileId) return;
  if (settings.profiles.some((p) => p.id === now.activeProfileId)) settings.activeProfileId = now.activeProfileId;
  settings.language = now.language;
  refreshGlobal();
  if (languageChanged) applyLanguage();
  else renderAll();
});

// ---------- media helpers ----------

function printerOf(p) {
  return printers.find((x) => x.name === p.printer);
}

// The media the job will actually use: the selected one or the driver default.
function effectiveMedia(p) {
  if (p.media === FROM_PAPER) {
    const s = paperSize(p);
    return { code: FROM_PAPER, name: t('mediaFromPaper'), w: s.w, h: s.h };
  }
  const pr = printerOf(p);
  if (!pr) return null;
  const code = p.media || pr.defaultMedia;
  return pr.media.find((m) => m.code === code) || null;
}

function mediaLabel(m) {
  const size = m.w ? ` (${m.w}×${m.h} mm)` : '';
  return m.name && m.name !== m.code ? `${m.name}${size} · ${m.code}` : `${m.code}${size}`;
}

// Paper settings for a media size: A4 keeps the cut-to-A6 layout, anything
// else uses the exact media size so the page matches what the driver expects.
function paperForMedia(m) {
  const a4 = PAPER_PRESETS.A4;
  if (Math.abs(m.w - a4.w) <= 1 && Math.abs(m.h - a4.h) <= 1) return { paper: 'A4', paperW: a4.w, paperH: a4.h };
  return { paper: 'custom', paperW: m.w, paperH: m.h };
}

const isContinuous = (m) => /^\d+(\.\d+)?\s*mm(\s*x\d)?$/i.test(m.name || '');

// Paper settings the profile gets from its media, or null when the paper has
// to be entered by hand (no printer, unknown size, or "custom size" media).
function derivedPaper(p) {
  if (p.media === FROM_PAPER) return null;
  const m = effectiveMedia(p);
  return m?.w && m?.h ? paperForMedia(m) : null;
}

// Keeps each profile's paper and non-printable edges in sync with its media
// (e.g. after importing settings or changing the driver's default paper).
function syncFromMedia() {
  let changed = false;
  for (const p of settings.profiles) {
    const d = derivedPaper(p);
    if (d && (d.paper !== p.paper || d.paperW !== p.paperW || d.paperH !== p.paperH)) {
      Object.assign(p, d);
      if (isSheetMode(p)) p.printerScaling = 'none';
      changed = true;
    }
    const m = p.media === FROM_PAPER ? null : effectiveMedia(p);
    if (m?.margins && JSON.stringify(m.margins) !== JSON.stringify(p.unprintable)) {
      p.unprintable = { ...m.margins }; // Windows: margins come from printerInfo instead
      changed = true;
    }
  }
  if (changed) save();
}

// ---------- rendering ----------

function renderList() {
  const list = $('list');
  list.textContent = '';
  for (const p of settings.profiles) {
    const b = document.createElement('button');
    b.className = 'item' + (p.id === selectedId ? ' sel' : '');
    b.innerHTML = '<b></b><small></small>';
    b.querySelector('b').textContent = p.name;
    if (p.id === settings.activeProfileId) {
      const star = document.createElement('span');
      star.className = 'star';
      star.textContent = ' ' + t('active');
      b.querySelector('b').append(star);
    }
    b.querySelector('small').textContent = profileSummary(p, t);
    b.onclick = () => { selectedId = p.id; renderAll(); };
    list.append(b);
  }
  const add = document.createElement('button');
  add.textContent = t('addProfile');
  add.onclick = () => {
    const p = newProfile({ name: t('newProfileName', { n: settings.profiles.length + 1 }) });
    settings.profiles.push(p);
    selectedId = p.id;
    save();
    renderAll();
  };
  list.append(add);
}

function fillPrinterSelects(p) {
  const sel = $('printer');
  sel.textContent = '';
  sel.add(new Option(t('noPrinterOption'), ''));
  for (const pr of printers) sel.add(new Option(pr.name + (pr.isDefault ? t('defaultMark') : ''), pr.name));
  if (p.printer && !printerOf(p)) sel.add(new Option(p.printer + t('unavailable'), p.printer));
  sel.value = p.printer;

  const media = $('media');
  media.textContent = '';
  const pr = printerOf(p);
  const def = pr?.media.find((m) => m.code === pr.defaultMedia);
  media.add(new Option(t('driverDefault', { media: def ? ': ' + mediaLabel(def) : pr?.defaultMedia ? ': ' + pr.defaultMedia : '' }), ''));
  const label = (m) => mediaLabel(m) + (m.code === pr?.lastUsedMedia ? t('lastUsedMark') : '');
  const group = (title, items) => {
    if (!items.length) return;
    const g = document.createElement('optgroup');
    g.label = title;
    for (const m of items) g.append(new Option(label(m), m.code));
    media.append(g);
  };
  group(t('mediaGroupCustom'), (pr?.media || []).filter((m) => m.custom));
  group(t('mediaGroupDriver'), (pr?.media || []).filter((m) => !m.custom));
  if (!pr || pr.customSupported) media.add(new Option(t('mediaFromPaper'), FROM_PAPER));
  if (p.media && p.media !== FROM_PAPER && !(pr?.media || []).some((m) => m.code === p.media)) media.add(new Option(p.media, p.media));
  media.value = p.media;
}

function renderMediaHint(p) {
  const m = p.media === FROM_PAPER ? null : effectiveMedia(p);
  const continuous = !!(m?.w && isContinuous(m));
  $('mediaHint').hidden = !continuous;
  if (continuous) $('mediaHint').textContent = t('continuousHint', { mw: m.w, mh: m.h });
  const u = p.unprintable || ZERO;
  const any = ['l', 't', 'r', 'b'].some((k) => +u[k] > 0);
  $('unprintableHint').hidden = !any;
  if (any) $('unprintableHint').textContent = t('unprintable', u);
}

function renderPaper(p) {
  const derived = derivedPaper(p);
  $('paperManual').hidden = !!derived;
  $('paperDerived').hidden = !derived;
  if (derived) {
    const s = paperSize(p);
    $('paperDerived').textContent = t(isSheetMode(p) ? 'paperFromMediaSheet' : 'paperFromMedia', { w: s.w, h: s.h });
  }
  const hint = p.media === FROM_PAPER ? t('paperCustomHint') : p.printer && printerOf(p) ? t('paperManualHint') : '';
  $('paperManualHint').hidden = !!derived || !hint;
  $('paperManualHint').textContent = hint;
}

function renderEditor() {
  const p = current();
  $('edTitle').textContent = p.name;
  fillPrinterSelects(p);
  for (const el of document.querySelectorAll('#editor [data-k]')) {
    const k = el.dataset.k;
    if (k === 'printer' || k === 'media') continue;
    if (el.type === 'checkbox') el.checked = !!p[k];
    else el.value = p[k];
  }
  $('sheetOpts').hidden = !isSheetMode(p);
  $('customRow').hidden = p.paper !== 'custom';
  $('posField').hidden = +p.perSheet !== 1;
  for (const b of $('positions').querySelectorAll('button')) b.classList.toggle('sel', b.dataset.pos === p.position);
  $('makeActive').disabled = p.id === settings.activeProfileId;
  $('remove').disabled = settings.profiles.length < 2;
  renderMediaHint(p);
  renderPaper(p);
}

function renderAll() {
  renderList();
  renderEditor();
}

async function applyLanguage() {
  t = await getT(settings.language);
  document.documentElement.lang = t.locale;
  applyI18n(t);
  // help: the user guide in the chosen language, English if there is none yet
  const languages = await getLanguages();
  $('help').href = LINKS.guide + (languages[settings.language]?.guide ? settings.language : 'en') + '.md';
  const donate = donateUrl(settings.language);
  $('donate').hidden = !donate;
  if (donate) $('donate').href = donate;
  const paperSel = $('paper');
  paperSel.textContent = '';
  for (const id of Object.keys(PAPER_PRESETS)) paperSel.add(new Option(t('paper_' + id), id));
  renderAll();
  renderHostStatus();
}

// ---------- events ----------

function bindEditor() {
  $('editor').addEventListener('change', (e) => {
    const el = e.target.closest('[data-k]');
    if (!el) return;
    const p = current();
    const k = el.dataset.k;
    if (el.type === 'checkbox') p[k] = el.checked;
    else if (el.type === 'number' || k === 'perSheet') p[k] = el.value === '' ? '' : +el.value;
    else p[k] = el.value;

    if (k === 'printer') {
      // start with the paper last used for this printer in the macOS dialog
      const pr = printerOf(p);
      p.media = pr?.media.some((m) => m.code === pr.lastUsedMedia) ? pr.lastUsedMedia : '';
      const m = effectiveMedia(p);
      p.unprintable = { ...(m?.margins || ZERO) };
    }
    if (k === 'media' && p.media === FROM_PAPER) p.unprintable = { ...ZERO };
    if (k === 'printer' || k === 'media') syncFromMedia();
    if (k === 'paper') {
      if (isSheetMode(p)) p.printerScaling = 'none';
      if (p.paper !== 'custom') Object.assign(p, { paperW: PAPER_PRESETS[p.paper].w, paperH: PAPER_PRESETS[p.paper].h });
    }
    save();
    renderAll();
    if ((k === 'printer' || k === 'media' || k === 'paperW' || k === 'paperH') && hostInfo?.platform === 'windows') {
      refreshWindowsMargins(p);
    }
  });
  $('editor').addEventListener('input', (e) => {
    if (e.target.dataset.k === 'name') {
      current().name = e.target.value;
      $('edTitle').textContent = e.target.value;
      save();
      renderList();
    }
  });
  $('positions').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    current().position = b.dataset.pos;
    save();
    renderEditor();
  });
  $('makeActive').onclick = () => { settings.activeProfileId = selectedId; save(); renderAll(); };
  $('duplicate').onclick = () => {
    const copy = newProfile({ ...current(), name: current().name + t('copySuffix') });
    copy.id = 'p' + Date.now().toString(36);
    settings.profiles.push(copy);
    selectedId = copy.id;
    save();
    renderAll();
  };
  $('remove').onclick = () => {
    const p = current();
    if (!confirm(t('confirmDelete', { name: p.name }))) return;
    settings.profiles = settings.profiles.filter((x) => x.id !== p.id);
    if (settings.activeProfileId === p.id) settings.activeProfileId = settings.profiles[0].id;
    selectedId = settings.profiles[0].id;
    save();
    renderAll();
  };
  $('test').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('print.html') });
  $('refresh').onclick = (e) => { e.preventDefault(); loadPrinters(); };
}

// ---------- shipping code label (shared options) ----------

function renderCodeLabel() {
  const c = settings.codeLabel;
  for (const el of document.querySelectorAll('#codeSection [data-c]')) {
    const k = el.dataset.c;
    if (el === document.activeElement && el.type === 'text') continue; // don't disturb typing
    if (el.type === 'checkbox') el.checked = !!c[k];
    else el.value = c[k] ?? '';
  }
  $('codeOptions').hidden = !c.enabled;
  document.querySelector('[data-c="headerText"]').disabled = !c.header;
}

function bindCodeLabel() {
  const handler = (e) => {
    const el = e.target.closest('[data-c]');
    if (!el) return;
    settings.codeLabel[el.dataset.c] = el.type === 'checkbox' ? el.checked : el.value;
    save();
    renderCodeLabel();
  };
  $('codeSection').addEventListener('change', handler);
  $('codeSection').addEventListener('input', (e) => { if (e.target.dataset.c === 'headerText') handler(e); });
}

function refreshGlobal() {
  renderCodeLabel();
  $('lang').value = settings.language;
  $('autoEnabled').checked = settings.autoPrint.enabled;
  $('autoDomains').value = settings.autoPrint.domains;
  $('autoMax').value = settings.autoPrint.maxLabels;
  $('notifications').checked = settings.notifications;
}

async function bindGlobal() {
  for (const [code, { name }] of Object.entries(await getLanguages())) $('lang').add(new Option(name, code));
  $('lang').onchange = (e) => { settings.language = e.target.value; save(); applyLanguage(); };
  refreshGlobal();
  $('autoEnabled').onchange = (e) => { settings.autoPrint.enabled = e.target.checked; save(); };
  $('autoDomains').oninput = (e) => { settings.autoPrint.domains = e.target.value; save(); };
  $('autoMax').onchange = (e) => {
    settings.autoPrint.maxLabels = Math.round(Math.min(1000, Math.max(1, +e.target.value || AUTO_MAX_LABELS)));
    e.target.value = settings.autoPrint.maxLabels;
    save();
  };
  $('notifications').onchange = (e) => { settings.notifications = e.target.checked; save(); };
}

// ---------- export / import ----------

const FILE_FORMAT = 'intelligent-label-printing-settings';
let pendingImport = null;

function exportSettings() {
  const data = {
    format: FILE_FORMAT,
    version: 1,
    app: chrome.runtime.getManifest().version,
    exportedAt: new Date().toISOString(),
    settings,
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `label-printing-settings-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function parseImport(text) {
  const data = JSON.parse(text);
  const s = data?.format === FILE_FORMAT ? data.settings : null;
  if (!s || !Array.isArray(s.profiles) || !s.profiles.length) throw new Error('invalid');
  const exported = new Date(data.exportedAt);
  return { exportedAt: Number.isNaN(exported.getTime()) ? null : exported, language: s.language, settings: await cleanSettings(s) };
}

// Printer names differ between computers and systems ("Brother_QL_1110NWB" on
// macOS, "Brother QL-1110NWB" on Windows) – compare them without punctuation.
const normName = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function remapPrinters(profiles) {
  const remapped = [];
  const missing = [];
  if (!printers.length) return { remapped, missing };
  for (const p of profiles) {
    if (!p.printer || printers.some((x) => x.name === p.printer)) continue;
    const match = printers.find((x) => normName(x.name) === normName(p.printer));
    if (match) {
      remapped.push(`${p.printer} → ${match.name}`);
      p.printer = match.name;
    } else {
      missing.push(p.name);
    }
  }
  return { remapped, missing };
}

function showImportResult(lines, kind) {
  const el = $('importResult');
  el.hidden = false;
  el.className = 'status ' + kind;
  el.textContent = lines.filter(Boolean).join(' ');
}

async function finishImport(mode) {
  const incoming = pendingImport.settings.profiles;
  if (mode === 'replace') {
    const s = pendingImport.settings;
    settings = {
      ...settings,
      language: pendingImport.language === s.language ? s.language : settings.language,
      autoPrint: s.autoPrint,
      notifications: s.notifications,
      codeLabel: s.codeLabel,
      profiles: incoming,
      activeProfileId: incoming.some((p) => p.id === s.activeProfileId) ? s.activeProfileId : incoming[0].id,
    };
  } else {
    // merge: same id (or same name) updates the existing profile, others are added
    for (const p of incoming) {
      const i = settings.profiles.findIndex((x) => x.id === p.id || x.name === p.name);
      if (i >= 0) settings.profiles[i] = { ...p, id: settings.profiles[i].id };
      else settings.profiles.push(p);
    }
  }
  const { remapped, missing } = remapPrinters(settings.profiles);
  pendingImport = null;
  $('importBox').hidden = true;
  selectedId = settings.activeProfileId;
  syncFromMedia();
  await saveSettings(settings);
  refreshGlobal();
  await applyLanguage();
  showImportResult([
    t('importDone', { n: incoming.length }),
    remapped.length ? t('importRemapped', { list: remapped.join(', ') }) : '',
    missing.length ? t('importMissing', { list: missing.join(', ') }) : '',
  ], missing.length ? 'err' : 'ok');
}

function bindBackup() {
  $('exportBtn').onclick = exportSettings;
  $('importBtn').onclick = () => $('importFile').click();
  $('importFile').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    $('importResult').hidden = true;
    try {
      pendingImport = await parseImport(await file.text());
    } catch {
      pendingImport = null;
      $('importBox').hidden = true;
      return showImportResult([t('importInvalid')], 'err');
    }
    const names = pendingImport.settings.profiles.map((p) => p.name).join(', ');
    const date = pendingImport.exportedAt ? pendingImport.exportedAt.toLocaleString(t.locale) : '?';
    $('importText').textContent = t('importFound', { n: pendingImport.settings.profiles.length, names, date });
    // a file can switch automatic printing on - say so before anything is replaced
    const auto = pendingImport.settings.autoPrint;
    $('importAuto').hidden = !auto.enabled;
    $('importAuto').textContent = auto.enabled ? t('importAutoPrint', { domains: parseDomains(auto.domains).join(', ') || '-' }) : '';
    $('importBox').hidden = false;
  };
  $('importReplace').onclick = () => finishImport('replace');
  $('importMerge').onclick = () => finishImport('merge');
  $('importCancel').onclick = () => { pendingImport = null; $('importBox').hidden = true; };
}

// ---------- native helper ----------

let hostInfo = null;

// Windows lists paper sizes without margins – ask the driver for the chosen one.
async function refreshWindowsMargins(p) {
  if (!p.printer) return;
  const r = await chrome.runtime.sendMessage({ type: 'host', payload: {
    cmd: 'printerInfo', printer: p.printer, paper: paperSize(p),
    options: { media: p.media === FROM_PAPER ? `Custom.${paperSize(p).w}x${paperSize(p).h}mm` : p.media },
  } });
  if (!r?.ok || !r.margins) return;
  p.unprintable = { ...r.margins };
  save();
  if (p.id === selectedId) renderEditor();
}

function detectOS() {
  const p = (navigator.userAgentData?.platform || navigator.platform || '').toLowerCase();
  if (p.includes('win')) return 'windows';
  if (p.includes('mac')) return 'mac';
  return 'other';
}

function linkButton(text, href, primary) {
  const a = document.createElement('a');
  a.className = 'button' + (primary ? ' primary' : '');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = text;
  return a;
}

function renderHelperInstall(needed) {
  const configured = helperConfigured();
  $('helperInstall').hidden = !needed || !configured;
  $('helperDev').hidden = !needed || configured;
  if (!needed || !configured) return;
  const os = detectOS();
  const box = $('helperButtons');
  box.textContent = '';
  if (os !== 'windows') box.append(linkButton(t('helperDownloadMac'), LINKS.helperMac, os === 'mac'));
  if (os !== 'mac') {
    box.append(linkButton(t('helperDownloadWin'), LINKS.helperWindows, os === 'windows'));
    box.append(linkButton(t('helperDownloadWinArm'), LINKS.helperWindowsArm, false));
  }
  box.append(linkButton(t('helperAllReleases'), LINKS.releases, false));
  $('helperSteps').innerHTML = os === 'windows' ? t('helperStepsWin') : t('helperStepsMac');
}

function renderHostStatus() {
  const el = $('hostStatus');
  if (!hostInfo) return;
  const outdated = hostInfo.ok && versionLess(hostInfo.version, MIN_HELPER_VERSION);
  el.innerHTML = `<span class="dot ${hostInfo.ok && !outdated ? 'ok' : 'err'}"></span>`;
  el.append(!hostInfo.ok ? t('hostNotInstalled')
    : outdated ? t('hostOutdated', { version: hostInfo.version, min: MIN_HELPER_VERSION })
      : t('hostConnected', hostInfo));
  el.title = hostInfo.ok ? '' : hostInfo.error || '';
  renderHostProblem();
  renderHelperInstall(!hostInfo.ok || outdated);
}

// Explains why Chrome could not reach the helper, based on its error message.
function renderHostProblem() {
  const box = $('hostProblem');
  const err = hostInfo && !hostInfo.ok ? String(hostInfo.error || '') : '';
  const mismatch = !EXTENSION_IDS.includes(chrome.runtime.id);
  box.hidden = !err;
  if (!err) return;
  let hint = '';
  if (/forbidden/i.test(err)) hint = t('hostHintForbidden');
  else if (/not found/i.test(err)) hint = t('hostHintNotFound');
  else if (/exited|failed to start|communicating/i.test(err)) hint = t('hostHintCrashed');
  $('hostProblemText').textContent = hint;
  $('hostErrorDetail').textContent = t('hostErrorDetail', { error: err });
  $('idMismatch').hidden = !mismatch;
  if (mismatch) {
    const id = chrome.runtime.id;
    $('idMismatchText').textContent = t('idMismatch', { id, expected: EXTENSION_IDS.join(', ') });
    $('idMismatchCmd').textContent = detectOS() === 'windows'
      ? `& "$env:LOCALAPPDATA\\IntelligentLabelPrinting\\ilp-host.exe" install --extension-id ${id}` // PowerShell
      : `sudo "/Library/Application Support/IntelligentLabelPrinting/ilp-host" install --system --extension-id ${id}`;
  }
}

async function loadPrinters() {
  hostInfo = await chrome.runtime.sendMessage({ type: 'host', payload: { cmd: 'ping' } });
  printers = [];
  if (hostInfo?.ok) {
    const r = await chrome.runtime.sendMessage({ type: 'host', payload: { cmd: 'printers' } });
    printers = r?.ok ? r.printers : [];
  }
  renderHostStatus();
  syncFromMedia();
  renderAll();
}

settings = await loadSettings();
selectedId = settings.activeProfileId;
$('extId').textContent = chrome.runtime.id;
$('installCmd').textContent = 'bash ~/Labelprinter/helper/build.sh && ~/Labelprinter/dist/ilp-host-macos install';
$('checkHost').onclick = () => loadPrinters();
bindEditor();
await bindGlobal();
bindBackup();
bindCodeLabel();
await applyLanguage();
loadPrinters();
