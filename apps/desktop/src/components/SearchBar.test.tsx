// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SearchBar } from './SearchBar';

afterEach(cleanup);

it('fills descriptions from examples and submits filename queries in the chosen mode', () => {
  const onSearch = vi.fn(); const onClear = vi.fn();
  render(<SearchBar onSearch={onSearch} onClear={onClear} busy={false} hasResults={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'close-up of wedding rings' }));
  fireEvent.click(screen.getByRole('button', { name: /^Search$/ }));
  expect(onSearch).toHaveBeenLastCalledWith('close-up of wedding rings', 'semantic');
  fireEvent.change(screen.getByRole('combobox', { name: 'Search by' }), { target: { value: 'filename' } });
  expect(onClear).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByRole('textbox', { name: 'Search filenames' }), { target: { value: ' IMG_2026 ' } });
  fireEvent.click(screen.getByRole('button', { name: /^Search$/ }));
  expect(onSearch).toHaveBeenLastCalledWith('IMG_2026', 'filename');
});

it('offers cancellation before a first search finishes and blocks duplicate submissions', () => {
  const onSearch = vi.fn(); const onClear = vi.fn();
  render(<SearchBar onSearch={onSearch} onClear={onClear} busy hasResults={false} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Describe a photo' }), { target: { value: 'sunset' } });
  fireEvent.submit(screen.getByRole('button', { name: 'Searching…' }).closest('form')!);
  expect(onSearch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onClear).toHaveBeenCalledOnce();
});
