// Project links. Fill these in before publishing.
export const LINKS = {
  // GitHub releases page with the helper installers (.pkg / .exe).
  releases: 'https://github.com/kepak1/intelligent-label-printing/releases/latest',
  // Direct downloads of the latest helper installers (asset names produced by helper/build.sh).
  helperMac: 'https://github.com/kepak1/intelligent-label-printing/releases/latest/download/LabelPrintingHelper-macOS.pkg',
  helperWindows: 'https://github.com/kepak1/intelligent-label-printing/releases/latest/download/LabelPrintingHelper-Windows-x64.exe',
  helperWindowsArm: 'https://github.com/kepak1/intelligent-label-printing/releases/latest/download/LabelPrintingHelper-Windows-arm64.exe',
  // User guide per language: <guide><language>.md
  guide: 'https://github.com/kepak1/intelligent-label-printing/blob/main/docs/guide/',
  // Donations (they fund code signing of the installers). Empty = button hidden.
  donate: 'https://ko-fi.com/kepak1',
  donatePl: '', // optional separate page for the Polish UI, e.g. buycoffee.to
};

// Extension IDs the helper allows by default, one per store that assigns its own
// (keep in sync with allowedOrigins in helper/main.go). The first one comes from
// "key" in manifest.json and is also the Chrome Web Store ID.
export const EXTENSION_IDS = ['fcfpnegfonhlplflgmjapjgkdcpdfkma'];

// Older helpers still print, but the settings page asks to update them (2.2.0 has security fixes).
export const MIN_HELPER_VERSION = '2.2.0';

export function donateUrl(language) {
  return (language === 'pl' && LINKS.donatePl) || LINKS.donate || LINKS.donatePl || '';
}

export function helperConfigured() {
  return !LINKS.releases.includes('/OWNER/');
}

export function versionLess(a, b) {
  const pa = String(a || '0').split('.').map(Number);
  const pb = String(b || '0').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0);
  }
  return false;
}
