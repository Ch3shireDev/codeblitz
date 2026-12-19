import { useEffect, useMemo, useState } from 'react';
import { marked } from 'marked';
import { api } from '../api';
import { fmtTime } from '../format';
import { specFor, stackInfo } from '../stacks';
import type { ArenaState, SessionSummary, StackChoice, StackInfo, TaskInfo } from '../types';

type Files = { path: string; content: string }[];

/**
 * First screen of the arena: pick the task and both stacks, read the whole spec and see the templates'
 * main files, and only then scramble (and wait for the dev servers).
 */
export function Picker({ state, tasks, stacks, taskId, setTaskId, stack, setStack, best, onScramble, onContinue, onClose }: {
  state: ArenaState; tasks: TaskInfo[]; stacks: StackInfo[];
  taskId: string; setTaskId: (id: string) => void;
  stack: StackChoice; setStack: (c: StackChoice) => void;
  best: { pb: SessionSummary | null; count: number };
  onScramble: () => void; onContinue: (() => void) | null; onClose: (() => void) | null;
}) {
  const task = tasks.find((t) => t.id === taskId);
  const [files, setFiles] = useState<Record<'backend' | 'frontend', Files> | null>(null);
  useEffect(() => {
    if (!taskId) return;
    let cancelled = false;
    setFiles(null);
    api.preview(taskId, stack).then((f) => { if (!cancelled) setFiles(f); }).catch(() => { if (!cancelled) setFiles({ backend: [], frontend: [] }); });
    return () => { cancelled = true; };
  }, [taskId, stack.backend, stack.frontend]); // eslint-disable-line react-hooks/exhaustive-deps

  const specHtml = useMemo(() => (task ? marked.parse(specFor(task, stacks, stack), { async: false }) as string : ''), [task, stacks, stack]);
  const blocked = (['backend', 'frontend'] as const).map((side) => task?.unsupported?.[`${side}:${stack[side]}`]).filter(Boolean);

  // Picking a task whose template the current stack lacks: switch that side to the first stack that has one.
  useEffect(() => {
    if (!task) return;
    let next = stack;
    for (const side of ['backend', 'frontend'] as const) {
      if (!task.unsupported?.[`${side}:${next[side]}`]) continue;
      const ok = stacks.find((s) => s.side === side && !task.unsupported?.[`${side}:${s.id}`]);
      if (ok) next = { ...next, [side]: ok.id };
    }
    if (next !== stack) setStack(next);
  }, [task, stacks]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="task-picker">
      <aside className="picker-side">
        <h2>Zadanie</h2>
        <div className="picker-tasks">
          {tasks.map((t) => (
            <button key={t.id} className={`picker-task ${t.id === taskId ? 'active' : ''}`} onClick={() => setTaskId(t.id)}>
              <b>{t.title}</b>
              {t.difficulty && <span className="muted"> · {t.difficulty}</span>}
              <span className="muted small">{t.summary}</span>
            </button>
          ))}
        </div>
        {(['backend', 'frontend'] as const).map((side) => (
          <div key={side} className="picker-stacks">
            <h3>{side === 'backend' ? 'Backend' : 'Frontend'}</h3>
            <div className="picker-chips">
              {stacks.filter((s) => s.side === side).map((s) => {
                const why = task?.unsupported?.[`${side}:${s.id}`];
                return (
                  <button key={s.id} disabled={!!why} title={why ?? `${s.language} · ${s.devServer}`}
                    className={`chip ${stack[side] === s.id ? 'active' : ''}`} onClick={() => setStack({ ...stack, [side]: s.id })}>
                    {s.label}<span className="muted small"> {s.language}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
        <div className="picker-actions">
          {blocked.length > 0 && <p className="error-text">{blocked.join('; ')}</p>}
          <p className="muted">
            {best.pb ? <>PB na tym stosie: <b>{fmtTime(best.pb.totalMs)}</b> · ułożone {best.count}×</> : 'Pierwsza próba na tym stosie.'}
          </p>
          {onContinue && <button className="primary big" onClick={onContinue}>▶ Dalej (już przygotowane)</button>}
          <button className={`big ${onContinue ? '' : 'primary'}`} disabled={!task || blocked.length > 0 || state.phase === 'preparing'} onClick={onScramble}>
            🔀 Scramble: {stackInfo(stacks, 'backend', stack.backend).label} + {stackInfo(stacks, 'frontend', stack.frontend).label}
          </button>
          {onClose && <button className="ghost" onClick={onClose}>Anuluj</button>}
        </div>
      </aside>
      <section className="picker-spec spec" dangerouslySetInnerHTML={{ __html: specHtml }} />
      <section className="picker-files">
        {(['backend', 'frontend'] as const).map((side) => (
          <div key={side} className="picker-file">
            <header>{side === 'backend' ? 'Backend' : 'Frontend'} · {stackInfo(stacks, side, stack[side]).label}</header>
            {!files ? <p className="muted">…</p> : files[side].length === 0 ? <p className="muted">brak szablonu</p> : files[side].map((f) => (
              <div key={f.path}>
                <div className="picker-path">{f.path}</div>
                <pre>{f.content}</pre>
              </div>
            ))}
          </div>
        ))}
      </section>
    </div>
  );
}
