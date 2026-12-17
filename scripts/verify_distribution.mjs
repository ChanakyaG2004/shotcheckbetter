import { execFile, spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');
const release = path.join(root, 'release');
const { version } = JSON.parse(await readFile(path.join(root, 'apps/desktop/package.json'), 'utf8'));
const image = path.join(release, `ShotCheck-${version}-arm64.dmg`);
const zip = path.join(release, `ShotCheck-${version}-arm64.zip`);
const mount = await mkdtemp(path.join(os.tmpdir(), 'shotcheck-dmg-check-'));
let mounted = false;

try {
  await execute('/usr/bin/hdiutil', ['verify', image]);
  await execute('/usr/bin/unzip', ['-tq', zip], { maxBuffer: 2_000_000 });
  await execute('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, image]);
  mounted = true;
  const bundle = path.join(mount, 'ShotCheck.app');
  await execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
  await access(path.join(bundle, 'Contents/Resources/models/open_clip_model.safetensors'));
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'scripts/e2e.mjs')], {
      cwd: root, stdio: 'inherit',
      env: { ...process.env, SHOTCHECK_TEST_EXECUTABLE: path.join(bundle, 'Contents/MacOS/ShotCheck') },
    });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`Mounted-app E2E exited with ${code}`)));
  });
  const checksums = [];
  for (const filename of [image, zip]) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(filename)) hash.update(chunk);
    checksums.push(`${hash.digest('hex')}  ${path.basename(filename)}`);
  }
  await writeFile(path.join(release, 'SHA256SUMS'), `${checksums.join('\n')}\n`);
  console.log('PASS: DMG checksum, ZIP integrity, app signature, bundled offline model, and E2E from a read-only mounted DMG.');
} finally {
  if (mounted) await execute('/usr/bin/hdiutil', ['detach', mount]);
  await rm(mount, { recursive: true, force: true });
}
