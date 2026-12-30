// The tests' own temporary folders are gone when their process is (test/temp-dirs.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.js';
import { sweep } from '../temp-dirs.js';

const LIB = new URL('../temp-dirs.js', import.meta.url).href;
// a process that makes a folder in `dir` with a file in it, says so, then does `then`; its folder and how it ended
const run = (dir, then, signal) => new Promise((done, fail) => {
  const c = spawn(process.execPath, ['--input-type=module', '-e', `import { tempDirFor } from ${JSON.stringify(LIB)}; import { writeFileSync } from 'node:fs'; const p = tempDirFor('x-'); writeFileSync(p + '/f', 'a'); process.stdout.write(p + '\\n'); ${then}`], { env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir, DAEDALA_KEEP_TEMP: '' } });
  let out = ''; c.stdout.on('data', d => { out += d; if (signal && out.includes('\n')) { c.kill(signal); signal = null; } }); c.on('error', fail); c.on('exit', (code, sig) => done({ path: out.trim(), code, sig }));
});

test('gone after an end, an error and an early exit, whose code is kept', async () => {
  for (const [then, code] of [['', 0], ['throw new Error("x");', 1], ['process.exit(3);', 3]]) { const r = await run(tempDir(), then); assert.equal(r.code, code); assert.ok(r.path && !existsSync(r.path), then); }
});
test('gone after a stop, which still ends the process', { skip: process.platform === 'win32' }, async () => {
  for (const s of ['SIGTERM', 'SIGINT']) { const r = await run(tempDir(), 'setInterval(() => {}, 1000);', s); assert.equal(r.sig, s); assert.ok(r.path && !existsSync(r.path)); }
});
test('what a killed process left goes with the next run, and nothing else does', { skip: process.platform === 'win32' }, async () => {
  const dir = tempDir(), r = await run(dir, 'setInterval(() => {}, 1000);', 'SIGKILL'); assert.ok(existsSync(r.path));
  mkdirSync(join(dir, `x-${process.pid}-abcdef`)); mkdirSync(join(dir, 'x-notes')); mkdirSync(join(dir, 'y-1-abcdef'));
  assert.equal(sweep(dir, 'x-'), 1); assert.deepEqual(readdirSync(dir).sort(), [`x-${process.pid}-abcdef`, 'x-notes', 'y-1-abcdef'].sort());
});
