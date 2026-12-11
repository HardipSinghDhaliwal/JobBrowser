// Unit tests for the pop-up vs tab decision and pop-up sizing.

const test = require('node:test');
const assert = require('assert');
const { parseFeatures, isPopup, popupBounds } = require('../src/main/popup');

test('parseFeatures reads sizes and popup', () => {
  assert.deepStrictEqual(parseFeatures('popup,width=500,height=600,left=10'), { popup: true, width: 500, height: 600, left: 10 });
  assert.deepStrictEqual(parseFeatures('innerWidth=480 innerHeight=520'), { innerwidth: 480, innerheight: 520, width: 480, height: 520 });
  assert.deepStrictEqual(parseFeatures('popup=no'), { popup: false });
  assert.deepStrictEqual(parseFeatures(''), {});
  assert.deepStrictEqual(parseFeatures('width=abc'), {});
});

test('isPopup: sized or new-window opens are pop-ups, links are tabs', () => {
  assert.ok(isPopup({ disposition: 'new-window', features: '' }));
  assert.ok(isPopup({ disposition: 'foreground-tab', features: 'width=500,height=600' }));
  assert.ok(isPopup({ disposition: 'foreground-tab', features: 'popup' }));
  assert.ok(!isPopup({ disposition: 'foreground-tab', features: '' }));
  assert.ok(!isPopup({ disposition: 'background-tab' }));
  assert.ok(!isPopup({ disposition: 'foreground-tab', features: 'noopener' }));
});

test('popupBounds: requested or default size, centered, clamped', () => {
  const parent = { x: 100, y: 50, width: 1200, height: 800 };
  assert.deepStrictEqual(popupBounds('width=500,height=600', parent), { width: 500, height: 600, x: 450, y: 150 });
  assert.deepStrictEqual(popupBounds('', parent), { width: 500, height: 650, x: 450, y: 125 });
  const big = popupBounds('width=5000,height=10', parent);
  assert.strictEqual(big.width, 1200); assert.strictEqual(big.height, 300);
});
