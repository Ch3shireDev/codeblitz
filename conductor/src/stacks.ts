// Exchangeable stacks: stacks/<side>/<id>/stack.json + templates/<variant>/.
// Everything that depends on the language or framework of one side lives here, not in tasks or the judge:
// how the dev server starts, what its log lines mean, hints for the participant, the test runner.
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { RunDef, StackTesting } from './tasks.ts';
import type { Side } from './types.ts';

export interface StackVariant {
  run?: RunDef;
  tests?: StackTesting;
  /** Main files of this variant's template (overrides the stack's `main`). */
  main?: string[];
}

export interface StackDef {
  id: string;
  side: Side;
  /** Position in the stack picker. */
  order: number;
  /** Short name shown in the arena, e.g. "ASP.NET". */
  label: string;
  /** Language, e.g. "C#". */
  language: string;
  /** What runs the app, e.g. "dotnet watch" (shown in the arena). */
  devServer: string;
  /** Default start command; a template variant may override it. */
  run: RunDef;
  /** The template's main files, relative to it: previewed in the task picker. */
  main: string[];
  /** Log lines that mean a broken or a healthy build: "/source/flags" or a plain regex source. */
  logs: { error: string[]; ok: string[] };
  /** Markdown appended to every task spec for this stack (packages at hand, proxy, pitfalls). */
  hints?: string;
  variants: Record<string, StackVariant>;
  /** Template variants found on disk (stacks/<side>/<id>/templates/<variant>). */
  templates: string[];
  dir: string;
}

export interface CompiledLogPatterns {
  error: RegExp[];
  ok: RegExp[];
}

/** "/regex/flags" or a plain regex source. */
function toRegExp(src: string): RegExp {
  const m = /^\/(.*)\/([a-z]*)$/.exec(src);
  return m ? new RegExp(m[1], m[2]) : new RegExp(src);
}

export function compileLogs(stack: StackDef): CompiledLogPatterns {
  return { error: stack.logs.error.map(toRegExp), ok: stack.logs.ok.map(toRegExp) };
}

export async function loadStacks(dir: string): Promise<StackDef[]> {
  const stacks: StackDef[] = [];
  for (const side of ['backend', 'frontend'] as const) {
    const sideDir = path.join(dir, side);
    if (!existsSync(sideDir)) continue;
    for (const entry of (await readdir(sideDir, { withFileTypes: true })).filter((e) => e.isDirectory())) {
      const base = path.join(sideDir, entry.name);
      if (!existsSync(path.join(base, 'stack.json'))) continue;
      const meta = JSON.parse(await readFile(path.join(base, 'stack.json'), 'utf8'));
      const tplDir = path.join(base, 'templates');
      const templates = existsSync(tplDir)
        ? (await readdir(tplDir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name)
        : [];
      stacks.push({
        id: meta.id ?? entry.name,
        side,
        label: meta.label ?? entry.name,
        language: meta.language ?? '',
        devServer: meta.devServer ?? '',
        run: meta.run,
        main: meta.main ?? [],
        logs: { error: meta.logs?.error ?? [], ok: meta.logs?.ok ?? [] },
        hints: meta.hints,
        variants: meta.variants ?? {},
        templates,
        dir: base,
        order: meta.order ?? 100,
      });
    }
  }
  return stacks.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export function templateDir(stack: StackDef, variant: string): string {
  return path.join(stack.dir, 'templates', variant);
}

/** Main files of a template variant with their content (missing files are left out). */
export async function mainFiles(stack: StackDef, variant: string): Promise<{ path: string; content: string }[]> {
  const out: { path: string; content: string }[] = [];
  for (const rel of stack.variants[variant]?.main ?? stack.main) {
    const content = await readFile(path.join(templateDir(stack, variant), rel), 'utf8').catch(() => null);
    if (content !== null) out.push({ path: rel, content });
  }
  return out;
}

export function runFor(stack: StackDef, variant: string): RunDef {
  return stack.variants[variant]?.run ?? stack.run;
}
