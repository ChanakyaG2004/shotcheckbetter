import { describe, expect, it } from 'vitest';
import { describeAdjustments, describeTarget, parseCommand, type Command } from './commands';

const one = (text: string): Command => { const c = parseCommand(text); expect(c).toHaveLength(1); return c[0]; };
const adjust = (text: string) => { const c = one(text); if (c.action !== 'adjust') throw new Error(`${text}: ${JSON.stringify(c)}`); return c; };

describe('natural-language commands', () => {
  it('maps the documented examples to masks and adjustments', () => {
    const sky = adjust('make the sky bluer');
    expect(sky.target).toEqual({ kind: 'sky', invert: false });
    expect(sky.adjustments).toEqual({ temperature: -20, saturation: 10 });
    const face = adjust('Brighten her face a little');
    expect(face.target).toEqual({ kind: 'describe', text: 'face', invert: false });
    expect(face.adjustments).toEqual({ exposure: 0.25 });
    expect(adjust('darken the background').target).toEqual({ kind: 'subject', invert: true });
    expect(adjust('brighten the subject').target).toEqual({ kind: 'subject', invert: false });
    expect(adjust('make everything except the sky warmer').target).toEqual({ kind: 'sky', invert: true });
    expect(one('remove the pole')).toEqual({ action: 'remove', text: 'remove the pole', object: 'pole' });
  });

  it('applies to the whole photo when no target is named', () => {
    for (const text of ['make it warmer', 'warmer', 'more contrast please', 'make the photo brighter', 'make the colours pop', 'black and white'])
      expect(adjust(text).target).toEqual({ kind: 'whole' });
    expect(adjust('black and white').adjustments).toEqual({ saturation: -100 });
  });

  it('reads intensity and exact stops', () => {
    expect(adjust('much warmer').adjustments.temperature).toBe(35);
    expect(adjust('slightly cooler').adjustments.temperature).toBe(-10);
    expect(adjust('brighten the sky by 1.5 stops').adjustments.exposure).toBe(1.5);
    expect(adjust('darken it 2 ev').adjustments.exposure).toBe(-2);
  });

  it('prefers specific tone phrases over general ones', () => {
    expect(adjust('brighten the shadows').adjustments).toEqual({ shadows: 50 });
    expect(adjust('recover the highlights in the sky')).toMatchObject({ target: { kind: 'sky' }, adjustments: { highlights: -50 } });
    expect(adjust('remove the haze from the mountains')).toMatchObject({ target: { kind: 'describe', text: 'mountains' }, adjustments: { dehaze: 30 } });
  });

  it('splits clauses and inherits missing targets or effects', () => {
    const combined = adjust('make the sky bluer and brighter');
    expect(combined.adjustments).toEqual({ temperature: -20, saturation: 10, exposure: 0.5 });
    const both = parseCommand('brighten the people and the dog');
    expect(both.map(c => c.action === 'adjust' && c.target)).toEqual([
      { kind: 'describe', text: 'people', invert: false }, { kind: 'describe', text: 'dog', invert: false }]);
    const mixed = parseCommand('make the sky bluer, darken the background, then remove the pole and the sign');
    expect(mixed.map(c => c.action === 'remove' ? `remove ${c.object}` : c.action === 'adjust' ? describeTarget(c.target) : c.action))
      .toEqual(['Sky', 'Background', 'remove pole', 'remove sign']);
  });

  it('says clearly what it cannot do', () => {
    expect(one('blur the background')).toMatchObject({ action: 'unsupported', reason: expect.stringContaining('Blur') });
    expect(one('add a rainbow')).toMatchObject({ action: 'unsupported' });
    expect(one('do something cool with it')).toMatchObject({ action: 'adjust' }); // "cool" is a colour word…
    expect(one('sing a song')).toMatchObject({ action: 'unsupported', reason: expect.stringContaining('don’t know') });
    expect(parseCommand('   ')).toEqual([]);
  });

  it('describes adjustments for the confirmation step', () => {
    expect(describeAdjustments({ exposure: 0.5, temperature: -20 })).toBe('Exposure +0.50, Temp −20');
    expect(describeTarget({ kind: 'subject', invert: true })).toBe('Background');
  });
});

describe('applying a proposal', () => {
  it('changes global sliders relative to the edit, clamped, and adds masks with fresh ids', async () => {
    const { applyProposal } = await import('./commandPlan');
    const { DEFAULT_SETTINGS, DEFAULT_LOCAL, component } = await import('./settings');
    const start = { ...DEFAULT_SETTINGS, basic: { ...DEFAULT_SETTINGS.basic, temperature: 90, exposure: 0.3 } };
    const layer = { name: 'Sky', enabled: true, invert: false, amount: 100, components: [component('bitmap', { asset: 'a'.repeat(24) })], adjustments: { ...DEFAULT_LOCAL, temperature: -20 } };
    const { settings, maskIds } = applyProposal(start, [
      { kind: 'global', text: 'warmer', summary: '', adjustments: { temperature: 20, exposure: 0.5, sharpness: 40 } },
      { kind: 'mask', text: 'sky', summary: '', layer },
      { kind: 'mask', text: 'sky', summary: '', layer },
      { kind: 'failed', text: 'blur', summary: 'no' },
    ]);
    expect(settings.basic.temperature).toBe(100);
    expect(settings.basic.exposure).toBe(0.8);
    expect(settings.detail.sharpen_amount).toBe(40);
    expect(maskIds).toEqual(['mask-1', 'mask-2']);
    expect(settings.masks.map(m => m.id)).toEqual(['mask-1', 'mask-2']);
    expect(start.masks).toEqual([]); // the input is not modified
  });
});
