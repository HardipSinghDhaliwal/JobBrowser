// Unit tests for answering page dialogs on tabs Claude drives (frames.js).

const test = require('node:test');
const assert = require('assert');
const { FrameManager } = require('../src/main/frames');

function fakeTab() {
  const sent = [];
  const dbg = { sendCommand: (method, params, sessionId) => { sent.push({ method, params, sessionId }); return Promise.resolve({}); } };
  return { fm: new FrameManager({ debugger: dbg }), sent };
}

test('a confirm on an agent tab is accepted, in its own frame session', () => {
  const { fm, sent } = fakeTab();
  fm.autoDialogs = true;
  fm.onEvent('Page.javascriptDialogOpening', { type: 'confirm', message: 'Delete resume?' }, 'S1');
  assert.deepStrictEqual(sent, [{ method: 'Page.handleJavaScriptDialog', params: { accept: true }, sessionId: 'S1' }]);
  assert.strictEqual(fm.lastDialog.type, 'confirm');
  assert.strictEqual(fm.lastDialog.message, 'Delete resume?');
});

test('a prompt is accepted with its default text', () => {
  const { fm, sent } = fakeTab();
  fm.autoDialogs = true;
  fm.onEvent('Page.javascriptDialogOpening', { type: 'prompt', message: 'Name?', defaultPrompt: 'x' });
  assert.deepStrictEqual(sent[0].params, { accept: true, promptText: 'x' });
});

test('tabs the person browses alone keep the normal dialog', () => {
  const { fm, sent } = fakeTab();
  fm.onEvent('Page.javascriptDialogOpening', { type: 'beforeunload', message: '' });
  assert.deepStrictEqual(sent, []);
  assert.strictEqual(fm.lastDialog, undefined);
});
