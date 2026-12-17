/** Turn parsed commands into a concrete, reviewable proposal (masks found, fills generated),
 * which is previewed and applied only when the user confirms (PLAN.md I4). */
import { request } from '../services/api';
import { describeAdjustments, describeTarget, type Command, type Target } from './commands';
import { newLayerId } from './maskEdit';
import { addRetouch, generateRemoval, newRetouchId } from './removal';
import { component, DEFAULT_LOCAL, MAX_MASKS, MAX_RETOUCH, type BasicSettings, type EditSettings, type LocalAdjustments, type MaskLayer, type RetouchLayer } from './settings';

export type Step =
  | { kind: 'global'; text: string; summary: string; adjustments: Partial<LocalAdjustments> }
  | { kind: 'mask'; text: string; summary: string; layer: Omit<MaskLayer, 'id'> }
  | { kind: 'remove'; text: string; summary: string; layer: Omit<RetouchLayer, 'id'> }
  | { kind: 'failed'; text: string; summary: string };
export interface Proposal { text: string; steps: Step[] }

interface Selection { asset: string; coverage: number }

async function select(photoId: string, target: Target): Promise<Selection> {
  const init = { method: 'POST', signal: AbortSignal.timeout(180000) };
  if (target.kind === 'sky') return request<Selection>(`/api/photos/${photoId}/masks/sky`, init);
  if (target.kind === 'subject') return request<Selection>(`/api/photos/${photoId}/masks/subject`, init);
  if (target.kind === 'describe') return request<Selection>(`/api/photos/${photoId}/masks/describe`, { ...init, body: JSON.stringify({ text: target.text }) });
  throw new Error('The whole photo needs no selection.');
}

/** Run the selections (and removals) a set of commands needs. Steps that fail are kept, with
 * the reason, so the user sees exactly what will and will not happen. */
export async function prepare(photoId: string, commands: Command[], settings: EditSettings, size: { width: number; height: number },
  onStatus: (text: string) => void): Promise<Step[]> {
  const steps: Step[] = [];
  let masks = settings.masks.length, removals = settings.retouch.length;
  const below = settings.retouch.slice();
  for (const command of commands) {
    try {
      if (command.action === 'unsupported') { steps.push({ kind: 'failed', text: command.text, summary: command.reason }); continue; }
      if (command.action === 'remove') {
        if (removals >= MAX_RETOUCH) throw new Error(`Up to ${MAX_RETOUCH} removals per edit.`);
        onStatus(`Finding “${command.object}”…`);
        const found = await request<Selection>(`/api/photos/${photoId}/masks/describe`, { method: 'POST', signal: AbortSignal.timeout(180000), body: JSON.stringify({ text: command.object }) });
        onStatus(`Removing “${command.object}”…`);
        const components = [component('bitmap', { asset: found.asset, label: `“${command.object}”` })];
        const result = await generateRemoval(photoId, components, size, true, below);
        const layer: Omit<RetouchLayer, 'id'> = { name: `Remove “${command.object}”`, enabled: true, components, protect_subjects: true, variants: result.variants, selected: 0, model: result.model };
        below.push({ ...layer, id: `pending-${below.length}` });
        removals++;
        steps.push({ kind: 'remove', text: command.text, summary: `Remove “${command.object}” (${(found.coverage * 100).toFixed(1)}% of the photo)`, layer });
        continue;
      }
      const changes = describeAdjustments(command.adjustments);
      if (command.target.kind === 'whole') { steps.push({ kind: 'global', text: command.text, summary: `Whole photo: ${changes}`, adjustments: command.adjustments }); continue; }
      if (masks >= MAX_MASKS) throw new Error(`Up to ${MAX_MASKS} masks per edit.`);
      const name = describeTarget(command.target);
      onStatus(`Selecting ${name.toLowerCase()}…`);
      const found = await select(photoId, command.target);
      const label = command.target.kind === 'describe' ? `“${command.target.text}”` : command.target.kind === 'sky' ? 'Sky' : 'Subject';
      steps.push({
        kind: 'mask', text: command.text, summary: `${name} (${((command.target.invert ? 1 - found.coverage : found.coverage) * 100).toFixed(1)}% of the photo): ${changes}`,
        layer: { name, enabled: true, invert: command.target.invert, amount: 100, components: [component('bitmap', { asset: found.asset, label })], adjustments: { ...DEFAULT_LOCAL, ...command.adjustments } },
      });
      masks++;
    } catch (e) {
      steps.push({ kind: 'failed', text: command.text, summary: e instanceof Error ? e.message : 'This step failed.' });
    }
  }
  return steps;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The settings after a proposal, and the ids its new masks get (for the red overlay). */
export function applyProposal(settings: EditSettings, steps: Step[]): { settings: EditSettings; maskIds: string[] } {
  let next = settings;
  const maskIds: string[] = [];
  for (const step of steps) {
    if (step.kind === 'global') {
      const basic: BasicSettings = { ...next.basic };
      const detail = { ...next.detail };
      for (const [key, value] of Object.entries(step.adjustments) as [keyof LocalAdjustments, number][]) {
        if (key === 'sharpness') detail.sharpen_amount = clamp(detail.sharpen_amount + value, 0, 150);
        else if (key === 'exposure') basic.exposure = clamp(Math.round((basic.exposure + value) * 100) / 100, -5, 5);
        else basic[key] = clamp(basic[key] + value, -100, 100);
      }
      next = { ...next, basic, detail };
    } else if (step.kind === 'mask') {
      const id = newLayerId(next.masks);
      maskIds.push(id);
      next = { ...next, masks: [...next.masks, { ...step.layer, id }] };
    } else if (step.kind === 'remove') {
      next = addRetouch(next, { ...step.layer, id: newRetouchId(next.retouch) });
    }
  }
  return { settings: next, maskIds };
}
