// Checks that data really lives in SQLite: finds SQLite files in the backend workspace and looks for values in them.
// Stack-independent: any ORM or raw SQL, any file name or folder, as long as it is a SQLite database.
import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CheckContext } from '../../conductor/src/tasks.ts';

const SKIP = /^(node_modules|obj|\.git|TestResults|StrykerOutput|\.angular|target|__pycache__|\.venv)$/;
const MAGIC = 'SQLite format 3\0';

async function isSqlite(file: string): Promise<boolean> {
  const fh = await open(file, 'r').catch(() => null);
  if (!fh) return false;
  try {
    const buf = Buffer.alloc(16);
    const { bytesRead } = await fh.read(buf, 0, 16, 0);
    return bytesRead === 16 && buf.toString('latin1') === MAGIC;
  } finally {
    await fh.close();
  }
}

export async function sqliteFiles(ctx: CheckContext): Promise<string[]> {
  const found: string[] = [];
  async function walk(dir: string, depth: number) {
    if (depth > 6) return;
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (SKIP.test(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p, depth + 1);
      else if (e.isFile() && !/-(wal|shm|journal)$/.test(e.name) && (await isSqlite(p))) found.push(p);
    }
  }
  await walk(ctx.workspaceDir('backend'), 0);
  return found;
}

export interface Hit {
  file: string;
  table: string;
  column: string;
}

/** Where (file, table, column) a text value is stored, across all SQLite files of the backend. */
export async function findInSqlite(ctx: CheckContext, value: string): Promise<Hit[]> {
  const hits: Hit[] = [];
  for (const file of await sqliteFiles(ctx)) {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(file, { readOnly: true, timeout: 1500 });
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[];
      for (const { name } of tables) {
        const cols = db.prepare(`PRAGMA table_info("${name.replace(/"/g, '""')}")`).all() as { name: string }[];
        for (const c of cols) {
          const q = `SELECT 1 FROM "${name.replace(/"/g, '""')}" WHERE "${c.name.replace(/"/g, '""')}" = ? LIMIT 1`;
          if (db.prepare(q).get(value)) hits.push({ file: path.relative(ctx.workspaceDir('backend'), file), table: name, column: c.name });
        }
      }
    } catch {
      /* locked or not a usable database: try the next one */
    } finally {
      db?.close();
    }
  }
  return hits;
}

export async function requireInSqlite(ctx: CheckContext, value: string, what: string): Promise<Hit> {
  const hits = await findInSqlite(ctx, value);
  if (hits.length) return hits[0];
  const files = await sqliteFiles(ctx);
  if (!files.length) throw new Error(`Brak pliku bazy SQLite w katalogu backendu: ${what} musi być zapisane w SQLite`);
  throw new Error(`${what} („${value}”) nie ma w żadnej tabeli SQLite (${files.map((f) => path.relative(ctx.workspaceDir('backend'), f)).join(', ')})`);
}

export async function requireNotInSqlite(ctx: CheckContext, value: string, what: string): Promise<void> {
  const hits = await findInSqlite(ctx, value);
  if (hits.length) throw new Error(`${what} („${value}”) nadal jest w SQLite: tabela ${hits[0].table} w ${hits[0].file}`);
}
