// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useSearch } from './useSearch';
import { request } from '../services/api';
import type { SearchResponse } from '../types/api';

vi.mock('../services/api', () => ({ request: vi.fn() }));
const mocked = vi.mocked(request);
// Braces matter: a function returned from beforeEach is run by Vitest as a cleanup hook.
beforeEach(() => { mocked.mockReset(); });

it('ignores a stale response when the user clears a running search', async () => {
  let resolve!: (result: SearchResponse) => void;
  mocked.mockReturnValue(new Promise<SearchResponse>(done => { resolve = done; }));
  const { result } = renderHook(() => useSearch('library'));
  let pending!: Promise<void>;
  act(() => { pending = result.current.search('rings'); });
  expect(result.current.busy).toBe(true);
  act(() => result.current.clear());
  await act(async () => { resolve({ query: 'rings', results: [], searched_photos: 0, duration_ms: 1 }); await pending; });
  expect(result.current.result).toBeNull();
  expect(result.current.busy).toBe(false);
});

it('shows a search failure and recovers on retry', async () => {
  mocked.mockRejectedValueOnce(new Error('Model unavailable')).mockResolvedValueOnce({ query: 'rings', results: [], searched_photos: 0, duration_ms: 1 });
  const { result } = renderHook(() => useSearch('library'));
  await act(() => result.current.search('rings'));
  expect(result.current.error).toBe('Model unavailable');
  await act(() => result.current.search('rings'));
  await waitFor(() => expect(result.current.result?.query).toBe('rings'));
  expect(result.current.error).toBe('');
});

it('resets results and ignores in-flight responses when switching libraries', async () => {
  let resolve!: (response: SearchResponse) => void;
  mocked.mockReturnValue(new Promise<SearchResponse>(done => { resolve = done; }));
  const { result, rerender } = renderHook(({ id }) => useSearch(id), { initialProps: { id: 'first' } });
  let pending!: Promise<void>;
  act(() => { pending = result.current.search('rings'); });
  rerender({ id: 'second' });
  expect(result.current.busy).toBe(false);
  await act(async () => { resolve({ query: 'rings', results: [], searched_photos: 10, duration_ms: 1 }); await pending; });
  expect(result.current.result).toBeNull();
  expect(result.current.error).toBe('');
});

it('keeps only the latest search and sends the selected mode', async () => {
  let resolveFirst!: (response: SearchResponse) => void;
  mocked.mockReturnValueOnce(new Promise<SearchResponse>(done => { resolveFirst = done; }))
    .mockResolvedValueOnce({ query: 'IMG_1', mode: 'filename', results: [], searched_photos: 1, total_matches: 0, duration_ms: 1 });
  const { result } = renderHook(() => useSearch('library'));
  let pending!: Promise<void>;
  act(() => { pending = result.current.search('rings'); });
  await act(() => result.current.search(' IMG_1 ', 'filename'));
  expect(JSON.parse(mocked.mock.calls[1][1]?.body as string)).toEqual({ query: 'IMG_1', mode: 'filename', limit: 60 });
  await act(async () => { resolveFirst({ query: 'rings', results: [], searched_photos: 1, duration_ms: 1 }); await pending; });
  expect(result.current.result?.query).toBe('IMG_1');
  expect(result.current.busy).toBe(false);
});
