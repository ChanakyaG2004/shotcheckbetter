// Regenerates README screenshots and the demo GIF from the real app and real model.
// Photos: the licensed website images (see apps/website/README.md) plus the public
// E2E fixtures. Requires `npm run build`, `npm run bundle:model`, one `npm run test:e2e`
// (downloads fixtures), and ffmpeg for the GIF (macOS: sips resizes the PNGs). Output: docs/images/.
import { _electron as electron, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'docs/images');
const sources = [
  ...['couple.jpg', 'details.jpg', 'celebration.jpg'].map(name => path.join(root, 'apps/website/dist/images', name)),
  ...['dog.jpg', 'cats.jpg'].map(name => path.join(root, 'artifacts/semantic-fixtures', name)),
];
for (const file of [...sources, path.join(root, 'build/models/open_clip_model.safetensors')]) {
  if (!existsSync(file)) throw new Error(`Missing ${file}. Run npm run bundle:model and npm run test:e2e first.`);
}
const temp = await mkdtemp(path.join(os.tmpdir(), 'shotcheck-screens-'));
const photos = path.join(temp, 'Smith wedding');
await mkdir(photos, { recursive: true });
await mkdir(output, { recursive: true });
const names = ['forest-portrait.jpg', 'ring-detail.jpg', 'confetti-exit.jpg', 'dog.jpg', 'cats.jpg'];
for (const [index, source] of sources.entries()) await copyFile(source, path.join(photos, names[index]));
const frames = path.join(temp, 'frames');
await mkdir(frames);

async function launch() {
  const app = await electron.launch({
    args: [path.join(root, 'apps/desktop')],
    env: {
      ...process.env, SHOTCHECK_MANAGED_BACKEND: '1', SHOTCHECK_BUILT_RENDERER: '1', HF_HUB_OFFLINE: '1',
      SHOTCHECK_DATA_DIR: path.join(temp, 'state'),
      SHOTCHECK_MODEL_PATH: path.join(root, 'build/models/open_clip_model.safetensors'),
    },
  });
  const page = await app.firstWindow();
  await expect(page.getByTestId('health')).toHaveText('Local engine connected', { timeout: 30000 });
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, photos);
  return { app, page };
}

async function search(page, query, { typing = false } = {}) {
  const box = page.getByLabel('Describe a photo');
  await box.fill('');
  if (typing) await box.pressSequentially(query, { delay: 45 }); else await box.fill(query);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'closest photos' })).toBeVisible({ timeout: 60000 });
}

const pause = (page, ms) => page.waitForTimeout(ms);

// Playwright's recordVideo hangs at launch with this Electron version, so the demo is
// captured as back-to-back screenshots with their real timings.
function startRecording(page) {
  const shots = [];
  let active = true;
  const done = (async () => {
    while (active) {
      const file = path.join(frames, `${String(shots.length).padStart(5, '0')}.jpg`);
      try { await page.screenshot({ path: file, type: 'jpeg', quality: 92 }); } catch { break; }
      shots.push({ file, at: Date.now() });
    }
  })();
  return async () => { active = false; await done; return shots; };
}
const scrollTo = (page, selector) => page.evaluate(s => document.querySelector(s)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), selector);

try {
  // 1. Demo recording: add a library, index it, search, preview, step through results.
  let { app, page } = await launch();
  const stopRecording = startRecording(page);
  await pause(page, 1200);
  await page.getByRole('button', { name: '+ Add Library' }).click();
  await pause(page, 1000);
  await page.getByRole('heading', { name: 'Smith wedding' }).click();
  await pause(page, 800);
  await page.getByRole('button', { name: 'Index photos' }).click();
  await expect(page.getByText('Indexing completed')).toBeVisible({ timeout: 120000 });
  await pause(page, 1500);
  await scrollTo(page, '.search-panel');
  await pause(page, 700);
  await search(page, 'confetti thrown over newlyweds', { typing: true });
  await scrollTo(page, '.search-panel');
  await pause(page, 2500);
  await page.locator('.photo-card').first().dblclick();
  await pause(page, 2000);
  await page.keyboard.press('ArrowRight');
  await pause(page, 1500);
  await page.keyboard.press('ArrowRight');
  await pause(page, 1500);
  await page.getByRole('button', { name: 'Close preview' }).click();
  await pause(page, 800);
  const shots = await stopRecording();
  await app.close();

  // 2. Still screenshots against the already-indexed library.
  ({ app, page } = await launch());
  await page.getByRole('heading', { name: 'Smith wedding' }).click();
  // Warm-up: the first search after launch includes model loading; show a typical timing.
  await search(page, 'a photo');
  await search(page, 'bride and groom in a forest');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(output, 'search-light.png'), fullPage: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await search(page, 'two hands with rings');
  await page.locator('.photo-card').first().dblclick();
  await expect(page.getByRole('dialog').locator('img')).toBeVisible();
  await pause(page, 500);
  await page.screenshot({ path: path.join(output, 'preview-dark.png') });
  await page.getByRole('button', { name: 'Close preview' }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByText(/Currently running on/)).toBeVisible();
  await page.screenshot({ path: path.join(output, 'settings-dark.png') });
  await app.close();

  for (const name of ['search-light.png', 'preview-dark.png', 'settings-dark.png']) {
    execFileSync('/usr/bin/sips', ['-Z', '1600', path.join(output, name)], { stdio: 'ignore' });
  }

  // 3. GIF from the captured frames, each shown for its real duration; 12 fps, 960 px wide.
  const list = shots.map((shot, index) =>
    `file '${shot.file}'\nduration ${(((shots[index + 1]?.at ?? shot.at + 1500) - shot.at) / 1000).toFixed(3)}`);
  const concat = path.join(temp, 'frames.txt');
  await writeFile(concat, `${list.join('\n')}\nfile '${shots.at(-1).file}'\n`);
  const filters = 'fps=12,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle';
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', concat, '-vf', filters, '-loop', '0', path.join(output, 'demo.gif')]);
  console.log(`Screenshots and demo.gif written to ${output}`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
