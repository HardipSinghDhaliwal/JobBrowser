// Unit tests for captcha.js (detector classification, poll loop) and autopilot-captcha.js (hold / resume), with fakes.

const test = require('node:test');
const assert = require('assert');
const { classify, watch } = require('../src/main/captcha');
const { makeHold } = require('../src/main/autopilot-captcha');

const frame = (url, w = 304, h = 78, visible = true) => ({ url, w, h, visible });
const snap = (o) => ({ url: 'https://x.test/apply', text: 'Apply', frames: [], frameTexts: [], tokens: [], ...o });
const RC = 'https://www.google.com/recaptcha/api2/anchor?k=1&size=normal';

test('classify: nothing on a plain page', () => assert.deepStrictEqual(classify(snap()), { kind: null, blocking: false, solved: false }));

test('classify: visible reCAPTCHA / hCaptcha / Arkose block; invisible or tiny ones do not', () => {
  assert.deepStrictEqual(classify(snap({ frames: [frame(RC)] })), { kind: 'recaptcha', blocking: true, solved: false });
  assert.strictEqual(classify(snap({ frames: [frame('https://newassets.hcaptcha.com/captcha/v1/x/static/hcaptcha.html#frame=checkbox')] })).kind, 'hcaptcha');
  assert.strictEqual(classify(snap({ frames: [frame('https://client-api.arkoselabs.com/fc/gc/')] })).kind, 'arkose');
  assert.strictEqual(classify(snap({ frames: [frame(RC.replace('normal', 'invisible'))] })).blocking, false);
  assert.strictEqual(classify(snap({ frames: [frame(RC, 256, 60, false)] })).blocking, false);
  assert.strictEqual(classify(snap({ frames: [frame(RC, 10, 10)] })).blocking, false);
});

test('classify: a filled token means solved', () => {
  const r = classify(snap({ frames: [frame(RC)], tokens: [{ name: 'g-recaptcha-response', value: 'x'.repeat(40) }] }));
  assert.deepStrictEqual(r, { kind: 'recaptcha', blocking: false, solved: true });
  assert.strictEqual(classify(snap({ frames: [frame(RC)], tokens: [{ name: 'g-recaptcha-response', value: '' }] })).blocking, true);
});

test('classify: Turnstile blocks until it says Success!', () => {
  const CF = 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/0/x/0x4AAA/light/fbE/new/normal/auto/';
  assert.strictEqual(classify(snap({ frames: [frame(CF, 300, 65)], frameTexts: [{ url: CF, text: 'Verify you are human' }] })).blocking, true);
  const done = classify(snap({ frames: [frame(CF, 300, 65)], frameTexts: [{ url: CF, text: 'Success!' }] }));
  assert.deepStrictEqual(done, { kind: 'turnstile', blocking: false, solved: true });
});

test('classify: wording alone ("I\'m not a robot", "verify you are human")', () => {
  assert.strictEqual(classify(snap({ text: "Please tick I'm not a robot" })).kind, 'human-check');
  assert.strictEqual(classify(snap({ text: 'Verify you are human to continue' })).blocking, true);
  assert.strictEqual(classify(snap({ text: 'We are a human-centred team' })).kind, null);
});

const clock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };

test('watch: solved straight away, after two clear polls, or when the page says solved', async () => {
  const c = clock();
  assert.strictEqual(await watch({ ...c, check: async () => ({ solved: true }) }), 'solved');
  const seq = [{ blocking: true }, { blocking: false }, { blocking: true }, { blocking: false }, { blocking: false }];
  assert.strictEqual(await watch({ ...clock(), check: async () => seq.shift() }), 'solved');
  assert.strictEqual(seq.length, 0);
});

test('watch: closed tab, cancel and the ~10 minute timeout; polls every 2 s', async () => {
  assert.strictEqual(await watch({ ...clock(), check: async () => ({ closed: true }) }), 'closed');
  assert.strictEqual(await watch({ ...clock(), check: async () => ({ blocking: true }), cancelled: () => true }), 'cancelled');
  const c = clock(); let n = 0;
  assert.strictEqual(await watch({ ...c, check: async () => { n++; return { blocking: true }; } }), 'timeout');
  assert.ok(n >= 299 && n <= 301, 'polled every 2 s: ' + n);
  assert.strictEqual(await watch({ ...clock(), check: async () => { throw new Error('x'); }, maxMs: 10000 }), 'timeout');
});

function holdRig(checks) {
  const updates = [], notes = [], logs = [];
  const h = makeHold({ tabs: {}, detector: { checker: () => checks }, update: (id, p) => updates.push([id, p]), log: (id, t) => logs.push(t), push() {},
    notify: (n) => notes.push(n), pause: async () => {}, intervalMs: 1, maxMs: 1e9 });
  return { h, updates, notes, logs };
}
const tick = () => new Promise(r => setImmediate(r));

test('hold: marks Needs you, notifies, lists the tab; resumes only after the CAPTCHA clears, via drain', async () => {
  const seq = [{ blocking: true }, { blocking: true }, { solved: true }];
  const { h, updates, notes } = holdRig(async () => seq.shift() || { solved: true });
  let resumed = 0;
  await h.hold({ id: 'j1', tab: 7, company: 'Acme', title: 'IT Support' }, 'recaptcha', async () => { resumed++; });
  assert.match(updates[0][1].note, /Needs you: CAPTCHA/);
  assert.strictEqual(updates[0][1].status, 'needs-you');
  assert.strictEqual(notes[0].title, 'Autopilot needs you: CAPTCHA on Acme — IT Support');
  assert.strictEqual(notes[0].tab, 7);
  assert.deepStrictEqual(h.list(), [{ id: 'j1', tab: 7, company: 'Acme', title: 'IT Support', kind: 'recaptcha' }]);
  assert.strictEqual(resumed, 0);
  for (let i = 0; i < 10; i++) await tick();
  assert.strictEqual(h.list().length, 0);
  assert.strictEqual(h.pending(), 1);   // solved, waiting for its turn
  await h.drain();
  assert.strictEqual(resumed, 1);
  assert.strictEqual(h.pending(), 0);
});

test('hold: a resume that throws becomes Needs you; cancelAll drops waiting jobs; a CAPTCHA that keeps coming back goes to the person', async () => {
  const r = holdRig(async () => ({ solved: true }));
  await r.h.hold({ id: 'a', tab: 1 }, 'x', async () => { throw new Error('boom'); });
  for (let i = 0; i < 10; i++) await tick();
  await r.h.drain();
  assert.strictEqual(r.updates.at(-1)[1].note, 'boom');
  const w = holdRig(async () => ({ blocking: true }));
  await w.h.hold({ id: 'b', tab: 2 }, 'x', async () => {});
  w.h.cancelAll();
  assert.strictEqual(w.h.pending(), 0);
  const k = holdRig(async () => ({ solved: true }));
  for (let i = 0; i < 3; i++) { await k.h.hold({ id: 'c', tab: 3 }, 'x', async () => {}); for (let j = 0; j < 10; j++) await tick(); await k.h.drain(); }
  await k.h.hold({ id: 'c', tab: 3 }, 'x', async () => {});
  assert.match(k.updates.at(-1)[1].note, /keeps coming back/);
});
