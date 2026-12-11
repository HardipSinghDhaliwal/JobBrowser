// answers.js — what Autopilot answers on an application, from the person's saved data.
//
// values(): one flat set of answers built from the JobBrowser profile (the
// extension's Settings) plus the Autopilot settings the person confirmed
// (current employer, GPA, race detail, …). Nothing personal lives in this file.
//
// The rules map a question's wording to an answer:
//   TEXT   empty text boxes            → a value
//   CHOICE radio groups and dropdowns  → a pattern for the option to pick
// Rules are tried in order; the first match wins. Questions no rule covers are
// left to the filler's AI or reported to the person, never guessed here.

const { STATE_NAMES } = require('./finder');
const { overlay } = require('./resume-facts');

const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Technologies an experience question may name. A Yes is given only when every one it names is on the resume.
const SKILLS = ['help desk', 'helpdesk', 'desktop support', 'technical support', 'it support', 'troubleshoot', 'ticket', 'customer service', 'hardware',
  'windows', 'macos', 'mac os', 'linux', 'active directory', 'entra', 'azure ad', 'microsoft 365', 'office 365', 'm365', 'outlook', 'teams', 'intune', 'sccm',
  'jamf', 'servicenow', 'jira', 'zendesk', 'okta', 'google workspace', 'saml', 'sso', 'mfa', 'vpn', 'dns', 'dhcp', 'tcp/ip', 'networking', 'wi-fi', 'printer',
  'imaging', 'reimag', 'onboarding', 'powershell', 'python', 'bash', 'aws', 'azure', 'gcp', 'vmware', 'citrix', 'security+', 'a+', 'network+', 'ios', 'android', 'mdm'];
const skillsIn = (text) => { const t = String(text || '').toLowerCase(); return SKILLS.filter(k => t.includes(k)); };

// "How many years of experience do you have with <tool>?" → the tool, or '' for generic questions (IT, help desk, professional…).
const GENERIC = /^(?:(?:an? |the )?(?:it|information technology|technical|desktop|customer|help ?desk|service desk|end[- ]user|professional|work|relevant|related|total|overall|similar|this|field|role|industry|position|support|service|services|experience|and|or|in|of|[/,&-])\s*)+$/i;
function skillAsked(q) {
  q = String(q || '');
  if (!/\b(years?|yrs?)\b/i.test(q) || !/experience|years|\bhow many\b/i.test(q)) return '';
  const m = /\b(?:with|using|in|on|managing|supporting|administering)\s+(.+?)\s*[?.:]*$/i.exec(q.replace(/\(.*?\)/g, ' ').replace(/\*/g, '')) || /years? of\s+(?!experience|work|professional)(.+?)\s+experience/i.exec(q);
  const sk = m ? m[1].replace(/^(the|any|a|an)\s+/i, '').trim() : '';
  return !sk || GENERIC.test(sk) || /\b(last|past|current|previous)\b|\byears?\b|\bsimilar\b|(role|setting|environment|capacity|industry|field|position)\s*$/i.test(sk) ? '' : sk;
}
const norm = (s) => ' ' + String(s || '').toLowerCase().replace(/\.(com|io|net)\b/g, '').replace(/[^a-z0-9+#]+/g, ' ').trim() + ' ';
// Years for one named tool: profile.skillYears first; else 0 if the resume never mentions it, 1 if it does (capped by yearsExp).
function skillYears(v, q) {
  const sk = skillAsked(q); if (!sk) return null;
  const map = v.skillYears || {}, key = Object.keys(map).find(k => norm(k) === norm(sk));
  if (key) return String(Math.max(0, Math.floor(Number(map[key]) || 0)));
  const parts = sk.split(/,|&|\band\b|\bor\b/i).map(norm).filter(x => x.trim());
  return parts.length && parts.every(x => v.resumeNorm.includes(x)) ? String(Math.min(1, Number(v.years))) : '0';
}

function values(profile = {}, ap = {}) {
  const p = profile, cur = overlay(profile), first = clean(p.legalFirstName || String(p.fullName || '').split(' ')[0]);
  const last = clean(p.legalLastName || String(p.fullName || '').split(' ').slice(-1)[0]);
  const state = clean(p.state || '').toUpperCase().slice(0, 2);
  const salary = String(p.salary || ap.salary || '').replace(/[^\d]/g, '');
  const years = String(ap.years || p.yearsExp || '').replace(/[^\d]/g, '') || '0';
  const start = new Date(Date.now() + 10 * 864e5);
  return {
    fullName: clean(p.fullName || `${first} ${last}`), first, last,
    email: clean(p.email), phone: clean(p.phone),
    street: clean(p.streetAddress), city: clean(p.city), state, stateName: STATE_NAMES[state] || state, zip: clean(p.zipCode),
    country: 'United States', linkedin: clean(p.linkedin), website: clean(p.portfolio),
    salary, hourly: String(ap.hourly || (salary ? Math.round(Number(salary) / 2080) : '')),
    years, school: clean(ap.school || p.institutionName), degree: 'Bachelor', major: clean(p.major),
    gradYear: clean(p.graduationYear), gradMonth: clean(ap.gradMonth || 'May'), gpa: clean(ap.gpa),
    company: clean(cur.currentCompany || ap.currentCompany), title: clean(cur.currentTitle || ap.currentTitle),   // the resume's job marked Present wins over a stale saved field
    startDate: `${String(start.getMonth() + 1).padStart(2, '0')}/${String(start.getDate()).padStart(2, '0')}/${start.getFullYear()}`,
    today: new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' }),
    gender: clean(p.gender || ''), race: clean(p.race || ''), ethnicity: clean(p.ethnicity || ''),
    veteran: clean(p.veteranStatus || ''), disability: clean(p.disabilityStatus || ''), raceDetail: clean(ap.raceDetail || ''),
    pronouns: clean(ap.pronouns || ''), languages: clean(p.languages || 'English'),
    citizen: /citizen/i.test(String(p.workAuth || 'Citizen')), naturalBorn: ap.naturalBorn !== false,
    howHeard: clean(ap.howHeard || 'Company careers website'),
    skillYears: p.skillYears && typeof p.skillYears === 'object' ? p.skillYears : {},
    certNorm: norm([p.certNames, p.baseResumeTex, p.resumeFacts].filter(Boolean).join(' ')),
    resumeNorm: norm([p.baseResumeTex, p.resumeFacts, p.certNames, p.skills].filter(Boolean).join(' ')),
    resumeSkills: skillsIn(String(profile.baseResumeTex || '') + ' ' + String(profile.resumeFacts || '') + ' ' + String(profile.certNames || ''))
  };
}

// "Do you have the following license or certification: X?" / "Are you X certified?" / "Do you hold X?".
// Driver's licenses are a separate fact, not this rule.
const isCertQ = (q) => /licen[sc]e|certif|\bcert\b/i.test(q) && !/driver|\bcdl\b|real estate|nursing/i.test(q) && !/acknowledge|i agree|consent|attest|i certify|i hereby/i.test(q);
const CERT_NOISE = /\b(comptia|certification|certifications|certificate|certified|license|licence|licensed|professional|valid|current|active|the|following|any|of|these|a|an|you|do|have|hold|obtain|possess|are|currently|or|and|in|with)\b/g;
// The certs a question names: known shapes first ("A+", "CCNA", "AZ-900"), else the phrase after a colon / "hold".
function certsAsked(q) {
  q = String(q || '').replace(/\*/g, ' ').replace(/\(.*?\)/g, ' ');
  const shapes = q.match(/\b[A-Za-z]{1,10}\+|\b[A-Za-z]{2,5}-\d{2,4}[A-Za-z]?\b|\b(?:CCNA|CCNP|CCIE|ITIL|CISSP|CISM|CEH|PMP|MCSA|MCSE|MCITP|MCP|RHCSA|RHCE|GSEC|OSCP|CySA|PenTest|CASP)\b/gi) || [];
  if (shapes.length) return shapes.map(x => norm(x).trim()).filter(Boolean);
  const m = /:\s*(.+?)\s*[?.]*$/.exec(q) || /\b(?:hold|obtain|have|possess|certified in|licensed in)\s+(?:an?\s+|the\s+)?(.+?)(?:\s+(?:certification|certificate|license|licence))?\s*[?.]*$/i.exec(q);
  return m ? m[1].split(/,|\/|;|\bor\b|\band\b/i).map(x => norm(x.toLowerCase().replace(CERT_NOISE, ' ')).trim()).filter(x => x.length > 1) : [];
}
function certHeld(v, q) {
  const asked = certsAsked(q);
  if (!asked.length) return null;
  const have = ' ' + String(v.certNorm || '').replace(/\bcomptia\b/g, ' ').replace(/\s+/g, ' ') + ' ';
  return asked.some(c => have.includes(' ' + c.replace(/\bcomptia\b/g, '').trim() + ' '));
}
// Questions whose prefilled answer (LinkedIn keeps earlier ones) is re-checked, not trusted.
const recheck = (q) => /authori[sz]ed|sponsor/i.test(q) || isCertQ(q);

// Text boxes (only empty ones are filled, except the fixes in WRONG).
function textRules(v) {
  return [
    [/(meet|match)(es)? your (salary |pay )?expectations|compensation .*meet|pay range match/i, 'Yes'],
    [/hourly|per hour|hour(ly)? rate/i, v.hourly],
    [/salary|compensation|pay expectation|desired pay|expected pay/i, v.salary],
    [/gpa/i, v.gpa],
    [/how many years|years of|number of years/i, (label) => skillYears(v, label) ?? v.years],
    [/how many days/i, '5'],
    [/linkedin/i, v.linkedin],
    [/github|portfolio|website/i, v.website],
    [/start date|date available|available to start|when can you start|earliest .*start|can you start/i, v.startDate],
    [/today'?s date|^date\b|date signed/i, v.today],
    [/^your name|full (legal )?name|legal name|type your name|signature|preferred (first )?(&|and) last name/i, v.fullName],
    [/legal first name|^first name/i, v.first],
    [/legal last name|^last name/i, v.last],
    [/preferred (first )?name|nickname/i, v.first],
    [/street|address line 1|^address(?! line 2| 2\b)/i, v.street],
    [/^(?!.*(type|country|code|extension|\bext\b|employer|reference)).*(phone|mobile|cell)/i, String(v.phone || '').replace(/[^\d+]/g, '')],
    [/where (are you|do you) (currently )?(located|live|reside)|city (and|&) state|current location|located\?/i, `${v.city}, ${v.state}`],
    [/^city/i, v.city],
    [/zip|postal/i, v.zip],
    [/^state/i, v.state],
    [/(current|most recent) (company|employer)|company name|who is your current/i, v.company],
    [/(current|most recent) (job )?title|^title$|job title/i, v.title],
    [/school|university|college|institution/i, v.school],
    [/discipline|field of study|major/i, v.major],
    [/pronoun/i, v.pronouns],
    [/language/i, v.languages],
    [/notice period/i, 'Immediately available'],
    [/student visa|post study visa|visa type|which visa/i, 'N/A, U.S. citizen'],
    [/did (someone|anyone) refer|referred by|referral name|employee referr/i, 'No'],
    [/how did you (hear|learn)|\bsource\b/i, v.howHeard],
    [/pto|paid time off/i, 'No'],
    [/^if (yes|so)\b|if you answered yes/i, 'N/A']
  ].filter(([, val]) => val);
}

// Wrong values the filler leaves behind: [label, bad value test, replacement].
function wrongRules(v) {
  return [
    [/(meet|match)(es)? your (salary |pay )?expectations|compensation .*meet|pay range match/i, (x) => /^\d/.test(x), 'Yes'],
    [/^(?!.*(meet|match)).*(salary|compensation|desired pay)/i, (x) => x && !/\d/.test(x), v.salary],
    [/\b(years?|yrs?)\b.*\bexperience|how many years/i, (x, label) => { const n = skillYears(v, label); return n != null && /^\d+$/.test(x) && Number(x) > Number(n); }, (x, label) => skillYears(v, label)],
    [/where (are you|do you)|city (and|&) state|current location/i, (x) => /^(yes|no)$/i.test(x), `${v.city}, ${v.state}`],
    [/(current|most recent) (company|employer)|company name/i, (x) => v.company && x && x !== v.company, v.company],
    [/location|city/i, (x) => / ,/.test(x), (x) => x.replace(/\s+,/g, ',')],
    [/how did you (hear|learn)|\bsource\b/i, (x) => /^(linkedin|indeed)$/i.test(x), v.howHeard]
  ];
}

// Voluntary self-identification: only what the profile says, else a "decline to answer" option, else nothing.
const DECLINE = /decline|don.t wish|do not wish|prefer not|choose not|rather not|not (wish )?to (say|disclose|answer|identify)/i;
function eeoRules(v) {
  const first = (...res) => res.filter(Boolean);
  const gender = /^(male|man|m)$/i.test(v.gender) ? /^(Male|Man)\b/i : /^(female|woman|f)$/i.test(v.gender) ? /^(Female|Woman)\b/i : v.gender && new RegExp('^' + esc(v.gender) + '\\b', 'i');
  const eth = v.ethnicity, notHisp = /^(not|non|no)\b/i.test(eth) || /^(not|non)[- ]/i.test(eth);
  const hispanic = !/hispanic|latino/i.test(eth) ? null : notHisp ? /^(No\b|Not Hispanic)/i : /^(Yes\b|Hispanic|Latino)/i;
  const vet = v.veteran, notVet = /\b(not|non)\b|^no\b/i.test(vet);
  const veteran = !vet ? null : notVet ? /not a (protected )?veteran|^I am not|^No\b/i : /^Yes\b|^(?!.*\b(not|no)\b).*veteran/i;
  const dis = v.disability, noDis = /^no\b|\b(not|don.t|do not)\b/i.test(dis);
  const disability = !dis ? null : noDis ? /^No\b|don.t have|do not have/i : /^Yes\b|^(?!.*\b(not|no|don.t)\b).*have a disability/i;
  return {
    gender: first(gender, DECLINE), hispanic: first(hispanic, DECLINE), veteran: first(veteran, DECLINE), disability: first(disability, DECLINE),
    race: first(v.raceDetail && new RegExp('^' + esc(v.raceDetail), 'i'), v.race && new RegExp('^' + esc(v.race), 'i'), DECLINE)
  };
}

// Radio groups and dropdowns: question → option pattern (or a function of the option list).
function choiceRules(v) {
  const eeo = eeoRules(v);
  return [
    [/^(phone )?(number )?type\b/i, /^Mobile/i],
    [/country|nation\b/i, [/^United States( of America)?$/i, /^(US|USA|U\.S\.A?\.?)$/i, /^United States/i]],
    [/qualified applicants are considered|equal (employment )?opportunity|\beeo\b/i, /understand|acknowledge|^Yes|agree/i],
    [/hispanic|latino/i, eeo.hispanic],
    [/race|ethnic/i, eeo.race],
    [/gender identity|^gender|\bsex\b/i, eeo.gender],
    [/sexual orientation|transgender/i, null],
    [/pronoun/i, [v.pronouns && new RegExp('^' + esc(v.pronouns.split('/')[0]), 'i'), /^He\b/i].filter(Boolean)],
    [/veteran/i, eeo.veteran],
    [/disabilit/i, eeo.disability],
    [/natural-born|naturalized/i, v.naturalBorn ? /natural-born/i : /naturalized/i],
    [/u\.?s\.? person|citizen/i, v.citizen ? /U\.?S\.? citizen|^Yes/i : /^No/i],
    [/\b(require|need)s? (visa |employment |immigration )?sponsor|\bwill you\b[^?]*\bsponsor|immigration case/i, /^No/i],   // asks about the need: before "authorized" so it wins
    [/authori[sz]ed|legally|eligible to work|permitted to work|right to work/i, /^Yes/i],
    [/sponsor|visa/i, /^No/i],
    [/dual citizen|other than the united states/i, /^No/i],
    [/1099|corp-to-corp|c2c/i, /^No/i],
    [/previous(ly)? (been )?(employed|worked|applied|an employee)|ever (been )?(employed|worked|an employee)|former employee|current or former|currently (work|employ)|interviewed .* before|related to|relative|been a patient/i, /^No/i],
    [/felony|convicted|discharged|terminated|sanctioned/i, /^No/i],
    [/clearance/i, /never held|^No|none/i],
    [/military|armed forces/i, /did not serve|not a veteran|^No/i],
    [/whatsapp|marketing|newsletter|future (job|opening)|email me about|job alert/i, /^No/i],
    [/text message|sms/i, /^Yes/i],
    [/english|proficien/i, /Fluent|Native|Expert/i],
    [/highest level of education|education level|^degree/i, /Bachelor/i],
    [/how many years|years of (relevant |professional )?experience/i, (opts, q) => yearsOption(opts, Number(skillYears(v, q) ?? v.years))],
    [/how did you (hear|learn)|\bsource\b/i, [/Company (Website|Careers|Site)|Careers (site|page|website)/i, /Job Board/i, /Online|Website/i, /Other/i]],
    [/^(?!.*driver)(?!.*(acknowledge|i agree|consent|attest|i certify|i hereby)).*(licen[sc]e|certif|\bcert\b)/i, (opts, q) => {
      const held = isCertQ(q) ? certHeld(v, q) : null;
      return held == null ? null : opts.find(o => (held ? /^(Yes|True)\b/i : /^(No|False)\b/i).test(o)) || null;
    }],
    [/acknowledge|agree|consent|confirm|certify|attest|privacy|arbitrat|read the|understand|ai policy/i, /I agree|I understand|I acknowledge|I confirm|I will read|^Yes|Acknowledge|agree|accept|reviewed/i],
    [/do you (currently )?live in /i, (opts, q) => {
      const here = [v.city, v.state, v.stateName].map(s => String(s || '').trim().toLowerCase()).filter(Boolean);
      if (!here.length || here.some(h => q.toLowerCase().includes(h))) return null;
      return opts.find(o => /^No/i.test(o)) || null;
    }],
    [/within \d+ miles|commut|on-?site|in-?office|in person|hybrid|relocat|travel|weekend|overtime|shift|18|of age|driver'?s? licen|background|drug|able to|willing|comfortable/i, /^Yes/i],
    [/experience|familiar|proficien|have you (ever )?(used|supported|worked|administered|managed|configured|troubleshot|provided|deployed)|do you have/i,
      (opts, q) => { const named = skillsIn(q); return named.length && named.every(k => v.resumeSkills.includes(k)) ? opts.find(o => /^(Yes|True)\b/i.test(o)) || null : null; }]
  ];
}

// The option whose number range holds `years` ("1-2 years", "3–5", "Fewer than 5", "8+").
function yearsOption(opts, years) {
  for (const o of opts) {
    const m = /(\d+)\s*[-–to]+\s*(\d+)/.exec(o);
    if (m && years >= Number(m[1]) && years <= Number(m[2])) return o;
  }
  for (const o of opts) { const m = /(?:fewer|less) than (\d+)/i.exec(o); if (m && years < Number(m[1])) return o; }
  for (const o of opts) { const m = /(\d+)\s*\+/.exec(o); if (m && years >= Number(m[1])) return o; }
  return null;
}

// question, option texts → the option to pick, or null (leave it).
function pickChoice(rules, q, opts) {
  const rule = rules.find(([re]) => re.test(q));
  if (!rule || rule[1] == null) return null;
  const pat = rule[1];
  if (typeof pat === 'function') return pat(opts, q);
  const pats = Array.isArray(pat) ? pat : [pat];
  const norm = (o) => o.replace(/^True$/i, 'Yes').replace(/^False$/i, 'No');
  for (const re of pats) { const o = opts.find(x => re.test(norm(x))); if (o) return o; }
  return null;
}

// question → text value, or null.
function pickText(rules, label) {
  const r = rules.find(([re]) => re.test(label));
  return r ? (typeof r[1] === 'function' ? r[1](label) : r[1]) : null;
}

module.exports = { eeoRules, certHeld, isCertQ, recheck, skillYears, skillAsked, values, textRules, wrongRules, choiceRules, pickChoice, pickText, yearsOption };
