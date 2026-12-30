// The agent skill: a short SKILL.md and its topic references, each linked from it and each there; `daedala skill` says where
// each agent keeps its skills and writes the layout (SKILL.md and references/) where the person says; a target it does
// not know is refused with the ones it does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, symlinkSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture, SKILL_TARGETS } from '../../src/cli/main.js';
import { tempDir } from './helpers.js';

const SKILL = fileURLToPath(new URL('../../skill/daedala', import.meta.url));

test('SKILL.md is short, names itself, and links every topic reference (each one there)', () => {
  const text = readFileSync(join(SKILL, 'SKILL.md'), 'utf8');
  assert.match(text, /^---\nname: daedala\ndescription: .+\n---\n/);
  assert.ok(text.split('\n').length < 150, 'the skill loads whole: the topics are read when needed');
  const linked = [...text.matchAll(/\]\((references\/[a-z-]+\.md)\)/g)].map(m => m[1]);
  const there = readdirSync(join(SKILL, 'references')).filter(f => f.endsWith('.md')).map(f => `references/${f}`);
  assert.deepEqual([...new Set(linked)].sort(), there.sort(), 'every reference linked, every link a file');
  for (const f of there) {
    const r = readFileSync(join(SKILL, f), 'utf8');
    assert.match(r, /^# Daedala: /, f);
    assert.ok(r.split('\n').length > 20, `${f} has its patterns`);
  }
  // what is new is where an agent will look for it
  assert.match(readFileSync(join(SKILL, 'references', 'mechanics-physics.md'), 'utf8'), /drawFrom/);
  assert.match(readFileSync(join(SKILL, 'references', 'page-webgpu.md'), 'utf8'), /daedala shot/);
  assert.match(readFileSync(join(SKILL, 'references', 'page-webgpu.md'), 'utf8'), /never switch `castShadow` or `visible` at runtime[\s\S]*Warm the materials under the loading bar/);
  assert.match(readFileSync(join(SKILL, 'references', 'projects-plugins.md'), 'utf8'), /daedala_render/);
});

test('daedala skill: each agent\'s folder, and the layout written for one target', async () => {
  const all = await capture(['skill'], { source: 'cli' });
  assert.equal(all.code, 0);
  assert.deepEqual(Object.keys(all.result.targets), Object.keys(SKILL_TARGETS));
  assert.ok(all.result.files.includes('SKILL.md') && all.result.files.some(f => f.startsWith('references/')));
  assert.match(all.result.targets.claude.dest, /\.claude[\\/]skills[\\/]daedala$/);
  assert.match(all.result.targets.agy.dest, /\.gemini[\\/]antigravity-cli[\\/]skills[\\/]daedala$/);
  assert.match(all.result.targets.gemini.dest, /\.gemini[\\/]skills[\\/]daedala$/);
  assert.match(all.result.targets.cursor.dest, /\.cursor[\\/]skills[\\/]daedala$/);
  const one = await capture(['skill', '--target', 'Gemini'], { source: 'cli' });
  assert.deepEqual(Object.keys(one.result.targets), ['gemini']);
  // an unknown target: its hint lists the targets
  const bad = await capture(['skill', '--target', 'vscode'], { source: 'cli' });
  assert.equal(bad.code, 2);
  assert.equal(bad.result.error.code, 'usage');
  assert.equal(bad.result.error.hint, `Targets: ${Object.keys(SKILL_TARGETS).join(', ')}.`);
  // --out writes SKILL.md and references/ as they are; it needs a target
  const dir = join(tempDir(), 'skills', 'daedala');
  const w = await capture(['skill', '--target', 'cursor', '--out', dir], { source: 'cli' });
  assert.equal(w.code, 0, JSON.stringify(w.result));
  for (const f of w.result.files) assert.ok(readFileSync(join(dir, f)).equals(readFileSync(join(SKILL, f))), f);
  assert.equal((await capture(['skill', '--out', dir], { source: 'cli' })).result.error.code, 'usage');
  // never through a link where it writes
  const base = tempDir(), elsewhere = tempDir();
  mkdirSync(join(base, 'skills'));
  symlinkSync(elsewhere, join(base, 'skills', 'references'));
  const prev = process.cwd();
  process.chdir(base);
  try { const l = await capture(['skill', '--target', 'claude', '--out', 'skills'], { source: 'cli' }); assert.equal(l.result.ok, false, JSON.stringify(l.result)); }
  finally { process.chdir(prev); }
  assert.equal(existsSync(join(elsewhere, 'fluids-water.md')), false);
});
