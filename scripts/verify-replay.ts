// Replays a recorded session to its end and compares every file with a dump of the real workspaces.
// Usage: scripts/verify-replay.sh [session.json]   (the shell script prepares the dumps)
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ReplayEngine } from '../shell/src/replay/engine.ts';

const [sessionFile, dumpDir] = process.argv.slice(2);
if (!sessionFile || !dumpDir) {
  console.error('usage: node scripts/verify-replay.ts <session.json> <dump-dir>');
  process.exit(2);
}
const rec = JSON.parse(readFileSync(sessionFile, 'utf8'));
const engine = new ReplayEngine(rec);
const frame = engine.frameAt(engine.duration);
let failed = 0;
for (const side of ['backend', 'frontend'] as const) {
  let bad = 0;
  for (const [p, content] of frame.files[side]) {
    const file = path.join(dumpDir, side, p);
    const disk = existsSync(file) ? readFileSync(file, 'utf8') : null;
    if (disk !== content) {
      bad++;
      console.log(`${side}: MISMATCH ${p}${disk === null ? ' (missing on disk)' : ''}`);
    }
  }
  console.log(`${side}: ${frame.files[side].size} files, ${bad} mismatches, ${frame.desync} desync, ${frame.staleSnapshots} stale snapshots ignored, ${frame.echoes} echoes skipped`);
  failed += bad;
}
process.exit(failed || frame.desync ? 1 : 0);
