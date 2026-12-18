import type { BlitzEvent, SessionRecord, Side } from '../types';

export const SIDES: Side[] = ['backend', 'frontend'];

export interface Cursor {
  path: string;
  o: number;
  a: number;
}

export interface Frame {
  files: Record<Side, Map<string, string>>;
  /** File shown in each editor (last active non-null path). */
  active: Record<Side, string | null>;
  cursor: Record<Side, Cursor | null>;
  /** Last edit per side, for highlighting what just changed. */
  lastEdit: Record<Side, { path: string; o: number; len: number; t: number } | null>;
  /** Window (VS Code instance) that typed last on each side: cursor and active file follow it. */
  writer: Record<Side, string | null>;
  /** When each file was last changed by an edit, to spot stale disk snapshots. */
  editedAt: Record<Side, Map<string, number>>;
  focus: string | null;
  /** Edits skipped because they did not fit the rebuilt state. */
  desync: number;
  /** Disk snapshots ignored as autosave lag (recorder < v0.2). */
  staleSnapshots: number;
  /** Reloads from disk recorded by the editor (dirty === false), e.g. a second window. */
  echoes: number;
}

function emptyFrame(): Frame {
  return {
    files: { backend: new Map(), frontend: new Map() },
    active: { backend: null, frontend: null },
    cursor: { backend: null, frontend: null },
    lastEdit: { backend: null, frontend: null },
    editedAt: { backend: new Map(), frontend: new Map() },
    writer: { backend: null, frontend: null },
    focus: null,
    desync: 0,
    staleSnapshots: 0,
    echoes: 0,
  };
}

function clone(f: Frame): Frame {
  return {
    files: { backend: new Map(f.files.backend), frontend: new Map(f.files.frontend) },
    active: { ...f.active },
    cursor: { ...f.cursor },
    lastEdit: { ...f.lastEdit },
    editedAt: { backend: new Map(f.editedAt.backend), frontend: new Map(f.editedAt.frontend) },
    writer: { ...f.writer },
    focus: f.focus,
    desync: f.desync,
    staleSnapshots: f.staleSnapshots,
    echoes: f.echoes,
  };
}

const isSide = (s: string): s is Side => s === 'backend' || s === 'frontend';

/**
 * A disk snapshot right after typing in that file is usually autosave lagging behind the editor
 * (or a second window echoing it): applying it would roll the file back.
 */
const LIVE_EDIT_MS = 3000;

function apply(f: Frame, ev: BlitzEvent): void {
  if (ev.type === 'focus') {
    f.focus = ev.pane;
    return;
  }
  if (!isSide(ev.src)) return;
  const side = ev.src;
  const files = f.files[side];
  const editedAt = f.editedAt[side];
  // Recorder >= 0.3: a change that left the document clean is usually a reload from disk. From another
  // window it is an echo of typing already applied: skip it. From the window that is typing it is real:
  // VS Code reports the first keystroke after every autosave as clean (the dirty flag lags the change),
  // and skipping those desynced the whole file (2026-12-18: 566 lost keystrokes). The length check below
  // still rejects anything that does not fit.
  if ((ev.type === 'edit' || ev.type === 'full') && ev.dirty === false && !ev.reason
    && ev.win && f.writer[side] && ev.win !== f.writer[side]) {
    f.echoes++;
    return;
  }
  // Cursor and active file come from the window that is actually typing.
  if ((ev.type === 'cursor' || ev.type === 'active') && ev.win && f.writer[side] && ev.win !== f.writer[side]) return;
  switch (ev.type) {
    case 'snapshot': {
      if (!ev.initial && ev.t - (editedAt.get(ev.path) ?? -Infinity) < LIVE_EDIT_MS && files.get(ev.path) !== ev.content) {
        f.staleSnapshots++;
        break;
      }
      files.set(ev.path, ev.content);
      break;
    }
    case 'full': {
      // Keyframes carry how much the change inserted/deleted: they must fit the current length.
      const cur = files.get(ev.path);
      if (cur !== undefined && typeof ev.ins === 'number' && cur.length + ev.ins - (ev.del ?? 0) !== ev.content.length) {
        f.desync++;
        break;
      }
      files.set(ev.path, ev.content);
      editedAt.set(ev.path, ev.t);
      if (ev.win) f.writer[side] = ev.win;
      f.lastEdit[side] = { path: ev.path, o: 0, len: 0, t: ev.t };
      break;
    }
    case 'edit': {
      const cur = files.get(ev.path) ?? '';
      // The edit was made on a buffer of length len - inserted + replaced. Anything else means this
      // event does not belong to the state we are rebuilding (e.g. a second window echoing a reload).
      if (typeof ev.len === 'number' && cur.length !== ev.len - ev.x.length + ev.l) {
        f.desync++;
        break;
      }
      files.set(ev.path, cur.slice(0, ev.o) + ev.x + cur.slice(ev.o + ev.l));
      editedAt.set(ev.path, ev.t);
      if (ev.win) f.writer[side] = ev.win;
      f.lastEdit[side] = { path: ev.path, o: ev.o, len: ev.x.length, t: ev.t };
      if (!f.active[side]) f.active[side] = ev.path;
      break;
    }
    case 'delete':
      for (const k of [...files.keys()]) if (k === ev.path || k.startsWith(ev.path + '/')) files.delete(k);
      break;
    case 'active':
      if (ev.path) f.active[side] = ev.path;
      break;
    case 'cursor':
      f.cursor[side] = { path: ev.path, o: ev.o, a: ev.a };
      f.active[side] = ev.path;
      break;
  }
}

const CHECKPOINT_EVERY = 250;

/** Rebuilds workspace state at any moment of a recorded session. */
export class ReplayEngine {
  readonly events: BlitzEvent[];
  readonly t0: number;
  readonly duration: number;
  /** First file edited on each side: what the editor shows before anything is focused. */
  readonly firstEdited: Record<Side, string | null> = { backend: null, frontend: null };
  private checkpoints: { idx: number; frame: Frame }[] = [];
  private cur: { idx: number; frame: Frame };

  constructor(rec: SessionRecord) {
    this.events = rec.events
      .map((e, i) => ({ e, i }))
      .sort((a, b) => a.e.t - b.e.t || a.i - b.i)
      .map(({ e }) => e);
    this.t0 = rec.startedAt;
    const last = this.events.length ? this.events[this.events.length - 1].t : rec.startedAt;
    this.duration = Math.max((rec.endedAt ?? last) - rec.startedAt, last - rec.startedAt, 1);
    for (const ev of this.events) {
      if ((ev.type === 'edit' || ev.type === 'full' || ev.type === 'active' || (ev.type === 'snapshot' && !ev.initial)) && isSide(ev.src) && ev.path && !this.firstEdited[ev.src]) {
        this.firstEdited[ev.src] = ev.path;
      }
    }
    const f = emptyFrame();
    this.checkpoints.push({ idx: -1, frame: clone(f) });
    this.events.forEach((ev, i) => {
      apply(f, ev);
      if ((i + 1) % CHECKPOINT_EVERY === 0) this.checkpoints.push({ idx: i, frame: clone(f) });
    });
    this.cur = { idx: -1, frame: clone(this.checkpoints[0].frame) };
  }

  /** Index of the last event at or before session time `ms`. */
  indexAt(ms: number): number {
    const t = this.t0 + ms;
    let lo = 0, hi = this.events.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.events[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  frameAt(ms: number): Frame {
    const target = this.indexAt(ms);
    if (target < this.cur.idx || target - this.cur.idx > CHECKPOINT_EVERY * 2) {
      let cp = this.checkpoints[0];
      for (const c of this.checkpoints) if (c.idx <= target) cp = c; else break;
      this.cur = { idx: cp.idx, frame: clone(cp.frame) };
    }
    for (let i = this.cur.idx + 1; i <= target; i++) apply(this.cur.frame, this.events[i]);
    this.cur.idx = target;
    return this.cur.frame;
  }

  /** Session time of the next event after `ms` (for skipping idle time). */
  nextEventAfter(ms: number): number | null {
    const i = this.indexAt(ms) + 1;
    return i < this.events.length ? this.events[i].t - this.t0 : null;
  }
}
