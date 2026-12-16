// Tests for the saved-JD index: filename → URL, LinkedIn company/title, strict matching, boilerplate trimming. fs is mocked.

const test = require('node:test');
const assert = require('assert');
const J = require('../src/main/applications-jd');
const A = require('../src/main/applications');

const NAV = ['0 notifications', 'Skip to search', 'Home', 'Network', 'Jobs', 'Messaging', 'Notifications', 'More', '', 'Me', '', 'For Business', '', 'Reactivate Premium: 50% Off', ''];
const li = (company, title, extra = []) => [...NAV, company, '', title, '', 'Springfield, CA · 3 days ago', 'Easy Apply', 'Save', 'Use AI to assess how you fit', '', 'About the job', '',
  'Line one of the description.', 'Line two.', 'Line three.', 'Line four.', 'Line five.', 'Line six.', ...extra, '', 'About the company', 'Acme builds things', 'Company photos', 'English (English)'].join('\n');

const FILES = {
  '/w/jd/4500000001.txt': li('Acme', 'Technical Support Specialist'),
  '/w/jd/4500000002.txt': li('Acme', 'Technical Support Specialist'),
  '/w/jd/4500000003.txt': li('Globex', 'Network Engineer'),
  '/w/jd/4500000004.txt': 'just a description with no header at all',
  '/w/jd/greenhouse_initech_777.txt': 'Support Engineer | Remote | \nhttps://job-boards.greenhouse.io/initech/jobs/777\n\nbody',
  '/w/jd/wd_hooli_R1.txt': 'Tier 2 IT Technician\nSpringfield, CO, US\nPosted\nhttps://hooli.wd1.myworkdayjobs.com/External/job/Tier-2_R1\nOnsite\n\nbody',
  '/w/jd/amazon_55.txt': 'Some Role\nNo link here\nhttps://lnkd.in/xyz is far below\n'
};
const MTIME = { '/w/jd/4500000001.txt': Date.parse('2026-12-01T00:00:00Z'), '/w/jd/4500000002.txt': Date.parse('2026-12-13T12:00:00Z') };
function fakeFs(files) {
  const names = Object.keys(files);
  return {
    readdirSync: (d) => { const r = names.filter(n => n.startsWith(d + '/')).map(n => n.slice(d.length + 1)); if (!r.length) throw new Error('ENOENT'); return r; },
    readFileSync: (p) => { if (typeof files[p] !== 'string') throw new Error('ENOENT'); return files[p]; },
    statSync: (p) => ({ mtimeMs: MTIME[p] || 0 }),
    existsSync: (p) => names.some(n => n === p || n.startsWith(p + '/'))
  };
}

test('urlFromName: LinkedIn id and greenhouse board/id map to postings; other names have none', () => {
  assert.strictEqual(J.urlFromName('4500000001.txt'), 'https://www.linkedin.com/jobs/view/4500000001/');
  assert.strictEqual(J.urlFromName('/w/jd/greenhouse_initech_777.txt'), 'https://job-boards.greenhouse.io/initech/jobs/777');
  assert.strictEqual(J.urlFromName('wd_hooli_R1.txt'), '');
  assert.strictEqual(J.urlFromName('amazon_55.txt'), '');
  assert.strictEqual(J.urlFromName('12.txt'), '');
});

test('urlFromText: only a bare link near the top counts', () => {
  assert.strictEqual(J.urlFromText(FILES['/w/jd/wd_hooli_R1.txt']), 'https://hooli.wd1.myworkdayjobs.com/External/job/Tier-2_R1');
  assert.strictEqual(J.urlFromText(FILES['/w/jd/amazon_55.txt']), '');
  assert.strictEqual(J.urlFromText('see https://x.example/y for more'), '');
});

test('extractMeta: LinkedIn company/title follow the nav block; headers and board names are used otherwise', () => {
  assert.deepStrictEqual(J.extractMeta('4500000001.txt', FILES['/w/jd/4500000001.txt']), { company: 'Acme', title: 'Technical Support Specialist' });
  assert.deepStrictEqual(J.extractMeta('4500000004.txt', FILES['/w/jd/4500000004.txt']), { company: '', title: '' });
  assert.deepStrictEqual(J.extractMeta('greenhouse_initech_777.txt', FILES['/w/jd/greenhouse_initech_777.txt']), { company: 'initech', title: 'Support Engineer' });
  assert.deepStrictEqual(J.extractMeta('x_1.txt', 'Company: Hooli\nTitle: Help Desk\nbody'), { company: 'Hooli', title: 'Help Desk' });
});

test('trimJd: drops nav boilerplate before and company/footer junk after the description', () => {
  const t = J.trimJd('4500000001.txt', FILES['/w/jd/4500000001.txt']);
  assert.ok(t.startsWith('Acme\n\nTechnical Support Specialist'));
  assert.ok(!/Reactivate Premium|Skip to search|Use AI to assess|^Save$/m.test(t));
  assert.ok(t.includes('Line six.'));
  assert.ok(!/About the company|Company photos|English \(English\)/.test(t));
  assert.strictEqual(J.trimJd('wd_x.txt', 'Title\n\n\n\nbody\nEnglish (English)\nEspañol'), 'Title\n\nbody');
});

test('matchJd: strict company + title; no match for other companies, weak titles or unreadable files', () => {
  const items = J.makeJdIndex({ fsImpl: fakeFs(FILES) })('/w/jd');
  assert.strictEqual(items.length, 7);
  const find = (company, title, date) => (J.matchJd(items, { company, title, date }) || {}).name;
  assert.strictEqual(find('Globex Inc.', 'Network Engineer, Springfield CA ($90K)', '2026-12-10'), '4500000003.txt');
  assert.strictEqual(find('Globex', 'Network Security Analyst', '2026-12-10'), undefined);   // shares only some words
  assert.strictEqual(find('Globex', 'Janitor', '2026-12-10'), undefined);
  assert.strictEqual(find('Initech', 'Support Engineer', '2026-12-10'), 'greenhouse_initech_777.txt');
  assert.strictEqual(find('Nobody', 'Network Engineer', '2026-12-10'), undefined);
  assert.strictEqual(find('', '', ''), undefined);
});

test('matchJd: of several files for one job, the one saved closest to (not after) the log date wins', () => {
  const items = J.makeJdIndex({ fsImpl: fakeFs(FILES) })('/w/jd');
  const find = (date) => J.matchJd(items, { company: 'Acme', title: 'Technical Support Specialist', date }).name;
  assert.strictEqual(find('2026-12-14'), '4500000002.txt');
  assert.strictEqual(find('2026-12-05'), '4500000001.txt');
  assert.strictEqual(find('2026-11-01'), '4500000001.txt');   // all saved later: the earliest
});

test('makeJdIndex: cached while the folder is unchanged; a missing folder is empty', () => {
  let reads = 0;
  const fsImpl = fakeFs(FILES);
  const rf = fsImpl.readFileSync;
  fsImpl.readFileSync = (p) => { reads++; return rf(p); };
  const index = J.makeJdIndex({ fsImpl });
  index('/w/jd'); const n = reads; index('/w/jd');
  assert.strictEqual(reads, n);
  assert.deepStrictEqual(J.makeJdIndex({ fsImpl: fakeFs({}) })('/nope'), []);
});

test('build: an Odoo-shaped log row with no queue entry gets its JD file and LinkedIn URL', () => {
  const rows = A.parseRows('| 2026-12-14 | Acme (LinkedIn) | Technical Support Specialist, Springfield CA hybrid ($63-80K) | LinkedIn Easy Apply | ok |\n| 2026-12-10 | Wayne Co | Field Tech | Indeed | |');
  const fsImpl = fakeFs(FILES);
  const jdItems = J.makeJdIndex({ fsImpl })('/w/jd');
  const [acme, wayne] = A.build({ rows, queue: [], dirs: { resumes: '/r' }, fsImpl, jdItems });
  assert.strictEqual(acme.jd, '/w/jd/4500000002.txt');
  assert.strictEqual(acme.jobUrl, 'https://www.linkedin.com/jobs/view/4500000002/');
  assert.strictEqual(wayne.jd, '');
  assert.strictEqual(wayne.jobUrl, '');
});

test('build: a queue match keeps its own JD; a queue job id finds its JD file when the queue has none', () => {
  const rows = A.parseRows('| 2026-12-14 | Globex | Network Engineer | LinkedIn | |');
  const jdItems = J.makeJdIndex({ fsImpl: fakeFs(FILES) })('/w/jd');
  const queue = [{ id: '4500000003', company: 'Globex', title: 'Network Engineer', status: 'applied', jd: '' }];
  const [e] = A.build({ rows, queue, dirs: { resumes: '/r' }, fsImpl: fakeFs(FILES), jdItems });
  assert.strictEqual(e.jd, '/w/jd/4500000003.txt');
  assert.strictEqual(e.jobUrl, 'https://www.linkedin.com/jobs/view/4500000003/');
});

test('interviewPrompt: generic template filled from the entry', () => {
  const p = J.interviewPrompt({ title: 'Support Engineer', company: 'Initech', date: '2026-12-01', source: 'Ashby' }, 'JD BODY', '/r/a.pdf');
  assert.ok(p.startsWith('Help me prepare for an interview for Support Engineer at Initech. I applied on 2026-12-01 via Ashby.'));
  assert.ok(p.includes('JD BODY') && p.includes('/r/a.pdf') && p.includes('questions for me to ask'));
  assert.ok(J.interviewPrompt({ title: 'T', company: 'C', date: 'd' }, '', '').includes('paste my resume'));
});
