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

const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Technologies an experience question may name. A Yes is given only when every one it names is on the resume.
const SKILLS = ['help desk', 'helpdesk', 'desktop support', 'technical support', 'it support', 'troubleshoot', 'ticket', 'customer service', 'hardware',
  'windows', 'macos', 'mac os', 'linux', 'active directory', 'entra', 'azure ad', 'microsoft 365', 'office 365', 'm365', 'outlook', 'teams', 'intune', 'sccm',
  'jamf', 'servicenow', 'jira', 'zendesk', 'okta', 'google workspace', 'saml', 'sso', 'mfa', 'vpn', 'dns', 'dhcp', 'tcp/ip', 'networking', 'wi-fi', 'printer',
  'imaging', 'reimag', 'onboarding', 'powershell', 'python', 'bash', 'aws', 'azure', 'gcp', 'vmware', 'citrix', 'security+', 'a+', 'network+', 'ios', 'android', 'mdm'];
const skillsIn = (text) => { const t = String(text || '').toLowerCase(); return SKILLS.filter(k => t.includes(k)); };

function values(profile = {}, ap = {}) {
  const p = profile, first = clean(p.legalFirstName || String(p.fullName || '').split(' ')[0]);
  const last = clean(p.legalLastName || String(p.fullName || '').split(' ').slice(-1)[0]);
  const state = clean(p.state || 'CA').toUpperCase().slice(0, 2);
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
    company: clean(ap.currentCompany), title: clean(ap.currentTitle),
    startDate: `${String(start.getMonth() + 1).padStart(2, '0')}/${String(start.getDate()).padStart(2, '0')}/${start.getFullYear()}`,
    today: new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' }),
    gender: clean(p.gender || 'Male'), race: clean(p.race || ''), raceDetail: clean(ap.raceDetail || ''),
    pronouns: clean(ap.pronouns || ''), languages: clean(p.languages || 'English'),
    citizen: /citizen/i.test(String(p.workAuth || 'Citizen')), naturalBorn: ap.naturalBorn !== false,
    howHeard: clean(ap.howHeard || 'Company careers website'),
    resumeSkills: skillsIn(String(profile.baseResumeTex || '') + ' ' + String(profile.resumeFacts || '') + ' ' + String(profile.certNames || ''))
  };
}

// Text boxes (only empty ones are filled, except the fixes in WRONG).
function textRules(v) {
  return [
    [/(meet|match)(es)? your (salary |pay )?expectations|compensation .*meet|pay range match/i, 'Yes'],
    [/hourly|per hour|hour(ly)? rate/i, v.hourly],
    [/salary|compensation|pay expectation|desired pay|expected pay/i, v.salary],
    [/gpa/i, v.gpa],
    [/how many years|years of|number of years/i, v.years],
    [/how many days/i, '5'],
    [/linkedin/i, v.linkedin],
    [/github|portfolio|website/i, v.website],
    [/start date|date available|available to start|when can you start|earliest .*start|can you start/i, v.startDate],
    [/today'?s date|^date\b|date signed/i, v.today],
    [/^your name|full (legal )?name|legal name|type your name|signature|preferred (first )?(&|and) last name/i, v.fullName],
    [/legal first name|^first name/i, v.first],
    [/legal last name|^last name/i, v.last],
    [/preferred (first )?name|nickname/i, v.first],
    [/street|address line 1|^address/i, v.street],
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
    [/where (are you|do you)|city (and|&) state|current location/i, (x) => /^(yes|no)$/i.test(x), `${v.city}, ${v.state}`],
    [/(current|most recent) (company|employer)|company name/i, (x) => v.company && x && x !== v.company, v.company],
    [/location|city/i, (x) => / ,/.test(x), (x) => x.replace(/\s+,/g, ',')],
    [/how did you (hear|learn)|\bsource\b/i, (x) => /^(linkedin|indeed)$/i.test(x), v.howHeard]
  ];
}

// Radio groups and dropdowns: question → option pattern (or a function of the option list).
function choiceRules(v) {
  const raceFirst = [v.raceDetail && new RegExp('^' + esc(v.raceDetail), 'i'), v.race && new RegExp('^' + esc(v.race), 'i'), /^Asian/i].filter(Boolean);
  return [
    [/qualified applicants are considered|equal (employment )?opportunity|\beeo\b/i, /understand|acknowledge|^Yes|agree/i],
    [/hispanic|latino/i, /^(No\b|Not Hispanic)/i],
    [/race|ethnic/i, raceFirst],
    [/gender identity|^gender|\bsex\b/i, new RegExp('^(' + esc(v.gender) + '|Man|Male)\\b', 'i')],
    [/sexual orientation|transgender/i, null],
    [/pronoun/i, [v.pronouns && new RegExp('^' + esc(v.pronouns.split('/')[0]), 'i'), /^He\b/i].filter(Boolean)],
    [/veteran/i, /not a (protected )?veteran|^I am not|^No\b/i],
    [/disabilit/i, /^No\b|don.t have|do not have/i],
    [/natural-born|naturalized/i, v.naturalBorn ? /natural-born/i : /naturalized/i],
    [/u\.?s\.? person|citizen/i, v.citizen ? /U\.?S\.? citizen|^Yes/i : /^No/i],
    [/authori[sz]ed|legally|eligible to work|permitted to work|right to work/i, /^Yes/i],
    [/sponsor|immigration case|visa/i, /^No/i],
    [/dual citizen|other than the united states/i, /^No/i],
    [/1099|corp-to-corp|c2c/i, /^No/i],
    [/previous(ly)? (been )?(employed|worked|applied|an employee)|ever (been )?(employed|worked|an employee)|former employee|current or former|currently (work|employ)|interviewed .* before|related to|relative|been a patient/i, /^No/i],
    [/felony|convicted|discharged|terminated|non-?compete|sanctioned/i, /^No/i],
    [/clearance/i, /never held|^No|none/i],
    [/military|armed forces/i, /did not serve|not a veteran|^No/i],
    [/whatsapp|marketing|newsletter|future (job|opening)|email me about|job alert/i, /^No/i],
    [/text message|sms/i, /^Yes/i],
    [/english|proficien/i, /Fluent|Native|Expert/i],
    [/highest level of education|education level|^degree/i, /Bachelor/i],
    [/how many years|years of (relevant |professional )?experience/i, (opts) => yearsOption(opts, Number(v.years))],
    [/how did you (hear|learn)|\bsource\b/i, [/Company (Website|Careers|Site)|Careers (site|page|website)/i, /Job Board/i, /Online|Website/i, /Other/i]],
    [/acknowledge|agree|consent|confirm|certify|attest|privacy|arbitrat|read the|understand|ai policy/i, /I agree|I understand|I acknowledge|I confirm|I will read|^Yes|Acknowledge|agree|accept|reviewed/i],
    [/do you (currently )?live in (?!california|the (sf |san francisco )?bay|ca\b)/i, /^No/i],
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
  return r ? r[1] : null;
}

module.exports = { values, textRules, wrongRules, choiceRules, pickChoice, pickText, yearsOption };
