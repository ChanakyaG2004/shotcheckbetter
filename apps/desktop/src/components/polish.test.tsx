// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { request } from '../services/api';
import type { Photo } from '../types/api';
import { FailureList } from './FailureList';
import { MatchLabel } from './MatchLabel';
import { PhotoDetail } from './PhotoDetail';

vi.mock('../services/api', () => ({
  request: vi.fn(),
  getConfig: () => new Promise(() => {}), // images stay in their loading state
}));
const mocked = vi.mocked(request);

beforeAll(() => {
  // jsdom does not implement modal dialogs.
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
});
afterEach(() => { cleanup(); mocked.mockReset(); });

const photo: Photo = {
  id: 'p1', filename: 'dog.jpg', original_path: '/photos/dog.jpg', width: 10, height: 10,
  thumbnail_url: '/t', preview_url: '/p', score: 0.31, match: 'strong',
};

it('steps through photos with arrow keys and stops at the ends', () => {
  const onPrevious = vi.fn(); const onNext = vi.fn();
  const { rerender } = render(<PhotoDetail photo={photo} position={0} count={2} onClose={vi.fn()} onPrevious={onPrevious} onNext={onNext} />);
  const dialog = screen.getByRole('dialog', { hidden: true });
  expect(screen.getByText('1 of 2')).toBeTruthy();
  fireEvent.keyDown(dialog, { key: 'ArrowLeft' });
  expect(onPrevious).not.toHaveBeenCalled();
  fireEvent.keyDown(dialog, { key: 'ArrowRight' });
  expect(onNext).toHaveBeenCalledOnce();
  rerender(<PhotoDetail photo={photo} position={1} count={2} onClose={vi.fn()} onPrevious={onPrevious} onNext={onNext} />);
  fireEvent.keyDown(dialog, { key: 'ArrowRight' });
  expect(onNext).toHaveBeenCalledOnce();
  expect((screen.getByRole('button', { name: 'Next photo', hidden: true }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(dialog, { key: 'ArrowLeft' });
  expect(onPrevious).toHaveBeenCalledOnce();
});

it('labels match strength and falls back to the raw score', () => {
  render(<><MatchLabel match="strong" score={0.31} /><MatchLabel match="weak" /><MatchLabel score={0.123} /></>);
  expect(screen.getByText('Strong match').getAttribute('title')).toBe('Similarity 0.310');
  expect(screen.getByText('Weak match')).toBeTruthy();
  expect(screen.getByText('0.123')).toBeTruthy();
});

it('loads failed files with reasons when expanded', async () => {
  mocked.mockResolvedValue([{ filename: 'broken.jpg', path: '/photos/broken.jpg', reason: 'Not a readable image.' }]);
  const { container } = render(<FailureList jobId="job-1" count={1} />);
  expect(mocked).not.toHaveBeenCalled();
  const details = container.querySelector('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  expect(await screen.findByText('Not a readable image.')).toBeTruthy();
  expect(mocked).toHaveBeenCalledWith('/api/index-jobs/job-1/failures');
  expect(screen.getByText('1 file could not be indexed')).toBeTruthy();
});
