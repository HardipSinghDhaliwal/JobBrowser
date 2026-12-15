// store.js — chrome.storage for JobBrowser: local (on disk) and session (memory).
//
// The extension's code calls chrome.storage.local / .session exactly as in
// Chrome; this is what answers. The local area is one JSON document,
// encrypted as a whole with Electron's safeStorage (the macOS Keychain holds
// the key) and written atomically to <userData>/storage.bin. API keys, the
// SSN, the resume and everything else saved there are never on disk in
// plain text. The session area lives in memory and is gone on quit, like
// Chrome's.
//
// Changes go to every listener as chrome.storage.onChanged(changes, area).
//
// NEVER_KEPT keys are not stored at all: dropped when the file loads and
// ignored when set (the person chose not to keep an SSN in JobBrowser).

const fs = require('fs');
const path = require('path');

const NEVER_KEPT = new Set(['ssn']);

class Area {
  constructor(name, data, onChange) {
    this.name = name;
    this.data = data;
    this.onChange = onChange;
  }
  get(keys) {
    const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
    if (keys == null) return copy(this.data);
    if (typeof keys === 'string') keys = [keys];
    const out = {};
    if (Array.isArray(keys)) { for (const k of keys) if (k in this.data) out[k] = copy(this.data[k]); return out; }
    for (const [k, def] of Object.entries(keys)) out[k] = k in this.data ? copy(this.data[k]) : def;
    return out;
  }
  set(patch) {
    const changes = {};
    for (const [k, v] of Object.entries(patch || {})) {
      if (NEVER_KEPT.has(k)) continue;
      const nv = v === undefined ? null : JSON.parse(JSON.stringify(v));
      changes[k] = { oldValue: this.data[k], newValue: nv };
      this.data[k] = nv;
    }
    if (Object.keys(changes).length) this.onChange(changes, this.name);
  }
  remove(keys) {
    const changes = {};
    for (const k of [].concat(keys || [])) if (k in this.data) { changes[k] = { oldValue: this.data[k] }; delete this.data[k]; }
    if (Object.keys(changes).length) this.onChange(changes, this.name);
  }
  clear() {
    const changes = {};
    for (const k of Object.keys(this.data)) changes[k] = { oldValue: this.data[k] };
    this.data = {};
    if (Object.keys(changes).length) this.onChange(changes, this.name);
  }
  bytes(keys) {
    const sel = keys == null ? this.data : this.get(keys);
    return Buffer.byteLength(JSON.stringify(sel));
  }
}

// crypto: { encrypt(string) → Promise<Buffer>, decrypt(Buffer) → Promise<string>, available() }
async function openStore(dir, crypto, name = 'storage.bin') {
  const file = path.join(dir, name);
  let data = {};
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file);
    data = JSON.parse(await crypto.decrypt(raw));
  }
  let dropped = false;
  for (const k of NEVER_KEPT) if (k in data) { delete data[k]; dropped = true; }
  const listeners = new Set();
  let timer = null, writing = Promise.resolve(), dirty = false;

  async function flush() {
    if (!dirty) return;
    dirty = false;
    const buf = await crypto.encrypt(JSON.stringify(local.data));
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, buf, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  const schedule = () => {
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(() => { writing = writing.then(flush).catch(e => console.error('[store] write failed:', e.message)); }, 250);
  };
  const emit = (changes, area) => {
    if (area === 'local') schedule();
    for (const l of listeners) { try { l(changes, area); } catch (_) {} }
  };

  const local = new Area('local', data, emit);
  const session = new Area('session', {}, emit);
  if (dropped) schedule();   // rewrite the file without them
  return {
    local, session,
    onChanged: { add: (l) => listeners.add(l), remove: (l) => listeners.delete(l) },
    async close() { clearTimeout(timer); dirty = true; await writing; await flush(); }
  };
}

module.exports = { openStore, Area, NEVER_KEPT };
