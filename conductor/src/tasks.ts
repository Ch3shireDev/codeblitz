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
}

export interface SplitDef {
  id: string;
  name: string;
  kind: 'api' | 'ui';
  /** What the check verifies, in order: shown next to the split in the arena. */
  conditions?: string[];
  run: (ctx: CheckContext) => Promise<void>;
}

export interface TaskDef {
  id: string;
  title: string;
  summary: string;
  difficulty?: string;
  inspectionSeconds: number;
  templates: { backend: string; frontend: string };
  spec: string;
  splits: SplitDef[];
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
      title: meta.title,
      summary: meta.summary ?? '',
      difficulty: meta.difficulty,
      inspectionSeconds: meta.inspectionSeconds ?? 15,
      templates: meta.templates ?? { backend: 'backend', frontend: 'frontend' },
      spec,
      splits: mod.splits as SplitDef[],
    });
  }
  return tasks;
}
