// anthropic.js — the Messages API with a pasted API key, for people without Claude Code.
//
// A small stand-in for claudecode.js's `claude -p`: same inputs ({ system, user, model }),
// same output (the answer text). The package has no SDK dependency, so this uses fetch.
// The key is sent only to api.anthropic.com and is never logged or put in an error message.

const URL = 'https://api.anthropic.com/v1/messages';
const MODEL = 'claude-sonnet-5-5';
const TIMEOUT = 120000;

const KEY_SHAPE = /^sk-ant-[A-Za-z0-9_-]{20,300}$/;
const looksLikeKey = (k) => KEY_SHAPE.test(String(k || '').trim());

// "sk-ant-api03-abcdef…WXYZ" → "sk-ant-…WXYZ". Short or odd strings are fully hidden.
function maskSecret(s) {
  const t = String(s || '').trim();
  if (!t) return '';
  if (t.length < 16) return '••••••••';
  return `${t.startsWith('sk-ant-') ? 'sk-ant-' : t.slice(0, 3)}…${t.slice(-4)}`;
}

// Plain-language reasons for the API's error statuses.
function apiError(status, body) {
  if (status === 401 || status === 403) return 'That API key was not accepted. Check that you copied the whole key.';
  if (status === 429) return 'Your Anthropic account is at its usage limit for now. Try again in a minute.';
  if (status === 402 || /credit balance|billing/i.test(String(body))) return 'Your Anthropic account has no credit left. Add credit at console.anthropic.com.';
  if (status >= 500) return 'Anthropic is having trouble right now. Try again shortly.';
  return 'Anthropic could not answer (error ' + status + ').';
}

async function askAnthropic({ key, system = '', user = '', model, fetchImpl = fetch, maxTokens = 2048 } = {}) {
  if (!looksLikeKey(key)) throw new Error('No valid Anthropic API key is saved. Add one in Setup.');
  if (typeof user !== 'string' || !user) throw new Error('Nothing to ask Claude.');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT);
  try {
    const res = await fetchImpl(URL, {
      method: 'POST', signal: ctl.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': String(key).trim(), 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: model || MODEL, max_tokens: maxTokens, system: system.slice(0, 100000), messages: [{ role: 'user', content: user.slice(0, 400000) }] })
    });
    const text = await res.text();
    if (!res.ok) throw new Error(apiError(res.status, text));
    let j;
    try { j = JSON.parse(text); } catch (e) { throw new Error('Anthropic sent an answer that could not be read.', { cause: e }); }
    return (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('Claude took too long to answer.', { cause: e });
    if (e instanceof TypeError) throw new Error('Could not reach Anthropic. Check your internet connection.', { cause: e });
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { askAnthropic, maskSecret, looksLikeKey, apiError, MODEL };
