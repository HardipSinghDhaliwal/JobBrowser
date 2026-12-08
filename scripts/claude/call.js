// call.js — call one JobBrowser agent tool from a script, the way Claude Code does over MCP.
//   const call = require('./call'); await call('list_tabs');
// The access key is read from Claude Code's own config (~/.claude.json, the `jobbrowser` MCP
// server's Authorization header), so it never lives in this repo. JOBBROWSER_KEY overrides it.

const fs = require('fs');
const os = require('os');
const path = require('path');

function key() {
  if (process.env.JOBBROWSER_KEY) return process.env.JOBBROWSER_KEY;
  const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8'));
  const servers = [cfg.mcpServers || {}, ...Object.values(cfg.projects || {}).map(p => p.mcpServers || {})];
  const s = servers.map(m => m.jobbrowser).find(Boolean);
  const h = s && s.headers && s.headers.Authorization;
  if (!h) throw new Error('No jobbrowser MCP server in ~/.claude.json: use JobBrowser → Claude → Copy Claude Code Setup Command.');
  return h.replace(/^Bearer\s+/i, '');
}

let id = 1;
module.exports = async (name, args = {}) => {
  const r = await fetch('http://127.0.0.1:47615/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + key() },
    body: JSON.stringify({ jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } })
  });
  const t = await r.text();
  const j = JSON.parse(t.startsWith('{') ? t : t.split('data: ').pop());
  const text = (j.result.content || []).map(c => c.text || '').join('\n');
  if (j.result.isError) throw new Error(text);
  return text;
};
