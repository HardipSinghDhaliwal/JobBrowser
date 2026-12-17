// scripts/dist.js — builds to share:
//
//   npm run dist        macOS (Apple silicon): dist/JobBrowser-darwin-arm64/JobBrowser.app
//   npm run dist:win    Windows (64-bit):      dist/JobBrowser-win32-x64.zip  (JobBrowser.exe inside)
//   … -- --out=DIR      build into DIR instead of dist/
//
// Windows: not code-signed, so SmartScreen asks once ("More info" → "Run
// anyway"). Saved data is encrypted with Windows' own per-user key (DPAPI).
//
// Not notarized: macOS will ask before the first launch (right-click →
// Open). Signed with the "JobBrowser Dev" certificate when you have one (see
// below); otherwise ad-hoc, and the Keychain prompt returns on every build.
//
// Electron fuses are switched for the packaged app: it cannot be run as a
// plain node process, ignores NODE_OPTIONS and --inspect, loads its code only
// from the app archive and checks that archive's integrity, and encrypts
// its cookies.

const path = require('path');
const ROOT = path.join(__dirname, '..');

const WIN = process.argv.includes('--win');
// --out=DIR builds somewhere else (a release build while the app in dist/ is open).
const OUT = (process.argv.find(a => a.startsWith('--out=')) || '').slice(6) || path.join(ROOT, 'dist');

const FUSES = (FuseV1Options) => ({
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false
});

(async () => {
  const { packager } = await import('@electron/packager');
  const { flipFuses, FuseVersion, FuseV1Options } = await import('@electron/fuses');
  const { execFileSync } = require('child_process');
  const [appDir] = await packager({
    dir: ROOT,
    out: OUT,
    name: 'JobBrowser',
    appBundleId: 'local.jobbrowser.dev',
    // Without this, macOS refuses the microphone to the packaged app (Talk to Autopilot's mic button).
    ...(WIN ? {} : { extendInfo: { NSMicrophoneUsageDescription: 'JobBrowser uses the microphone only when you hold the mic button to talk to Autopilot.' } }),
    platform: WIN ? 'win32' : 'darwin',
    arch: WIN ? 'x64' : 'arm64',
    overwrite: true,
    asar: true,
    prune: true,
    ...(WIN ? { win32metadata: { CompanyName: 'JobBrowser', ProductName: 'JobBrowser', FileDescription: 'JobBrowser' } } : {}),
    ignore: [/^\/tests($|\/)/, /^\/dist[^/]*($|\/)/, /^\/docs($|\/)/, /^\/scripts($|\/)/, /^\/eslint\.config\.js$/, /\.md$/, /^\/\.git/]
  });

  if (WIN) {
    await flipFuses(path.join(appDir, 'JobBrowser.exe'), { version: FuseVersion.V1, ...FUSES(FuseV1Options) });
    const zip = appDir + '.zip';
    require('fs').rmSync(zip, { force: true });
    execFileSync('zip', ['-qry', path.basename(zip), path.basename(appDir)], { cwd: path.dirname(appDir), stdio: 'inherit' });
    console.log('built ' + zip + ' (unsigned; fuses set)');
    return;
  }

  const exe = path.join(appDir, 'JobBrowser.app', 'Contents', 'MacOS', 'JobBrowser');
  await flipFuses(exe, { version: FuseVersion.V1, resetAdHocDarwinSignature: true, ...FUSES(FuseV1Options) });
  // A stable signature: with a code-signing certificate named "JobBrowser Dev"
  // in your Keychain (Keychain Access → Certificate Assistant → Create a
  // Certificate, type Code Signing), every build is signed with it, so macOS
  // keeps your one "Always Allow" for the app's Keychain entry across builds.
  // Without it the build stays ad-hoc signed and macOS asks again each time.
  const app = path.join(appDir, 'JobBrowser.app');
  let identity = null;
  try { identity = /"JobBrowser Dev"/.test(execFileSync('security', ['find-identity', '-p', 'codesigning'], { encoding: 'utf8' })) ? 'JobBrowser Dev' : null; } catch (_) {}
  if (identity) execFileSync('codesign', ['--force', '--deep', '--sign', identity, app], { stdio: 'inherit' });
  if (identity) {
    // The Keychain's "Always Allow" is tied to this designated requirement (bundle id + the certificate): it must read the same on every build.
    const dr = execFileSync('codesign', ['-d', '-r-', app], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    console.log(dr.split('\n').pop());
  } else console.warn('WARNING: no "JobBrowser Dev" certificate: ad-hoc signed, so macOS may deny the saved logins\' Keychain key and sign you out of every site.');
  console.log('built ' + app + (identity ? ' (signed: JobBrowser Dev; fuses set)' : ' (ad-hoc signed; fuses set)'));
})().catch((e) => { console.error(e.message); process.exit(1); });
