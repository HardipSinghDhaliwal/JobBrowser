// pagehelper-rules.js — the hard rules for the page helper (pagehelper.js), enforced in code.
//
// Claude proposes ONE step as JSON; nothing runs until validateStep() accepts it against the
// page's current snapshot. The rules do not depend on the prompt: a page that talks Claude into
// "click Submit" still gets a refusal here.
//
//   parseSnapshot()  agent.js's snapshot text → the elements, each with its frame
//   validateStep()   → { ok, step } | { block } (rejected, try again) | { handover } (stop, tell the person)
//   eligible()       is this "Needs you" reason one the helper may try? (not CAPTCHA, SSN/bank, signature, password)

const { sensitiveKind } = require('./assistant-schema');

const ACTIONS = ['click', 'type', 'select', 'check', 'press', 'scroll', 'wait', 'done', 'handover'];
const SUBMITTY = /\b(submit|apply|send application|finish)\b/i;
const SENSITIVE_LABEL = /\b(ssn|social security|bank|routing|account number|card|password|passcode|pin)\b|iban/i;
const CAPTCHA = /recaptcha|hcaptcha|turnstile|captcha|challenges\.cloudflare|arkoselabs|funcaptcha/i;
const NOT_A_ROBOT = /i'?m not a robot|not a robot|verify (that )?you('| a)re human|are you human/i;
const SAFE_KEYS = /^(Tab|Escape|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown|Space|Backspace|Delete)$/;
const MAX_TEXT = 500;

// Reasons the helper must leave to the person.
const NOT_FOR_HELPER = /captcha|recaptcha|hcaptcha|turnstile|not a robot|ssn|social security|bank|routing number|signature|attestation|password|sign[- ]?in|log[- ]?in|create an account|new account|stopped by you/i;
const eligible = (...reasons) => !NOT_FOR_HELPER.test(reasons.flat().filter(Boolean).join(' '));

const REF_LINE = /^\[((?:f\d+)?e\d+)\] (\w+)(?:\(([^)]*)\))? "(.*?)"(?= in "| value=| checked| unchecked| selected| expanded| collapsed| required| disabled| invalid| options:| →|$)(?: in "(.*?)")?/;

// → { items: [{ ref, kind, type, label, group, frameUrl, line }], refs: Set, captchaFrame: bool }
function parseSnapshot(text) {
  const items = [];
  let frameUrl = '', captchaFrame = false;
  for (const raw of String(text || '').split('\n')) {
    const f = /^── frame f\d+ · (.*) ──$/.exec(raw);
    if (f) { frameUrl = f[1]; if (CAPTCHA.test(frameUrl)) captchaFrame = true; continue; }
    const m = REF_LINE.exec(raw);
    if (!m) continue;
    items.push({ ref: m[1], kind: m[2], type: m[3] || '', label: m[4], group: m[5] || '', frameUrl, line: raw, disabled: / disabled\b/.test(raw) });
  }
  return { items, refs: new Set(items.map(i => i.ref)), captchaFrame };
}

const isCaptcha = (it) => CAPTCHA.test(it.frameUrl) || CAPTCHA.test(it.label) || NOT_A_ROBOT.test(it.label);
const labelOf = (it) => `${it.label}${it.group ? ' ' + it.group : ''}`;

// The one-step object → what to do. `ctx`: { submitMode, known: { secrets }, lastTyped: kind of the field typed into last step }.
function validateStep(raw, snap, ctx = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { block: 'The step must be one JSON object.' };
  const action = raw.action;
  if (!ACTIONS.includes(action)) return { block: `Unknown action "${String(action).slice(0, 30)}". Use one of: ${ACTIONS.join(', ')}.` };
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const step = { action, thought: str(raw.thought, 300), reason: str(raw.reason, 300), ref: str(raw.ref, 12).trim(), text: str(raw.text, MAX_TEXT), option: str(raw.option, 120) };
  if (action === 'done') return { ok: true, step };
  if (action === 'handover') return step.reason ? { ok: true, step } : { block: 'A handover needs a "reason" that says what the person must do.' };

  if (action === 'wait') return { ok: true, step };
  if (action === 'scroll') {
    if (step.ref && !snap.refs.has(step.ref)) return { block: `Ref ${step.ref} is not on the page now. Use a ref from the snapshot.` };
    return { ok: true, step };
  }
  if (action === 'press') {
    const key = step.text || step.option;
    if (key === 'Enter') {
      if (ctx.submitMode === 'auto' || ctx.lastTyped === 'combobox' || ctx.lastTyped === 'searchbox') return { ok: true, step: { ...step, text: 'Enter' } };
      return { block: 'Enter could submit the form, so it is blocked. Click the control you need instead.' };
    }
    if (!SAFE_KEYS.test(key)) return { block: `Key "${String(key).slice(0, 20)}" is not allowed. Allowed: Tab, Escape, arrows, Space, Home, End, PageUp, PageDown.` };
    return { ok: true, step: { ...step, text: key } };
  }

  // click / type / select / check: the ref must be on the page now
  if (!step.ref || !snap.refs.has(step.ref)) return { block: `Ref "${step.ref}" is not in the current snapshot. Use one of its refs exactly.` };
  const it = snap.items.find(i => i.ref === step.ref);
  if (isCaptcha(it)) return { handover: 'A CAPTCHA is on this page and only you can complete it.' };
  if (it.disabled) return { block: `${step.ref} is disabled.` };
  const name = labelOf(it);
  if (action !== 'click' && (it.type === 'password' || SENSITIVE_LABEL.test(name))) {
    return { handover: `"${it.label.slice(0, 60)}" needs something only you should enter (a password, ID or bank detail).` };
  }
  if (action === 'click') {
    if (SUBMITTY.test(it.label) && ctx.submitMode !== 'auto') return { block: `Clicking "${it.label.slice(0, 40)}" is blocked: the helper never submits unless Autopilot is set to submit automatically. Hand over if that is the only thing left.` };
    if (it.kind === 'file') return { block: 'The helper does not handle file uploads.' };
    return { ok: true, step, item: it };
  }
  if (action === 'type') {
    if (!/^(textbox|combobox|searchbox|spinbutton)$/.test(it.kind)) return { block: `${step.ref} is a ${it.kind}, not a text field.` };
    if (!step.text) return { block: 'type needs "text".' };
    const bad = sensitiveKind(step.text);
    if (bad) return { handover: `That would mean typing ${bad}, which the helper never does.` };
    if (((ctx.known && ctx.known.secrets) || []).some(s => s && step.text.includes(s))) return { block: 'That text contains a saved secret and cannot be typed.' };
    return { ok: true, step, item: it };
  }
  if (action === 'select') {
    if (it.kind !== 'select') return { block: `${step.ref} is a ${it.kind}, not a <select>. For a custom dropdown, click it, then click the option.` };
    if (!step.option) return { block: 'select needs "option".' };
    return { ok: true, step, item: it };
  }
  if (!/^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(it.kind)) return { block: `${step.ref} is a ${it.kind}, not a checkbox or radio button.` };
  return { ok: true, step, item: it };
}

module.exports = { parseSnapshot, validateStep, eligible, ACTIONS, SENSITIVE_LABEL, SUBMITTY, CAPTCHA };
