import type { MatchStrength } from '../types/api';

const LABELS: Record<MatchStrength, string> = { strong: 'Strong match', possible: 'Possible match', weak: 'Weak match' };

export function MatchLabel({ match, score }: { match?: MatchStrength | null; score?: number | null }) {
  if (!match) return score != null ? <small title="Similarity score, not a confidence percentage">{score.toFixed(3)}</small> : null;
  return <small className={`match ${match}`} title={score != null ? `Similarity ${score.toFixed(3)}` : undefined}>{LABELS[match]}</small>;
}
