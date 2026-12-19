import { EventEmitter } from 'node:events';
import path from 'node:path';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { Judge } from './judge.ts';
import { LogCollapser } from './logcollapse.ts';
import { LogTail, type BuildStatus } from './logs.ts';
import type { TaskDef, TestRun } from './tasks.ts';
import { compileLogs, mainFiles, runFor, templateDir, type StackDef } from './stacks.ts';
import { resetTestRuns, resetWorkspace, restartDevServer, snapshotWorkspace, writeRunConfig, type WorkspacePaths } from './workspace.ts';
import type { BlitzEvent, CheckState, Phase, SessionRecord, SessionSummary, Side, StackChoice } from './types.ts';

const SIDES: Side[] = ['backend', 'frontend'];
const MAX_LOG_LINES = 20000; // dotnet watch rebuilds on every autosave: an hour-long session logs a lot

export interface ArenaConfig {
  paths: WorkspacePaths;
  dataDir: string;
  api: string;
  app: string;
  ide: Record<Side, string>;
}

export interface EnvStatus {
  api: boolean;
  app: boolean;
  ideBackend: boolean;
  ideFrontend: boolean;
  build: Record<Side, BuildStatus>;
  buildErrors: Record<Side, string[]>;
}

export interface ArenaState {
  phase: Phase;
  taskId: string | null;
  /** Stack of each side: chosen at scramble, what the workspaces currently hold. */
  stack: StackChoice;
  sessionId: string | null;
  startedAt: number | null;
  inspectionEndsAt: number | null;
  endedAt: number | null;
  totalMs: number | null;
  status: SessionRecord['status'] | null;
  splits: SessionRecord['splits'];
  checks: CheckState[];
  env: EnvStatus;
  message: string | null;
  /** Splits being checked on demand right now (spinner in the UI). */
  checking: string[];
  /** The split the judge is running at this moment (either cycle or on demand). */
  current: string | null;
  serverNow: number;
}

async function probe(url: string, needOk = false): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1500);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'manual' });
    await res.arrayBuffer().catch(() => {});
    return needOk ? res.status < 400 : true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The arena owns the single active session: lifecycle, judging and recording. */
export class Arena extends EventEmitter {
  private readonly cfg: ArenaConfig;
  private readonly tasks: Map<string, TaskDef>;
  private readonly stacks: StackDef[];
  private readonly judge: Judge;
  private readonly tails: Record<Side, LogTail>;
  private state: Omit<ArenaState, 'serverNow'>;
  private session: SessionRecord | null = null;
  private dirty = false;
  private logLines = 0;
  private collapsers = this.makeCollapsers();

  private makeCollapsers(): Record<Side, LogCollapser> {
    return {
      backend: new LogCollapser((line) => this.recordLog('backend', line)),
      frontend: new LogCollapser((line) => this.recordLog('frontend', line)),
    };
  }

  private recordLog(side: Side, line: string): void {
    // Stamped when recorded (a block is held back up to 400 ms): events stay in time order.
    const t = Date.now();
    if (!this.session || this.logLines > MAX_LOG_LINES) return;
    this.logLines++;
    if (this.logLines > MAX_LOG_LINES) line = `⚠ osiągnięto limit ${MAX_LOG_LINES} linii logów: dalsze logi tej próby nie są nagrywane`;
    this.record({ t, src: side, type: 'log', line });
  }
  private extCommands: Record<string, string[]> = {};
  private judging = false;
  private lastUiRun = 0;
  private lastApiRun = 0;
  private lastSave = 0;
  private inspectionTimer: NodeJS.Timeout | null = null;
  private preparingSince = 0;
  private persistError: string | null = null;
  /** Restart tokens from the last scramble: ready only once both dev servers restarted with them. */
  private expectedTokens: Partial<Record<Side, string>> = {};

  constructor(cfg: ArenaConfig, tasks: TaskDef[], stacks: StackDef[]) {
    super();
    this.cfg = cfg;
    this.tasks = new Map(tasks.map((t) => [t.id, t]));
    this.stacks = stacks;
    this.judge = new Judge({ api: cfg.api, app: cfg.app, workspaces: cfg.paths.workspaces, runtime: cfg.paths.runtime });
    this.state = {
      phase: 'idle',
      taskId: tasks[0]?.id ?? null,
      stack: {
        backend: stacks.find((s) => s.side === 'backend')?.id ?? 'aspnet',
        frontend: stacks.find((s) => s.side === 'frontend')?.id ?? 'angular',
      },
      sessionId: null,
      startedAt: null,
      inspectionEndsAt: null,
      endedAt: null,
      totalMs: null,
      status: null,
      splits: [],
      checks: [],
      env: {
        api: false, app: false, ideBackend: false, ideFrontend: false,
        build: { backend: 'unknown', frontend: 'unknown' },
        buildErrors: { backend: [], frontend: [] },
      },
      message: null,
      checking: [],
      current: null,
    };
    this.tails = {
      backend: this.makeTail('backend'),
      frontend: this.makeTail('frontend'),
    };
  }

  private makeTail(side: Side): LogTail {
    return new LogTail(
      side,
      path.join(this.cfg.paths.runtime, 'logs', `${side}.log`),
      (line) => {
        if (this.state.phase !== 'running') return;
        this.collapsers[side].push(line.slice(0, 500));
      },
      (status, errors) => {
        this.state.env.build[side] = status;
        this.state.env.buildErrors[side] = [...errors];
        if (this.state.phase === 'running') this.record({ t: Date.now(), src: side, type: 'build', status, errors: errors.slice(0, 10) });
        this.broadcast();
      },
    );
  }

  stack(side: Side, id = this.state.stack[side]): StackDef {
    const s = this.stacks.find((x) => x.side === side && x.id === id);
    if (!s) throw new Error(`Nieznany stos ${side}: ${id}`);
    return s;
  }

  /** Why a stack cannot run a task (no template variant, no test runner), or null when it can. */
  private unsupported(task: TaskDef, stack: StackDef): string | null {
    const variant = task.templates[stack.side];
    if (!stack.templates.includes(variant)) return `${stack.label} nie ma jeszcze szablonu „${variant}” dla zadania „${task.title}”`;
    if (stack.side === 'backend' && task.tests && !stack.variants[variant]?.tests) return `${stack.label} nie ma jeszcze uruchamiania testów dla tego zadania`;
    return null;
  }

  /** What a scramble would give: the task's template main files for the chosen stacks (task picker preview). */
  async preview(taskId: string, choice: Partial<StackChoice>) {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Nieznane zadanie ${taskId}`);
    const out: Record<Side, { path: string; content: string }[]> = { backend: [], frontend: [] };
    for (const side of SIDES) {
      const stack = this.stack(side, choice[side] ?? this.state.stack[side]);
      if (!this.unsupported(task, stack)) out[side] = await mainFiles(stack, task.templates[side]);
    }
    return out;
  }

  /** Spec mutant of a task, keyed by test run: `key` = "<run>~<mutant id>" or "<run>~ref" (fresh state per key). */
  private mutantApis = new Map<string, { api: ReturnType<NonNullable<TaskDef['mutants']>['create']>; used: number }>();

  mutantRequest(taskId: string, key: string, method: string, path: string, body: unknown) {
    const task = this.tasks.get(taskId);
    if (!task?.mutants) return { status: 404, json: { error: 'no mutants for this task' } };
    let entry = this.mutantApis.get(`${taskId}/${key}`);
    if (!entry) {
      const id = key.slice(key.indexOf('~') + 1);
      if (id !== 'ref' && !task.mutants.list.some((x) => x.id === id)) return { status: 404, json: { error: 'unknown mutant' } };
      entry = { api: task.mutants.create(id === 'ref' ? null : id), used: Date.now() };
      this.mutantApis.set(`${taskId}/${key}`, entry);
      // Forget runs older than 15 minutes.
      const old = Date.now() - 15 * 60_000;
      for (const [k, v] of this.mutantApis) if (v.used < old) this.mutantApis.delete(k);
    }
    entry.used = Date.now();
    return entry.api(method, path, body);
  }

  stackList() {
    return this.stacks.map((s) => ({ id: s.id, side: s.side, label: s.label, language: s.language, devServer: s.devServer, hints: s.hints ?? '' }));
  }

  /** The stack choice survives a conductor restart (the workspaces still hold that stack's code). */
  private stackFile(): string {
    return path.join(this.cfg.paths.runtime, 'control', 'stack.json');
  }

  private async restoreStack(): Promise<void> {
    try {
      const saved = JSON.parse(await readFile(this.stackFile(), 'utf8')) as Partial<StackChoice>;
      for (const side of SIDES) {
        const id = saved[side];
        if (id && this.stacks.some((s) => s.side === side && s.id === id)) this.state.stack[side] = id;
      }
    } catch {
      /* first start: defaults */
    }
    for (const side of SIDES) this.tails[side].setPatterns(compileLogs(this.stack(side)));
  }

  start(): void {
    void this.restoreStack().then(() => this.seedEmptyWorkspaces());
    void this.closeOrphanedSessions();
    for (const s of SIDES) this.tails[s].start();
    setInterval(() => void this.probeEnv(), 2000);
    setInterval(() => void this.judgeTick(), 1000);
    setInterval(() => void this.persist().catch((e) => console.error('persist', e)), 3000);
    void this.probeEnv();
  }

  /** A session still marked "running" on startup was cut short by a restart: mark it DNF. */
  private async closeOrphanedSessions(): Promise<void> {
    for (const summary of await this.listSessions(true)) {
      if (summary.status !== 'running') continue;
      const rec = await this.readSession(summary.id);
      if (!rec) continue;
      rec.status = 'dnf';
      rec.endedAt = rec.events.length ? rec.events[rec.events.length - 1].t : rec.startedAt;
      rec.events.push({ t: rec.endedAt, src: 'conductor', type: 'end', status: 'dnf', reason: 'conductor restarted' });
      await writeFile(path.join(this.sessionsDir(), `${rec.id}.json`), JSON.stringify(rec));
    }
  }

  /** First run: give the IDEs something to open before the first scramble. */
  private async seedEmptyWorkspaces(): Promise<void> {
    const task = this.tasks.get(this.state.taskId ?? '');
    if (!task) return;
    for (const side of SIDES) {
      const files = await snapshotWorkspace(this.cfg.paths, side).catch(() => new Map());
      if (files.size > 0) continue;
      const stack = this.stack(side);
      if (this.unsupported(task, stack)) continue;
      await resetWorkspace(this.cfg.paths, side, templateDir(stack, task.templates[side]));
      await writeRunConfig(this.cfg.paths, side, runFor(stack, task.templates[side]));
      await restartDevServer(this.cfg.paths, side);
    }
  }

  getState(): ArenaState {
    return { ...this.state, serverNow: Date.now() };
  }

  taskList() {
    return [...this.tasks.values()].map((t) => ({
      id: t.id, title: t.title, summary: t.summary, difficulty: t.difficulty, inspectionSeconds: t.inspectionSeconds,
      spec: t.spec, notes: t.notes, splits: t.splits.map((s) => ({ id: s.id, name: s.name, kind: s.kind, conditions: s.conditions ?? [] })),
      // Stacks that cannot run this task, with the reason (shown greyed out in the picker).
      unsupported: Object.fromEntries(this.stacks.map((s) => [`${s.side}:${s.id}`, this.unsupported(t, s)]).filter(([, why]) => why)),
    }));
  }

  private broadcast(): void {
    this.emit('state', this.getState());
  }

  private setMessage(msg: string | null): void {
    this.state.message = msg;
    this.broadcast();
  }

  // ---------- lifecycle ----------

  /** "Scramble": reset both workspaces to the task template and restart dev servers. */
  /** Throws when the task cannot be scrambled with these stacks; returns the full choice. */
  checkPrepare(taskId: string, choice: Partial<StackChoice> = {}): StackChoice {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`Nieznane zadanie ${taskId}`);
    const stack: StackChoice = { backend: choice.backend ?? this.state.stack.backend, frontend: choice.frontend ?? this.state.stack.frontend };
    for (const side of SIDES) {
      const why = this.unsupported(task, this.stack(side, stack[side]));
      if (why) throw new Error(why);
    }
    return stack;
  }

  async prepare(taskId: string, choice: Partial<StackChoice> = {}): Promise<void> {
    const stack = this.checkPrepare(taskId, choice);
    const task = this.tasks.get(taskId)!;
    if (this.state.phase === 'running' || this.state.phase === 'inspecting') await this.finish('dnf');
    if (this.state.phase === 'preparing') throw new Error('Already preparing');
    this.clearSessionState(taskId);
    this.state.stack = stack;
    await mkdir(path.dirname(this.stackFile()), { recursive: true });
    await writeFile(this.stackFile(), JSON.stringify(stack));
    // Forget the previous scramble's tokens first: the side reset second would otherwise still match its
    // old token (old server still running) and the arena turned "ready" halfway through the reset.
    this.expectedTokens = {};
    this.state.phase = 'preparing';
    this.preparingSince = Date.now();
    this.setMessage('Zamykam edytory…');
    for (const s of SIDES) this.queueExtCommand(s, 'closeAll');
    await new Promise((r) => setTimeout(r, 1800));
    this.setMessage('Przywracam szablony…');
    await resetTestRuns(this.cfg.paths);
    for (const s of SIDES) {
      const def = this.stack(s);
      await resetWorkspace(this.cfg.paths, s, templateDir(def, task.templates[s]));
      await writeRunConfig(this.cfg.paths, s, runFor(def, task.templates[s]));
      this.tails[s].setPatterns(compileLogs(def));
      this.expectedTokens[s] = await restartDevServer(this.cfg.paths, s);
    }
    for (const s of SIDES) this.state.env.build[s] = 'unknown';
    this.setMessage(`Czekam aż wystartują ${this.stack('backend').devServer} i ${this.stack('frontend').devServer}…`);
    // probeEnv() moves the phase to "ready" once both apps answer.
  }

  private clearSessionState(taskId: string): void {
    if (this.inspectionTimer) clearTimeout(this.inspectionTimer);
    this.session = null;
    Object.assign(this.state, {
      taskId, sessionId: null, startedAt: null, inspectionEndsAt: null, endedAt: null, totalMs: null, status: null,
      splits: [], checks: [], message: null,
    });
  }

  /** Begin inspection (read-only look at the task), then the solve starts automatically. */
  inspect(): void {
    if (this.state.phase !== 'ready') throw new Error('Najpierw przygotuj środowisko (scramble).');
    const task = this.tasks.get(this.state.taskId!)!;
    this.state.phase = 'inspecting';
    this.state.inspectionEndsAt = Date.now() + task.inspectionSeconds * 1000;
    this.inspectionTimer = setTimeout(() => void this.go(), task.inspectionSeconds * 1000);
    this.broadcast();
  }

  /** `actor: 'ai'` only from an explicit API call by an agent: a start from the arena is always human. */
  async go(actor: 'human' | 'ai' = 'human'): Promise<void> {
    if (this.state.phase !== 'inspecting' && this.state.phase !== 'ready') throw new Error('Nie można wystartować w tej fazie.');
    if (this.inspectionTimer) clearTimeout(this.inspectionTimer);
    const task = this.tasks.get(this.state.taskId!)!;
    const t0 = Date.now();
    const id = new Date(t0).toISOString().replace(/[:.]/g, '-');
    this.session = {
      version: 1, id, taskId: task.id, taskTitle: task.title, startedAt: t0, endedAt: null, status: 'running', totalMs: null,
      splits: task.splits.map((s) => ({ id: s.id, name: s.name, kind: s.kind, at: null })),
      stack: { ...this.state.stack },
      ...(actor === 'ai' ? { actor: 'ai' as const } : {}),
      events: [],
    };
    this.logLines = 0;
    this.collapsers = this.makeCollapsers();
    for (const side of SIDES) {
      const files = await snapshotWorkspace(this.cfg.paths, side);
      for (const [p, content] of files) this.session.events.push({ t: t0, src: side, type: 'snapshot', path: p, content, initial: true });
    }
    this.session.events.push({ t: t0, src: 'conductor', type: 'start', taskId: task.id });
    Object.assign(this.state, {
      phase: 'running', sessionId: id, startedAt: t0, inspectionEndsAt: null, status: 'running',
      splits: this.session.splits, checks: task.splits.map((s) => ({ id: s.id, name: s.name, kind: s.kind, ok: null })), message: null,
    });
    this.lastUiRun = 0;
    this.dirty = true;
    this.broadcast();
  }

  async finish(status: 'solved' | 'dnf', at = Date.now()): Promise<void> {
    if (this.inspectionTimer) clearTimeout(this.inspectionTimer);
    if (this.state.phase === 'inspecting' || this.state.phase === 'ready') {
      this.state.phase = 'idle';
      this.broadcast();
      return;
    }
    if (this.state.phase !== 'running' || !this.session) return;
    const s = this.session;
    s.endedAt = at;
    s.status = status;
    s.totalMs = status === 'solved' ? at - s.startedAt : null;
    for (const side of SIDES) this.collapsers[side].flush();
    s.events.push({ t: at, src: 'conductor', type: 'end', status });
    Object.assign(this.state, { phase: 'finished', endedAt: at, totalMs: s.totalMs, status });
    this.dirty = true;
    await this.persist();
    this.broadcast();
  }

  // ---------- events ----------

  record(ev: BlitzEvent): void {
    if (!this.session || this.state.phase !== 'running') return;
    if (ev.t < this.session.startedAt) return;
    this.session.events.push(ev);
    this.dirty = true;
  }

  ingest(events: BlitzEvent[]): void {
    for (const ev of events) {
      if (typeof ev?.t !== 'number' || typeof ev?.type !== 'string') continue;
      this.record(ev);
      if (ev.type === 'save' || ev.type === 'snapshot') this.lastSave = Date.now();
    }
  }

  queueExtCommand(src: string, cmd: string): void {
    (this.extCommands[src] ??= []).push(cmd);
  }

  takeExtCommands(src: string): string[] {
    const cmds = this.extCommands[src] ?? [];
    this.extCommands[src] = [];
    return cmds;
  }

  // ---------- environment + judging ----------

  private async probeEnv(): Promise<void> {
    const [api, app, ideBackend, ideFrontend] = await Promise.all([
      probe(this.cfg.api),
      probe(this.cfg.app, true),
      probe(this.cfg.ide.backend + '/healthz', true),
      probe(this.cfg.ide.frontend + '/healthz', true),
    ]);
    const env = this.state.env;
    const changed = env.api !== api || env.app !== app || env.ideBackend !== ideBackend || env.ideFrontend !== ideFrontend;
    Object.assign(env, { api, app, ideBackend, ideFrontend });
    // Answering ports are not enough: right after a scramble the previous solution may still be serving.
    const restarted = SIDES.every((s) => {
      const token = this.expectedTokens[s];
      return token !== undefined && this.tails[s].startToken === token && this.tails[s].status === 'ok';
    });
    if (this.state.phase === 'preparing' && restarted && api && app) {
      this.state.phase = 'ready';
      this.state.message = null;
      this.broadcast();
    } else if (this.state.phase === 'preparing' && Date.now() - this.preparingSince > 180_000) {
      this.state.phase = 'ready';
      this.state.message = 'Serwery nie odpowiadają — sprawdź logi w terminalach VS Code.';
      this.broadcast();
    } else if (changed) {
      this.broadcast();
    }
  }

  private async judgeTick(): Promise<void> {
    if (this.judging || this.state.phase !== 'running' || !this.session) return;
    const task = this.tasks.get(this.session.taskId);
    if (!task) return;
    const now = Date.now();
    const recentSave = now - this.lastSave < 4000;
    // API checks are cheap: every 2s (sooner right after a save). UI checks drive a real browser: every ~7s.
    const apiDue = now - this.lastApiRun > (recentSave ? 800 : 2000);
    const uiDue = this.state.env.app && (now - this.lastUiRun > 7000 || (recentSave && now - this.lastUiRun > 2500));
    if (!apiDue && !uiDue) return;
    const kinds: Array<'api' | 'ui'> = uiDue ? ['api', 'ui'] : ['api'];
    this.lastApiRun = now;
    this.judging = true;
    const cycleStart = now;
    try {
      const session = this.session;
      await this.judge.run(task.splits, kinds, this.runContext(task), (id) => this.setCurrent(id), (r) => {
        if (this.session === session && this.state.phase === 'running') this.applyResults([r], cycleStart);
      });
      if (uiDue) this.lastUiRun = Date.now();
    } catch (e) {
      console.error('judge failed', e);
    } finally {
      this.judging = false;
      this.setCurrent(null);
    }
  }

  private runContext(task: TaskDef) {
    const testing = this.stack('backend').variants[task.templates.backend]?.tests;
    const tests: TestRun | undefined = task.tests && testing && task.mutants
      ? { ...task.tests, task: task.id, testing, mutants: task.mutants.list } : undefined;
    return { sessionStartedAt: this.session?.startedAt ?? 0, tests };
  }

  private setCurrent(id: string | null): void {
    if (this.state.current === id) return;
    this.state.current = id;
    this.broadcast();
  }

  /** "Odśwież": run the given splits (or all) now instead of waiting for the next judge cycle. */
  async checkNow(ids?: string[]): Promise<CheckState[]> {
    if (this.state.phase !== 'running' || !this.session) throw new Error('Sprawdzanie działa tylko w trakcie próby.');
    const session = this.session;
    const task = this.tasks.get(session.taskId)!;
    const splits = ids?.length ? task.splits.filter((s) => ids.includes(s.id)) : task.splits;
    if (!splits.length) throw new Error('Nieznany etap.');
    this.state.checking = splits.map((s) => s.id);
    this.broadcast();
    try {
      while (this.judging) await new Promise((r) => setTimeout(r, 50));
      if (this.session !== session || this.state.phase !== 'running') return [];
      this.judging = true;
      const cycleStart = Date.now();
      this.record({ t: cycleStart, src: 'shell', type: 'recheck', ids: splits.map((s) => s.id) });
      return await this.judge.run(splits, ['api', 'ui'], this.runContext(task), (id) => this.setCurrent(id), (r) => {
        if (this.session === session && this.state.phase === 'running') this.applyResults([r], cycleStart);
      });
    } finally {
      this.judging = false;
      this.state.current = null;
      this.state.checking = [];
      this.broadcast();
    }
  }

  private applyResults(results: CheckState[], cycleStart: number): void {
    const s = this.session!;
    for (const r of results) {
      const idx = this.state.checks.findIndex((c) => c.id === r.id);
      const prev = this.state.checks[idx];
      if (!prev || prev.ok !== r.ok || prev.message !== r.message) {
        this.record({ t: r.checkedAt ?? Date.now(), src: 'judge', type: 'check', id: r.id, ok: r.ok, message: r.message });
      }
      this.state.checks[idx] = r;
      const split = s.splits.find((x) => x.id === r.id);
      // A judge cycle runs checks one after another and can take many seconds, and a UI check can pass
      // because the page live-reloaded while it waited. The only time that is never earlier than the
      // code is when the check finished: splits use that (not the cycle start, not the check start).
      const at = r.checkedAt ?? cycleStart;
      if (split && r.ok && split.at === null) {
        split.at = at - s.startedAt;
        this.record({ t: at, src: 'judge', type: 'split', id: split.id, name: split.name, at: split.at });
      }
    }
    this.broadcast();
    // Solved the moment the last split is reached: every stage has passed at least once. Requiring all
    // checks green in the same cycle kept the clock running after the last stage turned green whenever an
    // earlier UI check flickered (the page live-reloading mid-test), e.g. +9 s on 2026-12-18.
    if (s.splits.every((x) => x.at !== null)) {
      void this.finish('solved', s.startedAt + Math.max(...s.splits.map((x) => x.at!)));
    }
  }

  // ---------- persistence ----------

  private sessionsDir(): string {
    return path.join(this.cfg.dataDir, 'sessions');
  }

  /**
   * Writes the session atomically (tmp + rename) and never lets a failed write replace a good file.
   * Errors (e.g. ENOSPC: a full disk on 2026-12-17 left a 0-byte session) are reported in the arena
   * instead of crashing the conductor, and the write is retried on the next tick.
   */
  private async persist(): Promise<void> {
    if (!this.dirty || !this.session) return;
    this.dirty = false;
    const file = path.join(this.sessionsDir(), `${this.session.id}.json`);
    const tmp = file + '.tmp';
    try {
      await mkdir(this.sessionsDir(), { recursive: true });
      const json = JSON.stringify(this.session);
      await writeFile(tmp, json);
      if ((await stat(tmp)).size !== Buffer.byteLength(json)) throw new Error('niepełny zapis');
      await rename(tmp, file);
      if (this.persistError) {
        this.persistError = null;
        this.setMessage(null);
      }
    } catch (e) {
      this.dirty = true;
      await rm(tmp, { force: true }).catch(() => {});
      const err = e as NodeJS.ErrnoException;
      const msg = err.code === 'ENOSPC'
        ? 'Brak miejsca na dysku: próba NIE zapisuje się. Zwolnij miejsce, zapis wznowi się sam.'
        : `Nie udało się zapisać próby: ${err.message}`;
      if (this.persistError !== msg) {
        this.persistError = msg;
        console.error('persist failed', err);
        this.setMessage(msg);
      }
    }
  }

  /** Human attempts only, unless `includeAi` (agent test runs are hidden from history and PBs). */
  async listSessions(includeAi = false): Promise<SessionSummary[]> {
    await mkdir(this.sessionsDir(), { recursive: true });
    const out: SessionSummary[] = [];
    for (const f of await readdir(this.sessionsDir())) {
      if (!f.endsWith('.json')) continue;
      try {
        const rec = JSON.parse(await readFile(path.join(this.sessionsDir(), f), 'utf8')) as SessionRecord;
        const { events, ...rest } = rec;
        if (rec.actor === 'ai' && !includeAi) continue;
        out.push({ ...rest, eventCount: events.length });
      } catch {
        /* skip broken file */
      }
    }
    return out.sort((a, b) => b.startedAt - a.startedAt);
  }

  async readSession(id: string): Promise<SessionRecord | null> {
    if (!/^[\w-]+$/.test(id)) return null;
    try {
      return JSON.parse(await readFile(path.join(this.sessionsDir(), `${id}.json`), 'utf8'));
    } catch {
      return null;
    }
  }

  async deleteSession(id: string): Promise<boolean> {
    if (!/^[\w-]+$/.test(id) || id === this.session?.id && this.state.phase === 'running') return false;
    await rm(path.join(this.sessionsDir(), `${id}.json`), { force: true });
    return true;
  }
}
