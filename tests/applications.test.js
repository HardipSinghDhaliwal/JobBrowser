// Tests for the Applications search: log parsing, queue matching, resume lookup, search. fs is mocked.

const test = require('node:test');
const assert = require('assert');
const A = require('../src/main/applications');

const LOG = [
  '| Date | Company | Title | Source | Notes |',
  '| 2026-12-14 | Acme (LinkedIn) | Technical Support Specialist, Springfield CA hybrid ($63-80K) | LinkedIn Easy Apply | confirmed |',
  '| 2026-12-10 | Globex Corp | IT Systems Engineer | Ashby | note with | pipe |',
  '| 2026-12-09 | MISTAKE Initech | Help Desk | Indeed | not mine |',
  '| 2026-12-01 | Hooli | Desktop Support | Indeed | x |',
  'not a row'
].join('\n');
const QUEUE = [
  JSON.stringify({ id: '111222333', company: 'Acme, Inc.', title: 'Technical Support Specialist', location: 'Springfield, CA', pay: '$63-80K', route: 'easy', status: 'applied', jd: '/w/jd/111222333.txt', upload: '/r/upload/Acme_X/res.pdf', pdf: '' }),
  JSON.stringify({ id: '999000111', company: 'Umbrella', title: 'Network Technician', status: 'applied', markedAt: '2026-12-15T10:00:00Z', route: 'ats', ats: 'greenhouse', applyUrl: 'https://boards.example.com/j/1', jd: '', pdf: '' }),
  JSON.stringify({ id: '5', company: 'Stark', title: 'Skipped job', status: 'skip' }),
  'garbage'
].join('\n');

function fakeFs(files) {   // files: path → content (a string) or true (an empty file); directories are implied
  const names = Object.keys(files);
  return {
    existsSync: (p) => names.some(n => n === p || n.startsWith(p + '/')),
    readFileSync: (p) => { if (typeof files[p] !== 'string') throw new Error('ENOENT'); return files[p]; },
    readdirSync: (d) => { const set = new Set(); for (const n of names) if (n.startsWith(d + '/')) set.add(n.slice(d.length + 1).split('/')[0]); if (!set.size) throw new Error('ENOENT'); return [...set]; }
  };
}

test('safeSlug / jobSlug follow the job-apply rule', () => {
  assert.strictEqual(A.safeSlug("Kinsey's & Co."), 'Kinsey_s_Co');
  assert.strictEqual(A.jobSlug('Acme', 'IT Support (Tier 1)'), 'Acme_IT_Support_Tier_1');
  assert.ok(A.jobSlug('A'.repeat(50), 'B'.repeat(50)).length <= 80);
});

test('locations: env overrides, Claude memory log if present, then userData', () => {
  const home = '/h/u';
  const claude = '/h/u/.claude/projects/-h-u/memory/job-applications-log.md';
  const none = fakeFs({});
  assert.strictEqual(A.locations({}, home, fakeFs({ [claude]: 'x' })).log, claude);
  assert.strictEqual(A.locations({}, home, none, '/ud').log, '/ud/job-applications-log.md');
  const d = A.locations({ JOB_APPLICATIONS_LOG: '/a.md', JOBAPPLY_WORK: '/w', JOB_RESUMES_DIR: '/r' }, home, none);
  assert.deepStrictEqual(d, { log: '/a.md', queue: '/w/queue.jsonl', jd: '/w/jd', resumes: '/r' });
  assert.strictEqual(A.locations({}, home, none).queue, '/h/u/Documents/JobApply/work/queue.jsonl');
});

test('parseRows: reads table rows, skips MISTAKE rows, headers and prose', () => {
  const rows = A.parseRows(LOG);
  assert.deepStrictEqual(rows.map(r => r.company), ['Acme (LinkedIn)', 'Globex Corp', 'Hooli']);
  assert.strictEqual(rows[0].date, '2026-12-14');
  assert.strictEqual(rows[0].source, 'LinkedIn Easy Apply');
  assert.strictEqual(rows[1].notes, 'note with | pipe');
});

test('parseQueue: skips blank and broken lines', () => {
  assert.deepStrictEqual(A.parseQueue(QUEUE).map(j => j.company), ['Acme, Inc.', 'Umbrella', 'Stark']);
});

test('linkedinUrl: the stored url, else built from a numeric id', () => {
  assert.strictEqual(A.linkedinUrl({ id: '4501', linkedinUrl: 'https://x/y' }), 'https://x/y');
  assert.strictEqual(A.linkedinUrl({ id: '4501234567' }), 'https://www.linkedin.com/jobs/view/4501234567/');
  assert.strictEqual(A.linkedinUrl({ id: 'abc' }), '');
});

const dirs = { resumes: '/r' };
const FILES = {
  '/r/upload/Acme_X/res.pdf': true,
  '/r/upload/Globex_Corp_IT_Systems_Engineer/Generic_Name.pdf': true,
  '/r/Person_Name_Resume_Hooli_Desktop_Support_Technician.pdf': true,
  '/r/Person_Name_Resume_Kinseys_Endpoint_and_IT_Support_Specialist.pdf': true,
  '/w/jd/111222333.txt': 'jd'
};

test('build: merges log, queue and resumes, newest first; queue-only applied jobs are added', () => {
  const e = A.build({ rows: A.parseRows(LOG), queue: A.parseQueue(QUEUE), dirs, fsImpl: fakeFs(FILES) });
  assert.deepStrictEqual(e.map(x => x.company), ['Umbrella', 'Acme (LinkedIn)', 'Globex Corp', 'Hooli']);
  assert.deepStrictEqual(e.map(x => x.id), [0, 1, 2, 3]);
  const [umbrella, acme, globex, hooli] = e;
  assert.strictEqual(acme.resume, '/r/upload/Acme_X/res.pdf');       // the queue's upload path wins
  assert.strictEqual(acme.jobUrl, 'https://www.linkedin.com/jobs/view/111222333/');
  assert.strictEqual(acme.jd, '/w/jd/111222333.txt');
  assert.strictEqual(acme.status, 'applied');
  assert.strictEqual(umbrella.date, '2026-12-15');
  assert.strictEqual(umbrella.jobUrl, 'https://www.linkedin.com/jobs/view/999000111/');
  assert.strictEqual(umbrella.resume, '');                          // never guessed
  assert.strictEqual(globex.resume, '/r/upload/Globex_Corp_IT_Systems_Engineer/Generic_Name.pdf');   // by slug, no queue match
  assert.strictEqual(globex.status, 'logged');
  assert.strictEqual(globex.jobUrl, '');
  assert.strictEqual(hooli.resume, '/r/Person_Name_Resume_Hooli_Desktop_Support_Technician.pdf');   // older flat file, title is a prefix
});

test('findResume: hand-named older files match on company words and a title prefix, not on company alone', () => {
  const fsImpl = fakeFs(FILES);
  const ls = (d) => { try { return fsImpl.readdirSync(d); } catch (_) { return []; } };
  const exists = (p) => fsImpl.existsSync(p);
  const find = (company, title) => A.findResume({ row: { company, title }, dirs, ls, exists });
  assert.strictEqual(find("Kinsey's (LinkedIn)", 'Endpoint & IT Support Specialist, Mount Joy PA onsite'), '/r/Person_Name_Resume_Kinseys_Endpoint_and_IT_Support_Specialist.pdf');
  assert.strictEqual(find("Kinsey's", 'Warehouse Driver'), '');
  assert.strictEqual(find('Nobody', 'Nothing'), '');
  assert.strictEqual(find('Hooli', 'Janitor'), '');
});

test('search: every word must match company, title, location, date, ATS/source or notes', () => {
  const e = A.build({ rows: A.parseRows(LOG), queue: A.parseQueue(QUEUE), dirs, fsImpl: fakeFs(FILES) });
  const names = (q) => A.search(e, q).map(x => x.company);
  assert.strictEqual(names('').length, 4);
  assert.deepStrictEqual(names('acme'), ['Acme (LinkedIn)']);
  assert.deepStrictEqual(names('2026-12-10'), ['Globex Corp']);
  assert.deepStrictEqual(names('ashby systems'), ['Globex Corp']);
  assert.deepStrictEqual(names('springfield'), ['Acme (LinkedIn)']);   // location from the queue
  assert.deepStrictEqual(names('greenhouse'), ['Umbrella']);
  assert.deepStrictEqual(names('pipe'), ['Globex Corp']);               // notes
  assert.deepStrictEqual(names('acme ashby'), []);
});

test('makeApplications: reads the files named by env at call time; missing files give an empty list', () => {
  const files = { '/l.md': LOG, '/w/queue.jsonl': QUEUE, ...FILES };
  const app = A.makeApplications({ env: { JOB_APPLICATIONS_LOG: '/l.md', JOBAPPLY_WORK: '/w', JOB_RESUMES_DIR: '/r' }, home: '/h', fsImpl: fakeFs(files) });
  assert.strictEqual(app.search('globex').length, 1);
  assert.strictEqual(app.get(1).company, 'Acme (LinkedIn)');
  const empty = A.makeApplications({ env: {}, home: '/h', fsImpl: fakeFs({}) });
  assert.deepStrictEqual(empty.search('x'), []);
});
