// Tests for shadow-walk.js on fake node trees (no DOM): the walk, the custom-button rules, and the sent source.

const test = require('node:test');
const assert = require('assert');
const { walkDeep, customButton, innerNative } = require('../src/main/shadow-walk');
const { call } = require('../src/main/agent-page');

const node = (tagName, children = [], shadowRoot = null) => ({ tagName, children, shadowRoot });
const names = (els) => els.map(e => e.tagName);

test('walkDeep: light children and open shadow roots, recursively', () => {
  const inner = node('BUTTON');
  const splButton = node('SPL-BUTTON', [node('SPAN')], { children: [node('DIV', [inner])] });
  const dialog = node('SPL-DIALOG', [splButton], { children: [node('H2')] });
  const doc = { children: [node('HTML', [node('BODY', [dialog, node('FOOTER')])])] };
  assert.deepStrictEqual(names(walkDeep(doc)), ['HTML', 'BODY', 'SPL-DIALOG', 'H2', 'SPL-BUTTON', 'DIV', 'BUTTON', 'SPAN', 'FOOTER']);
});

test('walkDeep: no shadow roots and empty trees', () => {
  assert.deepStrictEqual(walkDeep({ children: [] }), []);
  assert.deepStrictEqual(names(walkDeep({ children: [node('A'), node('P')] })), ['A', 'P']);
});

test('customButton: custom elements with "button" in the tag only', () => {
  assert.ok(customButton({ tagName: 'SPL-BUTTON' }));
  assert.ok(customButton({ tagName: 'my-icon-button' }));
  assert.ok(!customButton({ tagName: 'BUTTON' }));      // native
  assert.ok(!customButton({ tagName: 'SPL-DIALOG' }));
  assert.ok(!customButton({ tagName: 'DIV' }));
});

test('innerNative: the native button inside a custom button, if any', () => {
  const b = { tagName: 'BUTTON' };
  assert.strictEqual(innerNative({ shadowRoot: { querySelector: () => b } }), b);
  assert.ok(!innerNative({ shadowRoot: null }));
  assert.ok(!innerNative({}));
});

test('agent-page: the page library source embeds the shadow helpers', () => {
  const src = call('snapshot', { limit: 5 });
  assert.ok(src.includes('function walkDeep') && src.includes('function customButton') && src.includes('.snapshot('));
  assert.doesNotThrow(() => new Function('return ' + src.slice(0, src.lastIndexOf('.snapshot('))));
});
