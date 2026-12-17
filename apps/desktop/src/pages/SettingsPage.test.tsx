// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { request } from '../services/api';
import { SettingsPage } from './SettingsPage';

vi.mock('../services/api', () => ({ request: vi.fn() }));
vi.mock('../components/AiModels', () => ({ AiModels: () => null })); // tested on its own
const mocked = vi.mocked(request);
afterEach(() => { cleanup(); mocked.mockReset(); });

const loaded = { device: 'auto', batch_size: 16, locked: [], active_device: 'mps', model_status: 'ready' };

it('saves a changed device and batch size', async () => {
  mocked.mockResolvedValueOnce(loaded).mockResolvedValueOnce({ ...loaded, device: 'cpu', batch_size: 4 });
  render(<SettingsPage onBack={vi.fn()} />);
  expect(await screen.findByText('Currently running on: Apple GPU (Metal)')).toBeTruthy();
  const save = screen.getByRole('button', { name: 'Save settings' }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Processing device'), { target: { value: 'cpu' } });
  fireEvent.change(screen.getByLabelText('Photos per batch'), { target: { value: '200' } });
  expect(save.disabled).toBe(true);
  expect(screen.getByText('Enter a whole number from 1 to 128.')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Photos per batch'), { target: { value: '4' } });
  fireEvent.click(save);
  expect(await screen.findByText(/Settings saved/)).toBeTruthy();
  expect(mocked).toHaveBeenLastCalledWith('/api/preferences', { method: 'PUT', body: JSON.stringify({ device: 'cpu', batch_size: 4 }) });
});

it('shows settings fixed by environment variables as read-only', async () => {
  mocked.mockResolvedValueOnce({ ...loaded, device: 'mps', locked: ['device'] });
  render(<SettingsPage onBack={vi.fn()} />);
  expect(await screen.findByText('Set by the SHOTCHECK_DEVICE environment variable.')).toBeTruthy();
  expect((screen.getByLabelText('Processing device') as HTMLSelectElement).disabled).toBe(true);
  expect((screen.getByLabelText('Photos per batch') as HTMLInputElement).disabled).toBe(false);
});
