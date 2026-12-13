import { app } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export interface BackendConfig { baseUrl: string; token: string }

export class BackendProcess {
  private child: ChildProcess | null = null;
  private runtimeDirectory: string | null = null;
  private stopping = false;
  private lastError = '';

  async start(onUnexpectedExit: () => void): Promise<BackendConfig> {
    await mkdir(app.getPath('userData'), { recursive: true });
    this.runtimeDirectory = await mkdtemp(path.join(os.tmpdir(), 'shotcheck-'));
    const readyFile = path.join(this.runtimeDirectory, 'ready.json');
    const token = randomBytes(32).toString('hex');
    const root = path.resolve(__dirname, '../../..');
    const bundled = path.join(process.resourcesPath, 'backend', 'shotcheck-backend');
    const executable = app.isPackaged ? bundled : path.join(root, '.venv', 'bin', 'python');
    const weights = path.join(process.resourcesPath, 'models', 'open_clip_model.safetensors');
    // AI editing models (SAM 2, Grounding DINO, LaMa): in development, build/models (npm run
    // fetch:editing-models); in the app, downloaded on demand into the data folder (backend default).
    const editingModels = app.isPackaged ? '' : path.join(root, 'build', 'models');
    this.child = spawn(executable, app.isPackaged ? [] : ['-m', 'shotcheck'], {
      cwd: app.isPackaged ? app.getPath('userData') : root,
      env: {
        ...process.env, PYTHONUNBUFFERED: '1', SHOTCHECK_PORT: '0', SHOTCHECK_API_TOKEN: token,
        SHOTCHECK_DATA_DIR: process.env.SHOTCHECK_DATA_DIR || app.getPath('userData'),
        SHOTCHECK_READY_FILE: readyFile, SHOTCHECK_PARENT_WATCH: 'true',
        SHOTCHECK_ALLOWED_ORIGINS: JSON.stringify(['null', 'http://127.0.0.1:5173']),
        ...(app.isPackaged && existsSync(weights) ? { SHOTCHECK_MODEL_PATH: weights } : {}),
        ...(editingModels && existsSync(editingModels) && !process.env.SHOTCHECK_EDITING_MODELS_DIR ? { SHOTCHECK_EDITING_MODELS_DIR: editingModels } : {}),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.on('error', error => { this.lastError = error.message; });
    this.child.stderr?.on('data', (chunk: Buffer) => {
      this.lastError = (this.lastError + chunk.toString()).slice(-4000);
      if (!app.isPackaged) process.stderr.write(chunk);
    });
    this.child.stdout?.on('data', (chunk: Buffer) => { if (!app.isPackaged) process.stdout.write(chunk); });
    let ready = false;
    this.child.on('exit', () => { if (ready && !this.stopping) onUnexpectedExit(); });
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (this.child.exitCode !== null || this.child.signalCode !== null) throw new Error(`Local engine exited. ${this.lastError}`);
      if (existsSync(readyFile)) {
        try {
          const data: unknown = JSON.parse(await readFile(readyFile, 'utf8'));
          if (data && typeof data === 'object' && 'port' in data && typeof data.port === 'number' && Number.isInteger(data.port) && data.port > 0 && data.port <= 65535) {
            const baseUrl = `http://127.0.0.1:${data.port}`;
            const response = await fetch(`${baseUrl}/api/health`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(1000) });
            if (response.ok) { ready = true; return { baseUrl, token }; }
          }
        } catch { /* Readiness may be partially written or HTTP may not have started yet. */ }
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error(`Local engine did not start within 60 seconds. ${this.lastError}`);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const child = this.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>(resolve => {
        const force = setTimeout(() => child.kill('SIGKILL'), 10000);
        const fallback = setTimeout(resolve, 12000);
        child.once('exit', () => { clearTimeout(force); clearTimeout(fallback); resolve(); });
        child.stdin?.end();
        child.kill('SIGTERM');
      });
    }
    if (this.runtimeDirectory) await rm(this.runtimeDirectory, { recursive: true, force: true });
  }
}
