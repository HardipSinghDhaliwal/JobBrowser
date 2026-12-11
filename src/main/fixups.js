// fixups.js — after the filler: answer what it left, fix what it got wrong, submit.
//
// Works through the agent tools (agent.call: snapshot, click, type, …), so it
// sees the page exactly as the person would: text boxes, radio groups,
// checkbox groups, plain <select>s and the type-to-search dropdowns that
// Greenhouse and Ashby use (react-select: click, type, pick the option).
// Returns what it changed and what the person should look at (essays, and
// questions no rule covers). It never ticks a CAPTCHA or a "prove you are a
// person" box.

const { pickChoice, pickText, recheck } = require('./answers');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const refOf = (l) => /^\[(\w+)\]/.exec(l)[1];
const bare = (s) => String(s).replace(/\s*\*\s*$/, '').replace(/\s+required$/, '').replace(/\*$/, '').trim();

const RE = {
  text: /^\[(\w+)\] textbox(?:\([a-z]+\))? "(.*?)" value="(.*?)"(.*)$/,
  radio: /^\[(\w+)\] radio "(.*)" in "(.*)" (checked|unchecked)/,
  check: /^\[(\w+)\] checkbox "(.*?)"(?: in "(.*?)")? (checked|unchecked)/,
  combo: /^\[(\w+)\] combobox "(.*?)" value="(.*?)"/,
  option: /^\[(\w+)\] option "(.*)"/,
  select: /^\[(\w+)\] select "(.*?)" value="(.*?)"(?:.*? options: (.*))?$/
};
// The box a hiring site's emailed code goes in (Greenhouse "Security code", ADP / Workday / others "Verification code", "One-time passcode").
const CODE_BOX = /textbox(?:\([a-z]+\))? "[^"]*(?:security|verification|confirmation|one[- ]time|access|pass|email)\s*(?:code|passcode|pin)[^"]*"/i;
const LINK_WAIT = /(click|use|open|follow) the (verification|activation|confirmation) link|verify your email address|activate your account|check your (email|inbox) (to|and) (verify|activate|confirm)/i;
const BOT_CHECK = /prove you are (a )?(real|human)|not a robot|type .{0,12}real/i;

function makeFixups(call) {
  const snap = async (tab) => (await call('snapshot', { tab, text_limit: 0 })).split('\n');
  const text = async (tab) => call('page_text', { tab, limit: 60000 });
  const act = (name, args) => call(name, args).catch(() => null);

  // A react-select is unset when the page shows "Select…" right under its question.
  function unset(pageLines, label) {
    const q = bare(label).slice(0, 60);
    const i = pageLines.findIndex(x => x.replace(/\*$/, '').trim().startsWith(q));
    if (i < 0) return null;
    // The placeholder can sit below a long agreement text: look a few lines down, stopping at the next question.
    for (const x of pageLines.slice(i + 1, i + 9)) {
      if (/^(Select\.\.\.|Select an option|Start typing|Search|Locate me)/i.test(x)) return true;
      if (/^(required|\*)$/i.test(x) || x.length > 60) continue;
      return false;
    }
    return null;
  }

  async function pickFromList(tab, ref, typed, choose) {
    await act('click', { tab, ref }); await sleep(600);
    if (typed) {
      const box = (await snap(tab)).find(l => /textbox "Search to select/.test(l));   // Indeed: a separate search box
      await act('type', { tab, ref: box ? refOf(box) : ref, text: typed }); await sleep(2200);
    } else await sleep(900);
    const opts = (await snap(tab)).map(l => RE.option.exec(l)).filter(Boolean).map(m => ({ ref: m[1], text: m[2].replace(/ selected$/, '') }));
    const want = choose(opts.map(o => o.text));
    const o = want && opts.find(x => x.text === want);
    if (o) { await act('click', { tab, ref: o.ref }); await sleep(500); return o.text; }
    await act('press_key', { tab, key: 'Escape' });
    return null;
  }

  // Words of the answer all present in the option ("California State University Fresno" ≈ "… - Fresno").
  const wordsIn = (answer) => (o) => String(answer).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !['the', 'and', 'for'].includes(w))
    .every(w => o.toLowerCase().includes(w));

  async function fixForm(tab, v, rules) {
    const changes = [], todo = [], essays = [];
    let lines = await snap(tab);

    // Text boxes: empty ones from TEXT; known-wrong values from WRONG; long answers listed for review.
    for (const l of lines) {
      const m = RE.text.exec(l); if (!m) continue;
      const [, ref, label, val, rest] = m;
      if (/search|i'm looking for|security code|^select\.\.\.$/i.test(label) || BOT_CHECK.test(label)) { if (BOT_CHECK.test(label)) todo.push('Bot check: ' + label); continue; }
      if (val.length > 120) { essays.push(bare(label)); continue; }
      const wrong = rules.wrong.find(([re, bad]) => re.test(label) && bad(val, label));
      if (wrong) { const nv = typeof wrong[2] === 'function' ? wrong[2](val, label) : wrong[2]; if (nv) { await act('type', { tab, ref, text: nv }); changes.push(bare(label)); } continue; }
      if (val) continue;
      const nv = pickText(rules.text, label);
      if (nv) { await act('type', { tab, ref, text: nv }); changes.push(bare(label)); }
      else if (/required/.test(rest) && !/cover letter|additional information|anything else/i.test(label)) todo.push(bare(label));
    }

    // Radio groups: unanswered ones.
    const groups = new Map();
    for (const l of lines) {
      const m = RE.radio.exec(l); if (!m) continue;
      let key = m[3];
      while (groups.has(key) && groups.get(key).some(o => o.text === m[2])) key += ' ';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ ref: m[1], text: m[2], on: m[4] === 'checked' });
    }
    for (const [q, opts] of groups) {
      if (opts.some(o => o.on) && !recheck(q)) continue;
      const want = pickChoice(rules.choice, q, opts.map(o => o.text));
      const o = want && opts.find(x => x.text === want);
      if (o && !o.on) { await act('click', { tab, ref: o.ref }); changes.push(bare(q).slice(0, 80)); }
      else if (!o && !opts.some(x => x.on)) todo.push(bare(q).slice(0, 100));
    }

    // Ashby-style radios named only by their option ("Job board", "Referral"): neighbouring
    // radios are one question, and the question is the page line just above the first option.
    const runs = [];
    let run = null;
    for (const l of lines) {
      const m = /^\[(\w+)\] radio "([^"]*)" (checked|unchecked)$/.exec(l);
      if (m && !/ in "/.test(l)) { if (!run) runs.push(run = []); run.push({ ref: m[1], text: m[2], on: m[3] === 'checked' }); }
      else run = null;
    }
    if (runs.some(r => r.length > 1 && !r.some(o => o.on))) {
      const pageNow = (await text(tab)).split('\n').map(x => x.trim()).filter(Boolean);
      for (const opts of runs) {
        if (opts.length < 2 || opts.some(o => o.on) || opts.every(o => o.text === opts[0].text)) continue;   // LinkedIn names radios by the question: linkedin.js
        const i = pageNow.indexOf(opts[0].text);
        const q = i > 0 ? pageNow[i - 1] : '';
        const want = q && pickChoice(rules.choice, q, opts.map(o => o.text));
        const o = want && opts.find(x => x.text === want);
        if (o) { await act('click', { tab, ref: o.ref }); changes.push(bare(q).slice(0, 80)); }
      }
    }

    // Checkbox groups: shifts / employment type / consent boxes.
    const cgroups = new Map();
    for (const l of lines) {
      const m = RE.check.exec(l); if (!m) continue;
      const q = m[3] || m[2];
      if (!cgroups.has(q)) cgroups.set(q, []);
      cgroups.get(q).push({ ref: m[1], text: m[2], on: m[4] === 'checked', single: !m[3] });
    }
    for (const [q, opts] of cgroups) {
      if (opts.some(o => o.on) || BOT_CHECK.test(q)) continue;
      if (opts[0].single) {
        if (/agree|acknowledge|certify|consent|attest|confirm|understand|at-will/i.test(q) && !/decline|follow/i.test(q)) { await act('set_checked', { tab, ref: opts[0].ref, checked: true }); changes.push(bare(q).slice(0, 60)); }
        continue;
      }
      const heard = /how did you (hear|learn)|\bsource\b/i.test(q) && [/^Indeed$/i, /Job Board/i, /Company (Website|Careers)|Careers/i, /Online|Website/i, /^LinkedIn$/i].map(re => opts.find(o => re.test(o.text))).find(Boolean);
      const pick = heard ? [heard] : /shift|availab|able to work|which days|schedule/i.test(q) ? opts : /employment type/i.test(q) ? opts.filter(o => /full/i.test(o.text))
        : /consent|acknowledge|agree/i.test(q) ? opts.slice(0, 1) : [];
      for (const o of pick) await act('set_checked', { tab, ref: o.ref, checked: true });
      if (pick.length) changes.push(bare(q).slice(0, 60));
    }

    // Plain <select>s still on their placeholder.
    for (const l of lines) {
      const m = RE.select.exec(l); if (!m || (m[3] && !/^(select|choose|month|year)/i.test(m[3]))) continue;
      const opts = String(m[4] || '').replace(/\(\+\d+ more\)/, '').split(' | ').map(s => s.trim()).filter(s => s && !/^(select|choose)/i.test(s));
      const want = pickChoice(rules.choice, m[2], opts);
      if (want) { await act('select_option', { tab, ref: m[1], option: want }); changes.push(bare(m[2]).slice(0, 60)); }
    }

    // Type-to-search dropdowns (Greenhouse / Ashby). Answering one can reveal the next
    // (race appears only after Hispanic/Latino = No), so look again until nothing new shows up.
    const seenQ = new Set();
    for (let pass = 0; pass < 3; pass++) {
    lines = await snap(tab);
    const page = (await text(tab)).split('\n').map(x => x.trim()).filter(Boolean);
    let fresh = 0;
    for (const l of lines) {
      const m = RE.combo.exec(l); if (!m) continue;
      const [, ref, label, val] = m;
      const q = bare(label);
      if (seenQ.has(q)) continue;
      seenQ.add(q); fresh++;
      if (val && !/^(select|start typing)/i.test(val)) continue;
      if (/^start typing/i.test(q)) {                                  // Ashby location
        if (!val) { const got = await pickFromList(tab, ref, `${v.city}, ${v.stateName}`, (os) => os.find(o => o.toLowerCase().startsWith(v.city.toLowerCase()))); if (got) changes.push('Location'); }
        continue;
      }
      if (/^search schools/i.test(q)) { if (!val) { const got = await pickFromList(tab, ref, v.school.replace(/[,-]/g, ' '), (os) => os.find(wordsIn(v.school))); if (got) changes.push('School'); } continue; }
      if (unset(page, q) === false) continue;
      let got = null;
      if (/location \(city\)|^city$|current location/i.test(q)) got = await pickFromList(tab, ref, v.city, (os) => os.find(o => new RegExp('^' + v.city + ',\\s*(' + v.stateName + '|' + v.state + ')', 'i').test(o)));
      else if (/^school|university/i.test(q)) got = await pickFromList(tab, ref, v.school.split(/[,-]/).pop().trim(), (os) => os.find(wordsIn(v.school)));
      else if (/^degree/i.test(q)) got = await pickFromList(tab, ref, 'Bachelor', (os) => os.find(o => /bachelor/i.test(o)));
      else if (/discipline|field of study|major/i.test(q)) got = await pickFromList(tab, ref, v.major.split(' ')[0], (os) => os.find(wordsIn(v.major)));
      else if (/^country/i.test(q)) got = await pickFromList(tab, ref, 'United States', (os) => os.find(o => /^United States/.test(o)));
      else if (/^state|province/i.test(q)) got = await pickFromList(tab, ref, v.stateName, (os) => os.find(o => o === v.stateName || o.startsWith(v.stateName)));
      else if (/start date month|end date month|month/i.test(q)) got = await pickFromList(tab, ref, '', (os) => os.find(o => o === v.gradMonth));
      else if (rules.choice.some(([re]) => re.test(q))) got = await pickFromList(tab, ref, '', (os) => pickChoice(rules.choice, q, os));
      if (got) changes.push(q.slice(0, 60));
      else if (/required/.test(l) && !/sexual orientation|transgender/i.test(q)) todo.push(q.slice(0, 100));
    }
    if (!fresh) break;
    await sleep(800);
    }
    return { changes, todo: [...new Set(todo)], essays };
  }

  // Ashby Yes/No buttons don't show which is pressed; after a "Missing entry" error,
  // map each missing question to its button pair (pairs appear in page order) and press the rule's answer.
  async function fixMissing(tab, rules, missing) {
    const t = await text(tab);
    const parts = t.split(/\nYes\nNo\n/);
    const pairs = (await snap(tab)).filter(l => /button "(Yes|No)"$/.test(l));
    let n = 0;
    for (let i = 0; i < parts.length - 1 && i * 2 + 1 < pairs.length; i++) {
      const q = parts[i].split('\n').filter(Boolean).pop() || '';
      if (!missing.some(mq => q.includes(mq.slice(0, 40)) || mq.includes(q.slice(0, 40)))) continue;
      const want = pickChoice(rules.choice, q, ['Yes', 'No']);
      if (!want) continue;
      await act('click', { tab, ref: refOf(pairs[i * 2 + (want === 'Yes' ? 0 : 1)]) });
      n++;
    }
    return n;
  }

  const CONFIRM = /\/confirmation|Thank you for applying|application has been received|Application submitted|successfully submitted|submitted successfully|Thanks for applying|received your application|application was sent/i;

  // → { result: 'submitted' | 'code' | 'link' | 'missing' | 'captcha' | 'none' | 'unclear', detail }
  async function submit(tab) {
    const lines = await snap(tab);
    const b = lines.find(l => /button "(Submit [Aa]pplication|SUBMIT APPLICATION|Submit)"$/.test(l) && !/LinkedIn/i.test(l));
    if (!b) return { result: CONFIRM.test(lines[0] + (await text(tab))) ? 'submitted' : 'none', detail: '' };
    await act('click', { tab, ref: refOf(b) });
    for (let i = 0; i < 6; i++) {
      await sleep(2500);
      const s2 = await snap(tab), t = await text(tab);
      if (CONFIRM.test(s2[0] + '\n' + t)) return { result: 'submitted', detail: '' };
      if (/security code|verification code|code (was )?sent|enter the code|one[- ]time|passcode/i.test(t) && s2.some(l => CODE_BOX.test(l))) return { result: 'code', detail: '' };
      if (LINK_WAIT.test(t) && !s2.some(l => CODE_BOX.test(l))) return { result: 'link', detail: '' };
      const miss = t.match(/Missing entry for required field: [^\n]+|This field is required/g);
      if (miss && i >= 1) return { result: 'missing', detail: [...new Set(miss.map(x => x.replace(/^Missing entry for required field: /, '')))].slice(0, 8) };
      if (s2.some(l => /checkbox "I'm not a robot"/.test(l))) return { result: 'captcha', detail: '' };
    }
    return { result: 'unclear', detail: '' };
  }

  async function enterCode(tab, code) {
    const l = (await snap(tab)).find(x => CODE_BOX.test(x));
    if (!l) return false;
    await act('type', { tab, ref: refOf(l), text: code });
    return true;
  }

  return { fixForm, fixMissing, submit, enterCode, snap, text };
}

module.exports = { makeFixups, BOT_CHECK };
