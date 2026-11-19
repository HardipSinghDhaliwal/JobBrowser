// scripts/sync.js — copy the shared code into vendor/.
//
//   npm run sync     vendor/extension ← the extension repo ($JAF_EXTENSION,
//                    default ~/Downloads/job-application-filler-1)
//                    vendor/jaf-core  ← the jaf-core repo ($JAF_CORE,
//                    default ~/Desktop/jaf-core)
//   npm run check    the copies match their manifests, and the engine the
//                    extension carries is the same one JobBrowser uses
//
// JobBrowser runs the extension's own files; edit them in their repos, then
// sync. A hand edit under vendor/ fails the check.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const VENDOR = path.join(ROOT, 'vendor');
const SKIP = new Set(['.git', 'node_modules', 'tests', 'docs', 'scripts', 'tmp', '.DS_Store']);
const SKIP_FILES = /^(package(-lock)?\.json|eslint\.config\.js|.*\.md|.*\.bundle|.*\.txt|schema\.sql|\.gitignore|\.env.*)$/;
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function walk(dir, base = dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, base, out);
    else if (!SKIP_FILES.test(name)) out.push(path.relative(base, p));
  }
  return out;
}
function commitOf(dir) {
  try {
    const c = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }).trim() !== '';
    return c + (dirty ? '+uncommitted' : '');
  } catch (_) { return 'unknown'; }
}

function copyTree(name, src, files) {
  const dest = path.join(VENDOR, name);
  fs.rmSync(dest, { recursive: true, force: true });
  const hashes = {};
  for (const rel of files) {
    const buf = fs.readFileSync(path.join(src, rel));
    fs.mkdirSync(path.dirname(path.join(dest, rel)), { recursive: true });
    fs.writeFileSync(path.join(dest, rel), buf);
    hashes[rel.split(path.sep).join('/')] = sha(buf);
  }
  fs.writeFileSync(path.join(VENDOR, `${name}.manifest.json`), JSON.stringify({ source: src, commit: commitOf(src), files: hashes }, null, 1) + '\n');
  console.log(`vendor/${name} ← ${src} (${files.length} files, ${commitOf(src).slice(0, 8)})`);
}

function sync() {
  const ext = process.env.JAF_EXTENSION || path.join(os.homedir(), 'Downloads', 'job-application-filler-1');
  const core = process.env.JAF_CORE || path.join(os.homedir(), 'Desktop', 'jaf-core');
  if (!fs.existsSync(path.join(ext, 'manifest.json'))) throw new Error('extension not found at ' + ext + ' (set JAF_EXTENSION)');
  if (!fs.existsSync(path.join(core, 'src', 'fill.js'))) throw new Error('jaf-core not found at ' + core + ' (set JAF_CORE)');
  copyTree('extension', ext, walk(ext));
  copyTree('jaf-core', path.join(core, 'src'), fs.readdirSync(path.join(core, 'src')).filter(f => f.endsWith('.js')));
}

function verify() {
  const problems = [];
  for (const name of ['extension', 'jaf-core']) {
    const mf = path.join(VENDOR, `${name}.manifest.json`);
    if (!fs.existsSync(mf)) { problems.push(`vendor/${name}.manifest.json missing: run npm run sync`); continue; }
    const { files } = JSON.parse(fs.readFileSync(mf, 'utf8'));
    for (const [rel, h] of Object.entries(files)) {
      const p = path.join(VENDOR, name, rel);
      if (!fs.existsSync(p)) problems.push(`vendor/${name}/${rel} missing`);
      else if (sha(fs.readFileSync(p)) !== h) problems.push(`vendor/${name}/${rel} was edited (edit the source repo, then npm run sync)`);
    }
  }
  // One engine: the extension's copy and JobBrowser's are the same files.
  const extCore = path.join(VENDOR, 'extension', 'vendor', 'jaf-core');
  if (fs.existsSync(extCore)) {
    for (const f of fs.readdirSync(extCore).filter(x => x.endsWith('.js'))) {
      const mine = path.join(VENDOR, 'jaf-core', f);
      if (!fs.existsSync(mine) || sha(fs.readFileSync(mine)) !== sha(fs.readFileSync(path.join(extCore, f)))) {
        problems.push(`jaf-core/${f}: the extension ships a different engine version than JobBrowser (sync the extension, then npm run sync)`);
      }
    }
  }
  return problems;
}

if (require.main === module) {
  if (process.argv.includes('--verify')) {
    const p = verify();
    if (p.length) { console.error(p.join('\n') + `\n✖ ${p.length} problem(s)`); process.exit(1); }
    console.log('✔ vendor/extension and vendor/jaf-core match their manifests; one engine version');
  } else sync();
}

module.exports = { verify, sync };
