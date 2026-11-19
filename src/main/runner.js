// runner.js — multi-page Apply (Phase 3). Until then the toolbar's Apply
// button says so instead of doing anything.
function makeRunner({ report }) {
  let st = { status: 'idle', steps: [], message: '' };
  const say = () => report(st);
  const notYet = () => { st = { status: 'stopped', steps: [{ text: 'Multi-page Apply is not built yet. Use Fill in the side panel.', level: 'warn' }], message: '' }; say(); };
  return { watch() {}, start: notYet, pause: notYet, resume: notYet, stop: notYet, undoPage: notYet, continueAfterReview: notYet, state: () => st };
}
module.exports = { makeRunner };
