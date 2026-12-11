// review-form.js — reads a page for the Review gate: the form fields from a snapshot, the label/value
// pairs the Review step shows as plain text, and writes safe fixes back through the agent's `type` tool.
// Pure parsing except applyFixes/runReview, which take the same `call` / `fix` objects as fixups.js.

const RE = {
  text: /^\[(\w+)\] textbox(?:\([a-z]+\))? "(.*?)" value="(.*?)"(.*)$/,
  combo: /^\[(\w+)\] combobox "(.*?)" value="(.*?)"(.*)$/,
  select: /^\[(\w+)\] select "(.*?)" value="(.*?)"(.*)$/,
  radio: /^\[(\w+)\] radio "(.*)" in "(.*)" (checked|unchecked)/
};
const bare = (s) => String(s).replace(/\s*\*\s*$/, '').replace(/\s+required$/, '').trim();

// Snapshot lines → [{ref, kind, label, value, required}]. A radio group is one item whose value is the checked option.
function parseFields(lines) {
  const out = [], groups = new Map();
  for (const l of lines) {
    for (const kind of ['text', 'combo', 'select']) {
      const m = RE[kind].exec(l);
      if (m) { out.push({ ref: m[1], kind, label: bare(m[2]), value: m[3], required: /required/.test(m[4]) || /\*\s*$/.test(m[2]) }); break; }
    }
    const r = RE.radio.exec(l);
    if (r) { const g = groups.get(r[3]) || { kind: 'radio', label: bare(r[3]), value: '', required: false }; if (r[4] === 'checked') g.value = r[2]; groups.set(r[3], g); }
  }
  return [...out, ...groups.values()];
}

// The Review step is plain text: a label line, then its value line ("Email\nme@x.com"), or "Label: value".
function textPairs(text) {
  const lines = String(text || '').split('\n').map(s => s.trim()).filter(Boolean), out = [];
  lines.forEach((l, i) => {
    const m = /^([^:]{2,80}):\s*(\S.{0,200})$/.exec(l);
    if (m) out.push({ kind: 'pair', label: m[1], value: m[2] });
    if (l.length <= 220 && lines[i + 1] && lines[i + 1].length <= 200) out.push({ kind: 'pair', label: l.replace(/\s*\*$/, ''), value: lines[i + 1] });
  });
  return out;
}

const key = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Form fields first (they can be fixed); text pairs only for labels no field already covers.
function itemsOf(lines, text) {
  const fields = parseFields(lines), seen = new Set(fields.map(f => key(f.label)));
  return [...fields, ...textPairs(text).filter(p => !seen.has(key(p.label)))];
}

// Types each fix into its field. → { applied, failed } (a fix with no `ref`, or a call that throws, is failed).
async function applyFixes(call, tab, fixes) {
  const applied = [], failed = [];
  for (const f of fixes) {
    let ok = false;
    if (f.ref) { try { await call('type', { tab, ref: f.ref, text: f.to }); ok = true; } catch (_) { ok = false; } }
    (ok ? applied : failed).push(f);
  }
  return { applied, failed };
}

module.exports = { parseFields, textPairs, itemsOf, applyFixes, bare, key };
