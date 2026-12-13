#!/usr/bin/env node
// Node keeps the compiled code of Daedala's modules between runs (in its own cache folder), so a command starts sooner.
import { enableCompileCache } from 'node:module';
enableCompileCache?.();
const { run } = await import('../src/cli/main.js');

const code = await run(process.argv.slice(2));
// The GPU keeps handles open; leave as soon as the command is done, but only once what was printed has been written out:
// to a pipe, writes are asynchronous, and exiting at once cut a long --json answer short.
process.stdout.write('', () => process.exit(code));
