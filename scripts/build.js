'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const VERSION = require(path.join(ROOT, 'package.json')).version;
const ELECTRON_VERSION = '44.7.0';

function runPowerShell(command) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (result.status !== 0) throw new Error('PowerShell command failed');
}

async function main() {
  const cacheDir = path.join(ROOT, '.cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  const zipName = `electron-v${ELECTRON_VERSION}-win32-x64.zip`;
  const electronZip = path.join(cacheDir, zipName);
  if (!fs.existsSync(electronZip)) {
    const dist = path.join(ROOT, 'node_modules', 'electron', 'dist');
    if (!fs.existsSync(path.join(dist, 'electron.exe'))) {
      throw new Error('Electron runtime is missing. Run "npm install" and install.js first.');
    }
    console.log('Creating local Electron archive...');
    runPowerShell(
      `Compress-Archive -Path '${dist}\\*' -DestinationPath '${electronZip}' -CompressionLevel Optimal -Force`
    );
  }

  const { packager } = await import('@electron/packager');
  const outDir = process.env.MUSE_SWITCHER_BUILD_OUT
    ? path.resolve(process.env.MUSE_SWITCHER_BUILD_OUT)
    : path.join(ROOT, 'dist');
  fs.mkdirSync(outDir, { recursive: true });
  console.log('Packaging MuseSwitcher...');
  const appPaths = await packager({
    dir: ROOT,
    out: outDir,
    name: 'MuseSwitcher',
    executableName: 'MuseSwitcher',
    appVersion: VERSION,
    platform: 'win32',
    arch: 'x64',
    electronVersion: ELECTRON_VERSION,
    electronZipDir: cacheDir,
    icon: path.join(ROOT, 'src', 'assets', 'icon.ico'),
    asar: true,
    overwrite: true,
    prune: true,
    appCopyright: 'Copyright © 2026 Muse Switcher',
    win32metadata: {
      CompanyName: 'Muse Switcher',
      FileDescription: 'Muse 切号台 · 创作工坊',
      ProductName: 'Muse 切号台',
      OriginalFilename: 'MuseSwitcher.exe',
      InternalName: 'MuseSwitcher',
      'requested-execution-level': 'asInvoker',
    },
    ignore: [
      /^\/-/,
      /^\/dist($|\/)/,
      /^\/docs($|\/)/,
      /^\/tests($|\/)/,
      /^\/scripts($|\/)/,
      /^\/\.cache($|\/)/,
      /^\/\.[^/]+($|\/)/,
      /^\/\.e2e/,
      /^\/\.probe/,
      /^\/\.ui/,
      /^\/\.env/,
      /^\/\.git($|\/)/,
      /^\/electron-.*\.log$/,
      /^\/README\.md$/,
      /^\/THIRD_PARTY_NOTICES\.md$/,
      /^\/使用说明\.txt$/,
    ],
  });

  if (!appPaths || !appPaths.length) throw new Error('Packager returned no output');
  const outputDir = appPaths[0];
  for (const file of ['README.md', 'THIRD_PARTY_NOTICES.md', '使用说明.txt']) {
    fs.copyFileSync(path.join(ROOT, file), path.join(outputDir, file));
  }
  fs.copyFileSync(path.join(ROOT, 'src', 'assets', 'icon.ico'), path.join(outputDir, 'MuseSwitcher.ico'));
  const tools=path.join(outputDir,'resources','tools');
  const cutter=require('../src/lib/edit-media');
  const ffmpegExe=cutter.compiler();
  await cutter.verifyTool(ffmpegExe);
  fs.mkdirSync(tools,{recursive:true});
  fs.copyFileSync(ffmpegExe,path.join(tools,'ffmpeg.exe'));
  require('./build-cli')(outputDir);
  console.log('Packaged:', outputDir);
  if (process.argv.includes('--dir')) return;

  const zipPath = path.join(outDir, `MuseSwitcher-${VERSION}-win32-x64.zip`);
  try { fs.rmSync(zipPath, { force: true }); } catch {}
  console.log('Creating release zip...');
  runPowerShell(
    `Compress-Archive -Path '${outputDir}' -DestinationPath '${zipPath}' -CompressionLevel Optimal -Force`
  );
  const exe = path.join(outputDir, 'MuseSwitcher.exe');
  console.log('EXE:', exe, fs.existsSync(exe) ? `(${Math.round(fs.statSync(exe).size / 1024 / 1024)} MB)` : '(missing)');
  console.log('ZIP:', zipPath, fs.existsSync(zipPath) ? `(${Math.round(fs.statSync(zipPath).size / 1024 / 1024)} MB)` : '(missing)');
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
