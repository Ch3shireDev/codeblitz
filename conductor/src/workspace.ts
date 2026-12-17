import { cp, readdir, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Side } from './types.ts';

/** Build caches survive a reset so the dev servers restart quickly. */
const KEEP: Record<Side, string[]> = {
  backend: ['bin', 'obj'],
  frontend: ['.angular'],
};
const IGNORED = /(^|\/)(node_modules|bin|obj|\.angular|dist|\.git)(\/|$)/;
const MAX_FILE = 512 * 1024;

export interface WorkspacePaths {
  workspaces: string; // /ws  -> /ws/backend, /ws/frontend
  templates: string; // /app/templates
  runtime: string; // /runtime (logs + control)
}

export async function resetWorkspace(paths: WorkspacePaths, side: Side, template: string): Promise<void> {
  const dir = path.join(paths.workspaces, side);
  await mkdir(dir, { recursive: true });
  for (const entry of await readdir(dir)) {
    if (KEEP[side].includes(entry)) continue;
    await rm(path.join(dir, entry), { recursive: true, force: true });
  }
  const src = path.join(paths.templates, template);
  if (!existsSync(src)) throw new Error(`Template not found: ${template}`);
  await cp(src, dir, { recursive: true, force: true });
}

/** Asks the supervisor to restart the dev server; returns the token its start line will carry. */
export async function restartDevServer(paths: WorkspacePaths, side: Side): Promise<string> {
  const dir = path.join(paths.runtime, 'control');
  await mkdir(dir, { recursive: true });
  const token = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  await writeFile(path.join(dir, `${side}.restart`), `${token}\n`);
  return token;
}

/** All text files of a workspace (relative path -> content), skipping build output. */
export async function snapshotWorkspace(paths: WorkspacePaths, side: Side): Promise<Map<string, string>> {
  const root = path.join(paths.workspaces, side);
  const out = new Map<string, string>();
  async function walk(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (IGNORED.test(rel)) continue;
      if (entry.isDirectory()) await walk(abs);
      else if (entry.isFile()) {
        const st = await stat(abs);
        if (st.size > MAX_FILE) continue;
        const buf = await readFile(abs);
        if (buf.includes(0)) continue;
        out.set(rel, buf.toString('utf8'));
      }
    }
  }
  if (existsSync(root)) await walk(root);
  return out;
}
