// Measures Develop performance on real camera RAW files in the real app (GPU, backend, model).
// Put RAW files in build/raw-samples/ (e.g. CC0 samples from raw.pixls.us). Results are
// printed and written to artifacts/develop-measurements.json; screenshots to artifacts/.
import { _electron as electron, expect } from '@playwright/test';
import { copyFile, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const samples = path.join(root, 'build/raw-samples');
const files = (await readdir(samples)).filter(f => /\.(arw|nef|cr3|cr2|dng|raf|orf|rw2)$/i.test(f)).sort();
if (!files.length) throw new Error(`Put camera RAW files in ${samples} first.`);
const temp = await mkdtemp(path.join(os.tmpdir(), 'shotcheck-measure-'));
const photos = path.join(temp, 'RAW samples');
await mkdir(photos);
for (const file of files) await copyFile(path.join(samples, file), path.join(photos, file));
await mkdir(path.join(root, 'artifacts'), { recursive: true });

const app = await electron.launch({
  args: [path.join(root, 'apps/desktop')],
  env: { ...process.env, SHOTCHECK_MANAGED_BACKEND: '1', SHOTCHECK_BUILT_RENDERER: '1', HF_HUB_OFFLINE: '1',
    SHOTCHECK_DATA_DIR: path.join(temp, 'state'), SHOTCHECK_MODEL_PATH: path.join(root, 'build/models/open_clip_model.safetensors') },
});
const results = [];
try {
  const page = await app.firstWindow();
  page.on('pageerror', e => console.log('  [pageerror]', e.message));
  await expect(page.getByTestId('health')).toHaveText('Local engine connected', { timeout: 30000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1600, 1000));
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, photos);
  await page.getByRole('button', { name: '+ Add Library' }).click();
  await page.getByRole('heading', { name: 'RAW samples' }).click();
  let started = Date.now();
  await page.getByRole('button', { name: 'Index photos' }).click();
  await expect(page.getByText('Indexing completed')).toBeVisible({ timeout: 600000 });
  const indexing = (Date.now() - started) / 1000;

  for (const file of files) {
    const row = { file, megapixels: null, indexing_seconds_all_files: indexing };
    await page.locator('.photo-card', { hasText: new RegExp(`^${file.replace('.', '\\.')}`) }).dblclick();
    row.megapixels = await page.locator('.photo-detail .detail-footer p').first().textContent();
    started = Date.now();
    await page.getByRole('dialog').getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.locator('.history button.current')).toHaveText('Original', { timeout: 120000 });
    // Ready = the RAW is decoded and the first frame drawn (the loading message is gone).
    await page.waitForFunction(() => !document.querySelector('.develop-loading') && document.querySelector('.histogram svg'), null, { timeout: 120000, polling: 50 });
    row.develop_ready_seconds = (Date.now() - started) / 1000;
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(root, 'artifacts', `measure-${file}.png`) });

    // Slider latency: input event → frame presented (two animation frames), averaged.
    row.slider_ms = await page.evaluate(async () => {
      const input = document.querySelector('#slider-exposure');
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const times = [];
      for (let i = 0; i < 40; i++) {
        const t = performance.now();
        set.call(input, String((i % 20) / 10 - 1));
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await frame();
        times.push(performance.now() - t);
      }
      times.sort((a, b) => a - b);
      return { median: Math.round(times[20] * 10) / 10, p90: Math.round(times[36] * 10) / 10 };
    });
    await page.locator('#slider-exposure').fill('0');

    started = Date.now();
    await page.getByLabel('Zoom').selectOption('1');
    // Wait for the full-resolution load to start (it may be instant for small files), then finish.
    await page.locator('.toolbar-status', { hasText: 'Loading full resolution' }).waitFor({ timeout: 5000 }).catch(() => {});
    await page.waitForFunction(() => !document.querySelector('.toolbar-status'), null, { timeout: 180000 });
    row.full_resolution_seconds = (Date.now() - started) / 1000;
    row.slider_at_100pct_ms = await page.evaluate(async () => {
      const input = document.querySelector('#slider-shadows');
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const times = [];
      for (let i = 0; i < 30; i++) { const t = performance.now(); set.call(input, String(i * 3)); input.dispatchEvent(new Event('input', { bubbles: true })); await frame(); times.push(performance.now() - t); }
      times.sort((a, b) => a - b);
      return { median: Math.round(times[15] * 10) / 10, p90: Math.round(times[27] * 10) / 10 };
    });
    await page.screenshot({ path: path.join(root, 'artifacts', `measure-${file}-100.png`) });
    await page.getByLabel('Zoom').selectOption('fit');

    for (const format of ['jpeg', 'tiff16']) {
      await page.locator('.export-form select').first().selectOption(format);
      const out = path.join(temp, `${file}.${format === 'jpeg' ? 'jpg' : 'tif'}`);
      await app.evaluate(({ dialog }, target) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: target }); }, out);
      started = Date.now();
      await page.getByRole('button', { name: 'Export photo' }).click();
      await expect(page.locator('.export-status')).toContainText(path.basename(out), { timeout: 300000 });
      row[`export_${format}_seconds`] = (Date.now() - started) / 1000;
      row[`export_${format}_mb`] = Math.round((await stat(out)).size / 1e5) / 10;
    }
    await page.locator('.export-form select').first().selectOption('jpeg');
    results.push(row);
    console.log(JSON.stringify(row));
    await page.getByRole('button', { name: '← Library' }).click();
  }
} finally {
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
await writeFile(path.join(root, 'artifacts/develop-measurements.json'), JSON.stringify(results, null, 2));
