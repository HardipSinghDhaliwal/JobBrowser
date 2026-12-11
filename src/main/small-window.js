// small-window.js — shared setup for the small tool windows (accounts, setup, assistant, autopilot).
//
// Plain titled, closable, non-modal, top-level windows. No `parent:` — the main window is a
// BaseWindow and a child BrowserWindow on macOS blacked it out. Esc and Cmd/Ctrl+W close the
// window; closing hands focus back to the main window.

function polish(win, getMain) {
  win.webContents.on('before-input-event', (e, i) => {
    if (i.type !== 'keyDown') return;
    if (i.key === 'Escape' || ((i.meta || i.control) && !i.alt && !i.shift && String(i.key).toLowerCase() === 'w')) { e.preventDefault(); win.close(); }
  });
  win.on('closed', () => { const m = getMain && getMain(); try { if (m && !m.isDestroyed()) m.focus(); } catch (_) {} });
}

module.exports = { polish };
