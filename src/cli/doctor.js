// What `daedala doctor` says about Node and the GPU, in plain words: what is wrong, what it means for this machine, and
// what to do about it on this system. The GPU's errors carry details.reason (src/host/gpu.js).

export const NODE_MIN = [22, 18];

// { ok, have, want, advice? }
export function nodeCheck(version = process.version) {
  const [maj, min] = version.replace(/^v/, '').split('.').map(Number);
  const ok = maj > NODE_MIN[0] || (maj === NODE_MIN[0] && min >= NODE_MIN[1]);
  return { ok, have: version, want: `>=${NODE_MIN.join('.')}`, ...(ok ? {} : { advice: `Daedala needs Node ${NODE_MIN.join('.')} or later (it runs TypeScript scenes with Node's own type stripping). Install the current LTS from https://nodejs.org or with a version manager (nvm, fnm, volta).` }) };
}

const WITHOUT_GPU = 'Without a GPU, the ops that run on it (shallow, smoke, mpm, liquid, particles, boids, strands, combustion, caustics, '
  + 'pattern, erode, streampower, impostor, kernel) and `daedala render` cannot run here. Everything else works: building and '
  + 'cooking geometry, fields and the CPU solvers, inspect, test (scenes that need the GPU are skipped), find, describe, '
  + 'catalog, the console and the MCP server.';

const BY_PLATFORM = {
  darwin: [
    'macOS uses Metal, which every Mac from 2016 on has. Apple Silicon is what Daedala is tested on.',
    'A process sandbox hides Metal: an agent\'s sandboxed terminal (Codex, Gemini, Claude Code with its sandbox on) or a container has no GPU device to open. Run the command outside the sandbox (allow it to reach the GPU, or run it yourself in a terminal).',
    'Inside a virtual machine or a CI runner the GPU is often not passed through: run on the Mac itself.',
    'Update macOS (System Settings > General > Software Update); then run `daedala doctor` again.',
  ],
  linux: [
    'Linux uses Vulkan. Install the Vulkan loader and the driver for your GPU: Mesa for AMD and Intel (Debian/Ubuntu: `sudo apt install libvulkan1 mesa-vulkan-drivers vulkan-tools`), or NVIDIA\'s own driver. "Couldn\'t load Vulkan: libvulkan.so.1" above means the loader is missing.',
    'Check that Vulkan sees the GPU: `vulkaninfo --summary` should list it.',
    'In a container, pass the GPU in (for NVIDIA, the NVIDIA Container Toolkit and `--gpus all`; for others, `--device /dev/dri`). A server or CI runner with no GPU has no adapter: the CPU parts still run.',
    'GPU solvers on Linux are untested so far: reports of what works are welcome.',
  ],
  win32: [
    'Windows uses Direct3D 12. Update the GPU driver from its maker (NVIDIA, AMD or Intel) or through Windows Update.',
    'Remote desktop sessions and some virtual machines hide the GPU: run where the GPU is.',
    'GPU solvers on Windows are untested so far: reports of what works are welcome.',
  ],
};

// advice for an error from getGpu(): { reason, summary, meaning, steps[] }
// (on an Apple Silicon Mac every machine has Metal: no adapter there most likely means a sandbox or a virtual machine
// keeps the process from the GPU, which the summary says first)
export function gpuAdvice(error, platform = process.platform, arch = process.arch) {
  const reason = error?.details?.reason ?? 'unknown';
  const general = BY_PLATFORM[platform] ?? ['Daedala\'s GPU parts need WebGPU through Dawn (the npm package "webgpu"), which ships for macOS, Linux and Windows on x64 and arm64.'];
  const steps = {
    turned_off: ['DAEDALA_NO_GPU is set in the environment: unset it (or set it to 0) to use the GPU.'],
    no_package: [`The "webgpu" package (Dawn) did not load. Run \`npm install\` again, in the project that uses Daedala or in Daedala itself, and check that it has a build for ${platform}-${arch}.`, ...general],
    no_adapter: general,
    no_device: ['A GPU was found but would not start. Update its driver, close other programs that hold much GPU memory, and run `daedala doctor` again.', ...general],
    webgl: ['three.js found no WebGPU and fell back to WebGL, which Daedala cannot use. Update three and webgpu with `npm install`.'],
  }[reason] ?? general;
  const sandboxed = reason === 'no_adapter' && platform === 'darwin' && arch === 'arm64';
  const summary = {
    turned_off: 'the GPU is turned off by DAEDALA_NO_GPU',
    no_package: 'the WebGPU package for Node would not load',
    no_adapter: sandboxed ? 'no GPU adapter: on an Apple Silicon Mac this most likely means a sandbox or a virtual machine keeps this process from Metal' : 'no GPU adapter: WebGPU found no GPU it can use',
    no_device: 'a GPU was found but it did not start',
    webgl: 'three.js fell back to WebGL',
  }[reason] ?? 'WebGPU did not start';
  return { reason, summary, meaning: WITHOUT_GPU, ...(sandboxed ? { sandboxedLikely: true } : {}), steps };
}

// the doctor's text, from its report
export function doctorText(report) {
  const g = report.gpu;
  const lines = [`node ${report.node} on ${report.platform}${report.nodeCheck.ok ? '' : `  (too old: Daedala needs ${report.nodeCheck.want})`}`];
  if (!report.nodeCheck.ok) lines.push(`  ${report.nodeCheck.advice}`);
  if (report.webgpu) lines.push(`WebGPU: yes (${[g?.vendor, g?.device ?? g?.architecture].filter(Boolean).join(' ') || 'the adapter gives no details'}${g?.description ? `; ${g.description}` : ''}${g?.fallback ? '; a software fallback adapter: slow' : ''})`);
  else {
    const a = report.advice;
    lines.push(`WebGPU: NO - ${a.summary}`, `  ${report.error?.message ?? report.error}`, `  What this means: ${a.meaning}`, '  What to do:', ...a.steps.map(s => `    - ${s}`));
  }
  return lines.join('\n');
}
