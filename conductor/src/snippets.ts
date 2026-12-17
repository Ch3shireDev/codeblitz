import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export interface SnippetInfo {
  file: string;
  name: string;
  prefix: string[];
  scope: string;
  description: string;
  body: string;
}

/** VS Code snippet files are JSONC: drop comments and trailing commas, leaving strings intact. */
function parseJsonc(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
      out += text.slice(start, i + 1);
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i === -1) break;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** Readable body for the cheat sheet: placeholders shown with their default text. */
function display(body: string): string {
  // Mirrored tab stops (${3} after ${3:text}) show the same text as the first occurrence.
  const defaults = new Map<string, string>();
  for (const m of body.matchAll(/\$\{(\d+):([^{}]*)\}/g)) if (!defaults.has(m[1])) defaults.set(m[1], m[2]);
  let prev = '';
  let s = body.replace(/\$\{(\d+)\}/g, (all, n: string) => defaults.get(n) ?? all);
  while (s !== prev) {
    prev = s;
    s = s.replace(/\$\{\d+:([^{}]*)\}/g, '$1');
  }
  return s.replace(/\$\{\d+\}|\$\d+/g, '').replace(/\\\$/g, '$');
}

export async function loadSnippets(dir: string): Promise<SnippetInfo[]> {
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.code-snippets') || f.endsWith('.json')).sort();
  } catch {
    return [];
  }
  const out: SnippetInfo[] = [];
  for (const file of files) {
    let data: Record<string, any>;
    try {
      data = parseJsonc(await readFile(path.join(dir, file), 'utf8')) as Record<string, any>;
    } catch {
      continue; // a half-edited file must not break the arena
    }
    const language = file.endsWith('.json') ? path.basename(file, '.json') : '';
    for (const [name, sn] of Object.entries(data)) {
      if (!sn || typeof sn !== 'object' || sn.prefix === undefined || sn.body === undefined) continue;
      out.push({
        file,
        name,
        prefix: Array.isArray(sn.prefix) ? sn.prefix : [sn.prefix],
        scope: sn.scope ?? language ?? '',
        description: sn.description ?? '',
        body: display(Array.isArray(sn.body) ? sn.body.join('\n') : String(sn.body)),
      });
    }
  }
  return out;
}
