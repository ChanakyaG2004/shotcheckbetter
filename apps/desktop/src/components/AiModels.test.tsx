// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { request } from '../services/api';
import { AiModels } from './AiModels';

vi.mock('../services/api', () => ({ request: vi.fn() }));
const mocked = vi.mocked(request);
afterEach(() => { cleanup(); mocked.mockReset(); });
const base = { installed: false, total_bytes: 1.08e9, missing_bytes: 1.08e9, downloading: false, downloaded_bytes: 0, error: '' };

it('offers the download, then shows progress', async () => {
  mocked.mockResolvedValueOnce(base).mockResolvedValueOnce({ ...base, downloading: true, downloaded_bytes: 2.7e8 });
  render(<AiModels />);
  fireEvent.click(await screen.findByRole('button', { name: 'Download models (1.08 GB)' }));
  expect(await screen.findByText('0.27 GB of 1.08 GB')).toBeTruthy();
  expect(mocked).toHaveBeenLastCalledWith('/api/models/download', { method: 'POST' });
});

it('shows installed models and download errors', async () => {
  mocked.mockResolvedValueOnce({ ...base, installed: true, missing_bytes: 0 });
  render(<AiModels />);
  expect(await screen.findByText('✓ Installed (1.08 GB)')).toBeTruthy();
  cleanup();
  mocked.mockResolvedValueOnce({ ...base, error: 'The download failed. Check your internet connection and try again.' });
  render(<AiModels />);
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'The download failed. Check your internet connection and try again.');
});
