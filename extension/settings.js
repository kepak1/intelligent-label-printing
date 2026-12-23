// Shared settings and printer profiles (Intelligent label printing).

import { getT, getLanguages, detectLanguage } from './i18n.js';

// Paper presets in mm; labels come from i18n (key paper_<id>).
export const PAPER_PRESETS = {
  A4: { w: 210, h: 297 },
  A6: { w: 105, h: 148 },
  '100x150': { w: 100, h: 150 },
  '4x6': { w: 101.6, h: 152.4 },
  custom: { w: 100, h: 150 },
};

export const A6 = { w: 105, h: 148 };

export function newProfile(overrides = {}) {
  return {
    id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: 'Profile',
    printer: '',
    media: '',
    copies: 1,
    printerScaling: 'none', // none = 100%, fit = the printer driver scales
    paper: 'A6',
    paperW: 105,
    paperH: 148,
    unprintable: { l: 0, t: 0, r: 0, b: 0 }, // mm, from the driver's printable area
    perSheet: 1, // A4 only
    position: 'tl', // A4 only, 1 label per sheet
    cutMarks: true, // A4 only
    margin: 2, // mm inside the label area
    autoRotate: true,
    upscale: true,
    cropMode: 'auto', // auto | all | largest | split
    padding: 1, // mm of extra space around detected content
    gap: 8, // mm – white gaps wider than this separate content blocks
    threshold: 235, // 0-255, lighter pixels count as white
    codeShort: false, // code labels on continuous tape: only as long as the content
    codeMinLength: 30, // mm, minimum length of such a short print
    ...overrides,
  };
}

// Shipping code label options (shared by all profiles).
export function defaultCodeLabel(t, overrides = {}) {
  return {
    enabled: false, // the code field in the popup
    contextMenu: true, // "Print as code" for selected text
    symbol: 'qr', // qr | code128 | none
    header: false,
    headerText: t('codeHeaderDefault'),
    date: false,
    number: false, // daily sequence number
    ...overrides,
  };
}

// ---------- validation ----------
// Settings can come from a file made by someone else, so every field is checked:
// unknown fields are dropped, wrong values are replaced by the default.

const number = (v, min, max, fallback) => {
  const n = typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const oneOf = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
const bool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
const text = (v, max, fallback = '') => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max) : fallback);

// Driver paper codes: "A4", "w288h432", "Custom.102x152mm", "paper:9", "form:My labels".
// Spaces and commas would add further options to the print command.
const isMedia = (v) => v === '' || v === '__paper__' || /^[\w.:+-]{1,64}$/.test(v) || /^form:[^\u0000-\u001f]{1,64}$/.test(v);

export function cleanProfile(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const d = newProfile();
  const u = p.unprintable && typeof p.unprintable === 'object' ? p.unprintable : {};
  return {
    id: typeof p.id === 'string' && /^[\w-]{1,40}$/.test(p.id) ? p.id : d.id,
    name: text(p.name, 100) || d.name,
    printer: text(p.printer, 200),
    media: typeof p.media === 'string' && isMedia(p.media) ? p.media : '',
    copies: Math.round(number(p.copies, 1, 20, d.copies)),
    printerScaling: oneOf(p.printerScaling, ['none', 'fit'], d.printerScaling),
    paper: oneOf(p.paper, Object.keys(PAPER_PRESETS), d.paper),
    paperW: number(p.paperW, 10, 2000, d.paperW),
    paperH: number(p.paperH, 10, 2000, d.paperH),
    unprintable: Object.fromEntries(['l', 't', 'r', 'b'].map((k) => [k, number(u[k], 0, 100, 0)])),
    perSheet: oneOf(Number(p.perSheet), [1, 2, 4], d.perSheet),
    position: oneOf(p.position, ['tl', 'tr', 'bl', 'br'], d.position),
    cutMarks: bool(p.cutMarks, d.cutMarks),
    margin: number(p.margin, 0, 50, d.margin),
    autoRotate: bool(p.autoRotate, d.autoRotate),
    upscale: bool(p.upscale, d.upscale),
    cropMode: oneOf(p.cropMode, ['auto', 'all', 'largest', 'split'], d.cropMode),
    padding: number(p.padding, 0, 50, d.padding),
    gap: number(p.gap, 1, 100, d.gap),
    threshold: number(p.threshold, 100, 254, d.threshold),
    codeShort: bool(p.codeShort, d.codeShort),
    codeMinLength: number(p.codeMinLength, 10, 300, d.codeMinLength),
  };
}

export async function cleanSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const languages = await getLanguages();
  const language = Object.hasOwn(languages, s.language) ? s.language : 'en';
  const ids = new Set();
  const profiles = (Array.isArray(s.profiles) ? s.profiles : []).slice(0, 100).map((raw) => {
    const p = cleanProfile(raw);
    while (ids.has(p.id)) p.id = newProfile().id; // two profiles must not share an ID
    ids.add(p.id);
    return p;
  });
  const auto = s.autoPrint && typeof s.autoPrint === 'object' ? s.autoPrint : {};
  const c = s.codeLabel && typeof s.codeLabel === 'object' ? s.codeLabel : {};
  const cd = defaultCodeLabel(await getT(language));
  return {
    language,
    profiles,
    activeProfileId: ids.has(s.activeProfileId) ? s.activeProfileId : profiles[0]?.id,
    autoPrint: {
      enabled: auto.enabled === true,
      domains: typeof auto.domains === 'string' ? auto.domains.slice(0, 5000) : '',
      maxLabels: Math.round(number(auto.maxLabels, 1, 1000, AUTO_MAX_LABELS)),
    },
    notifications: bool(s.notifications, true),
    codeLabel: {
      enabled: c.enabled === true,
      contextMenu: bool(c.contextMenu, cd.contextMenu),
      symbol: oneOf(c.symbol, ['qr', 'code128', 'none'], cd.symbol),
      header: bool(c.header, cd.header),
      headerText: text(c.headerText, 200, cd.headerText),
      date: bool(c.date, cd.date),
      number: bool(c.number, cd.number),
    },
  };
}

// ---------- automatic printing ----------

export const AUTO_MAX_LABELS = 50; // labels printed automatically within a minute

// "https://Example.com/x, shop.example" -> ["example.com", "shop.example"]
export function parseDomains(domains) {
  return domains.split(/[\s,;]+/).map((d) => {
    try { return new URL(/^[a-z]+:\/\//i.test(d) ? d : `https://${d}`).hostname; } catch { return ''; }
  }).filter(Boolean);
}

// The site a download came from. Pages that build the PDF themselves download it
// from blob:https://site/<id>, where only the origin (not hostname) has the site.
function hostOf(url) {
  try { return new URL(new URL(url).origin).hostname.toLowerCase(); } catch { return ''; }
}

// A listed domain also covers its subdomains. A name without a dot ("com",
// "localhost") matches only itself, so it cannot open up a whole TLD.
export function matchesDomain(item, domains) {
  const list = parseDomains(domains);
  const hosts = [item.url, item.finalUrl, item.referrer].map(hostOf).filter(Boolean);
  return hosts.some((h) => list.some((d) => h === d || (d.includes('.') && h.endsWith('.' + d))));
}

// ---------- shipping codes ----------

// Code 128 (set B) can encode printable ASCII only.
const isCode128Text = (s) => [...s].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) <= 126);

// The code to print, trimmed; throws an Error whose message is a translation key.
export function cleanCode(text, opts) {
  const code = String(text ?? '').trim();
  if (!code) throw new Error('codeEmpty');
  if (opts.symbol === 'code128' && !isCode128Text(code)) throw new Error('code128Ascii');
  return code;
}

export async function defaultSettings(language = 'en') {
  const t = await getT(language);
  const a4 = newProfile({ id: 'pA4', name: t('defaultProfileA4'), paper: 'A4', paperW: 210, paperH: 297, media: 'A4' });
  const a6 = newProfile({ id: 'pA6', name: t('defaultProfileA6'), paper: 'A6' });
  return {
    language,
    profiles: [a4, a6],
    activeProfileId: a4.id,
    autoPrint: { enabled: false, domains: '', maxLabels: AUTO_MAX_LABELS },
    notifications: true,
    codeLabel: defaultCodeLabel(t),
  };
}

export function paperSize(profile) {
  if (profile.paper === 'custom') return { w: +profile.paperW || 100, h: +profile.paperH || 150 };
  const p = PAPER_PRESETS[profile.paper] || PAPER_PRESETS.A6;
  return { w: p.w, h: p.h };
}

export function isSheetMode(profile) {
  return profile.paper === 'A4';
}

export async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  if (!settings || !Array.isArray(settings.profiles) || !settings.profiles.length) {
    // first run: the browser's language if the extension has it, else English
    const s = await defaultSettings(await detectLanguage());
    await chrome.storage.local.set({ settings: s });
    return s;
  }
  // checks every field and fills in the ones added by later versions
  return cleanSettings(settings);
}

export async function saveSettings(settings) {
  await chrome.storage.local.set({ settings });
}

export function activeProfile(settings, id) {
  return settings.profiles.find((p) => p.id === (id || settings.activeProfileId)) || settings.profiles[0];
}

export function profileSummary(p, t) {
  const paper = isSheetMode(p)
    ? `A4 → A6${p.perSheet > 1 ? ` ×${p.perSheet}` : ''}`
    : p.paper === 'custom'
      ? `${p.paperW}×${p.paperH} mm`
      : p.paper === '4x6' ? '4×6"' : p.paper.replace('x', '×');
  return `${p.printer || t('noPrinter')} · ${paper}`;
}

// base64 helpers (chrome.runtime messages carry JSON only).
export function bytesToB64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

export function b64ToBytes(b64) {
  const s = atob(b64);
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}

export function looksLikePdf(u8) {
  const head = String.fromCharCode.apply(null, u8.subarray(0, Math.min(1024, u8.length)));
  return head.includes('%PDF');
}
