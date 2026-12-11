// dock.js (UI) — the title bar of a docked panel: its name and a close button.
'use strict';
document.getElementById('x').addEventListener('click', () => window.jbDock.close());
window.jbDock.onTitle((t) => { document.getElementById('t').textContent = t; });
