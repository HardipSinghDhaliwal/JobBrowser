// engine-host.js — the shared engine's host inside JobBrowser (main process).
//
// Same contract as the extension's panel-fill.js (collect / apply / read /
// ai), over frames.js instead of chrome.scripting, plus real input where it
// helps: in the top frame, text is typed with Input.insertText and radios,
// checkboxes and Yes/No buttons get a real mouse click (isTrusted events,
// like a person). Each is read back; if the page did not take it, the
// engine's own event-based path runs instead. Selects, comboboxes, dates and
// fields in other frames use that event path directly. Dropdown buttons
// (Workday's Select One) are opened and chosen with real clicks, via the
// engine's trustedCombo.

const fs = require('fs');
const path = require('path');
const { patchScan } = require('./shadow-walk');

const TYPED = new Set(['text', 'email', 'tel', 'url', 'number', 'textarea']);
// CAPTCHA widgets are never read or filled (their inner fields are not questions).
const CAPTCHA_FRAME = /hcaptcha\.com|recaptcha|challenges\.cloudflare\.com|turnstile|arkoselabs|funcaptcha|captcha/i;
const CLICKED = new Set(['radio', 'checkbox', 'yesno']);

function makeEngineHost({ tab, coreRoot, worker, control, log }) {
  const fm = tab.frames;
  const source = ['page-collect.js', 'page-apply.js'].map(f => fs.readFileSync(path.join(coreRoot, f), 'utf8')).join('\n;\n') + `\n;(${patchScan.toString()})();true`;
  const local = (id) => id.slice(id.indexOf('::') + 2);
  const q = JSON.stringify;
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  async function inject(frameId) { await fm.evaluate(frameId, source); }

  async function trustedType(field, value) {
    const id = local(field.id);
    if (!(await fm.evaluate(0, `JafPage.focusForTyping(${q(id)})`))) return null;
    await fm.insertText(String(value));
    await fm.evaluate(0, `JafPage.commit(${q(id)})`);
    await sleep(60);
    return fm.evaluate(0, `JafPage.read(${q(id)})`);
  }

  async function trustedClick(field, value) {
    const id = local(field.id);
    const opt = field.kind === 'checkbox' ? null : value;
    if (field.kind === 'checkbox') {
      const now = await fm.evaluate(0, `JafPage.read(${q(id)})`);
      if (now === (value === true)) return now;
    }
    const r = await fm.evaluate(0, `JafPage.locate(${q(id)}, ${q(opt)})`);
    if (!r || r.width < 1) return null;
    await sleep(120);   // let the scroll settle before clicking
    await fm.click(r.x + r.width / 2, r.y + r.height / 2);
    await sleep(120);
    return fm.evaluate(0, `JafPage.read(${q(id)})`);
  }

  const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const matches = (now, value) => (typeof value === 'boolean' ? now === value
    : norm(now) === norm(value) || (String(value).replace(/\D/g, '').length >= 7 && String(now).replace(/\D/g, '') === String(value).replace(/\D/g, '')));

  return {
    async collect() {
      const out = [];
      for (const f of await fm.frames()) {
        if (!/^(https?:|about:blank)/.test(f.url) || CAPTCHA_FRAME.test(f.url)) continue;
        try {
          await inject(f.frameId);
          const r = await fm.evaluate(f.frameId, 'JafPage.collect()');
          if (r && r.fields) out.push({ frame: f.frameId, url: r.url, fields: r.fields.map(x => ({ ...x, id: f.frameId + '::' + x.id })) });
        } catch (_) { /* frame gone or not ready */ }
      }
      return out;
    },
    async apply(field, value, hint) {
      const id = local(field.id);
      if (field.frame === 0 && (TYPED.has(field.kind) || CLICKED.has(field.kind)) && !Array.isArray(value)) {
        try {
          const before = await fm.evaluate(0, `JafPage.read(${q(id)})`);
          const now = TYPED.has(field.kind) ? await trustedType(field, value) : await trustedClick(field, value);
          if (now != null && matches(now, value)) return { ok: true, before, value: now, trusted: true };
        } catch (_) { /* fall through to the event path */ }
      }
      return fm.evaluate(field.frame, `JafPage.apply(${q(id)}, ${q(value)}, ${q(hint || {})})`);
    },
    read: (field) => fm.evaluate(field.frame, `JafPage.read(${q(local(field.id))})`).catch(() => undefined),
    async unlock() {
      for (const f of await fm.frames()) {
        if (!/^(https?:|about:blank)/.test(f.url) || CAPTCHA_FRAME.test(f.url)) continue;
        try { await inject(f.frameId); await fm.evaluate(f.frameId, 'JafPage.unlockAgreements()'); } catch (_) {}
      }
    },
    // Real input for dropdown buttons that ignore script clicks (Workday's
    // Select One); the engine's trustedCombo drives these. Top frame only,
    // where the CDP mouse coordinates are the page's own.
    page: (field, method, ...args) => fm.evaluate(field.frame, `JafPage.${method}(${[q(local(field.id)), ...args.map(a => q(a))].join(', ')})`),
    async trustedClick(field, r) {
      if (field.frame !== 0 || !r || r.width < 1) return false;
      await fm.click(r.x + r.width / 2, r.y + r.height / 2);
      return true;
    },
    // Real keystrokes for typeahead lists (Greenhouse Location): one trusted
    // key event per character; the engine falls back to its own typing if the
    // list never appears.
    async trustedType(field, text) {
      if (field.frame !== 0) return false;
      await fm.typeChars(String(text), 70);
      return true;
    },
    peek: (field) => fm.evaluate(field.frame, `JafPage.peekOptions(${q(local(field.id))})`).catch(() => []),
    async ai(system, user) {
      const r = await worker.request({ type: 'JAF_AI', system, user });
      if (!r || r.error) throw new Error((r && r.error) || 'no reply from the AI');
      return r.text;
    },
    control, log,
    // for the runner
    async restore(field, before) { return fm.evaluate(field.frame, `JafPage.restore(${q(local(field.id))}, ${q(before)})`); },
    async scan() {
      const out = { buttons: [], signals: { captcha: false, password: false, signature: false, signaturePad: false, errors: [] }, url: '' };
      for (const f of await fm.frames()) {
        if (!/^(https?:|about:blank)/.test(f.url)) continue;
        try {
          await inject(f.frameId);
          const s = await fm.evaluate(f.frameId, 'JafPage.scan()');
          if (f.frameId === 0) out.url = s.url;
          out.buttons.push(...s.buttons.map(b => ({ ...b, frame: f.frameId })));
          for (const k of ['captcha', 'password', 'signature', 'signaturePad']) out.signals[k] = out.signals[k] || s.signals[k];
          out.signals.errors.push(...s.signals.errors);
        } catch (_) {}
      }
      return out;
    },
    async clickButton(btn) {
      if (btn.frame === 0) {
        const r = await fm.evaluate(0, `JafPage.buttonRect(${q(btn.id)})`);
        if (r && r.width > 0) {
          await sleep(150);
          await fm.clickChecked(0, `JafPage._u.deepAll(document, '[data-jaf-btn]').find(e => e.getAttribute('data-jaf-btn') === ${q(btn.id)})`, r.x + r.width / 2, r.y + r.height / 2);
          return true;
        }
      }
      return fm.evaluate(btn.frame, `JafPage.clickButton(${q(btn.id)})`);
    }
  };
}

module.exports = { makeEngineHost };
