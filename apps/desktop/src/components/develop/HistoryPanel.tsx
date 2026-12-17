import type { HistoryEntry } from '../../develop/useEdit';

export function HistoryPanel({ entries, current, onSelect }: { entries: HistoryEntry[]; current: number; onSelect: (revision: number) => void }) {
  return <ol className="history" reversed aria-label="Edit history">
    {[...entries].reverse().map(entry => <li key={entry.revision}>
      <button className={entry.revision === current ? 'current' : entry.revision > current ? 'future' : ''}
        aria-current={entry.revision === current ? 'step' : undefined} onClick={() => onSelect(entry.revision)}>{entry.label}</button>
    </li>)}
  </ol>;
}
