import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { publishApplication } from './publish_application.mjs';

const root = path.resolve(import.meta.dirname, '..');
const staging = await mkdtemp(path.join(os.tmpdir(), 'shotcheck-package-'));
const release = path.join(root, 'release');

function run(command, args, cwd = root) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)));
  });
}

try {
  // Desktop/Documents can be synced by macOS File Provider, which may restore
  // FinderInfo while codesign is running. Sign and archive outside that tree.
  await run(process.execPath, [
    path.join(root, 'node_modules/electron-builder/cli.js'),
    '--mac', '--arm64', `-c.directories.output=${staging}`,
  ], path.join(root, 'apps/desktop'));
  await mkdir(release, { recursive: true });
  for (const entry of await readdir(staging, { withFileTypes: true })) {
    if (entry.isFile()) await copyFile(path.join(staging, entry.name), path.join(release, entry.name));
  }
  await publishApplication(path.join(staging, 'mac-arm64/ShotCheck.app'));
  console.log(`ShotCheck application and installers are in ${release}`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
