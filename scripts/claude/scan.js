const finder = require('../../src/main/finder.js');
const fs = require('fs');
const hist = fs.readFileSync(process.env.HOME + '/Library/Application Support/jobbrowser/history-import.md', 'utf8').split('\n').map(l => l.split('|').map(s => s.trim())).filter(c => c.length > 4).map(c => ({ company: c[2], title: c[3].replace(/,.*$/, '').replace(/\s*\(.*$/, ''), url: '' }));
const AREAS = (process.env.AREAS || '').split(',').map(s => s.trim()).filter(Boolean);   // empty = anywhere
finder.scan({ minHourly: 30, areas: AREAS, remoteOk: true, sources: ['greenhouse','ashby','lever','workable','smartrecruiters'] }, hist, fetch, (d, n) => { if (d % 20 === 0) process.stderr.write(`${d}/${n} `); }).then(r => {
  console.log('\nseen', r.seen, 'skipped', JSON.stringify(r.skipped), 'fitting new', r.jobs.length);
  for (const j of r.jobs) console.log('-', j.company, '|', j.title, '|', j.location, '|', j.pay || '', '|', j.applyUrl);
  fs.writeFileSync(require('path').join(require('os').tmpdir(), 'jobbrowser-found.json'), JSON.stringify(r.jobs, null, 1));
});
