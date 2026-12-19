import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { averageOf, fmtDate, fmtTime } from '../format';
import type { SessionSummary, StackInfo } from '../types';
import { stackKey, stackLabel, stackOf } from '../stacks';

export function History() {
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
  const [stacks, setStacks] = useState<StackInfo[]>([]);
  const reload = () => api.sessions().then(setSessions).catch(() => setSessions([]));
  useEffect(() => {
    void reload();
    api.stacks().then(setStacks).catch(() => {});
  }, []);

  // Records are per task AND stack: ASP.NET + Angular and Go + React are different races.
  const byTask = useMemo(() => {
    const m = new Map<string, SessionSummary[]>();
    for (const s of sessions ?? []) {
      const key = `${s.taskId}|${stackKey(stackOf(s))}`;
      m.set(key, [...(m.get(key) ?? []), s]);
    }
    return [...m.entries()];
  }, [sessions]);

  if (!sessions) return <div className="boot">…</div>;
  if (!sessions.length) return <div className="center"><div className="card"><h2>Brak prób</h2><p>Wróć do <a href="#/">Areny</a> i zrób pierwszy scramble.</p></div></div>;

  const download = async (id: string) => {
    const rec = await api.session(id);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(rec)], { type: 'application/json' }));
    a.download = `codeblitz-${rec.taskId}-${rec.id}.json`;
    a.click();
  };
  const remove = async (id: string) => {
    if (!confirm('Usunąć tę próbę na stałe?')) return;
    await api.deleteSession(id);
    void reload();
  };

  return (
    <div className="history">
      {byTask.map(([key, list]) => <TaskHistory key={key} list={list} stack={stackLabel(stacks, stackOf(list[0]))} onDownload={download} onDelete={remove} />)}
    </div>
  );
}

function TaskHistory({ list, stack, onDownload, onDelete }: { list: SessionSummary[]; stack: string; onDownload: (id: string) => void; onDelete: (id: string) => void }) {
  const finished = list.filter((s) => s.status !== 'running');
  const times = finished.map((s) => (s.status === 'solved' ? s.totalMs : null));
  const solved = finished.filter((s) => s.status === 'solved');
  const pb = solved.reduce<SessionSummary | null>((a, s) => (!a || s.totalMs! < a.totalMs! ? s : a), null);
  const mean = solved.length ? solved.reduce((a, s) => a + s.totalMs!, 0) / solved.length : null;
  const ao5 = averageOf(times, 5);
  const ao12 = averageOf(times, 12);

  // Sum of best segments: the theoretical best if every stage went like its best attempt.
  const bestSeg = new Map<string, { name: string; ms: number }>();
  for (const s of finished) {
    const r = s.splits.filter((x) => x.at !== null).sort((a, b) => a.at! - b.at!);
    r.forEach((x, i) => {
      const seg = x.at! - (i ? r[i - 1].at! : 0);
      if (seg < (bestSeg.get(x.id)?.ms ?? Infinity)) bestSeg.set(x.id, { name: x.name, ms: seg });
    });
  }
  const splitCount = list[0]?.splits.length ?? 0;
  const sob = bestSeg.size === splitCount && splitCount > 0 ? [...bestSeg.values()].reduce((a, b) => a + b.ms, 0) : null;

  const avg = (v: number | null) => (v === null ? '—' : v === Infinity ? 'DNF' : fmtTime(v));

  return (
    <section className="task-history">
      <h2>{list[0].taskTitle} <span className="muted stack-label">{stack}</span></h2>
      <div className="stats">
        <Stat label="PB" value={fmtTime(pb?.totalMs ?? null)} />
        <Stat label="ao5" value={avg(ao5)} />
        <Stat label="ao12" value={avg(ao12)} />
        <Stat label="średnia" value={fmtTime(mean)} />
        <Stat label="suma najlepszych segmentów" value={fmtTime(sob)} />
        <Stat label="ułożone / próby" value={`${solved.length} / ${finished.length}`} />
      </div>
      <table className="sessions">
        <thead>
          <tr>
            <th>#</th><th>data</th><th>czas</th>
            {list[0].splits.map((s) => <th key={s.id} className="split-col" title={s.name}>{s.name.replace(/^(API|UI): /, '$1 ')}</th>)}
            <th />
          </tr>
        </thead>
        <tbody>
          {list.map((s, i) => (
            <tr key={s.id} className={s.id === pb?.id ? 'pb' : ''}>
              <td className="num muted">{list.length - i}</td>
              <td>{fmtDate(s.startedAt)}</td>
              <td className="num strong">{s.status === 'solved' ? fmtTime(s.totalMs) : s.status === 'dnf' ? 'DNF' : '…'}</td>
              {s.splits.map((x) => <td key={x.id} className={`num ${bestSeg.get(x.id) ? '' : ''}`}>{fmtTime(x.at, 1)}</td>)}
              <td className="actions">
                <a className="button small" href={`#/replay/${s.id}`}>▶ replay</a>
                <button className="ghost small" onClick={() => onDownload(s.id)} title="Eksport JSON">⤓</button>
                <button className="ghost small" onClick={() => onDelete(s.id)} title="Usuń">✕</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="stat"><div className="stat-value">{value}</div><div className="stat-label">{label}</div></div>;
}
