/**
 * Natural-language editing (PLAN.md Phase 4): a small, deterministic, local parser that turns
 * phrases like "make the sky bluer and brighten her face a little" into known operations.
 * It never invents operations: anything it does not understand is reported as unsupported.
 *
 * Most commands become *local adjustments* (an AI mask + exact slider changes), which are
 * predictable; only "remove …" uses a generative model.
 */
import type { LocalAdjustments } from './settings';

export type Target =
  | { kind: 'whole' }
  | { kind: 'sky'; invert: boolean }
  | { kind: 'subject'; invert: boolean }          // invert: the background
  | { kind: 'describe'; text: string; invert: boolean };

export type Command =
  | { action: 'adjust'; target: Target; adjustments: Partial<LocalAdjustments>; effects: string[]; text: string }
  | { action: 'remove'; text: string; object: string }
  | { action: 'unsupported'; text: string; reason: string };

interface Effect { name: string; pattern: RegExp; delta: Partial<LocalAdjustments> }

// Order matters: specific phrases ("brighten the shadows") before general ones ("brighten").
const EFFECTS: Effect[] = [
  { name: 'recover highlights', pattern: /\b(?:recover|tone down|reduce|lower|bring down|tame|less)\s+(?:the\s+)?highlights?\b|\bhighlights?\s+down\b/, delta: { highlights: -50 } },
  { name: 'brighter highlights', pattern: /\b(?:more|boost|brighten|increase|raise)\s+(?:the\s+)?highlights?\b/, delta: { highlights: 30 } },
  { name: 'lift shadows', pattern: /\b(?:lift|open(?: up)?|brighten|recover|raise|boost|lighten)\s+(?:the\s+)?shadows?\b|\bshadows?\s+up\b|\bmore detail in (?:the\s+)?shadows?\b/, delta: { shadows: 50 } },
  { name: 'deepen shadows', pattern: /\b(?:deepen|darken|crush|lower)\s+(?:the\s+)?shadows?\b|\bdeeper shadows?\b/, delta: { shadows: -40 } },
  { name: 'brighter whites', pattern: /\b(?:brighter|cleaner|whiter)\s+whites?\b/, delta: { whites: 25 } },
  { name: 'deeper blacks', pattern: /\b(?:deeper|richer|darker)\s+blacks?\b/, delta: { blacks: -25 } },
  { name: 'more contrast', pattern: /\b(?:more|increase|add|boost)\s+(?:the\s+)?contrast\b|\b(?:punchier|punchy|contrastier|higher contrast|more punch)\b/, delta: { contrast: 25 } },
  { name: 'less contrast', pattern: /\b(?:less|reduce|lower|decrease)\s+(?:the\s+)?contrast\b|\b(?:flatter|lower contrast)\b/, delta: { contrast: -25 } },
  { name: 'dehaze', pattern: /\b(?:dehaze|(?:remove|reduce|cut)(?: through)? (?:the\s+)?haze|less (?:hazy|haze)|clear (?:up )?(?:the\s+)?haze)\b/, delta: { dehaze: 30 } },
  { name: 'add haze', pattern: /\b(?:more haze|hazier|dreamy|dreamier|misty)\b/, delta: { dehaze: -25 } },
  { name: 'more clarity', pattern: /\b(?:more|add|increase)\s+clarity\b|\b(?:clearer|more definition|more defined)\b/, delta: { clarity: 25 } },
  { name: 'more texture', pattern: /\b(?:more|add|increase)\s+(?:texture|detail)\b|\b(?:more detailed|crisper|crisp)\b/, delta: { texture: 25 } },
  { name: 'sharpen', pattern: /\b(?:sharpen|sharper|more sharpness)\b/, delta: { sharpness: 40 } },
  { name: 'soften', pattern: /\b(?:soften|softer|smooth(?:er)?(?: out)?|less texture)\b/, delta: { texture: -35, clarity: -15 } },
  { name: 'black and white', pattern: /\b(?:monochrome|black and white|black & white|b&w|grayscale|greyscale)\b/, delta: { saturation: -100 } },
  { name: 'less saturated', pattern: /\b(?:desaturate|less saturat\w*|less colou?rful|mute|muted|duller|less colou?rs?|tone down (?:the\s+)?colou?rs?)\b/, delta: { saturation: -30 } },
  { name: 'more saturated', pattern: /\b(?:more saturat\w*|saturate|more colou?rful|colou?rful|vibrant|more vibran\w*|pop|richer colou?rs?|more colou?rs?)\b/, delta: { saturation: 25 } },
  { name: 'bluer', pattern: /\b(?:bluer|more blue)\b/, delta: { temperature: -20, saturation: 10 } },
  { name: 'greener', pattern: /\b(?:greener|more green|lusher)\b/, delta: { tint: -20, saturation: 10 } },
  { name: 'more magenta', pattern: /\b(?:more magenta|pinker|more pink)\b/, delta: { tint: 20 } },
  { name: 'warmer', pattern: /\b(?:warmer|warm(?: it)? up|warm|more golden|golden|more orange|more yellow)\b/, delta: { temperature: 20 } },
  { name: 'cooler', pattern: /\b(?:cooler|cool(?: it)? down|colder|cool)\b/, delta: { temperature: -20 } },
  { name: 'brighter', pattern: /\b(?:brighten|brighter|lighten|lighter|more exposure|increase (?:the\s+)?exposure|more light|less dark|too dark|underexposed)\b/, delta: { exposure: 0.5 } },
  { name: 'darker', pattern: /\b(?:darken|darker|dim|dimmer|less bright|reduce (?:the\s+)?exposure|too bright|overexposed|tone (?:it\s+)?down)\b/, delta: { exposure: -0.5 } },
];

const REMOVE = /^(?:remove|erase|delete|get rid of|take out|clean up|eliminate|hide)\s+(.+)$/;
const UNSUPPORTED: [RegExp, string][] = [
  [/\bblur\b|\bbokeh\b|\bdepth of field\b/, 'Blurring is not supported yet.'],
  [/\b(?:add|insert|put|replace)\b/, 'Adding or replacing content is not supported yet (Phase 5).'],
  [/\b(?:crop|rotate|straighten|flip)\b/, 'Use the Crop & geometry panel for that.'],
];
const SOFT = /\b(?:slightly|a (?:little )?bit|a little|subtly|a touch|somewhat|gently|a tad)\b/;
const STRONG = /\b(?:much|a lot|lots|very|really|way|significantly|strongly|dramatically|heavily|super)\b/;
const STOPS = /([+-]?\d+(?:\.\d+)?)\s*(?:stops?|ev)\b/;
const FILLER = /\b(?:please|can you|could you|would you|i want(?: to)?|i'd like(?: to)?|let's|lets|make|makes|making|look|looks|it|this|the|a|an|to|in|on|of|for|from|at|up|down|more|less|add|increase|decrease|reduce|boost|lower|raise|bump|turn|give|so|that|is|are|be|just|too|kind of|kinda|little|bit|some|my|your|her|his|their|its|our|by|with|and|area|part|parts|bit|colou?rs?|tones?|vibe|feel|mood)\b/g;
const WHOLE = /^(?:photo|image|picture|shot|whole(?: thing| photo| image| picture)?|everything|overall|all|scene|frame)?$/;

function intensity(text: string): number {
  if (SOFT.test(text)) return 0.5;
  if (STRONG.test(text)) return 1.75;
  return 1;
}

function scaled(delta: Partial<LocalAdjustments>, factor: number): Partial<LocalAdjustments> {
  const out: Partial<LocalAdjustments> = {};
  for (const [key, value] of Object.entries(delta) as [keyof LocalAdjustments, number][]) {
    out[key] = key === 'exposure' ? Math.round(value * factor * 100) / 100 : Math.round(value * factor);
  }
  return out;
}

export function mergeAdjustments(a: Partial<LocalAdjustments>, b: Partial<LocalAdjustments>): Partial<LocalAdjustments> {
  const out = { ...a };
  for (const [key, value] of Object.entries(b) as [keyof LocalAdjustments, number][]) {
    const sum = (out[key] ?? 0) + value;
    out[key] = key === 'exposure' ? Math.max(-4, Math.min(4, Math.round(sum * 100) / 100)) : Math.max(-100, Math.min(100, sum));
  }
  return out;
}

/** The target phrase left after removing the effect words: "the sky", "her face", "everything except the sky". */
function parseTarget(rest: string): Target | null {
  let phrase = rest.replace(/[.!?"“”]/g, ' ').trim();
  let invert = false;
  const except = phrase.match(/\b(?:everything|all|anything)?\s*(?:except(?: for)?|but(?: not)?|other than|apart from)\s+(.+)$/);
  if (except) { invert = true; phrase = except[1]; }
  const words = phrase.replace(FILLER, ' ').replace(/\s+/g, ' ').trim();
  if (!invert && WHOLE.test(words)) return null;
  if (/\bsky\b|\bclouds?\b/.test(words)) return { kind: 'sky', invert };
  if (/\b(?:background|backdrop|surroundings)\b/.test(words)) return { kind: 'subject', invert: !invert };
  if (/\b(?:subject|foreground|main subject)\b/.test(words)) return { kind: 'subject', invert };
  if (!words) return null;
  return { kind: 'describe', text: words, invert };
}

export function targetKey(target: Target): string {
  return target.kind === 'whole' ? 'whole' : `${target.kind}:${target.kind === 'describe' ? target.text : ''}:${target.invert}`;
}

export function describeTarget(target: Target): string {
  if (target.kind === 'whole') return 'Whole photo';
  const base = target.kind === 'sky' ? 'Sky' : target.kind === 'subject' ? 'Subject' : `“${target.text}”`;
  if (target.kind === 'subject' && target.invert) return 'Background';
  return target.invert ? `Everything except ${base.toLowerCase()}` : base;
}

/** Split a request into clauses ("…, and …", "… then …"), keeping phrases like "black and white". */
function clauses(text: string): string[] {
  const protectedText = text.replace(/black and white/g, 'monochrome').replace(/black & white/g, 'monochrome');
  return protectedText.split(/\s*(?:[,;]|\band then\b|\bthen\b|\band also\b|\balso\b|\band\b|\bplus\b)\s*/).map(c => c.trim()).filter(Boolean);
}

/** Parse a request into commands. Clauses missing a target or an effect inherit them from the
 * clause before ("make the sky bluer and brighter", "brighten the people and the dog"). */
export function parseCommand(input: string): Command[] {
  const text = input.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!text) return [];
  const commands: Command[] = [];
  let previous: { target: Target | null; effects: Effect[]; remove: boolean; factor: number } | null = null;
  for (const clause of clauses(text)) {
    const cleaned = clause.replace(/^(?:please|can you|could you|would you)\s+/, '');
    const removal = cleaned.match(REMOVE);
    const effects: Effect[] = [];
    let rest = ` ${cleaned} `;
    if (!removal || EFFECTS.some(e => e.pattern.test(cleaned))) {
      for (const effect of EFFECTS) {
        if (effect.pattern.test(rest)) { effects.push(effect); rest = rest.replace(effect.pattern, ' '); }
      }
    }
    if (removal && !effects.length) {
      const object = removal[1].replace(/^(?:the|a|an|that|this|those|these)\s+/, '').trim();
      commands.push({ action: 'remove', text: clause, object });
      previous = { target: null, effects: [], remove: true, factor: 1 };
      continue;
    }
    const factor = intensity(cleaned);
    const stops = cleaned.match(STOPS);
    rest = rest.replace(SOFT, ' ').replace(STRONG, ' ').replace(STOPS, ' ');
    const target = parseTarget(rest);
    if (!effects.length) {
      const unsupported = UNSUPPORTED.find(([pattern]) => pattern.test(cleaned));
      if (unsupported) { commands.push({ action: 'unsupported', text: clause, reason: unsupported[1] }); previous = null; continue; }
      if (previous?.remove && target?.kind === 'describe') { commands.push({ action: 'remove', text: clause, object: target.text }); continue; }
      if (previous && previous.effects.length && target) { // "… and the dog": same effect, new target
        commands.push(adjust(clause, target, previous.effects, previous.factor, null));
        continue;
      }
      commands.push({ action: 'unsupported', text: clause, reason: 'I don’t know how to do that yet.' });
      previous = null;
      continue;
    }
    const resolved: Target | null = target ?? (previous && !previous.remove ? previous.target : null);
    commands.push(adjust(clause, resolved, effects, factor, stops ? Number(stops[1]) : null));
    previous = { target: resolved, effects, remove: false, factor };
  }
  return combine(commands);
}

function adjust(text: string, target: Target | null, effects: Effect[], factor: number, stops: number | null): Command {
  let adjustments: Partial<LocalAdjustments> = {};
  for (const effect of effects) adjustments = mergeAdjustments(adjustments, scaled(effect.delta, factor));
  if (stops !== null && adjustments.exposure !== undefined) adjustments.exposure = Math.sign(adjustments.exposure) * Math.min(4, Math.abs(stops));
  return { action: 'adjust', target: target ?? { kind: 'whole' }, adjustments, effects: effects.map(e => e.name), text };
}

/** One step per target: "make the sky bluer and brighter" is one sky mask with both changes. */
function combine(commands: Command[]): Command[] {
  const out: Command[] = [];
  for (const command of commands) {
    const last = out[out.length - 1];
    if (command.action === 'adjust' && last?.action === 'adjust' && targetKey(last.target) === targetKey(command.target)) {
      out[out.length - 1] = { ...last, adjustments: mergeAdjustments(last.adjustments, command.adjustments), effects: [...last.effects, ...command.effects], text: `${last.text}, ${command.text}` };
    } else out.push(command);
  }
  return out;
}

const LABELS: Record<keyof LocalAdjustments, string> = {
  exposure: 'Exposure', contrast: 'Contrast', highlights: 'Highlights', shadows: 'Shadows', whites: 'Whites', blacks: 'Blacks',
  temperature: 'Temp', tint: 'Tint', saturation: 'Saturation', clarity: 'Clarity', texture: 'Texture', dehaze: 'Dehaze', sharpness: 'Sharpness',
};
/** "Exposure +0.50, Temp −20" */
export function describeAdjustments(adjustments: Partial<LocalAdjustments>): string {
  return (Object.entries(adjustments) as [keyof LocalAdjustments, number][]).filter(([, v]) => v !== 0).map(([key, value]) => {
    const text = key === 'exposure' ? Math.abs(value).toFixed(2) : String(Math.abs(value));
    return `${LABELS[key]} ${value > 0 ? '+' : '−'}${text}`;
  }).join(', ');
}

export const EXAMPLES = ['make the sky bluer', 'brighten the subject a little', 'darken the background', 'warmer and more contrast', 'remove the pole'];
