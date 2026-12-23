import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const testsDir = resolve(process.cwd(), 'dist-tests', 'tests');
const files = readdirSync(testsDir)
  .filter((f) => f.endsWith('.test.js'))
  .sort();
// Without a name Node would find nothing to run, and succeed.
if (files.length === 0) throw new Error(`no test files in ${testsDir}`);

// Names only: Node reads these as patterns, so the [ ] of a folder above would match nothing, and no test would run.
const res = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', cwd: testsDir });
process.exit(res.status ?? 1);
