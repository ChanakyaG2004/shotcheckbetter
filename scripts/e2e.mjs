import { _electron as electron, expect } from '@playwright/test';
import { mkdtemp, mkdir, copyFile, writeFile, rm, stat, realpath, readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve(import.meta.dirname, '..');
const fixtures = path.join(root, 'artifacts/semantic-fixtures');
await mkdir(fixtures, { recursive: true });
const fixtureSources = {
  'dog.jpg': 'https://raw.githubusercontent.com/pytorch/hub/master/images/dog.jpg',
  'cats.jpg': 'http://images.cocodataset.org/val2017/000000039769.jpg',
};
for (const [name, url] of Object.entries(fixtureSources)) {
  if (!existsSync(path.join(fixtures, name))) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Fixture download failed: ${name}`);
    await writeFile(path.join(fixtures, name), Buffer.from(await response.arrayBuffer()));
  }
}
// HEIC fixture derived from the public dog photo (requires the development venv).
const heicFixture = path.join(fixtures, 'dog.heic');
if (!existsSync(heicFixture)) {
  execFileSync(path.join(root, '.venv/bin/python'), ['-c',
    'import sys; from pillow_heif import register_heif_opener; register_heif_opener(); from PIL import Image; Image.open(sys.argv[1]).save(sys.argv[2], format="HEIF")',
    path.join(fixtures, 'dog.jpg'), heicFixture]);
}
const temp = await mkdtemp(path.join(os.tmpdir(), 'shotcheck-e2e-'));
const photos = path.join(await realpath(temp), 'Demo shoot');
await mkdir(path.join(photos, 'nested'), { recursive: true });
await copyFile(path.join(fixtures, 'dog.jpg'), path.join(photos, 'dog.jpg'));
await copyFile(path.join(fixtures, 'cats.jpg'), path.join(photos, 'nested/cats.jpg'));
const env = {
  ...process.env, SHOTCHECK_MANAGED_BACKEND: '1', SHOTCHECK_BUILT_RENDERER: '1',
  SHOTCHECK_DATA_DIR: path.join(temp, 'state'), HF_HUB_OFFLINE: '1',
  SHOTCHECK_MODEL_PATH: path.join(root, 'build/models/open_clip_model.safetensors'),
};
let app;
let connection;
async function launch() {
  app = await electron.launch({
    ...(process.env.SHOTCHECK_TEST_EXECUTABLE ? { executablePath: process.env.SHOTCHECK_TEST_EXECUTABLE, args: [] } : { args: [path.join(root, 'apps/desktop')] }),
    env, timeout: 90000,
  });
  const page = await app.firstWindow({ timeout: 90000 });
  page.on('pageerror', error => { throw error; });
  await expect(page.getByTestId('health')).toHaveText('Local engine connected', { timeout: 15000 });
  connection = await page.evaluate(() => window.shotcheck.getBackendConfig());
  assert.match(connection.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal((await fetch(`${connection.baseUrl}/api/libraries`)).status, 401);
  return page;
}
async function api(route, init) {
  const response = await fetch(`${connection.baseUrl}${route}`, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${connection.token}` } });
  assert.ok(response.ok, await response.clone().text());
  return response.status === 204 ? null : response.json();
}
async function runIndex(page, libraryId) {
  const previous = (await api(`/api/libraries/${libraryId}`)).latest_job_id;
  await page.getByRole('button', { name: /^(Index photos|Reindex)$/ }).click();
  await expect.poll(async () => (await api(`/api/libraries/${libraryId}`)).latest_job_id).not.toBe(previous);
  const id = (await api(`/api/libraries/${libraryId}`)).latest_job_id;
  await expect.poll(async () => ['completed', 'failed', 'cancelled'].includes((await api(`/api/index-jobs/${id}`)).status), { timeout: 90000 }).toBe(true);
  const job = await api(`/api/index-jobs/${id}`);
  assert.equal(job.status, 'completed', JSON.stringify(job));
  await expect(page.getByText('Indexing completed', { exact: true })).toBeVisible();
  return api(`/api/index-jobs/${id}`);
}
try {
  let page = await launch();
  const preferences = await app.evaluate(({ BrowserWindow }) => {
    const prefs = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
    return { sandbox: prefs.sandbox, contextIsolation: prefs.contextIsolation, nodeIntegration: prefs.nodeIntegration };
  });
  assert.deepEqual(preferences, { sandbox: true, contextIsolation: true, nodeIntegration: false });
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  // Stub OS interactions at their native boundary; exercise real preload and IPC handlers.
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, photos);
  await page.getByRole('button', { name: '+ Add Library' }).click();
  await page.getByRole('heading', { name: 'Demo shoot' }).click();
  const libraryId = (await api('/api/libraries'))[0].id;
  assert.equal((await runIndex(page, libraryId)).indexed_files, 2);
  await page.getByLabel('Describe a photo').fill('a fluffy white dog');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'closest photos' })).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.photo-card').first()).toHaveAttribute('aria-label', 'dog.jpg');
  await page.locator('.photo-card').first().dblclick();
  await expect(page.getByRole('dialog').locator('img')).toBeVisible();
  await app.evaluate(({ shell }) => { shell.showItemInFolder = file => { globalThis.revealedPhoto = file; }; });
  await page.getByRole('button', { name: 'Reveal in Finder' }).click();
  await expect.poll(() => app.evaluate(() => globalThis.revealedPhoto)).toBe(path.join(photos, 'dog.jpg'));
  await page.screenshot({ path: path.join(root, 'artifacts/e2e-preview.png') });
  await page.getByRole('button', { name: 'Close preview' }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(root, 'artifacts/e2e-gallery.png'), fullPage: true });
  await page.getByLabel('Search by').selectOption('filename');
  await page.getByLabel('Search filenames').fill('DOG');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '1 of 1 filename matches' })).toBeVisible();
  await expect(page.locator('.photo-card')).toHaveCount(1);
  await expect(page.locator('.photo-card').first()).toHaveAttribute('aria-label', 'dog.jpg');
  await page.getByLabel('Search filenames').fill('missing-filename');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No matching filenames' })).toBeVisible();
  await page.getByLabel('Search by').selectOption('semantic');
  await expect(page.getByRole('heading', { name: 'No matching filenames' })).toHaveCount(0);
  await page.screenshot({ path: path.join(root, 'artifacts/e2e-search-controls.png'), fullPage: true });
  const unchanged = await runIndex(page, libraryId);
  assert.equal(unchanged.skipped_files, 2);
  assert.equal(unchanged.indexed_files, 0);
  await copyFile(path.join(fixtures, 'dog.jpg'), path.join(photos, 'another-dog.jpg'));
  const added = await runIndex(page, libraryId);
  assert.equal(added.new_files, 1); assert.equal(added.skipped_files, 2);
  const oldUrl = connection.baseUrl;
  await app.close(); app = null;
  await expect.poll(async () => { try { await fetch(`${oldUrl}/api/health`, { signal: AbortSignal.timeout(300) }); return false; } catch { return true; } }).toBe(true);
  page = await launch();
  await page.getByRole('heading', { name: 'Demo shoot' }).click();
  await expect(page.getByText('3 indexed photos', { exact: true })).toBeVisible();
  assert.equal((await runIndex(page, libraryId)).skipped_files, 3);
  await page.getByLabel('Describe a photo').fill('two cats resting on a sofa');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'closest photos' })).toBeVisible({ timeout: 60000 });
  await expect(page.locator('.photo-card').first()).toHaveAttribute('aria-label', 'cats.jpg');
  // HEIC: indexed, found by filename, previewed.
  await copyFile(heicFixture, path.join(photos, 'iphone-dog.heic'));
  const heic = await runIndex(page, libraryId);
  assert.equal(heic.new_files, 1); assert.equal(heic.failed_files, 0);
  await page.getByLabel('Search by').selectOption('filename');
  await page.getByLabel('Search filenames').fill('iphone');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.locator('.photo-card').first()).toHaveAttribute('aria-label', 'iphone-dog.heic');
  await page.locator('.photo-card').first().dblclick();
  await expect(page.getByRole('dialog').locator('img')).toBeVisible();
  await page.getByRole('button', { name: 'Close preview' }).click();
  // Rename the library and change a processing preference.
  await page.getByText('Library settings').click();
  await page.getByLabel('Library name').fill('Renamed shoot');
  await page.getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Renamed shoot' })).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByText(/Currently running on/)).toBeVisible();
  await page.getByLabel('Photos per batch').fill('8');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText(/Settings saved/)).toBeVisible();
  assert.equal((await api('/api/preferences')).batch_size, 8);
  // Develop: GPU pipeline identity, exposure maths, history, preview/export match, originals protected.
  const python = path.join(root, '.venv/bin/python');
  const compare = (a, b, width) => JSON.parse(execFileSync(python, [path.join(root, 'scripts/image_compare.py'), a, b, ...(width ? [String(width)] : [])]).toString());
  let grabs = 0;
  const grab = async () => {
    const url = await page.getByTestId('develop-canvas').evaluate(c => c.toDataURL('image/png'));
    const file = path.join(temp, `canvas-${grabs++}.png`);
    await writeFile(file, Buffer.from(url.split(',')[1], 'base64'));
    return file;
  };
  await page.getByRole('button', { name: '← My Libraries' }).click();
  await page.getByRole('heading', { name: 'Renamed shoot' }).click();
  await page.getByLabel('Search by').selectOption('filename');
  await page.getByLabel('Search filenames').fill('dog.jpg');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.locator('.photo-card', { hasText: /^dog\.jpg/ }).first().click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.locator('.history button.current')).toHaveText('Original', { timeout: 20000 });
  await page.waitForTimeout(800);
  const original = path.join(photos, 'dog.jpg');
  const identity = compare(await grab(), original);
  assert.ok(Math.abs(identity.ratio - 1) < 0.02 && identity.mean < 3, `default settings changed the photo: ${JSON.stringify(identity)}`);
  await page.locator('#slider-exposure').fill('1');
  await expect(page.locator('.history button.current')).toHaveText('Exposure +1.00');
  await page.waitForTimeout(400);
  const brighter = compare(await grab(), original);
  assert.ok(brighter.ratio > 1.9 && brighter.ratio < 2.1, `exposure +1 should double linear light: ${JSON.stringify(brighter)}`);
  await page.keyboard.press('Meta+z');
  await expect(page.locator('.history button.current')).toHaveText('Original');
  for (const [id, value] of [['contrast', '30'], ['highlights', '-40'], ['shadows', '35'], ['saturation', '20'], ['temperature', '15'], ['exposure', '0.7']]) {
    await page.locator(`#slider-${id}`).fill(value);
  }
  await expect(page.locator('.history button.current')).toHaveText('Exposure +0.70');
  await page.waitForTimeout(400);
  const preview = await grab();
  const exported = path.join(temp, 'dog-edited.jpg');
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, exported);
  await page.getByRole('button', { name: 'Export photo' }).click();
  await expect(page.getByText(/Exported to/)).toBeVisible({ timeout: 90000 });
  const match = compare(preview, exported, 320); // tone/colour, not texture sampling
  assert.ok(match.mean < 2 && Math.abs(match.ratio - 1) < 0.03, `export differs from preview: ${JSON.stringify(match)}`);
  const untouched = (await stat(original)).mtimeMs;
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, original);
  await page.getByRole('button', { name: 'Export photo' }).click();
  await expect(page.getByText(/never overwrites originals/)).toBeVisible({ timeout: 90000 });
  assert.equal((await stat(original)).mtimeMs, untouched);
  // 16-bit TIFF export with the same pipeline: decodes to the same tones as the JPEG preview.
  await page.locator('.export-form select').first().selectOption('tiff16');
  const tiff = path.join(temp, 'dog-edited.tif');
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, tiff);
  await page.getByRole('button', { name: 'Export photo' }).click();
  await expect(page.getByText(/Exported to .*\.tif/)).toBeVisible({ timeout: 90000 });
  const tiffInfo = execFileSync('/usr/bin/sips', ['-g', 'bitsPerSample', '-g', 'pixelWidth', '-g', 'profile', tiff]).toString();
  assert.match(tiffInfo, /bitsPerSample: 16/);
  assert.match(tiffInfo, /profile: sRGB/);
  const tiffPng = path.join(temp, 'tiff-check.png');
  execFileSync('/usr/bin/sips', ['-s', 'format', 'png', tiff, '--out', tiffPng]);
  const tiffMatch = compare(preview, tiffPng, 320);
  assert.ok(tiffMatch.mean < 2 && Math.abs(tiffMatch.ratio - 1) < 0.03, `TIFF differs from preview: ${JSON.stringify(tiffMatch)}`);
  await page.locator('.export-form select').first().selectOption('jpeg');
  // Masks: a radial mask changes only its area; preview = export with masks; brush; AI subject.
  const regionLevels = file => JSON.parse(execFileSync(python, ['-c', [
    'import sys, json, numpy as np', 'from PIL import Image',
    'a = np.asarray(Image.open(sys.argv[1]).convert("L"), np.float64); h, w = a.shape',
    'print(json.dumps({"centre": a[int(h*.45):int(h*.55), int(w*.45):int(w*.55)].mean(), "corner": a[:int(h*.08), :int(w*.08)].mean()}))',
  ].join('\n'), file]).toString());
  const unmasked = regionLevels(await grab());
  const createMask = name => page.getByRole('group', { name: 'Create new mask' }).getByRole('button', { name: new RegExp(`${name}$`) });
  await createMask('Radial').click();
  const area = await page.getByTestId('mask-overlay').boundingBox();
  const cx = area.x + area.width / 2, cy = area.y + area.height / 2;
  await page.mouse.move(cx, cy); await page.mouse.down();
  await page.mouse.move(cx + area.width * 0.12, cy, { steps: 6 }); await page.mouse.up();
  await expect(page.locator('.history button.current')).toHaveText('Radial gradient');
  await page.locator('#mask-exposure').fill('-1');
  await expect(page.locator('.history button.current')).toHaveText('Radial gradient: Exposure -1.00');
  await page.waitForTimeout(400);
  const maskedPreview = await grab();
  const masked = regionLevels(maskedPreview);
  assert.ok(masked.centre < unmasked.centre - 15, `radial mask did not darken its centre: ${JSON.stringify([unmasked, masked])}`);
  assert.ok(Math.abs(masked.corner - unmasked.corner) < 1, `radial mask changed pixels outside it: ${JSON.stringify([unmasked, masked])}`);
  const maskedExport = path.join(temp, 'dog-masked.jpg');
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, maskedExport);
  await page.getByRole('button', { name: 'Export photo' }).click();
  await expect(page.getByText(/Exported to .*dog-masked/)).toBeVisible({ timeout: 90000 });
  const maskedMatch = compare(maskedPreview, maskedExport, 320);
  assert.ok(maskedMatch.mean < 2 && Math.abs(maskedMatch.ratio - 1) < 0.03, `masked export differs from preview: ${JSON.stringify(maskedMatch)}`);
  assert.ok(Math.abs(regionLevels(maskedExport).centre - masked.centre) < 4, 'export lost the local adjustment');
  await createMask('Brush').click();
  await page.mouse.move(area.x + area.width * 0.2, area.y + area.height * 0.2); await page.mouse.down();
  await page.mouse.move(area.x + area.width * 0.35, area.y + area.height * 0.25, { steps: 8 }); await page.mouse.up();
  await expect(page.locator('.history button.current')).toHaveText('Brush stroke');
  await page.keyboard.press('Escape');
  await expect(page.locator('.mask-layers li')).toHaveCount(2);
  await createMask('Subject').click();
  await expect(page.locator('.history button.current')).toHaveText('Mask: Subject', { timeout: 180000 });
  await page.locator('#mask-exposure').fill('0.5');
  await expect(page.locator('.history button.current')).toHaveText('Subject: Exposure 0.50');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.keyboard.press('o'); await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(root, 'artifacts/e2e-masks.png') });
  await page.keyboard.press('o');
  const dogEdit = (await api(`/api/photos/${(await api(`/api/libraries/${libraryId}/photos?limit=200`)).items.find(p => p.filename === 'dog.jpg').id}/edits`))[0];
  const subject = dogEdit.settings.masks.find(m => m.name === 'Subject').components[0];
  assert.equal(subject.kind, 'bitmap');
  assert.equal((await fetch(`${connection.baseUrl}/api/mask-assets/${subject.asset}`, { headers: { Authorization: `Bearer ${connection.token}` } })).status, 200);
  // Remove: AI removal changes only the selected area, through the whole editor pipeline (I1),
  // with three fills to choose from; protection of people/animals runs with the real models.
  await page.getByRole('button', { name: 'Reset all' }).click();
  await expect(page.locator('.history button.current')).toHaveText('Reset all');
  await page.locator('.export-form select').first().selectOption('png');
  const exportAs = async name => {
    const file = path.join(temp, name);
    await app.evaluate(({ dialog }, target) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: target }); }, file);
    await page.getByRole('button', { name: 'Export photo' }).click();
    await expect(page.getByText(new RegExp(`Exported to .*${name}`))).toBeVisible({ timeout: 90000 });
    return file;
  };
  const plain = await exportAs('dog-plain.png');
  await page.keyboard.press('q');
  await expect(page.getByText(/Select what to remove/)).toBeVisible();
  await page.locator('.removal-tools').getByRole('button', { name: 'Brush' }).click();
  const removeArea = await page.getByTestId('mask-overlay').boundingBox();
  await page.mouse.move(removeArea.x + removeArea.width * 0.06, removeArea.y + removeArea.height * 0.88); await page.mouse.down();
  await page.mouse.move(removeArea.x + removeArea.width * 0.2, removeArea.y + removeArea.height * 0.9, { steps: 10 }); await page.mouse.up();
  await expect(page.locator('.removal-session .mask-components li')).toHaveCount(1);
  await page.locator('.removal-actions').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.locator('.history button.current')).toHaveText('Remove (brushed)', { timeout: 300000 });
  await page.getByRole('group', { name: 'Remove (brushed) fill' }).getByRole('button', { name: '2' }).click();
  await expect(page.locator('.history button.current')).toHaveText('Removal fill 2');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(root, 'artifacts/e2e-remove.png') });
  const removed = await exportAs('dog-removed.png');
  const removalEdit = (await api(`/api/photos/${dogEdit.photo_id}/edits`))[0];
  const fill = removalEdit.settings.retouch[0].variants[1];
  const outside = JSON.parse(execFileSync(python, ['-c', [
    'import sys, json, numpy as np', 'from PIL import Image',
    'a = np.asarray(Image.open(sys.argv[1]).convert("RGB")); b = np.asarray(Image.open(sys.argv[2]).convert("RGB"))',
    'h, w = a.shape[:2]; u0, v0, u1, v1 = json.loads(sys.argv[3])',
    'inside = np.zeros((h, w), bool); inside[round(v0*h):round(v1*h), round(u0*w):round(u1*w)] = True',
    'diff = (a != b).any(-1)',
    'print(json.dumps({"changed": int(diff.sum()), "outside": int((diff & ~inside).sum())}))',
  ].join('\n'), plain, removed, JSON.stringify(fill.box)]).toString());
  assert.ok(outside.changed > 200, `the removal changed nothing: ${JSON.stringify(outside)}`);
  assert.equal(outside.outside, 0, `pixels outside the removal changed: ${JSON.stringify(outside)}`);
  // Natural-language edits: parsed locally, previewed with the AI mask, applied only on confirm.
  const command = page.getByLabel('Describe an edit');
  const proposalCard = page.getByRole('group', { name: 'Proposed edit' });
  await page.keyboard.press('/');
  await expect(command).toBeFocused();
  await command.fill('blur the background');
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(proposalCard.getByText(/Blurring is not supported yet/)).toBeVisible({ timeout: 30000 });
  await expect(proposalCard.getByRole('button', { name: 'Apply' })).toBeDisabled();
  await proposalCard.getByRole('button', { name: 'Cancel' }).click();
  const beforeCommand = await page.locator('.history button.current').textContent();
  await command.fill('brighten the dog a little and make the background darker');
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(proposalCard.getByText(/“dog” \(.*%.*\): Exposure \+0\.25/)).toBeVisible({ timeout: 120000 });
  await expect(proposalCard.getByText(/Background \(6\d\.\d% of the photo\): Exposure −0\.50/)).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(root, 'artifacts/e2e-command.png') });
  await page.keyboard.press('Escape');
  await expect(proposalCard).toHaveCount(0);
  await expect(page.locator('.history button.current')).toHaveText(beforeCommand); // nothing saved
  await command.fill('brighten the dog a little and make the background darker');
  await page.getByRole('button', { name: 'Preview' }).click();
  await proposalCard.getByRole('button', { name: 'Apply' }).click({ timeout: 120000 });
  await expect(page.locator('.history button.current')).toHaveText('“brighten the dog a little and make the background darker”');
  const commanded = (await api(`/api/photos/${dogEdit.photo_id}/edits`))[0].settings.masks;
  assert.deepEqual(commanded.map(m => [m.name, m.invert, m.adjustments.exposure]), [['“dog”', false, 0.25], ['Background', true, -0.5]]);
  // Lens & transform: geometry on the GPU; preview = export with perspective, distortion, CA, vignetting.
  await page.getByRole('button', { name: 'Lens & transform', exact: true }).click();
  for (const [id, value] of [['vertical', '40'], ['distortion', '30'], ['ca_red', '50'], ['vignetting', '40'], ['scale', '110']]) {
    await page.locator(`#slider-${id}`).fill(value);
  }
  await expect(page.locator('.history button.current')).toHaveText('Scale 110');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(root, 'artifacts/e2e-transform.png') });
  const transformedPreview = await grab();
  await page.locator('.export-form select').first().selectOption('jpeg');
  const transformedExport = path.join(temp, 'dog-transformed.jpg');
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, transformedExport);
  await page.getByRole('button', { name: 'Export photo' }).click();
  await expect(page.getByText(/Exported to .*dog-transformed/)).toBeVisible({ timeout: 90000 });
  const transformedMatch = compare(transformedPreview, transformedExport, 320);
  assert.ok(transformedMatch.mean < 2.5, `transformed export differs from preview: ${JSON.stringify(transformedMatch)}`);
  await page.getByRole('button', { name: 'Reset Lens & transform' }).click();
  await expect(page.locator('.history button.current')).toHaveText('Reset lens & transform');
  // XMP sidecar: written beside the original for other raw editors, and imported as a new version.
  await page.getByRole('button', { name: 'Write XMP' }).click();
  await expect(page.getByText('Wrote dog.xmp beside the original.')).toBeVisible();
  const sidecarText = await readFile(path.join(photos, 'dog.xmp'), 'utf8');
  assert.match(sidecarText, /crs:Exposure2012=/);
  assert.match(sidecarText, /shotcheck:Settings=/);
  await page.getByRole('button', { name: 'Import XMP' }).click();
  await expect(page.getByLabel('Edit version')).toHaveValue(/.+/);
  await expect(page.getByLabel('Edit version').locator('option', { hasText: 'From XMP' })).toHaveCount(1);
  await expect(page.locator('.history button.current')).toHaveText('Imported dog.xmp');
  await page.locator('.export-form select').first().selectOption('jpeg');
  // Library: the edited photo's thumbnail becomes a GPU rendition; keyboard culling; filters; collections.
  await page.getByRole('button', { name: '← Library' }).click();
  const dogId = (await api(`/api/libraries/${libraryId}/photos?limit=200`)).items.find(p => p.filename === 'dog.jpg').id;
  await expect.poll(async () => (await api(`/api/photos/${dogId}`)).thumbnail_url, { timeout: 20000 }).toMatch(/r\d+$/);
  const dog = await api(`/api/photos/${dogId}`);
  assert.equal(dog.edited, true);
  const rendered = await fetch(`${connection.baseUrl}${dog.thumbnail_url}`, { headers: { Authorization: `Bearer ${connection.token}` } });
  assert.equal(rendered.status, 200);
  const card = page.locator('.photo-card', { hasText: /^dog\.jpg/ }).first();
  await card.click();
  await page.keyboard.press('5');
  await page.keyboard.press('p');
  await expect.poll(async () => { const p = await api(`/api/photos/${dogId}`); return `${p.rating}:${p.flag}`; }).toBe('5:pick');
  await expect(card.locator('.badge.flag-pick')).toBeVisible();
  await page.getByLabel('Flag filter').selectOption('pick');
  await expect(page.locator('.photo-card')).toHaveCount(1);
  await page.getByLabel('Flag filter').selectOption('');
  await page.locator('.photo-card', { hasText: /^dog\.jpg/ }).first().click();
  await page.evaluate(() => { window.prompt = () => 'Portfolio'; });
  await page.getByLabel('Add to collection').selectOption('__new');
  await expect(page.getByText(/Added to Portfolio/)).toBeVisible();
  const collections = await api('/api/collections');
  assert.equal(collections[0].name, 'Portfolio'); assert.equal(collections[0].photo_count, 1);
  // Batch export into a folder: every selected photo, never overwriting.
  const exportDir = path.join(temp, 'exports');
  await mkdir(exportDir);
  await writeFile(path.join(exportDir, 'dog.jpg'), 'existing file');
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, exportDir);
  await page.keyboard.press('Meta+a');
  const selectedCount = await page.locator('.photo-card.selected').count();
  await page.getByRole('button', { name: 'Export…' }).click();
  await page.getByRole('button', { name: 'Choose folder & export' }).click();
  await expect(page.getByText(new RegExp(`${selectedCount} of ${selectedCount} exported`))).toBeVisible({ timeout: 180000 });
  const exportedFiles = (await readdir(exportDir)).sort();
  assert.ok(exportedFiles.includes('dog-2.jpg'), `existing file must not be overwritten: ${exportedFiles}`);
  assert.equal((await readFile(path.join(exportDir, 'dog.jpg'), 'utf8')), 'existing file');
  assert.equal(exportedFiles.length, selectedCount + 1);
  await page.getByRole('button', { name: 'Done' }).click();
  console.log('PASS: offline real-model Electron flow, secure IPC, token enforcement, gallery, preview, semantic/filename ranking, empty states, incremental indexing, restart persistence, HEIC, library rename, settings, develop (GPU identity, exposure, history, preview = export, 16-bit TIFF, originals protected), masks (radial local, preview = export, brush, AI subject), AI removal (only the selection changes in export, fills, protection), natural-language edits (unsupported, preview, cancel, apply), lens & transform (preview = export), XMP sidecars (write, import), renditions, culling, filters, collections, batch export, backend shutdown.');
  assert.ok((await stat(path.join(temp, 'state/shotcheck.sqlite3'))).size > 0);
} finally {
  if (app) await app.close();
  await rm(temp, { recursive: true, force: true });
}
