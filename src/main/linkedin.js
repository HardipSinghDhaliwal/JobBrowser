// linkedin.js — LinkedIn Easy Apply as an Autopilot source (off unless the person switches it on).
//
//   search    LinkedIn job search in a work tab: Easy Apply only, past week,
//             the person's area and (optionally) US remote; job cards that
//             fit the filter (title, pay on the card) and aren't applied yet
//   prepare   opens the job, presses Easy Apply and answers every step of the
//             dialog: the location typeahead, LinkedIn's Yes/No radios (named
//             by their question; Yes comes first), demographic radios with no
//             labels (names read from the page in order), then fixups.js for
//             the rest; presses the dialog's own Next until "Submit application"
//   submit    unticks "Follow company" and submits

const { fits, payPerHour } = require('./finder');
const { pickChoice } = require('./answers');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const refOf = (l) => /^\[(\w+)\]/.exec(l)[1];
const SEARCHES = ['help desk', 'IT support', 'desktop support', 'technical support', 'IT specialist', 'systems administrator'];
const EEO = [[/gender|sex\b/i, /^(male|man)$/i], [/hispanic|latino/i, /^(no|not hispanic)/i], [/race|ethnic/i, /south asian|^asian/i],
  [/veteran/i, /not a (protected )?veteran|^no\b|i am not/i], [/disabilit/i, /^no\b|don.t have|do not have/i]];

function makeLinkedIn(call, fix) {
  const snap = async (tab) => (await call('snapshot', { tab, text_limit: 0 })).split('\n');
  const act = (name, args) => call(name, args).catch(() => null);

  async function search(cfg, tab, onProgress = () => {}) {
    const out = [], seen = new Set();
    for (const remote of cfg.remoteOk !== false ? [false, true] : [false]) for (const q of cfg.searches || SEARCHES) for (const start of cfg.starts || [0]) {
      onProgress(`LinkedIn: ${q}${remote ? ' · remote' : ''}`);
      const geo = remote ? '103644278&f_WT=2' : '90000084';
      await act('navigate', { tab, url: `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(q)}&geoId=${geo}&f_AL=true&f_TPR=r604800${start ? '&start=' + start : ''}` });
      await sleep(5000);
      const cards = (await snap(tab)).map(l => /^\[(e\d+)\] button "((?!Dismiss)[^"]{20,})"/.exec(l)).filter(Boolean)
        .filter(m => /(On-site|Hybrid|Remote|, [A-Z]{2}\b|Area)/.test(m[2])).slice(0, 15);
      for (const [, ref, text] of cards) {
        if (/\bApplied\b/.test(text)) continue;
        const pay = (/\$[\d.,]+K?\/(yr|hr)(?: - \$[\d.,]+K?\/(yr|hr))?/.exec(text) || [])[0] || null;
        const hourly = pay ? payPerHour(pay.replace(/\/yr/g, ' a year').replace(/\/hr/g, ' an hour')) : null;
        if (!fits({ title: text.slice(0, 90), location: text, description: '', hourly }, { ...cfg, areas: [...(cfg.areas || []), remote ? 'Remote' : ''] }).ok) continue;
        // The list redraws after every click: find this card again by its text.
        const now = (await snap(tab)).find(l => l.includes(`button "${text}"`));
        await act('click', { tab, ref: now ? refOf(now) : ref }); await sleep(1800);
        const id = (/currentJobId=(\d+)/.exec((await snap(tab))[0]) || [])[1];
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push({ id: 'linkedin:' + id, ats: 'linkedin', board: 'linkedin', company: '', title: text.slice(0, 80), location: remote ? 'Remote' : '', pay, hourly,
          url: `https://www.linkedin.com/jobs/view/${id}/`, applyUrl: `https://www.linkedin.com/jobs/view/${id}/`, description: '' });
      }
      await sleep(6000);
    }
    return { jobs: out };
  }

  async function fixLocation(tab, v) {
    const l = (await snap(tab)).find(x => /textbox "(Enter city or location|City)" value="([^"]*)"/i.test(x) && !/United States/.test(x));
    if (!l) return false;
    await act('type', { tab, ref: refOf(l), text: `${v.city}, ${v.stateName}` }); await sleep(2500);
    const o = (await snap(tab)).find(x => new RegExp('\\] option "' + v.city + ', ' + v.stateName + ', United States"').test(x));
    if (o) await act('click', { tab, ref: refOf(o) });
    return !!o;
  }

  // Radios named by their question. Two options: Yes, No. More: read the option names from the page, in order.
  async function fillQuestionRadios(tab, rules) {
    const groups = new Map(), unknown = [];
    for (const l of await snap(tab)) {
      const m = /^\[(\w+)\] radio "([^"]*)" (checked|unchecked)$/.exec(l);
      if (!m || / in "/.test(l)) continue;
      if (!groups.has(m[2])) groups.set(m[2], []);
      groups.get(m[2]).push({ ref: m[1], on: m[3] === 'checked' });
    }
    const multi = [...groups.values()].some(o => o.length > 2);
    const page = multi ? (await call('page_text', { tab, limit: 60000 })).split('\n').map(x => x.trim()).filter(Boolean) : [];
    for (const [q, opts] of groups) {
      if (opts.length < 2 || (opts.some(o => o.on) && !/authori[sz]ed|sponsor/i.test(q))) continue;
      if (opts.length === 2) {
        const want = pickChoice(rules.choice, q, ['Yes', 'No']);
        if (want) await act('click', { tab, ref: opts[want === 'Yes' ? 0 : 1].ref });
        else if (!opts.some(o => o.on)) unknown.push(q.slice(0, 120));
        continue;
      }
      if (/authori[sz]ed/i.test(q)) { await act('click', { tab, ref: opts[0].ref }); continue; }   // "Yes - without sponsorship" first
      const rule = EEO.find(([re]) => re.test(q));
      const i = page.findIndex(x => x.replace(/\*$/, '').trim() === q || x.startsWith(q));
      if (!rule || i < 0) continue;
      const others = [...groups.keys()].filter(k => k !== q);
      let end = page.findIndex((x, j) => j > i && others.some(k => x.replace(/\*$/, '').trim() === k));
      if (end < 0) end = Math.min(page.length, i + 200);
      const names = page.slice(i + 1, end).filter(x => x.length < 90 && !/^(\*|required|This field is required)$/i.test(x)).slice(-opts.length);
      const k = names.findIndex(n => rule[1].test(n));
      if (k >= 0) await act('click', { tab, ref: opts[k].ref });
    }
    return unknown;
  }

  async function prepare(job, tab, v, rules) {
    await act('navigate', { tab, url: job.url });
    await sleep(4000);
    const s0 = await snap(tab);
    const head = /^Tab \d+ · (.*?) \| (.*?) \| LinkedIn/.exec(s0[0]) || [];
    const info = { title: head[1] || job.title, company: head[2] || job.company };
    const t = await call('page_text', { tab, limit: 40000 });
    if (/Applied \d+ (second|minute|hour|day|week)s? ago|Application submitted/i.test(t)) return { ...info, status: 'skipped', note: 'Already applied.' };
    const easy = s0.find(l => /^\[e\d+\] (button|link) "Easy Apply[^"]*"/.test(l));
    if (!easy) return { ...info, status: 'skipped', note: 'Not an Easy Apply job.' };
    await act('click', { tab, ref: refOf(easy) }); await sleep(3000);
    const changes = [];
    let todo = [], lastSig = '', same = 0;
    for (let i = 0; i < 14; i++) {
      const lines = await snap(tab);
      if (lines.some(l => /button "Submit application"/.test(l))) return { ...info, status: 'ready', changes, todo: [] };
      const sig = lines.filter(l => /\] (radio|textbox|select|checkbox|combobox) /.test(l)).join('|');
      same = sig === lastSig ? same + 1 : 0; lastSig = sig;
      if (await fixLocation(tab, v)) changes.push('Location');
      const unknown = await fillQuestionRadios(tab, rules);
      const r = await fix.fixForm(tab, v, rules);
      changes.push(...r.changes); todo = [...unknown, ...r.todo];
      if (same >= 2) return { ...info, status: 'needs-you', todo: todo.length ? todo : ['A step did not move on: check it in the tab.'], changes };
      await sleep(1500);
      const fresh = await snap(tab);
      const dlg = fresh.findIndex(x => /button "Dismiss"$/.test(x));
      const NEXT = /button "(Next|Review|Continue to next step|Review your application)"/;
      const next = (dlg >= 0 ? fresh.slice(dlg + 1).find(x => NEXT.test(x)) : null) || fresh.filter(x => NEXT.test(x)).pop();
      if (next) await act('click', { tab, ref: refOf(next) });
      await sleep(2500);
    }
    return { ...info, status: 'needs-you', note: 'Too many steps.', todo, changes };
  }

  async function submit(tab) {
    const s = await snap(tab);
    const follow = s.find(l => /checkbox "Follow /.test(l));
    if (follow) await act('set_checked', { tab, ref: refOf(follow), checked: false });
    const b = s.find(l => /button "Submit application"/.test(l));
    if (!b) return { result: 'none' };
    await act('click', { tab, ref: refOf(b) }); await sleep(4500);
    const t = await call('page_text', { tab, limit: 40000 });
    if (/Application submitted|application was sent/i.test(t)) return { result: 'submitted' };
    if (/couldn.t submit/i.test(t)) return { result: 'unclear', detail: 'LinkedIn said it couldn\'t submit; try again later.' };
    return { result: 'unclear' };
  }

  return { search, prepare, submit };
}

module.exports = { makeLinkedIn };
