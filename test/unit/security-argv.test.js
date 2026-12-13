// One reading of a command line for every front end (audit finding 4): the console's checks, the CLI and plugin commands
// must agree on which command a command line is, so an option's value can never smuggle a command past the console.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, projectOf, projectsOf } from '../../src/console/runner.js';
import { capture } from '../../src/cli/main.js';
import { commandOf } from '../../src/cli/argv.js';
import { configFile } from '../../src/console/auth.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.js';

test('the command is argv[0]: a command line that starts with an option is refused, never read as another command', async () => {
  // what the audit found: --out swallowed 'plugin' (or 'console') in the console's reading, but not in the CLI's
  for (const argv of [['--out', 'plugin', 'trust', 'evil'], ['--out', 'console', 'allow', 'evil.example'], ['--project', 'x', 'plugin', 'trust', 'y'], ['-x', 'mcp']]) {
    const c = classify(argv);
    assert.equal(c.refused?.code, 'usage', JSON.stringify(argv));
    assert.throws(() => commandOf(argv), /command comes first/);
    const before = existsSync(configFile()) ? readFileSync(configFile(), 'utf8') : null;
    const r = await capture(argv, { source: 'cli' });
    assert.equal(r.code, 2, JSON.stringify(argv)); assert.equal(r.result.error.code, 'usage');
    assert.equal(existsSync(configFile()) ? readFileSync(configFile(), 'utf8') : null, before, 'console allow never ran');
  }
  // help alone is still help
  assert.equal(classify(['--help']).cmd, null); assert.equal((await capture(['--help'], { source: 'cli' })).code, 0);
});

test('the console and the CLI read the same command, sub-command and confirmation from the same words', () => {
  const cases = [
    [['plugin', '--project', 'trust', 'list'], 'plugin', 'list', false],   // --project's value is 'trust', not the sub-command
    [['plugin', 'trust', 'x'], 'plugin', 'trust', true],
    [['plugin', 'add', 'github:a/b', '--trust'], 'plugin', 'add', true],
    [['plugin', 'add', 'github:a/b', '--subdir', '--trust'], 'plugin', 'add', false],   // '--trust' is --subdir's value here
    [['project', 'trust', '.'], 'project', 'trust', true],
    [['plugin', 'run', 'rows', '--trust'], 'plugin', 'run', false],
    [['console'], 'console', null, false],
  ];
  for (const [argv, cmd, sub, confirm] of cases) {
    const c = classify(argv), parsed = commandOf(argv);
    assert.equal(c.cmd, cmd, JSON.stringify(argv)); assert.equal(parsed.cmd, cmd);
    if (cmd !== 'console') { assert.equal(c.sub, sub, JSON.stringify(argv)); assert.equal(c.needsConfirm, confirm, JSON.stringify(argv)); }
  }
  assert.equal(classify(['console', 'allow', 'x']).refused.code, 'not_here');
});

test("the console finds a command's project where the command will: an option's value is never read as --project", () => {
  const root = tempDir(), a = join(root, 'a'), b = join(root, 'b');
  for (const d of [a, b]) { mkdirSync(join(d, 'scenes'), { recursive: true }); writeFileSync(join(d, 'daedala.json'), JSON.stringify({ name: d.endsWith('a') ? 'a' : 'b' })); }
  // --out takes '--project' as its value: the scene's project (a) is the one that runs, not b
  assert.equal(projectOf(['cook', join(a, 'scenes', 'x.ts'), '--out', '--project', b]), a);
  // both the scene's project and --project are checked; the scene's is the one the command runs (round 3, finding 6)
  assert.equal(projectOf(['cook', join(a, 'scenes', 'x.ts'), '--project', b]), a);
  assert.deepEqual(projectsOf(['cook', join(a, 'scenes', 'x.ts'), '--project', b]), [a, b]);
  // a relative --project is read from the command's working folder, as the command reads it
  assert.equal(projectOf(['bake', '--project', 'b'], root), b);
});
