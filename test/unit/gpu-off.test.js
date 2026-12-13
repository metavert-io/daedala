// Without a GPU: DAEDALA_NO_GPU=1 makes the GPU unavailable as on a machine with no adapter (CI runs the suite that way).
// `daedala doctor` says why in plain words and what to do on this system; `daedala test` skips the scenes that need the GPU
// instead of failing them (DAEDALA_REQUIRE_GPU=1 fails them); the GPU's own error says which failure it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers.js';
import { gpuAdvice, nodeCheck, doctorText } from '../../src/cli/doctor.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const bin = fileURLToPath(new URL('../../bin/daedala.js', import.meta.url));
const daedala = (args, env = {}) => {
  const r = spawnSync(process.execPath, [bin, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, DAEDALA_HOME: tempDir(), DAEDALA_NO_LOG: '1', DAEDALA_NO_REGISTER: '1', ...env } });
  let json = null;
  if (args.includes('--json')) json = JSON.parse(r.stdout.trim().split('\n').at(-1));
  return { code: r.status, json, stdout: r.stdout, stderr: r.stderr };
};

test('doctor without a GPU: not ok, the reason, what it means and what to do', () => {
  const r = daedala(['doctor', '--json'], { DAEDALA_NO_GPU: '1' });
  assert.equal(r.code, 1);
  assert.equal(r.json.ok, false); assert.equal(r.json.webgpu, false);
  assert.equal(r.json.error.code, 'gpu_unavailable'); assert.equal(r.json.error.details.reason, 'turned_off');
  assert.equal(r.json.advice.reason, 'turned_off'); assert.match(r.json.advice.steps[0], /DAEDALA_NO_GPU/);
  assert.match(r.json.advice.meaning, /Everything else works/);
  assert.ok(r.json.nodeCheck.ok);
  const text = daedala(['doctor'], { DAEDALA_NO_GPU: '1' }).stdout;
  assert.match(text, /WebGPU: NO - the GPU is turned off/); assert.match(text, /What to do:/);
});

test('daedala test skips a scene that needs the GPU when there is none, and fails it with DAEDALA_REQUIRE_GPU=1', () => {
  // --force: a cached result needs no GPU, so a warm cache would let the scene pass instead of being skipped
  const r = daedala(['test', 'test/physics/smoke.ts', '--json', '--force'], { DAEDALA_NO_GPU: '1' });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.ok, true); assert.equal(r.json.skippedNoGpu, 1); assert.equal(r.json.failed, 0);
  assert.ok(r.json.results[0].skipped && r.json.results[0].noGpu);
  const strict = daedala(['test', 'test/physics/smoke.ts', '--json', '--force'], { DAEDALA_NO_GPU: '1', DAEDALA_REQUIRE_GPU: '1' });
  assert.equal(strict.code, 1); assert.equal(strict.json.failed, 1);
  assert.equal(strict.json.results[0].error.code, 'gpu_unavailable');
  // a scene that needs no GPU still runs
  const cpu = daedala(['test', 'test/physics/cables.ts', '--json'], { DAEDALA_NO_GPU: '1' });
  assert.equal(cpu.code, 0); assert.ok(cpu.json.passed > 0); assert.equal(cpu.json.skippedNoGpu, undefined);
});

test('advice by reason and platform; the Node check', () => {
  const linux = gpuAdvice({ details: { reason: 'no_adapter' } }, 'linux');
  assert.equal(linux.reason, 'no_adapter'); assert.match(linux.steps.join(' '), /Vulkan/); assert.match(linux.steps.join(' '), /untested/);
  assert.match(gpuAdvice({ details: { reason: 'no_adapter' } }, 'win32').steps.join(' '), /Direct3D 12/);
  assert.match(gpuAdvice({ details: { reason: 'no_adapter' } }, 'darwin').steps.join(' '), /Metal/);
  assert.match(gpuAdvice({ details: { reason: 'no_package' } }, 'linux').steps[0], /npm install/);
  assert.equal(gpuAdvice(new Error('odd')).reason, 'unknown');
  assert.equal(nodeCheck('v22.18.0').ok, true); assert.equal(nodeCheck('v24.1.0').ok, true);
  const old = nodeCheck('v22.17.1');
  assert.equal(old.ok, false); assert.match(old.advice, /22\.18/);
  const text = doctorText({ node: 'v20.0.0', platform: 'linux-x64', nodeCheck: nodeCheck('v20.0.0'), webgpu: false, error: { message: 'No WebGPU adapter' }, advice: linux });
  assert.match(text, /too old/); assert.match(text, /vulkaninfo/);
});
