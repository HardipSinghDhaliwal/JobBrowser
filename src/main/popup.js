// popup.js — which window.open calls are real pop-ups (sign-in windows that
// answer their opener through postMessage) and which are tabs, plus the size
// and position of a pop-up. Pure functions: no Electron needed.

const DEFAULT = { width: 500, height: 650 };

// 'popup,width=500,height=600,left=10' → { popup: true, width: 500, height: 600, left: 10 }
function parseFeatures(features) {
  const out = {};
  for (const part of String(features || '').split(/[,\s]+/)) {
    if (!part) continue;
    const [k, v = ''] = part.split('=');
    const key = k.trim().toLowerCase();
    if (['width', 'height', 'left', 'top', 'innerwidth', 'innerheight', 'screenx', 'screeny'].includes(key)) {
      const n = parseInt(v, 10);
      if (Number.isFinite(n)) out[key] = n;
    } else if (key === 'popup') out.popup = !/^(no|0|false)$/i.test(v);
  }
  if (out.innerwidth != null && out.width == null) out.width = out.innerwidth;
  if (out.innerheight != null && out.height == null) out.height = out.innerheight;
  return out;
}

// A window.open with a size (or "popup", or Chromium's 'new-window') is a pop-up; links and plain window.open are tabs.
function isPopup({ disposition, features } = {}) {
  const f = parseFeatures(features);
  return disposition === 'new-window' || f.popup === true || f.width != null || f.height != null;
}

// Requested size (default 500x650), kept between 300 and the main window's size, centered over the main window.
function popupBounds(features, parent) {
  const f = parseFeatures(features);
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, Math.max(lo, hi)));
  const p = parent || { x: 0, y: 0, width: 1280, height: 800 };
  const width = clamp(f.width || DEFAULT.width, 300, p.width);
  const height = clamp(f.height || DEFAULT.height, 300, p.height);
  return { width, height, x: Math.round(p.x + (p.width - width) / 2), y: Math.round(p.y + (p.height - height) / 2) };
}

module.exports = { parseFeatures, isPopup, popupBounds, DEFAULT };
