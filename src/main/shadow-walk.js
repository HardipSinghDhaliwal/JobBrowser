/* global document */
// shadow-walk.js — pieces that run inside job-tab frames and see through open shadow roots
// (web-component sites such as SmartRecruiters' Easy Apply). Each function is self-contained:
// it is sent as source (agent-page.js, engine-host.js) and is also unit-tested on fake node trees.

// Every element under root (Document, ShadowRoot or Element): the shadow content of each host first, then its light children.
function walkDeep(root) {
  const out = [];
  const go = (node) => {
    for (const el of Array.from(node.children || [])) {
      out.push(el);
      if (el.shadowRoot) go(el.shadowRoot);
      go(el);
    }
  };
  go(root);
  return out;
}

// A custom element that acts as a button (spl-button, my-button, ...), not counting its inner native button.
function customButton(el) {
  const tag = String(el.tagName || '').toLowerCase();
  if (tag.indexOf('-') < 0 || !/button/.test(tag)) return false;
  return true;
}

// The native button/link inside a custom button's shadow root, if it has one (that one is the clickable).
function innerNative(el) {
  const sr = el.shadowRoot;
  return sr && sr.querySelector ? sr.querySelector('button,input[type=submit],input[type=button],a[href],[role=button]') : null;
}

// Runs in the page after page-collect.js / page-apply.js: JafPage.scan() also returns buttons that
// live in shadow roots or whose text is only slotted in (an empty textContent), and tags them so clickButton finds them.
function patchScan() {
  const P = globalThis.JafPage;
  if (!P || !P.scan || P.scan.__shadow || !P._u) return;
  const { clean, deepAll, shown } = P._u;
  const orig = P.scan;
  const ids = new WeakMap();
  let n = 0;
  const kindOf = (t) => /^(sign in|log in|login|create account|sign up|register)\b/i.test(t) ? 'account'
    : /\b(submit|send application|finish|complete application)\b|^apply( now)?$|^review and submit/i.test(t) ? 'submit'
    : /^(next|continue|save (and|&) continue|next step|proceed|continue to next step|save and next|review( your application)?$)\b/i.test(t) ? 'next' : 'other';
  const text = (b) => clean((b.tagName === 'INPUT' && b.value) || b.getAttribute('aria-label') || b.innerText || b.textContent
    || (b.getRootNode().host && (b.getRootNode().host.getAttribute('aria-label') || b.getRootNode().host.innerText))).slice(0, 80);
  const inNav = (b) => { for (let e = b; e; e = e.parentElement || (e.getRootNode && e.getRootNode().host)) if (e.matches && e.matches('nav,[role=navigation],[class*="pagination" i]')) return true; return false; };
  P.scan = function () {
    const s = orig.apply(this, arguments);
    if (!s || !s.buttons) return s;
    const have = new Set(s.buttons.map(b => b.id));
    const cands = deepAll(document, '*').filter(e => /^(BUTTON|A)$|button/i.test(e.tagName) || e.getAttribute('role') === 'button' || (e.tagName === 'INPUT' && /^(submit|button)$/.test(e.type)));
    const within = (e, root) => { for (let x = e; x; x = x.parentElement || (x.getRootNode && x.getRootNode().host)) if (x === root) return true; return false; };
    const origEls = deepAll(document, '[data-jaf-btn]').filter(e => have.has(e.getAttribute('data-jaf-btn')));
    // An open modal blocks the page behind it: when it holds buttons, only those count.
    const modals = deepAll(document, '[role=dialog][aria-modal=true],dialog[open]').filter(shown);
    const modal = modals.length ? modals[modals.length - 1] : null;
    const scoped = modal && (origEls.some(e => within(e, modal)) || cands.some(e => within(e, modal) && shown(e)));
    for (const b of cands) {
      if (scoped && !within(b, modal)) continue;
      if (b.tagName === 'A' && b.getAttribute('role') !== 'button') continue;
      const tag = b.tagName.toLowerCase();
      if (tag.indexOf('-') > 0 && b.shadowRoot && b.shadowRoot.querySelector('button,[role=button],a[href]')) continue;   // its inner button is listed instead
      if (have.has(b.getAttribute('data-jaf-btn')) || !shown(b)) continue;
      const t = text(b);
      if (!t) continue;
      if (!ids.has(b)) ids.set(b, 'btn:shadow:' + (++n));
      const id = ids.get(b);
      b.setAttribute('data-jaf-btn', id);
      let kind = kindOf(t);
      if (kind === 'next' && inNav(b)) kind = 'other';
      s.buttons.push({ id, text: t, kind, disabled: !!(b.disabled || b.getAttribute('aria-disabled') === 'true') });
    }
    return s;
  };
  P.scan.__shadow = true;
}

module.exports = { walkDeep, customButton, innerNative, patchScan };
