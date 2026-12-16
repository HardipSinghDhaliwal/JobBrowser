// agent-page.js — what the agent (agent.js) runs inside a job tab's frames.
//
// pageLib() is sent as source and runs in the tab's isolated world
// (frames.js), so the page's own JavaScript can neither see nor change it.
// It keeps one numbered reference per element it has shown (a WeakMap, so
// the page's DOM is never marked), which is how the agent's tools name
// elements: the numbers stay the same for the life of the document and are
// gone after a navigation.
//
//   call('snapshot', { limit, text })  → { url, title, items, text, textLength, scroll }
//   call('point', n)        → where to click element n, or why a real click won't reach it
//   call('focus', n, clear) / call('setValue', n, text) / call('selectOption', n, want) …
//   elementExpr(n)          → an expression returning element n (for DOM.setFileInputFiles)

function pageLib(walkDeep, customButton, innerNative) {
  if (globalThis.__jbAgent) return globalThis.__jbAgent;
  const refs = new Map();       // n → element
  const nums = new WeakMap();   // element → n
  let next = 1;
  const num = (el) => { let n = nums.get(el); if (!n) { n = next++; nums.set(el, n); refs.set(n, el); } return n; };
  const get = (n) => {
    const el = refs.get(n);
    if (!el || !el.isConnected) throw new Error('element ' + n + ' is gone from the page: take a new snapshot');
    return el;
  };
  const clean = (s, max = 120) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);

  // Every element, including inside open shadow roots (walkDeep, from shadow-walk.js).
  const walk = (root) => walkDeep(root);

  const ROLES = /^(button|link|checkbox|radio|switch|combobox|listbox|option|menuitem|menuitemcheckbox|menuitemradio|tab|textbox|searchbox|spinbutton|slider|treeitem)$/;
  function interactive(el) {
    const tag = el.tagName;
    // spl-button and the like: the inner native button is the one to click; a host without one is the button.
    if (customButton(el)) return !innerNative(el);
    if (tag === 'A') return el.hasAttribute('href') || el.hasAttribute('onclick') || el.getAttribute('role') === 'button' || (box(el) && getComputedStyle(el).cursor === 'pointer' && clean(el.innerText, 2) !== '');
    if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'SUMMARY') return true;
    if (tag === 'INPUT') return el.type !== 'hidden';
    if (el.isContentEditable) return !(el.parentElement && el.parentElement.isContentEditable);
    const role = el.getAttribute('role');
    if (role && ROLES.test(role)) return true;
    if (el.hasAttribute('onclick')) return true;
    if (el.hasAttribute('aria-label') && el.tagName.indexOf('-') > 0 && getComputedStyle(el).cursor === 'pointer') return true;
    const ti = el.getAttribute('tabindex');
    return ti !== null && Number(ti) >= 0 && clean(el.innerText, 2) !== '';
  }

  function kind(el) {
    const role = el.getAttribute('role');
    if (role && ROLES.test(role)) return role;
    const tag = el.tagName;
    if (customButton(el)) return 'button';
    if (tag === 'A') return 'link';
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'SELECT') return 'select';
    if (tag === 'TEXTAREA' || el.isContentEditable) return 'textbox';
    if (tag === 'INPUT') {
      const t = el.type;
      if (t === 'checkbox' || t === 'radio') return t;
      if (t === 'file') return 'file';
      if (/^(submit|button|reset|image)$/.test(t)) return 'button';
      if (t === 'range') return 'slider';
      return 'textbox';
    }
    return 'clickable';
  }

  function byIds(el, ids) {
    const root = el.getRootNode();
    return ids.split(/\s+/).map(id => { const x = (root.getElementById && root.getElementById(id)) || document.getElementById(id); return x ? x.innerText || x.textContent : ''; }).join(' ');
  }
  function label(el) {
    const aria = el.getAttribute('aria-label');
    if (clean(aria)) return clean(aria);
    const lb = el.getAttribute('aria-labelledby');
    if (lb && clean(byIds(el, lb))) return clean(byIds(el, lb));
    if (el.labels && el.labels.length) { const t = clean([...el.labels].map(l => l.innerText || l.textContent).join(' ')); if (t) return t; }
    const host = el.getRootNode().host;   // a button inside a web component: the text is often slotted in from the host
    if (host && (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') && !clean(el.innerText || el.textContent)) {
      const t = clean(host.getAttribute('aria-label') || host.innerText || host.textContent);
      if (t) return t;
    }
    const si = standIn(el);
    if (si && !box(el) && clean(si.innerText || si.parentElement.innerText)) return clean(si.innerText || si.parentElement.innerText);
    const k = kind(el);
    if (!/^(textbox|select|combobox|searchbox|spinbutton|slider|file)$/.test(k)) { const t = clean(el.innerText || el.textContent); if (t) return t; }
    if (el.tagName === 'INPUT' && /^(submit|button|reset)$/.test(el.type) && el.value) return clean(el.value);
    for (const a of ['placeholder', 'title', 'alt', 'name']) if (clean(el.getAttribute(a))) return clean(el.getAttribute(a));
    const img = el.querySelector && el.querySelector('img[alt]');
    if (img && clean(img.alt)) return clean(img.alt);
    // An unlabelled field: the text just before it.
    const prev = el.previousElementSibling || (el.parentElement && el.parentElement.previousElementSibling);
    return prev ? clean(prev.innerText, 80) : '';
  }
  // The question a radio button or checkbox answers.
  function group(el) {
    const g = el.closest('fieldset, [role=radiogroup], [role=group]');
    if (!g) return '';
    const lg = g.querySelector('legend');
    return clean((lg && (lg.innerText || lg.textContent)) || g.getAttribute('aria-label') || (g.getAttribute('aria-labelledby') && byIds(g, g.getAttribute('aria-labelledby'))), 100);
  }

  const box = (el) => { const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; return getComputedStyle(el).visibility !== 'hidden'; };
  // Shown on the page, or a check box, radio or file input drawn by its label or a styled stand-in.
  function shown(el) {
    if (el.tagName === 'INPUT' && /^(checkbox|radio|file)$/.test(el.type)) return el.getClientRects().length > 0 || (el.labels && [...el.labels].some(box)) || el.type === 'file' || !!standIn(el);
    return box(el);
  }
  // A hidden check box or radio drawn by an unlinked sibling (Taleo Business Edition answer lists): the drawn row to click.
  function standIn(el) {
    if (el.tagName !== 'INPUT' || !/^(checkbox|radio)$/.test(el.type)) return null;
    const p = el.parentElement;
    if (!p) return null;
    const sib = [...p.children].find(c => c !== el && box(c));
    return sib || (box(p) && p.querySelectorAll('input').length === 1 ? p : null);
  }

  function describe(el) {
    const k = kind(el);
    const it = { n: num(el), kind: k, label: label(el) };
    if (el.tagName === 'INPUT' && k === 'textbox' && el.type !== 'text') it.type = el.type;
    if (el.required || el.getAttribute('aria-required') === 'true') it.required = true;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') it.disabled = true;
    if (el.getAttribute('aria-invalid') === 'true') it.invalid = true;
    if (el.hasAttribute('aria-expanded')) it.expanded = el.getAttribute('aria-expanded') === 'true';
    if (k === 'checkbox' || k === 'radio' || k === 'switch' || k === 'menuitemcheckbox' || k === 'menuitemradio') {
      it.checked = el.tagName === 'INPUT' ? el.checked : el.getAttribute('aria-checked') === 'true';
      const g = group(el);
      if (g && g !== it.label) it.group = g;
    }
    if (k === 'option' || k === 'tab') it.selected = el.getAttribute('aria-selected') === 'true';
    if (el.tagName === 'SELECT') {
      it.value = clean(el.selectedOptions.length ? el.selectedOptions[0].text : '', 80);
      it.options = [...el.options].slice(0, 40).map(o => clean(o.text, 60));
      if (el.options.length > 40) it.more = el.options.length - 40;
    } else if (el.tagName === 'INPUT' && el.type === 'password') {
      it.value = el.value ? '(filled)' : '';
    } else if (el.tagName === 'INPUT' && el.type === 'file') {
      it.value = [...(el.files || [])].map(f => f.name).join(', ');
    } else if ((el.tagName === 'INPUT' && k !== 'button' && k !== 'checkbox' && k !== 'radio') || el.tagName === 'TEXTAREA') {
      it.value = clean(el.value, 200);
    } else if (el.isContentEditable) {
      it.value = clean(el.innerText, 200);
    }
    if (el.tagName === 'A' && el.href && !/^javascript:/i.test(el.getAttribute('href') || '')) it.href = el.href.slice(0, 200);
    return it;
  }

  function pageText() {
    return document.body ? (document.body.innerText || '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : '';
  }

  // Where the element is, inside its own frame's viewport.
  function target(el) {
    if (box(el)) return el;
    return (el.labels && [...el.labels].find(box)) || standIn(el);
  }

  const api = {
    snapshot({ limit = 400, text = 0 } = {}) {
      const items = [];
      let total = 0;
      for (const el of walk(document)) {
        if (!interactive(el) || !shown(el)) continue;
        total++;
        if (items.length < limit) items.push(describe(el));
      }
      const t = text ? pageText() : '';
      return { url: location.href, title: document.title, items, total, text: t.slice(0, text), textLength: t.length,
        scroll: { y: Math.round(scrollY), height: document.documentElement.scrollHeight, viewport: innerHeight } };
    },
    text(offset, limit) { const t = pageText(); return { text: t.slice(offset, offset + limit), length: t.length }; },
    has(s) { return pageText().toLowerCase().includes(String(s).toLowerCase()); },
    describe(n) { return describe(get(n)); },
    point(n) {
      const el = get(n);
      const tg = target(el);
      const d = describe(el);
      if (!tg) return { hidden: true, d };
      tg.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = tg.getBoundingClientRect();
      const x = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 2);
      const y = Math.min(Math.max(r.top + r.height / 2, 1), innerHeight - 2);
      const root = tg.getRootNode();
      let hit = (root.elementFromPoint ? root : document).elementFromPoint(x, y);
      while (hit && hit.shadowRoot && hit.shadowRoot.elementFromPoint) { const inner = hit.shadowRoot.elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner; }
      const composed = (a, b) => { for (let e = b; e; e = e.parentElement || (e.getRootNode && e.getRootNode().host)) if (e === a) return true; return false; };
      const reaches = hit && (hit === tg || composed(tg, hit) || composed(hit, tg) || (el.labels && [...el.labels].some(l => l === hit || l.contains(hit))));
      return reaches ? { x, y, d } : { covered: hit ? `${kind(hit)} "${label(hit)}"` : 'nothing', d };
    },
    click(n) { get(n).click(); return true; },
    el(n) { return get(n); },
    focus(n, clear) {
      const el = get(n);
      el.focus();
      if (clear) {
        if (typeof el.select === 'function') el.select();
        else if (el.isContentEditable) { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
      }
      return { password: el.tagName === 'INPUT' && el.type === 'password', kind: kind(el), editable: el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable };
    },
    value(n) { const el = get(n); return el.isContentEditable ? el.innerText : el.value; },
    // The way React and other frameworks see a typed value: the native setter, then input and change.
    setValue(n, v) {
      const el = get(n);
      if (el.isContentEditable) el.innerText = v;
      else {
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    },
    selectOption(n, want) {
      const el = get(n);
      if (el.tagName !== 'SELECT') return { notSelect: true };
      const w = clean(want).toLowerCase();
      const opts = [...el.options];
      const o = opts.find(x => clean(x.text).toLowerCase() === w || x.value.toLowerCase() === w)
        || opts.find(x => clean(x.text).toLowerCase().startsWith(w)) || opts.find(x => clean(x.text).toLowerCase().includes(w));
      if (!o) return { missing: true, options: opts.slice(0, 60).map(x => clean(x.text, 60)) };
      el.focus();
      el.value = o.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { selected: clean(o.text, 80) };
    },
    fileInput(n) {
      const el = get(n), q = (e) => (e.querySelectorAll ? [...e.querySelectorAll('input[type=file]')] : []);
      const isF = (e) => e && e.tagName === 'INPUT' && e.type === 'file';
      if (isF(el)) return el;
      const lab = el.closest && el.closest('label');
      const cands = [];
      const add = (...l) => l.flat().forEach(e => { if (isF(e) && !cands.includes(e)) cands.push(e); });
      add(q(el));
      if (lab) add(lab.control, q(lab));
      if (el.htmlFor) add(document.getElementById(el.htmlFor));
      let up = el.parentElement;
      for (let i = 0; i < 6 && up && !cands.length; i++, up = up.parentElement) add(q(up));
      const box = el.closest && el.closest('[role=dialog], .jobs-easy-apply-modal, form');
      if (!cands.length && box) add(q(box));
      if (!cands.length) throw new Error('element ' + n + ' is not a file upload and no file input found near it');
      const score = (e) => (/pdf/i.test(e.accept || '') ? 2 : 0) + (/resume|cv|curriculum/i.test([e.id, e.name, e.getAttribute('aria-label'), e.className].join(' ')) ? 2 : 0);
      return cands.sort((a, b) => score(b) - score(a))[0];
    },
    scroll(n, dy) {
      if (n) get(n).scrollIntoView({ block: 'center', behavior: 'instant' });
      else scrollBy(0, dy * innerHeight * 0.8);
      return { y: Math.round(scrollY), height: document.documentElement.scrollHeight, viewport: innerHeight };
    }
  };
  globalThis.__jbAgent = api;
  return api;
}

const { walkDeep, customButton, innerNative } = require('./shadow-walk');
const SRC = `(${pageLib.toString()})(${walkDeep.toString()}, ${customButton.toString()}, ${innerNative.toString()})`;
const call = (fn, ...args) => `${SRC}.${fn}(${args.map(a => JSON.stringify(a === undefined ? null : a)).join(', ')})`;
const elementExpr = (n) => call('fileInput', n);

module.exports = { call, elementExpr, pageLib };
