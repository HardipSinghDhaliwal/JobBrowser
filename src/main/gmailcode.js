// gmailcode.js — read the security code a hiring site emails, so Autopilot can finish.
//
// Greenhouse asks some applicants to paste an 8-digit code it emails. This
// signs in to Gmail once (read-only scope, the person's own OAuth client ID
// from Settings → Gmail, through oauth.js in the system browser), keeps the
// token in the encrypted browser store until it expires, and looks only at
// recent "security code" emails from hiring systems. It reads nothing else.

const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const QUERY = 'from:(greenhouse-mail.io OR greenhouse.io OR ashbyhq.com OR lever.co) subject:(code) newer_than:1h';

// Workday's "Verify your candidate account" email comes from <tenant>@otp.workday.com.
const LINK_QUERY = 'from:(otp.workday.com) subject:(verify) newer_than:1d';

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

  // The newest code email for `company` (or any) since `sinceMs`, waiting up to `waitMs` for it to arrive.
  async function code({ company = '', sinceMs = Date.now() - 10 * 60000, waitMs = 60000 } = {}) {
    const t = await token(true);
    const t0 = Date.now();
    while (Date.now() - t0 <= waitMs) {
      const list = await gmail('messages?maxResults=5&q=' + encodeURIComponent(QUERY), t);
      for (const { id } of list.messages || []) {
        const m = await gmail(`messages/${id}?format=metadata&metadataHeaders=Subject`, t);
        if (Number(m.internalDate) < sinceMs) continue;
        const subject = ((m.payload && m.payload.headers) || []).map(h => h.value).join(' ');
        if (company && !subject.toLowerCase().includes(company.toLowerCase().slice(0, 12))) continue;
        const c = /(?:code[^0-9A-Za-z]{0,40}|#\s*)([A-Za-z0-9]{6,10})\b/i.exec(m.snippet || '');
        if (c) return c[1];
      }
      await new Promise(r => setTimeout(r, 5000));
    }
    throw new Error('No security code email arrived.');
  }

  // The newest emailed link `accept` approves (it returns the URL to use, or null), since `sinceMs`,
  // waiting up to `waitMs`. Silent: with no saved Gmail sign-in it throws rather than opening one.
  async function link({ sinceMs = Date.now() - 10 * 60000, waitMs = 45000, accept = (u) => u } = {}) {
    const t = await token(false);
    const t0 = Date.now();
    while (Date.now() - t0 <= waitMs) {
      const list = await gmail('messages?maxResults=5&q=' + encodeURIComponent(LINK_QUERY), t);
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

module.exports = { makeGmailCode, bodyText };
