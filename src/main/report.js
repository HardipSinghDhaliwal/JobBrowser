// report.js — a problem report the person can read before it goes anywhere.
//
//   build()    sections of redacted text (and the screenshot) for one job, or
//              for the whole run: exactly what the preview shows and the zip holds
//   zip()      a .zip of those sections (stored in memory, no dependencies)
//   mailto()   a prefilled message with a short summary; the zip is attached by hand
//
// Nothing is uploaded and nothing here touches the network: the zip is written
// to the Downloads folder and the person sends it themselves.

const zlib = require('zlib');
const { redact } = require('./diag');

const DEV_EMAIL = 'zaxddrd@gmail.com';
const TEXT_CAP = 20 * 1024;

const stamp = (t) => new Date(t).toISOString().slice(11, 19);

// env: { version, os }  job: the job row or null  logs: [{ t, text, level }]
// page: { text, shot (base64 jpeg) }  errors: [{ t, text }]  status: the runner's state
function build({ env, job, logs = [], page = {}, errors = [], status = {}, why = '', known = {} }) {
  const R = (s) => redact(s, known, { mailbox: true });
  const sections = [];
  const add = (id, title, text) => sections.push({ id, title, text, bytes: Buffer.byteLength(text) });
  add('summary', 'Summary', R([
    `JobBrowser ${env.version} on ${env.os}`,
    job ? `Job: ${job.title || '(no title)'}${job.company ? ' at ' + job.company : ''} (${job.ats || 'unknown site'})` : 'Whole Autopilot run (no single job)',
    job && job.url ? `URL: ${job.url}` : '',
    job ? `Autopilot status: ${job.status}` : '',
    why ? `Why it is stuck: ${why}` : '',
    `Filler status: ${status.status || 'idle'}${status.message ? ' · ' + status.message : ''}`
  ].filter(Boolean).join('\n')));
  add('steps', 'Step log', R(logs.map(l => `${stamp(l.t)} ${l.level ? `[${l.level}] ` : ''}${l.text}`).join('\n') || '(no steps recorded)'));
  add('page', 'Last page text (visible text, up to 20 KB)', R(String(page.text || '(not captured)').slice(0, TEXT_CAP)));
  add('errors', 'Recent errors', R(errors.map(e => `${stamp(e.t)} ${e.text}`).join('\n') || '(none)'));
  if (page.shot) sections.push({ id: 'shot', title: 'Screenshot of the page (the page itself, as it looked; it may show personal data)', image: page.shot, bytes: Math.floor(page.shot.length * 3 / 4) });
  return sections;
}

// A short, redacted summary for the mail body (never the log or page text).
const summaryOf = (sections) => (sections.find(s => s.id === 'summary') || { text: '' }).text;

function mailto(sections, zipPath) {
  const body = [
    'Hi, JobBrowser Autopilot got stuck. Summary:', '', summaryOf(sections), '',
    zipPath ? `I saved the full report here and will attach it: ${zipPath}` : 'I will attach the saved report (.zip) to this email.',
    '', '(Please attach the zip file before sending.)'
  ].join('\n');
  return `mailto:${DEV_EMAIL}?subject=${encodeURIComponent('JobBrowser Autopilot problem report')}&body=${encodeURIComponent(body)}`;
}

// ── a small zip writer ──────────────────────────────────────────────────
const TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

function zip(files, when = new Date()) {
  const dosTime = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const dosDate = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name), raw = Buffer.from(f.data), body = zlib.deflateRawSync(raw), crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x0800, 8); cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(dosTime, 12); cd.writeUInt16LE(dosDate, 14); cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(body.length, 20); cd.writeUInt32LE(raw.length, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
    parts.push(local, name, body);
    central.push(cd, name);
    offset += 30 + name.length + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}

// The files of a report: one text file per text section, the screenshot as a JPEG.
function filesOf(sections) {
  return sections.map(s => (s.image ? { name: 'screenshot.jpg', data: Buffer.from(s.image, 'base64') } : { name: `${s.id}.txt`, data: s.text }));
}

module.exports = { build, zip, crc32, mailto, summaryOf, filesOf, DEV_EMAIL, TEXT_CAP };
