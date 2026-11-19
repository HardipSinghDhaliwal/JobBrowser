// scripts/dist.js — an unsigned macOS (arm64) build: dist/JobBrowser-darwin-arm64/JobBrowser.app
//
//   npm run dist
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

(async () => {
  const { packager } = await import('@electron/packager');
  const { flipFuses, FuseVersion, FuseV1Options } = await import('@electron/fuses');
  const [appDir] = await packager({
    dir: ROOT,
    out: path.join(ROOT, 'dist'),
    name: 'JobBrowser',
    appBundleId: 'local.jobbrowser.dev',
    platform: 'darwin',
    arch: 'arm64',
    overwrite: true,
    asar: true,
    prune: true,
    ignore: [/^\/tests($|\/)/, /^\/dist($|\/)/, /^\/scripts($|\/)/, /^\/eslint\.config\.js$/, /\.md$/, /^\/\.git/]
  });
  const exe = path.join(appDir, 'JobBrowser.app', 'Contents', 'MacOS', 'JobBrowser');
  await flipFuses(exe, {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: true,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false
  });
  // A stable signature: with a code-signing certificate named "JobBrowser Dev"
  // in your Keychain (Keychain Access → Certificate Assistant → Create a
  // Certificate, type Code Signing), every build is signed with it, so macOS
  // keeps your one "Always Allow" for the app's Keychain entry across builds.
  // Without it the build stays ad-hoc signed and macOS asks again each time.
  const app = path.join(appDir, 'JobBrowser.app');
  const { execFileSync } = require('child_process');
  let identity = null;
  try { identity = /"JobBrowser Dev"/.test(execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' })) ? 'JobBrowser Dev' : null; } catch (_) {}
  if (identity) execFileSync('codesign', ['--force', '--deep', '--sign', identity, app], { stdio: 'inherit' });
  console.log('built ' + path.relative(ROOT, app) + (identity ? ' (signed: JobBrowser Dev; fuses set)' : ' (ad-hoc signed; fuses set)'));
})().catch((e) => { console.error(e.message); process.exit(1); });
