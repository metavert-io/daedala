// Security round 15 (the process's MCP root): the holder every copy of Daedala in a process reads its root from
// (globalThis[Symbol.for('daedala.box')]) only ever narrows. Code in the process cannot widen it through a link inside the
// root, clear it with an empty or relative path, or swap in a relative root that a change of working folder would move; a
// run's own root (withRunContext's box) is compared the same way. Each case runs in a child process (the holder lasts for
// the process). Each failed before its fix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers.js';

const CONTEXT = fileURLToPath(new URL('../../src/project/context.js', import.meta.url));

// runs `body` (an async function's text, with root, ctx (context.js) and holder in scope) in a child whose process root is
// root; returns what it prints as JSON
function inChild(root, body, { cwd = root } = {}) {
  const dir = tempDir(), script = join(dir, 'child.mjs');
  writeFileSync(script, `const ctx = await import(${JSON.stringify(CONTEXT)});
const root = ${JSON.stringify(root)}, holder = globalThis[Symbol.for('daedala.box')];
const out = {};
try { await (async () => { ${body} })(); } catch (e) { out.error = e.constructor.name + ': ' + e.message; }
out.runBox = ctx.runBox(); out.held = holder.get(); out.underMcp = ctx.underMcp();
console.log(JSON.stringify(out));`);
  const r = spawnSync(process.execPath, [script], { cwd, env: { ...process.env, DAEDALA_BOX: root }, encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}
const rootWithEscape = () => {
  const root = realpathSync.native(tempDir());
  symlinkSync('/', join(root, 'escape'));
  mkdirSync(join(root, 'inner'));
  return root;
};

test("the process's root cannot be widened through a link inside it", () => {
  const root = rootWithEscape();
  const r = inChild(root, "holder.narrow(root + '/escape');");
  assert.equal(r.held, root, JSON.stringify(r));
  assert.equal(r.runBox, root, JSON.stringify(r));
  // (and a run's own root through the link is taken where it leads, and refused: the process's root holds)
  const c = inChild(root, "out.inCall = ctx.withRunContext({ box: root + '/escape' }, () => ctx.runBox());");
  assert.match(c.error ?? '', /outside this MCP server's root/, JSON.stringify(c));
  assert.equal(c.runBox, root, JSON.stringify(c));
  // a folder inside it still narrows it, as the file system names it
  const n = inChild(root, "holder.narrow(root + '/inner/../inner');");
  assert.equal(n.held, join(root, 'inner'), JSON.stringify(n));
});

test("the process's root cannot be cleared or made relative: an empty, relative or non-string root is refused", () => {
  const root = rootWithEscape();
  for (const at of ["''", "'.'", "'inner'", 'null', 'undefined', '0', "{ toString: () => '/' }", "'/tmp\\0x'"]) {
    const r = inChild(root, `holder.narrow(${at}); process.chdir('/');`);
    assert.match(r.error ?? '', /TypeError: daedala\.box/, `${at}: ${JSON.stringify(r)}`);
    assert.equal(r.held, root, `${at}: ${JSON.stringify(r)}`);
    assert.equal(r.runBox, root, `${at}: ${JSON.stringify(r)}`);
    assert.equal(r.underMcp, true, `${at}: ${JSON.stringify(r)}`);
  }
  // (from a working folder inside the root, then moved to '/': still the root)
  const r = inChild(root, "try { holder.narrow('.'); } catch {} process.chdir('/');", { cwd: join(root, 'inner') });
  assert.equal(r.runBox, root, JSON.stringify(r));
  // a run's own relative root is the folder it names when the run starts, a later change of working folder moves nothing;
  // an empty one is none of its own (the process's holds)
  const c = inChild(root, "out.dot = ctx.withRunContext({ box: '.' }, () => { process.chdir('/'); return ctx.runBox(); }); out.empty = ctx.withRunContext({ box: '' }, () => ctx.runBox());", { cwd: join(root, 'inner') });
  assert.deepEqual([c.dot, c.empty], [join(root, 'inner'), root], JSON.stringify(c));
});

test('a root nothing is inside stays so: no later root lifts it', () => {
  const root = rootWithEscape(), other = realpathSync.native(tempDir());
  const r = inChild(root, `holder.narrow(${JSON.stringify(other)}); holder.narrow(root); holder.narrow('/');`);
  assert.ok(r.held.includes('\0') && r.runBox.includes('\0'), JSON.stringify(r));
  // and the holder itself cannot be replaced or deleted
  const d = inChild(root, `out.set = Reflect.set(globalThis, Symbol.for('daedala.box'), { get: () => null, narrow() {} }); out.del = Reflect.deleteProperty(globalThis, Symbol.for('daedala.box')); out.frozen = Object.isFrozen(holder);`);
  assert.deepEqual([d.set, d.del, d.frozen, d.held], [false, false, true, root], JSON.stringify(d));
});
