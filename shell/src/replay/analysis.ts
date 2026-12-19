import { sameStack, stackOf } from '../stacks';
import type { BlitzEvent, SessionRecord, SessionSummary, Side } from '../types';

export interface Gap { from: number; to: number }
export interface Band { from: number; to: number; side: Side }

export interface Analysis {
  duration: number;
  typed: Record<Side, number>;
  deleted: Record<Side, number>;
  edits: Record<Side, number>;
  undo: number;
  saves: number;
  /** Single edits inserting a block at once: snippet expansions and pastes. */
  blocks: { n: number; chars: number };
  fileEdits: { side: Side; path: string; n: number }[];
  focus: Record<string, number>;
  focusSwitches: number;
  idle: Gap[];
  buildRed: Band[];
  terminal: { t: number; side: string; cmd: string; exit?: number }[];
  failures: { t: number; id: string; message: string }[];
  segments: { id: string; name: string; at: number | null; seg: number | null; bestSeg: number | null }[];
  activity: { bucketMs: number; backend: number[]; frontend: number[] };
  insights: string[];
  rechecks: number;
}

const IDLE_MS = 15_000;
const BLOCK_CHARS = 30;

/** Judge messages embed generated test data (names, ids, stack frames): strip it so repeats group together. */
export function normalizeMessage(m: string): string {
  return m
    .replace(/\b[A-Z][a-z]+[0-9a-z]{5}\d+\b/g, '‹imię›')
    .replace(/\/\d+\b/g, '/{id}')
    .replace(/ —\s+at .*$/, '');
}
const ACTIVE_TYPES = new Set(['edit', 'full', 'snapshot', 'cursor', 'active', 'save', 'term', 'focus']);

export function analyze(rec: SessionRecord, events: BlitzEvent[], duration: number, others: SessionSummary[] = []): Analysis {
  const t0 = rec.startedAt;
  const typed = { backend: 0, frontend: 0 };
  const deleted = { backend: 0, frontend: 0 };
  const edits = { backend: 0, frontend: 0 };
  let undo = 0, saves = 0;
  const blocks = { n: 0, chars: 0 };
  let rechecks = 0;
  const fileEdits = new Map<string, { side: Side; path: string; n: number }>();
  const focus: Record<string, number> = {};
  let focusSwitches = 0;
  let lastFocus: { pane: string; t: number } | null = null;
  const idle: Gap[] = [];
  let lastActive = 0;
  const buildRed: Band[] = [];
  const redSince: Partial<Record<Side, number>> = {};
  const terminal: Analysis['terminal'] = [];
  const failures: Analysis['failures'] = [];
  const seenFail = new Set<string>();
  const buckets = 160;
  const bucketMs = Math.max(1000, Math.ceil(duration / buckets));
  const activity = { bucketMs, backend: new Array(Math.ceil(duration / bucketMs) + 1).fill(0), frontend: new Array(Math.ceil(duration / bucketMs) + 1).fill(0) };

  for (const ev of events) {
    const ms = ev.t - t0;
    if (ms < 0) continue;
    const side = ev.src as Side;
    if (ACTIVE_TYPES.has(ev.type) && !(ev.type === 'snapshot' && ev.initial)) {
      if (ms - lastActive > IDLE_MS) idle.push({ from: lastActive, to: ms });
      lastActive = ms;
    }
    switch (ev.type) {
      case 'edit':
      case 'full': {
        if (ev.dirty === false && !ev.reason) break; // reload from disk, not typing
        const ins = ev.type === 'edit' ? ev.x.length : ev.ins ?? 0;
        const del = ev.type === 'edit' ? ev.l : ev.del ?? 0;
        typed[side] += ins;
        deleted[side] += del;
        edits[side]++;
        if (ev.reason === 'undo') undo++;
        else if (ev.type === 'edit' && ev.x.length >= BLOCK_CHARS && !ev.reason) {
          blocks.n++;
          blocks.chars += ev.x.length;
        }
        const key = `${side}:${ev.path}`;
        const fe = fileEdits.get(key) ?? { side, path: ev.path, n: 0 };
        fe.n++;
        fileEdits.set(key, fe);
        const b = Math.floor(ms / bucketMs);
        if (activity[side]) activity[side][b] = (activity[side][b] ?? 0) + 1;
        break;
      }
      case 'save': saves++; break;
      case 'recheck': rechecks++; break;
      case 'focus':
        if (lastFocus) focus[lastFocus.pane] = (focus[lastFocus.pane] ?? 0) + ms - lastFocus.t;
        if (lastFocus && lastFocus.pane !== ev.pane) focusSwitches++;
        lastFocus = { pane: ev.pane, t: ms };
        break;
      case 'build':
        if (ev.status === 'error' && redSince[side] === undefined) redSince[side] = ms;
        if (ev.status !== 'error' && redSince[side] !== undefined) {
          buildRed.push({ from: redSince[side]!, to: ms, side });
          delete redSince[side];
        }
        break;
      case 'term': terminal.push({ t: ms, side: ev.src, cmd: ev.cmd }); break;
      case 'termEnd': {
        const t = [...terminal].reverse().find((x) => x.cmd === ev.cmd && x.exit === undefined);
        if (t) t.exit = ev.exit;
        break;
      }
      case 'check': {
        const key = ev.id + normalizeMessage(ev.message ?? '');
        if (ev.ok === false && ev.message && !seenFail.has(key)) {
          seenFail.add(key);
          failures.push({ t: ms, id: ev.id, message: ev.message });
        }
        break;
      }
    }
  }
  if (lastFocus) focus[lastFocus.pane] = (focus[lastFocus.pane] ?? 0) + duration - lastFocus.t;
  for (const s of Object.keys(redSince) as Side[]) buildRed.push({ from: redSince[s]!, to: duration, side: s });
  if (duration - lastActive > IDLE_MS) idle.push({ from: lastActive, to: duration });

  // Segments: time between consecutive splits (in the order they were reached), vs best segment ever.
  const reached = rec.splits.filter((s) => s.at !== null).sort((a, b) => a.at! - b.at!);
  const segOf = (splits: SessionSummary['splits']) => {
    const r = splits.filter((s) => s.at !== null).sort((a, b) => a.at! - b.at!);
    const out = new Map<string, number>();
    r.forEach((s, i) => out.set(s.id, s.at! - (i ? r[i - 1].at! : 0)));
    return out;
  };
  const best = new Map<string, number>();
  for (const o of others) {
    if (o.id === rec.id || o.taskId !== rec.taskId || !sameStack(o, stackOf(rec))) continue;
    for (const [id, v] of segOf(o.splits)) best.set(id, Math.min(best.get(id) ?? Infinity, v));
  }
  const mySeg = segOf(rec.splits);
  const segments = rec.splits.map((s) => ({ id: s.id, name: s.name, at: s.at, seg: mySeg.get(s.id) ?? null, bestSeg: best.get(s.id) ?? null }));

  const a: Analysis = {
    duration, typed, deleted, edits, undo, saves, blocks,
    fileEdits: [...fileEdits.values()].sort((x, y) => y.n - x.n),
    focus, focusSwitches, idle, buildRed, terminal, failures, segments, activity, insights: [], rechecks,
  };
  a.insights = insights(a, reached.length, rec);
  return a;
}

function pct(part: number, whole: number) {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

function secs(ms: number) {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`;
}

function insights(a: Analysis, reached: number, rec: SessionRecord): string[] {
  const out: string[] = [];
  const segs = a.segments.filter((s) => s.seg !== null);
  if (segs.length) {
    const worst = segs.reduce((x, y) => (y.seg! > x.seg! ? y : x));
    out.push(`Najdłuższy etap: „${worst.name}” — ${secs(worst.seg!)} (${pct(worst.seg!, a.duration)}% czasu).`);
    const lost = segs.filter((s) => s.bestSeg !== null && s.seg! - s.bestSeg > 5000).sort((x, y) => (y.seg! - y.bestSeg!) - (x.seg! - x.bestSeg!));
    if (lost[0]) out.push(`Najwięcej straty względem najlepszego segmentu: „${lost[0].name}” (+${secs(lost[0].seg! - lost[0].bestSeg!)}).`);
    const gold = segs.filter((s) => s.bestSeg !== null && s.seg! < s.bestSeg);
    if (gold.length) out.push(`Nowe najlepsze segmenty: ${gold.map((s) => `„${s.name}”`).join(', ')}.`);
  }
  if (reached < rec.splits.length && rec.status !== 'solved') out.push(`Nieukończone etapy: ${rec.splits.filter((s) => s.at === null).map((s) => s.name).join(', ')}.`);
  const idleTotal = a.idle.reduce((s, g) => s + g.to - g.from, 0);
  if (idleTotal > 0) out.push(`Przerwy dłuższe niż 15 s: ${a.idle.length}× (łącznie ${secs(idleTotal)}, ${pct(idleTotal, a.duration)}% czasu) — tam szukaj momentów zawahania.`);
  for (const side of ['backend', 'frontend'] as const) {
    const red = a.buildRed.filter((b) => b.side === side).reduce((s, b) => s + b.to - b.from, 0);
    if (red > 10_000) out.push(`Build ${side === 'backend' ? 'backendu' : 'frontendu'} był czerwony przez ${secs(red)}.`);
  }
  const totalTyped = a.typed.backend + a.typed.frontend;
  const totalDel = a.deleted.backend + a.deleted.frontend;
  if (totalTyped > 0) out.push(`Wpisane znaki: ${totalTyped}, usunięte: ${totalDel} (${pct(totalDel, totalTyped)}%). ${pct(totalDel, totalTyped) > 35 ? 'Dużo poprawek — może warto przećwiczyć ten fragment na sucho.' : ''}`.trim());
  if (a.focusSwitches > 0) out.push(`Przełączenia między panelami: ${a.focusSwitches}.`);
  const failedCmds = a.terminal.filter((t) => t.exit !== undefined && t.exit !== 0);
  if (failedCmds.length) out.push(`Nieudane polecenia w terminalu: ${failedCmds.length} (${failedCmds.slice(0, 3).map((c) => '`' + c.cmd + '`').join(', ')}).`);
  if (a.undo > 20) out.push(`Cofnięcia (undo): ${a.undo}.`);
  if (a.rechecks > 0) out.push(`Ręczne sprawdzenia (⟳): ${a.rechecks}.`);
  if (a.blocks.n > 0) out.push(`Wstawienia blokowe (snippety, wklejki): ${a.blocks.n}×, ${a.blocks.chars} znaków (${pct(a.blocks.chars, totalTyped)}% wpisanego kodu).`);
  return out;
}
