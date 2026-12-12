// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { request } from '../services/api';
import { DEFAULT_SETTINGS, type EditSettings } from './settings';
import { useEdit, type EditResponse } from './useEdit';

vi.mock('../services/api', () => ({ request: vi.fn() }));
const mocked = vi.mocked(request);
const response = (revision: number, settings: EditSettings): EditResponse => ({
  id: 'e1', photo_id: 'p1', name: 'Edit 1', revision, latest_revision: revision, label: 'x', settings, can_undo: revision > 0, can_redo: false,
});

// Braces matter: a function returned from beforeEach is run by Vitest as a cleanup hook.
beforeEach(() => { mocked.mockReset(); });

it('never loses a newer slider change when an older save finishes late', async () => {
  const pending: ((value: EditResponse) => void)[] = [];
  mocked.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.endsWith('/history')) return { current: 0, entries: [] };
    if (path === '/api/photos/p1/edits' && !init) return [response(0, DEFAULT_SETTINGS)];
    if (init?.method === 'PUT') {
      const body = JSON.parse(init.body as string);
      return new Promise<EditResponse>(resolve => pending.push(() => resolve(response(body.base_revision + 1, body.settings))));
    }
    throw new Error(`unexpected ${path}`);
  });
  const { result, unmount } = renderHook(() => useEdit('p1'));
  await waitFor(() => expect(result.current.edit).not.toBeNull());

  let first!: Promise<unknown>, second!: Promise<unknown>;
  act(() => { first = result.current.commit(d => ({ ...d, basic: { ...d.basic, clarity: 30 } }), 'Clarity +30'); });
  // The user moves another slider before the first save returns.
  act(() => { result.current.setDraft(d => ({ ...d, basic: { ...d.basic, vibrance: 25 } })); });
  await waitFor(() => expect(pending.length).toBe(1));
  await act(async () => { (pending[0] as unknown as () => void)(); await first; });
  expect(result.current.draft.basic.vibrance).toBe(25); // older response did not overwrite it
  act(() => { second = result.current.commit(d => d, 'Vibrance +25'); });
  await waitFor(() => expect(pending.length).toBe(2));
  const body = JSON.parse((mocked.mock.calls.filter(c => (c[1] as RequestInit | undefined)?.method === 'PUT')[1][1] as RequestInit).body as string);
  expect(body.settings.basic).toMatchObject({ clarity: 30, vibrance: 25 });
  expect(body.base_revision).toBe(1);
  await act(async () => { (pending[1] as unknown as () => void)(); await second; });
  expect(result.current.draft.basic).toMatchObject({ clarity: 30, vibrance: 25 });
  unmount();
});
