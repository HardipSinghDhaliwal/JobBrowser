// resume-dates.js — date ranges on a resume line ("Jan 2021 – Mar 2023", "03/2020 - Present"). Pure.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// "Jan 2021 – Mar 2023" / "03/2020 - Present" → { s, e } in months since year 0 (e = null for Present), plus the rest of the line.
const RANGE = /((?:[A-Za-z]{3,9}\.?\s+|\d{1,2}\/)\d{4})\s*(?:-|–|—|to)\s*(Present|Current|Now|(?:[A-Za-z]{3,9}\.?\s+|\d{1,2}\/)\d{4})/i;
function monthsOf(s) {
  let m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/.exec(s); if (m && MONTHS.includes(m[1].toLowerCase())) return +m[2] * 12 + MONTHS.indexOf(m[1].toLowerCase());
  m = /^(\d{1,2})\/(\d{4})$/.exec(s); return m ? +m[2] * 12 + (+m[1] - 1) : null;
}
function rangeOf(line) {
  const m = RANGE.exec(line); if (!m) return null;
  const s = monthsOf(m[1]), e = /^(present|current|now)$/i.test(m[2]) ? null : monthsOf(m[2]);
  return s == null ? null : { s, e, rest: line.replace(RANGE, '').trim() };
}

module.exports = { MONTHS, rangeOf, monthsOf, RANGE };
