// scripts/dist.js — an unsigned macOS (arm64) build: dist/JobBrowser-darwin-arm64/JobBrowser.app
//
//   npm run dist
//
// Not code-signed or notarized: macOS will ask before the first launch
// (right-click → Open). The Keychain entry safeStorage creates is tied to
// the build's signature, so a later signed build asks for Keychain access
// once.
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
  console.log('built ' + path.relative(ROOT, path.join(appDir, 'JobBrowser.app')) + ' (unsigned; fuses set)');
})().catch((e) => { console.error(e.message); process.exit(1); });
