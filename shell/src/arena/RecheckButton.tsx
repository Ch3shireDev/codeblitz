import { api } from '../api';
import type { ArenaState } from '../types';

/** ⟳: ask the judge to check these splits right now. */
export function RecheckButton({ state, ids, label, className = '' }: { state: ArenaState; ids?: string[]; label?: string; className?: string }) {
  const busy = ids ? ids.some((id) => (state.checking ?? []).includes(id)) : (state.checking ?? []).length > 0;
  const disabled = state.phase !== 'running' || busy;
  return (
    <button
      className={`recheck ${busy ? 'busy' : ''} ${className}`}
      disabled={disabled}
      title={state.phase !== 'running' ? 'Sprawdzanie działa w trakcie próby' : ids ? 'Sprawdź ten etap teraz' : 'Sprawdź wszystkie etapy teraz'}
      onClick={(e) => {
        e.stopPropagation();
        api.check(ids).catch(() => {});
      }}
    >
      <span className="recheck-icon">⟳</span>{label && <span>{label}</span>}
    </button>
  );
}
