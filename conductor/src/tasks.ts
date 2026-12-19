import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from 'playwright';

export interface CheckContext {
  /** Base URL of the participant's ASP.NET backend, e.g. http://backend:5000 */
  api: string;
  /** Base URL of the participant's Angular dev server, e.g. http://frontend:4200 */
  app: string;
  /** Playwright page (UI checks only). */
  page: Page;
  /** Unique, readable token for test data. */
  uid: (prefix?: string) => string;
  /** fetch with timeout + JSON helpers; throws readable errors. */
  http: (method: string, url: string, body?: unknown) => Promise<{ status: number; json: any; text: string }>;
  /** Registers cleanup that runs after the check (pass or fail). */
  cleanup: (fn: () => Promise<unknown>) => void;
  /** Directory of a workspace as the conductor sees it (e.g. /ws/backend): for checks that read files (SQLite). */
  workspaceDir: (side: 'backend' | 'frontend') => string;
  /** Shared runtime directory (/runtime): control files and the test runner's results. */
  runtimeDir: string;
  /** Start of the current attempt (ms), or 0 outside an attempt. */
  sessionStartedAt: number;
  /** Test stage settings: thresholds from task.json (`tests`) + runner and project from the backend stack. */
  tests?: TestRun;
}

/** Optional result of a check: `at` overrides the pass time (the moment the code was in the passing state). */
export type CheckOutcome = void | { at?: number };

export interface SplitDef {
  id: string;
  name: string;
  kind: 'api' | 'ui';
  /** What the check verifies, in order: shown next to the split in the arena. */
  conditions?: string[];
  run: (ctx: CheckContext) => Promise<CheckOutcome>;
}

/** How the supervisor starts a side's dev server (default: the image's CODEBLITZ_RUN / CODEBLITZ_READY). */
export interface RunDef {
  cmd: string;
  /** File (relative to the workspace) that must exist before the command starts. */
  ready: string;
}

/** One deliberately broken version of a task's API (spec mutant), described for the participant. */
export interface MutantDef {
  id: string;
  description: string;
}

/** An in-memory API: (method, path, JSON body) → status + JSON. Fresh state per test run and mutant. */
export type MutantApi = (method: string, path: string, body: unknown) => { status: number; json?: unknown };

export interface TaskMutants {
  list: MutantDef[];
  /** null = the reference implementation. */
  create: (mutant: string | null) => MutantApi;
}

/** Thresholds of the test stage (task.json `tests`); how tests run comes from the backend stack. */
export interface TaskTests {
  /** Minimum line coverage of the API code (the participant's server run under coverage), in percent. */
  coverage: number;
  /** Minimum share of spec mutants (tasks/<id>/mutants.ts) the tests must catch, in percent. */
  mutation: number;
  /** Minimum number of tests. */
  minTests: number;
}

/**
 * How a backend stack runs the test stage (stack.json → variants.<v>.tests), in workspaces/common/testrun.mjs.
 * Commands run in a copy of the workspace; {out} = a scratch directory for reports, {port} = the instrumented
 * server's port. Tests reach the API through the API_URL environment variable.
 */
export interface StackTesting {
  /** Builds the API and the tests once (optional). */
  build?: string;
  /** Starts the API with coverage on {port}; must write coverage when stopped with SIGTERM. */
  serve: string;
  /** Turns the raw coverage into a report after the server stopped (optional). */
  coverageReport?: string;
  /** The report: format and path (under {out}). */
  coverage: { format: 'cobertura' | 'jacoco' | 'gocover'; file: string; exclude?: string };
  /** Runs the tests with a result file. */
  test: string;
  /** Test results: format and path (glob under {out} or the copy). */
  results: { format: 'trx' | 'junit' | 'gojson'; file?: string };
  /** Runs the tests quickly against a mutant (exit code only). Defaults to `test`. */
  quick?: string;
}

/** TaskTests + the stack's way of running them + the task's spec mutants. */
export interface TestRun extends TaskTests {
  task: string;
  testing: StackTesting;
  mutants: MutantDef[];
}

export interface TaskDef {
  id: string;
  order: number;
  title: string;
  summary: string;
  difficulty?: string;
  inspectionSeconds: number;
  /** Template variant per side: stacks/<side>/<stack>/templates/<variant>. A stack without it cannot run the task. */
  templates: { backend: string; frontend: string };
  tests?: TaskTests;
  spec: string;
  /** Stack-specific additions to the spec: tasks/<id>/notes/<stack>.md, keyed by stack id. */
  notes: Record<string, string>;
  splits: SplitDef[];
  /** Spec mutants for the test stage (tasks/<id>/mutants.ts), if the task has one. */
  mutants?: TaskMutants;
}

async function loadMutants(file: string): Promise<TaskMutants> {
  const mod = await import(pathToFileURL(file).href);
  return { list: mod.mutants as MutantDef[], create: mod.createApi as TaskMutants['create'] };
}

async function readNotes(base: string): Promise<Record<string, string>> {
  const dir = path.join(base, 'notes');
  const notes: Record<string, string> = {};
  if (!existsSync(dir)) return notes;
  for (const f of (await readdir(dir)).filter((f) => f.endsWith('.md'))) notes[f.slice(0, -3)] = await readFile(path.join(dir, f), 'utf8');
  return notes;
}

export async function loadTasks(dir: string): Promise<TaskDef[]> {
  const tasks: TaskDef[] = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const base = path.join(dir, entry.name);
    if (!existsSync(path.join(base, 'task.json'))) continue;
    const meta = JSON.parse(await readFile(path.join(base, 'task.json'), 'utf8'));
    const spec = await readFile(path.join(base, 'spec.md'), 'utf8');
    const mod = await import(pathToFileURL(path.join(base, 'checks.ts')).href);
    tasks.push({
      id: meta.id ?? entry.name,
      order: meta.order ?? 1000,
      title: meta.title,
      summary: meta.summary ?? '',
      difficulty: meta.difficulty,
      inspectionSeconds: meta.inspectionSeconds ?? 15,
      templates: { backend: 'default', frontend: 'default', ...meta.templates },
      tests: meta.tests,
      notes: await readNotes(base),
      mutants: existsSync(path.join(base, 'mutants.ts')) ? await loadMutants(path.join(base, 'mutants.ts')) : undefined,
      spec,
      splits: mod.splits as SplitDef[],
    });
  }
  return tasks.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}
