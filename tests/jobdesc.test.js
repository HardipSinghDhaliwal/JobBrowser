const test = require('node:test');
const assert = require('node:assert');
const { pickJobDescription: pick, pageKey } = require('../src/main/jobdesc');

test('current posting text beats a stale saved description', () => {
  assert.equal(pick({ saved: 'Field Technician', savedKey: 'https://a.com/1', startKey: 'https://b.com/2', postingText: 'Helpdesk Analyst' }), 'Helpdesk Analyst');
});
test('saved description without a key is ignored', () => {
  assert.equal(pick({ saved: 'old', startKey: 'https://b.com/2', postingText: '' }), '');
});
test('saved description for the same page is used', () => {
  assert.equal(pick({ saved: 'Helpdesk', savedKey: 'https://b.com/2', startKey: 'https://b.com/2', postingText: 'noise' }), 'Helpdesk');
});
test('nothing available gives empty', () => { assert.equal(pick({}), ''); assert.equal(pick(), ''); });
test('pageKey drops query and trailing slash', () => { assert.equal(pageKey('https://x.com/j/1/?a=b'), 'https://x.com/j/1'); });
