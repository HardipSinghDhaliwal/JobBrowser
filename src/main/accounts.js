// accounts.js — job-site accounts: sign in, or create the account, so Apply
// can go on past a careers site's login wall.
//
// Off until the person turns it on in Job Site Accounts (Accounts menu),
// with one email and one default password of their choosing. Both live in
// browser.bin (safeStorage-encrypted, like the rest), never in the profile
// the extension, the AI or the agent can read. The password is typed only
// by this module, only into password fields of the job tab being applied
// on.
//
// handle(tab) walks a site's sign-in pages, up to a few steps:
//   email-first page (email → Next)     fill the email, go on
//   sign-in page (email + password)     sign in; if the site says there is
//                                       no such account, follow its
//                                       "Create account" link
//   sign-up page (password + confirm)   fill email, password twice, names,
//                                       tick the terms box, create it
// and stops, returning why, at a CAPTCHA, an email to verify, or a page it
// cannot place. Every site it signed in to or created an account on is kept
// in the list the Accounts window shows.

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const CAPTCHA = /hcaptcha|recaptcha|challenges\.cloudflare|turnstile|arkoselabs|funcaptcha/i;
// A CAPTCHA the person has to click (not the invisible kind many pages carry).
const CAPTCHA_BOX = /recaptcha\/(enterprise|api2)\/(anchor|bframe)|hcaptcha\.com.*frame=(checkbox|challenge)|challenges\.cloudflare\.com/i;
const SOCIAL = /\b(with|via)\b|google|linkedin|apple|facebook|microsoft|indeed|github/i;
const NO_ACCOUNT = /(no|couldn'?t find (an|your)|could not find (an|your)) account|account (does ?n[o']t|doesn't) exist|not registered|user not found|email (address )?(is )?not (found|recognized|registered)|invalid (email|username|user) or password|incorrect (email|username|password)|(email|password) (is )?incorrect|wrong password/i;
const EXISTS = /already (have an account|registered|exists|in use|taken)|account (already )?exists|email (is )?already/i;
const VERIFY = /verify your (email|account)|verification (code|link|email)|check your (e-?mail|inbox)|confirm your e-?mail|activation (link|email)|we('ve| have) sent (you )?(an? )?(email|code|link)/i;

// Runs in the job tab's isolated world: the sign-in or sign-up form, roles assigned.
function authLib() {
  if (globalThis.__jbAuth) return globalThis.__jbAuth;
  const els = new Map(), nums = new WeakMap();
  let next = 1;
  const num = (el) => { let n = nums.get(el); if (!n) { n = next++; nums.set(el, n); els.set(n, el); } return n; };
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  const deep = (root, sel) => { const out = [...root.querySelectorAll(sel)]; for (const e of root.querySelectorAll('*')) if (e.shadowRoot) out.push(...deep(e.shadowRoot, sel)); return out; };
  const near = (el) => { const c = el.closest('label, .form-group, .field, div'); return c ? c.innerText || '' : ''; };
  const labelOf = (el) => [el.getAttribute('aria-label'), el.labels && [...el.labels].map(l => l.innerText).join(' '), el.placeholder, el.name, el.id, el.getAttribute('autocomplete')]
    .filter(Boolean).join(' ').toLowerCase();
  const api = {
    analyze() {
      const inputs = deep(document, 'input, textarea').filter(e => e.type !== 'hidden' && !e.disabled && (vis(e) || (e.type === 'checkbox' && e.labels && [...e.labels].some(vis))));
      const fields = [];
      for (const e of inputs) {
        const l = labelOf(e);
        const again = /confirm|re-?enter|repeat|again|verify|retype/.test(l);
        let role = null;
        if (e.type === 'password') role = again ? 'confirm' : 'password';
        else if (e.type === 'email' || /e-?mail/.test(l)) role = again ? 'emailConfirm' : 'email';
        else if (/user ?name|login|user ?id/.test(l)) role = 'email';
        else if (/first.?name|given.?name|fname/.test(l)) role = 'first';
        else if (/last.?name|surname|family.?name|lname/.test(l)) role = 'last';
        else if (/phone|mobile/.test(l) && e.type !== 'checkbox') role = 'phone';
        else if (e.type === 'checkbox' && /terms|privacy|agree|consent|policy|accept/i.test(l + ' ' + near(e))) role = 'agree';
        if (role) fields.push({ n: num(e), role, filled: e.type === 'checkbox' ? e.checked : !!e.value });
      }
      const pws = fields.filter(f => f.role === 'password');
      if (pws.length >= 2) pws.slice(1).forEach(f => { f.role = 'confirm'; });
      const buttons = deep(document, 'button, input[type=submit], input[type=button], [role=button], a').filter(vis)
        .map(b => ({ n: num(b), text: (b.innerText || b.value || b.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 60), submit: b.type === 'submit',
          disabled: !!(b.disabled || b.getAttribute('aria-disabled') === 'true') }))
        .filter(b => b.text);
      const errors = deep(document, '[role=alert], .error, .errors, .invalid-feedback, [aria-invalid=true] ~ *, .iCIMS_Error, .field-error')
        .filter(vis).map(e => (e.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 4);
      return { url: location.href, fields, buttons, errors, text: (document.body ? document.body.innerText : '').slice(0, 4000) };
    },
    focus(n) { const e = els.get(n); if (!e || !e.isConnected) return false; e.focus(); if (e.select) e.select(); return true; },
    value(n) { const e = els.get(n); return e ? e.value : null; },
    setValue(n, v) {
      const e = els.get(n);
      Object.getOwnPropertyDescriptor(e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(e, v);
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
      e.dispatchEvent(new Event('blur', { bubbles: true }));
      return true;
    },
    check(n) { const e = els.get(n); if (e && !e.checked) e.click(); return !!(e && e.checked); },
    rect(n) {
      const e = els.get(n);
      if (!e || !e.isConnected) return null;
      e.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = e.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    },
    click(n) { const e = els.get(n); if (e) e.click(); return !!e; },
    // A CAPTCHA the person must click: its frame is on the page and big enough to see
    // (the invisible kind keeps a frame too, hidden or tiny).
    captchaBox(re) {
      return deep(document, 'iframe').some(f => {
        if (!new RegExp(re, 'i').test(f.src || '')) return false;
        const r = f.getBoundingClientRect();
        return r.width >= 60 && r.height >= 40 && vis(f) && getComputedStyle(f).opacity !== '0';
      });
    },
    el(n) { return els.get(n) || null; }
  };
  globalThis.__jbAuth = api;
  return api;
}
const SRC = '(' + authLib.toString() + ')()';
const lib = (fn, ...args) => `${SRC}.${fn}(${args.map(a => JSON.stringify(a)).join(', ')})`;

function makeAccounts({ data, store }) {
  const d = data.local;
  const get = () => d.get({ accountsOn: false, accountEmail: '', accountPassword: '', accountSites: {} });
  const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (_) { return ''; } };

  async function settle(wc) {
    await sleep(800);
    const t0 = Date.now();
    while (wc.isLoading() && Date.now() - t0 < 15000) await sleep(200);
    await sleep(800);
  }

  // The frame holding the sign-in form (the one with a password, else an email and a button).
  async function findForm(fm) {
    let best = null;
    for (const f of await fm.frames()) {
      if (!/^https?:/.test(f.url) || CAPTCHA.test(f.url)) continue;
      let a;
      try { a = await fm.evaluate(f.frameId, lib('analyze')); } catch (_) { continue; }
      // A password field, or an email-first step: just an email box on a page about signing in.
      const pw = a.fields.some(x => x.role === 'password' || x.role === 'confirm');
      const emailStep = !pw && a.fields.length && a.fields.every(x => x.role === 'email' || x.role === 'agree') && /sign ?in|log ?in|account|password/i.test(a.text);
      const score = pw ? 2 : emailStep ? 1 : 0;
      if (score && (!best || score > best.score)) best = { frame: f.frameId, score, ...a };
    }
    return best;
  }

  async function captchaShown(fm) {
    for (const f of await fm.frames()) {
      if (!/^https?:/.test(f.url) || CAPTCHA.test(f.url)) continue;
      try { if (await fm.evaluate(f.frameId, lib('captchaBox', CAPTCHA_BOX.source))) return true; } catch (_) {}
    }
    return false;
  }

  async function fill(fm, frame, n, value) {
    if (!(await fm.evaluate(frame, lib('focus', n)))) return false;
    await fm.insertText(String(value));
    await sleep(60);
    if ((await fm.evaluate(frame, lib('value', n))) !== String(value)) await fm.evaluate(frame, lib('setValue', n, String(value)));
    return true;
  }

  // A real mouse click first; if the same button is pressed again (the page did
  // not react), the element's own click() instead.
  async function press(tab, frame, n, again) {
    if (frame === 0 && !again) {
      const r = await tab.frames.evaluate(0, lib('rect', n));
      if (r) { await sleep(150); await tab.frames.clickChecked(0, lib('el', n), r.x, r.y); return; }
    }
    await tab.frames.evaluate(frame, lib('click', n));
  }

  const pick = (buttons, re) => buttons.find(b => re.test(b.text) && !SOCIAL.test(b.text));

  // → { ok: true, created } or { ok: false, message }
  async function handle(tab, log = () => {}) {
    const s = get();
    if (!s.accountsOn || !s.accountEmail || !s.accountPassword) return { ok: false, message: 'Sign-in or account page: turn on Job Site Accounts (Accounts menu) or sign in yourself, then press Continue.' };
    const fm = tab.frames, wc = tab.view.webContents;
    const host = hostOf(wc.getURL());
    const p = store.local.get(['legalFirstName', 'legalLastName', 'fullName', 'phone']);
    const first = p.legalFirstName || String(p.fullName || '').split(' ')[0] || '';
    const last = p.legalLastName || String(p.fullName || '').split(' ').slice(-1)[0] || '';
    let created = false, triedCreate = false, lastPress = '', submitted = '';
    const pressOnce = async (frame, b) => { const key = `${frame}|${b.text}`; await press(tab, frame, b.n, key === lastPress); lastPress = key; };
    for (let step = 0; step < 6; step++) {
      const form = await findForm(fm);
      if (form && await captchaShown(fm)) return { ok: false, message: `${host}: a CAPTCHA is on the sign-in page. Solve it, then press Continue.` };
      if (!form || (form.score === 1 && !pick(form.buttons, /^(next|continue|sign in|log ?in)\b/i))) {
        if (step === 0) return { ok: false, message: `${host}: could not find its sign-in form. Sign in yourself, then press Continue.` };
        const sites = get().accountSites;
        sites[host] = { email: s.accountEmail, created: created || !!(sites[host] && sites[host].created), at: new Date().toISOString() };
        d.set({ accountSites: sites });
        return { ok: true, created };
      }
      const text = form.text;
      if (VERIFY.test(text)) return { ok: false, message: `${host}: check ${s.accountEmail} for its verification email, open the link, then press Continue.` };
      const hasPw = form.fields.some(x => x.role === 'password');
      const signup = form.fields.some(x => x.role === 'confirm') || (hasPw && (form.fields.some(x => x.role === 'first') || triedCreate));
      if (!signup && NO_ACCOUNT.test(text) && !triedCreate) {
        const create = pick(form.buttons, /create (an |your )?account|sign ?up|register|new (user|candidate)|join/i);
        if (!create) return { ok: false, message: `${host}: no account with ${s.accountEmail}, and no "Create account" link found. Create it yourself, then press Continue.` };
        log(`${host}: no account yet, creating one`);
        triedCreate = true;
        await pressOnce(form.frame, create);
        await settle(wc);
        continue;
      }
      if (signup && EXISTS.test(text)) {
        const signin = pick(form.buttons, /^(sign in|log ?in)\b/i);
        if (signin) { await pressOnce(form.frame, signin); await settle(wc); triedCreate = true; continue; }
      }
      for (const f of form.fields) {
        const value = { email: s.accountEmail, emailConfirm: s.accountEmail, password: s.accountPassword, confirm: s.accountPassword, first, last, phone: p.phone }[f.role];
        if (f.role === 'agree') { if (signup) await fm.evaluate(form.frame, lib('check', f.n)); continue; }
        // Login, email and password always get the saved ones; names and phone only when empty.
        if (value && (!f.filled || !/^(first|last|phone)$/.test(f.role))) await fill(fm, form.frame, f.n, value);
      }
      const go = signup
        ? pick(form.buttons, /^(create( an| my)? account|sign ?up|register|create|continue|next|submit|get started)\b/i)
        : pick(form.buttons, /^(sign in|log ?in|continue|next|submit)\b/i);
      if (!go) return { ok: false, message: `${host}: filled the ${signup ? 'sign-up' : 'sign-in'} form but found no button to press. Press it yourself, then Continue.` };
      // Pressed this form's button already and it is still here: never press again (that is what
      // breaks sites). Say what the page says, and hand over.
      const formKey = `${form.url.split('#')[0]}|${go.text}`;
      if (submitted === formKey) {
        const why = form.errors.length ? ` The page says: ${form.errors.join(' · ').slice(0, 200)}` : '';
        return { ok: false, message: `${host}: pressed “${go.text}” and the page did not move on.${why} Finish it yourself, then press Continue.` };
      }
      if (go.disabled) return { ok: false, message: `${host}: “${go.text}” is greyed out (usually a CAPTCHA or a field the site wants). Finish it yourself, then press Continue.` };
      log(`${host}: ${signup ? 'creating an account' : 'signing in'} as ${s.accountEmail}`);
      await pressOnce(form.frame, go);
      submitted = formKey;
      if (signup) created = true;
      await settle(wc);
      await sleep(1500);   // sites check and redirect after the click; a CAPTCHA may pop up
      if (await captchaShown(fm)) return { ok: false, message: `${host}: a CAPTCHA came up after “${go.text}”. Solve it (the site usually goes on by itself), then press Continue.` };
    }
    return { ok: false, message: `${host}: the sign-in did not finish after several steps. Check the page, then press Continue.` };
  }

  return {
    on: () => { const s = get(); return s.accountsOn && !!s.accountEmail && !!s.accountPassword; },
    // For the Accounts window: never the password back, only whether one is set.
    view: () => { const s = get(); return { on: s.accountsOn, email: s.accountEmail, hasPassword: !!s.accountPassword, sites: s.accountSites }; },
    save({ on, email, password }) {
      const patch = { accountsOn: !!on, accountEmail: String(email || '').trim().slice(0, 200) };
      if (typeof password === 'string' && password) patch.accountPassword = password.slice(0, 200);
      d.set(patch);
      return this.view();
    },
    forget(host) { const sites = get().accountSites; delete sites[String(host)]; d.set({ accountSites: sites }); return this.view(); },
    handle
  };
}

module.exports = { makeAccounts, NO_ACCOUNT, VERIFY, EXISTS };
