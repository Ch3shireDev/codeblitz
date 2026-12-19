import { useEffect, useState } from 'react';
import { api } from '../api';
import type { SnippetInfo } from '../types';

const SCOPE_LABEL: Record<string, string> = {
  csharp: 'C#', typescript: 'TS', typescriptreact: 'TSX', javascript: 'JS', html: 'HTML', python: 'Python', go: 'Go', java: 'Java',
};

/** Cheat sheet of the VS Code snippets mounted from ./snippets (reloaded on every open). */
export function Snippets() {
  const [list, setList] = useState<SnippetInfo[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    api.snippets().then(setList).catch(() => setList([]));
  }, []);
  if (!list) return <p className="muted pad">…</p>;
  return (
    <div className="snippets">
      <p className="muted small">
        Wpisz prefiks w VS Code i naciśnij <kbd>Tab</kbd>. Własne dodasz przez
        <i> Snippets: Configure Snippets</i>; trafiają do katalogu <code>snippets/</code> w repo i przetrwają scramble.
      </p>
      {list.length === 0 && <p className="muted">Brak snippetów w <code>snippets/</code>.</p>}
      <ul className="plain">
        {list.map((s) => {
          const key = s.file + s.name;
          return (
            <li key={key} className="snippet">
              <button className="snippet-head" onClick={() => setOpen(open === key ? null : key)}>
                <code className="prefix">{s.prefix.join(', ')}</code>
                <span className={`tag scope-${s.scope.split(',')[0]}`}>{s.scope.split(',').map((x) => SCOPE_LABEL[x.trim()] ?? x).join('/')}</span>
                <span className="desc">{s.description || s.name}</span>
              </button>
              {open === key && <pre className="snippet-body">{s.body}</pre>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
