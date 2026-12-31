import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Every test makes its temp folders with mkdtempSync(join(tmpdir(), ...)).
// os.tmpdir() reads TMPDIR on each call, so one run folder holds them all,
// and teardown deletes it. Workers start after this setup and inherit TMPDIR.
export default function setup(): () => void {
  const runDir = mkdtempSync(join(tmpdir(), 'coach-run-'));
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = runDir;
  return () => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    rmSync(runDir, { recursive: true, force: true });
  };
}
