import { expect, it } from 'vitest';
import { apply, neutralise, whiteBalanceMatrix } from './color';

it.each([
  [[0.80, 0.82, 0.86]], [[0.70, 0.69, 0.66]], [[0.5, 0.5, 0.5]], [[0.05, 0.05, 0.045]], [[0.9, 0.85, 0.9]],
])('neutralises near-neutral %j with a small correction', rgb => {
  const result = neutralise(rgb as [number, number, number]);
  const [r, g, b] = apply(whiteBalanceMatrix(result.temperature, result.tint), rgb as [number, number, number]);
  expect(Math.max(r, g, b) / Math.min(r, g, b)).toBeLessThan(1.03);
  expect(Math.abs(result.tint)).toBeLessThan(40);
});
