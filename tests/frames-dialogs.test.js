// Unit tests for quieting page dialogs on tabs Claude drives (frames.js).

const test = require('node:test');
const assert = require('assert');
const vm = require('vm');
const { FrameManager } = require('../src/main/frames');

function fakeTab() {
  const sent = [], handlers = {};
  const dbg = {
    isAttached: () => true, attach() {}, on() {},
    sendCommand: (method, params, sessionId) => { sent.push({ method, params, sessionId }); return Promise.resolve({}); },
  };
  const wc = { debugger: dbg, on: (ev, fn) => { handlers[ev] = fn; } };
  return { fm: new FrameManager(wc), sent, handlers };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('enableAutoDialogs replaces the page dialogs in the top frame and every frame session', async () => {
  const { fm, sent } = fakeTab();
  fm.sessions.set('S1', {});
  await fm.enableAutoDialogs();
  await fm.enableAutoDialogs();   // every action re-runs it, for frames written since
  const adds = sent.filter((s) => s.method === 'Page.addScriptToEvaluateOnNewDocument');
  assert.deepStrictEqual(adds.map((s) => s.sessionId).sort(), [undefined, 'S1'].sort());   // added once per session
  assert.strictEqual(sent.filter((s) => s.method === 'Runtime.evaluate').length, 4);
});

test('a frame that attaches later gets the replacement too', async () => {
  const { fm, sent } = fakeTab();
  fm.enableAutoDialogs();
  await tick();
  sent.length = 0;
  fm.onEvent('Target.attachedToTarget', { sessionId: 'S2', targetInfo: { type: 'iframe', targetId: 'T2', url: 'x' } });
  await tick();
  assert.ok(sent.some((s) => s.method === 'Page.addScriptToEvaluateOnNewDocument' && s.sessionId === 'S2'));
});

test('the replacement script: confirm says OK, prompt gives its default, alert draws nothing', () => {
  const { fm, sent } = fakeTab();
  fm.enableAutoDialogs();
  return tick().then(() => {
    const src = sent.find((s) => s.method === 'Runtime.evaluate').params.expression;
    let drawn = 0;
    const win = { alert: () => drawn++, confirm: () => { drawn++; return false; }, prompt: () => { drawn++; return null; }, frames: { length: 0 } };
    win.window = win;
    vm.runInNewContext(src, win);
    win.alert('hi');
    assert.strictEqual(win.confirm('Delete resume?'), true);
    assert.strictEqual(win.prompt('Name?', 'x'), 'x');
    assert.strictEqual(drawn, 0);
  });
});

test('"leave site?" is skipped on an agent tab', () => {
  const { fm, handlers } = fakeTab();
  fm.enableAutoDialogs();
  let prevented = false;
  handlers['will-prevent-unload']({ preventDefault: () => { prevented = true; } });
  assert.ok(prevented);
});

test('a dialog raised anyway is answered over DevTools', () => {
  const { fm, sent } = fakeTab();
  fm.autoDialogs = true;
  fm.onEvent('Page.javascriptDialogOpening', { type: 'confirm', message: 'Delete resume?' }, 'S1');
  assert.deepStrictEqual(sent.at(-1), { method: 'Page.handleJavaScriptDialog', params: { accept: true }, sessionId: 'S1' });
});

test('tabs the person browses alone keep the normal dialogs', () => {
  const { fm, sent, handlers } = fakeTab();
  fm.onEvent('Page.javascriptDialogOpening', { type: 'beforeunload', message: '' });
  assert.deepStrictEqual(sent, []);
  assert.strictEqual(handlers['will-prevent-unload'], undefined);
});
