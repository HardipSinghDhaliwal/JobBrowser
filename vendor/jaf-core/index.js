// index.js — node entry (JobBrowser's main process, tests). The browser
// entries are the files themselves, loaded in this order: match, facts,
// rules, plan, ai, fill. page-collect.js and page-apply.js are injected
// into job pages, not loaded here.
module.exports = {
  ...require('./match'),
  ...require('./facts'),
  ...require('./rules'),
  ...require('./plan'),
  ...require('./ai'),
  ...require('./fill')
};
