import { execFile } from 'node:child_process';
import { mkdir, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');

export async function publishApplication(source) {
  const cache = path.join(os.homedir(), 'Library/Caches/ShotCheck/builds/mac-arm64/ShotCheck.app');
  const shortcut = path.join(root, 'release/mac-arm64/ShotCheck.app');
  await mkdir(path.dirname(cache), { recursive: true });
  if (await realpath(source) !== cache) {
    await rm(cache, { recursive: true, force: true });
    await execute('/usr/bin/ditto', ['--noextattr', '--norsrc', source, cache]);
  }
  // File Provider may follow a .app symlink from a synced checkout and attach
  // its metadata to the target as well. Publish installers there, not app links.
  await rm(shortcut, { recursive: true, force: true });
  await execute('/usr/bin/xattr', ['-cr', cache]);
  await execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', cache]);
  console.log(`Verified application: ${cache}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Supply the path to the generated ShotCheck.app');
  await publishApplication(path.resolve(process.argv[2]));
}
