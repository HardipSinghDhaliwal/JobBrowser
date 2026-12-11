// gmailcode.js — read the security code a hiring site emails, so Autopilot can finish.
//
// Greenhouse (and ADP, Workday, iCIMS … ) ask some applicants to paste a code they email. This
// signs in to Gmail once (read-only scope, the person's own OAuth client ID
// from Settings → Gmail, through oauth.js in the system browser), keeps the
// token in the encrypted browser store until it expires, and looks only at
// recent "security code" emails from hiring systems. It reads nothing else.

const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
// Hiring systems that email codes: Greenhouse, Ashby, Lever, Workday, ADP, iCIMS, SmartRecruiters, Workable, Oracle / Taleo, SAP, Jobvite, BambooHR, UKG, Paycom, Paylocity.
const SENDERS = 'greenhouse-mail.io OR greenhouse.io OR ashbyhq.com OR lever.co OR myworkday.com OR workday.com OR adp.com OR icims.com OR smartrecruiters.com OR workable.com OR taleo.net OR oraclecloud.com OR successfactors.com OR jobvite.com OR bamboohr.com OR ultipro.com OR ukg.com OR paycomonline.net OR paylocity.com OR applytojob.com OR teamtailor.com OR breezy.hr OR recruitee.com';
const QUERY = `from:(${SENDERS}) subject:(code OR verification OR verify OR passcode OR "security code" OR confirm) newer_than:1h`;

// Workday's "Verify your candidate account" email comes from <tenant>@otp.workday.com.
const LINK_QUERY = 'from:(otp.workday.com) subject:(verify) newer_than:1d';

// The code in an email's text: "…paste this code … : dFn5xK8B", "Your verification code is 482913", or a lone 6-8 digit line.
// null when there is none. A word that is only letters (verification, application) is never a code.
const looksLikeCode = (t) => /\d/.test(t) || (/[a-z]/.test(t) && /[A-Z]/.test(t) && t.length >= 6 && !/^[A-Z][a-z]+$/.test(t));
function extractCode(text) {
  const t = String(text || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const words = t.split(' ').map(w => w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''));
  for (let i = 0; i < words.length; i++) {
    if (!/^(code|passcode|pin|otp)$/i.test(words[i])) continue;
    const hit = words.slice(i + 1, i + 14).find(w => /^[A-Za-z0-9]{6,10}$/.test(w) && looksLikeCode(w));
    if (hit) return hit;
  }
  const lone = /(?:^|\s)(\d{6,8})(?=\s|$)/.exec(String(text || '').replace(/<[^>]+>/g, '\n').replace(/[ \t]+/g, ' ').split('\n').map(x => x.trim()).filter(Boolean).filter(x => /^\d{6,8}$/.test(x)).join(' '));
  return lone ? lone[1] : null;
}

// The text of a message's parts (plain and HTML), decoded.
function bodyText(part) {
  if (!part) return '';
  const own = part.body && part.body.data && /^text\//.test(part.mimeType || '') ? Buffer.from(part.body.data, 'base64url').toString('utf8') : '';
  return own + (part.parts || []).map(bodyText).join('\n');
}

function makeGmailCode({ store, data, oauth, fetchImpl = fetch }) {
  async function token(interactive = true) {
    const saved = data.local.get('gmailCodeToken').gmailCodeToken;
    if (saved && saved.exp > Date.now() + 60000) return saved.token;
    const p = store.local.get(['gmailClientId', 'email', 'syncFromEmail']);
    const clientId = String(p.gmailClientId || '').trim();
    if (!clientId) throw new Error('No Gmail Client ID in Settings, so security codes can\'t be read.');
    const params = new URLSearchParams({ client_id: clientId, response_type: 'token', redirect_uri: oauth.REDIRECT, scope: SCOPE });
    const hint = p.syncFromEmail || p.email;
    if (hint) params.set('login_hint', hint); else params.set('prompt', 'select_account');
    const back = await oauth.launch('https://accounts.google.com/o/oauth2/auth?' + params, interactive);
    const frag = new URLSearchParams(String(back).split('#')[1] || String(back).split('?')[1] || '');
    const t = frag.get('access_token');
    if (!t) throw new Error('Gmail sign-in did not return a token.');
    data.local.set({ gmailCodeToken: { token: t, exp: Date.now() + Number(frag.get('expires_in') || 3600) * 1000 } });
    return t;
  }

  async function gmail(path, t) {
    const res = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/' + path, { headers: { authorization: 'Bearer ' + t }, signal: AbortSignal.timeout(15000) });
    if (res.status === 401) { data.local.remove('gmailCodeToken'); throw new Error('Gmail token expired.'); }
    if (!res.ok) throw new Error('Gmail error ' + res.status);
    return res.json();
  }

  // The newest code email since `sinceMs`, waiting up to `waitMs` for it to arrive. An email that names `company` (in its
  // sender, subject or text) is preferred; with none after half the wait, the newest hiring-system code email is used.
  async function code({ company = '', sinceMs = Date.now() - 10 * 60000, waitMs = 60000 } = {}) {
    const t = await token(true);
    const t0 = Date.now(), want = String(company).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
    while (Date.now() - t0 <= waitMs) {
      const list = await gmail('messages?maxResults=8&q=' + encodeURIComponent(QUERY), t);
      let any = null;
      for (const { id } of list.messages || []) {
        const m = await gmail(`messages/${id}?format=full`, t);
        if (Number(m.internalDate) < sinceMs) continue;
        const heads = ((m.payload && m.payload.headers) || []).filter(h => /^(from|subject)$/i.test(h.name)).map(h => h.value).join(' ');
        const body = bodyText(m.payload) || m.snippet || '';
        const c = extractCode(m.snippet) || extractCode(body);
        if (!c) continue;
        if (!want || (heads + ' ' + body).toLowerCase().replace(/[^a-z0-9]/g, '').includes(want)) return c;
        any = any || c;
      }
      if (any && Date.now() - t0 > waitMs / 2) return any;
      await new Promise(r => setTimeout(r, 5000));
    }
    throw new Error('No security code email arrived.');
  }

  // The newest emailed link `accept` approves (it returns the URL to use, or null), since `sinceMs`,
  // waiting up to `waitMs`. Silent: with no saved Gmail sign-in it throws rather than opening one.
  async function link({ sinceMs = Date.now() - 10 * 60000, waitMs = 45000, accept = (u) => u, query = LINK_QUERY } = {}) {
    const t = await token(false);
    const t0 = Date.now();
    while (Date.now() - t0 <= waitMs) {
      const list = await gmail('messages?maxResults=5&q=' + encodeURIComponent(query), t);
      for (const { id } of list.messages || []) {
        const m = await gmail(`messages/${id}?format=full`, t);
        if (Number(m.internalDate) < sinceMs) continue;
        const urls = bodyText(m.payload).replace(/&amp;/g, '&').match(/https:\/\/[^\s"'<>)\]]+/g) || [];
        for (const u of urls) { const ok = accept(u); if (ok) return ok; }
      }
      if (Date.now() - t0 + 5000 > waitMs) break;
      await new Promise(r => setTimeout(r, 5000));
    }
    throw new Error('No verification email arrived.');
  }

  return { code, link, token };
}

// Any hiring system's "verify your email" / "activate your account" link mail.
const ANY_LINK_QUERY = `from:(${SENDERS}) subject:(verify OR verification OR activate OR activation OR confirm) newer_than:1d`;

module.exports = { makeGmailCode, bodyText, extractCode, SENDERS, ANY_LINK_QUERY };
